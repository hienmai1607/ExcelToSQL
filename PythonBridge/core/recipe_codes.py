"""Recipe Codes (migrations 169-171, 174): Category code + 4-digit recipe number + "." + 2-digit version, e.g. 10001.01.

A recipe is one Category and NPD Description. Its official versions are the ones a manager approved (CodeStatus). A sheet whose
ingredients, ratios and losses equal an official version of its recipe uses that version; any other content gets
its own next version. The same content may not become official under two recipes. A request item may also reuse a
version: it then keeps that code, and its ingredients, ratios and losses are locked.

A recipe is submitted and approved on its own, before any Recipe Sheet that uses it. Recipe Sheets can select a
Recipe Code created without a request before it is approved; they follow its changes and its approval (follow).
"""

import hashlib
import json
from decimal import Decimal

from fastapi import HTTPException

SCALE = Decimal(".0001")


def signature(lines, snapshot):
    """Hash of a calculated recipe: nut grades and ingredients with their ratio and loss. Order, prices, notes and quantities do not matter.

    Loss is compared as the buffered ratio, which also covers a manually entered buffer."""
    nuts, rows = grades(snapshot), []
    for line in lines:
        ratio, buffer = Decimal(str(line["RatioPct"])), Decimal(str(line["BufferRatio"]))
        if ratio or buffer:
            identity = nuts.get(line["GradePath"]) if line["Kind"] == "Raw" else line["IngredientID"]
            rows.append([line["Kind"], str(identity), str(ratio.quantize(SCALE)), str(buffer.quantize(SCALE))])
    return hashlib.sha256(json.dumps(sorted(rows)).encode()).hexdigest()


def choice(row, body=None):
    """(Category ID, NPD Description) sent by the editor, or the recorded ones."""
    sent = body is not None and {"RecipeCategoryID", "NPDDescription"} & body.model_fields_set
    category, description = (body.RecipeCategoryID, body.NPDDescription) if sent else (row.get("RecipeCategoryID"), row.get("NPDDescription"))
    return category, " ".join((description or "").split())


def find(cur, category, description):
    return cur.execute("SELECT ID FROM dbo.NPDRecipe WHERE CategoryID=? AND Description=?", category, description).fetchval()


def duplicate(cur, row, recipe_id, content):
    """Another recipe with the same content, or None. Official Recipe Codes come first, then recipes still being worked on.

    A request may repeat an official version of its own recipe; a recipe without a request may not."""
    manual = row["RequestItemID"] is None
    if not manual and recipe_id and cur.execute(
        "SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND RecipeSignature=? AND CodeStatus='Approved'", recipe_id, content
    ).fetchone():
        return None
    found = cur.execute(
        """SELECT TOP(1) s.RecipeCode,r.Description,s.CodeStatus,s.RecipeID FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipe r ON r.ID=s.RecipeID
         WHERE s.RecipeSignature=? AND s.ID<>? AND (s.RecipeID<>? OR ?=1) AND (?=0 OR COALESCE(s.ReusedSheetID,0)<>?)
          AND (s.CodeStatus='Approved' OR s.LinesJSON LIKE '%"Kind":"Seasoning"%') -- new drafts with only nuts are all alike
         ORDER BY CASE s.CodeStatus WHEN 'Approved' THEN 0 ELSE 1 END,s.CodeApprovedAt,s.ID""",
        content,
        row["ID"],
        recipe_id or 0,
        int(manual),
        int(manual),
        row["ID"],
    ).fetchone()
    return dict(RecipeCode=found[0], NPDDescription=found[1], Official=found[2] == "Approved", SameRecipe=found[3] == recipe_id) if found else None


