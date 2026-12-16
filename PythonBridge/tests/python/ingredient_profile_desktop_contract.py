"""Ingredient profile and Local Update workbook against the desktop test DB (migrations 167-179). Every write rolls back."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "core"))
import ingredient_excel
import npd_api as api
import npd_master_excel
import packaging_master_excel_api as shared
from auth import AccessContext
from db import engine, reuse_transaction
from fastapi import HTTPException


class Desktop(unittest.TestCase):
    def setUp(self):
        self.connection = engine.raw_connection()
        self.cur = self.connection.cursor()
        assert self.cur.execute("SELECT DB_NAME()").fetchval() == "test", "Desktop integration is restricted to test."
        self.cur.execute("BEGIN TRANSACTION")
        self.context = reuse_transaction(self.connection)
        self.context.__enter__()
        user = self.cur.execute(
            "SELECT TOP(1) u.ID,u.UserName FROM dbo.Users u JOIN dbo.UserAccess a ON a.UserID=u.ID WHERE a.Scope='Admin' AND u.IsActive=1 ORDER BY u.ID"
        ).fetchone()
        self.admin = AccessContext(user[0], user[1], frozenset({"Admin"}))
        self.unit = self.cur.execute("SELECT ID FROM dbo.UoM WHERE UoMCode='KG'").fetchval()
        self.vendor = self.cur.execute("INSERT dbo.Vendor(VendorName,Status,CreatedBy) OUTPUT INSERTED.ID VALUES('QA coded vendor','Active',?)", user[0]).fetchval()
        self.cur.execute("INSERT dbo.IngredientSupplier(VendorID,SupplierCode) VALUES(?,'QAV')", self.vendor)
        self.coded = dict(SupplierID=self.vendor)

    def test_active_ingredient_needs_a_vendor_with_npd_code(self):
        import packaging_api

        def attempt(message, work):
            # A rejected save rolls everything back, so each case starts its own transaction.
            with self.assertRaisesRegex(HTTPException, message):
                work()
            self.cur.execute("IF @@TRANCOUNT=0 BEGIN TRANSACTION")

        body = dict(Description="QA needs vendor", BaseUoMID=self.unit)
        blocked = api.ingredient_save(api.Ingredient(**body, Status="Block"), self.admin)["row"]
        self.assertEqual(blocked["Status"], "Block")
        attempt("Vendor is required", lambda: api.ingredient_save(api.Ingredient(**body, ID=blocked["ID"], RowVersion=blocked["RowVersion"]), self.admin))
        vendor = lambda **row: packaging_api.vendor_save(packaging_api.VendorBatch(rows=[dict(RowNum=1, **row)]), self.admin)["results"][0]
        plain = vendor(Command="C", VendorName="QA plain vendor")["NewID"]
        attempt("NPD Code of vendor QA plain vendor", lambda: api.ingredient_save(api.Ingredient(**body, Profile=dict(SupplierID=plain)), self.admin))
        # Vendors maintains the same code. Omitted keeps it; clearing is refused while an active ingredient uses it.
        saved = vendor(Command="C", VendorName="QA plain vendor", NPDCode="qan")
        row = api.ingredient_save(api.Ingredient(**body, Profile=dict(GroupCode="FLV", IngredientNo=999902, SupplierID=saved["NewID"])), self.admin)
        self.assertEqual(row["profile"]["InternalCode"], "RM.FLV-999902-QAN")
        edit = dict(Command="U", ID=saved["NewID"], VendorName="QA plain vendor")
        saved = vendor(**edit, RowVersion=saved["NewRowVersion"])
        # Through Excel Local Update as well.
        change = dict(row=3, command="U", id=edit["ID"], version=saved["NewRowVersion"], changes={"NPDCode": 12.0})
        excel = shared.save("vendors", shared.Batch(template_version="master-6", rows=[change]), self.admin)["results"][0]
        self.assertEqual(excel["Status"], "OK", excel)
        self.assertEqual(api.ingredient_read(row["row"]["ID"], self.admin)["profile"]["InternalCode"], "RM.FLV-999902-12")
        with self.assertRaisesRegex(HTTPException, "used by active ingredient QA needs vendor"):
            vendor(**edit, RowVersion=excel["NewRowVersion"], NPDCode=None)

    def tearDown(self):
        self.cur.execute("IF @@TRANCOUNT>0 ROLLBACK TRANSACTION")
        self.context.__exit__(None, None, None)
        self.cur.close()
        self.connection.close()

    def test_npd_editor_adds_suppliers(self):
        """NPD owns this master: display-only Vendors access is enough to add a supplier from it."""
        npd = AccessContext(self.admin.user_id, self.admin.username, frozenset({"NPD"}), permissions={"ingredients": "edit", "vendors": "display"})
        self.admin = npd
        body = dict(Description="QA new supplier", BaseUoMID=self.unit)
        row = api.ingredient_save(api.Ingredient(**body, Profile=dict(NewSupplierName="QA Trader", SupplierCode="QAT")), npd)["row"]
        saved = api.ingredient_read(row["ID"], npd)["profile"]
        self.assertEqual((saved["SupplierName"], saved["SupplierCode"]), ("QA Trader", "QAT"))
        with self.assertRaisesRegex(HTTPException, "already exists"):
            api.ingredient_save(api.Ingredient(**{**body, "Description": "QA second"}, Profile=dict(NewSupplierName="QA Trader")), npd)

    def test_profile_save_rules_and_versions(self):
        body = dict(Description="QA profile ingredient", BaseUoMID=self.unit)
        vendor = self.cur.execute("SELECT TOP(1) ID FROM dbo.Vendor WHERE Status='Active' ORDER BY ID").fetchval()
        row = api.ingredient_save(api.Ingredient(**body, Profile=self.coded), self.admin)["row"]
        # A new ingredient always gets the next No.
        created = api.ingredient_read(row["ID"], self.admin)["profile"]
        self.assertEqual(created["IngredientNo"], self.cur.execute("SELECT MAX(IngredientNo) FROM dbo.NPDIngredientProfile").fetchval())
        self.cur.execute("SAVE TRANSACTION Before")
        profile = dict(GroupCode="SSN", SupplierID=vendor, SupplierCode="qa1", IngredientNo=999901, RowVersion=created["RowVersion"])
        saved = api.ingredient_save(api.Ingredient(**body, ID=row["ID"], RowVersion=row["RowVersion"], Profile=profile), self.admin)["row"]
        # A profile-only edit keeps the version captured by Recipe Sheets.
        self.assertEqual(saved["RowVersion"], row["RowVersion"])
        current = api.ingredient_read(row["ID"], self.admin)["profile"]
        self.assertEqual(current["InternalCode"], "RM.SSN-999901-QA1")
        # An ordinary save (Excel Local Update) leaves the profile alone.
        api.ingredient_save(api.Ingredient(**{**body, "Origin": "Vietnam"}, ID=row["ID"], RowVersion=row["RowVersion"]), self.admin)
        self.assertEqual(api.ingredient_read(row["ID"], self.admin)["profile"]["RowVersion"], current["RowVersion"])

    def found(self, **filters):
        # Called directly, unset Query() defaults are not plain values.
        values = dict(page=1, page_size=25, search="", status="", group="", qualification="", allergen="", certificate="", sort="[]")
        return api.ingredients(**{**values, **filters}, ctx=self.admin)["rows"]

    def excel(self, *rows):
        return npd_master_excel.save("ingredients", shared.Batch(template_version="master-6", rows=list(rows)), self.admin)["results"]

    def excel_page(self, search):
        view = shared.View(layout=dict(columns=["Description"], filters=["search"], values={"search": search}, sort=[]))
        return npd_master_excel.page_data("ingredients", view, self.admin)["rows"]

    def test_local_update_workbook_profile(self):
        new = dict(BaseUoM="KG", GroupName="Flavoring", NewSupplierName="QA Excel Trader", SupplierCode="qax")
        first, second = self.excel(
            dict(row=3, command="C", changes={**new, "Description": "QA Excel 1", "Allergens": "Milk, SO2 (Max 30 ppm)", "NinjaSAPCode": "2999", "IngredientNo": "0007"}),
            dict(row=4, command="C", changes={**new, "Description": "QA Excel 2", "Composition": "A\r\nB"}),
        )
        self.assertEqual((first["Status"], second["Status"]), ("OK", "OK"), (first, second))
        self.assertEqual(first["Message"], "Created. Internal code RM.FLV-0007-QAX")
        self.assertRegex(second["Message"], r"^Created\. Internal code RM\.FLV-\d{4,}-QAX$")
        self.assertEqual(len(self.found(search="FLV-0007-QAX")), 1)
        one, two = sorted(self.excel_page("QA Excel"), key=lambda r: r["Description"])
        self.assertEqual((one["RowVersion"], two["RowVersion"]), (first["NewRowVersion"], second["NewRowVersion"]))
        self.assertEqual((one["SupplierName"], one["SupplierCode"], one["Allergens"], one["NinjaSAPCode"]), ("QA Excel Trader", "QAX", "Milk, SO2 > 10ppm (Max 30 ppm)", "2999"))
        self.assertEqual((two["SupplierName"], two["Composition"]), ("QA Excel Trader", "A\nB"))
        self.assertEqual((one["InternalCode"], one["IngredientNo"], two["InternalCode"]), ("RM.FLV-0007-QAX", 7, second["Message"].split()[-1]))
        # The displayed allergen text is accepted back, and a profile edit keeps the ingredient version.
        edit = dict(row=3, command="U", id=one["ID"], version=one["RowVersion"], changes={"Allergens": one["Allergens"] + ", Egg", "GMO": "N"})
        saved = self.excel(edit)[0]
        self.assertEqual((saved["Status"], saved["NewRowVersion"].split(":")[0]), ("OK", one["RowVersion"].split(":")[0]))
        self.assertIn("conflict", self.excel(edit)[0]["Message"])
        kept = api.ingredient_read(one["ID"], self.admin)["profile"]
        self.assertEqual(({a["AllergenKey"]: a["Detail"] for a in kept["Allergens"]}, kept["GroupCode"], kept["GMO"]), ({"Egg": None, "Milk": None, "SO2": "Max 30 ppm"}, "FLV", "N"))
        # An ingredient-only edit keeps the profile version.
        master = self.excel({**edit, "version": saved["NewRowVersion"], "changes": {"Origin": "Vietnam"}})[0]
        self.assertEqual(master["NewRowVersion"].split(":")[1], saved["NewRowVersion"].split(":")[1])
        self.assertEqual(self.excel_page("QA Excel 1")[0]["RowVersion"], master["NewRowVersion"])

    def test_certificates_documents_and_markets(self):
        day = lambda n: self.cur.execute("SELECT CONVERT(CHAR(10),DATEADD(DAY,?,DATEADD(HOUR,7,SYSUTCDATETIME())),23)", n).fetchval()
        certificates = [
            dict(CertType="BRC", ExpiryDate=day(-1)),
            dict(CertType="Halal", ExpiryDate=day(0), Agency="MUIS"),
            dict(CertType="FSSC22000", ExpiryDate=day(61)),
            dict(CertType="Kosher", CertStatus="Asking suppliers", ExpiryDate=day(-9)),
            dict(CertType="SQF"),
        ]
        profile = dict(**self.coded, Certificates=certificates, Documents=[dict(DocKey="Spec", Received="Yes"), dict(DocKey="GMO"), dict(DocKey="ETO", Comments="Hi\u1ec1n")], MarketNotComply="ID [email]")
        row = api.ingredient_save(api.Ingredient(Description="QA certificates", BaseUoMID=self.unit, Profile=profile), self.admin)["row"]
        shown = self.excel_page("QA certificates")[0]
        self.assertEqual(shown["Certificates"], "Expired: BRC; Expiring soon: Halal; Valid: FSSC 22000")
        self.assertEqual((shown["BRCExpiryDate"], shown["HalalAgency"], shown["DocSpec"], shown["MarketNotComply"]), (day(-1), "MUIS", "Yes", "ID [email]"))
        self.assertEqual((shown.get("DocETO"), shown["DocETOComments"]), (None, "Hi\u1ec1n"))
        for state, count in (("Expired", 1), ("Expiring soon", 1), ("Valid", 1), ("None", 0), ("Other", 0)):
            self.assertEqual(len(self.found(search="QA certificates", certificate=state)), count, state)
        # The recipe views read several ingredients at once.
        other = api.ingredient_save(api.Ingredient(Description="QA second", BaseUoMID=self.unit, Profile=self.coded), self.admin)["row"]["ID"]
        read = api.ingredient_profiles([row["ID"], other, row["ID"]], self.admin)
        self.assertEqual([r["ID"] for r in read["rows"]], [row["ID"], other])
        self.assertEqual((read["rows"][0]["profile"], len(read["options"]["certificates"])), (api.ingredient_read(row["ID"], self.admin)["profile"], 12))
        with self.assertRaises(HTTPException):
            api.ingredient_profiles([other], AccessContext(0, "x", frozenset(), permissions={"recipe-sheets": "edit"}))
        edit = dict(row=3, command="U", id=row["ID"], version=shown["RowVersion"], changes={"BRCExpiryDate": day(90), "DocSpec": None, "DocETOComments": None})
        self.assertEqual(self.excel(edit)[0]["Status"], "OK")
        saved = api.ingredient_read(row["ID"], self.admin)["profile"]
        self.assertEqual(({c["CertType"] for c in saved["Certificates"]}, saved["Documents"]), ({"BRC", "Halal", "FSSC22000", "Kosher"}, []))
        self.assertEqual(self.excel_page("QA certificates")[0]["Certificates"], "Expiring soon: Halal; Valid: BRC, FSSC 22000")

    def test_local_update_protects_long_text(self):
        long = dict(**self.coded, ApplicationNote="\u1ea1" * 6000, Composition="kept")
        row = api.ingredient_save(api.Ingredient(Description="QA long text", BaseUoMID=self.unit, Profile=long), self.admin)["row"]
        shown = self.excel_page("QA long text")[0]
        self.assertEqual((shown["ApplicationNote"], shown["Composition"]), (ingredient_excel.TOO_LONG, "kept"))
        edit = dict(row=3, command="U", id=row["ID"], version=shown["RowVersion"])
        self.assertIn("Edit it in the workbench", self.excel({**edit, "changes": {"ApplicationNote": "x"}})[0]["Message"])
        self.assertEqual(self.excel({**edit, "changes": {"GMO": "Y"}})[0]["Status"], "OK")
        self.assertEqual(api.ingredient_read(row["ID"], self.admin)["profile"]["ApplicationNote"], long["ApplicationNote"])

    def test_stale_profile_and_duplicate_no_are_rejected(self):
        # A rejected save rolls the fixture back, so each case prepares its own records.
        body = dict(Description="QA profile ingredient", BaseUoMID=self.unit)
        row = api.ingredient_save(api.Ingredient(**body, Profile=dict(**self.coded, IngredientNo=999903)), self.admin)["row"]
        with self.assertRaises(HTTPException) as caught:
            api.ingredient_save(api.Ingredient(**body, ID=row["ID"], RowVersion=row["RowVersion"], Profile={}), self.admin)
        self.assertEqual(caught.exception.status_code, 409)
        self.cur.execute("IF @@TRANCOUNT=0 BEGIN TRANSACTION")
        self.coded["SupplierID"] = self.cur.execute("SELECT TOP(1) VendorID FROM dbo.IngredientSupplier").fetchval()
        api.ingredient_save(api.Ingredient(**body, Profile=dict(**self.coded, IngredientNo=999903)), self.admin)
        with self.assertRaises(HTTPException) as caught:
            api.ingredient_save(api.Ingredient(**{**body, "Description": "QA other"}, Profile=dict(**self.coded, IngredientNo=999903)), self.admin)
        self.assertIn("already used by QA profile ingredient", caught.exception.detail)

    def test_form_rules(self):
        body = dict(Description="QA form rules", BaseUoMID=self.unit)
        save = lambda profile, **more: api.ingredient_save(api.Ingredient(**body, **more, Profile=dict(**self.coded, **profile)), self.admin)
        saved = save(dict(PalmOil="N", ShelfLife="12 months; sealed", Factories=[dict(Factory="Ninja", SAPCode="299900000009")]))
        self.assertEqual((saved["profile"]["Hydrogenation"], saved["profile"]["ShelfLife"]), ("Not applicable", "12 months; sealed"))
        # SAP codes are per factory, and the search finds them.
        self.assertEqual([r["ID"] for r in self.found(search="299900000009")], [saved["row"]["ID"]])
        self.assertNotIn("SAP", self.found(search="QA form rules")[0]["Missing"])
        # A qualification that is no longer offered stays on its record until it is changed.
        identity = saved["row"]["ID"]
        self.cur.execute("UPDATE dbo.NPDIngredientProfile SET Qualification='Reserve' WHERE IngredientID=?", identity)
        versions = lambda: dict(ID=identity, RowVersion=saved["row"]["RowVersion"])
        current = lambda: api.ingredient_read(identity, self.admin)["profile"]
        kept = save(dict(RowVersion=current()["RowVersion"], Qualification="Reserve", PalmOil="Y", Hydrogenation="Not recorded"), **versions())
        self.assertEqual((kept["profile"]["Qualification"], kept["profile"]["Hydrogenation"]), ("Reserve", "Not recorded"))
        save(dict(RowVersion=current()["RowVersion"], Qualification="Official"), **versions())
        with self.assertRaisesRegex(HTTPException, "Official or Obsolete"):
            save(dict(RowVersion=current()["RowVersion"], Qualification="Testing"), **versions())

    def test_unique_by_description_and_vendor(self):
        import recipe_code_excel as upload
        from contextlib import contextmanager
        from types import SimpleNamespace as Edit
        from unittest import mock

        @contextmanager
        def savepoint(ctx, item_id=None):
            """A refused save goes back to its start instead of ending the test's transaction."""
            self.cur.execute("SAVE TRANSACTION Refused")
            try:
                yield self.cur
            except Exception as exc:
                self.cur.execute("ROLLBACK TRANSACTION Refused")
                raise HTTPException(422, str(exc)) if isinstance(exc, ValueError) else exc

        patcher = mock.patch.object(api, "transaction", savepoint)
        patcher.start()
        self.addCleanup(patcher.stop)
        a, b = self.vendor, self.cur.execute("INSERT dbo.Vendor(VendorName,Status,CreatedBy) OUTPUT INSERTED.ID VALUES('QA vendor B','Active',?)", self.admin.user_id).fetchval()
        self.cur.execute("INSERT dbo.IngredientSupplier(VendorID,SupplierCode) VALUES(?,'QAB')", b)

        def save(description, vendor, identity=None, status="Active"):
            profile, versions = dict(SupplierID=vendor, GroupCode="FLV"), {}
            if identity:
                saved = api.ingredient_read(identity, self.admin)
                versions = dict(ID=identity, RowVersion=saved["row"]["RowVersion"])
                profile["RowVersion"] = saved["profile"]["RowVersion"]
            return api.ingredient_save(api.Ingredient(Description=description, BaseUoMID=self.unit, Status=status, Profile=profile, **versions), self.admin)["row"]["ID"]

        label = lambda identity: next(i for i in api.lookups(self.admin)["ingredients"] if i["ID"] == identity)["Label"]
        first = save("QA unique name", a)
        self.assertEqual(label(first), "QA unique name")
        second = save("qa unique NAME", b)
        self.assertEqual((label(first), label(second)), ("QA unique name (QA coded vendor)", "qa unique NAME (QA vendor B)"))
        taken = "from vendor QA coded vendor already exists"
        with self.assertRaisesRegex(HTTPException, taken):
            save(" qa UNIQUE name ", a)
        with self.assertRaisesRegex(HTTPException, taken):
            save("QA unique name", a, second)
        # Description and vendor change in one save, whichever half exists already.
        self.assertEqual(save("QA unique name", a, first), first)
        other = save("QA other", a)
        with self.assertRaisesRegex(HTTPException, taken):
            save("QA unique name", a, other)
        save("QA third", b, second)
        self.assertEqual(save("QA unique name", b, other), other)
        self.assertEqual(save("QA third", a, other), other)
        self.assertEqual(save("QA unique name", b, second), second)
        # One ingredient without a vendor for each description.
        save("QA unique name", None, status="Block")
        with self.assertRaisesRegex(HTTPException, "without a vendor already exists"):
            save("QA unique name", None, status="Block")

        # Excel: the name with its vendor, the Internal code, or the description with the Vendor column.
        excel = npd_master_excel
        found = lambda name, vendor=None: excel.priced_ingredient(self.cur, Edit(changes={"IngredientCode": name}), {}, {"IngredientCode": name, "VendorName": vendor})
        self.assertEqual(found("QA unique name (QA vendor B)"), second)
        self.assertEqual(found(api.ingredient_read(second, self.admin)["profile"]["InternalCode"]), second)
        self.assertEqual(found("QA unique name", "qa CODED vendor"), first)
        with self.assertRaisesRegex(ValueError, "Several vendors supply"):
            found("QA unique name")
        unchanged = excel.priced_ingredient(self.cur, Edit(changes={}), {"IngredientID": first}, {"IngredientCode": "QA unique name"})
        self.assertEqual(unchanged, first)
        self.assertIn("QA unique name (QA coded vendor)", excel.dropdowns(self.cur, "ingredient-prices")["IngredientCode"])
        choices = upload.masters(self.cur)["Ingredient"]
        self.assertEqual([r["ID"] for r in choices["qa unique name (qa vendor b)"]], [second])
        self.assertEqual({r["ID"] for r in choices["qa unique name"]}, {first, second})

    def test_database_refuses_a_second_description_and_vendor(self):
        body = dict(Description="QA unique name", BaseUoMID=self.unit)
        row = api.ingredient_save(api.Ingredient(**body, Profile=self.coded), self.admin)["row"]
        vendor = self.cur.execute("SELECT SupplierID FROM dbo.NPDIngredientProfile WHERE IngredientID=?", row["ID"]).fetchval()
        copy = self.cur.execute("INSERT dbo.NPDIngredient(Description,Origin,GradeNature,BaseUoMID,Status,CreatedBy) OUTPUT INSERTED.ID VALUES('qa unique name','','',?,'Block',?)", self.unit, self.admin.user_id).fetchval()
        # Last: the refusal can end the transaction.
        with self.assertRaisesRegex(Exception, "UX_IngredientDescriptionVendor"):
            self.cur.execute("INSERT dbo.NPDIngredientProfile(IngredientID,SupplierID,UpdatedBy) VALUES(?,?,?)", copy, vendor, self.admin.user_id)


if __name__ == "__main__":
    unittest.main()
