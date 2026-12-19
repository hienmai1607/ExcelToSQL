# Ingredient profile

The fields of the "Ingredients (All Factory)" workbook in Ingredients Master. Enter them in the form or with Excel Local Update; there is no separate workbook import. Migrations `167_ingredient_profile.sql`, `168_ingredient_certificates_markets.sql`, `176_ingredient_form_rules.sql`, `179_ingredient_description_vendor.sql` and `181_ingredient_moisture_text.sql`.

## Ingredient record

Each ingredient is one material from one vendor. The record has these tabs:

- **General**: group, qualification (Official or Obsolete), vendor and its NPD Code, manufacturer, No, Internal code, Internal SPEC, SAP name and code per factory, awarded SKUs.
- **Documents**: one answer (Yes, Not applicable, Asking suppliers) and comments for each document or statement. Other statements are text.
- **Composition & allergens**: allergens, composition, additives, treatments, vegan and vegetarian.
- **Specification & safety**: shelf-life (text), moisture % (text, e.g. `max 10` or `4 - 6`), storage, packing and food safety control.
- **Certificates**: one line each for HACCP, SQF, ISO 9001, ISO 22000, FSSC 22000, BRC, Halal, Kosher, Organic (EU, NOP, JAS) and RSPO, with expiry date and note. Only Halal and Kosher also have status, agency and type, and name on certificate. Other certificates are text.
- **Markets**: markets it complies and does not comply with, dosage and label names, as text.

NPD owns this master. Anyone with Ingredients edit access (NPD and NPD Manager by default) maintains every tab and can add a new vendor. Vendors are the shared Vendors list; editing or blocking a vendor still needs Vendors edit access.

Rules:

