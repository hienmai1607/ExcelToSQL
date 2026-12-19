"""NPD masters and captured request/sheet workflow. Sales acceptance publishes manager-approved responses atomically."""
import base64
import json
from contextlib import contextmanager
from datetime import date,datetime,timedelta,timezone
from decimal import Decimal
from typing import Literal
from uuid import UUID
from fastapi import APIRouter,Depends,HTTPException,Query
from pydantic import BaseModel,ConfigDict,Field,model_validator
from auth import AccessContext,get_access_context
from db import get_raw_cursor,bytes_to_b64
from packaging_api import rv
from ingredient_profile import INGREDIENT_INTERNAL_CODE,INGREDIENT_VENDOR,LIST_FILTER,LIST_SELECT,Profile as IngredientProfile,list_params,options,price_vendor,read_profile,require_profile,require_vendor,save_profile,INGREDIENT_LABEL,taken
import recipe_codes
from notifications import notify
from npd_recipes import RecipeLine,awarded_mt,document,evaluate,obj,quote_key,raw_grades,seasoning_inputs

router=APIRouter(prefix='/api/npd',tags=['NPD'])
SCOPES={'NPD','NPDManager','Opportunity'}

def allowed(ctx,page,edit=False):
    if ctx.is_admin:return True
    if ctx.permissions is not None:return ctx.permissions.get(page) in (('edit',) if edit else ('display','edit'))
    if page=='recipe-requests':return 'NPDManager' in ctx.scopes if edit else bool(ctx.scopes&SCOPES)
    return bool(ctx.scopes&{'NPD','NPDManager'})

def access(ctx,page,edit=False):
    if not allowed(ctx,page,edit):raise HTTPException(403,'NPD '+('edit' if edit else 'display')+' access is required.')

def manager(ctx):
    access(ctx,'recipe-requests',True)
    if not ctx.is_admin and not ctx.scopes&{'NPD','NPDManager'}:raise HTTPException(403,'NPD manager access is required.')

def serial(value):
    if isinstance(value,(bytes,bytearray)):return bytes_to_b64(value)
    if isinstance(value,(date,datetime)):return value.isoformat()
    if isinstance(value,Decimal):return str(value)
    return value

def query(cur,sql,*params):
    cur.execute(sql,*params)
    names=[c[0] for c in cur.description]
    return [{name:serial(value) for name,value in zip(names,row)} for row in cur.fetchall()]

def one(cur,sql,*params):
    rows=query(cur,sql,*params)
    if not rows:raise HTTPException(404,'NPD record was not found. Refresh the list.')
    return rows[0]

def ready(cur):
    if not cur.execute("SELECT 1 FROM sys.computed_columns WHERE object_id=OBJECT_ID('dbo.NPDRecipeSheet') AND name='SheetNumber' AND definition NOT LIKE '%RecipeCode%' AND COL_LENGTH('dbo.NPDRecipeSheet','ReusedSheetID') IS NOT NULL").fetchval():
        raise HTTPException(503,'Install NPD SQL migrations 154 through 157 and 167 through 171 before using this section.')
    if cur.execute("SELECT COL_LENGTH('dbo.NPDRecipeSheet','CodeStatus')").fetchval() is None:
        raise HTTPException(503,'Install SQL migrations 173 and 174 before using this section.')

@contextmanager
def transaction(ctx,item_id=None):
    """NPD write transaction. Master and request-level writes hold the NPDWorkspace lock exclusively.
    Recipe Code work passes its request item: it holds NPDWorkspace shared (so masters cannot change
    mid-calculation) plus that item exclusively, so different items save in parallel. Locks are always
    taken workspace-first, which cannot deadlock."""
    with get_raw_cursor() as cur:
        ready(cur)
        try:
            # A plain batch (no parameters): BEGIN TRANSACTION must stay open across this call, which a
            # parameterized sp_executesql batch would refuse. Both inserted values are fixed or integers.
            mode='Exclusive' if item_id is None else 'Shared'
            item_lock='' if item_id is None else f"""
             EXEC @Result=sys.sp_getapplock @Resource=N'NPDRequestItem:{int(item_id)}',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
             IF @Result<0 THROW 53054,'This recipe item is busy. Retry after refreshing.',1;"""
            cur.execute(f"""SET XACT_ABORT ON; BEGIN TRANSACTION;
             DECLARE @Result INT; EXEC @Result=sys.sp_getapplock @Resource=N'NPDWorkspace',
             @LockMode='{mode}',@LockOwner='Transaction',@LockTimeout=10000;
             IF @Result<0 THROW 53054,'NPD is busy. Retry after refreshing.',1;{item_lock}""")
            if not cur.execute('SELECT ID FROM dbo.Users WITH(UPDLOCK,HOLDLOCK) WHERE ID=? AND UserName=? AND IsActive=1',ctx.user_id,ctx.username).fetchone():
                raise HTTPException(403,'An active user is required.')
            yield cur
            cur.execute('COMMIT TRANSACTION')
        except Exception as exc:
            cur.execute('IF @@TRANCOUNT>0 ROLLBACK TRANSACTION')
            if isinstance(exc,HTTPException):raise
            if isinstance(exc,ValueError):raise HTTPException(422,str(exc)) from exc
            if any(code in str(exc) for code in ('2601','2627','1205','53054')):raise HTTPException(409,'NPD record changed, already exists, or is busy. Refresh and retry.') from exc
            if '547' in str(exc):raise HTTPException(422,'A selected master or linked record is invalid.') from exc
            raise

def audit(cur,entity,identity,action,value,ctx):
    cur.execute('INSERT dbo.NPDAudit(Entity,RecordID,Action,SnapshotJSON,ActorID) VALUES(?,?,?,?,?)',entity,identity,action,document(value),ctx.user_id)

def expected(row,version):
    if not version or row['RowVersion']!=version:raise HTTPException(409,'This record changed. Refresh before saving.')

class MasterRecord(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True)
    ID:int|None=Field(None,ge=1)
    RowVersion:str|None=None
    Status:Literal['Active','Block']='Active'

class Ingredient(MasterRecord):
    Description:str=Field(min_length=1,max_length=300)
    Origin:str=Field('',max_length=150)
    GradeNature:str|None=Field(None,max_length=150)
    BaseUoMID:int=Field(ge=1)
    # Supplier, composition, allergens and specification; omitted = unchanged.
    Profile:IngredientProfile|None=None

class Price(MasterRecord):
    IngredientID:int=Field(ge=1)
    # The vendor in Ingredients Master wins; needed only for an ingredient without one.
    VendorID:int|None=Field(None,ge=1)
    CurrencyID:int=Field(ge=1)
    UnitPrice:Decimal=Field(ge=0,max_digits=19,decimal_places=6)
    PriceUoMID:int=Field(ge=1)
    QuantityFrom:Decimal=Field(0,ge=0,max_digits=19,decimal_places=6)
    QuantityTo:Decimal|None=Field(None,gt=0,max_digits=19,decimal_places=6)
    EffectiveFrom:date
    EffectiveTo:date|None=None
    ExchangeRateToUSD:Decimal|None=Field(None,gt=0,max_digits=19,decimal_places=9)
    @model_validator(mode='after')
    def ranges(self):
        if self.QuantityTo is not None and self.QuantityTo<=self.QuantityFrom:raise ValueError('Quantity to is exclusive and must exceed quantity from.')
        if self.EffectiveTo and self.EffectiveTo<self.EffectiveFrom:raise ValueError('Effective to must not precede effective from.')
        return self

def mass(cur,identity):
    row=one(cur,"SELECT * FROM dbo.UoM WHERE ID=? AND Status='Active'",identity)
    if row['Category']!='Weight/Mass' or not row['BaseFactor'] or Decimal(row['BaseFactor'])<=0:
        raise ValueError('Recipe ingredients and prices require a maintained weight/mass unit.')
    return row

PRICE_SOURCE="""FROM dbo.NPDIngredientPrice p JOIN dbo.NPDIngredient i ON i.ID=p.IngredientID
 JOIN dbo.UoM b ON b.ID=i.BaseUoMID JOIN dbo.UoM u ON u.ID=p.PriceUoMID
 JOIN dbo.Vendor v ON v.ID=p.VendorID JOIN dbo.Currency c ON c.ID=p.CurrencyID"""
PRICE_SELECT="""p.*,i.IngredientCode,"""+INGREDIENT_INTERNAL_CODE+""" InternalCode,i.Description,i.Origin,i.GradeNature,i.Status IngredientStatus,i.RowVersion IngredientVersion,
 b.UoMCode BaseUoM,b.BaseFactor,u.UoMCode PriceUnit,u.BaseFactor PriceUnitFactor,
 v.VendorName,v.Status VendorStatus,c.CurrencyCode"""

def eligible_members(cur):
    return query(cur,"""SELECT u.ID,u.UserName FROM dbo.Users u WHERE u.IsActive=1 AND (
      EXISTS(SELECT 1 FROM dbo.UserAccess a WHERE a.UserID=u.ID AND
        (a.Scope='Admin' OR a.Scope IN('NPD','NPDManager') AND NOT EXISTS(
           SELECT 1 FROM dbo.WorkspaceRoleScope derived WHERE derived.UserID=u.ID AND derived.Scope=a.Scope)))
      OR EXISTS(SELECT 1 FROM dbo.WorkspaceUserRole ur JOIN dbo.WorkspaceRole r ON r.ID=ur.RoleID AND r.IsActive=1
        JOIN dbo.WorkspaceRolePermission p ON p.RoleID=r.ID AND p.PageKey='recipe-sheets' AND p.AccessLevel='edit'
        WHERE ur.UserID=u.ID)) ORDER BY u.UserName""")

@router.get('/lookups')
def lookups(ctx:AccessContext=Depends(get_access_context)):
    if not any(allowed(ctx,p) for p in ('ingredients','ingredient-prices','recipe-requests','recipe-sheets')):raise HTTPException(403,'NPD access is required.')
    with get_raw_cursor() as cur:
        ready(cur)
        units=query(cur,"SELECT ID,UoMCode,UoMName,BaseFactor FROM dbo.UoM WHERE Status='Active' AND Category='Weight/Mass' ORDER BY UoMCode")
        vendors=query(cur,"SELECT ID,VendorName FROM dbo.Vendor WHERE Status='Active' ORDER BY VendorName")
        currencies=query(cur,"SELECT ID,CurrencyCode FROM dbo.Currency ORDER BY CurrencyCode")
        ingredients=query(cur,'SELECT i.*,'+INGREDIENT_LABEL+' Label,'+INGREDIENT_INTERNAL_CODE+' InternalCode,'+INGREDIENT_VENDOR+' SupplierID,(SELECT s.VendorName FROM dbo.Vendor s WHERE s.ID='+INGREDIENT_VENDOR+') SupplierName,u.UoMCode BaseUoM FROM dbo.NPDIngredient i JOIN dbo.UoM u ON u.ID=i.BaseUoMID ORDER BY i.Description') if allowed(ctx,'ingredients') or allowed(ctx,'recipe-sheets') else []
        members=eligible_members(cur)
        # Recipe level processes: Process Type Master, with Loss Process Master defaults (grade-specific or All grades).
        # LossPct is the Process Type's own default, used when no grade-specific or All grades row exists.
        process_types=query(cur,"SELECT ID,ProcessType,LossPct,Status FROM dbo.LossProcessMaster ORDER BY ProcessType,ID")
        loss_defaults=query(cur,"""SELECT d.RawGradeID,d.ProcessTypeID,d.LossPct FROM dbo.GradeProcessLossMaster d
          JOIN dbo.LossProcessMaster t ON t.ID=d.ProcessTypeID LEFT JOIN dbo.RawGrade g ON g.ID=d.RawGradeID
          WHERE d.Status='Active' AND t.Status='Active' AND (d.RawGradeID IS NULL OR g.Status='Active')""")
        return dict(units=units,vendors=vendors,currencies=currencies,ingredients=ingredients,members=members,processTypes=process_types,lossDefaults=loss_defaults,
            **recipe_codes.lookups(cur),defaultRecipes=default_recipes(cur),canSaveDefaultRecipes=can_save_default_recipes(ctx))

def can_save_default_recipes(ctx):
    """Default Recipes affect everyone's new levels: NPD Managers and Admin only."""
    return ctx.is_admin or ('NPDManager' in ctx.scopes and allowed(ctx,'recipe-sheets',True))

def default_recipes(cur):
    if not cur.execute("SELECT OBJECT_ID('dbo.ProcessDefaultRecipe','U')").fetchval():return []
    # One default per Process Type and Grade (RawGradeID NULL = All grades), as in Loss Process Master.
    heads=query(cur,"""SELECT r.ID,r.ProcessTypeID,r.RawGradeID,COALESCE(g.GradeName,N'All grades') GradeName,r.RowVersion,
      COALESCE(r.UpdatedAt,r.CreatedAt) SavedAt,u.UserName SavedBy
      FROM dbo.ProcessDefaultRecipe r JOIN dbo.Users u ON u.ID=COALESCE(r.UpdatedBy,r.CreatedBy) LEFT JOIN dbo.RawGrade g ON g.ID=r.RawGradeID
      ORDER BY r.ProcessTypeID,r.RawGradeID""")
    items=query(cur,'SELECT RecipeID,LineNumber,IngredientID,RatioPct FROM dbo.ProcessDefaultRecipeItem ORDER BY RecipeID,LineNumber')
    for head in heads:head['Items']=[dict(IngredientID=i['IngredientID'],RatioPct=i['RatioPct']) for i in items if i['RecipeID']==head['ID']]
    return heads

