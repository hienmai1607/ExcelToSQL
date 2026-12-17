"""Email notifications through the Power Automate "email" endpoint (docs/email-notifications.md).

The app decides who gets which message and posts it as JSON; the flow only sends the email. A failed notification is
logged and never affects the saved record.
"""
import logging
from html import escape
from urllib.parse import quote
from uuid import uuid4

from webhook_endpoints import ADDRESS, endpoint, post, reason

logger = logging.getLogger("bridge.notifications")


def addresses(user_names, domain):
    """User IDs are the part of the mail address before the @; a full address is kept."""
    found = [name if "@" in name else f"{name}@{domain or ''}" for name in user_names]
    return sorted({a for a in found if ADDRESS.fullmatch(a)})


def message(event, to, subject, intro, facts, link=None, link_text="Open", test_to=None):
    """The JSON that the flow receives. Every value is escaped: it can come from what a user typed."""
    rows = "".join(
        f'<tr><td style="padding:4px 16px 4px 0;color:#666">{escape(k)}</td><td style="padding:4px 0"><b>{escape(str(v))}</b></td></tr>'
        for k, v in facts.items()
        if v not in (None, "")
    )
    note = ""
    if test_to:
        note = f'<p style="color:#666">Test mode. This would go to: {escape(", ".join(to) or "nobody")}</p>'
        to, subject = [test_to], "[TEST] " + subject
    body = f'<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px"><p>{escape(intro)}</p><table>{rows}</table>'
    if link:
        body += f'<p><a href="{escape(link)}">{escape(link_text)}</a></p>'
    return {
        "event": event,
        "id": str(uuid4()),
        "to": ";".join(to),
        "subject": " ".join(subject.split()),
        "bodyHtml": body + note + "</div>",
    }


def packaging_request_created(request_id, base_url):
    """Tell the Packaging managers about a new Packaging Request. Runs after the response was sent."""
    from db import get_raw_cursor

    try:
        with get_raw_cursor() as cur:
            target = endpoint(cur, "email")
            if not target:
                return
            settings = target.settings
            row = cur.execute(
                """SELECT r.RequestNumber,r.OpportunityNumber,r.CustomerName,r.OpportunityDescription,r.ResponseDue,r.RequestNotes,u.UserName,
                 (SELECT COUNT(*) FROM dbo.PackagingConfigurationRequestItem i WHERE i.RequestID=r.ID) Items
                 FROM dbo.PackagingConfigurationRequest r JOIN dbo.Users u ON u.ID=r.RequestedBy WHERE r.ID=?""",
                request_id,
            ).fetchone()
            managers = [
                m[0]
                for m in cur.execute(
                    """SELECT DISTINCT u.UserName FROM dbo.Users u JOIN dbo.UserAccess a ON a.UserID=u.ID
                     WHERE u.IsActive=1 AND a.Scope='PackagingManager'"""
                ).fetchall()
            ]
        payload = message(
            "PackagingRequestCreated",
            addresses(managers, settings.EmailDomain),
            f"New Packaging Request {row.RequestNumber} - {row.CustomerName}",
            f"{row.UserName} created a Packaging Request. Please assign a Packaging PIC.",
            {
                "Request": row.RequestNumber,
                "Opportunity": row.OpportunityNumber,
                "Customer": row.CustomerName,
                "Description": row.OpportunityDescription,
                "Items": row.Items,
                "Response due": row.ResponseDue,
                "Notes": row.RequestNotes,
            },
            (settings.AppURL or base_url).rstrip("/") + "/workbench/requests/" + quote(row.RequestNumber),
            "Open the request",
            settings.TestTo,
        )
        if not payload["to"]:
            logger.warning("notification_skipped event=%s request=%s no recipient address; check the email domain in Administrator > Power Automate", payload["event"], row.RequestNumber)
            return
        status = post(target.url, payload)
        logger.info("notification_sent event=%s request=%s status=%s", payload["event"], row.RequestNumber, status)
    except Exception as error:
        logger.warning("notification_failed request_id=%s: %s", request_id, reason(error))
