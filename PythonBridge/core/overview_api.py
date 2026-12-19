"""Overview report (docs/overview-report.md): every Opportunity with the workflow steps of its items.

Read-only. It reuses the Opportunity list query (opportunity_views.sorted_grid), so each item's progress is the
same saved evidence the Stage Summary tab shows, with the same access checks. Each step of each top-level item is
"done", "open" (not complete yet) or "na" (not related: no recipe needed, or the item was stopped or went past it).
The item and Opportunity statuses are the work status (work_status.py), the same as on the Opportunity list.
A Mix counts as one item; its children are summarised in the parent, as on the Stage Summary tab."""
import json
from fastapi import APIRouter, Depends, HTTPException, Query
from auth import AccessContext, get_access_context
from db import get_raw_cursor
from opportunity_views import slim_web_rows, sorted_grid
from work_status import STATUSES, STEPS, day, describe, is_late, opportunity_status, text

router = APIRouter(prefix="/api/overview", tags=["Overview"])
PAGE = "overview"
# Opportunities read for one report. Beyond it the newest are shown and the page asks for narrower filters.
LIMIT = 300
CHUNK = 50

def access(ctx):
    if ctx.is_admin:
        return
    allowed = ctx.permissions.get(PAGE) in ("display", "edit") if ctx.permissions is not None else "Opportunity" in ctx.scopes
    if not allowed or "Opportunity" not in ctx.scopes:
        raise HTTPException(403, "Overview needs display access to Overview and access to Opportunities.")


def summarise(rows, extras):
    """Opportunity records from the Opportunity list rows (headers repeated on each item row)."""
    opportunities = {}
    for row in rows:
        number = row.get("OpportunityNumber")
        if number not in opportunities:
            extra = extras.get(row.get("OpportunityID"), {})
            opportunities[number] = {
                "OpportunityID": row.get("OpportunityID"), "OpportunityNumber": number, "OpportunityDesc": row.get("OpportunityDesc"),
                "CustomerName": row.get("CustomerName"), "HeaderStage": row.get("HeaderStage"),
                "BidOpen": day(row.get("BidOpen")), "BidClose": day(row.get("BidClose")), "EstimateDeliveryDate": day(row.get("EstimateDeliveryDate")),
                "SalesPerson": extra.get("SalesPerson"), "MarketCode": extra.get("MarketCode"), "MarketName": extra.get("MarketName"),
                "UpdatedAt": text(extra.get("UpdatedAt"))[:19], "Items": [], "_children": {},
            }
        record = opportunities[number]
        if row.get("ItemID") is None:
            continue
        if row.get("ParentItemID"):
            record["_children"][row["ParentItemID"]] = record["_children"].get(row["ParentItemID"], 0) + 1
            continue
        described = describe(row)
        record["Items"].append({
            "ItemID": row["ItemID"], "ItemNumber": text(row.get("ItemNumber")), "ProductCode": row.get("ProductCode"),
            "ProductName": row.get("ProductName"), "ItemStage": text(row.get("ItemStage")) or "Draft", "Mix": bool(row.get("IsMixParent")),
            "Status": described["status"], "Late": described["late"], "WaitingOn": described["waiting"], "Steps": described["states"],
        })
    result = []
    for record in opportunities.values():
        children = record.pop("_children")
        for item in record["Items"]:
            item["Children"] = children.get(item["ItemID"], 0)
        items = record["Items"]
        done = sum(1 for i in items for s in i["Steps"].values() if s["state"] == "done")
        counted = sum(1 for i in items for s in i["Steps"].values() if s["state"] != "na")
        record["Progress"] = round(100 * done / counted) if counted else (100 if items else 0)
        record["Status"], record["StatusNote"] = opportunity_status(record["HeaderStage"], [i["Status"] for i in items])
        record["Late"] = is_late(record["Status"], record["BidClose"]) and any(i["Late"] for i in items)
        waiting = {}
        for item in items:
            for owner in item["WaitingOn"]:
                waiting[owner] = waiting.get(owner, 0) + 1
        record["WaitingOn"] = waiting
        result.append(record)
    return result


