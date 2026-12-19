"""Sales stage buttons. dbo.usp_Opportunity_*Stage_Transition keep the rules and history; this runs their steps for a whole item family,
or for every item of an Opportunity, at once. On hold and Abandoned: docs/opportunity-on-hold-abandoned.md (186)."""

from typing import Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

import notifications
from auth import AccessContext, get_access_context
from npd_api import query, transaction
from packaging_api import rv
from request_hold import cancel_requests, open_requests
from sales_response_review import access

router = APIRouter(prefix="/api/opportunity", tags=["Opportunity stages"])
FINISHED = ("Awarded", "Lost", "Canceled", "Abandoned")
OPEN = ("Draft", "In progress", "Revising", "Proposed")
TERMINAL = ("Closed", "Canceled", "Abandoned")
# Steps from each stage, as allowed by dbo.TransactionStageTransition. Resume goes back to the stage before On hold.
STEPS = {
    "Propose": {"Draft": ("In progress", "Proposed"), "In progress": ("Proposed",), "Revising": ("Proposed",)},
    "Award": {"Proposed": ("Awarded",)},
    "Lose": {"Proposed": ("Lost",)},
    "Reopen": {"Proposed": ("Revising", "Draft"), "In progress": ("Revising", "Draft"), "Revising": ("Draft",)},
    "Cancel": {stage: ("Canceled",) for stage in (*OPEN, "On hold")},
    "Hold": {stage: ("On hold",) for stage in OPEN},
    "Abandon": {stage: ("Abandoned",) for stage in (*OPEN, "On hold")},
}
NEEDS_REASON = ("Lose", "Cancel", "Hold", "Abandon")


