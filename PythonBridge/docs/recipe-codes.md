# Recipe Codes

Migrations `169_recipe_codes.sql`, `170_npd_masters_manual_recipes.sql`, `171_recipe_sheet_numbers.sql` and `174_recipe_code_approval.sql`.

| Page | Holds | Number |
| --- | --- | --- |
| Recipe Sheets (`recipe-sheets`) | Links one Recipe Request item to one Recipe Code. Product, request, net weight, MOQ, delivery date, exchange rate, comments, vendors, prices and costs | `RCP-…` |
| Recipe Code (`recipe-codes`) | The recipe only: Category, NPD Description, nuts, ingredients, ratios and losses | `10001.01` |

- Recipe Code lists each code version once, with the number of Recipe Sheets using it. Each page links to the other.
- A Recipe Sheet edits only the status, exchange rate, vendors, prices and notes. The recipe itself is edited in the Recipe Code page, or in its popup opened from the sheet: **Create Recipe Code** or **Edit Recipe Code**.
- The Recipe Code has the Details entry only. Full view and Final Process are on the Recipe Sheet. An older recipe without levels keeps its ingredient table until **Set up processing levels** is used.
- Saving the popup also saves the sheet's unsaved values.
- **The Recipe Code is approved before its Recipe Sheet** (see [Approval](#approval)).
- Both pages use the Recipe Sheets permission and `dbo.NPDRecipeSheet`. The list is `GET /api/npd/sheets/codes`.
- Sheets saved before 169 have no Recipe Code and appear only in Recipe Sheets.

## Approval

1. The PIC completes the recipe and chooses **Submit Recipe Code**, on the Recipe Code or its Recipe Sheet. Prices are not needed.
2. The NPD manager chooses **Approve Recipe Code** or **Return Recipe Code** (with a review note).
3. The PIC completes the prices and submits the Recipe Sheet. This is refused until its Recipe Code is approved.
4. The NPD manager approves the Recipe Sheet, then Sales accepts it.

- A Pending Recipe Code cannot be changed. Prices on its Recipe Sheet can still be saved.
- Changing an approved recipe from its Recipe Sheet (**Edit Recipe Code**) starts the next version, which needs its own approval. The approved version is kept. Going back to the content of an approved version needs no second approval.
- A manager can change the prices of a submitted Recipe Sheet, not its recipe.
- Migration 174 treats recipes approved before it as approved. The recipe of a Recipe Sheet that was Pending becomes Pending: the manager approves the Recipe Code first, then the sheet.

## NPD masters

Both have a Description, a Code and a Status, and are maintained by NPD (Admin, NPD and NPD Manager).

| Master | Code | Used in |
| --- | --- | --- |
| NPD Category (`dbo.RecipeCategory`) | 1 to 3 digits | Recipe Code: `1` in `10001.01` |
| Ingredient Group (`dbo.IngredientGroup`) | 3 letters or digits | Internal code: `FLV` in `RM.FLV-0446-SLA` |

A code is fixed once it is used. Blocked records cannot be chosen for new records. NPD Codes such as `SLA` stay on the vendor.

## Code

A recipe is one **Category** and one **NPD Description**. Both are required to save, submit or approve.

`Category code` + `recipe number (4 digits)` + `.` + `version (2 digits)`, e.g. `10001.01`: Flavored nuts, recipe 0001, version 01. Numbers run per Category.

- **Recipe No.** (beside Category, and in New Recipe Code) is the 4-digit number. Left empty it is automatic: the highest number of the Category plus one. NPD can type any free number from 1 to 9999 instead; automatic numbering continues after the highest one. Once 9999 is used, it takes the lowest free number.
  - The editor shows the number a save will give, and says when a typed number is already used and by which recipe.
  - The number can be changed while only this recipe uses it and it is not approved. Recipe Sheets that selected it get the new code. The version is never typed.
  - All versions of a recipe share its number, so once another sheet or an approved version has it, a different number needs a different NPD Description.
  - Every code change is in the audit log (`RecipeCodeNumber`, from and to). No SQL migration required.
- The code appears at the first save. Addresses on both pages use `RCP-…`.
- Same Category, NPD Description and content as an official version: same code and version. Different content: next version.
- Correcting the description of a recipe that nothing else uses keeps its number.

## Without a Recipe Request

**New Recipe Code** (the + icon in the Recipe Code column heading): choose the Category, NPD Description and nut types or grades from Raw Grade Master. NPD can add or remove nuts until it is approved.

- It has no quantity, vendor, exchange rate or price. Prices belong to the Recipe Request item that uses it.
- It is submitted and approved in its own record, whether or not a Recipe Sheet uses it. Once approved it stays approved, also when Sales returns the sheet.
- Until then its creator can change it, except while it is Pending. Saving updates the open sheets: they keep their prices and go back to Draft. Nuts that no longer fit one of those products are refused.
- **New version** on any approved Recipe Code starts a copy without a request. It must differ from the approved versions before a Recipe Sheet can select it.

To enter many Recipe Codes at once, and to submit or approve several, see [Excel upload and bulk approval](recipe-code-excel.md).

## In a Recipe Request item

The **+** icon beside Recipe Sheets starts a new Recipe Sheet and asks for its Recipe Code:

- **Create new Recipe Code:** opens the new Recipe Sheet with the Recipe Code popup. The nuts come from the request.
- **Existing Recipe Code** (also **Select Recipe Code** on the sheet): lists Recipe Codes of active Categories whose nuts fit the item: approved ones, and those created without a request that are not approved yet. A nut fits the same grade or a grade under it: a Cashews recipe fits W320. A recipe is not offered when more than one grade of the item could match. The nut lists must be the same: every nut of the recipe matches one nut of the item and every nut of the item is matched, so a recipe with only some of the nuts is not offered. Searching also matches the approval status.

A selected recipe keeps its code. Ingredients, ratios and losses are locked on the sheet, also on the server. **Edit Recipe Code** opens a selected code that is not approved yet, for its creator. It must be approved before the sheet can be submitted. NPD completes the prices and submits; the manager approves, then Sales accepts. Until it is submitted NPD can select another code (icons beside the Recipe Code in the sheet header). A manager can also do so on a Pending sheet, which then goes back to Draft for its prices. **Edit as new version** unlocks the recipe. A Recipe Code created without a request takes nut bases only (Level 1, e.g. Cashews, not Cashews / W320); it then fits a request with any grade under that nut. Grades already saved on a code are kept. **Create new Recipe Code** in the Select Recipe Code dialog replaces the recipe with a blank one for the request's nuts, removing its ingredients and prices (after a confirmation); it is numbered when saved, and a new NPD Description gives it a new number (the same description gives a new version). Not offered to a manager on a Pending sheet. A Recipe Code is never removed: when a sheet selects another code or starts a new one, a code that only this sheet had is kept as a Recipe Code without a request, Approved if it was approved and otherwise Draft (same number and recipe, no prices, PIC = the PIC of the sheet), which any fitting Recipe Sheet can select again. No SQL migration required.

## Copy a nut

The copy icon in the Details of a Recipe Code (not on a Recipe Sheet) copies one nut's levels (processes, ingredients, ratios and losses) from an approved recipe or from another nut of the same recipe. The nut and its share of the blend do not change.

## Ingredients Master data in a recipe

The tabs at the right of the Details view (Recipe Code and Recipe Sheet) switch from **Recipe** to Allergens, Composition, Specification, Certificates, Documents or Markets. They need display access to Ingredients Master.

- Each ingredient is listed once for the whole recipe, across all nuts and levels, with where it is used. Nuts are not in Ingredients Master, so their allergens are not included.
- The data is current, not captured with the recipe. A dash means not recorded.
- Allergens shows one column per allergen found, and counts ingredients not reviewed. Certificates counts expired ones and those expiring soon.
- The edit icon opens the ingredient on the matching section. Saving it there does not change the recipe.

API: `GET /api/npd/ingredients/profiles?ids=1&ids=2`. No SQL migration required.

## Duplicate check

Every calculation and save compares the whole recipe with all other coded recipes and names a match.

- Match with an official (manager-approved) recipe: the draft can be saved but not submitted or approved. A request item may repeat a version of its own recipe.
- Match with a recipe that is not approved yet: a notice only. The first to be approved becomes official.

Compared: every nut grade and ingredient with its ratio and buffered ratio (its loss), to 4 decimals. Not compared: line order, prices, vendors, notes, quantities, process names and zero lines. Recipes without a Recipe Code are not compared.

## Ingredients

- **No** is the highest No in the database plus one, unless NPD types a free number. Migration 169 numbers existing ingredients.
- **Description** is unique. Migration 169 stops and names a duplicate if one exists; rename it and run it again.
- Ingredient Pricing and recipes show the Internal code. The Pricing workbook picks ingredients by description.
- Ingredient lists with 10 or more choices can be searched by description, Internal code or vendor.

## Deployment and checks

Apply 169, 170 and 171 after 168 (on the VM with the [combined file](vm-upgrade-167-to-171.md)), then 172 to 174 ([combined file](vm-upgrade-172-to-174.md)), deploy `core/` and `webapp/dist/` together, restart the API and hard-refresh. NPD pages report 503 until 174 is applied. 170 converts saved codes to the new format and gives roles that edit Ingredients or Recipe Code access to the matching master.

```powershell
python tests/python/recipe_codes_desktop_contract.py   # desktop test DB, rolls back
python tests/python/npd_desktop_contract.py
npx.cmd playwright test tests/recipe-codes.spec.ts tests/npd.spec.ts   # in webapp/
```