def header_extras(ids):
    if not ids:
        return {}
    with get_raw_cursor() as cur:
        cur.execute(
            """SELECT o.ID,u.UserName SalesPerson,m.MarketCode,m.MarketName,o.UpdatedAt FROM dbo.Opportunity o
             JOIN dbo.Customer c ON c.ID=o.CustomerID LEFT JOIN dbo.Market m ON m.ID=c.MarketID
             LEFT JOIN dbo.Users u ON u.ID=o.CreatedBy WHERE o.ID IN(SELECT CONVERT(INT,value) FROM OPENJSON(?))""",
            json.dumps(list(ids)),
        )
        names = [c[0] for c in cur.description]
        return {r[0]: dict(zip(names, r)) for r in cur.fetchall()}


def options():
    with get_raw_cursor() as cur:
        markets = [dict(Code=r[0], Name=r[1]) for r in cur.execute("""SELECT m.MarketCode,m.MarketName FROM dbo.Market m
         WHERE EXISTS(SELECT 1 FROM dbo.Customer c JOIN dbo.Opportunity o ON o.CustomerID=c.ID WHERE c.MarketID=m.ID) ORDER BY m.MarketCode""").fetchall()]
        people = [r[0] for r in cur.execute(
            "SELECT DISTINCT u.UserName FROM dbo.Opportunity o JOIN dbo.Users u ON u.ID=o.CreatedBy ORDER BY u.UserName").fetchall()]
    return {"markets": markets, "salesPeople": people, "steps": [dict(Key=k, Lane=l, Label=t, Owner=o) for k, l, t, o in STEPS],
            "statuses": list(STATUSES)}


def read_window(ctx, filters, limit=LIMIT):
    """The newest Opportunities that match the header filters, in chunks; at most `limit`."""
    rows, total, page = [], 0, 1
    drafts = ctx.is_admin or bool(ctx.scopes & {"NPD", "NPDManager"})
    while True:
        try:
            chunk = sorted_grid(ctx.username, page, CHUNK, "[]", can_read_recipe_drafts=drafts, **filters)
        except Exception as error:  # the SQL access check (52744) refuses users without Opportunity access
            if "52744" in str(error):
                raise HTTPException(403, "Opportunity access is required for this action.")
            raise
        total = chunk["total"]
        rows.extend(chunk["rows"])
        if page * CHUNK >= min(total, limit):
            break
        page += 1
    return rows, total


@router.get("")
def overview(
    opportunity: str | None = Query(None, max_length=50),
    customer: str | None = Query(None, max_length=200),
    stage: str | None = Query(None, max_length=20),
    sales: str | None = Query(None, max_length=200),
    market: str | None = Query(None, max_length=20),
    bid_from: str | None = Query(None, max_length=10),
    bid_to: str | None = Query(None, max_length=10),
    ctx: AccessContext = Depends(get_access_context),
):
    access(ctx)
    filters = dict(opportunity_number=opportunity or None, customer_name=customer or None, stage=stage or None,
                   created_by=sales or None, market=market or None, bid_open_from=bid_from or None, bid_open_to=bid_to or None)
    rows, total = read_window(ctx, filters)
    records = summarise(rows, header_extras({r.get("OpportunityID") for r in rows}))
    if sales:  # the list filter matches the start of a login; the report wants that person only
        records = [r for r in records if (r["SalesPerson"] or "").lower() == sales.lower()]
    return {"opportunities": records, "total": total, "limit": LIMIT, "truncated": total > LIMIT, **options()}


@router.get("/{opportunity_number}/items")
def overview_items(opportunity_number: str, ctx: AccessContext = Depends(get_access_context)):
    """The full item rows of one Opportunity for its Stage Summary, read-only."""
    access(ctx)
    rows, _ = read_window(ctx, {"opportunity_number": opportunity_number}, limit=CHUNK)
    rows = [r for r in rows if r.get("OpportunityNumber") == opportunity_number]
    if not rows:
        raise HTTPException(404, "Opportunity not found.")
    slim_web_rows(rows)
    return {"rows": rows}
