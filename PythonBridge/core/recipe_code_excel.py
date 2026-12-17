"""Mass upload of Recipe Codes from a macro-free Excel template, and their submission and approval in one go (docs/recipe-code-excel.md).

One Excel row is one ingredient. Rows with the same Category and NPD Description are one recipe. An upload is checked first
(preview), then saved as Draft Recipe Codes without a request, each recipe on its own. Nothing existing is changed.
"""

import hashlib
import logging
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal
from uuid import UUID, uuid5

import npd_api as npd
import recipe_codes
from auth import AccessContext, get_access_context
from db import get_raw_cursor
from excel_dropdowns import col
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from notifications import notify
from npd_recipes import RecipeLine, validate_submission
from pydantic import BaseModel, ConfigDict, Field
from recipe_levels import RecipeDetails
from starlette.concurrency import run_in_threadpool
from xlsx_sheet import XLSX, CellError, read_rows, write_book

router = APIRouter(prefix="/api/npd/sheets/codes", tags=["NPD"])
log = logging.getLogger(__name__)
MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_ROWS, MAX_RECIPES = 5000, 300
SHEET = "Recipes"
SAVED, NEW, VERSION, EXISTS, ERROR = "Saved", "New", "New version", "Already exists", "Error"

# Heading, whether it is required, column width and help.
COLUMNS = {
    "Category": (True, 18, "NPD Category. Choose from the list."),
    "NPD Description": (True, 34, "Name of the recipe. All rows with the same Category and NPD Description are one recipe."),
    "Recipe No.": (False, 11, "4-digit number, 1 to 9999. Leave empty for the next number, or to keep the number of an existing recipe."),
    "Nut": (True, 18, "Nut base, e.g. Cashews. Choose from the list."),
    "Blend %": (False, 10, "Share of this nut in the blend. All nuts of a recipe must total 100. Leave empty for a recipe with one nut."),
    "Level": (False, 8, "Processing level 1, 2, 3... Leave empty for level 1."),
    "Process type": (False, 22, "Process of this level. Choose from the list, or leave empty."),
    "Loss %": (False, 10, "Loss of this level. Leave empty to use the loss in the masters for this nut and process."),
    "Ingredient": (False, 42, "Ingredient from Ingredients Master: description or Internal code. Leave empty when a nut or level has no ingredient."),
    "Ratio %": (False, 10, "Share of this ingredient in its level. The nut (or the output of the level before) gets the rest up to 100."),
    "Ingredient loss %": (False, 17, "Only when this ingredient has another loss than its level."),
}
# Cell styles: 1 = required heading, 2 = optional heading, 3 = title. Cells stay General, so a typed 5% is recognised.
# Complete on purpose: Excel crashes when it prints a workbook whose styles leave out the usual parts.
STYLES = (
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    '<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>'
    '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
    '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    '<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill>'
    '<fill><patternFill patternType="solid"><fgColor rgb="FFDDE7F1"/><bgColor indexed="64"/></patternFill></fill></fills>'
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    '<dxfs count="0"/><tableStyles count="0"/></styleSheet>'
)
PERCENT = ("Blend %", "Loss %", "Ratio %", "Ingredient loss %")


def masters(cur):
    """Choices by heading: lower-case text -> list of matching records. Only active records can be used."""

    def choices(rows, *names):
        found = {}
        for row in rows:
            for text in {" ".join(str(row[n]).split()).casefold() for n in names if row.get(n)}:
                found.setdefault(text, []).append(row)
        return found

    grades = [g for g in recipe_codes.nut_grades(cur) if g["ParentGradeID"] is None and g["Status"] == "Active"]
    losses = npd.query(
        cur,
        """SELECT d.RawGradeID,d.ProcessTypeID,d.LossPct FROM dbo.GradeProcessLossMaster d LEFT JOIN dbo.RawGrade g ON g.ID=d.RawGradeID
         WHERE d.Status='Active' AND (d.RawGradeID IS NULL OR g.Status='Active')""",
    )
    return {
        "Category": choices(npd.query(cur, "SELECT ID,CategoryCode,CategoryName Name FROM dbo.RecipeCategory WHERE Status='Active' ORDER BY CategoryName"), "Name", "CategoryCode"),
        "Nut": choices(grades, "Name"),
        "Process type": choices(npd.query(cur, "SELECT ID,ProcessType Name,LossPct FROM dbo.LossProcessMaster WHERE Status='Active' ORDER BY ProcessType,ID"), "Name"),
        "Ingredient": choices(
            npd.query(cur, "SELECT i.ID,i.Description," + npd.INGREDIENT_LABEL + " Name," + npd.INGREDIENT_INTERNAL_CODE + " InternalCode FROM dbo.NPDIngredient i WHERE i.Status='Active' ORDER BY i.Description,Name"),
            "Name",
            "Description",
            "InternalCode",
        ),
        "losses": {(r["RawGradeID"], r["ProcessTypeID"]): r["LossPct"] for r in losses},
    }


