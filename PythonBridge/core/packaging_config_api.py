"""Packaging Configs (PKC-…): the accepted packaging configuration of one Single or Mix product, kept as a
reusable record. Sales acceptance captures it (sales_response_review.decide); this module lists and reads
them. The snapshot holds the item rows as the request editor reads them (the response view needs them);
it does not keep the request header, and the workbench shows only the configuration, not the request's
requirements or workflow. The Packaging Request links to its config, not the other way round.

Configs are unique per product and configuration (migration 166): an accepted response whose fingerprint
(packaging_config_fingerprint) matches an existing config of the same product is linked to it as another
usage instead of creating a duplicate. Each usage keeps that response's own snapshot (its prices)."""
import json
import re
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from auth import AccessContext, get_access_context
from db import get_raw_cursor, _transaction_connection
from npd_api import query
from packaging_config_fingerprint import fingerprint

router = APIRouter(prefix='/api/packaging-configs', tags=['Packaging Configs'])
PAGE = 'packaging-configs'
SCOPES = {'Packaging', 'PackagingManager', 'Opportunity'}
# Sort keys map to output columns of the Configs CTE; only these names reach the SQL text.
SORTS = {'ConfigNumber': 'ID', 'ProductCode': 'ProductCode', 'ProductName': 'ProductName', 'AcceptedAt': 'AcceptedAt',
         'LastUsedAt': 'LastUsedAt', 'UsageCount': 'UsageCount'}
NUMBER = re.compile(r'^(?:PKC-)?0*(\d{1,10})$', re.IGNORECASE)
_ready = False


def access(ctx: AccessContext):
    if ctx.is_admin:
        return
    if ctx.permissions is not None:
        if ctx.permissions.get(PAGE) not in ('display', 'edit'):
            raise HTTPException(403, 'Packaging Configs display access is required.')
    elif not ctx.scopes & SCOPES:
        raise HTTPException(403, 'Packaging Configs display access is required.')


def ready(cur, required=True):
    """Migrations 165-166 are installed. Cached once found; callers that only enrich a reply pass required=False."""
    global _ready
    if not _ready:
        _ready = cur.execute("SELECT OBJECT_ID('dbo.PackagingConfigUsage','U')").fetchval() is not None
    if required and not _ready:
        raise HTTPException(503, 'Install SQL migrations 165 and 166 before using Packaging Configs.')
    return _ready


def sql_message(exc):
    """The text of a THROW 53165 from the Packaging Config procedures, or None."""
    text = str(exc)
    if '53165' not in text:
        return None
    match = re.search(r'\[SQL Server\]([^\[\]]+?)(?: \(\d+\))?(?:\s*\(SQLExecDirectW\))?["\')]*$', text)
    return (match.group(1) if match else 'The Packaging Config could not be saved.').strip()


def family_snapshot(username, request_item_id):
    """The item rows of one Single product or Mix family, parent first, as the request editor reads them."""
    from request_views import item_read
    with get_raw_cursor() as cur:
        rows = query(cur, 'SELECT RequestID,OpportunityItemID FROM dbo.PackagingConfigurationRequestItem WHERE ID=?', request_item_id)
    if not rows:
        raise HTTPException(404, 'The packaging response was not found.')
    header = rows[0]
    items = item_read(username, header['RequestID'], 1, 1000, None, None, '[]')['rows']
    family = [r for r in items if r['ItemID'] == request_item_id or r.get('ParentItemID') == header['OpportunityItemID']]
    family.sort(key=lambda r: (r['ItemID'] != request_item_id, r['ItemID']))
    return {'Version': 2, 'Items': jsonable_encoder(family)}


def commit(cur):
    """Commit a standalone write; inside a caller's shared transaction (tests) the caller decides."""
    if _transaction_connection.get() is None:
        cur.commit()


def config_snapshot(username, config_id, stored):
    """A config's item rows; configs created by migration 165 capture them once from their approved rows."""
    if stored is not None:
        return json.loads(stored).get('Items', [])
    with get_raw_cursor() as cur:
        item = cur.execute('SELECT RequestItemID FROM dbo.PackagingConfig WHERE ID=?', config_id).fetchval()
    captured = family_snapshot(username, item)
    for row in captured['Items']:
        row['ItemStage'] = 'Approved'
    with get_raw_cursor() as cur:
        cur.execute('EXEC dbo.usp_PackagingConfig_SetSnapshot ?,?', config_id, json.dumps(captured))
        saved = cur.fetchone()
        while cur.nextset():
            pass
        commit(cur)
    return json.loads(saved[0] if saved and saved[0] else json.dumps(captured)).get('Items', [])


