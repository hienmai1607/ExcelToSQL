"""Vendors are shared with NPD (migration 172): NPD may read and maintain vendors, and nothing else of Packaging.

Runs against the desktop test DB; the SQL part rolls back."""
import sys
import unittest
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "core"))
from fastapi import HTTPException
import pyodbc
from auth import AccessContext
from db import get_raw_cursor
from workspace_access import merge_permissions, enforce_route
from packaging_api import VENDOR_EDIT_SCOPES, require
from packaging_master_api import require_entity
from inline_master_api import authorize


def npd(scope="NPD"):
    return AccessContext(2, "npd.member", frozenset({scope}), permissions=merge_permissions({scope}, []))


class VendorAccess(unittest.TestCase):
    def test_npd_scopes_edit_the_vendor_page_only(self):
        for scope in ("NPD", "NPDManager"):
            ctx = npd(scope)
            self.assertEqual(ctx.permissions["vendors"], "edit")
            require_entity(ctx, "vendors")
            require(ctx, *VENDOR_EDIT_SCOPES)
            authorize(ctx, "vendors")
            for method in ("GET", "POST"):
                enforce_route(ctx, "/api/inline-masters/vendors/1", method)
            for entity in ("materials", "prices"):
                with self.assertRaises(HTTPException):
                    require_entity(ctx, entity)

    def test_packaging_manager_still_only_reads_vendors(self):
        ctx = AccessContext(2, "reviewer", frozenset({"PackagingManager"}), permissions=merge_permissions({"PackagingManager"}, []))
        require_entity(ctx, "vendors")
        with self.assertRaises(HTTPException):
            require(ctx, *VENDOR_EDIT_SCOPES)

    def test_sql_allows_vendor_actions_for_npd_only(self):
        with get_raw_cursor() as cur:
            cur.execute("BEGIN TRANSACTION")
            try:
                name = "qa.npd." + uuid4().hex[:8]
                user = cur.execute("INSERT dbo.Users(UserName,IsActive) OUTPUT INSERTED.ID VALUES(?,1)", name).fetchval()
                cur.execute("INSERT dbo.UserAccess(UserID,Scope) VALUES(?,N'NPD')", user)
                for action in ("VendorRead", "VendorMaintain"):
                    cur.execute("DECLARE @A INT; EXEC dbo.usp_Packaging_Authorize ?,?,@A OUTPUT", name, action)
                for action in ("Maintain", "MasterRead"):
                    with self.assertRaises(pyodbc.Error):
                        cur.execute("DECLARE @A INT; EXEC dbo.usp_Packaging_Authorize ?,?,@A OUTPUT", name, action)
                    cur.execute("IF @@TRANCOUNT=0 BEGIN TRANSACTION")
                definition = cur.execute("SELECT definition FROM sys.sql_modules WHERE object_id=OBJECT_ID('dbo.usp_Vendor_BatchV2')").fetchval()
                self.assertIn("'VendorMaintain'", definition)
            finally:
                cur.execute("IF @@TRANCOUNT>0 ROLLBACK")


if __name__ == "__main__":
    unittest.main()
