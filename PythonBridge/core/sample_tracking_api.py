"""Sample Tracking (SMP-…): one record per parcel of samples sent to a customer, kept by NPD.

A Recipe sample comes from a manager-approved Recipe Sheet, a Packaging sample from a manager-approved Packaging
Request item that Packaging confirmed as Sample ready, with its quantity and details. Neither waits for Sales. Both
belong to an Opportunity item of the record's customer. The Recipe Code, NPD Description, complete date of packaging and
children of a Mix are kept as they were when the sample was added.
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
    if cur.execute("SELECT COL_LENGTH('dbo.SampleTrackingItem','PackagingRequestItemID')").fetchval() is None:
        raise HTTPException(503, 'Install SQL migrations 173 to 178 before using Sample Tracking.')


# The workspace shows dates in Bangkok time (UTC+7); the complete date is the day Packaging ticked Sample ready.
COMPLETED = 'CASE WHEN ready.SampleReady=1 THEN CONVERT(DATE,DATEADD(HOUR,7,ready.SampleReadyAt)) END'
# The Packaging Manager approved the response: the Single product, or the Mix parent with all of its children.
APPROVED = '''i.ParentItemID IS NULL AND q.Stage IN('Awaiting Sales','Approved') AND NOT EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem fq
   JOIN dbo.OpportunityItem fi ON fi.ID=fq.OpportunityItemID WHERE fq.RequestID=q.RequestID AND fi.ParentItemID=i.ID AND fq.Stage NOT IN('Awaiting Sales','Approved'))'''
# Recipe samples of a Mix are its children: they are listed under their parent.
PARENT = '''i.ParentItemID,mix.ProductCode ParentProductCode,mix.ProductName ParentProductName'''
PARENT_JOIN = ''' LEFT JOIN dbo.OpportunityItem parent ON parent.ID=i.ParentItemID LEFT JOIN dbo.Product mix ON mix.ID=parent.ProductID'''

HEADER = '''SELECT t.ID,t.SampleNumber,t.CustomerID,c.CustomerName,t.MarketRegion,t.Destination,t.DispatchDate,t.Courier,t.AWBNo,
 creator.UserName CreatedByName,t.CreatedAt,editor.UserName UpdatedByName,t.UpdatedAt,t.RowVersion
 FROM dbo.SampleTracking t JOIN dbo.Customer c ON c.ID=t.CustomerID JOIN dbo.Users creator ON creator.ID=t.CreatedBy
 LEFT JOIN dbo.Users editor ON editor.ID=t.UpdatedBy'''

# The Packaging Config of a sent sample. One sent before Sales accepted gets it on acceptance, unless the response was
# returned and approved again after the sample was added: then another packaging was accepted.
SENT_CONFIG = ''' LEFT JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=x.PackagingRequestItemID
 LEFT JOIN dbo.PackagingConfigUsage u ON u.RequestItemID=q.ID AND x.PackagingConfigID IS NULL AND x.AddedAt>=q.ReviewedAt
 LEFT JOIN dbo.PackagingConfig used ON used.ID=u.ConfigID
 LEFT JOIN dbo.PackagingConfig k ON k.ID=COALESCE(x.PackagingConfigID,used.DuplicateOfConfigID,used.ID)'''

ITEMS = '''SELECT x.ID,x.TrackingID,x.SampleType,x.OpportunityItemID,i.OpportunityID,o.OpportunityNumber,o.OpportunityDesc,p.ProductCode,p.ProductName,
 requester.UserName RequestedByName,x.PICUserID,pic.UserName PIC,x.RecipeSheetID,s.SheetNumber,x.RecipeCode,x.NPDDescription,x.Requirement,x.UnitQty,
 x.WeightPerUnitG,k.ID PackagingConfigID,k.ConfigNumber,x.PackagingRequestItemID,q.RequestID,x.MockupQty,x.Remarks,x.CompleteDate,x.ChildrenJSON,
 CASE WHEN x.SampleType='Recipe' THEN i.RecipeSampleNote ELSE i.PackagingSampleNote END SampleNote,
 CASE WHEN x.SampleType='Recipe' THEN i.RecipeSampleDate ELSE i.PackagingSampleDate END SampleDate,''' + PARENT + '''
 FROM dbo.SampleTrackingItem x JOIN dbo.OpportunityItem i ON i.ID=x.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID
 JOIN dbo.Product p ON p.ID=i.ProductID JOIN dbo.Users requester ON requester.ID=x.RequestedBy LEFT JOIN dbo.Users pic ON pic.ID=x.PICUserID
 LEFT JOIN dbo.NPDRecipeSheet s ON s.ID=x.RecipeSheetID ''' + SENT_CONFIG + PARENT_JOIN

# What can be sent, with the item it belongs to. Requested By and PIC are those of the request behind it.
RECIPES = '''SELECT s.ID RecipeSheetID,s.SheetNumber,COALESCE(s.RecipeCode,s.SheetNumber) RecipeCode,r.Description NPDDescription,
 i.ID OpportunityItemID,o.OpportunityNumber,o.OpportunityDesc,p.ProductCode,p.ProductName,i.ProductNetWeightGrams WeightGrams,
 h.RequestedBy,requester.UserName RequestedByName,q.PICUserID,pic.UserName PIC,i.RecipeSampleRequired SampleRequired,
 i.RecipeSampleNote SampleNote,i.RecipeSampleDate SampleDate,''' + PARENT + ''',
 (SELECT TOP(1) t.SampleNumber FROM dbo.SampleTrackingItem x JOIN dbo.SampleTracking t ON t.ID=x.TrackingID
   WHERE x.RecipeSheetID=s.ID AND x.OpportunityItemID=i.ID ORDER BY x.ID DESC) LastSample
 FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem q ON q.ID=s.RequestItemID JOIN dbo.NPDRecipeRequest h ON h.ID=q.RequestID
 JOIN dbo.OpportunityItem i ON i.ID=q.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID
 JOIN dbo.Users requester ON requester.ID=h.RequestedBy LEFT JOIN dbo.Users pic ON pic.ID=q.PICUserID LEFT JOIN dbo.NPDRecipe r ON r.ID=s.RecipeID''' + PARENT_JOIN + '''
 WHERE s.ApprovalStatus='Approved' AND q.IsLinked=1 AND o.CustomerID=?'''
CONFIGS = '''SELECT q.ID PackagingRequestItemID,q.RequestID,q.Stage RequestStage,k.ID PackagingConfigID,k.ConfigNumber,
 i.ID OpportunityItemID,o.OpportunityNumber,o.OpportunityDesc,p.ProductCode,p.ProductName,
 h.RequestedBy,requester.UserName RequestedByName,q.PICUserID,pic.UserName PIC,i.PackagingSampleRequired SampleRequired,COALESCE(ready.SampleReady,0) SampleReady,
 i.PackagingSampleNote SampleNote,i.PackagingSampleDate SampleDate,ready.Quantity SampleQuantity,ready.DetailsNote SampleDetails,''' + COMPLETED + ''' CompleteDate,
 (SELECT cq.ProductCode,cq.ProductName,cd.Quantity,cd.DetailsNote FROM dbo.PackagingConfigurationRequestItem cq
   JOIN dbo.OpportunityItem ci ON ci.ID=cq.OpportunityItemID LEFT JOIN dbo.PackagingSampleDetail cd ON cd.RequestItemID=cq.ID
   WHERE cq.RequestID=q.RequestID AND ci.ParentItemID=i.ID ORDER BY ci.MixChildNumber,ci.ID FOR JSON PATH,INCLUDE_NULL_VALUES) ChildrenJSON,
 (SELECT TOP(1) t.SampleNumber FROM dbo.SampleTrackingItem x JOIN dbo.SampleTracking t ON t.ID=x.TrackingID
   WHERE (x.PackagingRequestItemID=q.ID OR x.PackagingConfigID=k.ID) AND x.OpportunityItemID=i.ID ORDER BY x.ID DESC) LastSample
 FROM dbo.PackagingConfigurationRequestItem q JOIN dbo.PackagingConfigurationRequest h ON h.ID=q.RequestID
 JOIN dbo.OpportunityItem i ON i.ID=q.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID
 JOIN dbo.Users requester ON requester.ID=h.RequestedBy LEFT JOIN dbo.Users pic ON pic.ID=q.PICUserID
 LEFT JOIN dbo.PackagingConfigUsage u ON u.RequestItemID=q.ID LEFT JOIN dbo.PackagingConfig used ON used.ID=u.ConfigID
 LEFT JOIN dbo.PackagingConfig k ON k.ID=COALESCE(used.DuplicateOfConfigID,used.ID)
 LEFT JOIN dbo.PackagingSampleDetail ready ON ready.RequestItemID=q.ID
 WHERE ''' + APPROVED + ''' AND o.CustomerID=?'''


def with_children(rows):
    """Rows with the children of a Mix packaging sample as a list: product, quantity and details note."""
    for row in rows: row['Children'] = json.loads(row.pop('ChildrenJSON') or '[]')
    return rows


def record(cur, identity, lock=False):
    if lock: cur.execute('SELECT ID FROM dbo.SampleTracking WITH(UPDLOCK,HOLDLOCK) WHERE ID=?', identity).fetchone()
    rows = query(cur, HEADER + ' WHERE t.ID=?', identity)
    if not rows: raise HTTPException(404, 'Sample Tracking record was not found. Refresh the list.')
    return rows[0]


def detail(cur, identity):
    return {'row': record(cur, identity), 'items': with_children(query(cur, ITEMS + ' WHERE x.TrackingID=? ORDER BY x.SampleType DESC,x.ID', identity))}


@router.get('')
def sample_list(search: str = Query('', max_length=200), status: Literal['', 'Preparing', 'Dispatched'] = '', page: int = Query(1, ge=1),
                page_size: int = Query(25, ge=1, le=200), ctx: AccessContext = Depends(get_access_context)):
    access(ctx)
    where, params = ['1=1'], []
    if search.strip():
        like = '%' + ''.join('[' + c + ']' if c in '[%_' else c for c in search.strip()) + '%'
        where.append('''(t.SampleNumber LIKE ? OR c.CustomerName LIKE ? OR t.AWBNo LIKE ? OR t.Destination LIKE ? OR EXISTS(SELECT 1 FROM dbo.SampleTrackingItem x
            JOIN dbo.OpportunityItem i ON i.ID=x.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID''' + SENT_CONFIG + ''' WHERE x.TrackingID=t.ID AND (o.OpportunityNumber LIKE ? OR p.ProductCode LIKE ?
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
    """The customer's approved Recipe Sheets and Sample ready packaging, and the items whose sample is required but cannot be sent yet."""
    access(ctx)
    with get_raw_cursor() as cur:
        ready(cur)
        recipes = query(cur, RECIPES + ' ORDER BY i.RecipeSampleRequired DESC,s.ID DESC', customer_id)
        configs = with_children(query(cur, CONFIGS + ' ORDER BY i.PackagingSampleRequired DESC,q.ID DESC', customer_id))
        required = query(cur, '''SELECT i.ID OpportunityItemID,o.OpportunityNumber,p.ProductCode,p.ProductName,i.RecipeSampleRequired,i.PackagingSampleRequired
            FROM dbo.OpportunityItem i JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Product p ON p.ID=i.ProductID
            WHERE o.CustomerID=? AND (i.RecipeSampleRequired=1 OR i.PackagingSampleRequired=1) ORDER BY o.ID DESC,i.ID''', customer_id)
    with_recipe, with_config = {r['OpportunityItemID'] for r in recipes}, {r['OpportunityItemID'] for r in configs}
    # Two requests of one item can have used the same config: it is offered once, as last confirmed.
    source = lambda c: (c['PackagingConfigID'], c['OpportunityItemID']) if c['PackagingConfigID'] else c['PackagingRequestItemID']
    sendable = list({source(c): c for c in reversed(configs) if c.pop('SampleReady')}.values())[::-1]
    can_send = {c['OpportunityItemID'] for c in sendable}
    waiting = []
    for item in required:
        identity = {k: item[k] for k in ('OpportunityItemID', 'OpportunityNumber', 'ProductCode', 'ProductName')}
        if item['RecipeSampleRequired'] and item['OpportunityItemID'] not in with_recipe:
            waiting.append({**identity, 'SampleType': 'Recipe', 'Reason': 'No approved Recipe Sheet'})
        if item['PackagingSampleRequired'] and item['OpportunityItemID'] not in can_send:
            waiting.append({**identity, 'SampleType': 'Packaging',
                            'Reason': 'Packaging has not confirmed Sample ready in the Packaging Request' if item['OpportunityItemID'] in with_config else 'No packaging response approved by the Packaging Manager'})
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