def ensure_fingerprints(username, product_ids):
    """Fingerprint configs accepted before 166 for these products, oldest first: the oldest stays canonical
    and later identical ones are flagged as duplicates (kept, never merged)."""
    ids = sorted({int(p) for p in product_ids if p})
    if not ids:
        return
    with get_raw_cursor() as cur:
        if not ready(cur, False):
            return
        pending = query(cur, '''SELECT ID,SnapshotJSON FROM dbo.PackagingConfig
            WHERE Fingerprint IS NULL AND ProductID IN (SELECT CAST(value AS INT) FROM OPENJSON(?)) ORDER BY ID''', json.dumps(ids))
    for row in pending:
        value = fingerprint(config_snapshot(username, row['ID'], row['SnapshotJSON']))
        with get_raw_cursor() as cur:
            cur.execute('EXEC dbo.usp_PackagingConfig_SetFingerprint ?,?', row['ID'], value)
            while cur.nextset():
                pass
            commit(cur)


def capture(cur, ctx, request_item_id, snapshot, versions):
    """Inside the acceptance transaction: link the response to the product's config with the same
    configuration, or create one, when the captured rows are still the locked ones.
    Returns (config number, reused), or (None, False) before migration 166."""
    if not ready(cur, False):
        return None, False
    captured = {str(r['ItemID']): r.get('ItemRowVersion') for r in snapshot['Items']}
    if captured != {str(k): v for k, v in versions.items()}:
        raise HTTPException(409, 'The packaging family changed. Refresh before reviewing.')
    for row in snapshot['Items']:
        row['ItemStage'] = 'Approved'
    try:
        cur.execute('EXEC dbo.usp_PackagingConfig_Capture ?,?,?,?', request_item_id, ctx.user_id, json.dumps(snapshot),
                    fingerprint(snapshot['Items']))
        result = cur.fetchone()
        while cur.nextset():
            pass
    except Exception as exc:
        message = sql_message(exc)
        if message:
            raise HTTPException(409, message) from exc
        raise
    return (result[1], bool(result[2])) if result else (None, False)


def numbers_by_item(cur, where, *params):
    """{request item ID: config number} for the parent and children of each config matching `where`
    (a condition on h, the request header), through each accepted response's usage. Empty before 166."""
    if not ready(cur, False):
        return {}
    rows = query(cur, '''SELECT i.ID,c.ConfigNumber FROM dbo.PackagingConfigUsage u
        JOIN dbo.PackagingConfig c ON c.ID=u.ConfigID
        JOIN dbo.PackagingConfigurationRequest h ON h.ID=u.RequestID
        JOIN dbo.PackagingConfigurationRequestItem i ON i.RequestID=u.RequestID
        JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID
        WHERE (i.ID=u.RequestItemID OR o.ParentItemID=u.OpportunityItemID) AND ''' + where, *params)
    return {r['ID']: r['ConfigNumber'] for r in rows}


def config_id(value: str):
    match = NUMBER.match(value.strip())
    if not match:
        raise HTTPException(404, 'Packaging Config was not found.')
    return int(match.group(1))


COLUMNS = '''c.ID,c.ConfigNumber,c.RequestItemID,c.RequestID,c.OpportunityItemID,c.ProductID,c.ProductCode,c.ProductName,
    c.ConfigType,c.ChildCount,c.SnapshotOrigin,c.SnapshotCapturedAt,c.AcceptedAt,accepted.UserName AcceptedByName,
    COALESCE(i.ResponseLayerCount,i.RequestedLayerCount,1) LayerCount,dbo.fn_RequestPackagingLayerStart(i.ID) LayerStart,
    i.ResponsePalletSize PalletSize,i.SelectedContainerType ContainerType,i.ApplicableNetWeightGrams NetWeightGrams,
    CASE WHEN c.DuplicateOfConfigID IS NULL THEN 'Active' ELSE 'Duplicate' END Status,duplicate_of.ConfigNumber DuplicateOf,
    usage.UsageCount,usage.LastUsedAt,
    (SELECT COUNT(*) FROM dbo.PackagingConfig same WHERE same.ProductID=c.ProductID AND same.DuplicateOfConfigID IS NULL) ProductConfigCount'''
