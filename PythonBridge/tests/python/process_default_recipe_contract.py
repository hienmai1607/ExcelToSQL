"""Line losses in Recipe Details and Process Type Default Recipes (migration 164).

LineLoss runs in-process. DefaultRecipeSQL runs against the desktop `test` DB and rolls back:
 python tests/python/process_default_recipe_contract.py
"""
import sys,unittest
from decimal import Decimal as D
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'core'))
from recipe_levels import RecipeDetails,flatten
from npd_recipes import RecipeLine

SNAPSHOT={'items':[{'ID':1,'ParentID':'0','Grade':'Cashews','RatioPct':100,'Process':False}]}

def details(levels):
 return RecipeDetails.model_validate({'Nuts':[{'GradePath':'0/1','BlendRatioPct':100,'Levels':levels}]})

def lines(levels):
 result,issues=flatten(details(levels),SNAPSHOT,[],True)
 return {('Raw' if r.Kind=='Raw' else r.IngredientID):r for r in result}

class LineLoss(unittest.TestCase):
 def test_lines_without_override_follow_level_loss(self):
  rows=lines([{'LossPct':5,'BaseRatioPct':90,'Ingredients':[{'IngredientID':7,'RatioPct':10}]}])
  self.assertEqual(rows['Raw'].LossPct,D('5.000000'));self.assertEqual(rows[7].LossPct,D('5.000000'))

 def test_ingredient_override_changes_only_that_line(self):
  rows=lines([{'LossPct':5,'BaseRatioPct':90,'Ingredients':[{'IngredientID':7,'RatioPct':10,'LossPct':20}]}])
  self.assertEqual(rows['Raw'].LossPct,D('5.000000'));self.assertEqual(rows[7].LossPct,D('20.000000'))

 def test_line_one_override_compounds_earlier_level_material(self):
  # Level 1: nut 90 + salt 10 at 10% loss. Level 2: previous output 100 with its own 20% Line 1 loss.
  rows=lines([{'LossPct':10,'BaseRatioPct':90,'Ingredients':[{'IngredientID':7,'RatioPct':10}]},
              {'LossPct':0,'BaseLossPct':20,'BaseRatioPct':100,'Ingredients':[]}])
  # Buffer = ratio / (0.9 * 0.8) = ratio / 0.72, so combined loss is 28% for both Level 1 lines.
  self.assertEqual(rows['Raw'].LossPct,D('28.000000'));self.assertEqual(rows[7].LossPct,D('28.000000'))

 def test_level_two_ingredient_uses_only_its_own_line_loss(self):
  rows=lines([{'LossPct':10,'BaseRatioPct':100,'Ingredients':[]},
              {'LossPct':5,'BaseRatioPct':95,'Ingredients':[{'IngredientID':8,'RatioPct':5,'LossPct':50}]}])
  self.assertEqual(rows[8].LossPct,D('50.000000'))
  # The nut passes Level 1 (10%) and Level 2 Line 1 (follows the level, 5%): 1 - 0.9 * 0.95.
  self.assertEqual(rows['Raw'].LossPct,D('14.500000'))

 def test_line_loss_must_stay_below_100(self):
  with self.assertRaises(Exception):details([{'LossPct':5,'BaseRatioPct':90,'Ingredients':[{'IngredientID':7,'RatioPct':10,'LossPct':100}]}])


