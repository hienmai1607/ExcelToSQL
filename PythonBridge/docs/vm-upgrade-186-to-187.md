# VM release: migrations 186-187 (On hold / Abandoned, Allergen comments, Overview, work status)

The VM database must be up to date through migration **185**. If it is older, first run the earlier files in order, in the same maintenance window: [172-174](vm-upgrade-172-to-174.md), [175-178](vm-upgrade-175-to-178.md), [179-183](vm-upgrade-179-to-183.md), [184-185](vm-upgrade-184-to-185.md), then this one. Deploy the application files once, from this release.

| Migration | Change |
| --- | --- |
| 186 | On hold and Abandoned for items and whole Opportunities; open requests follow the item ([details](opportunity-on-hold-abandoned.md)). |
| 187 | Allergen comments on the Ingredient profile ([details](ingredient-profile.md#allergen-comments-migration-187)). |

The same application files also bring the [Overview report](overview-report.md) and the [work status](work-status.md). Neither needs a migration.

No business data is changed. 186 widens the two stage checks, adds stage transitions and adds three triggers; 187 adds one column.

## Steps

1. Back up the application database. Keep a copy of the current `core/`, `templates/` and `webapp/dist/` folders.
2. Stop the API service and all of its worker processes.
3. Run `sqlcmd -b -S YOUR_SERVER -d YOUR_DATABASE -i upgrade_186_to_187_vm.sql`, or open it in SSMS SQLCMD mode, against the application database. It must end with `Upgrade 186-187 verified. Deploy matching application files before restarting.` After an error, fix the cause and run the whole file again. An error that starts with `Nothing was applied` left the database as it was.
4. Replace `core/`, `templates/` and `webapp/dist/` from the same commit. Replace the whole `webapp/dist/` folder, because its file names change with each build. Keep VM settings, credentials and service configuration.
5. Restart the API and its workers. Users hard-refresh their browsers (Ctrl+F5).

To go back, restore the database backup together with the old folders.

## Check after the upgrade

- **Reports > Overview** opens and lists the Opportunities.
- The Opportunity list shows a **Status** column (In work, Ready to propose…) instead of Stage.
- An Ingredient shows **Allergen comments** beside the allergen status.
- The Stage Summary tab of an open item offers **On hold** and **Abandon**.

## Validation

`python tests/python/vm_upgrade_186_to_187_contract.py` checks the embedded source and guards, and applies the migrations twice in a rolled-back transaction on the desktop `test` database.

Regenerate the file with `scripts/Build-VMUpgrade186To187.ps1`; it never connects to a database.