SOURCE = '''FROM dbo.PackagingConfig c
    JOIN dbo.PackagingConfigurationRequestItem i ON i.ID=c.RequestItemID
    LEFT JOIN dbo.Users accepted ON accepted.ID=c.AcceptedBy
    LEFT JOIN dbo.PackagingConfig duplicate_of ON duplicate_of.ID=c.DuplicateOfConfigID
    OUTER APPLY(SELECT COUNT(*) UsageCount,MAX(u.AcceptedAt) LastUsedAt FROM dbo.PackagingConfigUsage u WHERE u.ConfigID=c.ID) usage'''


@router.get('')
def config_list(search: str = Query('', max_length=200), config_type: str = Query('', pattern='^(|Single|Mix)$'),
                status: str = Query('', pattern='^(|Active|Duplicate)$'), product_id: int | None = Query(None, ge=1),
                page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=200),
                sort: str = Query('', pattern='^(|(ConfigNumber|ProductCode|ProductName|AcceptedAt|LastUsedAt|UsageCount):(asc|desc))$'),
                ctx: AccessContext = Depends(get_access_context)):
    access(ctx)
    column, _, direction = sort.partition(':')
    order = (SORTS[column] + ' ' + direction.upper() + ',') if column else ''
    like = '%' + search.strip() + '%'
    # Configuration identity only: the PKC number and the products (Mix children included).
    where = '''WHERE (c.ConfigNumber LIKE ? OR c.ProductCode LIKE ? OR c.ProductName LIKE ?
        OR EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem child JOIN dbo.OpportunityItem co ON co.ID=child.OpportunityItemID
         WHERE child.RequestID=c.RequestID AND co.ParentItemID=c.OpportunityItemID AND (child.ProductCode LIKE ? OR child.ProductName LIKE ?)))
        AND (?='' OR c.ConfigType=?) AND (? IS NULL OR c.ProductID=?)'''
    params = [like] * 5 + [config_type, config_type, product_id, product_id]
    with get_raw_cursor() as cur:
        ready(cur)
        rows = query(cur, f'''WITH Configs AS (SELECT {COLUMNS} {SOURCE} {where})
            SELECT * FROM Configs WHERE (?='' OR Status=?) ORDER BY {order} ID DESC
            OFFSET ? ROWS FETCH NEXT ? ROWS ONLY''', *params, status, status, (page - 1) * page_size, page_size)
        total = cur.execute(f'''WITH Configs AS (SELECT {COLUMNS} {SOURCE} {where})
            SELECT COUNT(*) FROM Configs WHERE (?='' OR Status=?)''', *params, status, status).fetchval()
    return {'rows': rows, 'total': total, 'page': page, 'page_size': page_size}


def reference_sources(rows):
    """Request items a response copied sections from (Copy reference / Use Packaging Config)."""
    sources = set()
    for row in rows:
        try:
            setup = json.loads(row.get('ReferenceSetupJSON') or '{}')
        except (TypeError, ValueError):
            continue
        for section in setup.values() if isinstance(setup, dict) else []:
            if isinstance(section, dict) and isinstance(section.get('SourceItemID'), int):
                sources.add(section['SourceItemID'])
    return sources


def match_rows(username, rows, drafts):
    """{root item ID: {Status, ConfigNumber}} for the Single products and Mix parents among item rows read by
    request_views.item_read: Linked (accepted), Matches (an existing config of the product is identical, so
    acceptance reuses it), Changed (copied from a config, then edited: acceptance creates a new one) or New.
    Without draft access only responses awaiting Sales or accepted are judged. A Mix family is judged only
    when all its children are among the rows."""
    rows = [r for r in rows if r.get('ItemStage') != 'Canceled']
    present = {r['OpportunityItemID'] for r in rows}
    roots = [r for r in rows if not r.get('ParentItemID') or r['ParentItemID'] not in present]
    if not roots:
        return {}
    with get_raw_cursor() as cur:
        if not ready(cur, False):
            return {}
        linked = {r['RequestItemID']: r['ConfigNumber'] for r in query(cur, '''SELECT u.RequestItemID,c.ConfigNumber
            FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig c ON c.ID=u.ConfigID
            WHERE u.RequestID IN (SELECT CAST(value AS INT) FROM OPENJSON(?))''', json.dumps(sorted({r['RequestID'] for r in roots})))}
    ensure_fingerprints(username, [r['ProductID'] for r in roots if r['ItemID'] not in linked])
    result = {}
    with get_raw_cursor() as cur:
        for root in roots:
            family = [root] + [r for r in rows if r.get('ParentItemID') == root['OpportunityItemID'] and r is not root]
            entry = {'ItemID': root['ItemID'], 'Status': 'New', 'ConfigNumber': None}
            if root['ItemID'] in linked:
                entry.update(Status='Linked', ConfigNumber=linked[root['ItemID']])
            elif not drafts and any(r.get('ItemStage') not in ('Awaiting Sales', 'Approved') for r in family):
                continue
            else:
                match = cur.execute('''SELECT ConfigNumber FROM dbo.PackagingConfig
                    WHERE ProductID=? AND Fingerprint=? AND DuplicateOfConfigID IS NULL''', root['ProductID'], fingerprint(family)).fetchval()
                if match:
                    entry.update(Status='Matches', ConfigNumber=match)
                else:
                    sources = sorted(reference_sources(family))
                    based = numbers_by_item(cur, 'i.ID IN (SELECT CAST(value AS INT) FROM OPENJSON(?))', json.dumps(sources)) if sources else {}
                    if based:
                        entry.update(Status='Changed', ConfigNumber=based[sources[0]] if sources[0] in based else next(iter(based.values())))
            result[root['ItemID']] = entry
    return result