class DefaultRecipeItem(BaseModel):
    model_config=ConfigDict(extra='forbid')
    IngredientID:int=Field(ge=1)
    RatioPct:Decimal=Field(gt=0,lt=100,max_digits=9,decimal_places=6)

class DefaultRecipe(BaseModel):
    model_config=ConfigDict(extra='forbid')
    # Null = All grades; otherwise the exact raw grade the default applies to.
    RawGradeID:int|None=Field(None,ge=1)
    # Null only when this Process Type and Grade has no default yet; otherwise the RowVersion that was read.
    RowVersion:str|None=None
    Items:list[DefaultRecipeItem]=Field(max_length=100)
    @model_validator(mode='after')
    def total(self):
        if len({i.IngredientID for i in self.Items})!=len(self.Items):raise ValueError('Use each ingredient once in a default recipe.')
        if sum((i.RatioPct for i in self.Items),Decimal(0))>=100:raise ValueError('Default recipe ingredient ratios must total less than 100%.')
        return self

@router.post('/process-types/{process_type_id}/default-recipe')
def default_recipe_save(process_type_id:int,body:DefaultRecipe,ctx:AccessContext=Depends(get_access_context)):
    if not can_save_default_recipes(ctx):raise HTTPException(403,'Only NPD Managers and Admin can save a Process Type Default Recipe.')
    with transaction(ctx) as cur:
        process=one(cur,'SELECT ID,ProcessType,Status FROM dbo.LossProcessMaster WITH(UPDLOCK,HOLDLOCK) WHERE ID=?',process_type_id)
        if process['Status']!='Active':raise ValueError('Choose an active Process Type.')
        if body.RawGradeID and cur.execute('SELECT Status FROM dbo.RawGrade WHERE ID=?',body.RawGradeID).fetchval()!='Active':
            raise ValueError('Choose an active grade, or All grades.')
        for item in body.Items:
            status=cur.execute('SELECT Status FROM dbo.NPDIngredient WHERE ID=?',item.IngredientID).fetchval()
            if status!='Active':raise ValueError('Default recipes use active ingredients only.')
        old=query(cur,'SELECT ID,RowVersion FROM dbo.ProcessDefaultRecipe WITH(UPDLOCK,HOLDLOCK) WHERE ProcessTypeID=? AND EXISTS(SELECT RawGradeID INTERSECT SELECT ?)',process_type_id,body.RawGradeID)
        if old:
            expected(old[0],body.RowVersion);identity=old[0]['ID']
            cur.execute('DELETE dbo.ProcessDefaultRecipeItem WHERE RecipeID=?',identity)
            cur.execute('UPDATE dbo.ProcessDefaultRecipe SET UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ID=?',ctx.user_id,identity)
        else:
            if body.RowVersion:raise HTTPException(409,'This default recipe changed. Refresh before saving.')
            identity=cur.execute('INSERT dbo.ProcessDefaultRecipe(ProcessTypeID,RawGradeID,CreatedBy) OUTPUT INSERTED.ID VALUES(?,?,?)',process_type_id,body.RawGradeID,ctx.user_id).fetchval()
        for number,item in enumerate(body.Items,1):
            cur.execute('INSERT dbo.ProcessDefaultRecipeItem(RecipeID,LineNumber,IngredientID,RatioPct) VALUES(?,?,?,?)',identity,number,item.IngredientID,item.RatioPct)
        created=ensure_loss_default(cur,process_type_id,body.RawGradeID,ctx)
        saved=next(r for r in default_recipes(cur) if r['ID']==identity)
        audit(cur,'ProcessDefaultRecipe',identity,'Save',{**saved,'ProcessType':process['ProcessType'],'CreatedLossDefaultID':created},ctx)
        return {'recipe':saved,'createdLossDefaultID':created}

def ensure_loss_default(cur,process_type_id,raw_grade_id,ctx):
    """Every Default Recipe has a Loss Process Master row (same Process Type and Grade) so it is listed there.
    A missing row is created with the Loss % that already applied - the All grades row, otherwise the Process
    Type's own Loss % - so no loss default changes. Returns the new row ID, or None when one already exists."""
    if cur.execute('SELECT 1 FROM dbo.GradeProcessLossMaster WITH(UPDLOCK,HOLDLOCK) WHERE ProcessTypeID=? AND EXISTS(SELECT RawGradeID INTERSECT SELECT ?)',process_type_id,raw_grade_id).fetchone():return None
    loss=cur.execute("""SELECT COALESCE((SELECT LossPct FROM dbo.GradeProcessLossMaster WHERE ProcessTypeID=? AND RawGradeID IS NULL AND Status='Active'),
      (SELECT LossPct FROM dbo.LossProcessMaster WHERE ID=?),0)""",process_type_id,process_type_id).fetchval()
    return cur.execute("INSERT dbo.GradeProcessLossMaster(RawGradeID,ProcessTypeID,LossPct,Status,CreatedBy) OUTPUT INSERTED.ID VALUES(?,?,?,'Active',?)",raw_grade_id,process_type_id,loss,ctx.user_id).fetchval()

@router.get('/ingredients')
def ingredients(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=500),search:str=Query('',max_length=200),status:Literal['','Active','Block']='',
    group:str=Query('',max_length=20),qualification:str=Query('',max_length=20),allergen:str=Query('',max_length=20),certificate:str=Query('',max_length=20),sort:str='[]',ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredients')
    with get_raw_cursor() as cur:
        ready(cur);require_profile(cur)
        from shared_master_views import order_by
        source='WITH MasterRows AS ('+LIST_SELECT+' WHERE '+LIST_FILTER+') SELECT '
        args=list_params(search,status,group,qualification,allergen,certificate)
        return dict(rows=query(cur,source+'* FROM MasterRows ORDER BY '+order_by('ingredients',sort)+' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY',*args,(page-1)*page_size,page_size),total=cur.execute(source+'COUNT(*) FROM MasterRows',*args).fetchval(),page=page)