def template(found):
    names = {heading: list(dict.fromkeys(r["Name"] for rows in found[heading].values() for r in rows)) for heading in ("Category", "Nut", "Process type", "Ingredient")}
    headings, rules = list(COLUMNS), []
    for number, heading in enumerate(headings, 1):
        cells = f"{col(number)}2:{col(number)}{MAX_ROWS + 1}"
        if heading in names:
            column = col(list(names).index(heading) + 1)
            rule = f'type="list"><formula1>Lists!${column}$2:${column}${max(len(names[heading]), 1) + 1}</formula1>'
            problem = f"Choose a {heading} from the list."
        elif heading in PERCENT:
            rule = 'type="decimal" operator="between"><formula1>0</formula1><formula2>100</formula2>'
            problem = "Enter a number from 0 to 100. Enter 5 for 5%."
        elif heading in ("Recipe No.", "Level"):
            rule = f'type="whole" operator="between"><formula1>1</formula1><formula2>{9999 if heading == "Recipe No." else 12}</formula2>'
            problem = "Enter a whole number from 1 to " + ("9999." if heading == "Recipe No." else "12.")
        else:
            continue
        rules.append(f'<dataValidation allowBlank="1" showErrorMessage="1" errorTitle="{heading}" error="{problem}" sqref="{cells}" ' + rule + "</dataValidation>")
    lists = [list(names)] + [[values[i] if i < len(values) else None for values in names.values()] for i in range(max(map(len, names.values()), default=0))]
    example = [
        ["Flavored nuts", "Honey Wasabi mix", None, "Cashews", 60, 1, "Oil Roasting", None, "Oil Bulk", 2, None],
        ["Flavored nuts", "Honey Wasabi mix", None, "Cashews", 60, 2, "Seasoning", 1, "Wasabi powder", 5, None],
        ["Flavored nuts", "Honey Wasabi mix", None, "Cashews", 60, 2, "Seasoning", 1, "Microsized salt", Decimal("1.5"), 3],
        ["Flavored nuts", "Honey Wasabi mix", None, "Almonds", 40, 1, "Oil Roasting", None, None, None, None],
        ["Flavored nuts", "Salted peanuts", 250, "Peanuts", None, None, "Oil Salted Roasting", None, "Microsized salt", Decimal("1.2"), None],
    ]
    guide = [
        [("How to upload Recipe Codes", 3)],
        [],
        [f"1. Fill the sheet {SHEET}: one row for each ingredient. Repeat the recipe, nut and level on every row."],
        ["2. In the workbench, open Recipe Code, choose Upload recipes from Excel and select this file. Nothing is saved yet."],
        ["3. Check the result for each recipe, then save. Recipes with an error are not saved; correct them and upload the file again."],
        ["4. Saved recipes are Drafts. Select them in the Recipe Code list to submit them; the NPD manager then approves them."],
        [],
        ["An existing recipe is never changed. The same content is skipped; other content becomes its next version."],
        ["Ingredients must be active in Ingredients Master. Prices and vendors are not part of a Recipe Code."],
        [f"At most {MAX_RECIPES} recipes and {MAX_ROWS:,} rows in one file. The lists show the masters at the time of the download."],
        [],
        [("Column", 1), ("Required", 1), ("Meaning", 1)],
        *[[heading, "Yes" if required else "", text] for heading, (required, _, text) in COLUMNS.items()],
        [],
        [("Example: two recipes. The names may differ from your masters.", 3)],
        [(heading, 1 if COLUMNS[heading][0] else 2) for heading in headings],
        *example,
    ]
    return write_book(
        [
            dict(
                name=SHEET,
                rows=[[(heading, 1 if COLUMNS[heading][0] else 2) for heading in headings]],
                widths=[c[1] for c in COLUMNS.values()],
                frozen=True,
                validations=f'<dataValidations count="{len(rules)}">{"".join(rules)}</dataValidations>',
            ),
            dict(name="Instructions", rows=guide, widths=[c[1] for c in COLUMNS.values()]),
            dict(name="Lists", rows=lists, widths=[36] * len(names), hidden=True),
        ],
        STYLES,
    )


