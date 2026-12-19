"""Email notifications through the Power Automate "email" endpoint (docs/email-notifications.md).

The app decides who gets which message. notify() is called after a record was saved: it writes the email to
dbo.EmailQueue from a background thread, so it never delays or undoes the save. A sender thread in each API process
posts the waiting emails to the flow and retries the ones that failed.
"""
import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from html import escape
from urllib.parse import quote
from uuid import uuid4

from notification_events import EVENTS
from webhook_endpoints import ADDRESS, endpoint, post, reason

logger = logging.getLogger("bridge.notifications")

# Minutes to wait after each failed attempt. After the last one the email is Failed until an Administrator sends it again.
RETRY_MINUTES = (1, 5, 15, 60, 180, 360, 720)
# An email that waited this long (for example because the endpoint was off) is old news.
EXPIRE_HOURS = 48
POLL_SECONDS = 60

# The address the user opened the app with. Only set during a web request, so scripts and tests that call the save
# functions directly never send email.
_base_url = ContextVar("notification_base_url", default=None)
_writer = ThreadPoolExecutor(1, thread_name_prefix="email-queue")
_wake = threading.Event()


def remember_address(base_url):
    _base_url.set(str(base_url).rstrip("/"))


def addresses(user_names, domain):
    """User IDs are the part of the mail address before the @; a full address is kept."""
    found = [name if "@" in name else f"{name}@{domain or ''}" for name in user_names]
    return sorted({a for a in found if ADDRESS.fullmatch(a)})


def message(event, to, subject, intro, facts, link=None, link_text="Open", test_to=None, identity=None, bcc=None, mark=None):
    """The JSON that the flow receives. Every value is escaped: it can come from what a user typed."""
    rows = "".join(
        f'<tr><td style="padding:4px 16px 4px 0;color:#666;vertical-align:top">{escape(k)}</td>'
        f'<td style="padding:4px 0;white-space:pre-line"><b>{escape(str(v))}</b></td></tr>'
        for k, v in facts.items()
        if v not in (None, "")
    )
    note = ""
    if test_to:
        note = f'<p style="color:#666">Test mode. This would go to: {escape(", ".join(to) or "nobody")}</p>'
        # Test mode: nobody else, so no blind copy either.
        to, bcc, mark = [test_to], None, "[TEST]"
    known = {a.lower() for a in to}
    copies = [a.strip() for a in (bcc or "").split(";") if a.strip() and a.strip().lower() not in known]
    body = f'<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px"><p>{escape(intro)}</p><table>{rows}</table>'
    if link:
        body += f'<p><a href="{escape(link)}">{escape(link_text)}</a></p>'
    return {
        "event": event,
        "id": str(identity or uuid4()),
        "to": ";".join(to),
        "bcc": ";".join(copies),
        "subject": " ".join(f"{mark or ''} {subject}".split()),
        "bodyHtml": body + note + "</div>",
    }


# --- Who gets what ------------------------------------------------------------------------------------------------


def managers(cur, scope, page):
    """Active users with this manager access. UserAccess also lists scopes that a role with less access brings along."""
    role_edit = """ OR EXISTS(SELECT 1 FROM dbo.WorkspaceUserRole ur JOIN dbo.WorkspaceRole r ON r.ID=ur.RoleID AND r.IsActive=1
         JOIN dbo.WorkspaceRolePermission p ON p.RoleID=r.ID AND p.PageKey=? AND p.AccessLevel='edit' WHERE ur.UserID=u.ID)""" if page else ""
    return [
        r[0]
        for r in cur.execute(
            f"""SELECT u.UserName FROM dbo.Users u WHERE u.IsActive=1 AND (EXISTS(SELECT 1 FROM dbo.UserAccess a WHERE a.UserID=u.ID AND a.Scope=?
             AND NOT EXISTS(SELECT 1 FROM dbo.WorkspaceRoleScope d WHERE d.UserID=a.UserID AND d.Scope=a.Scope)){role_edit})""",
            scope, *([page] if page else []),
        ).fetchall()
    ]  # fmt: skip


