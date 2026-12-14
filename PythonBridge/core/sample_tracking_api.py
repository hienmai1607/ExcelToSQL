"""Sample Tracking (SMP-…): one record per parcel of samples sent to a customer, kept by NPD.

A Recipe sample comes from a manager-approved Recipe Sheet, a Packaging sample from the Packaging
Config of an accepted Packaging Request that Packaging confirmed as Sample ready. Both belong to an Opportunity item of the record's customer. The
Recipe Code and NPD Description are kept as they were when the sample was added.
See docs/sample-tracking.md."""
import json
from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from auth import AccessContext, get_access_context
from db import get_raw_cursor
from npd_api import query, transaction, audit

router = APIRouter(prefix='/api/sample-tracking', tags=['Sample Tracking'])
# Sample ready is confirmed in the Packaging Request, with the access of that page.
request_router = APIRouter(prefix='/api/packaging', tags=['Sample Tracking'])
PAGE = 'sample-tracking'
TEAMS = {'NPD', 'NPDManager', 'Packaging', 'PackagingManager'}


def access(ctx, edit=False):
    if ctx.is_admin: return
    if ctx.permissions is not None: allowed = ctx.permissions.get(PAGE) in (('edit',) if edit else ('display', 'edit'))
    else: allowed = bool(ctx.scopes & ({'NPD', 'NPDManager'} if edit else TEAMS | {'Opportunity'}))
    if not allowed: raise HTTPException(403, 'Sample Tracking ' + ('edit' if edit else 'display') + ' access is required.')


def ready(cur):
    if cur.execute("SELECT COL_LENGTH('dbo.PackagingConfigUsage','SampleReady')").fetchval() is None:
        raise HTTPException(503, 'Install SQL migration 173 before using Sample Tracking.')


HEADER = '''SELECT t.ID,t.SampleNumber,t.CustomerID,c.CustomerName,t.MarketRegion,t.Destination,t.DispatchDate,t.Courier,t.AWBNo,
 creator.UserName CreatedByName,t.CreatedAt,editor.UserName UpdatedByName,t.UpdatedAt,t.RowVersion
 FROM dbo.SampleTracking t JOIN dbo.Customer c ON c.ID=t.CustomerID JOIN dbo.Users creator ON creator.ID=t.CreatedBy
 LEFT JOIN dbo.Users editor ON editor.ID=t.UpdatedBy'''

ITEMS = '''SELECT x.ID,x.TrackingID,x.SampleType,x.OpportunityItemID,i.OpportunityID,o.OpportunityNumber,o.OpportunityDesc,p.ProductCode,p.ProductName,
 requester.UserName RequestedByName,x.PICUserID,pic.UserName PIC,x.RecipeSheetID,s.SheetNumber,x.RecipeCode,x.NPDDescription,x.Requirement,x.UnitQty,
 x.WeightPerUnitG,x.PackagingConfigID,k.ConfigNumber,x.MockupQty,x.Remarks
 FROM dbo.SampleTrackingItem x JOIN dbo.OpportunityItem i ON i.ID=x.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID
 JOIN dbo.Product p ON p.ID=i.ProductID JOIN dbo.Users requester ON requester.ID=x.RequestedBy LEFT JOIN dbo.Users pic ON pic.ID=x.PICUserID
 LEFT JOIN dbo.NPDRecipeSheet s ON s.ID=x.RecipeSheetID LEFT JOIN dbo.PackagingConfig k ON k.ID=x.PackagingConfigID'''