def follow(cur, code_id):
    """Sheets that selected this Recipe Code without a request show its approval; its own record keeps one status."""
    cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus=CodeStatus,ApprovedBy=CodeApprovedBy,ApprovedAt=CodeApprovedAt WHERE ID=? AND RequestItemID IS NULL", code_id)
    cur.execute(
        """UPDATE s SET CodeStatus=c.CodeStatus,CodeSubmittedBy=c.CodeSubmittedBy,CodeSubmittedAt=c.CodeSubmittedAt,CodeApprovedBy=c.CodeApprovedBy,
         CodeApprovedAt=c.CodeApprovedAt,CodeComment=c.CodeComment FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeSheet c ON c.ID=s.ReusedSheetID
         WHERE c.ID=? AND c.RequestItemID IS NULL AND s.CodeStatus<>c.CodeStatus""",
        code_id,
    )


def lock(cur):
    """Different request items save in parallel, so numbering and the duplicate check need one lock of their own."""
    cur.execute("""DECLARE @Result INT; EXEC @Result=sys.sp_getapplock @Resource=N'NPDRecipeCode',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
      IF @Result<0 THROW 53054,'Recipe Codes are busy. Retry after refreshing.',1;""")


def number_of(row):
    """The 4-digit recipe number in a saved Recipe Code, or None."""
    return int(row["RecipeCode"].split(".")[0][-4:]) if row.get("RecipeCode") else None


def next_number(cur, category):
    """Highest number of the Category plus one. Once 9999 is taken (it may be typed by hand), the lowest free number."""
    number = cur.execute("SELECT COALESCE(MAX(RecipeNo),0)+1 FROM dbo.NPDRecipe WHERE CategoryID=?", category).fetchval()
    if number > 9999:
        number = cur.execute(
            """SELECT MIN(n.RecipeNo)+1 FROM (SELECT 0 RecipeNo UNION ALL SELECT RecipeNo FROM dbo.NPDRecipe WHERE CategoryID=?) n
             WHERE NOT EXISTS(SELECT 1 FROM dbo.NPDRecipe r WHERE r.CategoryID=? AND r.RecipeNo=n.RecipeNo+1)""",
            category,
            category,
        ).fetchval()
        if number > 9999:
            raise ValueError("This Category has used all 9999 recipe numbers.")
    return number


# Sheets other than this one. Those that selected a Recipe Code without a request take its number with it.
OTHERS = "ID<>? AND (ReusedSheetID IS NULL OR ReusedSheetID<>?)"


def resolve(cur, row, category, description, number=None):
    """(recipe ID or None for a new one, its number, whether only this sheet uses its current recipe).

    number is typed by NPD; None numbers automatically. All versions of a recipe share its number."""
    current, recipe = row.get("RecipeID"), find(cur, category, description)
    linked = row["ID"] if row["RequestItemID"] is None else 0
    alone = bool(current) and not cur.execute("SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND " + OTHERS, current, row["ID"], linked).fetchone()
    if alone and category == row["RecipeCategoryID"] and recipe is None:
        recipe = current
    own = cur.execute("SELECT RecipeNo FROM dbo.NPDRecipe WHERE ID=?", recipe).fetchval() if recipe else None
    if number is None or number == own:
        return recipe, own or next_number(cur, category), alone
    if recipe and not (alone and recipe == current):
        raise ValueError(f"NPD Description {description} already has number {own:04d} in this Category, and all its versions share that number. Use {own:04d} or another NPD Description.")
    taken = cur.execute("SELECT Description FROM dbo.NPDRecipe WHERE CategoryID=? AND RecipeNo=?", category, number).fetchval()
    if taken:
        raise ValueError(f"Number {number:04d} is already used by {taken} in this Category. Enter another number, or leave it empty for the next one.")
    return recipe, number, alone