READY = '''SELECT member.ID RequestItemID,mi.ParentItemID,COALESCE(ready.SampleReady,0) SampleReady,who.UserName SampleReadyByName,ready.SampleReadyAt,
 ''' + COMPLETED + ''' SampleCompleteDate,ready.RowVersion SampleVersion,ready.Quantity SampleQuantity,ready.DetailsNote SampleDetails
 FROM dbo.PackagingConfigurationRequestItem q JOIN dbo.OpportunityItem i ON i.ID=q.OpportunityItemID
 JOIN dbo.PackagingConfigurationRequestItem member ON member.RequestID=q.RequestID
 JOIN dbo.OpportunityItem mi ON mi.ID=member.OpportunityItemID AND (member.ID=q.ID OR mi.ParentItemID=i.ID)
 LEFT JOIN dbo.PackagingSampleDetail ready ON ready.RequestItemID=member.ID LEFT JOIN dbo.Users who ON who.ID=ready.SampleReadyBy
 WHERE ''' + APPROVED


def ready_rows(rows):
    """{request item ID: its sample}. The answer belongs to the Single product or Mix parent; children have only their quantity and details."""
    result = {}
    for row in rows:
        item, child = row.pop('RequestItemID'), row.pop('ParentItemID') is not None
        row['SampleReady'] = bool(row['SampleReady'])
        result[item] = {k: row[k] for k in ('SampleQuantity', 'SampleDetails')} if child else row
    return result


