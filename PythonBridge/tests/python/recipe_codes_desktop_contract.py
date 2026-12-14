"""Recipe Codes (migrations 169-171, 174) against the desktop test DB. Every write rolls back."""

import sys
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent))
import npd_desktop_contract as base
import npd_masters_api as masters
import recipe_codes
from fastapi import HTTPException
from npd_recipes import raw_grades

api = base.api


@contextmanager
def savepoint(ctx, item_id=None):
    """api.transaction without its full rollback: a refused call must not end the fixture's transaction, or later writes would be committed."""
    with api.get_raw_cursor() as cur:
        assert cur.execute("SELECT @@TRANCOUNT").fetchval(), "The fixture transaction has ended."
        cur.execute("SAVE TRANSACTION Refused")
        try:
            yield cur
        except Exception as exc:
            cur.execute("ROLLBACK TRANSACTION Refused")
            if isinstance(exc, ValueError):
                raise HTTPException(422, str(exc)) from exc
            raise


class RecipeCodes(unittest.TestCase):
    tearDown, setup_recipe = base.Desktop.tearDown, base.Desktop.setup_recipe
    row, accept_sheet = base.Desktop.row, base.Desktop.accept_sheet

    def setUp(self):
        for module in (api, masters):
            patcher = mock.patch.object(module, "transaction", savepoint)
            patcher.start()
            self.addCleanup(patcher.stop)
        base.Desktop.setUp(self)

    def category(self, code):
        return self.cur.execute("SELECT ID FROM dbo.RecipeCategory WHERE CategoryCode=?", code).fetchval()

    def other(self, revision):
        """Another sheet, standing in for another product's request."""
        identity = self.cur.execute(
            "INSERT dbo.NPDRecipeSheet(CreationKey,RequestItemID,Revision,LinesJSON,CreatedBy,SeasoningLossPct) OUTPUT INSERTED.ID VALUES(NEWID(),?,?,'[]',?,0)",
            self.item["ID"],
            revision,
            self.admin.user_id,
        ).fetchval()
        return identity

    def assign(self, identity, category, description, content, official=False):
        match = recipe_codes.assign(self.cur, api.sheet_row(self.cur, identity), self.category(category), description, content * 64, self.admin, official)
        return api.sheet_row(self.cur, identity)["RecipeCode"], match and match["RecipeCode"]

    def approve(self, identity):
        self.cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus='Approved',ApprovedAt=SYSUTCDATETIME(),CodeStatus='Approved',CodeApprovedAt=SYSUTCDATETIME() WHERE ID=?", identity)

    def test_numbers_versions_reuse_and_duplicates(self):
        self.setup_recipe()
        name = str(uuid4())
        start = self.cur.execute("SELECT COALESCE(MAX(RecipeNo),0) FROM dbo.NPDRecipe WHERE CategoryID=?", self.category("6")).fetchval()
        code = lambda number, version: f"6{start + number:04d}.{version:02d}"
        a, b, c = self.other(50), self.other(51), self.other(52)
        self.assertTrue(api.sheet_row(self.cur, a)["SheetNumber"].startswith("RCP-"))
        self.assertEqual(self.assign(a, "6", name, "a"), (code(1, 1), None))
        # Correcting the description or the content of an unshared draft keeps its code.
        self.assertEqual(self.assign(a, "6", name + " x", "b"), (code(1, 1), None))
        self.approve(a)
        # Same recipe elsewhere: same code and version while the content is equal, otherwise the next version.
        self.assertEqual(self.assign(b, "6", (name + " X").upper(), "b", True), (code(1, 1), None))
        self.assertEqual(self.assign(b, "6", name + " x", "c"), (code(1, 2), None))
        self.assertEqual(self.assign(b, "6", name + " x", "d"), (code(1, 2), None))
        # Another description gets another number; equal official content is reported, then refused.
        self.assertEqual(self.assign(c, "6", name + " y", "b"), (code(2, 1), code(1, 1)))
        with self.assertRaisesRegex(HTTPException, "official Recipe Code " + code(1, 1)):
            self.assign(c, "6", name + " y", "b", True)
        # Moving to the existing recipe resolves it and releases the unused number.
        self.assertEqual(self.assign(c, "6", name + " x", "b", True), (code(1, 1), None))
        self.assertIsNone(recipe_codes.find(self.cur, self.category("6"), name + " y"))
        # A draft with equal content is reported but is not official, so it does not block.
        self.cur.execute("UPDATE dbo.NPDRecipeSheet SET LinesJSON='[{\"Kind\":\"Seasoning\"}]' WHERE ID=?", b)
        self.assertEqual(self.assign(c, "6", name + " z", "d", True), (code(2, 1), code(1, 2)))
        for category, description in (("6", ""), ("none", name)):
            with self.assertRaisesRegex(ValueError, "Choose a Category"):
                self.assign(c, category, description, "a")

    def test_workflow_assigns_code_and_blocks_duplicate_submission(self):
        self.setup_recipe()
        number = self.sheet["RecipeCode"]
        self.assertRegex(number, r"^1\d{4}\.01$")
        row = api.sheet_row(self.cur, self.sheet["ID"])
        body = dict(RowVersion=row["RowVersion"], Status="Price Ready", Lines=[base.RecipeLine(**r) for r in self.saved["lines"]])
        twin = self.other(50)
        self.cur.execute(
            "UPDATE dbo.NPDRecipeSheet SET RecipeSignature=? WHERE ID=?", row["RecipeSignature"], twin
        )
        recipe = self.cur.execute("INSERT dbo.NPDRecipe(CategoryID,RecipeNo,Description,CreatedBy) OUTPUT INSERTED.ID VALUES(?,9999,?,?)", self.category("5"), str(uuid4()), self.admin.user_id).fetchval()
        self.cur.execute("UPDATE dbo.NPDRecipeSheet SET RecipeID=?,RecipeVersion=1,RecipeCode='59999.01' WHERE ID=?", recipe, twin)
        self.approve(twin)
        self.assertEqual(api.sheet_preview(row["ID"], api.SheetSave(**body), self.admin)["duplicate"]["RecipeCode"], "59999.01")
        saved = api.sheet_save(row["ID"], api.SheetSave(**body), self.admin)
        self.assertEqual((saved["row"]["RecipeCode"], saved["duplicate"]["RecipeCode"]), (number, "59999.01"))
        self.assertEqual(api.sheet_read(row["ID"], self.admin)["duplicate"]["RecipeCode"], "59999.01")
        with self.assertRaisesRegex(HTTPException, "official Recipe Code 59999.01"):
            self.code(saved["row"], "Submit")

    def recipe(self, *grades, **more):
        body = dict(RecipeCategoryID=self.category("6"), NPDDescription="QA manual " + str(uuid4()), RawGradeIDs=list(grades))
        return api.recipe_create(api.NewRecipe(CreationKey=uuid4(), **{**body, **more}), self.admin)["row"]

    def save(self, row, seasoning=5, status="Draft", grades=None, **more):
        """One nut level with the fixture ingredient at 10% loss."""
        nuts = grades or [g["GradePath"] for g in raw_grades(row["GradeSnapshot"])]
        ingredient = dict(IngredientID=self.ingredient["ID"], RatioPct=seasoning, LossPct=10)
        details = dict(Nuts=[dict(GradePath=p, BlendRatioPct=s, Levels=[dict(BaseRatioPct=100 - seasoning, Ingredients=[ingredient])]) for p, s in zip(nuts, recipe_codes.shares(len(nuts)))])
        lines = [base.RecipeLine(Kind="Raw", GradePath=p) for p in nuts]
        return api.sheet_save(row["ID"], api.SheetSave(RowVersion=row["RowVersion"], Status=status, Lines=lines, RecipeDetails=details, **more), self.admin)

    def review(self, row, action):
        return api.sheet_review(row["ID"], api.Review(RowVersion=row["RowVersion"], Action=action), self.admin)["row"]

    def code(self, row, action, ctx=None, **more):
        return api.code_review(row["ID"], api.CodeReview(RowVersion=row["RowVersion"], Action=action, **more), ctx or self.admin)["row"]

    def grade(self, parent=None, status="Active"):
        return self.cur.execute(
            "INSERT dbo.RawGrade(GradeName,Status,ParentGradeID,FinalGrade,CreatedBy) OUTPUT INSERTED.ID VALUES(?,?,?,0,?)", "QA " + str(uuid4()), status, parent, self.admin.user_id
        ).fetchval()

    def reuse(self, row, identity):
        return api.sheet_reuse(row["ID"], api.ReuseSheet(RowVersion=row["RowVersion"], ReuseSheetID=identity), self.admin)["row"]

    def official(self, row):
        """Approved without going through its review."""
        self.approve(row["ID"])
        return api.sheet_row(self.cur, row["ID"])

    def test_recipe_without_request_has_no_prices(self):
        self.setup_recipe()
        nut, other = self.grade(), self.grade()
        row = self.recipe(nut)
        self.assertRegex(row["RecipeCode"], r"^6\d{4}\.01$")
        self.assertEqual((row["RequestNumber"], row["PIC"], row["GradeSnapshot"].count('"ParentID"')), (None, self.admin.username, 1))
        # Another empty draft of the same nut is not a duplicate.
        self.assertIsNone(api.sheet_read(self.recipe(nut)["ID"], self.admin)["duplicate"])
        for status in ("Price Ready", "Final"):
            with self.assertRaisesRegex(HTTPException, "no status or prices"):
                self.save(row, status=status)
        # NPD may change the nuts until it is approved.
        saved = self.save(row, grades=[f"0/{nut}", f"0/{other}"])
        self.assertEqual(len(raw_grades(saved["row"]["GradeSnapshot"])), 2)
        self.assertEqual((saved["calculation"]["Issues"], saved["calculation"]["Warnings"], saved["calculation"]["SeasoningUSDPerKg"]), ([], [], None))
        twin = self.save(self.recipe(nut, other))
        self.assertEqual((twin["duplicate"]["RecipeCode"], twin["duplicate"]["Official"]), (row["RecipeCode"], False))
        for action in ("Submit", "Approve", "Return"):
            with self.assertRaisesRegex(HTTPException, "in its Recipe Code"):
                self.review(saved["row"], action)
        self.official(saved["row"])
        self.assertIn(row["ID"], [r["ID"] for r in api.code_list(1, 25, row["RecipeCode"], "", "", "", self.admin)["rows"]])
        # A new version starts as a copy, and gets its own number once it differs.
        version = self.recipe(SourceSheetID=row["ID"])
        self.assertEqual(version["RecipeCode"], row["RecipeCode"])
        same = self.save(version, grades=[f"0/{nut}", f"0/{other}"])
        self.assertTrue(same["duplicate"]["SameRecipe"])
        changed = self.save(same["row"], 6)
        self.assertEqual(changed["row"]["RecipeCode"], row["RecipeCode"][:-2] + "02")
        for grades in ((), (nut, nut), (self.grade(status="Block"),)):
            with self.assertRaises(HTTPException):
                self.recipe(*grades)

    def test_number_can_be_typed(self):
        self.setup_recipe()
        category = self.category("6")
        start = recipe_codes.next_number(self.cur, category)
        nuts = list(recipe_codes.grades(self.item["GradeSnapshot"]).values())
        row = self.recipe(*nuts, RecipeNo=start + 5)
        self.assertEqual(row["RecipeCode"], f"6{start + 5:04d}.01")
        # Left alone, the next recipe continues after the highest number.
        other = self.recipe(*nuts)
        self.assertEqual(other["RecipeCode"], f"6{start + 6:04d}.01")
        with self.assertRaisesRegex(HTTPException, "already used by " + row["NPDDescription"]):
            self.recipe(*nuts, RecipeNo=start + 5)
        # Renumbering moves the Recipe Sheet that selected it; saving again without a number keeps it.
        sheet = self.reuse(api.sheet_row(self.cur, self.sheet["ID"]), self.save(row)["row"]["ID"])
        row = self.save(api.sheet_row(self.cur, row["ID"]), RecipeNo=start)["row"]
        self.assertEqual((row["RecipeCode"], api.sheet_row(self.cur, sheet["ID"])["RecipeCode"]), (f"6{start:04d}.01",) * 2)
        row = self.save(row, 6)["row"]
        self.assertEqual(row["RecipeCode"], f"6{start:04d}.01")
        with self.assertRaisesRegex(HTTPException, "already used by " + other["NPDDescription"]):
            self.save(row, RecipeNo=start + 6)
        with self.assertRaisesRegex(HTTPException, "locked"):
            self.save(api.sheet_row(self.cur, sheet["ID"]), 6, "Price Ready", RecipeNo=start + 7)
        # The preview says which number a save gives, or why not.
        lines = [base.RecipeLine(**l) for l in base.obj(row["LinesJSON"], [])]
        preview = lambda **more: api.sheet_preview(row["ID"], api.SheetSave(RowVersion=row["RowVersion"], Lines=lines, **more), self.admin)["number"]
        self.assertEqual((preview(), preview(RecipeNo=start + 9)), ({"RecipeNo": start}, {"RecipeNo": start + 9}))
        self.assertIn("already used", preview(RecipeNo=start + 6)["Error"])
        # An approved recipe keeps its number: its versions share it.
        self.official(row)
        version = self.recipe(SourceSheetID=row["ID"])
        with self.assertRaisesRegex(HTTPException, "versions share that number"):
            self.save(version, 7, RecipeNo=start + 9)
        self.assertEqual(self.save(version, 7, RecipeNo=start)["row"]["RecipeCode"], f"6{start:04d}.02")
        # 9999 typed by hand does not use up the Category.
        self.recipe(*nuts, RecipeNo=9999)
        self.assertLess(recipe_codes.next_number(self.cur, category), 9999)

    def test_recipe_code_is_approved_before_its_recipe_sheet(self):
        self.setup_recipe()
        nuts = list(recipe_codes.grades(self.item["GradeSnapshot"]).values())
        code = self.save(self.recipe(*nuts))["row"]
        state = lambda: api.sheet_row(self.cur, code["ID"])
        sheet = lambda: api.sheet_row(self.cur, self.sheet["ID"])
        self.assertIn(code["ID"], [r["ID"] for r in api.sheet_sources(code["RecipeCode"], self.item["ID"], self.admin)["rows"]])
        self.assertNotIn(code["ID"], [r["ID"] for r in api.sheet_sources(code["RecipeCode"], None, self.admin)["rows"]])
        row = self.reuse(sheet(), code["ID"])
        self.assertEqual(([s["ID"] for s in api.sheet_read(code["ID"], self.admin)["sheets"]], api.sheet_read(row["ID"], self.admin)["linkedCode"]["ID"]), ([row["ID"]], code["ID"]))
        row = self.save(row, 5, "Price Ready")["row"]
        # The sheet waits for its Recipe Code, which is reviewed in its own record.
        with self.assertRaisesRegex(HTTPException, "not approved yet"):
            self.review(row, "Submit")
        with self.assertRaisesRegex(HTTPException, "its own record"):
            self.code(row, "Submit")
        npd_only = base.AccessContext(self.admin.user_id, self.admin.username, frozenset({"NPD"}))
        pending = self.code(state(), "Submit", npd_only)
        self.assertEqual((pending["CodeStatus"], pending["ApprovalStatus"], sheet()["CodeStatus"], sheet()["ApprovalStatus"]), ("Pending", "Pending", "Pending", "Draft"))
        with self.assertRaisesRegex(HTTPException, "waiting for approval"):
            self.review(sheet(), "Submit")
        with self.assertRaisesRegex(HTTPException, "waiting for approval"):
            self.save(state(), 6)
        with self.assertRaisesRegex(HTTPException, "manager|edit access"):
            self.code(state(), "Approve", npd_only)
        with self.assertRaisesRegex(HTTPException, "reason"):
            self.code(state(), "Return")
        self.code(state(), "Return", Comment="Less salt")
        self.assertEqual((state()["CodeStatus"], state()["CodeComment"], sheet()["CodeComment"]), ("Returned", "Less salt", "Less salt"))
        # Changing the code changes the sheet, which keeps its prices, number and link.
        note = self.cur.execute("UPDATE dbo.NPDRecipeSheet SET LinesJSON=REPLACE(LinesJSON,'\"Note\":\"\"','\"Note\":\"kept\"') WHERE ID=?", row["ID"]).rowcount
        self.assertEqual(note, 1)
        renamed = self.save(state(), 6, RecipeCategoryID=code["RecipeCategoryID"], NPDDescription=code["NPDDescription"] + " x")["row"]
        row = sheet()
        self.assertEqual((renamed["RecipeCode"], row["RecipeCode"], row["NPDDescription"]), (code["RecipeCode"], code["RecipeCode"], renamed["NPDDescription"]))
        self.assertEqual((row["Status"], row["CodeStatus"], row["ReusedSheetID"], '"kept"' in row["LinesJSON"]), ("Draft", "Draft", code["ID"], True))
        with self.assertRaisesRegex(HTTPException, "nut types"):
            self.save(state(), 6, grades=[f"0/{self.grade()}"])
        # Another category moves both and releases the old number.
        moved = self.save(state(), 6, RecipeCategoryID=self.category("5"), NPDDescription=renamed["NPDDescription"])["row"]
        self.assertEqual((moved["RecipeCode"][0], sheet()["RecipeCode"]), ("5", moved["RecipeCode"]))
        self.assertIsNone(recipe_codes.find(self.cur, code["RecipeCategoryID"], renamed["NPDDescription"]))
        self.code(state(), "Submit")
        # The same recipe became official elsewhere meanwhile.
        rival = self.save(self.recipe(*nuts), 6)["row"]
        self.official(rival)
        with self.assertRaisesRegex(HTTPException, "official Recipe Code " + rival["RecipeCode"]):
            self.code(state(), "Approve")
        self.cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus='Draft',CodeStatus='Draft' WHERE ID=?", rival["ID"])
        self.code(state(), "Approve")
        self.assertEqual((state()["ApprovalStatus"], state()["CodeApprovedByName"], sheet()["CodeStatus"]), ("Approved", self.admin.username, "Approved"))
        self.assertIsNone(api.sheet_read(row["ID"], self.admin)["linkedCode"])
        with self.assertRaisesRegex(HTTPException, "locked"):
            self.save(state(), 7)
        # Then the sheet is approved for its prices.
        approved = self.review(self.review(self.save(sheet(), 6, "Price Ready")["row"], "Submit"), "Approve")
        self.assertEqual((approved["SalesReviewStatus"], approved["ApprovalStatus"]), ("Pending", "Approved"))
        (listed,) = api.code_list(1, 25, moved["RecipeCode"], "", "", "", self.admin)["rows"]
        self.assertEqual((listed["ID"], listed["SheetCount"], listed["ApprovalStatus"]), (code["ID"], 1, "Approved"))

    def test_approved_code_of_a_sheet_is_kept_when_the_sheet_changes_it(self):
        self.setup_recipe()
        own = self.code(self.code(self.sheet, "Submit"), "Approve")
        self.assertEqual((own["CodeStatus"], own["ApprovalStatus"]), ("Approved", "Draft"))
        # Prices only: the approval stays.
        own = self.save(own, 5, "Price Ready")["row"]
        self.assertEqual((own["CodeStatus"], own["RecipeCode"]), ("Approved", self.sheet["RecipeCode"]))
        pending = self.review(own, "Submit")
        with self.assertRaisesRegex(HTTPException, "Return the sheet"):
            self.save(pending, 6, "Price Ready")
        own = api.sheet_review(pending["ID"], api.Review(RowVersion=pending["RowVersion"], Action="Return", Comment="Cheaper"), self.admin)["row"]
        self.assertEqual((own["ApprovalStatus"], own["CodeStatus"]), ("Returned", "Approved"))
        # Another recipe is the next version, which needs approval; the approved one stays, without a request.
        changed = self.save(own, 6, "Price Ready")["row"]
        self.assertEqual((changed["RecipeCode"], changed["CodeStatus"]), (own["RecipeCode"][:-2] + "02", "Draft"))
        kept = api.sheet_row(self.cur, self.cur.execute("SELECT ID FROM dbo.NPDRecipeSheet WHERE RecipeCode=?", own["RecipeCode"]).fetchval())
        self.assertEqual((kept["RequestItemID"], kept["CodeStatus"], kept["ApprovalStatus"], kept["RecipeSignature"]), (None, "Approved", "Approved", own["RecipeSignature"]))
        # Going back to the approved recipe needs no second approval.
        back = self.save(changed, 5, "Price Ready")["row"]
        self.assertEqual((back["RecipeCode"], back["CodeStatus"]), (own["RecipeCode"], "Approved"))
        # Submitted content is locked until it is returned; prices are not.
        waiting = self.code(self.save(back, 6, "Price Ready")["row"], "Submit")
        self.assertEqual(self.save(waiting, 6, "Price Ready")["row"]["CodeStatus"], "Pending")
        with self.assertRaisesRegex(HTTPException, "waiting for approval"):
            self.save(api.sheet_row(self.cur, waiting["ID"]), 7, "Price Ready")

    def test_editing_a_selected_code_as_a_new_version_needs_approval(self):
        self.setup_recipe()
        nuts = list(recipe_codes.grades(self.item["GradeSnapshot"]).values())
        code = self.code(self.code(self.save(self.recipe(*nuts))["row"], "Submit"), "Approve")
        row = self.reuse(api.sheet_row(self.cur, self.sheet["ID"]), code["ID"])
        self.assertEqual(row["CodeStatus"], "Approved")
        changed = self.save(self.reuse(row, None), 6, "Price Ready")["row"]
        self.assertEqual((changed["RecipeCode"], changed["CodeStatus"]), (code["RecipeCode"][:-2] + "02", "Draft"))
        self.assertEqual(api.sheet_row(self.cur, code["ID"])["CodeStatus"], "Approved")
        with self.assertRaisesRegex(HTTPException, "not approved yet"):
            self.review(changed, "Submit")

    def test_recipe_code_nuts_are_nut_bases(self):
        base_nut = self.grade()
        under = self.grade(base_nut)
        with self.assertRaisesRegex(ValueError, "nut base"):
            recipe_codes.nut_snapshot(self.cur, [base_nut, under])
        self.assertEqual(len(recipe_codes.nut_snapshot(self.cur, [base_nut])["items"]), 1)
        # A grade already saved on the recipe is kept.
        recipe_codes.nut_snapshot(self.cur, [base_nut, under], [under])

    def test_reused_sheet_can_start_a_new_recipe_code(self):
        self.setup_recipe()
        nuts = list(recipe_codes.grades(self.item["GradeSnapshot"]).values())
        source = self.official(self.save(self.recipe(*nuts))["row"])
        row = self.reuse(api.sheet_row(self.cur, self.sheet["ID"]), source["ID"])
        fresh = api.sheet_reuse(row["ID"], api.ReuseSheet(RowVersion=row["RowVersion"], NewRecipe=True), self.admin)["row"]
        self.assertEqual((fresh["RecipeCode"], fresh["ReusedSheetID"], fresh["ApprovalStatus"]), (None, None, "Draft"))
        self.assertEqual({l["Kind"] for l in base.obj(fresh["LinesJSON"], [])}, {"Raw"})
        saved = self.save(fresh, 6, "Price Ready", RecipeCategoryID=source["RecipeCategoryID"], NPDDescription="QA new " + str(uuid4()))["row"]
        self.assertNotEqual(saved["RecipeCode"][:-3], source["RecipeCode"][:-3])
        self.assertEqual(api.sheet_row(self.cur, source["ID"])["RecipeCode"], source["RecipeCode"])
        # Leaving its own Recipe Code keeps that code, with its recipe and without prices, as a Draft code without a request.
        again = api.sheet_reuse(saved["ID"], api.ReuseSheet(RowVersion=saved["RowVersion"], NewRecipe=True), self.admin)["row"]
        kept = api.sheet_row(self.cur, self.cur.execute("SELECT ID FROM dbo.NPDRecipeSheet WHERE RecipeCode=? AND ID<>?", saved["RecipeCode"], saved["ID"]).fetchval())
        self.assertEqual((again["RecipeCode"], kept["RequestItemID"], kept["ApprovalStatus"], kept["RecipeSignature"]), (None, None, "Draft", saved["RecipeSignature"]))
        self.assertTrue(all(l.get("PriceID") is None and l.get("DirectPricePerKg") is None for l in base.obj(kept["LinesJSON"], [])))
        self.assertIn(kept["ID"], [r["ID"] for r in api.sheet_sources(saved["RecipeCode"], self.item["ID"], self.admin)["rows"]])
        with self.assertRaises(HTTPException):
            api.sheet_reuse(saved["ID"], api.ReuseSheet(RowVersion=saved["RowVersion"], ReuseSheetID=source["ID"], NewRecipe=True), self.admin)

    def test_request_item_reuses_locked_recipe_code(self):
        self.setup_recipe()
        nuts = list(recipe_codes.grades(self.item["GradeSnapshot"]).values())
        source = self.official(self.save(self.recipe(*nuts))["row"])
        elsewhere = self.official(self.save(self.recipe(self.grade()))["row"])
        offered = [r["ID"] for r in api.sheet_sources("QA manual", self.item["ID"], self.admin)["rows"]]
        self.assertIn(source["ID"], offered)
        self.assertIn(source["ID"], [r["ID"] for r in api.sheet_sources("approved", self.item["ID"], self.admin)["rows"]])
        self.assertNotIn(source["ID"], [r["ID"] for r in api.sheet_sources("Draft", self.item["ID"], self.admin)["rows"]])
        self.assertNotIn(elsewhere["ID"], offered)
        self.assertIn(elsewhere["ID"], [r["ID"] for r in api.sheet_sources(elsewhere["RecipeCode"], None, self.admin)["rows"]])
        old = api.sheet_row(self.cur, self.sheet["ID"])
        reuse = self.reuse
        with self.assertRaisesRegex(HTTPException, "nut types"):
            reuse(old, elsewhere["ID"])
        row = reuse(old, source["ID"])
        self.assertEqual((row["RecipeCode"], row["ReusedSheetID"], row["NPDDescription"]), (source["RecipeCode"], source["ID"], source["NPDDescription"]))
        # The code the sheet had is kept, without a request, under its own number.
        self.assertIsNotNone(recipe_codes.find(self.cur, old["RecipeCategoryID"], old["NPDDescription"]))
        self.assertEqual(self.cur.execute("SELECT COUNT(*) FROM dbo.NPDRecipeSheet WHERE RecipeCode=? AND RequestItemID IS NULL", old["RecipeCode"]).fetchval(), 1)
        # Prices belong to the request item: they can change, the recipe cannot.
        with self.assertRaisesRegex(HTTPException, "locked"):
            self.save(row, 6, "Price Ready")
        with self.assertRaisesRegex(HTTPException, "locked"):
            self.save(row, 5, "Price Ready", RecipeCategoryID=source["RecipeCategoryID"], NPDDescription="Other")
        # A manager may apply another Recipe Code to a submitted sheet, which then needs its prices again.
        pending = self.review(self.save(row, 5, "Price Ready")["row"], "Submit")
        with self.assertRaisesRegex(HTTPException, "Return the sheet"):
            reuse(pending, None)
        row = reuse(pending, source["ID"])
        self.assertEqual((row["Status"], row["ApprovalStatus"]), ("Draft", "Draft"))
        saved = self.save(row, 5, "Price Ready")
        self.assertIsNotNone(saved["calculation"]["SeasoningUSDPerKg"])
        approved = self.review(self.review(saved["row"], "Submit"), "Approve")
        self.assertEqual((approved["RecipeCode"], approved["SalesReviewStatus"]), (source["RecipeCode"], "Pending"))
        self.accept_sheet(approved["ID"])
        # The next revision may reuse from the start, then continue as its own version.
        item = self.row("NPDRecipeRequestItem", self.item["ID"])
        row = api.sheet_create(item["ID"], api.NewSheet(CreationKey=uuid4(), RowVersion=item["RowVersion"], ReuseSheetID=source["ID"]), self.admin)["row"]
        self.assertEqual(row["ReusedSheetID"], source["ID"])
        changed = self.save(reuse(row, None), 6, "Price Ready")["row"]
        self.assertEqual(changed["RecipeCode"], source["RecipeCode"][:-2] + "02")

    def test_nut_matching(self):
        match = lambda source, target: recipe_codes.match_nuts(list(source), source, target, {45: 42, 46: 42, 42: None})
        self.assertEqual(match({"0/42": 42}, {"0/1": 45}), {"0/42": "0/1"})
        # The product has another nut that the recipe does not have.
        self.assertIsNone(match({"0/42": 42}, {"0/1": 45, "0/2": 47}))
        self.assertEqual(match({"0/42": 42, "0/45": 45}, {"0/1": 45, "0/2": 46}), {"0/45": "0/1", "0/42": "0/2"})
        self.assertIsNone(match({"0/42": 42}, {"0/1": 45, "0/2": 46}))
        self.assertIsNone(match({"0/45": 45}, {"0/1": 42}))
        self.assertIsNone(match({"0/45": 45, "0/47": 47}, {"0/1": 45}))

    def test_code_list_has_one_row_per_version_and_no_request_data(self):
        self.setup_recipe()
        name = str(uuid4())
        a, b = self.other(50), self.other(51)
        code = self.assign(a, "6", name, "a")[0]
        self.approve(a)
        self.assertEqual(self.assign(b, "6", name, "a")[0], code)
        listed = lambda **more: api.code_list(**{**dict(page=1, page_size=25, search=name, pic="", status="", sort="", ctx=self.admin), **more})
        (row,) = listed()["rows"]
        self.assertEqual((row["ID"], row["RecipeCode"], row["SheetCount"], listed()["total"]), (a, code, 2, 1))
        self.assertFalse({"RequestNumber", "ProductName", "ExchangeRateVNDPerUSD", "CalculationJSON"} & set(row))
        self.assertEqual(len(listed(status="Draft")["rows"]), 0)
        self.assertEqual(len(listed(sort='[{"column":"SheetCount","direction":"asc"}]')["rows"]), 1)
        with self.assertRaises(HTTPException):
            listed(sort='[{"column":"1;","direction":"asc"}]')
        read = api.sheet_read(a, self.admin)
        self.assertEqual([s["ID"] for s in read["sheets"]], [b, a])
        self.assertEqual(read["row"]["SheetNumber"], f"RCP-{a:010d}")
        self.assertEqual(len(api.sheet_list(1, 25, code, self.admin)["rows"]), 2)

    def test_masters(self):
        listed = lambda entity, search="": masters.listing(entity, 1, 25, search, "", '[{"column":"Code","direction":"asc"}]', self.admin)["rows"]
        self.assertEqual([r["Description"] for r in listed("ingredient-groups", "FLV")], ["Flavoring"])
        for entity, code in (("npd-categories", "97"), ("ingredient-groups", "qz9")):
            row = masters.save(entity, masters.Record(Description="QA " + code, Code=code), self.admin)["rows"][0]
            self.assertEqual(row["Code"], code.upper())
            row = masters.save(entity, masters.Record(**{**row, "Code": "98" if code == "97" else "QZ8"}), self.admin)["rows"][0]
            for bad in (dict(Description="QA again", Code=row["Code"]), dict(Description=row["Description"], Code="999"), dict(Description="QA bad", Code="-")):
                with self.assertRaises(HTTPException):
                    masters.save(entity, masters.Record(**bad), self.admin)
            with self.assertRaisesRegex(HTTPException, "changed"):
                masters.save(entity, masters.Record(**{**row, "RowVersion": "AAAA"}), self.admin)
        self.setup_recipe()
        used = next(r for r in listed("npd-categories") if r["ID"] == self.sheet["RecipeCategoryID"])
        with self.assertRaisesRegex(HTTPException, "cannot change"):
            masters.save("npd-categories", masters.Record(**{**used, "Code": "999"}), self.admin)

    def test_signature_ignores_order_and_price_but_not_ratio_or_loss(self):
        snapshot = {"items": [{"ParentID": "0", "ID": 1, "RawGradeID": 9, "Grade": "W320"}]}
        moved = {"items": [{"ParentID": "0", "ID": 4, "RawGradeID": 9, "Grade": "W320"}]}
        line = lambda kind, who, ratio, buffer, **more: dict(Kind=kind, GradePath=who if kind == "Raw" else None, IngredientID=who if kind != "Raw" else None, RatioPct=ratio, BufferRatio=buffer, **more)
        first = recipe_codes.signature([line("Raw", "0/1", "95", "95"), line("Seasoning", 3, "5", "5.5", PriceID=1)], snapshot)
        same = recipe_codes.signature([line("Seasoning", 3, "5.000000", "5.50000001"), line("Raw", "0/4", "95.0", "95"), line("Seasoning", 8, "0", "0")], moved)
        self.assertEqual(first, same)
        for changed in (line("Seasoning", 3, "5", "5.6"), line("Seasoning", 4, "5", "5.5"), line("Seasoning", 3, "5.1", "5.5")):
            self.assertNotEqual(first, recipe_codes.signature([line("Raw", "0/1", "95", "95"), changed], snapshot))


if __name__ == "__main__":
    unittest.main()
