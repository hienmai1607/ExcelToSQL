"""Work status (docs/work-status.md): one status for each item and each Opportunity, the same on the
Opportunity list, the item grid and the Overview report.

The stored Stage only moves when Sales presses a stage button (Propose, Awarded, Hold...), so it stays Draft
while the work runs. The status reads the same saved evidence as the Stage Summary tab instead:

  Not started       open item, no step finished yet
  In work           internal steps open (Product Review, Packaging, Recipe, TCB)
  Ready to propose  every internal step done; Sales can propose
  Proposed / Awarded / Lost / On hold / Abandoned / Canceled   from the stage buttons, these always win

Late is a separate mark: the bid close date has passed and the item is not Proposed yet."""
from datetime import date, datetime
from item_stage_summary import document

# (key, lane, label, who acts when it is open)
STEPS = (
    ("review", "Product", "Product Review", "Sales"),
    ("pkg-requested", "Packaging", "Requested", "Sales"),
    ("pkg-pic", "Packaging", "PIC assigned", "Packaging Manager"),
    ("pkg-submitted", "Packaging", "Submitted", "Packaging team"),
    ("pkg-approved", "Packaging", "Approved", "Packaging Manager"),
    ("rcp-requested", "Recipe", "Requested", "Sales"),
    ("rcp-pic", "Recipe", "PIC assigned", "NPD Manager"),
    ("rcp-submitted", "Recipe", "Submitted", "NPD team"),
    ("rcp-approved", "Recipe", "Approved", "NPD Manager"),
    ("tcb-entries", "TCB", "Entries", "Sales"),
    ("tcb-review", "TCB", "Review", "Sales"),
    ("proposed", "Customer", "Proposed", "Sales"),
    ("result", "Customer", "Result", "Customer"),
)
FINISHED = ("Awarded", "Lost", "Canceled", "Abandoned")
STOPPED = ("Canceled", "Abandoned")
PROPOSED = ("Proposed", "Awarded", "Lost")


def text(value):
    return "" if value is None else str(value).strip()


def day(value):
    return text(value)[:10]


def packaging_position(row, e):
    """The Stage Summary's packaging position (item-stage-summary.tsx packagingPosition)."""
    stage = e.get("PackagingStage") or text(row.get("OpenPackagingRequestStage") or row.get("PackagingResponseStage"))
    if stage == "Canceled":
        return 1, stage
    if stage == "Approved":
        return 6, stage
    if stage in ("Rejected", "Returned", "Awaiting Sales"):
        return 5, stage
    if stage == "Pending Review":
        return 4, stage
    if e.get("PIC") or stage == "Working":
        return 3, stage
    if e.get("RequestNumber") or row.get("PackagingRequestNumber") or row.get("HasOpenPackagingRequest"):
        return 2, stage
    return 1, stage