def whole(value, highest):
    try:
        number = value if isinstance(value, Decimal) else Decimal(value)
        return int(number) if number == int(number) and 1 <= number <= highest else None
    except (ArithmeticError, ValueError):
        return None


def label(value):
    """A cell as text. Excel stores a name such as 2024 as a number."""
    return value if isinstance(value, str) else format(value.normalize(), "f")


def percentage(value):
    """Up to 6 decimals, as in the recipe editor. Excel stores 0.3 as 0.29999999999999999."""
    if isinstance(value, str):
        value = Decimal(value.removesuffix("%").strip())
    value = value.quantize(Decimal(".000001"), rounding=ROUND_HALF_UP)
    if not 0 <= value <= 100:
        raise ArithmeticError
    return value


def parse(blob, found):
    """The recipes of an uploaded workbook, in file order, each with its errors."""
    rows = read_rows(blob, SHEET, MAX_ROWS + 1)
    known = {heading.casefold(): heading for heading in COLUMNS}
    headings = {}
    for column, text in rows.pop(1, {}).items():
        heading = known.get(text.rstrip(" *").casefold()) if isinstance(text, str) else None
        if heading in headings.values():
            raise ValueError(f"Column {heading} appears twice. Use the downloaded template.")
        if heading:
            headings[column] = heading
    missing = [heading for heading in COLUMNS if heading not in headings.values()]
    if missing:
        raise ValueError("Missing columns in row 1: " + ", ".join(missing) + ". Use the downloaded template.")
    recipes = {}
    for number, cells in rows.items():
        cells = {headings[c]: v for c, v in cells.items() if c in headings}
        if not cells:
            continue
        line, errors = read_line(number, cells, found)
        category, description = line["Category"], line["NPD Description"]
        key = (category["ID"] if category else str(line["CategoryText"]).casefold(), description.casefold())
        recipe = recipes.setdefault(key, dict(Rows=[], Category=category, CategoryText=line["CategoryText"], Description=description, Lines=[], Errors=[]))
        recipe["Rows"].append(number)
        recipe["Lines"].append(line)
        recipe["Errors"] += errors
    if not recipes:
        raise ValueError(f"Fill in at least one recipe on the sheet {SHEET}.")
    if len(recipes) > MAX_RECIPES:
        raise ValueError(f"Upload at most {MAX_RECIPES} recipes at a time. This file has {len(recipes):,}.")
    for recipe in recipes.values():
        build(recipe, found)
    return list(recipes.values())


def read_line(number, cells, found):
    errors, line = [], dict(Row=number)

    def bad(text):
        errors.append(f"Row {number}: {text}")

    for heading, (required, _, _) in COLUMNS.items():
        value = cells.get(heading)
        if isinstance(value, CellError):
            bad(f"{heading} has an Excel error ({value.text}).")
            value = None
        elif value is None and required:
            bad(f"enter the {heading}.")
        if heading == "Category":
            line["CategoryText"] = "" if value is None else label(value)
        if heading == "NPD Description":
            value = "" if value is None else label(value)
            if len(value) > 300:
                bad("NPD Description is longer than 300 characters.")
        elif value is None:
            pass
        elif heading in found:
            matches = found[heading].get(label(value).casefold(), [])
            if len(matches) != 1:
                where = {"Category": "NPD Category", "Nut": "Raw Grade Master (Level 1)", "Process type": "Process Type Master", "Ingredient": "Ingredients Master"}[heading]
                more = " for several vendors. Choose the one with its vendor, or enter the Internal code" if heading == "Ingredient" else ""
                bad(f"{heading} {label(value)} is " + ("more than once in " if matches else "not an active record in ") + where + (more if matches else "") + ".")
            value = matches[0] if len(matches) == 1 else None
        elif heading in PERCENT:
            try:
                value = percentage(value)
                if heading in ("Loss %", "Ingredient loss %") and value >= 100:
                    raise ArithmeticError
            except ArithmeticError:
                bad(f"{heading} must be a number from 0 to " + ("less than 100." if "oss" in heading else "100."))
                value = None
        else:
            highest = 9999 if heading == "Recipe No." else 12
            if whole(value, highest) is None:
                bad(f"{heading} must be a whole number from 1 to {highest}.")
            value = whole(value, highest)
        line[heading] = value
    if cells.get("Ingredient") is not None and cells.get("Ratio %") is None:
        bad("enter the Ratio % of the ingredient.")
    if cells.get("Ingredient") is None and (cells.get("Ratio %") is not None or cells.get("Ingredient loss %") is not None):
        bad("choose the Ingredient of this ratio or loss.")
    return line, errors


