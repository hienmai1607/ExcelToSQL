# Default Recipes (Process Type + Grade) and per-line Loss

## Behaviour

**Default Recipe.** Each Process Type and Grade can have one Default Recipe: a list of ingredient codes and their ratios. It uses the same key as Loss Process Master, where "All grades" acts as the fallback. Defaults are shared by everyone.

- **Applying.** When a Process Type is chosen on a Recipe Details level, the default for the nut's exact grade is used; if there is none, the All grades default is used. Then:
  - If the level has no ingredient lines, the default fills them straight away.
  - If it already has lines that differ from the default, a dialog asks **Replace with default** or **Keep current lines**.
  - Line 1 (the nut or previous output) takes the remaining share: 100% minus the default's ingredients.
  - Inactive ingredients in a default are skipped.
  - An info icon beside the Process Type shows the saved default and who saved it.
- **Saving.**
  - NPD Managers and Admin see a **Save** icon next to the level's Process Type. It saves that level's ingredient lines and ratios after a confirmation that lists them.
  - The confirmation asks what the default applies to: **<nut grade> only** (pre-selected) or **All grades**.
  - Saving no lines clears the default.
  - Only ingredient codes and ratios are saved. Loss, nut ratios and pricing are not.
  - Other NPD users get defaults applied but cannot change them.

**Where defaults are shown.** Loss Process Master has a read-only **Default Recipe** column for each Grade + Process Type row, for example "Baking sugar 3%, Salt 1.5%".

**Loss Process Master row created automatically.** Every Default Recipe has a matching Loss Process Master row, so it always appears in that list.
- Saving a default for a Grade + Process Type that has no row creates one (Active).
- Its Loss % is the value that already applied: the All grades row's loss, otherwise the Process Type's own Loss %. So no loss default changes.
- The row is created inside the default-recipe save, so NPD Managers don't need Loss Process Master edit access. The new row ID is recorded in the save's NPDAudit snapshot.
- Admin can adjust the row's Loss % later as usual.
- Migration 164 also backfills a row for any existing default that lacks one. On the desktop, that was Cashews · Oil Salted Roasting. A user whose saved layout predates the column can add it with the Columns button. The Process Types page no longer shows the Recipe Components column; the mapping is still edited in its record editor. The separate Recipe Components master page has been removed (Salt, Oil and Seasoning are a fixed catalog; see [NPD recipes](npd-recipes.md)). It leaves the navigation, roles and page permissions. Stored role rows for it are ignored, and its save/export endpoints are gone. No SQL change is needed.

**Line 1 balances automatically.** Line 1 of each level (the nut or previous output) is display-only. It always equals 100% minus the ingredient lines, and is recalculated whenever a line's ratio changes or a line is added, removed or filled from a default.

**Full view column order:** No., Code, Ingredient, Grade/type/nature, Origin, Ratio (%), Ingredient Loss (%), Buffer Ratio (%), Total Qty (KG), #, Vendor, Price (VND/KG), Price (USD/KG), Note.

**Loss (%) per line.** See [Recipe Sheet levels](recipe-sheet-levels.md).

- Every Details line has a Loss (%) that follows the level Loss until it is edited.
- Edited lines are highlighted and can be reset.
- The level Loss default is: the exact grade row, then the All grades row, then the Process Type Master's own Loss %, then 0%.

## Rules (enforced)

- One default per Process Type and Grade, with at most one All grades default per Process Type: `UQ_ProcessDefaultRecipe_ProcessTypeGrade`.
- Each ingredient appears at most once in a default, each ratio is above 0 and below 100%, and the total is below 100%. The API checks this, and the database checks it again (`tr_ProcessDefaultRecipeItem_Total`).
- Saves carry the RowVersion that was read. A stale save returns 409 and asks you to refresh.
- Only active Process Types, grades and ingredients can be saved.
- Every save is recorded in `NPDAudit` (Entity `ProcessDefaultRecipe`).

## Migration 164

`sql/164_process_default_recipe.sql` requires 163. It adds `dbo.ProcessDefaultRecipe` (ProcessTypeID, nullable RawGradeID), `dbo.ProcessDefaultRecipeItem` and the total-check trigger. Its only data change is the rerunnable backfill of missing Loss Process Master rows for existing defaults.

Per-line losses are stored in the existing `CalculationJSON.RecipeDetails` and need no migration. Recipes without line overrides calculate exactly as before.

API changes:
- `GET /api/npd/lookups` adds `processTypes[].LossPct`, `defaultRecipes` (with `RawGradeID`/`GradeName`) and `canSaveDefaultRecipes`.
- `GET /api/loss-defaults` adds the `DefaultRecipe` text column; `loss-processes` drops `ComponentNames` from its columns.
- New endpoint: `POST /api/npd/process-types/{id}/default-recipe` with `{RawGradeID (null = All grades), RowVersion, Items:[{IngredientID, RatioPct}]}`.

## Deployment

1. Apply `sql/deploy/upgrade_164_vm.sql` (see [VM upgrade 164](vm-upgrade-164.md)). It requires 163; apply the 160–163 bundle first if needed.
2. Deploy `core/` and `webapp/dist/` from the same commit.
3. Restart the API, including its worker processes, and hard-refresh browsers.

## Verification

```powershell
python tests/python/process_default_recipe_contract.py   # line-loss maths + rollback-only default recipe saves
python tests/python/recipe_level_loss_contract.py
python tests/python/vm_upgrade_164_contract.py
cd webapp; npx.cmd playwright test tests/recipe-levels.spec.ts tests/npd.spec.ts tests/grade-loss-master.spec.ts tests/loss-process-master.spec.ts
```

The E2E review script (`scripts/create_e2e_mix_review_case.py`) now saves recipe sheets with Details levels: one Oil Roasting level per nut, with each ingredient's loss as a manual line override. On the desktop, the review case is **OPP-2026-10373**.
