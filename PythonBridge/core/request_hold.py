"""The Packaging and Recipe requests of Opportunity items that Sales puts on hold, resumes, abandons or cancels
(docs/opportunity-on-hold-abandoned.md). SQL triggers block work on requests of an item on hold (53187); Sales' Cancel
or Abandon cancels the open requests here, in the same transaction as the stage change."""
import json

from npd_api import audit


def open_requests(cur, item_ids):
    """Open request items of these Opportunity items: {"packaging": [...], "recipe": [...]}."""
    ids = json.dumps(sorted(item_ids))
    packaging = [r[0] for r in cur.execute(
        "SELECT ID FROM dbo.PackagingConfigurationRequestItem WHERE IsOpen=1 AND OpportunityItemID IN(SELECT value FROM OPENJSON(?)) ORDER BY ID", ids
    ).fetchall()]
    recipe = [r[0] for r in cur.execute(
        "SELECT ID FROM dbo.NPDRecipeRequestItem WHERE IsOpen=1 AND OpportunityItemID IN(SELECT value FROM OPENJSON(?)) ORDER BY ID", ids
    ).fetchall()]
    return {"packaging": packaging, "recipe": recipe}


def cancel_requests(cur, item_ids, reason, ctx, stage):
    """Cancel the open requests of items that Sales canceled or abandoned. Accepted work is kept."""
    found = open_requests(cur, item_ids)
    note = f"Canceled by Sales: the item was {stage.lower()}. {reason or ''}".strip()
    for identity in found["packaging"]:
        cur.execute(
            """UPDATE dbo.PackagingConfigurationRequestItem SET Stage='Canceled',IsOpen=0,ReviewedAt=SYSUTCDATETIME(),ReviewedBy=?,
             ManagerComment=LEFT(?,2000),UpdatedAt=SYSUTCDATETIME(),UpdatedBy=? WHERE ID=?""",
            ctx.user_id, note, ctx.user_id, identity,
        )
    for identity in found["recipe"]:
        # Submissions waiting for the manager or for Sales go back, so nothing stays pending on a canceled request.
        cur.execute(
            """UPDATE dbo.NPDRecipeSheet SET ApprovalStatus=CASE WHEN ApprovalStatus='Pending' THEN 'Returned' ELSE ApprovalStatus END,
             ReviewComment=CASE WHEN ApprovalStatus='Pending' THEN LEFT(?,4000) ELSE ReviewComment END,
             SalesReviewStatus=CASE WHEN SalesReviewStatus='Pending' THEN 'Returned' ELSE SalesReviewStatus END,
             SalesReviewComment=CASE WHEN SalesReviewStatus='Pending' THEN LEFT(?,4000) ELSE SalesReviewComment END
             WHERE RequestItemID=? AND (ApprovalStatus='Pending' OR SalesReviewStatus='Pending')""",
            note, note, identity,
        )
        cur.execute("UPDATE dbo.NPDRecipeRequestItem SET IsOpen=0,IsLinked=0 WHERE ID=?", identity)
        audit(cur, "RequestItem", identity, "Close", {"Comment": note, "BySales": True}, ctx)
    return found
