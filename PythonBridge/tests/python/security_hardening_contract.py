"""Security hardening: cross-site write guard, response headers, local-only auth modes, access cache.

In-process; no database. Run: python tests/python/security_hardening_contract.py
"""

import os
import sys
import time
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core"))

import asyncio  # noqa: E402
import json  # noqa: E402

from fastapi import HTTPException  # noqa: E402
from starlette.datastructures import MutableHeaders  # noqa: E402

import auth  # noqa: E402
from security import WORKBENCH_CSP, add_security_headers, cross_site_reason, is_loopback, is_test_client  # noqa: E402


class CrossSite(unittest.TestCase):
    def reason(self, method="POST", **headers):
        return cross_site_reason(method, {k.replace("_", "-").lower(): v for k, v in headers.items()})

    def test_reads_are_never_blocked(self):
        self.assertIsNone(self.reason("GET", sec_fetch_site="cross-site", origin="https://evil.example"))

    def test_browser_same_origin_writes_pass(self):
        self.assertIsNone(self.reason(sec_fetch_site="same-origin", origin="https://presales.corp"))

    def test_browser_cross_site_writes_are_blocked(self):
        for site in ("cross-site", "same-site"):
            self.assertIsNotNone(self.reason(sec_fetch_site=site, origin="https://evil.example"))

    def test_excel_and_scripts_without_browser_headers_pass(self):
        self.assertIsNone(self.reason())
        self.assertIsNone(self.reason("DELETE"))

    def test_origin_only_browsers_compare_with_host_or_proxy_host(self):
        self.assertIsNone(self.reason(origin="https://presales.corp", host="presales.corp"))
        self.assertIsNone(
            self.reason(origin="https://presales.corp", host="127.0.0.1:8000", x_forwarded_host="presales.corp")
        )
        self.assertIsNotNone(self.reason(origin="https://evil.example", host="presales.corp"))
        self.assertIsNotNone(self.reason(origin="null", host="presales.corp"))

    def test_configured_origins_are_allowed(self):
        with patch.dict(os.environ, {"ALLOWED_ORIGINS": "https://portal.corp/, https://other.corp"}):
            self.assertIsNone(self.reason(sec_fetch_site="same-site", origin="https://portal.corp"))
            self.assertIsNone(self.reason(origin="https://other.corp", host="presales.corp"))


class Headers(unittest.TestCase):
    def headers(self, path, content_type, https=False):
        headers = MutableHeaders({"content-type": content_type})
        add_security_headers(path, headers, https)
        return headers

    def test_workbench_page_gets_csp_and_basic_headers(self):
        h = self.headers("/workbench/recipe-sheets", "text/html; charset=utf-8")
        self.assertEqual(h["content-security-policy"], WORKBENCH_CSP)
        self.assertIn("script-src 'self'", WORKBENCH_CSP)
        self.assertNotIn("unsafe-eval", WORKBENCH_CSP)
        self.assertEqual(h["x-content-type-options"], "nosniff")
        self.assertEqual(h["x-frame-options"], "DENY")
        self.assertNotIn("strict-transport-security", h)

    def test_api_json_is_not_cached_and_cannot_run_content(self):
        h = self.headers("/api/npd/sheets", "application/json")
        self.assertEqual(h["cache-control"], "no-store, private")
        self.assertEqual(h["content-security-policy"], "default-src 'none'; frame-ancestors 'none'")

    def test_downloads_keep_their_own_headers_and_get_no_csp(self):
        headers = MutableHeaders({"content-type": "application/pdf", "cache-control": "private, no-store"})
        add_security_headers("/api/attachments/1/content", headers, False)
        self.assertEqual(headers["cache-control"], "private, no-store")
        self.assertNotIn("content-security-policy", headers)

    def test_hsts_only_over_https_or_when_configured(self):
        self.assertIn("strict-transport-security", self.headers("/workbench/", "text/html", https=True))
        with patch.dict(os.environ, {"SECURITY_HSTS": "1"}):
            self.assertIn("strict-transport-security", self.headers("/workbench/", "text/html"))

    def test_built_assets_are_cached_and_the_page_is_rechecked(self):
        # Hashed build files never change under the same name; the page always checks for a new release.
        for path, kind in [("/workbench/assets/index-Ab12.js", "text/javascript; charset=utf-8"),
                           ("/workbench/assets/style-Cd34.css", "text/css; charset=utf-8"),
                           ("/workbench/assets/ofi-logo-Ef56.png", "image/png")]:
            self.assertEqual(self.headers(path, kind)["cache-control"], "public, max-age=31536000, immutable")
        self.assertEqual(self.headers("/workbench/", "text/html; charset=utf-8")["cache-control"], "no-cache")
        self.assertEqual(self.headers("/workbench/opportunities/OPP-1", "text/html")["cache-control"], "no-cache")
        # A missing asset answers 404 JSON: never cached for a year.
        self.assertNotIn("cache-control", self.headers("/workbench/assets/old-Zz99.js", "application/json"))

    def test_swagger_docs_are_not_given_the_workbench_policy(self):
        self.assertNotIn("content-security-policy", self.headers("/docs", "text/html"))


