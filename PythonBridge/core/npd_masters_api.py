"""NPD Category and Ingredient Group masters (migration 170): a Description and a Code each.

A category code starts its Recipe Codes and a group code is part of the Internal code, so a code is fixed once it is used."""

import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

from auth import AccessContext, get_access_context
from db import get_raw_cursor
from npd_api import access, audit, expected, one, query, ready, transaction
from shared_master_views import SharedExport, export_view, order_by

router = APIRouter(prefix="/api/npd", tags=["NPD masters"])
# table, code column, name column, code rule, what the rule means, where the code is used
MASTERS = {
    "npd-categories": (
        "dbo.RecipeCategory", "CategoryCode", "CategoryName", r"[0-9]{1,3}", "1 to 3 digits",
        "SELECT TOP(1) 1 FROM dbo.NPDRecipe WHERE CategoryID=?", "Recipe Codes",
    ),
    "ingredient-groups": (
        "dbo.IngredientGroup", "GroupCode", "GroupName", r"[A-Z0-9]{3}", "3 letters or digits",
        "SELECT TOP(1) 1 FROM dbo.NPDIngredientProfile p JOIN dbo.IngredientGroup g ON g.GroupCode=p.GroupCode WHERE g.ID=?", "ingredients",
    ),
}  # fmt: skip


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    ID: int | None = Field(None, ge=1)
    RowVersion: str | None = None
    Description: str = Field(min_length=1, max_length=100)
    Code: str = Field(min_length=1, max_length=3)
    Status: Literal["Active", "Block"] = "Active"

    @model_validator(mode="after")
    def normalized(self):
        self.Code = self.Code.upper()
        self.Description = " ".join(self.Description.split())
        return self


def selection(entity):
    table, code, name, *_ = MASTERS[entity]
    return f"SELECT ID,RTRIM({code}) Code,{name} Description,Status,RowVersion FROM {table}"


def listing(entity, page, page_size, search, status, sort, ctx):
    access(ctx, entity)
    pattern = re.sub(r"([\[%_])", r"[\1]", search.strip()) + "%"
    source = f"WITH MasterRows AS ({selection(entity)}) SELECT "
    where = " FROM MasterRows WHERE (Code LIKE ? OR Description LIKE ?) AND (?='' OR Status=?)"
    args = (pattern, pattern, status, status)
    with get_raw_cursor() as cur:
        ready(cur)
        rows = query(cur, source + "*" + where + " ORDER BY " + order_by(entity, sort) + " OFFSET ? ROWS FETCH NEXT ? ROWS ONLY", *args, (page - 1) * page_size, page_size)
        return dict(rows=rows, total=cur.execute(source + "COUNT(*)" + where, *args).fetchval(), page=page)


def save(entity, body, ctx):
    access(ctx, entity, True)
    table, code, name, rule, meaning, used, users = MASTERS[entity]
    if not re.fullmatch(rule, body.Code):
        raise HTTPException(422, f"Code must be {meaning}.")
    with transaction(ctx) as cur:
        for column, value, label in ((code, body.Code, "Code"), (name, body.Description, "Description")):
            if cur.execute(f"SELECT 1 FROM {table} WHERE {column}=? AND ID<>?", value, body.ID or 0).fetchone():
                raise ValueError(f"{label} {value} already exists.")
        if body.ID:
            old = one(cur, selection(entity) + " WHERE ID=?", body.ID)
            expected(old, body.RowVersion)
            if old["Code"] != body.Code and cur.execute(used, body.ID).fetchone():
                raise ValueError(f"Code {old['Code']} is used by {users} and cannot change. Add a new record instead.")
            cur.execute(f"UPDATE {table} SET {code}=?,{name}=?,Status=? WHERE ID=?", body.Code, body.Description, body.Status, body.ID)
            identity = body.ID
        else:
            identity = cur.execute(f"INSERT {table}({code},{name},Status) OUTPUT INSERTED.ID VALUES(?,?,?)", body.Code, body.Description, body.Status).fetchval()
        row = one(cur, selection(entity) + " WHERE ID=?", identity)
        audit(cur, "RecipeCategory" if entity == "npd-categories" else "IngredientGroup", identity, "Save", row, ctx)
        return dict(rows=[row])


def register(entity):
    """Fixed paths, so /api/npd/sheets and the other NPD routes are never captured."""

    @router.get("/" + entity, name=entity + "-list")
    def read(
        page: int = Query(1, ge=1),
        page_size: int = Query(25, ge=1, le=500),
        search: str = Query("", max_length=200),
        status: Literal["", "Active", "Block"] = "",
        sort: str = Query("[]", max_length=2000),
        ctx: AccessContext = Depends(get_access_context),
    ):
        return listing(entity, page, page_size, search, status, sort, ctx)

    @router.post("/" + entity, name=entity + "-save")
    def write(body: Record, ctx: AccessContext = Depends(get_access_context)):
        return save(entity, body, ctx)

    @router.post("/" + entity + "/export", name=entity + "-export")
    def export(body: SharedExport, ctx: AccessContext = Depends(get_access_context)):
        access(ctx, entity)
        return export_view(entity, body)


for key in MASTERS:
    register(key)