def can_read_drafts(ctx):
    return ctx.is_admin or bool(ctx.scopes & {'Packaging', 'PackagingManager'})


@router.get('/match')
def config_match(request_id: int = Query(..., ge=1), ctx: AccessContext = Depends(get_access_context)):
    """What Sales acceptance will do with each saved response of a request (see match_rows). The request
    editor gets the same answer with its item read (config_match=true); this endpoint serves Sales review."""
    access(ctx)
    from request_views import item_read
    with get_raw_cursor() as cur:
        ready(cur)
    rows = item_read(ctx.username, request_id, 1, 1000, None, None, '[]')['rows']
    return {'items': list(match_rows(ctx.username, rows, can_read_drafts(ctx)).values())}


def usage_prices(items):
    """What one accepted use paid: the parent's layer and pallet prices from that usage's snapshot."""
    root = next((r for r in items if not r.get('ParentItemID')), items[0] if items else {})
    pallet = root.get('PalletPricingJSON')
    try:
        pallet = json.loads(pallet) if isinstance(pallet, str) else pallet
    except ValueError:
        pallet = None
    layers = [{'Layer': order, 'UnitPrice': root.get(order + 'PricePerUnit'), 'CurrencyCode': root.get(order + 'PriceCurrencyCode')}
              for order in ('Primary', 'Secondary', 'Tertiary', 'Quaternary') if root.get(order + 'PricePerUnit') is not None]
    return {'Layers': layers,
            'Pallet': {'UnitPrice': pallet.get('UnitPrice'), 'CurrencyCode': pallet.get('CurrencyCode')}
            if isinstance(pallet, dict) and pallet.get('UnitPrice') is not None else None}


@router.get('/{number}')
def config_read(number: str, ctx: AccessContext = Depends(get_access_context)):
    access(ctx)
    identity = config_id(number)
    with get_raw_cursor() as cur:
        ready(cur)
        # The request number alone, for the "Source request" link; no other request details.
        rows = query(cur, f'''SELECT {COLUMNS},c.SnapshotJSON,
            (SELECT h.RequestNumber FROM dbo.PackagingConfigurationRequest h WHERE h.ID=c.RequestID) RequestNumber
            {SOURCE} WHERE c.ID=?''', identity)
        if not rows:
            raise HTTPException(404, 'Packaging Config was not found.')
        config = rows[0]
        snapshot = config.pop('SnapshotJSON')
        usages = query(cur, '''SELECT u.ID,u.AcceptedAt,accepted.UserName AcceptedByName,u.SnapshotJSON,
            CAST(CASE WHEN u.RequestItemID=c.RequestItemID THEN 1 ELSE 0 END AS BIT) IsOrigin
            FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig c ON c.ID=u.ConfigID
            LEFT JOIN dbo.Users accepted ON accepted.ID=u.AcceptedBy
            WHERE u.ConfigID=? ORDER BY u.AcceptedAt DESC,u.ID DESC''', identity)
    items = config_snapshot(ctx.username, identity, snapshot)
    for usage in usages:
        stored = usage.pop('SnapshotJSON')
        usage.update(usage_prices(json.loads(stored).get('Items', []) if stored else items if usage['IsOrigin'] else []))
    # Snapshots captured before Version 2 also stored the request header; it is not returned.
    return {'config': config, 'items': items, 'usages': usages}
