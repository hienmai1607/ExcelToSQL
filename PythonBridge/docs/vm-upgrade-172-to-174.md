# VM release: migrations 172-174 (Vendors for NPD, Sample Tracking, Recipe Code approval)

The VM database must be up to date through migration **171** ([167-171](vm-upgrade-167-to-171.md)). Run one file: [upgrade_172_to_174_vm.sql](../sql/deploy/upgrade_172_to_174_vm.sql).

| Migration | Change |
| --- | --- |
| 172 | NPD and NPD Manager can read and maintain Vendors. |
| 173 | Sample Tracking (`SMP-…`), **Sample required** on Opportunity items and **Sample ready** on accepted Packaging Requests. Roles that edit Recipe Sheets can edit Sample Tracking; roles that read Opportunities or Packaging Requests can read it. |
| 174 | A Recipe Code has its own approval. Recipes approved until now stay approved. |

Existing recipes, prices and TCB data are not changed. The Recipe Code Excel upload is part of this release and needs no migration of its own.

## Steps

1. Back up the application database. Keep a copy of the current `core/`, `templates/` and `webapp/dist/` folders.
2. Stop the API service and all of its worker processes.
3. Run `sqlcmd -b -S YOUR_SERVER -d YOUR_DATABASE -i upgrade_172_to_174_vm.sql`, or open it in SSMS SQLCMD mode, against the application database. It must end with `Upgrade 172-174 verified. Deploy matching application files before restarting.` After an error, fix the cause and run the whole file again. An error that starts with `Nothing was applied` left the database as it was.
4. Replace `core/`, `templates/` and `webapp/dist/` from the same commit. Replace the whole `webapp/dist/` folder, because its file names change with each build. Keep VM settings, credentials and service configuration.
5. Restart the API and its workers. Users hard-refresh their browsers (Ctrl+F5).

To go back, restore the database backup together with the old folders.

## After the upgrade

- A Recipe Sheet that was waiting for approval now has its Recipe Code waiting too. The NPD manager approves the Recipe Code first, then the sheet.
- A Recipe Sheet cannot be submitted until its Recipe Code is approved.
- Before a mass upload of Recipe Codes, load the ingredients in Ingredients Master: the upload only accepts active ingredients.
- Users with a saved layout see new columns after Reset layout.

Details: [Vendors for NPD](vendor-master-npd.md), [Sample Tracking](sample-tracking.md), [Recipe Codes](recipe-codes.md), [Recipe Code Excel upload](recipe-code-excel.md).

## Validation

`python tests/python/vm_upgrade_172_to_174_contract.py` checks the embedded source and guards, and applies the migrations twice in a rolled-back transaction on the desktop `test` database. On 2026-12-14 the file was also run with `sqlcmd` on a temporary copy taken back to 171: the old-samples check, the first run and a rerun. Only role access to Sample Tracking was added to existing tables.

Regenerate the file with `scripts/Build-VMUpgrade172To174.ps1`; it never connects to a database.
