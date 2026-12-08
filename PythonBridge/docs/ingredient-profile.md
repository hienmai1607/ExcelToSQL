# Ingredient profile

The fields of the "Ingredients (All Factory)" workbook in Ingredients Master. Enter them in the form or with Excel Local Update; there is no separate workbook import. Migrations `167_ingredient_profile.sql` and `168_ingredient_certificates_markets.sql`.

## Ingredient record

Each ingredient is one material from one vendor. The record has these tabs:

- **General**: group, qualification (Official, Reserve, Obsolete, Testing), vendor and its NPD Code, manufacturer, No, Internal code, SAP code, Internal SPEC, SAP name and code per factory, awarded SKUs.
- **Composition & allergens**: allergens, composition, additives, treatments, vegan and vegetarian.
- **Specification & safety**: shelf life, moisture, storage, packing and food safety control.
- **Certificates**: one line each for HACCP, SQF, ISO 9001, ISO 22000, FSSC 22000, BRC, Halal, Kosher, Organic (EU, NOP, JAS) and RSPO, with expiry date, status, agency, name on certificate and note. Other certificates are text.
- **Documents**: what was received for each document or statement (Y, SPEC, Not applicable...).
- **Markets**: markets it complies and does not comply with, dosage and label names, as text.

NPD owns this master. Anyone with Ingredients edit access (NPD and NPD Manager by default) maintains every tab and can add a new vendor. Vendors are the shared Vendors list; editing or blocking a vendor still needs Vendors edit access.

Rules:

- **An active ingredient needs a vendor, and that vendor needs an NPD Code.** This is checked on every save in the workbench and in Excel Local Update. Blocked ingredients can be saved without one. Active ingredients saved earlier without a vendor stay usable and show Vendor under Missing information; their next save needs it.
- **Pricing uses this vendor.** Ingredient Pricing and direct ingredient prices in a Recipe Sheet show it and cannot change it, also in Excel and on the server. Only an ingredient without a vendor still asks for one. After the vendor of an ingredient changes, its existing prices keep the earlier vendor until they are next saved as Active; blocking one keeps its history.
- A new ingredient starts with Base UoM KG, and a new price with price unit KG.
- NPD Code is the same field here and in [Vendors](vendor-master.md#npd-code).
- Allergens are **Not reviewed**, **None** or **Contains**. Blank never means "none". Peanut is included, and the workbook's shared columns (Crustaceans/Fish, Beef/Tomato/Mango, Tree nut/Coconut) are separate allergens. The list is `dbo.IngredientAllergenType`.
- **Internal code** is calculated with the workbook formula: `RM.` + group code + `-` + No (4 digits) + `-` + the vendor's NPD Code, e.g. `RM.FLV-0446-SLA`. It is blank until all three are entered and follows later changes to them. No is automatic (highest + 1) unless NPD types a free number.
- Group comes from the Ingredient Group master (migration 170).
- Internal code replaces the generated `ING-…` code on this master, in Ingredient Pricing and in recipes. See [Recipe Codes](recipe-codes.md).
- Descriptions, SAP codes and No are unique. NPD Codes are not: several vendors may share one.
- The profile has its own `RowVersion`. Recipe Codes capture the version of `dbo.NPDIngredient`, so editing only the profile does not mark open sheets as changed.
- A certificate is Expired after its expiry date and Expiring soon in the last 60 days (Vietnam time). Suitable, Not certified, Not required and Out of scope are not checked. The list shows and filters by this.
- Qualification, allergens, certificates and markets are information in this master only. They do not block or change pricing, Recipe Codes or TCB.

The list searches anywhere in the name, codes, supplier and origin, and filters by group, qualification, certificates and allergen. Missing information lists what is still blank. Users with a saved layout see the new columns and filters after Reset layout, or by ticking them in Layout options.

Excel Local Update maintains the same fields; see [Ingredients Master and Ingredient Pricing Excel](npd-master-excel-workbench.md#ingredient-profile-columns).

## Salt and oil

Salt and oil are ordinary ingredients in the Recipe Code, costed in Seasoning. Process Types therefore have one "Seasoning process" option instead of Salt, Oil and Seasoning. The migration removes the Salt and Oil mappings, which had no effect on cost (see [Fixed Seasoning in Recipe Info](fixed-seasoning-recipe-info.md)). `dbo.RecipeComponent` keeps its three rows for saved history.

## Deployment and checks

Apply migrations 167 to 171 after 166 (on the VM with the [combined file](vm-upgrade-167-to-171.md)), deploy `core/`, `templates/Packaging_Master_Local_Update.xlsm` and `webapp/dist/` together, restart the API and hard-refresh the browser. The new API reports 503 on Ingredients Master until they are applied.

```powershell
python tests/python/npd_master_excel_contract.py
python tests/python/ingredient_profile_desktop_contract.py   # desktop test DB, rolls back
npx.cmd playwright test tests/ingredient-profile.spec.ts    # in webapp/
```
