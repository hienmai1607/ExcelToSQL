"""Request hardening that costs microseconds per request (see docs/security-hardening.md).

- cross_site_reason: blocks browser writes started by another site. With Windows authentication the
  browser attaches the user's identity to any request, including one a malicious page makes.
- add_security_headers: response headers that stop script injection, framing and content sniffing.
- is_loopback: the local authentication modes accept callers on this machine only.
- is_test_client: PCs listed in AUTH_TEST_CLIENTS that may also use development_header during a test period.
"""

from ipaddress import ip_address, ip_network
import logging
import os
from urllib.parse import urlsplit

UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

# The workbench is one same-origin bundle: scripts and styles from /workbench/assets, API calls to /api,
# downloads and attachment previews through blob: URLs. React style attributes need 'unsafe-inline' for
# styles only; scripts stay 'self'.
WORKBENCH_CSP = "; ".join(
    [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-src 'self' blob:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ]
)
API_CSP = "default-src 'none'; frame-ancestors 'none'"


def _allowed_origins() -> frozenset[str]:
    raw = os.environ.get("ALLOWED_ORIGINS", "")
    return frozenset(o.strip().rstrip("/").lower() for o in raw.split(",") if o.strip())


def _host_of(origin: str) -> str:
    try:
        return (urlsplit(origin).netloc or "").lower()
    except ValueError:
        return ""


def cross_site_reason(method: str, headers) -> str | None:
    """Why a state-changing request must be refused, or None when it may proceed.

    Browsers label every request with Sec-Fetch-Site (Edge/Chrome/Firefox/Safari) and send Origin on
    cross-origin and same-origin writes. Excel (WinHTTP/MSXML) and scripts send neither, so they pass.
    """
    if method.upper() not in UNSAFE_METHODS:
        return None
    origin = (headers.get("origin") or "").strip().rstrip("/").lower()
    allowed = _allowed_origins()
    site = (headers.get("sec-fetch-site") or "").strip().lower()
    if site:
        if site in ("same-origin", "none"):
            return None
        if origin and origin in allowed:
            return None
        return "cross-site request (" + site + ")"
    if not origin:
        return None
    if origin == "null":
        return "opaque origin"
    if origin in allowed:
        return None
    own_hosts = {
        (headers.get(name) or "").split(",")[0].strip().lower()
        for name in ("host", "x-forwarded-host", "x-original-host")
    } - {""}
    if _host_of(origin) in own_hosts:
        return None
    return "origin " + origin + " is not this site"


STATIC_TYPES = ("application/javascript", "text/javascript", "text/css", "image/", "font/", "application/font")


def add_security_headers(path: str, headers, forwarded_https: bool) -> None:
    """Set protective headers unless an endpoint already chose its own value."""
    headers.setdefault("X-Content-Type-Options", "nosniff")
    headers.setdefault("Referrer-Policy", "same-origin")
    headers.setdefault("X-Frame-Options", "DENY")
    headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
    content_type = headers.get("content-type", "")
    if path.startswith("/api/"):
        headers.setdefault("Cache-Control", "no-store, private")
        if content_type.startswith("application/json"):
            headers.setdefault("Content-Security-Policy", API_CSP)
    elif (path == "/" or path.startswith("/workbench")) and content_type.startswith("text/html"):
        headers.setdefault("Content-Security-Policy", WORKBENCH_CSP)
        # The page itself is always re-checked, so a new release is picked up on the next load.
        headers.setdefault("Cache-Control", "no-cache")
    elif path.startswith("/workbench/assets/") and content_type.startswith(STATIC_TYPES):
        # Built files carry a content hash in their name: a new build gets new names, so keep these for a year.
        headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
    # Browsers ignore HSTS over plain HTTP; send it when the proxy says the user is on HTTPS.
    if forwarded_https or os.environ.get("SECURITY_HSTS", "").strip() == "1":
        headers.setdefault("Strict-Transport-Security", "max-age=31536000")


def is_loopback(host: str | None) -> bool:
    if host is None:
        return True  # in-process calls without a socket (tests)
    if host in ("localhost", "testclient"):
        return True  # "testclient" is Starlette's in-process client, never a network peer
    try:
        return ip_address(host.split("%")[0]).is_loopback
    except ValueError:
        return False


def is_test_client(host: str | None) -> bool:
    """True for an address listed in AUTH_TEST_CLIENTS (comma-separated addresses or ranges such as 10.1.2.0/24).

    Empty by default. Entries that are invalid or wider than /16 (IPv6: /48) are ignored and logged, so a typing
    mistake never opens the API to everyone.
    """
    entries = [e.strip() for e in os.environ.get("AUTH_TEST_CLIENTS", "").split(",") if e.strip()]
    if not host or not entries:
        return False
    if host.count(":") == 1:
        host = host.split(":")[0]  # IIS forwards IPv4 callers as address:port
    try:
        address = ip_address(host.split("%")[0])
    except ValueError:
        return False
    address = getattr(address, "ipv4_mapped", None) or address
    found = False
    for entry in entries:
        try:
            network = ip_network(entry, strict=False)
        except ValueError:
            network = None
        if network is None or network.prefixlen < (16 if network.version == 4 else 48):
            logging.getLogger("bridge.security").error("auth_test_clients ignored_entry=%s", entry)
        elif address in network:
            found = True
    return found