- **An active ingredient needs a vendor, and that vendor needs an NPD Code.** This is checked on every save in the workbench and in Excel Local Update. Blocked ingredients can be saved without one. Active ingredients saved earlier without a vendor stay usable and show Vendor under Missing information; their next save needs it.
- **Pricing uses this vendor.** Ingredient Pricing and direct ingredient prices in a Recipe Sheet show it and cannot change it, also in Excel and on the server. Only an ingredient without a vendor still asks for one. After the vendor of an ingredient changes, its existing prices keep the earlier vendor until they are next saved as Active; blocking one keeps its history.
- A new ingredient starts with Base UoM KG, and a new price with price unit KG.
- NPD Code is the same field here and in [Vendors](vendor-master.md#npd-code).
- Allergens are **Not reviewed**, **None** or **Contains**. Blank never means "none". Peanut is included, and the workbook's shared columns (Crustaceans/Fish, Beef/Tomato/Mango, Tree nut/Coconut) are separate allergens. The list is `dbo.IngredientAllergenType`.
- **Allergen comments** (up to 2,000 characters) sit next to the allergen status, for anything the ticks cannot say, e.g. "may contain traces of milk" or where the information came from. They can be written whatever the status is. The Recipe Code ingredient check shows them in its Allergens view, and the Excel workbook has an "Allergen comments" column.
- **Internal code** is calculated with the workbook formula: `RM.` + group code + `-` + No (4 digits) + `-` + the vendor's NPD Code, e.g. `RM.FLV-0446-SLA`. It is blank until all three are entered and follows later changes to them. No is automatic (highest + 1) unless NPD types a free number.
- Group comes from the Ingredient Group master (migration 170).
- Internal code replaces the generated `ING-…` code on this master, in Ingredient Pricing and in recipes. See [Recipe Codes](recipe-codes.md).
- **Hydrogenation follows palm oil.** Contains palm oil/fat = No sets it to Not applicable. Yes requires Non, Partly, Fully or Not recorded. The server checks this too, so an older record with palm oil and no hydrogenation asks for it on its next save.
- Qualification offers Official and Obsolete. Records saved earlier as Reserve or Testing keep that value until someone changes it.
- SAP codes are recorded per factory. The single SAP code is no longer shown or required.
- **An ingredient is unique by description and vendor** (migration 179). The same description can be recorded once for each vendor, and once without a vendor (Blocked only). Upper and lower case count as the same. The form and Excel name the existing ingredient; a unique index on `dbo.v_IngredientDescriptionVendor` enforces it.
- Where an ingredient is chosen or shown in a recipe, its vendor is added only when several ingredients share the description, e.g. "Garlic powder (Olam)". The same holds for the lists in Ingredient Pricing Excel and the Recipe Code upload; both also accept the Internal code.
- Each ingredient has its own No, so the same material from two vendors has two. NPD Codes are not unique: several vendors may share one.
- The profile has its own `RowVersion`. Recipe Codes capture the version of `dbo.NPDIngredient`, so editing only the profile does not mark open sheets as changed.
- A certificate is Expired after its expiry date and Expiring soon in the last 60 days (Vietnam time). Suitable, Not certified, Asking suppliers and Out of scope are not checked. The list shows and filters by this.
- Qualification, allergens, certificates and markets are information in this master only. They do not block or change pricing, Recipe Codes or TCB.

The list searches anywhere in the name, Internal code, factory SAP codes, supplier and origin, and filters by status, group and qualification. Missing information lists what is still blank. Users with a saved layout see the new columns and filters after Reset layout, or by ticking them in Layout options.

Excel Local Update maintains the same fields; see [Ingredients Master and Ingredient Pricing Excel](npd-master-excel-workbench.md#ingredient-profile-columns).

## Migration 176

It converts the recorded values and deletes nothing:

| Before | After |
| --- | --- |
| Document "Y" | Yes |
| Document "SPEC" | Yes, with the comment "SPEC" |
| Other document text | No answer; the text moves to the comments |
| Certificate status Not required (Halal, Kosher) | Asking suppliers |
| Status, agency and name of the other certificates | Added to their note |
| Shelf life (months) and its note | One text, e.g. "12 months; note" |
| Palm oil No with blank hydrogenation | Not applicable |

The columns `SAPCode`, `ShelfLifeMonths` and `ShelfLifeNote` keep their values in `dbo.NPDIngredientProfile` but are not used. To list single SAP codes that still need a factory: `SELECT IngredientID,SAPCode FROM dbo.NPDIngredientProfile WHERE SAPCode IS NOT NULL`.

## Allergen comments (migration 187)

`sql/187_ingredient_allergen_comments.sql` adds `AllergenComments NVARCHAR(2000) NULL` to `dbo.NPDIngredientProfile`. It needs 186, is rerunnable and changes no data. The API reports 503 on Ingredients Master until it is applied. Workbooks downloaded before it still save: they leave the comments as they are.

## Salt and oil

Salt and oil are ordinary ingredients in the Recipe Code, costed in Seasoning. Process Types therefore have one "Seasoning process" option instead of Salt, Oil and Seasoning. The migration removes the Salt and Oil mappings, which had no effect on cost (see [Fixed Seasoning in Recipe Info](fixed-seasoning-recipe-info.md)). `dbo.RecipeComponent` keeps its three rows for saved history.

## Deployment and checks

Apply migrations 167 to 171 after 166 (on the VM with the [combined file](vm-upgrade-167-to-171.md)), 176 after 175, 179 after 178 and 187 after 186. On the VM, run the [179-183 file](vm-upgrade-179-to-183.md) after the [175-178 file](vm-upgrade-175-to-178.md). Do not rerun the 167-171 file after it: that would bring back the rule of one description per ingredient. Deploy `core/`, `templates/Packaging_Master_Local_Update.xlsm` and `webapp/dist/` together, restart the API and hard-refresh the browser. The new API reports 503 on Ingredients Master until they are applied.

```powershell
python tests/python/npd_master_excel_contract.py
python tests/python/ingredient_profile_desktop_contract.py   # desktop test DB, rolls back
npx.cmd playwright test tests/ingredient-profile.spec.ts    # in webapp/
```