# What can be sent, with the item it belongs to. Requested By and PIC are those of the request behind it.
RECIPES = '''SELECT s.ID RecipeSheetID,s.SheetNumber,COALESCE(s.RecipeCode,s.SheetNumber) RecipeCode,r.Description NPDDescription,
 i.ID OpportunityItemID,o.OpportunityNumber,o.OpportunityDesc,p.ProductCode,p.ProductName,i.ProductNetWeightGrams WeightGrams,
 h.RequestedBy,requester.UserName RequestedByName,q.PICUserID,pic.UserName PIC,i.RecipeSampleRequired SampleRequired,
 (SELECT TOP(1) t.SampleNumber FROM dbo.SampleTrackingItem x JOIN dbo.SampleTracking t ON t.ID=x.TrackingID
   WHERE x.RecipeSheetID=s.ID AND x.OpportunityItemID=i.ID ORDER BY x.ID DESC) LastSample
 FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem q ON q.ID=s.RequestItemID JOIN dbo.NPDRecipeRequest h ON h.ID=q.RequestID
 JOIN dbo.OpportunityItem i ON i.ID=q.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID
 JOIN dbo.Users requester ON requester.ID=h.RequestedBy LEFT JOIN dbo.Users pic ON pic.ID=q.PICUserID LEFT JOIN dbo.NPDRecipe r ON r.ID=s.RecipeID
 WHERE s.ApprovalStatus='Approved' AND q.IsLinked=1 AND o.CustomerID=?'''
CONFIGS = '''SELECT DISTINCT k.ID PackagingConfigID,k.ConfigNumber,i.ID OpportunityItemID,o.OpportunityNumber,o.OpportunityDesc,p.ProductCode,p.ProductName,
 h.RequestedBy,requester.UserName RequestedByName,q.PICUserID,pic.UserName PIC,i.PackagingSampleRequired SampleRequired,u.SampleReady,
 (SELECT TOP(1) t.SampleNumber FROM dbo.SampleTrackingItem x JOIN dbo.SampleTracking t ON t.ID=x.TrackingID
   WHERE x.PackagingConfigID=k.ID AND x.OpportunityItemID=i.ID ORDER BY x.ID DESC) LastSample
 FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig used ON used.ID=u.ConfigID JOIN dbo.PackagingConfig k ON k.ID=COALESCE(used.DuplicateOfConfigID,used.ID)
 JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=u.RequestItemID JOIN dbo.PackagingConfigurationRequest h ON h.ID=u.RequestID
 JOIN dbo.OpportunityItem i ON i.ID=u.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID
 JOIN dbo.Users requester ON requester.ID=h.RequestedBy LEFT JOIN dbo.Users pic ON pic.ID=q.PICUserID
 WHERE o.CustomerID=?'''


def record(cur, identity, lock=False):
    if lock: cur.execute('SELECT ID FROM dbo.SampleTracking WITH(UPDLOCK,HOLDLOCK) WHERE ID=?', identity).fetchone()
    rows = query(cur, HEADER + ' WHERE t.ID=?', identity)
    if not rows: raise HTTPException(404, 'Sample Tracking record was not found. Refresh the list.')
    return rows[0]


def detail(cur, identity):
    return {'row': record(cur, identity), 'items': query(cur, ITEMS + ' WHERE x.TrackingID=? ORDER BY x.SampleType DESC,x.ID', identity)}