def build(recipe, found):
    """Add the recipe's number, nuts and levels, as the recipe editor saves them."""
    errors = recipe["Errors"]

    def same(lines, heading, what):
        """The one value of a heading that several rows repeat. Empty cells follow the other rows."""
        values = {line[heading]["ID"] if isinstance(line[heading], dict) else line[heading]: line[heading] for line in lines if line[heading] is not None}
        if len(values) > 1:
            errors.append(f"{what} has different values in {heading} (rows {', '.join(str(line['Row']) for line in lines if line[heading] is not None)}).")
        return next(iter(values.values()), None)

    recipe["Number"] = same(recipe["Lines"], "Recipe No.", "The recipe")
    nuts = {}
    for line in recipe["Lines"]:
        if line["Nut"]:
            nuts.setdefault(line["Nut"]["ID"], []).append(line)
    recipe["Nuts"], recipe["Ingredients"] = [lines[0]["Nut"]["Name"] for lines in nuts.values()], len({line["Ingredient"]["ID"] for line in recipe["Lines"] if line["Ingredient"]})
    details = []
    for identity, lines in nuts.items():
        nut = lines[0]["Nut"]["Name"]
        blend = same(lines, "Blend %", nut)
        if blend is None and len(nuts) == 1:
            blend = Decimal(100)
        elif blend is None:
            errors.append(f"Enter the Blend % of {nut}.")
        levels = {}
        for line in lines:
            levels.setdefault(line["Level"] or 1, []).append(line)
        if sorted(levels) != list(range(1, len(levels) + 1)):
            errors.append(f"{nut}: levels must be 1, 2, 3... without a gap.")
        saved = []
        for number, rows in sorted(levels.items()):
            what = f"{nut} level {number}"
            process, loss = same(rows, "Process type", what), same(rows, "Loss %", what)
            if loss is None and process:
                losses = found["losses"]
                loss = losses.get((identity, process["ID"]), losses.get((None, process["ID"]), process["LossPct"]))
            used = [line for line in rows if line["Ingredient"]]
            ids = [line["Ingredient"]["ID"] for line in used]
            for name in dict.fromkeys(line["Ingredient"]["Name"] for line in used if ids.count(line["Ingredient"]["ID"]) > 1):
                errors.append(f"{what}: {name} is there more than once.")
            total = sum((line["Ratio %"] or Decimal(0) for line in used), Decimal(0))
            if total >= 100:
                errors.append(f"{what}: the ingredients total {total.normalize():f}%. They must stay below 100%.")
            saved.append(
                dict(
                    ProcessName=process["Name"] if process else "",
                    ProcessTypeID=process["ID"] if process else None,
                    LossPct=str(loss or 0),
                    BaseRatioPct=str(100 - total),
                    Ingredients=[
                        dict(IngredientID=line["Ingredient"]["ID"], RatioPct=str(line["Ratio %"] or 0), LossPct=None if line["Ingredient loss %"] is None else str(line["Ingredient loss %"])) for line in used
                    ],
                )
            )
        details.append(dict(GradePath=f"0/{identity}", BlendRatioPct=str(blend or 0), Levels=saved))
    total = sum((Decimal(n["BlendRatioPct"]) for n in details), Decimal(0))
    if len(details) > 1 and total != 100 and not any("Blend %" in e for e in errors):
        errors.append(f"The Blend % of the nuts totals {total.normalize():f}. It must be exactly 100.")
    recipe["Details"], recipe["GradeIDs"] = dict(Nuts=details), list(nuts)