def sample_ready_by_item(cur, request_ids):
    """The samples of the manager-approved items of these requests, by request item ID."""
    return ready_rows(query(cur, READY + ' AND q.RequestID IN (SELECT CAST(value AS INT) FROM OPENJSON(?))', json.dumps(request_ids)))


class ReadyItem(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    ItemID: int = Field(ge=1)
    Quantity: int | None = Field(None, ge=1, le=1_000_000)
    DetailsNote: str | None = Field(None, max_length=1000)


class SampleReady(BaseModel):
    model_config = ConfigDict(extra='forbid')
    SampleReady: bool = Field(strict=True)
    # None while nothing was saved for the item yet.
    RowVersion: str | None = None
    # The Single product, or the Mix parent and its children. Not used when the tick is removed.
    Items: list[ReadyItem] = Field(default_factory=list, max_length=200)


@request_router.post('/items/{item_id}/sample-ready')
def confirm_sample_ready(item_id: int, body: SampleReady, ctx: AccessContext = Depends(get_access_context)):
    """Packaging confirms that the mock-up of a manager-approved request item can be sent, also while the response
    awaits Sales, with the quantity and details of the product or of the Mix parent and each child. The complete date is the day it was first ticked; correcting the details
    keeps it. Removing the tick keeps the details, and so does a return by Sales, which removes it. Parcels already recorded are not affected."""
    if not (ctx.is_admin or ctx.scopes & {'Packaging', 'PackagingManager'} and (ctx.permissions is None or ctx.permissions.get('requests') == 'edit')):
        raise HTTPException(403, 'Packaging access is required to confirm Sample ready.')
    with transaction(ctx) as cur:
        ready(cur)
        # The lock also keeps a Sales return, which removes the tick, from crossing this save.
        if not cur.execute('SELECT ID FROM dbo.PackagingConfigurationRequestItem WITH(UPDLOCK,HOLDLOCK) WHERE ID=?', item_id).fetchone():
            raise HTTPException(404, 'Packaging Request item was not found.')
        family = lambda: ready_rows(query(cur, READY + ' AND q.ID=?', item_id))
        reply = lambda items: {**items[item_id], 'Items': [{'ItemID': k, 'SampleQuantity': v['SampleQuantity'], 'SampleDetails': v['SampleDetails']} for k, v in items.items()]}
        saved = family()
        if item_id not in saved:
            raise HTTPException(409, 'Sample ready can be confirmed once the Packaging Manager approves the response. A Mix is confirmed on its parent.')
        sent = {i.ItemID: (i.Quantity, i.DetailsNote or None) for i in body.Items}
        if len(sent) != len(body.Items) or not set(sent) <= set(saved): raise ValueError('The samples do not belong to this request item. Refresh before saving.')
        if body.SampleReady and not sent.get(item_id, (None,))[0]: raise ValueError('Enter the sample Quantity.')
        edits = {k: v for k, v in sent.items() if v != (saved[k]['SampleQuantity'], saved[k]['SampleDetails'])} if body.SampleReady else {}
        # The same answer again changes nothing, so a retry is safe.
        if saved[item_id]['SampleReady'] == body.SampleReady and not edits: return reply(saved)
        if saved[item_id]['SampleVersion'] != body.RowVersion: raise HTTPException(409, 'This sample changed. Refresh the items before saving.')
        for key, (quantity, note) in edits.items():
            cur.execute('''UPDATE dbo.PackagingSampleDetail SET Quantity=?,DetailsNote=?,UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE RequestItemID=?;
                IF @@ROWCOUNT=0 INSERT dbo.PackagingSampleDetail(RequestItemID,Quantity,DetailsNote,UpdatedBy) VALUES(?,?,?,?)''',
                        quantity, note, ctx.user_id, key, key, quantity, note, ctx.user_id)
        # Touched on every save, so that its version also covers the details of the children.
        ticked = int(body.SampleReady)
        cur.execute('''UPDATE dbo.PackagingSampleDetail SET SampleReady=?,SampleReadyBy=CASE WHEN ?=1 THEN COALESCE(SampleReadyBy,?) END,
            SampleReadyAt=CASE WHEN ?=1 THEN COALESCE(SampleReadyAt,SYSUTCDATETIME()) END,UpdatedBy=?,UpdatedAt=SYSUTCDATETIME()
            WHERE RequestItemID=?''', ticked, ticked, ctx.user_id, ticked, ctx.user_id, item_id)
        result = reply(family())
        action = 'Not sample ready' if not body.SampleReady else 'Sample details' if saved[item_id]['SampleReady'] else 'Sample ready'
        audit(cur, 'PackagingRequestItem', item_id, action, {'SampleReady': body.SampleReady, 'Items': result['Items']}, ctx)
        return result


def withdraw_after_return(cur, item_ids):
    """Sales returned the packaging: it can change, so Packaging confirms the mock-up again. Quantity and details are kept."""
    if cur.execute("SELECT COL_LENGTH('dbo.PackagingSampleDetail','SampleReady')").fetchval() is None: return
    cur.execute('''UPDATE dbo.PackagingSampleDetail SET SampleReady=0,SampleReadyBy=NULL,SampleReadyAt=NULL
        WHERE SampleReady=1 AND RequestItemID IN(SELECT CAST(value AS INT) FROM OPENJSON(?))''', json.dumps(item_ids))


class Item(BaseModel):
    """A saved item keeps its source (ID only); a new one names the Recipe Sheet or Packaging Request item it sends."""
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    ID: int | None = Field(None, ge=1)
    SampleType: Literal['Recipe', 'Packaging']
    OpportunityItemID: int = Field(ge=1)
    RecipeSheetID: int | None = Field(None, ge=1)
    PackagingRequestItemID: int | None = Field(None, ge=1)
    PICUserID: int | None = Field(None, ge=1)
    Requirement: str | None = Field(None, max_length=1000)
    UnitQty: int | None = Field(None, ge=1, le=1_000_000)
    WeightPerUnitG: Decimal | None = Field(None, gt=0, max_digits=15, decimal_places=3, allow_inf_nan=False)
    MockupQty: int | None = Field(None, ge=1, le=1_000_000)
    Remarks: str | None = Field(None, max_length=1000)
    # Chosen by NPD for a recipe. A packaging sample always has the day Packaging ticked Sample ready.
    CompleteDate: date | None = None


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
        if not recipe and not item.MockupQty: raise ValueError(label + 'enter the Quantity.')
        if recipe and (item.MockupQty or item.Remarks) or not recipe and (item.UnitQty or item.WeightPerUnitG or item.Requirement):
            raise ValueError(label + 'has fields of the other sample type.')
        if item.PICUserID and item.PICUserID != (old or {}).get('PICUserID') and not cur.execute(
                'SELECT ID FROM dbo.Users WHERE ID=? AND IsActive=1', item.PICUserID).fetchone(): raise ValueError(label + 'choose an active PIC.')
        if old:
            if old['SampleType'] != item.SampleType or old['OpportunityItemID'] != item.OpportunityItemID: raise ValueError(label + 'remove it and add the other item instead.')
            cur.execute('UPDATE dbo.SampleTrackingItem SET PICUserID=?,Requirement=?,UnitQty=?,WeightPerUnitG=?,MockupQty=?,Remarks=?,CompleteDate=? WHERE ID=?',
                        item.PICUserID, item.Requirement, item.UnitQty, item.WeightPerUnitG, item.MockupQty, item.Remarks,
                        item.CompleteDate if recipe else old['CompleteDate'], item.ID)
            continue
        if recipe:
            found = query(cur, RECIPES + ' AND s.ID=? AND i.ID=?', customer, item.RecipeSheetID or 0, item.OpportunityItemID)
            if not found: raise ValueError(label + "choose an approved Recipe Sheet of this customer's Opportunities.")
        else:
            found = query(cur, CONFIGS + ' AND q.ID=? AND i.ID=? AND ready.SampleReady=1', customer, item.PackagingRequestItemID or 0, item.OpportunityItemID)
            if not found: raise ValueError(label + "choose packaging of this customer's Opportunities that is confirmed Sample ready in its Packaging Request.")
        source = found[0]
        cur.execute('''INSERT dbo.SampleTrackingItem(TrackingID,SampleType,OpportunityItemID,RequestedBy,PICUserID,RecipeSheetID,RecipeCode,NPDDescription,
            Requirement,UnitQty,WeightPerUnitG,PackagingConfigID,PackagingRequestItemID,MockupQty,Remarks,CompleteDate,ChildrenJSON) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''', identity, item.SampleType,
                    item.OpportunityItemID, source['RequestedBy'], item.PICUserID, source.get('RecipeSheetID'), source.get('RecipeCode'),
                    source.get('NPDDescription'), item.Requirement, item.UnitQty, item.WeightPerUnitG, source.get('PackagingConfigID'), source.get('PackagingRequestItemID'), item.MockupQty, item.Remarks,
                    item.CompleteDate if recipe else source['CompleteDate'], source.get('ChildrenJSON'))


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
