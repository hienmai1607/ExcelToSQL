"""Request-scoped identity and authorization context.

Modes:
  local_windows (default): trust the Windows account running the local bridge;
  trusted_proxy: accept an identity only from a proxy that supplies the shared
    internal secret and X-Authenticated-User after Windows/JWT authentication;
  development_header: explicitly insecure local testing with X-User-Name.

local_windows and development_header accept callers on this machine only: either would otherwise let
anyone who can reach the port act as the service account or as any user they name. For a test period,
development_header also accepts the PCs listed in AUTH_TEST_CLIENTS. There is no password: test data only.

Resolved access is cached per user for AUTH_CACHE_SECONDS (default 30, 0 disables) so a request does
not repeat the 2-3 identity queries. Administrator saves clear the cache at once in their worker;
other API workers pick the change up within the cache window.
"""

from dataclasses import dataclass
from fastapi import Request
import getpass
import logging
import os
import secrets
import threading
import time

from fastapi import Depends, Header, HTTPException

from db import get_raw_cursor
from security import is_loopback, is_test_client

security_log = logging.getLogger("bridge.security")
_cache: dict[str, tuple[float, "AccessContext"]] = {}
_cache_lock = threading.Lock()
_CACHE_LIMIT = 2000


def _cache_seconds() -> float:
    try:
        return max(0.0, float(os.environ.get("AUTH_CACHE_SECONDS", "30")))
    except ValueError:
        return 30.0


def clear_access_cache() -> None:
    """Forget cached access, e.g. after users, roles or scopes change."""
    with _cache_lock:
        _cache.clear()


@dataclass(frozen=True)
class AccessContext:
    user_id: int
    username: str
    scopes: frozenset[str]

    permissions: dict[str, str] | None = None

    direct_scopes: frozenset[str] | None = None

    @property
    def can_manage_packaging(self) -> bool:
        direct = self.scopes if self.direct_scopes is None else self.direct_scopes
        return (self.is_admin or "PackagingManager" in direct) and (
            self.is_admin or self.permissions is None or self.permissions.get("requests") == "edit"
        )

    @property
    def is_admin(self) -> bool:
        return "Admin" in self.scopes


def _presented_username(
    x_user_name: str | None,
    x_authenticated_user: str | None,
    x_proxy_secret: str | None,
    client_host: str | None = None,
) -> str:
    mode = os.environ.get("AUTH_MODE", "local_windows").strip().lower()
    if mode == "development_header" and not is_loopback(client_host) and not is_test_client(client_host):
        security_log.warning("auth_refused mode=%s reason=remote_client client=%s", mode, client_host)
        raise HTTPException(
            status_code=403,
            detail=f"This PC ({client_host}) is not on the test list. Ask the administrator to add it to AUTH_TEST_CLIENTS.",
        )
    if mode == "local_windows" and not is_loopback(client_host):
        security_log.warning("auth_refused mode=%s reason=remote_client client=%s", mode, client_host)
        raise HTTPException(
            status_code=403, detail="This API accepts local connections only. Use the company HTTPS address."
        )
    if mode == "local_windows":
        if x_authenticated_user or x_proxy_secret:
            # A proxy is forwarding users, but every caller would become the service account.
            security_log.error("auth_refused mode=local_windows reason=proxy_headers_present")
            raise HTTPException(status_code=500, detail="Server authentication mode is invalid behind a proxy.")
        return getpass.getuser().strip()
    if mode == "trusted_proxy":
        expected = os.environ.get("AUTH_PROXY_SECRET", "")
        if not expected or not x_proxy_secret or not secrets.compare_digest(x_proxy_secret, expected):
            raise HTTPException(status_code=401, detail="Trusted authentication proxy is required.")
        return (x_authenticated_user or "").strip().split("\\")[-1]
    if mode == "development_header":
        return (x_user_name or "").strip()
    raise HTTPException(status_code=500, detail="Server authentication mode is invalid.")


def get_access_context(
    request: Request = None,
    x_user_name: str | None = Header(default=None),
    x_authenticated_user: str | None = Header(default=None),
    x_proxy_secret: str | None = Header(default=None),
) -> AccessContext:
    if request is not None and hasattr(request.state, "bridge_access"):
        return request.state.bridge_access
    client = request.client.host if request is not None and request.client else None
    username = _presented_username(x_user_name, x_authenticated_user, x_proxy_secret, client)
    if not username:
        raise HTTPException(status_code=401, detail="Username is incorrect.")
    ttl, key = _cache_seconds(), username.lower()
    if ttl:
        hit = _cache.get(key)
        if hit and hit[0] > time.monotonic():
            return hit[1]
    context = _load_access(username)
    if ttl:
        with _cache_lock:
            if len(_cache) >= _CACHE_LIMIT:
                _cache.clear()
            _cache[key] = (time.monotonic() + ttl, context)
    return context


def _load_access(username: str) -> AccessContext:

    with get_raw_cursor() as cursor:
        cursor.execute(
            """
            SELECT u.ID,u.UserName,a.Scope
            FROM dbo.Users AS u
            LEFT JOIN dbo.UserAccess AS a ON a.UserID=u.ID
            WHERE u.UserName=? AND u.IsActive=1
            """,
            username,
        )
        rows = cursor.fetchall()
        permissions = None
        direct = {str(row[2]) for row in rows if row[2] is not None}
        if rows:
            cursor.execute("SELECT OBJECT_ID('dbo.WorkspaceRole','U')")
            if cursor.fetchone()[0] is not None:
                from workspace_access import merge_permissions
                uid = int(rows[0][0])
                cursor.execute("SELECT Scope FROM dbo.WorkspaceRoleScope WHERE UserID=?",uid)
                derived = {str(row[0]) for row in cursor.fetchall()}
                direct = {str(row[2]) for row in rows if row[2] is not None} - derived
                cursor.execute("""SELECT p.RoleID,p.PageKey,p.AccessLevel FROM dbo.WorkspaceRolePermission p
                    JOIN dbo.WorkspaceUserRole ur ON ur.RoleID=p.RoleID
                    JOIN dbo.WorkspaceRole r ON r.ID=p.RoleID AND r.IsActive=1 WHERE ur.UserID=?""",uid)
                roles = {}
                for role_id,page,level in cursor.fetchall():
                    roles.setdefault(role_id,{})[page]=level
                permissions=merge_permissions(direct,roles.values())
    if not rows:
        security_log.warning("auth_refused reason=unknown_or_inactive_user user=%s", username)
        raise HTTPException(status_code=401, detail="Username is incorrect.")
    return AccessContext(
        user_id=int(rows[0][0]),
        username=str(rows[0][1]),
        scopes=frozenset(str(row[2]) for row in rows if row[2] is not None),
        permissions=permissions,
        direct_scopes=frozenset(direct),
    )


def get_current_username(context: AccessContext = Depends(get_access_context)) -> str:
    return context.username


def get_is_admin(context: AccessContext = Depends(get_access_context)) -> bool:
    return context.is_admin


def get_user_scopes(context: AccessContext = Depends(get_access_context)) -> frozenset[str]:
    return context.scopes
