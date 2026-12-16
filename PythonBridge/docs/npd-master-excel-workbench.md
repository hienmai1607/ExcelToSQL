# Ingredients Master and Ingredient Pricing Excel Local Update

Open **Ingredients Master** or **Ingredient Pricing** in the NPD workspace and choose the **Excel local template** icon.

Downloads:
- Ingredients_Master_Local_Update.xlsm
- Ingredient_Pricing_Local_Update.xlsm

Users with edit access receive the macro workbook. Users with display-only access keep the static current-view `.xlsx` export. The workbook preserves the current web column order, sort, search/status filters and page. Ingredients always shows Internal code as the first column.

Both files use the shared master workbook engine (templates/Packaging_Master_Local_Update.xlsm, module modPackagingMasterLocal) and its Controls sheet: Save, Refresh, Filter, Previous, Next and New record. Commands, colors, retry protection and the 500-row limit match [Packaging Material and Pricing](packaging-master-excel-workbench.md).

## Fields

| Workbook | Required (*) | Optional editable | Display only |
| --- | --- | --- | --- |
| Ingredients | Description | Base UoM (blank = KG), Grade/ type/ nature, Origin, Status and the profile columns below | Internal code, Certificates summary, Missing information, audit fields |
| Ingredient Pricing | Ingredient (description), Price, Currency, Price unit, Quantity from, Effective from | Vendor (see below), Quantity to, Effective to, Currency units per USD, Status | Internal code, Ingredient base UoM, audit fields |

- Base UoM and Price unit dropdowns list only active Weight/Mass units, as the web editor requires.
- Ingredient, Vendor and Currency must match existing master records. Ingredients are chosen by description. When several vendors supply that description, choose the name with the vendor, enter the Internal code, or fill in Vendor. Pricing requires an active ingredient and vendor.
- Pricing uses the vendor in Ingredients Master: leave Vendor blank. Another vendor is rejected. Enter one only for an ingredient that has none.
- Quantities are in the ingredient base UoM. Quantity to is exclusive. Blank optional values remain null. Decimals are sent as text, so stored precision is kept.
- Dates use YYYY-MM-DD or real Excel date cells. Bare date serials are rejected at the API.
- Use Status = Block to block a record. There is no physical delete.
- Additional Controls filters: Created by (both); Ingredient (description or Internal code), Currency code and Effective on (Pricing only).

## Ingredient profile columns

Every editable ingredient field is visible, whatever the web layout; the description stays in view while scrolling. Cells are formatted as text, so codes keep leading zeros.

- **Group, Vendor, Qualification, Hydrogenation, document answers and Y/N fields** are dropdowns.
- **Palm oil** N sets Hydrogenation to Not applicable; Y needs Non, Partly, Fully or Not recorded.
- **Allergens** is text: `None`, `Not reviewed`, or names separated by commas with an optional detail, e.g. `Milk, SO2 (Max 30 ppm)`. Unknown names and a cleared cell are rejected.
- **New vendor name** adds the vendor to Vendors and uses it. Rows in one save may share the same new name.
- **NPD Code** changes the code for all ingredients of that vendor. It cannot be cleared here.
- An **Active** row needs a vendor with an NPD Code; otherwise that row is rejected.
- **No** is the number in the Internal code. Blank on a new row takes the next number; the Message column shows the code.
- **SAP name and code** have one pair of columns per factory.
- **Certificates** have an expiry column, as YYYY-MM-DD or a real date pasted from another workbook, and a note. Halal and Kosher also have status, agency and name.
- **Documents** have an answer and a comments column each. **Shelf-life and markets** are text columns.
- A row with more text than Excel can hold shows "Too long for Excel" in its longest fields. Those stay unchanged and are edited in the workbench.

`_RowVersion` holds the ingredient and profile versions together. Only changed cells are sent, and a profile-only edit keeps the version captured by Recipe Codes. Migration 176 changed these columns, so the template version is `master-6`. Workbooks of **every** master downloaded before it can refresh but not save: download a fresh one.

The API sends JSON as `charset=utf-8`. Without it Excel showed Vietnamese text as "Hiá»n" after Refresh; this also corrects Refresh in workbooks already downloaded. Refresh keeps rows at one line.

The template must be deployed with `core`: its macro now compares line breaks correctly, and the older one reports multi-line cells as edited.

## Rules and permissions

Save checks NPD edit access for the page (`ingredients` / `ingredient-prices`). It then calls the same NPD save functions as the web editor, so the NPD workspace lock, RowVersion checks, NPDAudit snapshots, the fixed Base UoM once pricing exists, and same-vendor overlap blocking all apply unchanged. Each row succeeds or fails independently, and messages are reported per row.

## Deployment

No SQL migration is required (NPD migrations 154–157 must already exist). Deploy `core` (new npd_master_excel.py plus the updated packaging_master_excel_api.py), the rebuilt templates/Packaging_Master_Local_Update.xlsm and `webapp/dist`, then restart the API. The template version is `master-6` since migration 176.

Rebuild and re-sign the template under company VBA policy:

    powershell -File scripts/build_packaging_master_local_template.ps1

Checks:
- tests/python/npd_master_excel_contract.py
- webapp/tests/npd-master-excel.spec.ts
- scripts/test_packaging_master_local_template.ps1 -WorkbookPath <downloaded ingredient workbook> (read-only Refresh/New record VBA check)