def packaging_managers(cur):
    # Approval needs the direct Packaging Manager access (auth.can_manage_packaging).
    return managers(cur, "PackagingManager", None)


def npd_managers(cur):
    return managers(cur, "NPDManager", "recipe-requests")


def user_names(cur, *ids):
    return [r[0] for r in cur.execute("SELECT UserName FROM dbo.Users WHERE IsActive=1 AND ID IN(SELECT value FROM OPENJSON(?))", json.dumps(ids)).fetchall()]


def email(recipients, subject, intro, facts, path, link_text):
    return {"recipients": recipients, "subject": subject, "intro": intro, "facts": facts, "path": path, "link_text": link_text}


def page(name, record):
    return f"/workbench/{name}/{quote(str(record))}"


def products(rows):
    return "\n".join(f"{r.ProductCode} {r.ProductName or ''}".strip() for r in rows)


def packaging_created(cur, event, actor, request_id, comment):
    r = cur.execute(
        """SELECT r.RequestNumber,r.OpportunityNumber,r.CustomerName,r.OpportunityDescription,r.ResponseDue,r.RequestNotes,
         (SELECT COUNT(*) FROM dbo.PackagingConfigurationRequestItem i WHERE i.RequestID=r.ID) Items
         FROM dbo.PackagingConfigurationRequest r WHERE r.ID=?""",
        request_id,
    ).fetchone()
    facts = {
        "Request": r.RequestNumber, "Opportunity": r.OpportunityNumber, "Customer": r.CustomerName, "Description": r.OpportunityDescription,
        "Items": r.Items, "Response due": r.ResponseDue, "Notes": r.RequestNotes,
    }  # fmt: skip
    yield email(
        packaging_managers(cur), f"New Packaging Request {r.RequestNumber} - {r.CustomerName}",
        f"{actor} created a Packaging Request. Please assign a Packaging PIC.", facts, page("requests", r.RequestNumber), "Open the request",
    )  # fmt: skip


def packaging_changed(cur, event, actor, item_ids, comment):
    """One product, or a Mix product with its children: they always change together."""
    rows = cur.execute(
        """SELECT h.RequestNumber,h.OpportunityNumber,h.CustomerName,h.ResponseDue,h.RequestedBy,i.PICUserID,pic.UserName PIC,p.ProductCode,p.ProductName
         FROM dbo.PackagingConfigurationRequestItem i JOIN dbo.PackagingConfigurationRequest h ON h.ID=i.RequestID
         JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID JOIN dbo.Product p ON p.ID=o.ProductID LEFT JOIN dbo.Users pic ON pic.ID=i.PICUserID
         WHERE i.ID IN(SELECT value FROM OPENJSON(?)) ORDER BY CASE WHEN o.ParentItemID IS NULL THEN 0 ELSE 1 END,i.ID""",
        json.dumps(item_ids),
    ).fetchall()
    r, link = rows[0], (page("requests", rows[0].RequestNumber), "Open the request")
    pic = user_names(cur, *{x.PICUserID for x in rows if x.PICUserID})
    if event == "PackagingAssigned":
        to, title, intro = pic, "you are the PIC", f"{actor} assigned this packaging response to you."
    elif event == "PackagingSubmitted":
        to, title, intro = packaging_managers(cur), "waiting for your approval", f"{actor} submitted a packaging response. Please approve or return it."
    elif event == "PackagingReturned":
        to, title, intro = pic, "returned by the manager", f"{actor} returned your packaging response. Please correct it and submit it again."
    elif event == "PackagingApproved":
        to, title, intro = user_names(cur, r.RequestedBy), "please review the response", f"{actor} approved the packaging response to your request. Please accept or return it in the Opportunity."
        link = (page("opportunities", r.OpportunityNumber), "Open the Opportunity")
    else:
        to, title, intro = pic + packaging_managers(cur), "returned by Sales", f"{actor} (Sales) returned the packaging response. Please correct it and submit it again."
    facts = {
        "Request": r.RequestNumber, "Opportunity": r.OpportunityNumber, "Customer": r.CustomerName, "Product": products(rows),
        "PIC": r.PIC, "Response due": r.ResponseDue, "Reason" if event.endswith("Returned") else "Comment": comment,
    }  # fmt: skip
    yield email(to, f"Packaging Request {r.RequestNumber}: {title} - {r.CustomerName}", intro, facts, *link)


