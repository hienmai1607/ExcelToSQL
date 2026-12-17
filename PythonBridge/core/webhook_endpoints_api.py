"""Administrator > Power Automate: list, save and test the webhook endpoints."""
import base64
import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError

import attachment_copy
import webhook_endpoints as hooks
from administrator_api import administrator, expected_version, transaction
from auth import AccessContext
from db import get_raw_cursor
from notifications import message

router = APIRouter(prefix="/api/administrator/webhooks", tags=["Administrator"])
Key = Literal[tuple(hooks.PURPOSES)]


class EndpointSave(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # None: not set up yet.
    RowVersion: str | None = None
    IsEnabled: bool
    # None keeps the saved address, which the app never shows again; "" removes it.
    WebhookURL: str | None = Field(None, max_length=2000)
    Settings: dict = Field(default_factory=dict)


class EndpointTest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    To: str | None = Field(None, max_length=500, pattern=hooks.EMAIL)


def require_table(cur):
    if not hooks.installed(cur):
        raise HTTPException(503, "Install SQL migration 182 before using Power Automate endpoints.")


@router.get("")
def read(ctx: AccessContext = Depends(administrator)):
    with get_raw_cursor() as cur:
        require_table(cur)
        saved = {
            r.Purpose: r
            for r in cur.execute(
                """SELECT w.Purpose,w.IsEnabled,w.WebhookURL,w.SettingsJSON,w.UpdatedAt,w.RowVersion,u.UserName
                 FROM dbo.WebhookEndpoint w JOIN dbo.Users u ON u.ID=w.UpdatedBy"""
            ).fetchall()
        }
        copies = attachment_copy.counts(cur) if attachment_copy.installed(cur) else None
    rows = []
    for key, purpose in hooks.PURPOSES.items():
        r = saved.get(key)
        rows.append(
            {
                "Purpose": key,
                "Name": purpose.name,
                "Description": purpose.description,
                "IsEnabled": bool(r and r.IsEnabled),
                "HasWebhook": bool(r and r.WebhookURL),
                "Settings": json.loads(r.SettingsJSON) if r else {},
                "UpdatedAt": r.UpdatedAt if r else None,
                "UpdatedByName": r.UserName if r else None,
                "RowVersion": base64.b64encode(r.RowVersion).decode("ascii") if r else None,
                "Copies": copies if key == "attachments" else None,
            }
        )
    return {"rows": rows}


@router.post("/{purpose}")
def save(purpose: Key, body: EndpointSave, ctx: AccessContext = Depends(administrator)):
    try:
        settings = hooks.PURPOSES[purpose].settings(**body.Settings).model_dump_json(exclude_none=True)
    except ValidationError as exc:
        error = exc.errors()[0]
        field = ".".join(map(str, error["loc"]))
        raise HTTPException(422, f"{field}: check this value." if field else error["msg"].removeprefix("Value error, ")) from None
    with transaction(ctx) as cur:
        require_table(cur)
        row = cur.execute("SELECT WebhookURL,RowVersion FROM dbo.WebhookEndpoint WITH(UPDLOCK,HOLDLOCK) WHERE Purpose=?", purpose).fetchone()
        if bool(row) != bool(body.RowVersion) or row and bytes(row.RowVersion) != expected_version(body.RowVersion):
            raise HTTPException(409, "This endpoint was changed by someone else. Refresh before saving.")
        old = row.WebhookURL if row else None
        url = old if body.WebhookURL is None else body.WebhookURL.strip() or None
        if body.WebhookURL and url and (problem := hooks.url_error(url)):
            raise HTTPException(422, problem)
        if body.IsEnabled and not url:
            raise HTTPException(422, "Enter the Power Automate URL before turning this on.")
        if row:
            cur.execute(
                "UPDATE dbo.WebhookEndpoint SET IsEnabled=?,WebhookURL=?,SettingsJSON=?,UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE Purpose=?",
                body.IsEnabled, url, settings, ctx.user_id, purpose,
            )  # fmt: skip
        else:
            cur.execute(
                "INSERT dbo.WebhookEndpoint(Purpose,IsEnabled,WebhookURL,SettingsJSON,UpdatedBy) VALUES(?,?,?,?,?)",
                purpose, body.IsEnabled, url, settings, ctx.user_id,
            )  # fmt: skip
        cur.execute(
            "INSERT dbo.WebhookEndpointAudit(Purpose,ChangedBy,IsEnabled,WebhookChanged,SettingsJSON) VALUES(?,?,?,?,?)",
            purpose, ctx.username, body.IsEnabled, url != old, settings,
        )  # fmt: skip
    return {"saved": True}


@router.post("/{purpose}/test")
def test(purpose: Key, body: EndpointTest, ctx: AccessContext = Depends(administrator)):
    """Sends a sample to the saved address, also while the endpoint is off."""
    with get_raw_cursor() as cur:
        require_table(cur)
        row = cur.execute("SELECT WebhookURL,SettingsJSON FROM dbo.WebhookEndpoint WHERE Purpose=?", purpose).fetchone()
    if not row or not row.WebhookURL:
        raise HTTPException(422, "Save the Power Automate URL first.")
    if purpose == "email":
        if not body.To:
            raise HTTPException(422, "Enter the email address for the test.")
        payload = message("Test", [body.To], "Presales notification test", "The connection works.", {"Sent by": ctx.username})
    else:
        payload = attachment_copy.sample(json.loads(row.SettingsJSON).get("BaseFolder"))
    try:
        return {"status": hooks.post(row.WebhookURL, payload, attachment_copy.COPY_TIMEOUT_SECONDS)}
    except Exception as exc:
        raise HTTPException(502, "Not sent: " + hooks.reason(exc) + ".") from None


@router.post("/attachments/copy-missing")
def copy_missing(ctx: AccessContext = Depends(administrator)):
    """Copies a few attachments that are not in SharePoint yet. The page repeats this while it makes progress."""
    with get_raw_cursor() as cur:
        require_table(cur)
        if not attachment_copy.installed(cur):
            raise HTTPException(503, "Install SQL migration 183 before copying attachments.")
        if not hooks.endpoint(cur, "attachments"):
            raise HTTPException(422, "Turn on the Attachments endpoint first.")
        waiting = attachment_copy.pending(cur, 3)
    copied, error = 0, None
    for attachment_id in waiting:
        done, failed, stop = attachment_copy.copy(attachment_id)
        copied += done
        error = failed or error
        if stop:
            break
    with get_raw_cursor() as cur:
        return {"copied": copied, "error": error, **attachment_copy.counts(cur)}
