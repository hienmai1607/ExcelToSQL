"""Copies Packaging Request attachments to SharePoint through the Power Automate "attachments" endpoint.

Folder: [base folder]/Customer/Opportunity number. The app keeps its own file, so a failed copy loses nothing; it stays
in the list that an Administrator can send again (docs/attachments-sharepoint.md).
"""
import base64
import logging
import re
from pathlib import Path
from uuid import uuid4

from webhook_endpoints import endpoint, post, reason

logger = logging.getLogger("bridge.attachments")
# The flow answers when the file is saved, if it ends with a Response action. Power Automate allows two minutes.
COPY_TIMEOUT_SECONDS = 125
RESERVED = re.compile(r"(con|prn|aux|nul|com\d|lpt\d|desktop\.ini|\.lock|_vti_.*)(\..*)?", re.IGNORECASE)
PENDING = "(c.AttachmentID IS NULL OR c.Status='Failed')"


def safe_name(value, fallback="Unknown", limit=100):
    """A folder or file name that SharePoint accepts."""
    name = re.sub(r'[\x00-\x1f"*:<>?/\\|]+', "_", str(value or ""))
    name = re.sub(r"\s+", " ", name)[:limit].strip(" .").lstrip("~")
    return (name + "_" if RESERVED.fullmatch(name) else name) or fallback


def file_names(attachments):
    """{ID: file name} within one folder. Attachments never change, so in upload order each keeps its name forever."""
    used, names = set(), {}
    for row in attachments:
        suffix = Path(row.OriginalName).suffix
        stem = f"{row.RequestNumber} {safe_name(Path(row.OriginalName).stem, 'file', 150)}"
        name, n = stem + suffix, 1
        while name.casefold() in used:
            n += 1
            name = f"{stem} ({n}){suffix}"
        used.add(name.casefold())
        names[str(row.ID)] = name
    return names


def installed(cur):
    return bool(cur.execute("SELECT OBJECT_ID('dbo.PackagingAttachmentCopy','U')").fetchval())


def counts(cur):
    """Attachments still to be copied, and those of them that failed before."""
    row = cur.execute(
        f"""SELECT COUNT(*),SUM(CASE WHEN c.Status='Failed' THEN 1 ELSE 0 END)
         FROM dbo.PackagingItemAttachment a LEFT JOIN dbo.PackagingAttachmentCopy c ON c.AttachmentID=a.ID WHERE {PENDING}"""
    ).fetchone()
    return {"Pending": row[0], "Failed": row[1] or 0}


def pending(cur, limit):
    """The least tried first, so one bad file does not hold up the others."""
    rows = cur.execute(
        f"""SELECT TOP(?) a.ID FROM dbo.PackagingItemAttachment a LEFT JOIN dbo.PackagingAttachmentCopy c ON c.AttachmentID=a.ID
         WHERE {PENDING} ORDER BY COALESCE(c.Attempts,0),a.UploadedAt,a.ID""",
        limit,
    ).fetchall()
    return [str(r.ID) for r in rows]