def recipe_created(cur, event, actor, request_id, comment):
    rows = cur.execute(
        """SELECT h.RequestNumber,h.OpportunityNumber,h.CustomerName,h.RequestDue,h.RequestNote,i.ProductCode,i.ProductName
         FROM dbo.NPDRecipeRequest h JOIN dbo.NPDRecipeRequestItem i ON i.RequestID=h.ID WHERE h.ID=? ORDER BY i.ID""",
        request_id,
    ).fetchall()
    r = rows[0]
    facts = {
        "Request": r.RequestNumber, "Opportunity": r.OpportunityNumber, "Customer": r.CustomerName, "Products": products(rows),
        "Response due": r.RequestDue, "Notes": r.RequestNote,
    }  # fmt: skip
    yield email(
        npd_managers(cur), f"New Recipe Request {r.RequestNumber} - {r.CustomerName}",
        f"{actor} created a Recipe Request. Please assign an NPD PIC.", facts, page("recipe-requests", r.RequestNumber), "Open the request",
    )  # fmt: skip


RECIPE = """SELECT h.RequestNumber,h.OpportunityNumber,h.CustomerName,h.RequestDue,h.RequestedBy,i.PICUserID,pic.UserName PIC,i.ProductCode,i.ProductName"""


def recipe_assigned(cur, event, actor, item_id, comment):
    r = cur.execute(
        RECIPE + """ FROM dbo.NPDRecipeRequestItem i JOIN dbo.NPDRecipeRequest h ON h.ID=i.RequestID LEFT JOIN dbo.Users pic ON pic.ID=i.PICUserID WHERE i.ID=?""",
        item_id,
    ).fetchone()
    facts = {
        "Request": r.RequestNumber, "Opportunity": r.OpportunityNumber, "Customer": r.CustomerName, "Product": products([r]), "Response due": r.RequestDue,
    }  # fmt: skip
    yield email(
        user_names(cur, r.PICUserID), f"Recipe Request {r.RequestNumber}: you are the PIC - {r.CustomerName}",
        f"{actor} assigned this recipe to you.", facts, page("recipe-requests", r.RequestNumber), "Open the request",
    )  # fmt: skip


def recipe_changed(cur, event, actor, sheet_id, comment):
    r = cur.execute(
        RECIPE + """,s.SheetNumber,s.RecipeCode FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem i ON i.ID=s.RequestItemID
         JOIN dbo.NPDRecipeRequest h ON h.ID=i.RequestID LEFT JOIN dbo.Users pic ON pic.ID=i.PICUserID WHERE s.ID=?""",
        sheet_id,
    ).fetchone()
    link = (page("recipe-sheets", r.SheetNumber), "Open the Recipe Sheet")
    if event == "RecipeSubmitted":
        to, title, intro = npd_managers(cur), "waiting for your approval", f"{actor} submitted a Recipe Sheet. Please approve or return it."
    elif event == "RecipeReturned":
        to, title, intro = user_names(cur, r.PICUserID), "returned by the manager", f"{actor} returned your Recipe Sheet. Please correct it and submit it again."
    elif event == "RecipeApproved":
        to, title, intro = user_names(cur, r.RequestedBy), "please review the recipe", f"{actor} approved the recipe for your request. Please accept or return it in the Opportunity."
        link = (page("opportunities", r.OpportunityNumber), "Open the Opportunity")
    else:
        to, title, intro = user_names(cur, r.PICUserID) + npd_managers(cur), "returned by Sales", f"{actor} (Sales) returned the recipe. Please correct it and submit it again."
    facts = {
        "Recipe Sheet": r.SheetNumber, "Recipe Code": r.RecipeCode, "Request": r.RequestNumber, "Opportunity": r.OpportunityNumber, "Customer": r.CustomerName,
        "Product": products([r]), "PIC": r.PIC, "Response due": r.RequestDue, "Reason" if event.endswith("Returned") else "Comment": comment,
    }  # fmt: skip
    yield email(to, f"Recipe Sheet {r.SheetNumber}: {title} - {r.CustomerName}", intro, facts, *link)


