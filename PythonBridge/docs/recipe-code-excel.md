# Recipe Code: Excel upload and bulk approval

For NPD, to enter many [Recipe Codes](recipe-codes.md) at once. No SQL migration required (needs 174).

## Steps

1. **Recipe Code** page, upload icon beside Refresh: **Download template** (`Recipe_Code_Upload.xlsx`, no macros). Its lists hold the active Categories, nut bases, Process Types and Ingredients at the time of the download.
2. Fill the sheet **Recipes**, one row for each ingredient. The sheet **Instructions** explains every column and shows an example.
3. **Choose file**. The file is checked and each recipe is listed with a result. Nothing is saved yet.
4. **Save … as Draft**. Recipes with an error are left out; correct them and upload the same file again.
5. In the Recipe Code list, tick the recipes and choose **Submit**. The NPD manager ticks them and chooses **Approve**.

| Result | Meaning |
| --- | --- |
| New | A new Category and NPD Description |
| New version | The recipe exists with other content. It gets the next version; the existing one is not changed |
| Already exists | The same ingredients, ratios and losses exist, in this recipe or another one. Skipped |
| Error | Not saved. The message names the Excel row |

## Columns

Category, NPD Description and Nut are required on every row. Rows with the same Category and NPD Description are one recipe.

- **Recipe No.** empty: the next number, or the number of the existing recipe. Typed numbers are reserved before automatic ones are given.
- **Nut:** nut bases only (Level 1, e.g. Cashews).
- **Blend %** must total exactly 100 over the nuts. Empty is allowed for one nut. It may be on one row of the nut only, as may Process type and Loss %; rows that disagree are an error.
- **Level** empty is level 1. Levels run 1, 2, 3 without a gap.
- **Loss %** empty: Grade Process Loss for the nut, then for All grades, then the Process Type's own loss, then 0, as on screen.
- **Ingredient:** description or Internal code. When several vendors supply it, choose the name with the vendor from the list, e.g. "Garlic powder (Olam)". A nut or level without an ingredient is a row with empty Ingredient and Ratio %. The nut, or the output of the level before, gets the rest up to 100%.
- **Ingredient loss %** only when it differs from the loss of its level.
- Percentages are typed as 5 or 5%. Both mean 5%.

A Process Type's Default Recipe is not added. Prices and vendors belong to the Recipe Sheet. One file can hold only one version of a recipe.

## Rules

- The server checks the file again when saving, with the same checks as **Submit Recipe Code**. Each recipe is saved completely or not at all, and one recipe's error does not stop the others.
- If the answer is lost, **Save again** sends the same file with the same key: recipes already saved are returned, not saved twice.
- Saved recipes have no Recipe Request. Their PIC is the person who uploaded them, and the audit log has the action `Create from Excel`.
- Bulk Submit takes the user's own Draft and Returned codes (Admin: all); bulk Approve takes Pending codes and needs the NPD manager. Each code follows the rules of its own record and keeps its version check; refusals are listed by code. Returning a code, which needs a reason, is done in its own record.
- The selection covers the current page of the list, at most 200.
- Limits: 5 MB, 5,000 rows and 300 recipes in one file. Only cell values are read, never formulas.

## API

`GET /api/npd/sheets/codes/excel/template`, `POST …/excel/preview` and `POST …/excel/import?key=<uuid>` (the workbook is the request body), `POST /api/npd/sheets/codes/review`. All need edit access to Recipe Sheets. Code: `core/recipe_code_excel.py`, `core/xlsx_sheet.py`, `webapp/src/recipe-code-upload.tsx`.

## Deployment and checks

Deploy `core/` and `webapp/dist/` together, restart the API and hard-refresh.

```powershell
python tests/python/recipe_code_excel_contract.py      # desktop test DB, rolls back
npx.cmd playwright test tests/recipe-code-upload.spec.ts   # in webapp/
```