class LocalModes(unittest.TestCase):
    def test_loopback_detection(self):
        for host in ("127.0.0.1", "::1", "localhost", "testclient", None):
            self.assertTrue(is_loopback(host), host)
        for host in ("10.0.0.5", "192.168.1.20", "fe80::1", "presales.corp"):
            self.assertFalse(is_loopback(host), host)

    def test_local_modes_refuse_remote_callers(self):
        for mode in ("local_windows", "development_header"):
            with patch.dict(os.environ, {"AUTH_MODE": mode}):
                with self.assertRaises(HTTPException) as caught:
                    auth._presented_username("alice", None, None, "10.0.0.5")
                self.assertEqual(caught.exception.status_code, 403)
                self.assertTrue(auth._presented_username("alice", None, None, "127.0.0.1"))

    def test_listed_test_pcs_may_use_typed_sign_in_only(self):
        listed = {"AUTH_TEST_CLIENTS": "10.1.2.15, 10.1.3.0/24"}
        with patch.dict(os.environ, {"AUTH_MODE": "development_header", **listed}):
            for host in ("10.1.2.15", "10.1.2.15:51234", "::ffff:10.1.2.15", "10.1.3.200", "127.0.0.1"):
                self.assertEqual(auth._presented_username("hien.mt", None, None, host), "hien.mt", host)
            for host in ("10.1.2.16", "10.1.4.1", "10.1.2.150", "unknown"):
                with self.assertRaises(HTTPException) as refused:
                    auth._presented_username("hien.mt", None, None, host)
                self.assertEqual(refused.exception.status_code, 403)
                self.assertIn(host, refused.exception.detail)
        # The list never applies to the mode that would make every caller the service account.
        with patch.dict(os.environ, {"AUTH_MODE": "local_windows", **listed}), self.assertRaises(HTTPException):
            auth._presented_username("hien.mt", None, None, "10.1.2.15")

    def test_invalid_or_too_wide_test_lists_open_nothing(self):
        for value in ("", " , ", "*", "0.0.0.0/0", "10.0.0.0/8", "::/0", "10.1.2", "10.1.2.0/99"):
            with patch.dict(os.environ, {"AUTH_TEST_CLIENTS": value}):
                self.assertFalse(is_test_client("10.1.2.15"), value)

    def test_local_windows_refuses_to_run_behind_an_identity_proxy(self):
        with patch.dict(os.environ, {"AUTH_MODE": "local_windows"}):
            with self.assertRaises(HTTPException) as caught:
                auth._presented_username(None, "DOMAIN\\alice", "secret", "127.0.0.1")
            self.assertEqual(caught.exception.status_code, 500)

    def test_trusted_proxy_is_unaffected_by_client_address(self):
        with patch.dict(os.environ, {"AUTH_MODE": "trusted_proxy", "AUTH_PROXY_SECRET": "s3cret"}):
            self.assertEqual(auth._presented_username(None, "DOMAIN\\alice", "s3cret", "10.0.0.5"), "alice")