def recipe_codes(cur, event, actor, sheet_ids, comment):
    """One email for all the Recipe Codes of one action; after a review, one for each person who submitted some."""
    rows = cur.execute(
        """SELECT s.SheetNumber,s.RecipeCode,s.CodeStatus,s.CodeSubmittedBy,recipe.Description FROM dbo.NPDRecipeSheet s
         LEFT JOIN dbo.NPDRecipe recipe ON recipe.ID=s.RecipeID WHERE s.ID IN(SELECT value FROM OPENJSON(?)) ORDER BY s.RecipeCode""",
        json.dumps(sheet_ids),
    ).fetchall()
    if event == "RecipeCodeSubmitted":
        groups = {None: [r for r in rows if r.CodeStatus == "Pending"]}
    else:
        groups = {}
        for r in rows:
            groups.setdefault(r.CodeSubmittedBy, []).append(r)
    for submitter, group in groups.items():
        if not group or event == "RecipeCodeReviewed" and not submitter:
            continue
        many = len(group) > 1
        title = f"{len(group)} Recipe Codes" if many else f"Recipe Code {group[0].RecipeCode}"
        what = f"{len(group)} Recipe Codes" if many else "a Recipe Code"
        if submitter is None:
            to, title, intro = npd_managers(cur), title + ": waiting for your approval", f"{actor} submitted {what}. Please approve or return {'them' if many else 'it'}."
        else:
            returned = group[0].CodeStatus == "Returned"
            done = "returned" if returned else "approved"
            to, title, intro = user_names(cur, submitter), f"{title}: {done}", f"{actor} {done} {what} that you submitted." + (" Please correct it and submit it again." if returned else "")
        facts = {
            "Recipe Codes" if many else "Recipe Code": "\n".join(f"{r.RecipeCode} {r.Description or ''}".strip() for r in group),
            "Reason" if title.endswith("returned") else "Comment": comment,
        }
        path = "/workbench/recipe-codes" if many else page("recipe-codes", group[0].SheetNumber)
        yield email(to, title, intro, facts, path, "Open Recipe Code")


def requests_held(cur, event, actor, record, comment):
    """One email per request: put on hold, resumed or canceled with the Opportunity item. `record` holds the request item IDs."""
    what = {"RequestsOnHold": ("on hold", "put the Opportunity item on hold. Work on this request waits until Sales resumes it."),
            "RequestsResumed": ("resumed", "resumed the Opportunity item. Work on this request can continue."),
            "RequestsCanceled": ("canceled", "canceled or abandoned the Opportunity item, so this request was canceled.")}[event]  # fmt: skip
    packaging = cur.execute(
        """SELECT h.RequestNumber,h.OpportunityNumber,h.CustomerName,i.PICUserID,p.ProductCode,p.ProductName
         FROM dbo.PackagingConfigurationRequestItem i JOIN dbo.PackagingConfigurationRequest h ON h.ID=i.RequestID
         JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID JOIN dbo.Product p ON p.ID=o.ProductID
         WHERE i.ID IN(SELECT value FROM OPENJSON(?)) ORDER BY h.RequestNumber,CASE WHEN o.ParentItemID IS NULL THEN 0 ELSE 1 END,i.ID""",
        json.dumps(record.get("packaging") or []),
    ).fetchall()
    recipe = cur.execute(
        """SELECT h.RequestNumber,h.OpportunityNumber,h.CustomerName,i.PICUserID,i.ProductCode,i.ProductName
         FROM dbo.NPDRecipeRequestItem i JOIN dbo.NPDRecipeRequest h ON h.ID=i.RequestID WHERE i.ID IN(SELECT value FROM OPENJSON(?)) ORDER BY h.RequestNumber,i.ID""",
        json.dumps(record.get("recipe") or []),
    ).fetchall()
    for kind, rows, team, name in (("Packaging", packaging, packaging_managers, "requests"), ("Recipe", recipe, npd_managers, "recipe-requests")):
        groups = {}
        for r in rows:
            groups.setdefault(r.RequestNumber, []).append(r)
        for number, group in groups.items():
            r = group[0]
            to = user_names(cur, *{x.PICUserID for x in group if x.PICUserID}) + team(cur)
            facts = {"Request": number, "Opportunity": r.OpportunityNumber, "Customer": r.CustomerName, "Product": products(group), "Reason": comment}
            yield email(
                to, f"{kind} Request {number}: {what[0]} by Sales - {r.CustomerName}", f"{actor} (Sales) {what[1]}", facts,
                page(name, number), "Open the request",
            )  # fmt: skip