def prepare(cur, attachment_id, base_folder=None):
    """The message for the flow without the file itself, and the key of the stored file. None: nothing to copy."""
    row = cur.execute(
        """SELECT a.ID,a.OriginalName,a.StorageKey,a.ContentType,a.UploadedAt,u.UserName,r.RequestNumber,r.OpportunityNumber,
         COALESCE(k.CustomerName,r.CustomerName) CustomerName,c.Status
         FROM dbo.PackagingItemAttachment a JOIN dbo.PackagingConfigurationRequestItem i ON i.ID=a.ItemID
         JOIN dbo.PackagingConfigurationRequest r ON r.ID=i.RequestID JOIN dbo.Users u ON u.ID=a.UploadedBy
         LEFT JOIN dbo.Customer k ON k.ID=r.CustomerID LEFT JOIN dbo.PackagingAttachmentCopy c ON c.AttachmentID=a.ID
         WHERE a.ID=?""",
        attachment_id,
    ).fetchone()
    if not row or row.Status in ("Copied", "Accepted"):
        return None
    siblings = cur.execute(
        """SELECT a.ID,a.OriginalName,r.RequestNumber FROM dbo.PackagingItemAttachment a
         JOIN dbo.PackagingConfigurationRequestItem i ON i.ID=a.ItemID JOIN dbo.PackagingConfigurationRequest r ON r.ID=i.RequestID
         WHERE r.OpportunityNumber=? ORDER BY a.UploadedAt,a.ID""",
        row.OpportunityNumber,
    ).fetchall()
    parts = [p for p in (base_folder or "").split("/") if p.strip()] + [row.CustomerName, row.OpportunityNumber]
    payload = {
        "event": "AttachmentAdded",
        "id": str(row.ID),
        "folder": "/".join(safe_name(p) for p in parts),
        "fileName": file_names(siblings)[str(row.ID)],
        "contentType": row.ContentType,
        "customer": row.CustomerName,
        "opportunity": row.OpportunityNumber,
        "request": row.RequestNumber,
        "uploadedBy": row.UserName,
    }
    return payload, row.StorageKey


def sample(base_folder=None):
    """A small text file in the folder "_Test", to check the flow."""
    parts = [p for p in (base_folder or "").split("/") if p.strip()] + ["_Test"]
    return {
        "event": "Test",
        "id": str(uuid4()),
        "folder": "/".join(safe_name(p) for p in parts),
        "fileName": "Presales test.txt",
        "contentType": "text/plain",
        "contentBase64": base64.b64encode(b"The connection works. You can delete this file.").decode(),
        "customer": "_Test",
        "opportunity": "",
        "request": "",
        "uploadedBy": "",
    }


def record(cur, attachment_id, status, path, error=None):
    cur.execute(
        """MERGE dbo.PackagingAttachmentCopy WITH(HOLDLOCK) t USING(SELECT CAST(? AS UNIQUEIDENTIFIER) ID) s ON t.AttachmentID=s.ID
         WHEN MATCHED THEN UPDATE SET Status=?,TargetPath=?,LastError=?,Attempts=t.Attempts+1,UpdatedAt=SYSUTCDATETIME()
         WHEN NOT MATCHED THEN INSERT(AttachmentID,Status,TargetPath,LastError) VALUES(s.ID,?,?,?);""",
        attachment_id, status, path, error, status, path, error,
    )  # fmt: skip


def copy(attachment_id):
    """Copy one attachment. Returns (copied, error, flow_failed); an error is recorded and never raised."""
    from attachments_api import stored_path
    from db import get_raw_cursor

    with get_raw_cursor() as cur:
        target = endpoint(cur, "attachments") if installed(cur) else None
        found = prepare(cur, attachment_id, target.settings.BaseFolder) if target else None
    if not found:
        return False, None, False
    payload, key = found
    status, error, flow_failed = "Failed", None, False
    try:
        payload["contentBase64"] = base64.b64encode(stored_path(key).read_bytes()).decode()
    except OSError:
        error = "the file is missing on the server"
    else:
        try:
            status = "Accepted" if post(target.url, payload, COPY_TIMEOUT_SECONDS) == 202 else "Copied"
        except Exception as exc:
            error, flow_failed = reason(exc), True
    with get_raw_cursor() as cur:
        record(cur, attachment_id, status, payload["folder"] + "/" + payload["fileName"], error)
    return status != "Failed", error, flow_failed


def copy_uploaded(attachment_id):
    """Runs after the upload was answered; a problem here never affects the saved attachment."""
    try:
        error = copy(attachment_id)[1]
    except Exception as exc:
        error = type(exc).__name__
    if error:
        logger.warning("attachment_copy_failed id=%s: %s", attachment_id, error)