def assign(cur, row, category, description, content, ctx, official=False, number=None):
    """Give the sheet its recipe and version inside the caller's transaction. official: submitting or approving, where a duplicate is refused.

    number: the recipe number typed by NPD; None keeps the recipe's number or takes the next one."""
    if not category or not description:
        raise ValueError("Choose a Category and enter the NPD Description.")
    lock(cur)
    chosen = cur.execute("SELECT CategoryCode,Status FROM dbo.RecipeCategory WHERE ID=?", category).fetchone()
    if not chosen or chosen[1] != "Active" and category != row.get("RecipeCategoryID"):
        raise ValueError("Choose an active Category.")
    current, linked = row.get("RecipeID"), row["ID"] if row["RequestItemID"] is None else 0
    recipe, number, alone = resolve(cur, row, category, description, number)
    if alone and recipe == current:
        # Nothing else uses this recipe yet: correcting its description keeps the number, and NPD may change the number.
        cur.execute("UPDATE dbo.NPDRecipe SET Description=?,RecipeNo=? WHERE ID=?", description, number, recipe)
    elif recipe is None:
        recipe = cur.execute(
            "INSERT dbo.NPDRecipe(CategoryID,RecipeNo,Description,CreatedBy) OUTPUT INSERTED.ID VALUES(?,?,?,?)", category, number, description, ctx.user_id
        ).fetchval()
    match = duplicate(cur, row, recipe, content)
    if match and match["Official"] and official:
        raise HTTPException(409, duplicate_message(match))
    version = cur.execute(
        "SELECT MIN(RecipeVersion) FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND RecipeSignature=? AND CodeStatus='Approved' AND ID<>?",
        recipe,
        content,
        row["ID"],
    ).fetchval()
    # Using an approved version needs no second approval. Anything else does.
    approved = version is not None and not linked
    if version is None:
        version = row.get("RecipeVersion") if current == recipe else None
        if not version or cur.execute("SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND RecipeVersion=? AND " + OTHERS, recipe, version, row["ID"], linked).fetchone():
            version = cur.execute("SELECT COALESCE(MAX(RecipeVersion),0)+1 FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND " + OTHERS, recipe, row["ID"], linked).fetchval()
            if version > 99:
                raise ValueError("This recipe has used all 99 versions. Use a new NPD Description.")
    code = f"{chosen[0]}{number:04d}.{version:02d}"
    cur.execute(
        """UPDATE s SET RecipeID=?,RecipeVersion=?,RecipeCode=?,RecipeSignature=?,CodeStatus=COALESCE(o.CodeStatus,'Draft'),CodeSubmittedBy=NULL,CodeSubmittedAt=NULL,
         CodeApprovedBy=o.CodeApprovedBy,CodeApprovedAt=o.CodeApprovedAt,CodeComment=NULL
         FROM dbo.NPDRecipeSheet s OUTER APPLY (SELECT TOP(1) a.CodeStatus,a.CodeApprovedBy,a.CodeApprovedAt FROM dbo.NPDRecipeSheet a
          WHERE ?=1 AND a.RecipeID=? AND a.RecipeSignature=? AND a.CodeStatus='Approved' AND a.ID<>s.ID ORDER BY a.CodeApprovedAt,a.ID) o WHERE s.ID=?""",
        recipe,
        version,
        code,
        content,
        int(approved),
        recipe,
        content,
        row["ID"],
    )
    if linked:
        cur.execute("UPDATE dbo.NPDRecipeSheet SET RecipeID=?,RecipeVersion=?,RecipeCode=? WHERE ReusedSheetID=?", recipe, version, code, linked)
    if row.get("RecipeCode") and row["RecipeCode"] != code:
        from npd_api import audit

        audit(cur, "Sheet", row["ID"], "RecipeCodeNumber", {"From": row["RecipeCode"], "To": code}, ctx)
    if alone and current != recipe:
        cur.execute("DELETE dbo.NPDRecipe WHERE ID=?", current)
    return match


def duplicate_message(match):
    return (
        f"Same ingredients, ratios and losses as official Recipe Code {match['RecipeCode']} ({match['NPDDescription']}). "
        + ("Change the recipe to submit a new version." if match["SameRecipe"] else "Use that Category and NPD Description, or change the recipe.")
    )


def grades(snapshot):
    """Level 1 grades of a snapshot: path -> raw grade ID, or its name when it has none."""
    from npd_recipes import obj

    return {"0/" + str(g["ID"]): g.get("RawGradeID") or g.get("Grade") for g in obj(snapshot).get("items", []) if str(g.get("ParentID")) == "0"}