@router.get('')
def sample_list(search: str = Query('', max_length=200), status: Literal['', 'Preparing', 'Dispatched'] = '', page: int = Query(1, ge=1),
                page_size: int = Query(25, ge=1, le=200), ctx: AccessContext = Depends(get_access_context)):
    access(ctx)
    where, params = ['1=1'], []
    if search.strip():
        like = '%' + ''.join('[' + c + ']' if c in '[%_' else c for c in search.strip()) + '%'
        where.append('''(t.SampleNumber LIKE ? OR c.CustomerName LIKE ? OR t.AWBNo LIKE ? OR t.Destination LIKE ? OR EXISTS(SELECT 1 FROM dbo.SampleTrackingItem x
            JOIN dbo.OpportunityItem i ON i.ID=x.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID
            LEFT JOIN dbo.PackagingConfig k ON k.ID=x.PackagingConfigID WHERE x.TrackingID=t.ID AND (o.OpportunityNumber LIKE ? OR p.ProductCode LIKE ?
             OR p.ProductName LIKE ? OR x.RecipeCode LIKE ? OR x.NPDDescription LIKE ? OR k.ConfigNumber LIKE ?)))''')
        params += [like] * 10
    if status: where.append('t.DispatchDate IS ' + ('NULL' if status == 'Preparing' else 'NOT NULL'))
    source = ' WHERE ' + ' AND '.join(where)
    with get_raw_cursor() as cur:
        ready(cur)
        rows = query(cur, '''SELECT t.*,(SELECT COUNT(*) FROM dbo.SampleTrackingItem x WHERE x.TrackingID=t.ID AND x.SampleType='Recipe') RecipeCount,
            (SELECT COUNT(*) FROM dbo.SampleTrackingItem x WHERE x.TrackingID=t.ID AND x.SampleType='Packaging') PackagingCount
            FROM (''' + HEADER + source + ''') t ORDER BY CASE WHEN t.DispatchDate IS NULL THEN 0 ELSE 1 END,t.DispatchDate DESC,t.ID DESC
            OFFSET ? ROWS FETCH NEXT ? ROWS ONLY''', *params, (page - 1) * page_size, page_size)
        total = cur.execute('SELECT COUNT(*) FROM dbo.SampleTracking t JOIN dbo.Customer c ON c.ID=t.CustomerID' + source, *params).fetchval()
        return {'rows': rows, 'total': total}


@router.get('/lookups')
def lookups(ctx: AccessContext = Depends(get_access_context)):
    """Customers with their market, and the NPD and Packaging members who can be PIC."""
    access(ctx)
    with get_raw_cursor() as cur:
        ready(cur)
        return {'customers': query(cur, '''SELECT c.ID,c.CustomerName,m.MarketName FROM dbo.Customer c LEFT JOIN dbo.Market m ON m.ID=c.MarketID
                    WHERE c.Status='Active' ORDER BY c.CustomerName'''),
                'members': query(cur, '''SELECT u.ID,u.UserName FROM dbo.Users u WHERE u.IsActive=1 AND EXISTS(SELECT 1 FROM dbo.UserAccess a
                    WHERE a.UserID=u.ID AND a.Scope IN('NPD','NPDManager','Packaging','PackagingManager')) ORDER BY u.UserName''')}


@router.get('/available')
def available(customer_id: int = Query(..., ge=1), ctx: AccessContext = Depends(get_access_context)):
    """The customer's approved Recipe Sheets and Sample ready Packaging Configs, and the items whose sample is required but cannot be sent yet."""
    access(ctx)
    with get_raw_cursor() as cur:
        ready(cur)
        recipes = query(cur, RECIPES + ' ORDER BY i.RecipeSampleRequired DESC,s.ID DESC', customer_id)
        configs = query(cur, CONFIGS + ' ORDER BY i.PackagingSampleRequired DESC,k.ID DESC', customer_id)
        required = query(cur, '''SELECT i.ID OpportunityItemID,o.OpportunityNumber,p.ProductCode,p.ProductName,i.RecipeSampleRequired,i.PackagingSampleRequired
            FROM dbo.OpportunityItem i JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID
            WHERE o.CustomerID=? AND (i.RecipeSampleRequired=1 OR i.PackagingSampleRequired=1) ORDER BY o.ID DESC,i.ID''', customer_id)
    with_recipe, with_config = {r['OpportunityItemID'] for r in recipes}, {r['OpportunityItemID'] for r in configs}
    # Two requests of one item can have used the same config: it is offered once.
    sendable = list({(c['PackagingConfigID'], c['OpportunityItemID']): c for c in reversed(configs) if c.pop('SampleReady')}.values())[::-1]
    can_send = {c['OpportunityItemID'] for c in sendable}
    waiting = []
    for item in required:
        identity = {k: item[k] for k in ('OpportunityItemID', 'OpportunityNumber', 'ProductCode', 'ProductName')}
        if item['RecipeSampleRequired'] and item['OpportunityItemID'] not in with_recipe:
            waiting.append({**identity, 'SampleType': 'Recipe', 'Reason': 'No approved Recipe Sheet'})
        if item['PackagingSampleRequired'] and item['OpportunityItemID'] not in can_send:
            waiting.append({**identity, 'SampleType': 'Packaging',
                            'Reason': 'Packaging has not confirmed Sample ready in the Packaging Request' if item['OpportunityItemID'] in with_config else 'No accepted Packaging Request'})
    return {'recipes': recipes, 'configs': sendable, 'waiting': waiting}


