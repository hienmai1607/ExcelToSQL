"""Recipe Code Excel upload against the desktop test DB. Every write rolls back."""

import io
import re
import sys
import unittest
import zipfile
from pathlib import Path
from unittest import mock
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent))
import recipe_codes_desktop_contract as codes
import recipe_code_excel as excel
from auth import AccessContext
from fastapi import HTTPException
from npd_recipes import obj
from xlsx_sheet import read_rows, write_book

base, api = codes.base, codes.api
PERCENT = '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf/><xf numFmtId="9"/></cellXfs></styleSheet>'


def book(*rows, headings=tuple(excel.COLUMNS), name="Recipes"):
    return write_book([dict(name=name, rows=[headings, *rows], widths=[10])], PERCENT)


class Upload(unittest.TestCase):
    tearDown, category = base.Desktop.tearDown, codes.RecipeCodes.category

    def setUp(self):
        patcher = mock.patch.object(api, "transaction", codes.savepoint)
        patcher.start()
        self.addCleanup(patcher.stop)
        base.Desktop.setUp(self)
        unit = next(u for u in api.lookups(self.admin)["units"] if u["UoMCode"].lower() == "kg")
        self.salt, self.oil = (self.ingredient(unit, text) for text in ("QA salt ", "QA oil "))
        self.name = "QA upload " + str(uuid4())
        self.group = self.cur.execute("SELECT CategoryName FROM dbo.RecipeCategory WHERE CategoryCode='6'").fetchval()

    def ingredient(self, unit, text):
        body = api.Ingredient(Description=text + str(uuid4()), Origin="Vietnam", BaseUoMID=unit["ID"], Profile=dict(NewSupplierName="QA vendor " + str(uuid4()), SupplierCode="QAV"))
        return api.ingredient_save(body, self.admin)["row"]

    def line(self, nut="Cashews", ingredient=None, ratio=None, name=None, number=None, blend=None, level=None, process=None, loss=None, own_loss=None):
        return [self.group, name or self.name, number, nut, blend, level, process, loss, ingredient and ingredient["Description"], ratio, own_loss]

    def preview(self, *rows, **more):
        return excel.preview_rows(book(*rows, **more))

    def save(self, *rows, key=None):
        return excel.import_rows(book(*rows), key or uuid4(), self.admin)

    def test_template_is_readable_and_has_lists(self):
        blob = excel.template(excel.masters(self.cur))
        self.assertEqual(list(read_rows(blob, "Recipes", 10)[1].values()), list(excel.COLUMNS))
        lists = read_rows(blob, "Lists", 5000)
        self.assertIn("Cashews", [r.get(2) for r in lists.values()])
        self.assertIn(self.salt["Description"], [r.get(4) for r in lists.values()])
        with zipfile.ZipFile(io.BytesIO(blob)) as parts:
            sheet = parts.read("xl/worksheets/sheet1.xml").decode()
            self.assertNotIn("vbaProject.bin", str(parts.namelist()))
        self.assertEqual(len(re.findall("<dataValidation ", sheet)), 10)
        with self.assertRaisesRegex(HTTPException, "at least one recipe"):
            excel.preview_rows(blob)

    def test_preview_then_save_levels_blend_and_losses(self):
        rows = [
            self.line(ingredient=self.oil, ratio=2, blend=60, level=1, process="Oil Roasting"),
            self.line(ingredient=self.salt, ratio=5, blend=60, level=2, loss=1),
            self.line(ingredient=self.oil, ratio="1.5", level=2, own_loss=3),
            self.line(nut="almonds", blend=40),
        ]
        (shown,) = self.preview(*rows)
        self.assertEqual((shown["Status"], shown["RowCount"], shown["Nuts"], shown["IngredientCount"], shown["Messages"]), ("New", 4, "Cashews, Almonds", 2, []))
        self.assertIsNone(self.cur.execute("SELECT ID FROM dbo.NPDRecipe WHERE Description=?", self.name).fetchval())
        key = uuid4()
        (saved,) = self.save(*rows, key=key)
        self.assertEqual((saved["Status"], saved["Messages"]), ("Saved", []))
        row = api.sheet_read(saved["ID"], self.admin)
        self.assertEqual((row["row"]["CodeStatus"], row["row"]["RequestItemID"], row["row"]["PICUserID"], row["row"]["RecipeCode"]), ("Draft", None, self.admin.user_id, saved["RecipeCode"]))
        cashews, almonds = row["calculation"]["RecipeDetails"]["Nuts"]
        default = self.cur.execute("SELECT g.LossPct FROM dbo.GradeProcessLossMaster g JOIN dbo.LossProcessMaster p ON p.ID=g.ProcessTypeID WHERE g.RawGradeID=42 AND p.ProcessType='Oil Roasting'").fetchval()
        self.assertEqual(float(cashews["Levels"][0]["LossPct"]), float(default))
        self.assertEqual([float(cashews["Levels"][1][k]) for k in ("BaseRatioPct", "LossPct")], [93.5, 1])
        self.assertEqual(float(cashews["Levels"][1]["Ingredients"][1]["LossPct"]), 3)
        self.assertEqual(len(almonds["Levels"]), 1)
        self.assertEqual(len([l for l in obj(row["row"]["LinesJSON"], []) if l["Kind"] == "Seasoning"]), 2)
        # A retry of the same upload returns the saved recipe; a later upload of the same content skips it.
        (again,) = self.save(*rows, key=key)
        self.assertEqual((again["Status"], again["ID"]), ("Saved", saved["ID"]))
        (skipped,) = self.save(*rows)
        self.assertEqual((skipped["Status"], skipped["RecipeCode"]), ("Already exists", saved["RecipeCode"]))
        # The editor can save it unchanged.
        body = api.SheetSave(RowVersion=row["row"]["RowVersion"], Lines=[base.RecipeLine(**l) for l in obj(row["row"]["LinesJSON"], [])], RecipeDetails=row["calculation"]["RecipeDetails"])
        self.assertEqual(api.sheet_save(saved["ID"], body, self.admin)["row"]["RecipeSignature"], row["row"]["RecipeSignature"])

    def test_submit_and_approve_many_then_new_version(self):
        other = "QA upload " + str(uuid4())
        saved = self.save(self.line(ingredient=self.salt, ratio=5, number=9321), self.line(name=other, ingredient=self.oil, ratio=5))
        self.assertEqual([s["Status"] for s in saved], ["Saved", "Saved"])
        self.assertEqual(saved[0]["RecipeCode"], "69321.01")
        listed = [r for r in api.code_list(page=1, page_size=50, search="QA upload", pic="", status="Draft", sort="", ctx=self.admin)["rows"] if r["ID"] in [s["ID"] for s in saved]]
        items = [excel.ReviewItem(ID=r["ID"], RowVersion=r["RowVersion"]) for r in listed]
        self.assertEqual(len(items), 2)
        result = excel.bulk_review(excel.BulkReview(Action="Submit", Items=items), self.admin)["rows"]
        self.assertEqual([r["Status"] for r in result], ["Pending", "Pending"])
        stale = excel.bulk_review(excel.BulkReview(Action="Approve", Items=items[:1]), self.admin)["rows"]
        self.assertIn("changed", stale[0]["Error"])
        items = [excel.ReviewItem(ID=s["ID"], RowVersion=api.sheet_row(self.cur, s["ID"])["RowVersion"]) for s in saved]
        member = AccessContext(self.admin.user_id, self.admin.username, frozenset({"NPD"}), permissions={"recipe-sheets": "edit", "recipe-requests": "display"})
        with self.assertRaises(HTTPException):
            excel.bulk_review(excel.BulkReview(Action="Approve", Items=items), member)
        result = excel.bulk_review(excel.BulkReview(Action="Approve", Items=items), self.admin)["rows"]
        self.assertEqual([r["Status"] for r in result], ["Approved", "Approved"])
        (shown,) = self.preview(self.line(ingredient=self.salt, ratio=6))
        self.assertEqual((shown["Status"], shown["RecipeCode"]), ("New version", "69321.02"))
        (version,) = self.save(self.line(ingredient=self.salt, ratio=6))
        self.assertEqual((version["Status"], version["RecipeCode"]), ("Saved", "69321.02"))
        self.assertEqual(api.sheet_row(self.cur, saved[0]["ID"])["CodeStatus"], "Approved")
        (shown,) = self.preview(self.line(name=self.name + " copy", ingredient=self.salt, ratio=5))
        self.assertEqual((shown["Status"], shown["RecipeCode"]), ("Already exists", "69321.01"))

    def test_errors_name_the_row_and_do_not_stop_other_recipes(self):
        names = [f"{self.name} {n}" for n in range(9)]
        rows = [
            self.line(name=names[0], ingredient=self.salt),
            self.line(name=names[1], ingredient=dict(Description="QA unknown"), ratio=5),
            self.line(name=names[2], ingredient=self.salt, ratio=5, blend=50),
            self.line(name=names[2], nut="Almonds", blend=40),
            self.line(name=names[3], ingredient=self.salt, ratio=5, level=2),
            self.line(name=names[4], ingredient=self.salt, ratio=60),
            self.line(name=names[4], ingredient=self.oil, ratio=40),
            self.line(name=names[5], ingredient=self.salt, ratio=5),
            self.line(name=names[5], ingredient=self.salt, ratio=6),
            self.line(name=names[6], ingredient=self.salt, ratio=7, number=9400),
            self.line(name=names[7], ingredient=self.salt, ratio=8, number=9400),
            self.line(name=names[8], ingredient=self.salt, ratio=7),
        ]
        shown = self.preview(*rows)
        self.assertEqual([r["Status"] for r in shown], ["Error"] * 6 + ["New", "Error", "Error"])
        for row, text in zip(shown, ("Row 2: enter the Ratio", "Row 3: Ingredient QA unknown", "must be exactly 100", "without a gap", "below 100", "more than once")):
            self.assertIn(text, " ".join(row["Messages"]))
        self.assertIn("Number 9400", shown[7]["Messages"][0])
        self.assertIn("Same ingredients", shown[8]["Messages"][0])
        self.assertEqual([r["Status"] for r in self.save(*rows)], ["Error"] * 6 + ["Saved", "Error", "Error"])

    def test_typed_numbers_are_reserved_before_automatic_ones(self):
        following = codes.recipe_codes.next_number(self.cur, self.category("6"))
        other = self.name + " typed"
        saved = self.save(self.line(ingredient=self.salt, ratio=5), self.line(name=other, ingredient=self.oil, ratio=5, number=following))
        self.assertEqual([s["Status"] for s in saved], ["Saved", "Saved"])
        self.assertEqual([int(s["RecipeCode"][1:5]) for s in saved], [following + 1, following])

    def test_excel_values(self):
        (shown,) = self.preview(self.line(ingredient=self.salt, ratio=(excel.Decimal("0.05"), 1)))
        self.assertEqual(shown["Status"], "New")
        (recipe,) = excel.parse(book(self.line(ingredient=self.salt, ratio=(excel.Decimal("0.05"), 1), loss=excel.Decimal("0.29999999999999999"))), excel.masters(self.cur))
        level = recipe["Details"]["Nuts"][0]["Levels"][0]
        self.assertEqual((float(level["Ingredients"][0]["RatioPct"]), float(level["LossPct"])), (5, 0.3))
        for value in ("NaN", "Infinity", "abc", -1, 10001):
            (shown,) = self.preview(self.line(ingredient=self.salt, ratio=value, number=value))
            self.assertEqual((shown["Status"], len(shown["Messages"])), ("Error", 2), value)

    def test_bad_files_are_refused(self):
        bomb = io.BytesIO()
        with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as parts:
            parts.writestr("xl/workbook.xml", b" " * (41 * 1024 * 1024))
            parts.writestr("xl/_rels/workbook.xml.rels", b"<a/>")
        entity = io.BytesIO()
        with zipfile.ZipFile(entity, "w") as parts:
            parts.writestr("xl/workbook.xml", b'<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>')
            parts.writestr("xl/_rels/workbook.xml.rels", b"<a/>")
        row = self.line(ingredient=self.salt, ratio=5)
        for blob, text in (
            (b"not a workbook", "cannot be read"),
            (bomb.getvalue(), "too large"),
            (entity.getvalue(), "not valid"),
            (book(row, name="Other"), "no sheet named"),
            (book(row, headings=("Category", "NPD Description")), "Missing columns"),
            (book(*[[str(n)] for n in range(excel.MAX_ROWS + 1)]), "at most 5,000 rows"),
            (book(*[self.line(name=f"QA {n}") for n in range(excel.MAX_RECIPES + 1)]), "at most 300 recipes"),
        ):
            with self.assertRaisesRegex(HTTPException, text):
                excel.preview_rows(blob)


if __name__ == "__main__":
    unittest.main()