class FakeCursor:
    def __init__(self, counter):
        self.counter, self.rows = counter, []

    def execute(self, sql, *args):
        self.counter.append(sql)
        if "FROM dbo.Users" in sql:
            self.rows = [(7, "alice", "Opportunity")] if args[0].lower() == "alice" else []
        elif "OBJECT_ID" in sql:
            self.rows = [(None,)]
        return self

    def fetchall(self):
        return self.rows

    def fetchone(self):
        return self.rows[0] if self.rows else None


class AccessCache(unittest.TestCase):
    def setUp(self):
        self.queries = []

        @contextmanager
        def cursor():
            yield FakeCursor(self.queries)

        self.patches = [
            patch("auth.get_raw_cursor", cursor),
            patch.dict(os.environ, {"AUTH_MODE": "development_header", "AUTH_CACHE_SECONDS": "30"}),
        ]
        for item in self.patches:
            item.start()
        auth.clear_access_cache()

    def tearDown(self):
        auth.clear_access_cache()
        for item in reversed(self.patches):
            item.stop()

    def test_repeat_requests_reuse_the_resolved_access(self):
        first = auth.get_access_context(None, "alice", None, None)
        count = len(self.queries)
        second = auth.get_access_context(None, "ALICE", None, None)
        self.assertIs(first, second)
        self.assertEqual(len(self.queries), count)

    def test_clearing_or_expiry_reloads(self):
        auth.get_access_context(None, "alice", None, None)
        count = len(self.queries)
        auth.clear_access_cache()
        auth.get_access_context(None, "alice", None, None)
        self.assertGreater(len(self.queries), count)
        count = len(self.queries)
        with patch("auth.time.monotonic", return_value=time.monotonic() + 31):
            auth.get_access_context(None, "alice", None, None)
        self.assertGreater(len(self.queries), count)

    def test_unknown_users_are_not_cached(self):
        for _ in range(2):
            with self.assertRaises(HTTPException):
                auth.get_access_context(None, "mallory", None, None)
        self.assertEqual(sum("FROM dbo.Users" in q for q in self.queries), 2)

    def test_zero_disables_the_cache(self):
        with patch.dict(os.environ, {"AUTH_CACHE_SECONDS": "0"}):
            auth.get_access_context(None, "alice", None, None)
            count = len(self.queries)
            auth.get_access_context(None, "alice", None, None)
            self.assertGreater(len(self.queries), count)

    def test_administrator_saves_clear_the_cache(self):
        source = (ROOT / "core" / "administrator_api.py").read_text(encoding="utf-8")
        self.assertEqual(source.count("clear_access_cache()"), 2)
        main = (ROOT / "core" / "main.py").read_text(encoding="utf-8")
        self.assertEqual(main.count("clear_access_cache()"), 2)


def call(app, method, path, headers=None, body=b""):
    """Drive the ASGI app in-process (no HTTP client package needed)."""
    sent, messages = [], [{"type": "http.request", "body": body, "more_body": False}]

    async def receive():
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8000),
    }
    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent if m["type"] == "http.response.start")
    data = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], {k.decode().lower(): v.decode() for k, v in start["headers"]}, data


class Middleware(unittest.TestCase):
    """The real app's middleware: a cross-site write is refused before authentication runs."""

    @classmethod
    def setUpClass(cls):
        import main

        cls.app = main.app

    def test_cross_site_write_is_refused_with_headers(self):
        with patch("auth.get_access_context") as resolve:
            status, headers, body = call(
                self.app,
                "POST",
                "/api/npd/sheets",
                {"Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example", "Content-Type": "application/json"},
                b"{}",
            )
        self.assertEqual(status, 403)
        self.assertIn("another site", json.loads(body)["detail"])
        resolve.assert_not_called()
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        self.assertEqual(headers["cache-control"], "no-store, private")

    def test_health_has_basic_headers(self):
        status, headers, _ = call(self.app, "GET", "/health/live")
        self.assertEqual(status, 200)
        self.assertEqual(headers["x-frame-options"], "DENY")


if __name__ == "__main__":
    unittest.main()