@router.get('/{number}')
def sample_detail(number: str, ctx: AccessContext = Depends(get_access_context)):
    access(ctx)
    digits = number.upper().removeprefix('SMP-')
    with get_raw_cursor() as cur:
        ready(cur)
        identity = int(digits) if digits.isdigit() and len(digits) <= 10 and int(digits) < 2**31 else 0
        return {**detail(cur, identity), 'history': query(cur, '''SELECT a.Action,a.CreatedAt,u.UserName FROM dbo.NPDAudit a
            LEFT JOIN dbo.Users u ON u.ID=a.ActorID WHERE a.Entity='SampleTracking' AND a.RecordID=? ORDER BY a.ID DESC''', identity)}


def sample_ready_by_item(cur, request_ids):
    """{request item ID: who confirmed Sample ready and when} for the accepted items of these requests."""
    rows = query(cur, '''SELECT u.RequestItemID,u.SampleReady,who.UserName SampleReadyByName,u.SampleReadyAt FROM dbo.PackagingConfigUsage u
        LEFT JOIN dbo.Users who ON who.ID=u.SampleReadyBy WHERE u.RequestID IN (SELECT CAST(value AS INT) FROM OPENJSON(?))''', json.dumps(request_ids))
    return {r.pop('RequestItemID'): r for r in rows}


class SampleReady(BaseModel):
    model_config = ConfigDict(extra='forbid')
    SampleReady: bool = Field(strict=True)


@request_router.post('/items/{item_id}/sample-ready')
def confirm_sample_ready(item_id: int, body: SampleReady, ctx: AccessContext = Depends(get_access_context)):
    """Packaging confirms that the mock-up of an accepted request item can be sent, or withdraws it. Saving the
    same answer again changes nothing, so a retry is safe. Parcels already recorded are not affected."""
    if not (ctx.is_admin or ctx.scopes & {'Packaging', 'PackagingManager'} and (ctx.permissions is None or ctx.permissions.get('requests') == 'edit')):
        raise HTTPException(403, 'Packaging access is required to confirm Sample ready.')
    with transaction(ctx) as cur:
        ready(cur)
        rows = query(cur, '''SELECT i.Stage,u.ID UsageID,u.SampleReady FROM dbo.PackagingConfigurationRequestItem i
            LEFT JOIN dbo.PackagingConfigUsage u WITH(UPDLOCK,HOLDLOCK) ON u.RequestItemID=i.ID WHERE i.ID=?''', item_id)
        if not rows: raise HTTPException(404, 'Packaging Request item was not found.')
        if rows[0]['UsageID'] is None or rows[0]['Stage'] != 'Approved':
            raise HTTPException(409, 'Sample ready can be confirmed once Sales accepts the packaging. A Mix is confirmed on its parent.')
        if rows[0]['SampleReady'] != body.SampleReady:
            cur.execute('''UPDATE dbo.PackagingConfigUsage SET SampleReady=?,SampleReadyBy=CASE WHEN ?=1 THEN ? END,
                SampleReadyAt=CASE WHEN ?=1 THEN SYSUTCDATETIME() END WHERE ID=?''', body.SampleReady, int(body.SampleReady), ctx.user_id, int(body.SampleReady), rows[0]['UsageID'])
            audit(cur, 'PackagingRequestItem', item_id, 'Sample ready' if body.SampleReady else 'Not sample ready', {'SampleReady': body.SampleReady}, ctx)
        return query(cur, '''SELECT u.SampleReady,who.UserName SampleReadyByName,u.SampleReadyAt FROM dbo.PackagingConfigUsage u
            LEFT JOIN dbo.Users who ON who.ID=u.SampleReadyBy WHERE u.ID=?''', rows[0]['UsageID'])[0]


