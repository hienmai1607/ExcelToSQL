"""Recipe Codes (migrations 169-171): Category code + 4-digit recipe number + "." + 2-digit version, e.g. 10001.01.

A recipe is one Category and NPD Description. Its official versions are manager-approved sheets. A sheet whose
ingredients, ratios and losses equal an official version of its recipe uses that version; any other content gets
its own next version. The same content may not become official under two recipes. A request item may also reuse a
version: it then keeps that code, and its ingredients, ratios and losses are locked.

A Recipe Code created without a request has no approval of its own. Recipe Sheets can select it before it is
approved; they follow its changes, and it takes its approval from them (follow).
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
        "SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND RecipeSignature=? AND ApprovalStatus='Approved'", recipe_id, content
    ).fetchone():
        return None
    found = cur.execute(
        """SELECT TOP(1) s.RecipeCode,r.Description,s.ApprovalStatus,s.RecipeID FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipe r ON r.ID=s.RecipeID
         WHERE s.RecipeSignature=? AND s.ID<>? AND (s.RecipeID<>? OR ?=1) AND (?=0 OR COALESCE(s.ReusedSheetID,0)<>?)
          AND (s.ApprovalStatus='Approved' OR s.LinesJSON LIKE '%"Kind":"Seasoning"%') -- new drafts with only nuts are all alike
         ORDER BY CASE s.ApprovalStatus WHEN 'Approved' THEN 0 ELSE 1 END,s.ApprovedAt,s.ID""",
        content,
        row["ID"],
        recipe_id or 0,
        int(manual),
        int(manual),
        row["ID"],
    ).fetchone()
    return dict(RecipeCode=found[0], NPDDescription=found[1], Official=found[2] == "Approved", SameRecipe=found[3] == recipe_id) if found else None


def follow(cur, code_id, ctx):
    """Give an unapproved Recipe Code without a request the approval of the Recipe Sheets that selected it. Once approved it stays approved."""
    from npd_api import audit

    if not code_id or not cur.execute("SELECT ID FROM dbo.NPDRecipeSheet WHERE ID=? AND RequestItemID IS NULL AND ApprovalStatus<>'Approved'", code_id).fetchone():
        return
    found = cur.execute(
        """SELECT TOP(1) s.ApprovalStatus,s.ApprovedBy,s.ApprovedAt FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem i ON i.ID=s.RequestItemID
         WHERE s.ReusedSheetID=? AND (i.IsLinked=1 OR s.ApprovalStatus='Approved')
         ORDER BY CASE s.ApprovalStatus WHEN 'Approved' THEN 0 WHEN 'Pending' THEN 1 WHEN 'Returned' THEN 2 ELSE 3 END,s.ApprovedAt,s.ID""",
        code_id,
    ).fetchone()
    status, by, at = found if found and found[0] == "Approved" else (found[0] if found else "Draft", None, None)
    if cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus=?,ApprovedBy=?,ApprovedAt=? WHERE ID=? AND ApprovalStatus<>?", status, by, at, code_id, status).rowcount:
        audit(cur, "Sheet", code_id, "Follow", {"ApprovalStatus": status}, ctx)


def lock(cur):
    """Different request items save in parallel, so numbering and the duplicate check need one lock of their own."""
    cur.execute("""DECLARE @Result INT; EXEC @Result=sys.sp_getapplock @Resource=N'NPDRecipeCode',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
      IF @Result<0 THROW 53054,'Recipe Codes are busy. Retry after refreshing.',1;""")


def assign(cur, row, category, description, content, ctx, official=False):
    """Give the sheet its recipe and version inside the caller's transaction. official: submitting or approving, where a duplicate is refused."""
    if not category or not description:
        raise ValueError("Choose a Category and enter the NPD Description.")
    lock(cur)
    chosen = cur.execute("SELECT CategoryCode,Status FROM dbo.RecipeCategory WHERE ID=?", category).fetchone()
    if not chosen or chosen[1] != "Active" and category != row.get("RecipeCategoryID"):
        raise ValueError("Choose an active Category.")
    current, recipe = row.get("RecipeID"), find(cur, category, description)
    # Sheets that selected a Recipe Code without a request take its number with it.
    linked = row["ID"] if row["RequestItemID"] is None else 0
    others = "ID<>? AND (ReusedSheetID IS NULL OR ReusedSheetID<>?)"
    alone = current and not cur.execute("SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND " + others, current, row["ID"], linked).fetchone()
    if alone and category == row["RecipeCategoryID"] and recipe in (None, current):
        # Nothing else uses this recipe yet: correcting its description keeps the number.
        recipe = current
        cur.execute("UPDATE dbo.NPDRecipe SET Description=? WHERE ID=?", description, recipe)
    elif recipe is None:
        number = cur.execute("SELECT COALESCE(MAX(RecipeNo),0)+1 FROM dbo.NPDRecipe WHERE CategoryID=?", category).fetchval()
        if number > 9999:
            raise ValueError("This Category has used all 9999 recipe numbers.")
        recipe = cur.execute(
            "INSERT dbo.NPDRecipe(CategoryID,RecipeNo,Description,CreatedBy) OUTPUT INSERTED.ID VALUES(?,?,?,?)", category, number, description, ctx.user_id
        ).fetchval()
    match = duplicate(cur, row, recipe, content)
    if match and match["Official"] and official:
        raise HTTPException(409, duplicate_message(match))
    version = cur.execute(
        "SELECT MIN(RecipeVersion) FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND RecipeSignature=? AND ApprovalStatus='Approved' AND ID<>?",
        recipe,
        content,
        row["ID"],
    ).fetchval()
    if version is None:
        version = row.get("RecipeVersion") if current == recipe else None
        if not version or cur.execute("SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND RecipeVersion=? AND " + others, recipe, version, row["ID"], linked).fetchone():
            version = cur.execute("SELECT COALESCE(MAX(RecipeVersion),0)+1 FROM dbo.NPDRecipeSheet WHERE RecipeID=? AND " + others, recipe, row["ID"], linked).fetchval()
            if version > 99:
                raise ValueError("This recipe has used all 99 versions. Use a new NPD Description.")
    number = cur.execute("SELECT RecipeNo FROM dbo.NPDRecipe WHERE ID=?", recipe).fetchval()
    code = f"{chosen[0]}{number:04d}.{version:02d}"
    cur.execute("UPDATE dbo.NPDRecipeSheet SET RecipeID=?,RecipeVersion=?,RecipeCode=?,RecipeSignature=? WHERE ID=?", recipe, version, code, content, row["ID"])
    if linked:
        cur.execute("UPDATE dbo.NPDRecipeSheet SET RecipeID=?,RecipeVersion=?,RecipeCode=? WHERE ReusedSheetID=?", recipe, version, code, linked)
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