def item_steps(row):
    """State and detail of every step for one top-level item."""
    e = document(row.get("StageSummaryJSON"))
    item = text(row.get("ItemStage")) or "Draft"
    position, stage = packaging_position(row, e)
    blocked = stage in ("Returned", "Rejected", "Canceled")
    flow_blocked = blocked or item == "Canceled" or bool(e.get("TCBBlockedByChildren"))
    recipe = e.get("Recipe") or {}
    required = bool(recipe.get("Required"))
    recipe_ready = not required or bool(recipe.get("Approved"))
    request = e.get("RequestNumber") or text(row.get("PackagingRequestNumber"))
    entries = bool(e.get("TCBEntriesComplete")) and not flow_blocked
    review = bool(e.get("TCBReviewComplete")) and not flow_blocked and recipe_ready and stage != "Awaiting Sales"
    missing = e.get("ProductReviewMissingFields") or []
    analysis = e.get("AnalysisMissingFields") or []

    def counted(key, label):
        count, total = recipe.get(key + "Count"), recipe.get("RequiredCount")
        return f"{count or 0} of {total} {label}" if total else ""

    rows = {
        "review": (bool(e.get("ProductReviewComplete")), "Complete" if e.get("ProductReviewComplete") else "Missing: " + ", ".join(missing) if missing else "Not reviewed"),
        "pkg-requested": (position >= 2, " · ".join(filter(None, [request, day(e.get("RequestedAt"))])) if position >= 2 else "Request canceled" if stage == "Canceled" else "Not requested"),
        "pkg-pic": (position >= 3, e.get("PIC") or ("Awaiting PIC" if position == 2 else "Not assigned")),
        "pkg-submitted": (position >= 4, ("Submitted " + day(e.get("SubmittedAt"))).strip() if position >= 4 else "In progress" if position == 3 else "Not submitted"),
        "pkg-approved": (position >= 6, {"Approved": "Accepted by Sales " + day(e.get("ReviewedAt")), "Awaiting Sales": "Manager approved, awaiting Sales",
                                         "Returned": "Returned for revision", "Rejected": "Rejected", "Pending Review": "Awaiting manager"}.get(stage, "Not reached").strip()),
    }
    if required:
        rows.update({
            "rcp-requested": (bool(recipe.get("Requested")), counted("Requested", "requested") or recipe.get("RequestNumber") or "Not requested"),
            "rcp-pic": (bool(recipe.get("Assigned")), counted("Assigned", "assigned") or recipe.get("PIC") or "Not assigned"),
            "rcp-submitted": (bool(recipe.get("Submitted")), counted("Submitted", "submitted") or recipe.get("SheetNumber") or "Not submitted"),
            "rcp-approved": (bool(recipe.get("Approved")), counted("Approved", "accepted") or recipe.get("State") or "Not reached"),
        })
    rows.update({
        "tcb-entries": (entries, "Entries complete" if entries else "Inputs saved" if e.get("TCBSaved") else "Not started"),
        "tcb-review": (review, "Analysis complete" if review else "Awaiting recipe approval" if not recipe_ready
                       else f"{len(analysis)} Analysis fields missing" if analysis else "Not complete"),
        "proposed": (item in PROPOSED, item if item in PROPOSED else "Not proposed"),
        "result": (item in ("Awarded", "Lost"), " - ".join(filter(None, [item, e.get("ItemReason")])) if item in ("Awarded", "Lost") else "Awaiting customer"),
    })
    states = {}
    for key, _, _, _ in STEPS:
        if key not in rows:
            states[key] = {"state": "na", "detail": "Recipe not required"}
            continue
        done, detail = rows[key]
        if done:
            states[key] = {"state": "done", "detail": detail}
        elif item in STOPPED:
            states[key] = {"state": "na", "detail": "Item " + item.lower()}
        elif item in PROPOSED and key not in ("proposed", "result"):
            # Sales moved on without this step; it no longer holds the item back.
            states[key] = {"state": "na", "detail": "Skipped: item " + item.lower()}
        else:
            states[key] = {"state": "open", "detail": detail, **({"blocked": True} if key == "pkg-approved" and stage in ("Returned", "Rejected") else {})}
    return states, stage


def waiting_on(item, states, stage):
    """Who acts next for an item. Packaging, Recipe and TCB run side by side, so each lane's first open step
    counts; the customer steps count only when everything before them is done."""
    if item == "On hold":
        return ["On hold"]
    if item in FINISHED:
        return []
    owners = []
    for lane in ("Product", "Packaging", "Recipe", "TCB"):
        for key, step_lane, _, owner in STEPS:
            if step_lane == lane and states[key]["state"] == "open":
                if key == "pkg-approved":
                    owner = "Sales" if stage == "Awaiting Sales" else "Packaging team" if stage in ("Returned", "Rejected") else owner
                elif key == "rcp-approved" and "Sales" in states[key]["detail"]:
                    owner = "Sales"
                owners.append(owner)
                break
    if not owners:
        owners = [next((o for k, l, _, o in STEPS if l == "Customer" and states[k]["state"] == "open"), "")]
    return [o for i, o in enumerate(owners) if o and o not in owners[:i]]