BUILD = {
    "PackagingRequestCreated": packaging_created,
    **dict.fromkeys(("PackagingAssigned", "PackagingSubmitted", "PackagingReturned", "PackagingApproved", "PackagingSalesReturned"), packaging_changed),
    "RecipeRequestCreated": recipe_created,
    "RecipeAssigned": recipe_assigned,
    **dict.fromkeys(("RecipeSubmitted", "RecipeReturned", "RecipeApproved", "RecipeSalesReturned"), recipe_changed),
    **dict.fromkeys(("RecipeCodeSubmitted", "RecipeCodeReviewed"), recipe_codes),
    **dict.fromkeys(("RequestsOnHold", "RequestsResumed", "RequestsCanceled"), requests_held),
}
assert set(BUILD) == set(EVENTS)


# --- Queue --------------------------------------------------------------------------------------------------------


def installed(cur):
    return bool(cur.execute("SELECT OBJECT_ID('dbo.EmailQueue','U')").fetchval())


def notify(event, actor, record, comment=None):
    """Call after the save was committed. `record` is the ID, or the list of IDs, that the event is about."""
    base = _base_url.get()
    if base:
        _writer.submit(queue, event, actor, record, comment, base)


def queue(event, actor, record, comment, base):
    """Write the emails of one event. Nobody gets an email about their own action."""
    from db import get_raw_cursor

    try:
        with get_raw_cursor() as cur:
            target = endpoint(cur, "email")
            if not target or event in target.settings.Off:
                return
            if not installed(cur):
                logger.warning("notification_skipped event=%s install SQL migration 184", event)
                return
            for mail in BUILD[event](cur, event, actor, record, comment):
                recipients = sorted({name for name in mail["recipients"] if name.lower() != actor.lower()})
                if not recipients:
                    logger.info("notification_skipped event=%s record=%s nobody to tell", event, record)
                    continue
                content = {
                    "intro": mail["intro"],
                    "facts": {k: str(v) for k, v in mail["facts"].items() if v not in (None, "")},
                    "link": (target.settings.AppURL or base).rstrip("/") + mail["path"],
                    "link_text": mail["link_text"],
                }
                cur.execute(
                    "INSERT dbo.EmailQueue(Event,Recipients,Subject,ContentJSON) VALUES(?,?,?,?)",
                    event, json.dumps(recipients), " ".join(mail["subject"].split())[:400], json.dumps(content),
                )  # fmt: skip
        _wake.set()
    except Exception:
        logger.exception("notification_not_queued event=%s record=%s", event, record)


# --- Sender -------------------------------------------------------------------------------------------------------


def claim(cur):
    """Take one waiting email. Several API processes do this at the same time, so a row is never taken twice;
    one that was left in Sending by a stopped process is taken again."""
    return cur.execute(
        """WITH next AS (SELECT TOP(1) * FROM dbo.EmailQueue WITH(UPDLOCK,READPAST,ROWLOCK)
          WHERE Status IN('Pending','Sending') AND NextAttemptAt<=SYSUTCDATETIME()
          AND (Status='Pending' OR ClaimedAt<DATEADD(MINUTE,-5,SYSUTCDATETIME())) ORDER BY NextAttemptAt,ID)
         UPDATE next SET Status='Sending',ClaimedAt=SYSUTCDATETIME(),Attempts=Attempts+1
         OUTPUT INSERTED.ID,INSERTED.MessageID,INSERTED.Event,INSERTED.Recipients,INSERTED.Subject,INSERTED.ContentJSON,INSERTED.Attempts"""
    ).fetchone()