class DefaultRecipeSQL(unittest.TestCase):
 def setUp(self):
  from db import engine,reuse_transaction
  from auth import AccessContext
  import npd_api as api
  self.api=api;self.connection=engine.raw_connection();self.cur=self.connection.cursor()
  assert self.cur.execute('SELECT DB_NAME()').fetchval()=='test','Desktop integration is restricted to test.'
  self.cur.execute('BEGIN TRANSACTION');self.context=reuse_transaction(self.connection);self.context.__enter__()
  user=self.cur.execute("SELECT TOP(1) u.ID,u.UserName FROM dbo.Users u JOIN dbo.UserAccess a ON a.UserID=u.ID WHERE a.Scope='Admin' AND u.IsActive=1 ORDER BY u.ID").fetchone()
  self.admin=AccessContext(user[0],user[1],frozenset({'Admin'}))
  self.manager=AccessContext(user[0],user[1],frozenset({'NPDManager'}),{'recipe-sheets':'edit','recipe-requests':'edit'})
  self.member=AccessContext(user[0],user[1],frozenset({'NPD'}),{'recipe-sheets':'edit','recipe-requests':'display'})
  tag=self.cur.execute("SELECT LEFT(CONVERT(VARCHAR(36),NEWID()),8)").fetchval()
  self.process=self.cur.execute("""INSERT dbo.LossProcessMaster(ProcessType,Sequence,LossPct,Status,CreatedBy,Shared)
   OUTPUT INSERTED.ID VALUES(?,99,1.5,'Active',?,0)""",'QA default recipe '+tag,user[0]).fetchval()
  self.ingredients=[r[0] for r in self.cur.execute("SELECT TOP(3) ID FROM dbo.NPDIngredient WHERE Status='Active' ORDER BY ID").fetchall()]
  assert len(self.ingredients)==3,'Three active ingredients are required.'
  self.grade=self.cur.execute("SELECT TOP(1) ID FROM dbo.RawGrade WHERE Status='Active' ORDER BY ID").fetchval()
 def tearDown(self):
  self.cur.execute('IF @@TRANCOUNT>0 ROLLBACK TRANSACTION');self.context.__exit__(None,None,None);self.cur.close();self.connection.close()
 def save(self,items,version=None,ctx=None,grade=None):
  body=self.api.DefaultRecipe(RawGradeID=grade,RowVersion=version,Items=[dict(IngredientID=i,RatioPct=r) for i,r in items])
  return self.api.default_recipe_save(self.process,body,ctx or self.admin)['recipe']
 def lookup(self,grade=None):return next(r for r in self.api.lookups(self.admin)['defaultRecipes'] if r['ProcessTypeID']==self.process and r['RawGradeID']==grade)

 def test_create_then_update_with_current_version_replaces_lines(self):
  first=self.save([(self.ingredients[0],'2.5'),(self.ingredients[1],'1')])
  self.assertEqual([(i['IngredientID'],D(i['RatioPct'])) for i in first['Items']],[(self.ingredients[0],D('2.5')),(self.ingredients[1],D(1))])
  second=self.save([(self.ingredients[2],'4')],first['RowVersion'],self.manager)
  self.assertEqual(second['ID'],first['ID'])
  self.assertEqual([i['IngredientID'] for i in self.lookup()['Items']],[self.ingredients[2]])
  self.assertEqual(self.cur.execute("SELECT COUNT(*) FROM dbo.NPDAudit WHERE Entity='ProcessDefaultRecipe' AND RecordID=?",first['ID']).fetchval(),2)

 def test_lookups_include_process_type_loss_and_permission(self):
  data=self.api.lookups(self.admin)
  self.assertEqual(D(next(t for t in data['processTypes'] if t['ID']==self.process)['LossPct']),D('1.5'))
  self.assertTrue(data['canSaveDefaultRecipes'])
  self.assertFalse(self.api.lookups(self.member)['canSaveDefaultRecipes'])
  self.assertTrue(self.api.can_save_default_recipes(self.manager))

 def test_stale_version_is_refused(self):
  first=self.save([(self.ingredients[0],'2')]);self.save([(self.ingredients[0],'3')],first['RowVersion'])
  from fastapi import HTTPException
  with self.assertRaises(HTTPException) as caught:self.save([(self.ingredients[1],'1')],first['RowVersion'])
  self.assertEqual(caught.exception.status_code,409)

 def test_npd_member_cannot_save(self):
  from fastapi import HTTPException
  with self.assertRaises(HTTPException) as caught:self.save([(self.ingredients[0],'2')],ctx=self.member)
  self.assertEqual(caught.exception.status_code,403)

 def test_ratios_and_duplicates_are_validated(self):
  from pydantic import ValidationError
  with self.assertRaises(ValidationError):self.api.DefaultRecipe(Items=[dict(IngredientID=1,RatioPct=60),dict(IngredientID=2,RatioPct=40)])
  with self.assertRaises(ValidationError):self.api.DefaultRecipe(Items=[dict(IngredientID=1,RatioPct=1),dict(IngredientID=1,RatioPct=2)])
  with self.assertRaises(ValidationError):self.api.DefaultRecipe(Items=[dict(IngredientID=1,RatioPct=0)])

 def test_database_rejects_total_of_100_even_without_the_api(self):
  identity=self.cur.execute('INSERT dbo.ProcessDefaultRecipe(ProcessTypeID,CreatedBy) OUTPUT INSERTED.ID VALUES(?,?)',self.process,self.admin.user_id).fetchval()
  self.cur.execute('INSERT dbo.ProcessDefaultRecipeItem(RecipeID,LineNumber,IngredientID,RatioPct) VALUES(?,1,?,60)',identity,self.ingredients[0])
  with self.assertRaisesRegex(Exception,'less than 100'):
   self.cur.execute('INSERT dbo.ProcessDefaultRecipeItem(RecipeID,LineNumber,IngredientID,RatioPct) VALUES(?,2,?,40)',identity,self.ingredients[1])

 def test_empty_save_clears_the_default(self):
  first=self.save([(self.ingredients[0],'2')]);self.save([],first['RowVersion'])
  self.assertEqual(self.lookup()['Items'],[])

 def test_grade_and_all_grades_defaults_are_separate(self):
  every=self.save([(self.ingredients[0],'2')]);exact=self.save([(self.ingredients[1],'3')],grade=self.grade)
  self.assertNotEqual(every['ID'],exact['ID'])
  self.assertEqual((self.lookup()['GradeName'],[i['IngredientID'] for i in self.lookup()['Items']]),('All grades',[self.ingredients[0]]))
  self.assertEqual([i['IngredientID'] for i in self.lookup(self.grade)['Items']],[self.ingredients[1]])
  # Saving the same grade again with its own version updates that default only.
  self.save([(self.ingredients[2],'1')],exact['RowVersion'],grade=self.grade)
  self.assertEqual([i['IngredientID'] for i in self.lookup(self.grade)['Items']],[self.ingredients[2]])
  self.assertEqual([i['IngredientID'] for i in self.lookup()['Items']],[self.ingredients[0]])

 def test_loss_process_master_lists_the_matching_default_recipe(self):
  from grade_loss_master_api import SOURCE,SELECT
  self.cur.execute("INSERT dbo.GradeProcessLossMaster(RawGradeID,ProcessTypeID,LossPct,Status,CreatedBy) VALUES(?,?,1,'Active',?)",self.grade,self.process,self.admin.user_id)
  self.save([(self.ingredients[0],'2.5')],grade=self.grade)
  text=self.cur.execute('SELECT DefaultRecipe FROM (SELECT '+SELECT+' FROM '+SOURCE+') x WHERE x.ProcessTypeID=? AND x.RawGradeID=?',self.process,self.grade).fetchval()
  name=self.cur.execute('SELECT Description FROM dbo.NPDIngredient WHERE ID=?',self.ingredients[0]).fetchval()
  self.assertEqual(text,name+' 2.5%')

 def loss_rows(self,grade=None):
  return self.cur.execute('SELECT LossPct,Status FROM dbo.GradeProcessLossMaster WHERE ProcessTypeID=? AND EXISTS(SELECT RawGradeID INTERSECT SELECT ?)',self.process,grade).fetchall()

 def test_saving_creates_the_missing_loss_process_master_row_with_the_loss_that_already_applied(self):
  # No All grades row: the new grade row takes the Process Type's own Loss % (1.5).
  result=self.api.default_recipe_save(self.process,self.api.DefaultRecipe(RawGradeID=self.grade,Items=[dict(IngredientID=self.ingredients[0],RatioPct='2')]),self.admin)
  self.assertIsNotNone(result['createdLossDefaultID'])
  self.assertEqual([(D(r.LossPct),r.Status) for r in self.loss_rows(self.grade)],[(D('1.5'),'Active')])
  # Saving again for the same grade never adds a second row.
  again=self.api.default_recipe_save(self.process,self.api.DefaultRecipe(RawGradeID=self.grade,RowVersion=result['recipe']['RowVersion'],Items=[dict(IngredientID=self.ingredients[1],RatioPct='3')]),self.admin)
  self.assertIsNone(again['createdLossDefaultID']);self.assertEqual(len(self.loss_rows(self.grade)),1)

 def test_new_grade_row_copies_the_all_grades_loss_and_keeps_existing_rows(self):
  self.cur.execute("INSERT dbo.GradeProcessLossMaster(RawGradeID,ProcessTypeID,LossPct,Status,CreatedBy) VALUES(NULL,?,4.25,'Active',?)",self.process,self.admin.user_id)
  self.save([(self.ingredients[0],'2')],grade=self.grade)
  self.assertEqual([D(r.LossPct) for r in self.loss_rows(self.grade)],[D('4.25')])
  # An All grades default reuses the existing All grades row.
  self.save([(self.ingredients[1],'1')])
  self.assertEqual([D(r.LossPct) for r in self.loss_rows()],[D('4.25')])

 def test_npd_manager_without_loss_master_edit_access_still_gets_the_row(self):
  self.save([(self.ingredients[0],'2')],ctx=self.manager,grade=self.grade)
  self.assertEqual(len(self.loss_rows(self.grade)),1)

if __name__=='__main__':
 unittest.main()
