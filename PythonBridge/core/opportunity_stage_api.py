"""Sales stage buttons. dbo.usp_Opportunity_*Stage_Transition keep the rules and history; this runs their steps for a whole item family at once."""

from typing import Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from auth import AccessContext, get_access_context
from npd_api import query, transaction
from packaging_api import rv
from sales_response_review import access

router = APIRouter(prefix="/api/opportunity", tags=["Opportunity stages"])
FINISHED = ("Awarded", "Lost", "Canceled")
# Steps from each stage, as allowed by dbo.TransactionStageTransition.
STEPS = {
    "Propose": {"Draft": ("In progress", "Proposed"), "In progress": ("Proposed",), "Revising": ("Proposed",)},
    "Award": {"Proposed": ("Awarded",)},
    "Lose": {"Proposed": ("Lost",)},
    "Reopen": {"Proposed": ("Revising", "Draft"), "In progress": ("Revising", "Draft"), "Revising": ("Draft",)},
    "Cancel": {stage: ("Canceled",) for stage in ("Draft", "In progress", "Revising", "Proposed")},
}


class StageChange(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    RequestID: UUID
    Reason: str | None = Field(None, max_length=500)


class ItemStageChange(StageChange):
    Action: Literal["Propose", "Award", "Lose", "Reopen", "Cancel"]
    Versions: dict[int, str]  # the item and, for a Mix, all its children


class CloseOpportunity(StageChange):
    RowVersion: str


def step(cur, procedure, identity, target, version, body, ctx):
    """One stage change; returns the new RowVersion."""
    row = cur.execute(
        f"EXEC dbo.{procedure} ?,?,?,?,?,?", identity, target, version, body.Reason, str(uuid5(body.RequestID, f"{identity}:{target}")), ctx.username
    ).fetchone()
    version = row.NewRowVersion
    while cur.nextset():
        pass
    return version


def applied(cur, table, body, identity, targets):
    """The stage a repeated request already reached, when its first answer was lost."""
    for target in targets:
        if cur.execute(f"SELECT 1 FROM dbo.{table} WHERE RequestID=?", str(uuid5(body.RequestID, f"{identity}:{target}"))).fetchone():
            return target


@router.post("/items/{item_id}/stage")
def change_item(item_id: int, body: ItemStageChange, ctx: AccessContext = Depends(get_access_context)):
    access(ctx, True)
    if body.Action in ("Lose", "Cancel") and not body.Reason:
        raise HTTPException(422, "Enter a reason.")
    steps = STEPS[body.Action]
    target = next(iter(steps.values()))[-1]
    with transaction(ctx) as cur:
        if applied(cur, "OpportunityItemStageHistory", body, item_id, (target,)):
            return {"stage": target, "replayed": True}
        rows = query(
            cur,
            """SELECT i.ID,i.ParentItemID,i.Stage,i.RowVersion,o.Stage HeaderStage FROM dbo.OpportunityItem i WITH(UPDLOCK,HOLDLOCK)
             JOIN dbo.Opportunity o WITH(UPDLOCK,HOLDLOCK) ON o.ID=i.OpportunityID WHERE i.ID=? OR i.ParentItemID=? ORDER BY i.ParentItemID,i.ID""",
            item_id,
            item_id,
        )
        if not rows or rows[0]["ID"] != item_id:
            raise HTTPException(404, "Opportunity item was not found. Refresh the list.")
        if rows[0]["ParentItemID"]:
            raise HTTPException(422, "A child item follows its Mix parent. Change the stage of the parent.")
        if {r["ID"]: r["RowVersion"] for r in rows} != body.Versions:
            raise HTTPException(409, "This item changed. Refresh before changing its stage.")
        if rows[0]["HeaderStage"] in ("Closed", "Canceled"):
            raise HTTPException(409, "The Opportunity is closed.")
        for row in rows:
            if row["Stage"] not in steps:
                raise HTTPException(409, f"This is not possible while the item is {row['Stage']}.")
            version = rv(row["RowVersion"], True)
            for stage in steps[row["Stage"]]:
                version = step(cur, "usp_Opportunity_ItemStage_Transition", row["ID"], stage, version, body, ctx)
        return {"stage": target}


@router.post("/{opportunity_id}/close")
def close(opportunity_id: int, body: CloseOpportunity, ctx: AccessContext = Depends(get_access_context)):
    """Closed, or Canceled when every item is Canceled."""
    access(ctx, True)
    with transaction(ctx) as cur:
        done = applied(cur, "OpportunityStageHistory", body, opportunity_id, ("Closed", "Canceled"))
        if done:
            return {"stage": done, "replayed": True}
        rows = query(cur, "SELECT Stage,RowVersion FROM dbo.Opportunity WITH(UPDLOCK,HOLDLOCK) WHERE ID=?", opportunity_id)
        if not rows:
            raise HTTPException(404, "Opportunity was not found. Refresh the list.")
        header = rows[0]
        if header["RowVersion"] != body.RowVersion:
            raise HTTPException(409, "This Opportunity changed. Refresh before closing it.")
        if header["Stage"] in ("Closed", "Canceled"):
            raise HTTPException(409, "The Opportunity is already closed.")
        stages = {r["Stage"] for r in query(cur, "SELECT Stage FROM dbo.OpportunityItem WITH(HOLDLOCK) WHERE OpportunityID=?", opportunity_id)}
        if not stages or not stages <= set(FINISHED):
            raise HTTPException(409, "Every item must be Awarded, Lost or Canceled first.")
        target = "Canceled" if stages == {"Canceled"} else "Closed"
        version = rv(header["RowVersion"], True)
        if target == "Closed" and header["Stage"] == "Draft":
            version = step(cur, "usp_Opportunity_HeaderStage_Transition", opportunity_id, "In progress", version, body, ctx)
        step(cur, "usp_Opportunity_HeaderStage_Transition", opportunity_id, target, version, body, ctx)
        return {"stage": target}