def finish(cur, row, status, error=None, sent_to=None, wait_minutes=0):
    cur.execute(
        """UPDATE dbo.EmailQueue SET Status=?,LastError=?,SentTo=?,SentAt=CASE WHEN ?='Sent' THEN SYSUTCDATETIME() END,
         NextAttemptAt=DATEADD(MINUTE,?,SYSUTCDATETIME()) WHERE ID=? AND Status='Sending' AND Attempts=?""",
        status, error, sent_to, status, wait_minutes, row.ID, row.Attempts,
    )  # fmt: skip


def send_waiting():
    """Send what is due. Stops after a failure: the flow is probably not reachable, and the rest is tried next time."""
    from db import get_raw_cursor

    sent = 0
    while True:
        with get_raw_cursor() as cur:
            target = endpoint(cur, "email")
            if not target or not installed(cur):
                return sent
            cur.execute(
                """UPDATE q SET Status='Failed',LastError=COALESCE(LastError+N'; ',N'')+N'not sent in time' FROM dbo.EmailQueue q WITH(READPAST,ROWLOCK)
                 WHERE Status='Pending' AND NextAttemptAt<=SYSUTCDATETIME() AND QueuedAt<DATEADD(HOUR,?,SYSUTCDATETIME())""",
                -EXPIRE_HOURS,
            )
            row = claim(cur)
        if not row:
            return sent
        settings, content = target.settings, json.loads(row.ContentJSON)
        to = addresses(json.loads(row.Recipients), settings.EmailDomain)
        error = None
        if to or settings.TestTo:
            payload = message(
                row.Event, to, row.Subject, content["intro"], content["facts"], content["link"], content["link_text"],
                settings.TestTo, row.MessageID, settings.Bcc, settings.SubjectMark,
            )  # fmt: skip
            try:
                post(target.url, payload)
            except Exception as exc:
                error = reason(exc)
        with get_raw_cursor() as cur:
            if error:
                last = row.Attempts > len(RETRY_MINUTES)
                logger.warning("notification_failed event=%s id=%s attempt=%s: %s", row.Event, row.ID, row.Attempts, error)
                finish(cur, row, "Failed" if last else "Pending", error, wait_minutes=0 if last else RETRY_MINUTES[row.Attempts - 1])
                return sent
            if not to and not settings.TestTo:
                logger.warning("notification_failed event=%s id=%s no email address; check the email domain", row.Event, row.ID)
                finish(cur, row, "Failed", "no email address for these users; check the email domain")
                continue
            finish(cur, row, "Sent", sent_to=payload["to"] + (f";BCC {payload['bcc']}" if payload["bcc"] else ""))
        logger.info("notification_sent event=%s id=%s", row.Event, row.ID)
        sent += 1


def send_again(cur, identity):
    """Put a failed or waiting email first in the queue, with all its retries. False when it is already sent or being sent."""
    return bool(
        cur.execute(
            """UPDATE dbo.EmailQueue SET Status='Pending',Attempts=0,QueuedAt=SYSUTCDATETIME(),NextAttemptAt=SYSUTCDATETIME(),LastError=NULL
             WHERE ID=? AND Status IN('Pending','Failed')""",
            identity,
        ).rowcount
    )


def wake():
    _wake.set()


def start_sender():
    """One thread for each API process. Returns the function that stops it."""
    stopping = threading.Event()

    def run():
        while not stopping.is_set():
            _wake.clear()
            try:
                send_waiting()
            except Exception:
                logger.exception("notification_sender_failed")
            _wake.wait(POLL_SECONDS)

    threading.Thread(target=run, name="email-sender", daemon=True).start()

    def stop():
        stopping.set()
        _wake.set()

    return stop