@router.get('/ingredients/options')
def ingredient_options(ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredients')
    with get_raw_cursor() as cur:
        ready(cur);require_profile(cur);return options(cur)

@router.post('/ingredients')
def ingredient_save(body:Ingredient,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredients',True)
    with transaction(ctx) as cur:
        mass(cur,body.BaseUoMID)
        # Every ingredient has a profile, which holds its No.
        if not body.ID and not body.Profile:body.Profile=IngredientProfile()
        recorded=cur.execute('SELECT SupplierID FROM dbo.NPDIngredientProfile WHERE IngredientID=?',body.ID or 0).fetchval()
        # A vendor added by this save cannot have the ingredient yet.
        duplicate=None if body.Profile and body.Profile.NewSupplierName else taken(cur,body.ID,body.Description,body.Profile.SupplierID if body.Profile else recorded)
        if duplicate:raise ValueError(duplicate)
        # Description and vendor are in two tables, checked one after the other. When the new description with the old vendor is another
        # ingredient, a placeholder stands in for the description while the vendor is saved.
        profile_first=bool(body.ID and body.Profile and taken(cur,body.ID,body.Description,recorded))
        if body.ID:
            old=one(cur,'SELECT * FROM dbo.NPDIngredient WITH(UPDLOCK,HOLDLOCK) WHERE ID=?',body.ID);expected(old,body.RowVersion)
            if old['BaseUoMID']!=body.BaseUoMID and cur.execute('SELECT TOP(1) ID FROM dbo.NPDIngredientPrice WHERE IngredientID=?',body.ID).fetchone():
                raise ValueError('Base UoM is fixed after pricing is maintained. Create a new ingredient for another base.')
            if profile_first:
                cur.execute('UPDATE dbo.NPDIngredient SET Description=CONVERT(NVARCHAR(36),NEWID()) WHERE ID=?',body.ID)
                require_profile(cur);save_profile(cur,body.ID,body.Profile,ctx)
            # A profile-only edit leaves this row (and the version Recipe Code captured) alone.
            same=(old['Description'],old['Origin'],old['BaseUoMID'],old['Status'])==(body.Description,body.Origin,body.BaseUoMID,body.Status) and body.GradeNature in (None,old['GradeNature'])
            if not (body.Profile and same):cur.execute('UPDATE dbo.NPDIngredient SET Description=?,Origin=?,GradeNature=?,BaseUoMID=?,Status=?,UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ID=?',body.Description,body.Origin,body.GradeNature if body.GradeNature is not None else old['GradeNature'],body.BaseUoMID,body.Status,ctx.user_id,body.ID)
            identity=body.ID
        else:identity=cur.execute('INSERT dbo.NPDIngredient(Description,Origin,GradeNature,BaseUoMID,Status,CreatedBy) OUTPUT INSERTED.ID VALUES(?,?,?,?,?,?)',body.Description,body.Origin,body.GradeNature or '',body.BaseUoMID,body.Status,ctx.user_id).fetchval()
        if body.Profile and not profile_first:require_profile(cur);save_profile(cur,identity,body.Profile,ctx)
        if body.Status=='Active':require_vendor(cur,identity)
        row=one(cur,'SELECT * FROM dbo.NPDIngredient WHERE ID=?',identity)
        profile=read_profile(cur,identity) if body.Profile else None
        audit(cur,'Ingredient',identity,'Save',{**row,'Profile':profile} if body.Profile else row,ctx);return {'row':row,'profile':profile}

@router.get('/ingredients/profiles')
def ingredient_profiles(ids:list[int]=Query(min_length=1,max_length=500),ctx:AccessContext=Depends(get_access_context)):
    """Profiles of a recipe's ingredients, with the names of allergens, certificates and documents."""
    access(ctx,'ingredients')
    with get_raw_cursor() as cur:
        ready(cur);require_profile(cur)
        return dict(options=options(cur),rows=[dict(ID=i,profile=read_profile(cur,i)) for i in dict.fromkeys(ids)])

@router.get('/ingredients/{identity}')
def ingredient_read(identity:int,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredients')
    with get_raw_cursor() as cur:
        ready(cur);require_profile(cur)
        return {'row':one(cur,'SELECT * FROM dbo.NPDIngredient WHERE ID=?',identity),'profile':read_profile(cur,identity)}

@router.get('/ingredient-prices')
def prices(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=500),search:str=Query('',max_length=200),status:Literal['','Active','Block']='',sort:str='[]',ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredient-prices')
    with get_raw_cursor() as cur:
        from shared_master_views import order_by
        ready(cur);pattern=search+'%';source=PRICE_SOURCE+" WHERE (i.Description LIKE ? OR "+INGREDIENT_INTERNAL_CODE+" LIKE ? OR v.VendorName LIKE ?) AND (?='' OR p.Status=?)";args=[pattern,pattern,pattern,status,status]
        return dict(rows=query(cur,'SELECT '+PRICE_SELECT+' '+source+' ORDER BY '+order_by('ingredient-prices',sort)+' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY',*args,(page-1)*page_size,page_size),total=cur.execute('SELECT COUNT(*) '+source,*args).fetchval(),page=page)

from shared_master_views import SharedExport,export_view
@router.post('/ingredients/export')
def ingredient_export(body:SharedExport,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredients');return export_view('ingredients',body)

@router.post('/ingredient-prices/export')
def price_export(body:SharedExport,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredient-prices');return export_view('ingredient-prices',body)

@router.post('/ingredient-prices')
def price_save(body:Price,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredient-prices',True)
    with transaction(ctx) as cur:
        mass(cur,body.PriceUoMID)
        one(cur,"SELECT ID FROM dbo.NPDIngredient WHERE ID=? AND Status='Active'",body.IngredientID)
        old=one(cur,'SELECT * FROM dbo.NPDIngredientPrice WHERE ID=?',body.ID) if body.ID else None
        if old:expected(old,body.RowVersion)
        body.VendorID=price_vendor(cur,body.IngredientID,body.VendorID,old and old['VendorID'],body.Status=='Block')
        if body.Status=='Active' and not cur.execute("SELECT ID FROM dbo.Vendor WHERE ID=? AND Status='Active'",body.VendorID).fetchone():raise ValueError('The vendor of this price is blocked or missing.')
        one(cur,"SELECT ID FROM dbo.Currency WHERE ID=?",body.CurrencyID)
        if body.Status=='Active' and cur.execute("""SELECT TOP(1) ID FROM dbo.NPDIngredientPrice WITH(UPDLOCK,HOLDLOCK)
          WHERE IngredientID=? AND VendorID=? AND Status='Active' AND ID<>?
           AND (QuantityTo IS NULL OR QuantityTo>?) AND (? IS NULL OR QuantityFrom<?)
           AND (EffectiveTo IS NULL OR EffectiveTo>=?) AND (? IS NULL OR EffectiveFrom<=?)""",
          body.IngredientID,body.VendorID,body.ID or 0,body.QuantityFrom,body.QuantityTo,body.QuantityTo,body.EffectiveFrom,body.EffectiveTo,body.EffectiveTo).fetchone():
            raise ValueError('This vendor already has an overlapping quantity tier and effective period for this ingredient.')
        fields=['IngredientID','VendorID','CurrencyID','UnitPrice','PriceUoMID','QuantityFrom','QuantityTo','EffectiveFrom','EffectiveTo','ExchangeRateToUSD','Status']
        values=[getattr(body,k) for k in fields]
        if body.ID:
            cur.execute('UPDATE dbo.NPDIngredientPrice SET '+','.join(k+'=?' for k in fields)+',UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ID=?',*values,ctx.user_id,body.ID);identity=body.ID
        else:identity=cur.execute('INSERT dbo.NPDIngredientPrice('+','.join(fields)+',CreatedBy) OUTPUT INSERTED.ID VALUES('+','.join('?' for _ in range(len(fields)+1))+')',*values,ctx.user_id).fetchval()
        row=one(cur,'SELECT * FROM dbo.NPDIngredientPrice WHERE ID=?',identity);audit(cur,'IngredientPrice',identity,'Save',row,ctx);return {'row':row}

@router.get('/ingredient-prices/{identity}')
def price_read(identity:int,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'ingredient-prices')
    with get_raw_cursor() as cur:
        ready(cur);return {'row':one(cur,'SELECT '+PRICE_SELECT+' '+PRICE_SOURCE+' WHERE p.ID=?',identity)}

OPPORTUNITY_SOURCE="""FROM dbo.OpportunityItem i JOIN dbo.Opportunity o ON o.ID=i.OpportunityID
 JOIN dbo.Customer c ON c.ID=o.CustomerID JOIN dbo.Currency currency ON currency.ID=COALESCE(o.RateCustomerCurrencyID,c.CurrencyID)
 JOIN dbo.Product p ON p.ID=i.ProductID
 LEFT JOIN dbo.OpportunityItem parent ON parent.ID=i.ParentItemID AND parent.OpportunityID=i.OpportunityID"""
OPPORTUNITY_SELECT="""i.ID OpportunityItemID,i.RowVersion,i.OpportunityID,i.ProductID,p.ProductCode,p.ProductName,
 i.ProductNetWeightGrams WeightGrams,i.AnnualUnit,
 CASE WHEN i.ParentItemID IS NOT NULL THEN parent.EstPctAwarded ELSE i.EstPctAwarded END EstPctAwarded,
 i.ProductGradeSnapshot,i.TCBCostInfo,
 p.IsMix,i.ParentItemID,i.Stage ItemStage,o.Stage HeaderStage,o.OpportunityNumber,c.CustomerName,
 o.EstimateDeliveryDate,o.ExchangeRateVNDPerUSD,o.ExchangeRateCustomerCurrencyPerUSD,currency.CurrencyCode CustomerCurrencyCode"""

@router.get('/opportunity-items')
def opportunity_choices(search:str=Query('',max_length=200),ctx:AccessContext=Depends(get_access_context)):
    if not ctx.is_admin and 'Opportunity' not in ctx.scopes:raise HTTPException(403,'Opportunity access is required to create recipe requests.')
    with get_raw_cursor() as cur:
        ready(cur)
        rows=query(cur,'SELECT TOP(200) '+OPPORTUNITY_SELECT+' '+OPPORTUNITY_SOURCE+" WHERE o.Stage='Draft' AND i.Stage='Draft' AND p.IsMix=0 AND (o.OpportunityNumber LIKE ? OR c.CustomerName LIKE ? OR p.ProductCode LIKE ?) ORDER BY o.ID DESC,i.ID",*(3*[search+'%']))
        rows=[r for r in rows if obj(r['ProductGradeSnapshot']).get('RequiresRecipeConfirmation')]
        for r in rows:
            r['EstimatedAwardedMT']=str(awarded_mt(r));r.pop('TCBCostInfo',None)
            r.update(obj(r['ProductGradeSnapshot']).get('RecipeRequirements') or {})
            r['HasLinkedRecipeRequest']=bool(cur.execute('SELECT ID FROM dbo.NPDRecipeRequestItem WHERE OpportunityItemID=? AND IsLinked=1',r['OpportunityItemID']).fetchone())
        return {'rows':rows}

class RequestLine(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True)
    OpportunityItemID:int=Field(ge=1)
    RowVersion:str
    LaunchingDate:date|None=None
    SpecialComments:str|None=Field(None,max_length=2000)

class RecipeRequest(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True)
    CreationKey:UUID
    RequestDue:date
    RequestNote:str|None=Field(None,max_length=2000)
    Items:list[RequestLine]=Field(min_length=1,max_length=100)

@router.post('/requests')
def request_create(body:RecipeRequest,ctx:AccessContext=Depends(get_access_context)):
    if not ctx.is_admin and 'Opportunity' not in ctx.scopes:raise HTTPException(403,'Opportunity access is required to create recipe requests.')
    if len({r.OpportunityItemID for r in body.Items})!=len(body.Items):raise HTTPException(422,'Choose each Opportunity item once.')
    with transaction(ctx) as cur:
        replay=query(cur,'SELECT * FROM dbo.NPDRecipeRequest WHERE CreationKey=?',str(body.CreationKey))
        if replay:
            original=one(cur,"SELECT SnapshotJSON FROM dbo.NPDAudit WHERE Entity='Request' AND RecordID=? AND Action='Create'",replay[0]['ID'])
            if obj(original['SnapshotJSON'])!=body.model_dump(mode='json'):raise HTTPException(409,'This creation key belongs to a different request. Refresh before retrying.')
            return {'row':replay[0],'replayed':True}
        if body.RequestDue<datetime.now(timezone(timedelta(hours=7))).date():raise ValueError('Response due cannot be in the past.')
        selected=[]
        for line in body.Items:
            cur.execute('SELECT ID FROM dbo.OpportunityItem WITH(UPDLOCK,HOLDLOCK) WHERE ID=?',line.OpportunityItemID).fetchone()
            cur.execute('SELECT o.ID FROM dbo.Opportunity o WITH(UPDLOCK,HOLDLOCK) JOIN dbo.OpportunityItem i ON i.OpportunityID=o.ID WHERE i.ID=?',line.OpportunityItemID).fetchone()
            r=one(cur,'SELECT '+OPPORTUNITY_SELECT+' '+OPPORTUNITY_SOURCE+' WHERE i.ID=?',line.OpportunityItemID)
            expected(r,line.RowVersion)
            if cur.execute('SELECT ID FROM dbo.NPDRecipeRequestItem WHERE OpportunityItemID=? AND IsLinked=1',line.OpportunityItemID).fetchone():raise ValueError('This item already has a linked Recipe Request. Close its recipe link before requesting again.')
            if not obj(r['ProductGradeSnapshot']).get('RequiresRecipeConfirmation'):raise ValueError('Enable Recipe confirmation on the Opportunity grade snapshot first.')
            if r['IsMix'] or r['ItemStage']!='Draft' or r['HeaderStage']!='Draft' or not raw_grades(r['ProductGradeSnapshot']):raise ValueError('Choose Draft non-Mix product items or Mix children with maintained Level 1 grades.')
            if selected and r['OpportunityID']!=selected[0]['OpportunityID']:raise ValueError('One recipe request belongs to one Opportunity.')
            if Decimal(str(r['WeightGrams'] or 0))<=0 or Decimal(str(r['AnnualUnit'] or 0))<=0 or r['EstPctAwarded'] is None:raise ValueError('Maintain net weight, annual units and estimated award percentage first.')
            selected.append(r)
        first=selected[0]
        identity=cur.execute('INSERT dbo.NPDRecipeRequest(CreationKey,OpportunityID,OpportunityNumber,CustomerName,RequestNote,RequestDue,RequestedBy) OUTPUT INSERTED.ID VALUES(?,?,?,?,?,?,?)',str(body.CreationKey),first['OpportunityID'],first['OpportunityNumber'],first['CustomerName'],body.RequestNote,body.RequestDue,ctx.user_id).fetchval()
        for r,line in zip(selected,body.Items):
            requirements=obj(r['ProductGradeSnapshot']).get('RecipeRequirements') or {}
            cur.execute('INSERT dbo.NPDRecipeRequestItem(RequestID,OpportunityItemID,ProductID,ProductCode,ProductName,WeightGrams,AnnualUnit,EstPctAwarded,GradeSnapshot,LaunchingDate,SpecialComments) VALUES(?,?,?,?,?,?,?,?,?,?,?)',identity,r['OpportunityItemID'],r['ProductID'],r['ProductCode'],r['ProductName'],r['WeightGrams'],r['AnnualUnit'],r['EstPctAwarded'],r['ProductGradeSnapshot'],r['EstimateDeliveryDate'],requirements.get('SpecialComments'))
        audit(cur,'Request',identity,'Create',body.model_dump(mode='json'),ctx)
        result={'row':one(cur,'SELECT * FROM dbo.NPDRecipeRequest WHERE ID=?',identity)}
    notify('RecipeRequestCreated',ctx.username,identity)
    return result

@router.get('/requests')
def request_list(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=500),search:str=Query('',max_length=200),ctx:AccessContext=Depends(get_access_context),status:str=Query('',max_length=30),created_by:str=Query('',max_length=200),assigned_to:str=Query('',max_length=200),sort:str=Query('[]',max_length=4000)):
    from npd_views import request_order
    access(ctx,'recipe-requests');ordering=request_order(sort)
    if status not in ('','Open','Completed','Closed'):raise HTTPException(422,'Invalid Recipe Request status.')
    with get_raw_cursor() as cur:
        ready(cur);pattern=search+'%'
        summary="""WITH Summary AS (SELECT h.*,u.UserName RequestedByName,
          (SELECT COUNT(*) FROM dbo.NPDRecipeRequestItem i WHERE i.RequestID=h.ID) ItemCount,
          (SELECT COUNT(*) FROM dbo.NPDRecipeRequestItem i WHERE i.RequestID=h.ID AND i.PICUserID IS NULL AND i.IsOpen=1) Unassigned,
          (SELECT COUNT(*) FROM dbo.NPDRecipeRequestItem i WHERE i.RequestID=h.ID AND i.PICUserID=?) AssignedToMe,
          CASE WHEN EXISTS(SELECT 1 FROM dbo.NPDRecipeRequestItem i WHERE i.RequestID=h.ID AND i.IsOpen=1) THEN 'Open'
           WHEN EXISTS(SELECT 1 FROM dbo.NPDRecipeRequestItem i WHERE i.RequestID=h.ID AND i.ActiveSheetID IS NOT NULL) THEN 'Completed' ELSE 'Closed' END Status
          FROM dbo.NPDRecipeRequest h JOIN dbo.Users u ON u.ID=h.RequestedBy)
        """
        source="""FROM Summary h WHERE (RequestNumber LIKE ? OR OpportunityNumber LIKE ? OR CustomerName LIKE ?)
          AND (?='' OR Status=?) AND RequestedByName LIKE ?
          AND (?='' OR EXISTS(SELECT 1 FROM dbo.NPDRecipeRequestItem i JOIN dbo.Users pic ON pic.ID=i.PICUserID WHERE i.RequestID=h.ID AND pic.UserName LIKE ?))"""
        args=(ctx.user_id,pattern,pattern,pattern,status,status,created_by+'%',assigned_to,assigned_to+'%')
        rows=query(cur,summary+'SELECT * '+source+' ORDER BY '+ordering+' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY',*args,(page-1)*page_size,page_size)
        return dict(rows=rows,total=cur.execute(summary+'SELECT COUNT(*) '+source,*args).fetchval())

@router.get('/requests/{request_id}')
def request_read(request_id:int,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'recipe-requests')
    with get_raw_cursor() as cur:
        ready(cur)
        return {'row':one(cur,"SELECT h.*,u.UserName RequestedByName FROM dbo.NPDRecipeRequest h JOIN dbo.Users u ON u.ID=h.RequestedBy WHERE h.ID=?",request_id)}


ITEM_SOURCE="""FROM dbo.NPDRecipeRequestItem i JOIN dbo.NPDRecipeRequest h ON h.ID=i.RequestID
 LEFT JOIN dbo.Users pic ON pic.ID=i.PICUserID"""

@router.get('/requests/{request_id}/items')
def request_items(request_id:int,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'recipe-requests')
    can_read_sheets=allowed(ctx,'recipe-sheets')
    can_read_drafts=ctx.is_admin or bool(ctx.scopes&{'NPD','NPDManager'})
    with get_raw_cursor() as cur:
        ready(cur);rows=query(cur,"""SELECT i.*,h.RequestNumber,h.RequestDue,pic.UserName PIC,
          CASE WHEN i.IsOpen=1 AND EXISTS(SELECT 1 FROM dbo.OpportunityItem held WHERE held.ID=i.OpportunityItemID AND held.Stage='On hold') THEN 'On hold'
               WHEN latest.ApprovalStatus='Pending' THEN 'Submitted'
               WHEN latest.ApprovalStatus='Approved' AND latest.SalesReviewStatus='Pending' THEN 'Awaiting Sales'
               WHEN i.IsOpen=1 AND latest.ApprovalStatus='Returned' THEN 'Returned'
               WHEN i.IsOpen=1 AND i.PICUserID IS NOT NULL THEN 'Assigned'
               WHEN i.IsOpen=1 THEN 'Open' WHEN i.ActiveSheetID IS NOT NULL THEN 'Approved' ELSE 'Closed' END Status,
          latest.ID LatestSheetID,latest.SheetNumber LatestSheetNumber,
          latest.Status LatestSheetStatus,latest.ApprovalStatus LatestSheetApprovalStatus,latest.SalesReviewStatus LatestSheetSalesReviewStatus,
          latest.ApprovedAt LatestSheetApprovedAt,approver.UserName LatestSheetApprovedByName,
          (SELECT oi.RecipeSampleRequired FROM dbo.OpportunityItem oi WHERE oi.ID=i.OpportunityItemID) RecipeSampleRequired,(SELECT oi.RecipeSampleNote FROM dbo.OpportunityItem oi WHERE oi.ID=i.OpportunityItemID) RecipeSampleNote,(SELECT oi.RecipeSampleDate FROM dbo.OpportunityItem oi WHERE oi.ID=i.OpportunityItemID) RecipeSampleDate,approved.ID ApprovedSheetID,approved.SheetNumber ActiveSheetNumber,
          (SELECT s.ID,s.SheetNumber,s.RecipeCode,s.Revision,s.Status,s.ApprovalStatus,s.SalesReviewStatus,s.CreatedAt,s.UpdatedAt,s.SubmittedAt,s.ApprovedAt,
             COALESCE(JSON_VALUE(created.SnapshotJSON,'$.PIC'),pic.UserName) PIC,
             reviewer.UserName ApprovedByName,CAST(CASE WHEN s.ID=i.ActiveSheetID AND i.IsLinked=1 AND s.ApprovalStatus='Approved' THEN 1 ELSE 0 END AS BIT) IsCurrentApproved
           FROM dbo.NPDRecipeSheet s LEFT JOIN dbo.Users reviewer ON reviewer.ID=s.ApprovedBy
           OUTER APPLY (SELECT TOP(1) a.SnapshotJSON FROM dbo.NPDAudit a
              WHERE a.Entity='Sheet' AND a.RecordID=s.ID AND a.Action='Create' ORDER BY a.ID) created
           WHERE s.RequestItemID=i.ID AND ?=1 AND (?=1 OR s.ApprovalStatus='Approved')
           ORDER BY s.Revision DESC FOR JSON PATH) SheetVersions,
          CAST(CASE WHEN EXISTS(SELECT 1 FROM dbo.NPDRecipeSheet s WHERE s.RequestItemID=i.ID AND (s.ApprovalStatus<>'Approved' OR s.SalesReviewStatus='Pending')) THEN 1 ELSE 0 END AS BIT) HasWorkingSheet
          """+ITEM_SOURCE+""" OUTER APPLY (SELECT TOP(1) s.ID,s.SheetNumber,s.Status,s.ApprovalStatus,s.SalesReviewStatus,s.ApprovedBy,s.ApprovedAt
           FROM dbo.NPDRecipeSheet s WHERE s.RequestItemID=i.ID ORDER BY s.Revision DESC) latest
           LEFT JOIN dbo.Users approver ON approver.ID=latest.ApprovedBy
           LEFT JOIN dbo.NPDRecipeSheet approved ON approved.ID=i.ActiveSheetID AND approved.RequestItemID=i.ID AND approved.ApprovalStatus='Approved'
           WHERE h.ID=? ORDER BY i.ID""",bool(can_read_sheets),bool(can_read_drafts),request_id)
        for r in rows:
            r['EstimatedAwardedMT']=str(awarded_mt(r));r['Grades']=raw_grades(r['GradeSnapshot'])
            r['SheetVersions']=obj(r['SheetVersions'],[])
            r['CanAssignPIC']=bool(r['IsOpen'] and r['IsLinked'] and r.get('LatestSheetApprovalStatus') not in ('Pending','Approved'))
        return {'rows':rows}

class Assignment(BaseModel):
    model_config=ConfigDict(extra='forbid')
    RowVersion:str
    PICUserID:int=Field(ge=1)

class CloseItem(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True)
    RowVersion:str
    Comment:str=Field(min_length=1,max_length=2000)

@router.post('/request-items/{item_id}/close')
def close_item(item_id:int,body:CloseItem,ctx:AccessContext=Depends(get_access_context)):
    manager(ctx)
    with transaction(ctx) as cur:
        row=one(cur,'SELECT * FROM dbo.NPDRecipeRequestItem WHERE ID=?',item_id);expected(row,body.RowVersion)
        if cur.execute("SELECT ID FROM dbo.NPDRecipeSheet WHERE RequestItemID=? AND (ApprovalStatus='Pending' OR SalesReviewStatus='Pending')",item_id).fetchone():
            raise HTTPException(409,'Resolve the pending manager or Sales review before closing this request item.')
        cur.execute('UPDATE dbo.NPDRecipeRequestItem SET IsOpen=0,IsLinked=0 WHERE ID=?',item_id)
        audit(cur,'RequestItem',item_id,'Close',{'Comment':body.Comment},ctx)
        return {'row':one(cur,'SELECT * FROM dbo.NPDRecipeRequestItem WHERE ID=?',item_id)}

@router.post('/request-items/{item_id}/assign')
def assign(item_id:int,body:Assignment,ctx:AccessContext=Depends(get_access_context)):
    manager(ctx)
    with transaction(ctx) as cur:
        row=one(cur,'SELECT * FROM dbo.NPDRecipeRequestItem WITH(UPDLOCK,HOLDLOCK) WHERE ID=?',item_id);expected(row,body.RowVersion)
        if not row['IsOpen'] or not row['IsLinked']:raise HTTPException(409,'Closed or approved request items cannot be reassigned. Start a new recipe revision first.')
        if body.PICUserID not in {r['ID'] for r in eligible_members(cur)}:
            raise ValueError('Choose an active NPD member with Recipe Code edit access.')
        if cur.execute("SELECT ID FROM dbo.NPDRecipeSheet WHERE RequestItemID=? AND (ApprovalStatus='Pending' OR SalesReviewStatus='Pending')",item_id).fetchone():raise HTTPException(409,'Resolve the pending manager or Sales review before reassigning this item.')
        cur.execute('UPDATE dbo.NPDRecipeRequestItem SET PICUserID=?,AssignedBy=?,AssignedAt=SYSUTCDATETIME() WHERE ID=?',body.PICUserID,ctx.user_id,item_id)
        result=one(cur,'SELECT * FROM dbo.NPDRecipeRequestItem WHERE ID=?',item_id);audit(cur,'RequestItem',item_id,'Assign',result,ctx)
    if row['PICUserID']!=body.PICUserID:notify('RecipeAssigned',ctx.username,item_id)
    return {'row':result}

# A recipe without a request (RequestItemID NULL, migration 170) belongs to its creator and has no product, quantity or prices.
SHEET_SOURCE="""FROM dbo.NPDRecipeSheet s LEFT JOIN dbo.NPDRecipeRequestItem i ON i.ID=s.RequestItemID
 LEFT JOIN dbo.NPDRecipeRequest h ON h.ID=i.RequestID LEFT JOIN dbo.Users pic ON pic.ID=CASE WHEN s.RequestItemID IS NULL THEN s.CreatedBy ELSE i.PICUserID END
 LEFT JOIN dbo.Users approver ON approver.ID=s.ApprovedBy LEFT JOIN dbo.Users code_approver ON code_approver.ID=s.CodeApprovedBy
 LEFT JOIN dbo.NPDRecipe recipe ON recipe.ID=s.RecipeID LEFT JOIN dbo.RecipeCategory category ON category.ID=recipe.CategoryID"""
SHEET_SELECT="""s.*,recipe.CategoryID RecipeCategoryID,category.CategoryName RecipeCategory,recipe.Description NPDDescription,category.Status RecipeCategoryStatus,i.OpportunityItemID,pic.ID PICUserID,pic.UserName PIC,CASE WHEN s.ApprovalStatus='Approved' THEN approver.UserName END ApprovedByName,
 CASE WHEN s.CodeStatus='Approved' THEN code_approver.UserName END CodeApprovedByName,h.RequestNumber,h.RequestDue,i.ProductCode,i.ProductName,i.WeightGrams,i.AnnualUnit,i.EstPctAwarded,
 COALESCE(i.GradeSnapshot,s.ManualGrades) GradeSnapshot,i.LaunchingDate,i.SpecialComments,i.ActiveSheetID,(SELECT oi.RecipeSampleRequired FROM dbo.OpportunityItem oi WHERE oi.ID=i.OpportunityItemID) RecipeSampleRequired,(SELECT oi.RecipeSampleNote FROM dbo.OpportunityItem oi WHERE oi.ID=i.OpportunityItemID) RecipeSampleNote,(SELECT oi.RecipeSampleDate FROM dbo.OpportunityItem oi WHERE oi.ID=i.OpportunityItemID) RecipeSampleDate,
 CAST(CASE WHEN s.RequestItemID IS NULL THEN 1 ELSE i.IsOpen END AS BIT) IsOpen,CAST(CASE WHEN s.RequestItemID IS NULL THEN 1 ELSE i.IsLinked END AS BIT) IsLinked"""

def manual(row):return 'RequestItemID' in row and row['RequestItemID'] is None

def sheet_row(cur,identity):
    row=one(cur,'SELECT '+SHEET_SELECT+' '+SHEET_SOURCE+' WHERE s.ID=?',identity)
    if row.get('ExchangeRateVNDPerUSD') is None and not manual(row):
        row['ExchangeRateVNDPerUSD']=one(cur,'SELECT '+OPPORTUNITY_SELECT+' '+OPPORTUNITY_SOURCE+' WHERE i.ID=?',row['OpportunityItemID'])['ExchangeRateVNDPerUSD']
    return row

def owner(ctx,item):
    access(ctx,'recipe-sheets',True)
    if not item.get('IsLinked',True):raise HTTPException(409,'The recipe link is closed. Create a new Recipe Request.')
    if not item.get('PICUserID'):raise HTTPException(409,'Assign an NPD member before creating a Recipe Sheet.')
    if not ctx.is_admin and item['PICUserID']!=ctx.user_id:raise HTTPException(403,'Only the assigned NPD member can edit this recipe.')
    if not item.get('IsOpen') and not item.get('ActiveSheetID'):raise HTTPException(409,'This request item is closed. Create a new request.')

def all_prices(cur,lines=None):
    """Active ingredient prices. With lines, only those the sheet can use: its ingredients' prices and any
    price a line has pinned (so a stale selection is still explained). Pricing a sheet no longer reads every
    price in the master on each automatic recalculation."""
    where=" WHERE p.Status='Active' AND b.Status='Active' AND u.Status='Active'";params=[]
    if lines is not None:
        ingredients=sorted({l.IngredientID for l in lines if l.IngredientID});pinned=sorted({l.PriceID for l in lines if l.PriceID})
        where+=' AND (p.IngredientID IN (SELECT CAST(value AS INT) FROM OPENJSON(?)) OR p.ID IN (SELECT CAST(value AS INT) FROM OPENJSON(?)))'
        params=[json.dumps(ingredients),json.dumps(pinned)]
    rows=query(cur,'SELECT '+PRICE_SELECT+' '+PRICE_SOURCE+where,*params)
    for r in rows:
        r['EffectiveFrom']=date.fromisoformat(r['EffectiveFrom'])
        r['EffectiveTo']=date.fromisoformat(r['EffectiveTo']) if r['EffectiveTo'] else None
    return rows

def calculation(cur,row,lines,status,exchange_rate=None,details=None,prices_required=True):
    priced=not manual(row)
    if priced:
        opportunity=one(cur,'SELECT '+OPPORTUNITY_SELECT+' '+OPPORTUNITY_SOURCE+' WHERE i.ID=?',row['OpportunityItemID'])
        opportunity['ExchangeRateVNDPerUSD']=exchange_rate if exchange_rate is not None else row.get('ExchangeRateVNDPerUSD') or opportunity['ExchangeRateVNDPerUSD']
    else:
        opportunity={};lines=[RecipeLine(**l.model_dump(include={'Kind','GradePath','IngredientID','RatioPct','LossPct','BufferRatioPct','IngredientNote','Note'})) for l in lines]
    ingredients=query(cur,"SELECT i.ID,i.IngredientCode,i.Description,i.GradeNature,i.Origin,i.Status,i.RowVersion IngredientVersion,"+INGREDIENT_VENDOR+" SupplierID FROM dbo.NPDIngredient i JOIN dbo.UoM u ON u.ID=i.BaseUoMID WHERE u.Status='Active' AND u.Category='Weight/Mass' AND u.BaseFactor>0")
    from recipe_levels import RecipeDetails,flatten
    captured=details if details is not None else obj(row.get('CalculationJSON')).get('RecipeDetails')
    level_issues=[]
    if captured is not None:
        captured=captured if isinstance(captured,RecipeDetails) else RecipeDetails(**captured)
        chosen={level.ProcessTypeID for nut in captured.Nuts for level in nut.Levels if level.ProcessTypeID}
        if chosen and len(query(cur,'SELECT ID FROM dbo.LossProcessMaster WHERE ID IN (SELECT CAST(value AS INT) FROM OPENJSON(?))',json.dumps(sorted(chosen))))!=len(chosen):
            raise ValueError('Choose Process Types from Process Type Master.')
        lines,level_issues=flatten(captured,row['GradeSnapshot'],lines,ready=status!='Draft')
    vendors=query(cur,"SELECT ID,VendorName,Status FROM dbo.Vendor")
    if priced:
        # A direct ingredient price also uses the vendor in Ingredients Master.
        active={v['ID'] for v in vendors if v['Status']=='Active'};master={i['ID']:i['SupplierID'] for i in ingredients if i['SupplierID']}
        lines=[l.model_copy(update={'DirectVendorID':master[l.IngredientID] if master[l.IngredientID] in active else None})
            if l.Kind=='Seasoning' and l.IngredientID in master and (l.PriceMode=='Direct' or l.DirectPricePerKg is not None) else l for l in lines]
    result=evaluate(lines,row,all_prices(cur,lines) if priced else [],opportunity,ready=status!='Draft',ingredients=ingredients,vendors=vendors,prices_required=prices_required,priced=priced)
    if captured is not None:
        result['RecipeDetails']=captured.model_dump(mode='json')
        result['Issues']=level_issues+result['Issues']
        grades={g['GradePath']:Decimal(g['RatioPct']) for g in raw_grades(row['GradeSnapshot'])}
        total=sum((grades[n.GradePath] for n in captured.Nuts),Decimal(0))
        differs=bool(priced and total and any(abs(n.BlendRatioPct-grades[n.GradePath]/total*100)>Decimal('.000001') for n in captured.Nuts))
        result['GradeRatiosDiffer']=differs
        result['Warnings']=['Nut blend proportions differ from Product Grades. TCB grade proportions are unchanged; review them separately.'] if differs else []
    return result

@router.get('/sheets')
def sheet_list(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=200),search:str=Query('',max_length=200),ctx:AccessContext=Depends(get_access_context),pic:str='',status:Literal['','Draft','Price Ready','Final','Pending','Approved','Returned']='',sort:str=''):
    access(ctx,'recipe-sheets')
    columns={'ID':'s.ID','SheetNumber':'s.ID','RecipeCode':'s.RecipeCode','RecipeCategory':'category.CategoryName','NPDDescription':'recipe.Description','RequestNumber':'h.ID','ProductCode':'i.ProductCode','ProductName':'i.ProductName','PIC':'pic.UserName','Status':'s.Status','ApprovalStatus':'s.ApprovalStatus','Revision':'s.Revision','ApprovedByName':'approver.UserName'}
    order='s.ID DESC'
    if sort:
        try:
            rules=json.loads(sort)
            if not isinstance(rules,list) or not 1<=len(rules)<=len(columns):raise ValueError()
            if len({columns.get(r['column']) for r in rules})!=len(rules):raise ValueError()
            if any(r['column'] not in columns or r['direction'] not in ('asc','desc') for r in rules):raise ValueError()
            order=','.join(columns[r['column']]+' '+r['direction'].upper() for r in rules)
            if not any(columns[r['column']]=='s.ID' for r in rules):order+=',s.ID DESC'
        except (ValueError,TypeError,KeyError):raise HTTPException(422,'Choose valid Recipe Sheet sort columns and directions.')
    if len(pic)>200:raise HTTPException(422,'PIC filter is too long.')
    with get_raw_cursor() as cur:
        ready(cur);pattern=search+'%';source=SHEET_SOURCE+' WHERE s.RequestItemID IS NOT NULL AND (s.SheetNumber LIKE ? OR s.RecipeCode LIKE ? OR recipe.Description LIKE ? OR h.RequestNumber LIKE ? OR i.ProductCode LIKE ? OR i.ProductName LIKE ?)'
        params=6*[pattern]
        if pic:source+=' AND pic.UserName LIKE ?';params.append(pic+'%')
        if status:
            source+=' AND '+('s.ApprovalStatus' if status in ('Pending','Approved','Returned') else 's.Status')+'=?';params.append(status)
        if not ctx.is_admin and not ctx.scopes&{'NPD','NPDManager'}:source+=" AND s.ApprovalStatus='Approved'"
        return dict(rows=query(cur,'SELECT '+SHEET_SELECT+' '+source+' ORDER BY '+order+' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY',*params,(page-1)*page_size,page_size),total=cur.execute('SELECT COUNT(*) '+source,*params).fetchval())

CODE_COLUMNS={'RecipeCode':'s.RecipeCode','RecipeCategory':'category.CategoryName','NPDDescription':'recipe.Description','PIC':'pic.UserName','ApprovalStatus':'s.CodeStatus','ApprovedByName':'code_approver.UserName','SheetCount':'used.SheetCount'}

@router.get('/sheets/codes')
def code_list(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=200),search:str=Query('',max_length=200),pic:str=Query('',max_length=200),status:Literal['','Draft','Pending','Approved','Returned']='',sort:str='',ctx:AccessContext=Depends(get_access_context)):
    """One row per Recipe Code version, without request or price data. Its ID is the record that defines the recipe: the approved one first.

    A new version without a request keeps its source's code until it is changed, so each one being worked on has its own row."""
    access(ctx,'recipe-sheets')
    order='s.RecipeCode DESC,s.ID DESC'
    if sort:
        try:
            rules=json.loads(sort)
            if not isinstance(rules,list) or len({r['column'] for r in rules})!=len(rules) or not rules or any(r['direction'] not in ('asc','desc') for r in rules):raise ValueError()
            order=','.join(CODE_COLUMNS[r['column']]+' '+r['direction'].upper() for r in rules)+',s.ID DESC'
        except (ValueError,TypeError,KeyError):raise HTTPException(422,'Choose valid Recipe Code sort columns and directions.')
    internal=ctx.is_admin or bool(ctx.scopes&{'NPD','NPDManager'})
    with get_raw_cursor() as cur:
        ready(cur);pattern=search+'%'
        codes="""WITH Codes AS (SELECT s.ID,ROW_NUMBER() OVER(PARTITION BY s.RecipeCode,CASE WHEN s.RequestItemID IS NULL AND s.CodeStatus<>'Approved' THEN s.ID ELSE 0 END
           ORDER BY CASE s.CodeStatus WHEN 'Approved' THEN 0 ELSE 1 END,CASE s.ApprovalStatus WHEN 'Approved' THEN 0 ELSE 1 END,s.ReusedSheetID,s.ID) n FROM dbo.NPDRecipeSheet s WHERE s.RecipeCode IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM dbo.NPDRecipeSheet c WHERE c.ID=s.ReusedSheetID AND c.RequestItemID IS NULL AND c.CodeStatus<>'Approved')) """
        source=SHEET_SOURCE+""" JOIN Codes ON Codes.ID=s.ID AND Codes.n=1
          CROSS APPLY (SELECT COUNT(*) SheetCount FROM dbo.NPDRecipeSheet u WHERE u.RecipeCode=s.RecipeCode AND u.RequestItemID IS NOT NULL AND (s.RequestItemID IS NOT NULL OR s.CodeStatus='Approved' OR u.ReusedSheetID=s.ID) AND (?=1 OR u.ApprovalStatus='Approved')) used
          WHERE (s.RecipeCode LIKE ? OR recipe.Description LIKE ?)"""
        params=[int(internal),pattern,pattern]
        if pic:source+=' AND pic.UserName LIKE ?';params.append(pic+'%')
        if status:source+=' AND s.CodeStatus=?';params.append(status)
        if not internal:source+=" AND s.ApprovalStatus='Approved'"
        rows=query(cur,codes+"""SELECT s.ID,s.RowVersion,s.RecipeCode,category.CategoryName RecipeCategory,recipe.Description NPDDescription,pic.UserName PIC,s.CodeStatus ApprovalStatus,CASE WHEN s.CodeStatus='Approved' THEN code_approver.UserName END ApprovedByName,used.SheetCount,
          s.LinesJSON,COALESCE(i.GradeSnapshot,s.ManualGrades) GradeSnapshot """+source+' ORDER BY '+order+' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY',*params,(page-1)*page_size,page_size)
        for r in rows:
            used={l['GradePath'] for l in obj(r.pop('LinesJSON'),[]) if l['Kind']=='Raw'}
            r['Nuts']=', '.join(g['Description'] for g in raw_grades(r.pop('GradeSnapshot')) if g['GradePath'] in used)
        return dict(rows=rows,total=cur.execute(codes+'SELECT COUNT(*) '+source,*params).fetchval())

@router.get('/sheets/sources')
def sheet_sources(search:str=Query('',max_length=200),item_id:int|None=Query(None,ge=1),ctx:AccessContext=Depends(get_access_context)):
    """Approved recipes to copy a nut from; with item_id, the Recipe Codes that request item can select: approved ones, and those created without a request that still need their approval."""
    access(ctx,'recipe-sheets',True)
    pattern='%'+''.join('['+c+']' if c in '[%_' else c for c in search.strip())+'%'
    with get_raw_cursor() as cur:
        ready(cur)
        rows=query(cur,"""WITH Codes AS (SELECT s.ID,ROW_NUMBER() OVER(PARTITION BY COALESCE(s.RecipeCode,s.SheetNumber),CASE s.CodeStatus WHEN 'Approved' THEN 0 ELSE s.ID END ORDER BY s.ReusedSheetID,s.ID) n FROM dbo.NPDRecipeSheet s
           WHERE s.CodeStatus='Approved' OR ?=1 AND s.RequestItemID IS NULL AND NOT EXISTS(SELECT 1 FROM dbo.NPDRecipeSheet o WHERE o.RecipeSignature=s.RecipeSignature AND o.CodeStatus='Approved'))
          SELECT TOP(500) """+SHEET_SELECT+' '+SHEET_SOURCE+""" JOIN Codes ON Codes.ID=s.ID AND Codes.n=1
          WHERE (COALESCE(s.RecipeCode,s.SheetNumber) LIKE ? OR recipe.Description LIKE ? OR i.ProductName LIKE ? OR s.CodeStatus LIKE ?) AND (?=0 OR s.RecipeCode IS NOT NULL AND category.Status='Active')
          ORDER BY CASE WHEN s.RecipeCode IS NULL THEN 1 ELSE 0 END,recipe.Description,s.RecipeVersion DESC,s.ID DESC""",int(item_id is not None),pattern,pattern,pattern,pattern,int(item_id is not None))
        if item_id:
            target=recipe_codes.grades(one(cur,'SELECT GradeSnapshot FROM dbo.NPDRecipeRequestItem WHERE ID=?',item_id)['GradeSnapshot']);parents=grade_parents(cur)
            rows=[r for r in rows if reuse_paths(r,target,parents)]
        return {'rows':[dict(ID=r['ID'],ApprovalStatus=r['CodeStatus'],SheetNumber=r['RecipeCode'] or r['SheetNumber'],RecipeCategory=r['RecipeCategory'],NPDDescription=r['NPDDescription'] or r['ProductName'],
            Grades=raw_grades(r['GradeSnapshot']),Lines=obj(r['LinesJSON'],[]),RecipeDetails=obj(r['CalculationJSON']).get('RecipeDetails')) for r in rows[:50]],'total':len(rows)}

def grade_parents(cur):return dict(tuple(r) for r in cur.execute('SELECT ID,ParentGradeID FROM dbo.RawGrade').fetchall())

def reuse_paths(source,target,parents):
    used=[l['GradePath'] for l in obj(source['LinesJSON'],[]) if l['Kind']=='Raw']
    return recipe_codes.match_nuts(used,recipe_codes.grades(source['GradeSnapshot']),target,parents)

@router.get('/sheets/{sheet_id}')
def sheet_read(sheet_id:int,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'recipe-sheets')
    with get_raw_cursor() as cur:
        ready(cur);row=sheet_row(cur,sheet_id)
        if not ctx.is_admin and not ctx.scopes&{'NPD','NPDManager'} and row['ApprovalStatus']!='Approved':raise HTTPException(403,'Only approved recipes are available outside NPD.')
        match=recipe_codes.duplicate(cur,row,row['RecipeID'],row['RecipeSignature']) if row['RecipeSignature'] and row['CodeStatus']!='Approved' and not row['ReusedSheetID'] else None
        # Recipe Sheets that use this Recipe Code. One created without a request and not yet approved is used only by the sheets that selected it.
        sheets=[] if not row['RecipeCode'] else query(cur,"SELECT TOP(50) ID,SheetNumber,ApprovalStatus FROM dbo.NPDRecipeSheet WHERE RecipeCode=? AND RequestItemID IS NOT NULL AND (?=0 OR ReusedSheetID=?) AND (?=1 OR ApprovalStatus='Approved') ORDER BY ID DESC",
            row['RecipeCode'],int(manual(row) and row['ApprovalStatus']!='Approved'),sheet_id,int(ctx.is_admin or bool(ctx.scopes&{'NPD','NPDManager'})))
        source=open_code(cur,row)
        return {'linkedCode':{k:source[k] for k in ('ID','PICUserID','PIC','CodeStatus','CodeComment')} if source else None,'row':row,'lines':obj(row['LinesJSON'],[]),'calculation':obj(row['CalculationJSON']),'duplicate':match,'sheets':sheets}

class NewSheet(BaseModel):
    model_config=ConfigDict(extra='forbid')
    CreationKey:UUID
    RowVersion:str
    # Select this Recipe Code instead of creating a new one.
    ReuseSheetID:int|None=Field(None,ge=1)

class ReuseSheet(BaseModel):
    model_config=ConfigDict(extra='forbid')
    RowVersion:str
    # Null stops reusing: the recipe can then be edited, and a change gets its own version or Recipe Code.
    ReuseSheetID:int|None=Field(None,ge=1)
    # With no ReuseSheetID: start a blank recipe that gets its own Recipe Code when it is saved.
    NewRecipe:bool=False

def approved_code(cur,identity):
    source=one(cur,'SELECT '+SHEET_SELECT+' '+SHEET_SOURCE+' WHERE s.ID=?',identity)
    if source['CodeStatus']!='Approved' or not source['RecipeCode']:raise HTTPException(409,'Choose an approved Recipe Code. Refresh the list.')
    return source

def open_code(cur,row):
    """The Recipe Code without a request that this sheet selected, while it is not approved yet."""
    source=sheet_row(cur,row['ReusedSheetID']) if row['ReusedSheetID'] else None
    return source if source and manual(source) and source['CodeStatus']!='Approved' else None

def stamp(value):return datetime.fromisoformat(value) if value else None

def use_recipe(cur,row,source,lines,details,reused=None):
    """Put a recipe, without its prices, on a working sheet. The sheet takes its Recipe Code and version."""
    from recipe_levels import RecipeDetails
    result=calculation(cur,{**row,'CalculationJSON':None},[RecipeLine(**l) for l in lines],'Draft',None,RecipeDetails(**details) if details else None,prices_required=False)
    saved=[{k:v for k,v in line.items() if k in RecipeLine.model_fields} for line in result['Lines']]
    # A selected Recipe Code brings its approval; any other copy needs its own.
    approval=(source['CodeStatus'],source['CodeApprovedBy'],stamp(source['CodeApprovedAt'])) if reused else ('Draft',None,None)
    cur.execute("UPDATE dbo.NPDRecipeSheet SET Status='Draft',ApprovalStatus='Draft',SalesReviewStatus='Not submitted',ReviewComment=NULL,LinesJSON=?,CalculationJSON=?,CodeStatus=?,CodeSubmittedBy=NULL,CodeSubmittedAt=NULL,CodeApprovedBy=?,CodeApprovedAt=?,CodeComment=NULL,RecipeID=?,RecipeVersion=?,RecipeCode=?,RecipeSignature=?,ReusedSheetID=? WHERE ID=?",
        document(saved),document(result),*approval,source['RecipeID'],source['RecipeVersion'],source['RecipeCode'],recipe_codes.signature(result['Lines'],row['GradeSnapshot']),reused,row['ID'])

def keep_code(cur,row,ctx):
    """Before a sheet leaves a Recipe Code that only it uses, keep that code as a Recipe Code without a request.

    It keeps its number, recipe and approval, without prices. One that is not approved becomes a Draft that its PIC can submit."""
    approved=row['CodeStatus']=='Approved'
    if not row['RecipeCode'] or cur.execute("SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE RecipeCode=? AND ID<>? AND (?=0 OR CodeStatus='Approved')",row['RecipeCode'],row['ID'],int(approved)).fetchone():return None
    nuts=recipe_codes.grades(row['GradeSnapshot']);ids=list(nuts.values())
    if not all(isinstance(i,int) for i in ids):raise ValueError('The nuts of '+row['RecipeCode']+' are not linked to Raw Grade Master, so it cannot be kept. Return the sheet to NPD.')
    snapshot=recipe_codes.nut_snapshot(cur,ids,ids)
    lines,details=recipe_codes.composition(row,{p:'0/'+str(i) for p,i in nuts.items()})
    from uuid import uuid4
    identity=cur.execute('INSERT dbo.NPDRecipeSheet(CreationKey,Revision,LinesJSON,CreatedBy,SeasoningLossPct,ManualGrades) OUTPUT INSERTED.ID VALUES(?,1,?,?,0,?)',str(uuid4()),document(lines),row.get('PICUserID') or ctx.user_id,document(snapshot)).fetchval()
    use_recipe(cur,sheet_row(cur,identity),row,lines,details)
    if approved:
        cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus='Approved',ApprovedBy=?,ApprovedAt=?,CodeStatus='Approved',CodeApprovedBy=?,CodeApprovedAt=? WHERE ID=?",
            *2*(row['CodeApprovedBy'],stamp(row['CodeApprovedAt'])),identity)
    kept=sheet_row(cur,identity);audit(cur,'Sheet',identity,'KeepRecipeCode',kept,ctx);return kept

def new_recipe(cur,row):
    """Replace the sheet's recipe with its request's nuts only and drop its Recipe Code. Saving numbers it again."""
    lines=[dict(Kind='Raw',GradePath=g['GradePath'],RatioPct=g['RatioPct'],LossPct='0') for g in raw_grades(row['GradeSnapshot'])]
    if not lines:raise ValueError('The request needs captured Level 1 grades before creating a recipe.')
    details=dict(Nuts=[dict(GradePath=l['GradePath'],BlendRatioPct=l['RatioPct'],Levels=[{}]) for l in lines])
    use_recipe(cur,row,dict(RecipeID=None,RecipeVersion=None,RecipeCode=None),lines,details)
    cur.execute('UPDATE dbo.NPDRecipeSheet SET RecipeSignature=NULL WHERE ID=?',row['ID'])

def reuse(cur,row,identity):
    source=sheet_row(cur,identity)
    if not manual(source) or not source['RecipeCode']:source=approved_code(cur,identity)
    elif source['CodeStatus']!='Approved':official_duplicate(cur,source)
    if source['RecipeCategoryStatus']!='Active':raise ValueError('The Category of '+source['RecipeCode']+' is blocked.')
    paths=reuse_paths(source,recipe_codes.grades(row['GradeSnapshot']),grade_parents(cur))
    if not paths:raise ValueError('The nut types of '+source['RecipeCode']+' do not match this request item.')
    use_recipe(cur,row,source,*recipe_codes.composition(source,paths),reused=source['ReusedSheetID'] or source['ID'])

def official_duplicate(cur,source):
    match=recipe_codes.duplicate(cur,source,source['RecipeID'],source['RecipeSignature'])
    if match and match['Official']:raise HTTPException(409,recipe_codes.duplicate_message(match))

def update_linked(cur,code_id,ctx):
    """Copy a saved Recipe Code without a request to the open sheets that selected it. They keep their own prices and return to Draft."""
    source=sheet_row(cur,code_id);parents=grade_parents(cur)
    price=set(RecipeLine.model_fields)-{'Kind','GradePath','IngredientID','RatioPct','LossPct','BufferRatioPct'}
    key=lambda line:(line['Kind'],line['GradePath'] if line['Kind']=='Raw' else line['IngredientID'])
    for (identity,) in cur.execute("SELECT s.ID FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem i ON i.ID=s.RequestItemID WHERE s.ReusedSheetID=? AND i.IsLinked=1 AND s.ApprovalStatus IN ('Draft','Returned')",code_id).fetchall():
        row=sheet_row(cur,identity);paths=reuse_paths(source,recipe_codes.grades(row['GradeSnapshot']),parents)
        if not paths:raise HTTPException(409,'Recipe Sheet '+row['SheetNumber']+' uses this Recipe Code, and its product does not have these nut types.')
        lines,details=recipe_codes.composition(source,paths)
        prices={key(line):{k:v for k,v in line.items() if k in price} for line in obj(row['LinesJSON'],[])}
        use_recipe(cur,row,source,[{**line,**prices.get(key(line),{})} for line in lines],details,reused=code_id)
        cur.execute('UPDATE dbo.NPDRecipeSheet SET UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ID=?',ctx.user_id,identity)
        audit(cur,'Sheet',identity,'RecipeCodeChanged',sheet_row(cur,identity),ctx)

@router.post('/sheets/{sheet_id}/reuse')
def sheet_reuse(sheet_id:int,body:ReuseSheet,ctx:AccessContext=Depends(get_access_context)):
    with transaction(ctx,sheet_item(sheet_id)) as cur:
        row=sheet_row(cur,sheet_id)
        if manual(row):raise HTTPException(409,'Only a Recipe Sheet can select a Recipe Code.')
        # A manager may also apply another Recipe Code to a submitted sheet: it goes back to Draft for its prices.
        sheet_editor(ctx,row);expected(row,body.RowVersion)
        if body.ReuseSheetID and body.NewRecipe:raise HTTPException(422,'Choose a Recipe Code or a new recipe, not both.')
        if row['ApprovalStatus']=='Pending' and not body.ReuseSheetID:raise HTTPException(409,'Return the sheet before editing its recipe as a new version.')
        recipe_codes.lock(cur);code_open(row)
        # A Recipe Code is never removed: the one this sheet leaves is kept for later use.
        if body.ReuseSheetID or body.NewRecipe or row['CodeStatus']=='Approved':keep_code(cur,row,ctx)
        if body.ReuseSheetID:reuse(cur,row,body.ReuseSheetID)
        elif body.NewRecipe:new_recipe(cur,row)
        else:cur.execute("UPDATE dbo.NPDRecipeSheet SET ReusedSheetID=NULL,CodeStatus='Draft',CodeSubmittedBy=NULL,CodeSubmittedAt=NULL,CodeApprovedBy=NULL,CodeApprovedAt=NULL,CodeComment=NULL WHERE ID=?",sheet_id)
        cur.execute('UPDATE dbo.NPDRecipeSheet SET UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ID=?',ctx.user_id,sheet_id)
        result=sheet_row(cur,sheet_id)
        audit(cur,'Sheet',sheet_id,'Reuse' if body.ReuseSheetID else 'NewRecipe' if body.NewRecipe else 'StopReuse',result,ctx);return {'row':result}

class NewRecipe(BaseModel):
    """A Recipe Code without a request: a Category, NPD Description and nuts, or a new version of an approved one."""
    model_config=ConfigDict(extra='forbid')
    CreationKey:UUID
    RecipeCategoryID:int|None=Field(None,ge=1)
    NPDDescription:str|None=Field(None,max_length=300)
    # The 4-digit number typed by NPD; omitted = the next one of the Category.
    RecipeNo:int|None=Field(None,ge=1,le=9999)
    RawGradeIDs:list[int]=Field(default_factory=list,max_length=50)
    SourceSheetID:int|None=Field(None,ge=1)

@router.post('/sheets')
def recipe_create(body:NewRecipe,ctx:AccessContext=Depends(get_access_context)):
    access(ctx,'recipe-sheets',True)
    with transaction(ctx) as cur:
        replay=query(cur,'SELECT ID,RequestItemID,CreatedBy FROM dbo.NPDRecipeSheet WHERE CreationKey=?',str(body.CreationKey))
        if replay:
            if replay[0]['RequestItemID'] or replay[0]['CreatedBy']!=ctx.user_id:raise HTTPException(409,'Creation key belongs to another recipe.')
            return {'row':sheet_row(cur,replay[0]['ID'])}
        source=approved_code(cur,body.SourceSheetID) if body.SourceSheetID else None
        if source:
            nuts=recipe_codes.grades(source['GradeSnapshot']);paths={l['GradePath']:nuts.get(l['GradePath']) for l in obj(source['LinesJSON'],[]) if l['Kind']=='Raw'}
            if not all(isinstance(i,int) for i in paths.values()):raise ValueError('The nuts of '+source['RecipeCode']+' are not linked to Raw Grade Master. Create a new Recipe Code instead.')
            snapshot=recipe_codes.nut_snapshot(cur,list(paths.values()))
            lines,details=recipe_codes.composition(source,{p:'0/'+str(i) for p,i in paths.items()})
        else:
            snapshot=recipe_codes.nut_snapshot(cur,body.RawGradeIDs)
            lines=[dict(Kind='Raw',GradePath=g['GradePath'],RatioPct=g['RatioPct'],LossPct='0') for g in raw_grades(snapshot)]
            details=dict(Nuts=[dict(GradePath=l['GradePath'],BlendRatioPct=l['RatioPct'],Levels=[{}]) for l in lines])
        identity=insert_code(cur,body.CreationKey,snapshot,lines,ctx)
        if source:use_recipe(cur,sheet_row(cur,identity),source,lines,details)
        else:first_recipe(cur,identity,lines,details,body.RecipeCategoryID,recipe_codes.choice(dict(NPDDescription=body.NPDDescription))[1],body.RecipeNo,ctx)
        result=sheet_row(cur,identity);audit(cur,'Sheet',identity,'Create',result,ctx);return {'row':result}

def insert_code(cur,creation_key,snapshot,lines,ctx):
    return cur.execute('INSERT dbo.NPDRecipeSheet(CreationKey,Revision,LinesJSON,CreatedBy,SeasoningLossPct,ManualGrades) OUTPUT INSERTED.ID VALUES(?,1,?,?,0,?)',str(creation_key),document(lines),ctx.user_id,document(snapshot)).fetchval()

def first_recipe(cur,identity,lines,details,category,description,number,ctx):
    """Calculate and number a Recipe Code just inserted without a request. Also used by the Excel upload."""
    from recipe_levels import RecipeDetails
    row=sheet_row(cur,identity)
    result=calculation(cur,row,[RecipeLine(**l) for l in lines],'Draft',None,RecipeDetails(**details))
    saved=[{k:v for k,v in line.items() if k in RecipeLine.model_fields} for line in result['Lines']]
    cur.execute('UPDATE dbo.NPDRecipeSheet SET LinesJSON=?,CalculationJSON=?,SeasoningLossPct=? WHERE ID=?',document(saved),document(result),Decimal(result['SeasoningLossPct']).quantize(Decimal('.000000000001')),identity)
    recipe_codes.assign(cur,row,category,description,recipe_codes.signature(result['Lines'],row['GradeSnapshot']),ctx,number=number)

def new_revision(cur,item,creation_key,ctx):
    """Start the next Recipe Sheet revision of a request item, copying the latest one."""
    item_id=item['ID']
    if cur.execute("SELECT ID FROM dbo.NPDRecipeSheet WHERE RequestItemID=? AND (ApprovalStatus<>'Approved' OR SalesReviewStatus='Pending')",item_id).fetchone():raise HTTPException(409,'Continue the existing draft or returned Recipe Sheet for this item.')
    prior=query(cur,'SELECT TOP(1) * FROM dbo.NPDRecipeSheet WHERE RequestItemID=? ORDER BY Revision DESC',item_id)
    lines=obj(prior[0]['LinesJSON'],[]) if prior else [dict(Kind='Raw',GradePath=g['GradePath'],RatioPct=g['RatioPct'],LossPct='0',IngredientID=None,PriceID=None) for g in raw_grades(item['GradeSnapshot'])]
    if not lines:raise ValueError('The request needs captured Level 1 grades before creating a sheet.')
    cur.execute('UPDATE dbo.NPDRecipeRequestItem SET IsOpen=1 WHERE ID=?',item_id)
    exchange_rate=one(cur,'SELECT '+OPPORTUNITY_SELECT+' '+OPPORTUNITY_SOURCE+' WHERE i.ID=?',item['OpportunityItemID'])['ExchangeRateVNDPerUSD']
    identity=cur.execute('INSERT dbo.NPDRecipeSheet(CreationKey,RequestItemID,Revision,LinesJSON,CreatedBy,SeasoningLossPct,ExchangeRateVNDPerUSD) OUTPUT INSERTED.ID VALUES(?,?,?,?,?,?,?)',str(creation_key),item_id,(prior[0]['Revision']+1) if prior else 1,document(lines),ctx.user_id,0,exchange_rate).fetchval()
    if prior and obj(prior[0]['CalculationJSON']).get('RecipeDetails'):
        cur.execute('UPDATE dbo.NPDRecipeSheet SET CalculationJSON=? WHERE ID=?',document({'RecipeDetails':obj(prior[0]['CalculationJSON'])['RecipeDetails']}),identity)
    # The copy starts as the same Recipe Code, version and approval; saving a change moves it to the next version, which needs approval.
    if prior:cur.execute('UPDATE s SET CodeStatus=o.CodeStatus,CodeApprovedBy=o.CodeApprovedBy,CodeApprovedAt=o.CodeApprovedAt,RecipeID=o.RecipeID,RecipeVersion=o.RecipeVersion,RecipeCode=o.RecipeCode,RecipeSignature=o.RecipeSignature FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeSheet o ON o.ID=? WHERE s.ID=?',prior[0]['ID'],identity)
    return identity

@router.post('/request-items/{item_id}/sheets')
def sheet_create(item_id:int,body:NewSheet,ctx:AccessContext=Depends(get_access_context)):
    with transaction(ctx,item_id) as cur:
        item=one(cur,'SELECT * FROM dbo.NPDRecipeRequestItem WHERE ID=?',item_id);owner(ctx,item)
        replay=query(cur,'SELECT ID,RequestItemID FROM dbo.NPDRecipeSheet WHERE CreationKey=?',str(body.CreationKey))
        if replay:
            if replay[0]['RequestItemID']!=item_id:raise HTTPException(409,'Creation key belongs to another item.')
            return {'row':sheet_row(cur,replay[0]['ID'])}
        expected(item,body.RowVersion)
        identity=new_revision(cur,item,body.CreationKey,ctx)
        if body.ReuseSheetID:recipe_codes.lock(cur);reuse(cur,sheet_row(cur,identity),body.ReuseSheetID)
        result=sheet_row(cur,identity);audit(cur,'Sheet',identity,'Create',result,ctx);return {'row':result}

from recipe_levels import RecipeDetails as RecipeDetailsDocument

class SheetSave(BaseModel):
    model_config=ConfigDict(extra='forbid')
    RowVersion:str
    Status:Literal['Draft','Price Ready','Final']='Draft'
    Lines:list[RecipeLine]=Field(min_length=1,max_length=300)
    RecipeDetails:RecipeDetailsDocument|None=None
    # Together they identify the recipe; omitted = unchanged.
    RecipeCategoryID:int|None=Field(None,ge=1)
    NPDDescription:str|None=Field(None,max_length=300)
    # The 4-digit number typed by NPD; omitted = keep it, or the next one of the Category for a new recipe.
    RecipeNo:int|None=Field(None,ge=1,le=9999)
    ExchangeRateVNDPerUSD:Decimal|None=Field(None,gt=0,max_digits=19,decimal_places=6)
    # Accepted for older clients; the server always derives loss from ingredient rows.
    SeasoningLossPct:Decimal|None=None

def sheet_editor(ctx,row):
    if manual(row) and row['ApprovalStatus']=='Pending':raise HTTPException(409,'This Recipe Code is waiting for approval. Return it before changing the recipe.')
    if row['ApprovalStatus']=='Pending':
        manager(ctx);access(ctx,'recipe-sheets',True)
    else:owner(ctx,row)
    if row['ApprovalStatus']=='Approved':raise HTTPException(409,'Approved sheets are locked. Create a new revision.')

def take_nuts(cur,row,body):
    """NPD chooses the nuts of a recipe without a request; a request's nuts never change."""
    if not manual(row):return
    if body.Status!='Draft':raise HTTPException(422,'A Recipe Code has no status or prices of its own. They belong to its Recipe Sheets.')
    paths=[n.GradePath for n in body.RecipeDetails.Nuts] if body.RecipeDetails else [l.GradePath for l in body.Lines if l.Kind=='Raw']
    try:ids=[int((p or '').removeprefix('0/')) for p in paths]
    except ValueError:raise HTTPException(422,'Choose nut types or grades from Raw Grade Master.') from None
    try:row['GradeSnapshot']=document(recipe_codes.nut_snapshot(cur,ids,recipe_codes.grades(row['GradeSnapshot']).values()))
    except ValueError as exc:raise HTTPException(422,str(exc)) from exc

def set_code(cur,row,result,ctx,body=None,official=False):
    """Number the recipe, or check that a reused one is unchanged. Returns the matching recipe, if any."""
    content=recipe_codes.signature(result['Lines'],row['GradeSnapshot']);choice=recipe_codes.choice(row,body)
    changed=content!=row['RecipeSignature'] or choice!=recipe_codes.choice(row) or bool(body and body.RecipeNo not in (None,recipe_codes.number_of(row)))
    if row['ReusedSheetID']:
        if changed:raise HTTPException(409,'This item reuses Recipe Code '+row['RecipeCode']+': its ingredients, ratios and losses are locked. Choose Edit as new version to change them.')
        return None
    if official:
        # A submitted sheet keeps the recipe that was approved.
        if changed:raise HTTPException(409,'Recipe Code '+row['RecipeCode']+' is approved. Return the sheet, then change the recipe as a new version.')
        return None
    # Saving prices or notes leaves the recipe, its approval and the manager's comment as they are.
    if row['CodeStatus']!='Draft' and not changed:return None if row['CodeStatus']=='Approved' else recipe_codes.duplicate(cur,row,row['RecipeID'],content)
    if changed:code_open(row)
    if row['CodeStatus']=='Approved' and not manual(row):
        # The approved version stays available; this sheet moves on to a new one that needs approval.
        recipe_codes.lock(cur);keep_code(cur,row,ctx)
    return recipe_codes.assign(cur,row,*choice,content,ctx,number=body.RecipeNo if body else None)

def code_open(row):
    if row['CodeStatus']=='Pending' and not row['ReusedSheetID']:
        raise HTTPException(409,'Recipe Code '+row['RecipeCode']+' is waiting for approval. Return it before changing the recipe.')

def approved_recipe(row):
    """A Recipe Sheet is submitted and approved for its prices, after the manager approved its recipe."""
    if row['CodeStatus']!='Approved':
        raise HTTPException(409,'Create the Recipe Code and get it approved before submitting the Recipe Sheet.' if not row['RecipeCode'] else
            'Recipe Code '+row['RecipeCode']+(' is waiting for approval.' if row['CodeStatus']=='Pending' else ' is not approved yet. Submit it for approval first.')+' It must be approved before this Recipe Sheet.')

def store_sheet(cur,row,body,result,ctx,pending=False):
    match=set_code(cur,row,result,ctx,body,pending)
    saved=[{k:v for k,v in line.items() if k in RecipeLine.model_fields} for line in result['Lines']]
    cur.execute("UPDATE dbo.NPDRecipeSheet SET Status=?,ApprovalStatus=?,SalesReviewStatus='Not submitted',LinesJSON=?,CalculationJSON=?,SeasoningLossPct=?,ExchangeRateVNDPerUSD=?,ManualGrades=?,ReviewComment=NULL,UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ID=?",body.Status,'Pending' if pending else 'Draft',document(saved),document(result),Decimal(result['SeasoningLossPct']).quantize(Decimal('.000000000001')),result['ExchangeRateVNDPerUSD'],row['GradeSnapshot'] if manual(row) else None,ctx.user_id,row['ID'])
    audit(cur,'Sheet',row['ID'],'SaveReview' if pending else 'Save',result,ctx)
    if manual(row):recipe_codes.follow(cur,row['ID']);update_linked(cur,row['ID'],ctx)
    return saved,match


@router.post('/sheets/{sheet_id}/preview')
def sheet_preview(sheet_id:int,body:SheetSave,ctx:AccessContext=Depends(get_access_context)):
    with get_raw_cursor() as cur:
        ready(cur);row=sheet_row(cur,sheet_id);sheet_editor(ctx,row);expected(row,body.RowVersion);take_nuts(cur,row,body)
        # Saving and previewing accept missing prices; Submit for approval requires them.
        try:result=calculation(cur,row,body.Lines,body.Status,body.ExchangeRateVNDPerUSD,body.RecipeDetails,prices_required=False)
        except ValueError as exc:raise HTTPException(422,str(exc)) from exc
        if row['ReusedSheetID']:return {'calculation':result,'duplicate':None}
        category,description=recipe_codes.choice(row,body);recipe=recipe_codes.find(cur,category,description)
        # The number a save would give, or why the typed one cannot be used.
        number=None
        if category and description:
            try:number={'RecipeNo':recipe_codes.resolve(cur,row,category,description,body.RecipeNo)[1]}
            except ValueError as exc:number={'Error':str(exc)}
        return {'number':number,'calculation':result,'duplicate':recipe_codes.duplicate(cur,row,recipe,recipe_codes.signature(result['Lines'],row['GradeSnapshot']))}

def sheet_item(sheet_id):
    """A sheet's request item (None without a request), read before locking; it never changes after the sheet is created."""
    with get_raw_cursor() as cur:
        item=cur.execute('SELECT RequestItemID FROM dbo.NPDRecipeSheet WHERE ID=?',sheet_id).fetchone()
    if item is None:raise HTTPException(404,'NPD record was not found. Refresh the list.')
    return item[0]

@router.post('/sheets/{sheet_id}')
def sheet_save(sheet_id:int,body:SheetSave,ctx:AccessContext=Depends(get_access_context)):
    with transaction(ctx,sheet_item(sheet_id)) as cur:
        row=sheet_row(cur,sheet_id)
        cur.execute('SELECT ID FROM dbo.NPDRecipeRequestItem WITH(UPDLOCK,HOLDLOCK) WHERE ID=?',row['RequestItemID']).fetchone()
        row=sheet_row(cur,sheet_id);sheet_editor(ctx,row);expected(row,body.RowVersion);take_nuts(cur,row,body)
        if row['ReusedSheetID']:recipe_codes.lock(cur)
        pending=row['ApprovalStatus']=='Pending'
        if pending and body.Status=='Draft':raise HTTPException(422,'A submitted sheet must remain Price Ready or Final.')
        # Prices may be completed later, but a submitted (Pending) sheet must stay fully priced.
        result=calculation(cur,row,body.Lines,body.Status,body.ExchangeRateVNDPerUSD,body.RecipeDetails,prices_required=pending)
        if pending:
            from npd_recipes import validate_submission
            validate_submission(result)
        saved,match=store_sheet(cur,row,body,result,ctx,pending)
        return {'row':sheet_row(cur,sheet_id),'calculation':result,'lines':saved,'duplicate':match}

class Review(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True)
    RowVersion:str
    Action:Literal['Submit','Approve','Return']
    Comment:str|None=Field(None,max_length=2000)
    Changes:SheetSave|None=None

    @model_validator(mode='after')
    def changes_for_approval(self):
        if self.Changes is not None and self.Action!='Approve':raise ValueError('Recipe changes may only accompany approval.')
        return self

def apply_seasoning(value,snapshot,config=None):
    """Preserve grade composition/oil/processing; rebalance the RM share once."""
    import copy
    from tcb_costs import Inputs,calculate,leaves
    result=copy.deepcopy(value);approved=result.get('NPDRecipe')
    if not approved:return result
    inputs=seasoning_inputs(result.get('Inputs',{}),approved,config,['0/'+str(g['ID']) for g in obj(snapshot).get('items',[]) if g['ParentID']=='0'])
    result['Inputs']=inputs
    try:
        grades=leaves(obj(snapshot).get('items',[]))
        captured={p['PriceID']:p for p in result.get('PriceSnapshots',[]) if p.get('PriceID')}
        calculated=calculate(Inputs(**inputs),grades,captured,allow_unpriced=True,weight=approved.get('WeightGrams'))
        if not grades or len(calculated['PriceSnapshots'])!=len(grades):calculated.update(RMCostUSDPerLb=None,ProductUSDPerLb=None)
        result.update(calculated)
    except ValueError:
        result.update(RMCostUSDPerLb=None,ProductUSDPerLb=None,MaterialCostSnapshots=[])
    return result

def publish(cur,row,result,ctx):
    cur.execute('SELECT o.ID FROM dbo.Opportunity o WITH(UPDLOCK,HOLDLOCK) JOIN dbo.OpportunityItem i ON i.OpportunityID=o.ID WHERE i.ID=?',row['OpportunityItemID']).fetchone()
    item=one(cur,'SELECT '+OPPORTUNITY_SELECT+' '+OPPORTUNITY_SOURCE+' WHERE i.ID=?',row['OpportunityItemID'])
    if item['ItemStage']!='Draft' or item['HeaderStage']!='Draft':raise HTTPException(409,'Only a Draft Opportunity can receive an approved recipe.')
    if obj(item['ProductGradeSnapshot'])!=obj(row['GradeSnapshot']):raise HTTPException(409,'Opportunity grades changed after the request. Create a new request using the current grades.')
    if any(Decimal(str(item[k]))!=Decimal(str(row[k])) for k in ('WeightGrams','AnnualUnit','EstPctAwarded')):
        raise HTTPException(409,'Opportunity weight or estimated award quantity changed. Close this request item and create a new request using current quantities.')
    value=obj(item['TCBCostInfo'])
    previous_loss=Decimal(str((value.get('NPDRecipe') or {}).get('SeasoningLossPct') or 0))
    value['NPDRecipe']={k:result[k] for k in ('SeasoningRatio','SeasoningUSDPerLb','SeasoningCostBasis','ExchangeRateVNDPerUSD','GradeRatiosDiffer','Warnings')}
    # TCB gets the price of the seasoning alone and multiplies it by the ratio. Items accepted earlier keep their captured basis.
    ratio=Decimal(str(result['SeasoningRatio']))
    if result['SeasoningCostBasis']=='FinishedProduct' and ratio:
        value['NPDRecipe'].update(SeasoningUSDPerLb=str((Decimal(str(result['SeasoningUSDPerLb']))/ratio*100).quantize(Decimal('.000000000001'))),SeasoningCostBasis='Ingredient')
    value['NPDRecipe'].update(ApplicableGradePaths=result['ApplicableGradePaths'],SheetID=row['ID'],SheetNumber=row['SheetNumber'],RecipeCode=row['RecipeCode'],Revision=row['Revision'],WeightGrams=row['WeightGrams'],ApprovedBy=row.get('ApprovedByName') or ctx.username)
    component=one(cur,"SELECT ID FROM dbo.RecipeComponent WHERE SystemKey='Seasoning'")
    value['NPDRecipe'].update(SeasoningLossPct=str(Decimal(result['SeasoningLossPct']).quantize(Decimal('.01'))),SeasoningComponentID=component['ID'])
    value['NPDRecipe']['CapturedGrades']=obj(row['GradeSnapshot'])['items']
    seasoning_processes={r[0] for r in cur.execute("SELECT pc.ProcessID FROM dbo.ProcessRecipeComponent pc JOIN dbo.RecipeComponent c ON c.ID=pc.ComponentID WHERE c.SystemKey='Seasoning'").fetchall()}
    for stage in value.get('Inputs',{}).get('ProcessLosses') or []:
        for index,code in enumerate(stage.get('Codes') or []):
            if code.get('MasterID') in seasoning_processes and not code.get('ManualLoss') and Decimal(str(stage['Ratios'][index]))==previous_loss:
                stage['Ratios'][index]=value['NPDRecipe']['SeasoningLossPct']
                code['SourceSheetID']=row['ID']
    # Existing manually entered ratios remain user-owned; the approved loss supplies
    # the default only when the Seasoning process is subsequently added.
    from recipe_components import catalog
    value=apply_seasoning(value,item['ProductGradeSnapshot'],catalog(cur))
    cur.execute('UPDATE dbo.OpportunityItem SET TCBCostInfo=? WHERE ID=?',document(value),row['OpportunityItemID'])
    cur.execute('UPDATE dbo.OpportunityTCBVersion SET SavedJSON=?,UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ItemID=? AND IsActive=1',document(value),ctx.username,row['OpportunityItemID'])
    cur.execute("""INSERT dbo.OpportunityChangeLog(EventID,OpportunityID,EntityLevel,ItemID,ItemLabel,Action,FieldName,NewValue,ChangedBy,Source,Reason)
      VALUES(NEWID(),?,'Item',?,?,'Update','NPDRecipe',?,?,'User','Approved NPD recipe')""",item['OpportunityID'],row['OpportunityItemID'],row['ProductCode'],document(value['NPDRecipe']),ctx.username)

@router.post('/sheets/{sheet_id}/review')
def sheet_review(sheet_id:int,body:Review,ctx:AccessContext=Depends(get_access_context)):
    with transaction(ctx,sheet_item(sheet_id)) as cur:
        from npd_recipes import validate_submission
        row=sheet_row(cur,sheet_id)
        cur.execute('SELECT ID FROM dbo.NPDRecipeRequestItem WITH(UPDLOCK,HOLDLOCK) WHERE ID=?',row['RequestItemID']).fetchone()
        row=sheet_row(cur,sheet_id);expected(row,body.RowVersion)
        if manual(row):raise HTTPException(409,'Submit and review this recipe in its Recipe Code.')
        if row['ReusedSheetID']:recipe_codes.lock(cur)
        if body.Action=='Submit':
            owner(ctx,row)
            if row['ApprovalStatus'] not in ('Draft','Returned') or row['Status']=='Draft':raise HTTPException(409,'Save a Price Ready or Final sheet before submitting.')
            approved_recipe(row)
            result=calculation(cur,row,[RecipeLine(**r) for r in obj(row['LinesJSON'],[])],row['Status'])
            validate_submission(result)
            cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus='Pending',SalesReviewStatus='Not submitted',CalculationJSON=?,SubmittedBy=?,SubmittedAt=SYSUTCDATETIME(),ReviewComment=NULL WHERE ID=?",document(result),ctx.user_id,sheet_id)
            set_code(cur,row,result,ctx,official=True)
        else:
            manager(ctx)
            if row['ApprovalStatus']!='Pending':raise HTTPException(409,'Only a submitted recipe can be reviewed.')
            if body.Action=='Return':
                if not body.Comment:raise ValueError('Enter a reason when returning a sheet.')
                cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus='Returned',ReviewComment=? WHERE ID=?",body.Comment,sheet_id)
            else:
                approved_recipe(row)
                cur.execute('SELECT ID FROM dbo.OpportunityItem WITH(UPDLOCK,HOLDLOCK) WHERE ID=?',row['OpportunityItemID']).fetchone()
                if body.Changes is not None:
                    access(ctx,'recipe-sheets',True)
                    expected(row,body.Changes.RowVersion)
                    if body.Changes.Status=='Draft':raise HTTPException(422,'Only a Price Ready or Final sheet can be approved.')
                    result=calculation(cur,row,body.Changes.Lines,body.Changes.Status,body.Changes.ExchangeRateVNDPerUSD,body.Changes.RecipeDetails)
                    validate_submission(result)
                    store_sheet(cur,row,body.Changes,result,ctx,pending=True)
                    row=sheet_row(cur,sheet_id)
                else:
                    result=calculation(cur,row,[RecipeLine(**r) for r in obj(row['LinesJSON'],[])],row['Status'])
                    validate_submission(result)
                    previous=obj(row['CalculationJSON'])
                    if previous.get('SeasoningCostBasis')!='FinishedProduct':raise HTTPException(409,'Recipe calculation changed. Refresh pricing and review the updated recipe before approving.')
                    if quote_key(result)!=quote_key(previous):raise HTTPException(409,'An ingredient price, master or exchange rate changed. Refresh pricing and review the updated recipe before approving.')
                    set_code(cur,row,result,ctx,official=True)
                cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus='Approved',CalculationJSON=?,ApprovedBy=?,ApprovedAt=SYSUTCDATETIME(),ReviewComment=?,SalesReviewStatus=?,SalesReviewedBy=NULL,SalesReviewedAt=NULL,SalesReviewComment=NULL WHERE ID=?",document(result),ctx.user_id,body.Comment,'Pending',sheet_id)
                cur.execute('UPDATE dbo.NPDRecipeRequestItem SET IsOpen=1 WHERE ID=?',row['RequestItemID'])
        result=sheet_row(cur,sheet_id);audit(cur,'Sheet',sheet_id,body.Action,result,ctx)
    notify({'Submit':'RecipeSubmitted','Approve':'RecipeApproved','Return':'RecipeReturned'}[body.Action],ctx.username,sheet_id,body.Comment)
    return {'row':result}


class CodeReview(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True)
    RowVersion:str
    Action:Literal['Submit','Approve','Return']
    Comment:str|None=Field(None,max_length=2000)

@router.post('/sheets/{sheet_id}/code-review')
def code_review(sheet_id:int,body:CodeReview,ctx:AccessContext=Depends(get_access_context)):
    result=change_code_status(sheet_id,body,ctx)
    notify('RecipeCodeSubmitted' if body.Action=='Submit' else 'RecipeCodeReviewed',ctx.username,[sheet_id],body.Comment)
    return result

def change_code_status(sheet_id,body,ctx):
    """Approval of the recipe itself, without prices. It comes before the approval of the Recipe Sheets that use it."""
    with transaction(ctx,sheet_item(sheet_id)) as cur:
        recipe_codes.lock(cur)
        row=sheet_row(cur,sheet_id);expected(row,body.RowVersion)
        if row['ReusedSheetID']:raise HTTPException(409,'Submit and review Recipe Code '+row['RecipeCode']+' in its own record.')
        if body.Action=='Submit':
            owner(ctx,row)
            if row['CodeStatus'] not in ('Draft','Returned') or not row['RecipeCode']:raise HTTPException(409,'Save the Recipe Code before submitting it.')
            from npd_recipes import validate_submission
            # Complete recipe, but no prices yet: they belong to the Recipe Sheet.
            result=calculation(cur,row,[RecipeLine(**r) for r in obj(row['LinesJSON'],[])],'Price Ready',prices_required=False)
            validate_submission(result)
            recipe_codes.assign(cur,row,*recipe_codes.choice(row),recipe_codes.signature(result['Lines'],row['GradeSnapshot']),ctx,official=True)
            # The same recipe as an approved version of its own recipe needs no second approval.
            cur.execute("UPDATE dbo.NPDRecipeSheet SET CodeStatus='Pending',CodeSubmittedBy=?,CodeSubmittedAt=SYSUTCDATETIME(),CodeComment=NULL WHERE ID=? AND CodeStatus<>'Approved'",ctx.user_id,sheet_id)
        else:
            manager(ctx)
            if row['CodeStatus']!='Pending':raise HTTPException(409,'Only a submitted Recipe Code can be reviewed.')
            if body.Action=='Return':
                if not body.Comment:raise ValueError('Enter a reason when returning a Recipe Code.')
                cur.execute("UPDATE dbo.NPDRecipeSheet SET CodeStatus='Returned',CodeComment=? WHERE ID=?",body.Comment,sheet_id)
            else:
                official_duplicate(cur,row)
                cur.execute("UPDATE dbo.NPDRecipeSheet SET CodeStatus='Approved',CodeApprovedBy=?,CodeApprovedAt=SYSUTCDATETIME(),CodeComment=? WHERE ID=?",ctx.user_id,body.Comment,sheet_id)
        recipe_codes.follow(cur,sheet_id)
        result=sheet_row(cur,sheet_id);audit(cur,'Sheet',sheet_id,'Code '+body.Action,result,ctx);return {'row':result}