class Item(BaseModel):
    """A saved item keeps its source (ID only); a new one names the Recipe Sheet or Packaging Config it sends."""
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    ID: int | None = Field(None, ge=1)
    SampleType: Literal['Recipe', 'Packaging']
    OpportunityItemID: int = Field(ge=1)
    RecipeSheetID: int | None = Field(None, ge=1)
    PackagingConfigID: int | None = Field(None, ge=1)
    PICUserID: int | None = Field(None, ge=1)
    Requirement: str | None = Field(None, max_length=1000)
    UnitQty: int | None = Field(None, ge=1, le=1_000_000)
    WeightPerUnitG: Decimal | None = Field(None, gt=0, max_digits=15, decimal_places=3, allow_inf_nan=False)
    MockupQty: int | None = Field(None, ge=1, le=1_000_000)
    Remarks: str | None = Field(None, max_length=1000)


class Header(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    MarketRegion: str | None = Field(None, max_length=200)
    Destination: str | None = Field(None, max_length=1000)
    DispatchDate: date | None = None
    Courier: str | None = Field(None, max_length=100)
    AWBNo: str | None = Field(None, max_length=100)
    Items: list[Item] = Field(default_factory=list, max_length=200)


class NewSample(Header):
    CreationKey: UUID
    CustomerID: int = Field(ge=1)


class SaveSample(Header):
    RowVersion: str


def values(body):
    if body.DispatchDate and not body.Courier: raise ValueError('Enter the Courier Service before the Dispatch Date, or "Hand delivery".')
    if body.DispatchDate and not body.Items: raise ValueError('Add at least one sample before the Dispatch Date.')
    return [getattr(body, k) or None for k in ('MarketRegion', 'Destination', 'DispatchDate', 'Courier', 'AWBNo')]


def store_items(cur, identity, customer, body_items):
    saved = {r['ID']: r for r in query(cur, ITEMS + ' WHERE x.TrackingID=?', identity)}
    sent = [i.ID for i in body_items if i.ID]
    if len(set(sent)) != len(sent) or not set(sent) <= set(saved): raise HTTPException(409, 'A sample of this record was removed. Refresh before saving.')
    for gone in set(saved) - set(sent): cur.execute('DELETE dbo.SampleTrackingItem WHERE ID=?', gone)
    for number, item in enumerate(body_items, 1):
        recipe, old = item.SampleType == 'Recipe', saved.get(item.ID)
        label = 'Sample ' + str(number) + ': '
        if recipe and not (item.UnitQty and item.WeightPerUnitG): raise ValueError(label + 'enter the Unit Qty and Weight/Unit (g).')
        if not recipe and not item.MockupQty: raise ValueError(label + 'enter the Mock-up Qty.')
        if recipe and (item.MockupQty or item.Remarks) or not recipe and (item.UnitQty or item.WeightPerUnitG or item.Requirement):
            raise ValueError(label + 'has fields of the other sample type.')
        if item.PICUserID and item.PICUserID != (old or {}).get('PICUserID') and not cur.execute(
                'SELECT ID FROM dbo.Users WHERE ID=? AND IsActive=1', item.PICUserID).fetchone(): raise ValueError(label + 'choose an active PIC.')
        if old:
            if old['SampleType'] != item.SampleType or old['OpportunityItemID'] != item.OpportunityItemID: raise ValueError(label + 'remove it and add the other item instead.')
            cur.execute('UPDATE dbo.SampleTrackingItem SET PICUserID=?,Requirement=?,UnitQty=?,WeightPerUnitG=?,MockupQty=?,Remarks=? WHERE ID=?',
                        item.PICUserID, item.Requirement, item.UnitQty, item.WeightPerUnitG, item.MockupQty, item.Remarks, item.ID)
            continue
        if recipe:
            found = query(cur, RECIPES + ' AND s.ID=? AND i.ID=?', customer, item.RecipeSheetID or 0, item.OpportunityItemID)
            if not found: raise ValueError(label + "choose an approved Recipe Sheet of this customer's Opportunities.")
        else:
            found = query(cur, CONFIGS + ' AND k.ID=? AND i.ID=? AND u.SampleReady=1', customer, item.PackagingConfigID or 0, item.OpportunityItemID)
            if not found: raise ValueError(label + "choose packaging of this customer's Opportunities that is confirmed Sample ready in its Packaging Request.")
        source = found[0]
        cur.execute('''INSERT dbo.SampleTrackingItem(TrackingID,SampleType,OpportunityItemID,RequestedBy,PICUserID,RecipeSheetID,RecipeCode,NPDDescription,
            Requirement,UnitQty,WeightPerUnitG,PackagingConfigID,MockupQty,Remarks) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)''', identity, item.SampleType,
                    item.OpportunityItemID, source['RequestedBy'], item.PICUserID, source.get('RecipeSheetID'), source.get('RecipeCode'),
                    source.get('NPDDescription'), item.Requirement, item.UnitQty, item.WeightPerUnitG, source.get('PackagingConfigID'), item.MockupQty, item.Remarks)


@router.post('')
def sample_create(body: NewSample, ctx: AccessContext = Depends(get_access_context)):
    access(ctx, True)
    with transaction(ctx) as cur:
        ready(cur)
        replay = query(cur, 'SELECT ID,CustomerID,CreatedBy FROM dbo.SampleTracking WHERE CreationKey=?', str(body.CreationKey))
        if replay:
            if replay[0]['CustomerID'] != body.CustomerID or replay[0]['CreatedBy'] != ctx.user_id:
                raise HTTPException(409, 'This creation key belongs to another record. Refresh before retrying.')
            return {**detail(cur, replay[0]['ID']), 'replayed': True}
        if not cur.execute("SELECT ID FROM dbo.Customer WHERE ID=? AND Status='Active'", body.CustomerID).fetchone(): raise ValueError('Choose an active customer.')
        identity = cur.execute('''INSERT dbo.SampleTracking(CreationKey,CustomerID,MarketRegion,Destination,DispatchDate,Courier,AWBNo,CreatedBy)
            OUTPUT INSERTED.ID VALUES(?,?,?,?,?,?,?,?)''', str(body.CreationKey), body.CustomerID, *values(body), ctx.user_id).fetchval()
        store_items(cur, identity, body.CustomerID, body.Items)
        result = detail(cur, identity)
        audit(cur, 'SampleTracking', identity, 'Create', result, ctx)
        return result


@router.post('/{sample_id}')
def sample_save(sample_id: int, body: SaveSample, ctx: AccessContext = Depends(get_access_context)):
    access(ctx, True)
    with transaction(ctx) as cur:
        ready(cur)
        row = record(cur, sample_id, True)
        if row['RowVersion'] != body.RowVersion: raise HTTPException(409, 'This record changed. Refresh before saving.')
        cur.execute('''UPDATE dbo.SampleTracking SET MarketRegion=?,Destination=?,DispatchDate=?,Courier=?,AWBNo=?,UpdatedBy=?,UpdatedAt=SYSUTCDATETIME()
            WHERE ID=?''', *values(body), ctx.user_id, sample_id)
        store_items(cur, sample_id, row['CustomerID'], body.Items)
        result = detail(cur, sample_id)
        audit(cur, 'SampleTracking', sample_id, 'Dispatch' if body.DispatchDate and not row['DispatchDate'] else 'Save', result, ctx)
        return result