class StageChange(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    RequestID: UUID
    Reason: str | None = Field(None, max_length=500)


class ItemStageChange(StageChange):
    Action: Literal["Propose", "Award", "Lose", "Reopen", "Cancel", "Hold", "Resume", "Abandon"]
    Versions: dict[int, str]  # the item and, for a Mix, all its children


class CloseOpportunity(StageChange):
    RowVersion: str


class OpportunityStageChange(CloseOpportunity):
    Action: Literal["Hold", "Resume", "Abandon"]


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


def held_from(cur, item_id):
    """The stage an item had before it was put on hold."""
    return cur.execute(
        "SELECT TOP(1) FromStage FROM dbo.OpportunityItemStageHistory WHERE OpportunityItemID=? AND ToStage='On hold' ORDER BY ID DESC", item_id
    ).fetchval() or "Draft"


def path(cur, row, action):
    """The steps that take one item to the result of the action, or None when that is not possible from its stage."""
    if action == "Resume":
        return (held_from(cur, row["ID"]),) if row["Stage"] == "On hold" else None
    return STEPS[action].get(row["Stage"])


def move(cur, rows, action, body, ctx):
    """Change the items' stages, and their requests with them: held or resumed, or canceled when Sales cancels or abandons.
    Returns the email to send after the commit, or None."""
    ids = [row["ID"] for row in rows]
    for row in rows:
        version = rv(row["RowVersion"], True)
        for stage in path(cur, row, action):
            version = step(cur, "usp_Opportunity_ItemStage_Transition", row["ID"], stage, version, body, ctx)
    if action in ("Cancel", "Abandon"):
        found, event = cancel_requests(cur, ids, body.Reason, ctx, "Canceled" if action == "Cancel" else "Abandoned"), "RequestsCanceled"
    elif action in ("Hold", "Resume"):
        found, event = open_requests(cur, ids), "RequestsOnHold" if action == "Hold" else "RequestsResumed"
    else:
        return None
    return (event, found) if found["packaging"] or found["recipe"] else None


def tell(mail, body, ctx):
    """Email the teams once the change is committed."""
    if mail:
        notifications.notify(mail[0], ctx.username, mail[1], body.Reason)


def result(stages):
    """What a finished Opportunity becomes."""
    if stages == {"Canceled"}:
        return "Canceled"
    return "Abandoned" if stages <= {"Abandoned", "Canceled"} else "Closed"


def finish_header(cur, opportunity_id, body, ctx):
    """Close the Opportunity once every item is finished; returns its new stage."""
    header = query(cur, "SELECT Stage,RowVersion FROM dbo.Opportunity WITH(UPDLOCK,HOLDLOCK) WHERE ID=?", opportunity_id)[0]
    stages = {r["Stage"] for r in query(cur, "SELECT Stage FROM dbo.OpportunityItem WITH(HOLDLOCK) WHERE OpportunityID=?", opportunity_id)}
    if not stages or not stages <= set(FINISHED):
        raise HTTPException(409, "Every item must be Awarded, Lost, Canceled or Abandoned first.")
    target = result(stages)
    version = rv(header["RowVersion"], True)
    if target == "Closed" and header["Stage"] == "Draft":
        version = step(cur, "usp_Opportunity_HeaderStage_Transition", opportunity_id, "In progress", version, body, ctx)
    step(cur, "usp_Opportunity_HeaderStage_Transition", opportunity_id, target, version, body, ctx)
    return target


@router.post("/items/{item_id}/stage")
def change_item(item_id: int, body: ItemStageChange, ctx: AccessContext = Depends(get_access_context)):
    access(ctx, True)
    if body.Action in NEEDS_REASON and not body.Reason:
        raise HTTPException(422, "Enter a reason.")
    targets = ("Draft", "In progress", "Revising", "Proposed") if body.Action == "Resume" else (next(iter(STEPS[body.Action].values()))[-1],)
    with transaction(ctx) as cur:
        done = applied(cur, "OpportunityItemStageHistory", body, item_id, targets)
        if done:
            return {"stage": done, "replayed": True}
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
        if rows[0]["HeaderStage"] in TERMINAL:
            raise HTTPException(409, "The Opportunity is closed.")
        if rows[0]["HeaderStage"] == "On hold" and body.Action not in ("Abandon", "Cancel"):
            raise HTTPException(409, "The Opportunity is on hold. Resume it first.")
        for row in rows:
            if not path(cur, row, body.Action):
                raise HTTPException(409, f"This is not possible while the item is {row['Stage']}.")
        mail = move(cur, rows, body.Action, body, ctx)
        stage = query(cur, "SELECT Stage FROM dbo.OpportunityItem WHERE ID=?", item_id)[0]["Stage"]
    tell(mail, body, ctx)
    return {"stage": stage}


def locked_header(cur, opportunity_id, body):
    rows = query(cur, "SELECT Stage,RowVersion FROM dbo.Opportunity WITH(UPDLOCK,HOLDLOCK) WHERE ID=?", opportunity_id)
    if not rows:
        raise HTTPException(404, "Opportunity was not found. Refresh the list.")
    if rows[0]["RowVersion"] != body.RowVersion:
        raise HTTPException(409, "This Opportunity changed. Refresh before changing its stage.")
    if rows[0]["Stage"] in TERMINAL:
        raise HTTPException(409, "The Opportunity is already closed.")
    return rows[0]


@router.post("/{opportunity_id}/close")
def close(opportunity_id: int, body: CloseOpportunity, ctx: AccessContext = Depends(get_access_context)):
    """Closed; Canceled when every item is Canceled; Abandoned when every item is Abandoned or Canceled."""
    access(ctx, True)
    with transaction(ctx) as cur:
        done = applied(cur, "OpportunityStageHistory", body, opportunity_id, TERMINAL)
        if done:
            return {"stage": done, "replayed": True}
        locked_header(cur, opportunity_id, body)
        return {"stage": finish_header(cur, opportunity_id, body, ctx)}


@router.post("/{opportunity_id}/stage")
def change_opportunity(opportunity_id: int, body: OpportunityStageChange, ctx: AccessContext = Depends(get_access_context)):
    """Put on hold, resume or abandon every unfinished item of the Opportunity, and the Opportunity with them."""
    access(ctx, True)
    if body.Action in NEEDS_REASON and not body.Reason:
        raise HTTPException(422, "Enter a reason.")
    targets = {"Hold": ("On hold",), "Resume": ("Draft",), "Abandon": TERMINAL}[body.Action]
    with transaction(ctx) as cur:
        done = applied(cur, "OpportunityStageHistory", body, opportunity_id, targets)
        if done:
            return {"stage": done, "replayed": True}
        header = locked_header(cur, opportunity_id, body)
        if body.Action == "Hold" and header["Stage"] not in ("Draft", "In progress"):
            raise HTTPException(409, f"This is not possible while the Opportunity is {header['Stage']}.")
        if body.Action == "Resume" and header["Stage"] != "On hold":
            raise HTTPException(409, "The Opportunity is not on hold.")
        rows = query(cur, "SELECT ID,ParentItemID,Stage,RowVersion FROM dbo.OpportunityItem WITH(UPDLOCK,HOLDLOCK) WHERE OpportunityID=? ORDER BY ID", opportunity_id)
        if body.Action == "Resume":
            version = rv(header["RowVersion"], True)
            step(cur, "usp_Opportunity_HeaderStage_Transition", opportunity_id, "Draft", version, body, ctx)
            mail, stage = move(cur, [r for r in rows if r["Stage"] == "On hold"], "Resume", body, ctx), "Draft"
        else:
            moving = [r for r in rows if path(cur, r, body.Action)]
            if not moving:
                raise HTTPException(409, "No item is open. " + ("Close the Opportunity instead." if body.Action == "Abandon" else ""))
            mail = move(cur, moving, body.Action, body, ctx)
            if body.Action == "Abandon":
                stage = finish_header(cur, opportunity_id, body, ctx)
            else:
                version = rv(query(cur, "SELECT RowVersion FROM dbo.Opportunity WHERE ID=?", opportunity_id)[0]["RowVersion"], True)
                step(cur, "usp_Opportunity_HeaderStage_Transition", opportunity_id, "On hold", version, body, ctx)
                stage = "On hold"
    tell(mail, body, ctx)
    return {"stage": stage}
