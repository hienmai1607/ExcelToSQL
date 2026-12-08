# VM release: migrations 167-171 (Ingredient profile, Recipe Codes, NPD masters)

The VM database must be up to date through migration **166**. Run one file: [upgrade_167_to_171_vm.sql](../sql/deploy/upgrade_167_to_171_vm.sql).

| Migration | Change |
| --- | --- |
| 167 | Ingredient profile, allergens, factory SAP codes and the NPD Code of a vendor. Removes the unused Salt and Oil mappings of Process Types. |
| 168 | Ingredient certificates, documents and markets. |
| 169 | Recipe Categories and Recipe Codes. Numbers existing ingredients; descriptions become unique. |
| 170 | NPD Category and Ingredient Group masters, Recipe Codes without a request. Roles that edit Ingredients or Recipe Sheets get access to the matching master. |
| 171 | Recipe Sheets keep their `RCP-` number. |

Existing recipes, prices and TCB data are not changed.

## Before you start

Ingredient descriptions must be unique. Check on the VM and rename any duplicates in Ingredients Master while the current version is still running:

```sql
SELECT Description,COUNT(*) FROM dbo.NPDIngredient GROUP BY Description HAVING COUNT(*)>1;
```

The file checks this first and applies nothing if it finds duplicates.

## Steps

1. Back up the application database. Keep a copy of the current `core/`, `templates/` and `webapp/dist/` folders.
2. Stop the API service and all of its worker processes.
3. Run `sqlcmd -b -S YOUR_SERVER -d YOUR_DATABASE -i upgrade_167_to_171_vm.sql`, or open it in SSMS SQLCMD mode, against the application database. It must end with `Upgrade 167-171 verified. Deploy matching application files before restarting.` After an error, fix the cause and run the whole file again.
4. Replace `core/`, `templates/` and `webapp/dist/` from the same commit. Keep VM settings, credentials and service configuration.
5. Restart the API and its workers. Users hard-refresh their browsers (Ctrl+F5) and download new Ingredients, Ingredient Pricing and Vendors workbooks.

To go back, restore the database backup together with the old folders.

## After the upgrade

- Enter the **NPD Code** of each ingredient vendor in Vendors, then choose the vendor of each ingredient. Existing active ingredients without one stay usable, but their next save needs it.
- Open Recipe Sheets need a Category and NPD Description before they can be submitted or approved.
- Submit and Approve refuse an ingredient at 0%.
- Users with a saved layout see new Ingredients Master columns after Reset layout.

Sign-in with a typed user ID from testers' own PCs: [Testing from other PCs](authentication-and-deployment.md#testing-from-other-pcs).

Details: [Ingredient profile](ingredient-profile.md), [Recipe Codes](recipe-codes.md), [NPD recipes](npd-recipes.md), [Vendors](vendor-master.md).

## Validation

`python tests/python/vm_upgrade_167_to_171_contract.py` checks the embedded source and guards, and applies the migrations twice in a rolled-back transaction on the desktop `test` database. On 2026-12-08 the file was also run with `sqlcmd` on a temporary copy taken back to 166: the duplicate check, the first run and a rerun.

Regenerate the file with `scripts/Build-VMUpgrade167To171.ps1`; it never connects to a database.
