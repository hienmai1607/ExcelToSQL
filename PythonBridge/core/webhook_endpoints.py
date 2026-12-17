"""Power Automate endpoints kept by an Administrator (docs/webhook-endpoints.md): one per purpose, e.g. email.

To add one: add it to PURPOSES with its settings model, and send to it with endpoint() and post().
The address is a secret. Never return it from the API, log it or put it in an error.
"""
import json
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Literal, NamedTuple
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

from notification_events import EVENTS

ADDRESS = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")
EMAIL = "^" + ADDRESS.pattern + "$"
# Only Power Automate: the server must not be made to call any other address.
HOSTS = (".logic.azure.com", ".api.powerplatform.com")
TIMEOUT_SECONDS = 15


class NoSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EmailSettings(NoSettings):
    EmailDomain: str | None = Field(None, max_length=200, pattern=r"^([A-Za-z0-9-]+\.)+[A-Za-z0-9-]+$")
    TestTo: str | None = Field(None, max_length=500, pattern=EMAIL)
    # Gets a blind copy of every email; several addresses are separated by ;
    Bcc: str | None = Field(None, max_length=500, pattern=f"^{ADDRESS.pattern}( *; *{ADDRESS.pattern})*$")
    # Put before every subject, e.g. [TEST] on a UAT system.
    SubjectMark: str | None = Field(None, max_length=20, pattern=r"^[^\x00-\x1f]+$")
    AppURL: str | None = Field(None, max_length=300, pattern=r"^https?://[^\s/?#@]+/?$")
    # The emails that are switched off; a new kind of email starts switched on.
    Off: list[Literal[tuple(EVENTS)]] = Field(default_factory=list, max_length=len(EVENTS))

    @model_validator(mode="after")
    def recipients(self):
        if not self.EmailDomain and not self.TestTo:
            raise ValueError("Enter the email domain.")
        return self


class AttachmentSettings(NoSettings):
    # Inside the document library, e.g. Presales/Attachments. Blank: the customer folders are at the top.
    BaseFolder: str | None = Field(None, max_length=200, pattern=r'^[^"*:<>?\\|\x00-\x1f]+$')


class Purpose(NamedTuple):
    name: str
    description: str
    settings: type[BaseModel]


PURPOSES = {
    "email": Purpose("Email notifications", "Sends emails when a Packaging or Recipe Request needs someone to act.", EmailSettings),
    "attachments": Purpose("Attachments", "Copies each new Packaging Request attachment to SharePoint, in a folder for the customer and Opportunity.", AttachmentSettings),
}


@dataclass
class Endpoint:
    url: str
    settings: BaseModel


def url_error(url):
    """Why this is not a Power Automate webhook address, or None."""
    try:
        parts = urlsplit(url)
        valid = parts.scheme == "https" and parts.port in (None, 443) and not parts.username
    except ValueError:
        return "Enter the full HTTP URL of the flow."
    if not valid or re.search(r"\s", url):
        return "Enter the full HTTP URL of the flow. It starts with https://."
    if not (parts.hostname or "").endswith(HOSTS):
        return "This is not a Power Automate address. Copy the HTTP URL from the trigger of the flow."
    return None


def installed(cur):
    return bool(cur.execute("SELECT OBJECT_ID('dbo.WebhookEndpoint','U')").fetchval())


def endpoint(cur, purpose):
    """The endpoint to send to, or None when it is off or not set up."""
    if not installed(cur):
        return None
    row = cur.execute("SELECT WebhookURL,SettingsJSON FROM dbo.WebhookEndpoint WHERE Purpose=? AND IsEnabled=1", purpose).fetchone()
    return Endpoint(row.WebhookURL, PURPOSES[purpose].settings(**json.loads(row.SettingsJSON))) if row else None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def post(url, payload, timeout=TIMEOUT_SECONDS):
    """Send one message. Returns the HTTP status; raises when it was not accepted."""
    if url_error(url):
        raise ValueError("Not a Power Automate address.")
    request = urllib.request.Request(url, json.dumps(payload).encode(), {"Content-Type": "application/json"}, method="POST")
    with urllib.request.build_opener(_NoRedirect).open(request, timeout=timeout) as response:
        return response.status


def reason(error):
    """Why sending failed, without the address."""
    if isinstance(error, urllib.error.HTTPError):
        return f"the flow answered {error.code}"
    if isinstance(error, urllib.error.URLError):
        return f"could not connect ({type(error.reason).__name__})"
    return type(error).__name__