def match_nuts(used, source, target, parents):
    """{recipe grade path: request grade path}, or None when the recipe does not fit the request's nuts.

    A recipe nut fits the same grade, or a grade under it (Cashews fits W320), when exactly one is left to choose.
    Every nut of the request must be matched too: the recipe has the same nut list, not part of it."""

    def under(grade, nut):
        while grade := parents.get(grade):
            if grade == nut:
                return True
        return False

    left, paths = dict(target), {}
    for fits in (lambda grade, nut: grade == nut, under):
        for path in used:
            if path in paths:
                continue
            found = [p for p, grade in left.items() if fits(grade, source.get(path))]
            if len(found) > 1:
                return None
            if found:
                paths[path] = found[0]
                del left[found[0]]
    return paths if paths and len(paths) == len(used) and not left else None


def composition(row, paths):
    """Lines and levels of a saved recipe on other grade paths, without its prices."""
    from npd_recipes import obj

    lines = [
        {k: line.get(k) for k in ("Kind", "IngredientID", "RatioPct", "LossPct", "BufferRatioPct")} | dict(GradePath=paths.get(line.get("GradePath")))
        for line in obj(row["LinesJSON"], [])
    ]
    details = obj(row["CalculationJSON"]).get("RecipeDetails")
    if details:
        details = {**details, "Nuts": [{**nut, "GradePath": paths[nut["GradePath"]]} for nut in details["Nuts"]]}
    return lines, details


def nut_grades(cur):
    """Raw Grade Master with full names, e.g. Cashews / W320."""
    from npd_api import query

    return query(
        cur,
        """WITH Grades AS (SELECT ID,ParentGradeID,CAST(GradeName AS NVARCHAR(1000)) Name,Status FROM dbo.RawGrade WHERE ParentGradeID IS NULL
          UNION ALL SELECT g.ID,g.ParentGradeID,CAST(p.Name+N' / '+g.GradeName AS NVARCHAR(1000)),CASE WHEN p.Status='Active' THEN g.Status ELSE p.Status END
          FROM dbo.RawGrade g JOIN Grades p ON p.ID=g.ParentGradeID)
         SELECT ID,ParentGradeID,Name,Status FROM Grades ORDER BY Name,ID""",
    )


def nut_snapshot(cur, ids, kept=()):
    """Grade snapshot of a recipe without a request. The item ID is the raw grade ID, so its path is 0/<raw grade ID>."""
    known = {g["ID"]: g for g in nut_grades(cur)}
    if not ids or len(set(ids)) != len(ids):
        raise ValueError("Choose at least one nut, each once.")
    if any(i not in known or known[i]["Status"] != "Active" and i not in kept for i in ids):
        raise ValueError("Choose active nut types or grades from Raw Grade Master.")
    # A recipe is made for a nut base (Level 1, e.g. Cashews); it then fits any grade under it, e.g. W320.
    if any(known[i]["ParentGradeID"] is not None and i not in kept for i in ids):
        raise ValueError("Choose the nut base (Level 1), e.g. Cashews, not a grade under it.")
    return {"items": [dict(ParentID="0", ID=i, RawGradeID=i, Grade=known[i]["Name"], RatioPct=share) for i, share in zip(ids, shares(len(ids)))]}


def shares(count):
    """Equal percentages that total exactly 100."""
    share = (Decimal(100) / count).quantize(Decimal(".000001"))
    return [str(100 - share * (count - 1)), *[str(share)] * (count - 1)]


def lookups(cur):
    from npd_api import query

    return dict(
        recipeCategories=query(cur, "SELECT ID,CategoryCode,CategoryName,Status FROM dbo.RecipeCategory ORDER BY CategoryName"),
        nutGrades=[g for g in nut_grades(cur) if g["Status"] == "Active"],
        recipes=query(cur, "SELECT CategoryID,Description FROM dbo.NPDRecipe ORDER BY Description"),
    )
