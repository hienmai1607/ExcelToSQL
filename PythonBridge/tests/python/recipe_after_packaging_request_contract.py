"""Recipe confirmation stays editable while a Packaging Request is open (migration 185). Real items; every test rolls back."""
import base64,json,sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'core'))
from db import get_raw_cursor
from schemas import OpportunityBatchRequest
from shipment_fields import recipe_part,split_shipment_edits

class Contracts(unittest.TestCase):
 def setUp(self):
  opened=get_raw_cursor();self.cur=opened.__enter__();self.addCleanup(opened.__exit__,None,None,None)
  self.cur.execute('SET XACT_ABORT ON; BEGIN TRANSACTION');self.addCleanup(self.cur.execute,'IF @@TRANCOUNT>0 ROLLBACK TRANSACTION')
  self.row=self.cur.execute("""SELECT TOP(1) i.ID,o.OpportunityNumber FROM dbo.OpportunityItem i JOIN dbo.Opportunity o ON o.ID=i.OpportunityID
   WHERE i.Stage='Draft' AND o.Stage='Draft' AND i.ParentItemID IS NULL AND JSON_QUERY(i.ProductGradeSnapshot,'$.items[0]') IS NOT NULL
   AND EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem r WHERE r.OpportunityItemID=i.ID AND r.IsOpen=1)
   AND NOT EXISTS(SELECT 1 FROM dbo.NPDRecipeRequestItem r WHERE r.OpportunityItemID=i.ID AND r.IsLinked=1)""").fetchone()
  if not self.row:self.skipTest('No item with grades and an open Packaging Request.')
  self.user=self.cur.execute("SELECT TOP(1) u.UserName FROM dbo.Users u JOIN dbo.UserAccess a ON a.UserID=u.ID WHERE a.Scope='Admin' AND u.IsActive=1").fetchval()
 def saved(self):return self.cur.execute('SELECT ProductGradeSnapshot,RowVersion,RecipeSampleRequired FROM dbo.OpportunityItem WHERE ID=?',self.row.ID).fetchone()
 def save(self,**fields):
  model=OpportunityBatchRequest(header_rows=[],item_rows=[dict(RowNum=1,Command='U',ID=self.row.ID,RowVersion=base64.b64encode(bytes(self.saved().RowVersion)).decode(),OpportunityNumber=self.row.OpportunityNumber,**fields)]).item_rows
  return split_shipment_edits(self.cur,model,self.user)
 def test_recipe_part_is_saved_and_grades_stay(self):
  before=json.loads(self.saved().ProductGradeSnapshot)
  for required in (True,False,True):
   normal,done=self.save(ProductGradeSnapshot={**before,'RequiresRecipeConfirmation':required,'RecipeRequirements':{'SpecialComments':'Low salt'}},RecipeSampleRequired=required)
   self.assertEqual((normal,len(done)),([],1));now=self.saved();after=json.loads(now.ProductGradeSnapshot)
   self.assertEqual((after['RequiresRecipeConfirmation'],after['RecipeRequirements'],after['items'],bool(now.RecipeSampleRequired)),(required,{'SpecialComments':'Low salt'},before['items'],required))
 def test_other_grades_are_not_taken_and_the_trigger_still_locks(self):
  snapshot=json.loads(self.saved().ProductGradeSnapshot);changed=json.loads(json.dumps(snapshot));changed['items'][0]['Process']=not changed['items'][0].get('Process')
  self.assertIsNone(recipe_part(json.dumps(snapshot),{**changed,'RequiresRecipeConfirmation':True,'RecipeRequirements':{}}))
  with self.assertRaises(Exception) as e:self.cur.execute('UPDATE dbo.OpportunityItem SET ProductGradeSnapshot=? WHERE ID=?',json.dumps(changed),self.row.ID)
  self.assertIn('52952',str(e.exception))
 def test_packaging_stays_locked(self):
  with self.assertRaises(Exception) as e:self.cur.execute("UPDATE dbo.OpportunityItem SET SpecialComments=CONCAT(SpecialComments,N'x') WHERE ID=?",self.row.ID)
  self.assertIn('52952',str(e.exception))
 def test_linked_recipe_request_locks_the_flag(self):
  linked=self.cur.execute("SELECT TOP(1) i.ID FROM dbo.OpportunityItem i JOIN dbo.NPDRecipeRequestItem r ON r.OpportunityItemID=i.ID AND r.IsLinked=1 WHERE JSON_VALUE(i.ProductGradeSnapshot,'$.RequiresRecipeConfirmation')='true'").fetchval()
  if not linked:self.skipTest('No linked Recipe Request.')
  with self.assertRaises(Exception) as e:self.cur.execute("UPDATE dbo.OpportunityItem SET ProductGradeSnapshot=JSON_MODIFY(ProductGradeSnapshot,'$.RequiresRecipeConfirmation',CAST(0 AS BIT)) WHERE ID=?",linked)
  self.assertIn('52996',str(e.exception))

if __name__=='__main__':unittest.main()