def check(cur, recipe, signatures, numbers):
    """Status of one recipe: what saving it would do. signatures and numbers hold the recipes before it in the same file."""
    if recipe["Errors"]:
        return dict(Status=ERROR)
    category, description = recipe["Category"]["ID"], recipe["Description"]
    try:
        snapshot = recipe_codes.nut_snapshot(cur, recipe["GradeIDs"])
        lines = [dict(Kind="Raw", GradePath=f"0/{i}") for i in recipe["GradeIDs"]]
        row = dict(ID=-1, RequestItemID=None, GradeSnapshot=snapshot, RecipeCategoryID=None)
        # Complete enough to submit: the same checks as Submit Recipe Code.
        result = npd.calculation(cur, row, [RecipeLine(**line) for line in lines], "Price Ready", None, RecipeDetails(**recipe["Details"]), prices_required=False)
        validate_submission(result)
        content = recipe_codes.signature(result["Lines"], snapshot)
        recipe.update(Snapshot=snapshot, RawLines=lines)
        if content in signatures:
            raise ValueError(f"Same ingredients, ratios and losses as {signatures[content]} in this file.")
        existing = recipe_codes.find(cur, category, description)
        code = existing and cur.execute("SELECT TOP(1) RecipeCode FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND RecipeSignature=? ORDER BY CASE CodeStatus WHEN 'Approved' THEN 0 ELSE 1 END,ID", existing, content).fetchval()
        if code:
            return dict(Status=EXISTS, RecipeCode=code, Messages=["This recipe already has this content. It is skipped."])
        match = recipe_codes.duplicate(cur, row, existing, content)
        if match:
            return dict(Status=EXISTS, RecipeCode=match["RecipeCode"], Messages=[f"Same ingredients, ratios and losses as {match['RecipeCode']} ({match['NPDDescription']}). It is skipped."])
        _, number, _ = recipe_codes.resolve(cur, row, category, description, recipe["Number"])
        if recipe["Number"]:
            if (category, number) in numbers:
                raise ValueError(f"Number {number:04d} is also typed for {numbers[category, number]} in this file.")
            numbers[category, number] = description
        signatures[content] = description
        if existing:
            version = cur.execute("SELECT COALESCE(MAX(RecipeVersion),0)+1 FROM dbo.NPDRecipeSheet WHERE RecipeID=?", existing).fetchval()
            return dict(Status=VERSION, RecipeCode=f"{recipe['Category']['CategoryCode']}{number:04d}.{version:02d}")
        return dict(Status=NEW, RecipeCode=f"{recipe['Category']['CategoryCode']}{number:04d}.01" if recipe["Number"] else None)
    except (ValueError, HTTPException) as exc:
        recipe["Errors"].append(str(getattr(exc, "detail", exc)))
        return dict(Status=ERROR)


def outcome(recipe, state):
    return {
        "Row": recipe["Rows"][0],
        "RowCount": len(recipe["Rows"]),
        "RecipeCategory": recipe["Category"]["Name"] if recipe["Category"] else recipe["CategoryText"],
        "NPDDescription": recipe["Description"],
        "Nuts": ", ".join(recipe["Nuts"]),
        "IngredientCount": recipe["Ingredients"],
        "RecipeCode": None,
        "Messages": list(dict.fromkeys(recipe["Errors"])),
        **state,
    }


async def upload(request):
    """The workbook as the raw request body."""
    length = request.headers.get("content-length", "")
    if length.isdigit() and int(length) > MAX_FILE_BYTES:
        raise HTTPException(413, "Maximum file size is 5 MB.")
    blob = bytearray()
    async for chunk in request.stream():
        blob += chunk
        if len(blob) > MAX_FILE_BYTES:
            raise HTTPException(413, "Maximum file size is 5 MB.")
    if not blob:
        raise HTTPException(422, "Choose an Excel workbook (.xlsx).")
    return bytes(blob)


def load(blob):
    with get_raw_cursor() as cur:
        npd.ready(cur)
        try:
            return parse(blob, masters(cur))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc


def preview_rows(blob):
    recipes, signatures, numbers = load(blob), {}, {}
    with get_raw_cursor() as cur:
        return [outcome(recipe, check(cur, recipe, signatures, numbers)) for recipe in recipes]