ITEM_STATUSES = ("Not started", "In work", "Ready to propose", "Proposed", "On hold", "Awarded", "Lost", "Abandoned", "Canceled")
STATUSES = (*ITEM_STATUSES, "No items")
WORKING = ("Not started", "In work", "Ready to propose")
INTERNAL = tuple(k for k, lane, _, _ in STEPS if lane != "Customer")
# Filter words the Opportunity list accepts besides the statuses.
LATE = "Late"


def item_status(item, states):
    """Status of one top-level item from its stored stage and its step states."""
    if item in ("Proposed", "On hold", *FINISHED):
        return item
    related = [states[k]["state"] for k in INTERNAL if states[k]["state"] != "na"]
    if related and all(s == "done" for s in related):
        return "Ready to propose"
    return "In work" if "done" in related else "Not started"


def as_date(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(text(value)[:10])
    except ValueError:
        return None


def is_late(status, bid_close, today=None):
    close = as_date(bid_close)
    return status in WORKING and close is not None and close < (today or date.today())


def opportunity_status(header, statuses):
    """(status, note) for an Opportunity from its header stage and its top-level item statuses.
    An open Opportunity takes the status of its least advanced open item."""
    header = text(header)
    if header in ("On hold", "Abandoned", "Canceled"):
        return header, ""
    if not statuses:
        return "No items", ""
    count = lambda *names: sum(1 for s in statuses if s in names)
    if all(s in FINISHED for s in statuses):
        for name in ("Awarded", "Lost", "Abandoned", "Canceled"):
            if name in statuses:
                won, lost = count("Awarded"), count("Lost")
                return name, f"{won} awarded, {lost} lost" if won and lost else ""
    active = [s for s in statuses if s not in FINISHED and s != "On hold"]
    held = count("On hold")
    if not active:
        return "On hold", ""
    status = min(active, key=ITEM_STATUSES.index)
    notes = []
    if status in ("Not started", "In work"):
        ready = count("Ready to propose", "Proposed")
        if ready:
            notes.append(f"{ready} of {len(active)} ready")
    elif status == "Ready to propose" and count("Proposed"):
        notes.append(f"{count('Proposed')} proposed")
    if held:
        notes.append(f"{held} on hold")
    return status, ", ".join(notes)


def describe(row):
    """Status fields of one top-level item row: status, late, waiting on and step states."""
    states, stage = item_steps(row)
    item = text(row.get("ItemStage")) or "Draft"
    status = item_status(item, states)
    return {"status": status, "late": is_late(status, row.get("BidClose")),
            "waiting": waiting_on(item, states, stage), "states": states}


def add_status(rows):
    """Add ItemStatus/ItemLate/ItemWaitingOn to every item row and HeaderStatus/HeaderStatusNote/HeaderLate/
    HeaderProgress to every row of an Opportunity (the list repeats the header on each item row).
    Mix children take their parent's status."""
    groups = {}
    for row in rows:
        groups.setdefault(row.get("OpportunityID"), []).append(row)
    for group in groups.values():
        parents, found = [], {}
        for row in group:
            if row.get("ItemID") is None or row.get("ParentItemID"):
                continue
            found[row["ItemID"]] = described = describe(row)
            parents.append(described)
        for row in group:
            if row.get("ItemID") is None:
                continue
            described = found.get(row.get("ParentItemID") or row["ItemID"])
            if described:
                row.update(ItemStatus=described["status"], ItemLate=described["late"], ItemWaitingOn=", ".join(described["waiting"]))
        status, note = opportunity_status(group[0].get("HeaderStage"), [p["status"] for p in parents])
        late = status in WORKING and any(p["late"] for p in parents)
        done = sum(1 for p in parents for s in p["states"].values() if s["state"] == "done")
        counted = sum(1 for p in parents for s in p["states"].values() if s["state"] != "na")
        progress = round(100 * done / counted) if counted else (100 if parents else 0)
        for row in group:
            row.update(HeaderStatus=status, HeaderStatusNote=note, HeaderLate=late, HeaderProgress=progress)
    return rows