def import_rows(blob, key, ctx):
    """Save each usable recipe in its own transaction. Repeating the upload with the same key returns the recipes already saved."""
    recipes, signatures, numbers, results = load(blob), {}, {}, {}
    digest = hashlib.sha256(blob).hexdigest()
    # Typed numbers first, so that automatic numbering does not take one of them.
    for recipe in sorted(recipes, key=lambda r: r["Number"] is None):
        identity = uuid5(key, f"{digest}:{recipe['Rows'][0]}")
        try:
            with npd.transaction(ctx) as cur:
                saved = npd.query(cur, "SELECT ID,RecipeCode,CreatedBy FROM dbo.NPDRecipeSheet WHERE CreationKey=?", str(identity))
                if saved and saved[0]["CreatedBy"] != ctx.user_id:
                    raise HTTPException(409, "This upload belongs to another user. Choose the file again.")
                state = dict(Status=SAVED) if saved else check(cur, recipe, signatures, numbers)
                if state["Status"] in (NEW, VERSION):
                    sheet = npd.insert_code(cur, identity, recipe["Snapshot"], recipe["RawLines"], ctx)
                    npd.first_recipe(cur, sheet, recipe["RawLines"], recipe["Details"], recipe["Category"]["ID"], recipe["Description"], recipe["Number"], ctx)
                    row = npd.sheet_row(cur, sheet)
                    npd.audit(cur, "Sheet", sheet, "Create from Excel", row, ctx)
                    saved, state = [row], dict(Status=SAVED)
                if saved:
                    state.update(ID=saved[0]["ID"], RecipeCode=saved[0]["RecipeCode"])
        except HTTPException as exc:
            recipe["Errors"].append(str(exc.detail))
            state = dict(Status=ERROR)
        except Exception:
            log.exception("Recipe Code upload failed for one recipe")
            recipe["Errors"].append("Not saved because of an unexpected problem. Retry this recipe.")
            state = dict(Status=ERROR)
        results[recipe["Rows"][0]] = outcome(recipe, state)
    return [results[recipe["Rows"][0]] for recipe in recipes]


@router.get("/excel/template")
def excel_template(ctx: AccessContext = Depends(get_access_context)):
    npd.access(ctx, "recipe-sheets", True)
    with get_raw_cursor() as cur:
        npd.ready(cur)
        book = template(masters(cur))
    return Response(book, media_type=XLSX, headers={"Content-Disposition": 'attachment; filename="Recipe_Code_Upload.xlsx"', "Cache-Control": "no-store"})


@router.post("/excel/preview")
async def excel_preview(request: Request, ctx: AccessContext = Depends(get_access_context)):
    npd.access(ctx, "recipe-sheets", True)
    blob = await upload(request)
    return {"rows": await run_in_threadpool(preview_rows, blob)}


@router.post("/excel/import")
async def excel_import(request: Request, key: UUID = Query(...), ctx: AccessContext = Depends(get_access_context)):
    npd.access(ctx, "recipe-sheets", True)
    blob = await upload(request)
    return {"rows": await run_in_threadpool(import_rows, blob, key, ctx)}


class ReviewItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ID: int = Field(ge=1)
    RowVersion: str = Field(max_length=40)


class BulkReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    Action: Literal["Submit", "Approve"]
    Items: list[ReviewItem] = Field(min_length=1, max_length=200)


@router.post("/review")
def bulk_review(body: BulkReview, ctx: AccessContext = Depends(get_access_context)):
    """Submit or approve several Recipe Codes. Each follows the rules of its own record; one refusal does not stop the others."""
    npd.access(ctx, "recipe-sheets", True)
    if body.Action == "Approve":
        npd.manager(ctx)
    results = []
    for item in body.Items:
        try:
            row = npd.change_code_status(item.ID, npd.CodeReview(RowVersion=item.RowVersion, Action=body.Action), ctx)["row"]
            results.append(dict(ID=item.ID, RecipeCode=row["RecipeCode"], Status=row["CodeStatus"], Error=None))
        except HTTPException as exc:
            results.append(dict(ID=item.ID, Error=str(exc.detail)))
        except Exception:
            log.exception("Recipe Code review failed for sheet %s", item.ID)
            results.append(dict(ID=item.ID, Error="Not changed because of an unexpected problem. Refresh and retry."))
    changed = [r["ID"] for r in results if not r["Error"]]
    if changed:
        notify("RecipeCodeSubmitted" if body.Action == "Submit" else "RecipeCodeReviewed", ctx.username, changed)
    return {"rows": results}
