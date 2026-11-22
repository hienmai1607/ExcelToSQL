# VM release: migration 164 (Process Type Default Recipes)

The VM database must be up to date through migration **163**. If it isn't, run [upgrade_160_to_163_vm.sql](vm-upgrade-160-to-163.md) first. Then run [upgrade_164_vm.sql](../sql/deploy/upgrade_164_vm.sql).

| Migration | Change |
| --- | --- |
| 164 | Adds `ProcessDefaultRecipe`, `ProcessDefaultRecipeItem` and a total-check trigger: one Default Recipe per Process Type and Grade (All grades as fallback). See [Default Recipes](process-default-recipe.md). |

The migration adds tables and a trigger. Its only data change is a backfill: a Loss Process Master row for any Default Recipe that lacks one. A new VM has no defaults yet, so nothing is added there. It is rerunnable and stops on error in SQLCMD mode.

## Steps

1. Back up the application database. Keep a copy of the current `core/` and `webapp/dist/` folders.
2. Stop the API service and all of its worker processes.
3. Run `sqlcmd -b -S YOUR_SERVER -d YOUR_DATABASE -i upgrade_164_vm.sql`, or open it in SSMS SQLCMD mode, against the application database. It should end with `Upgrade 164 verified. Deploy matching application files before restarting.`
4. Copy `core/` and `webapp/dist/` from the same commit. Keep VM settings, credentials and service configuration.
5. Restart the API and its workers. Users hard-refresh their browsers (Ctrl+F5).

## What users see

- Recipe Details has a **Loss (%)** column on every line. Each line follows the level Loss until it is edited; edited lines are highlighted and can be reset.
- A level's default Loss now falls back to the Process Type Master's own Loss % when there is no grade-specific or All grades row.
- Choosing a Process Type fills the level from its Default Recipe (the nut's exact grade first, then All grades), or asks before replacing existing lines.
- NPD Managers and Admin can save a level's lines as the Default Recipe for the nut's grade or All grades, using the Save icon next to Process type.
- Line 1 of each level is display-only and always takes 100% minus the ingredient lines.
- Loss Process Master shows each row's Default Recipe. Saving a default for a Grade + Process Type without a row creates that row, with the loss that already applied. Process Types no longer shows Recipe Components.
- The Recipe Components master page is removed from the menu and from role permissions. Salt, Oil and Seasoning remain a fixed catalog used by TCB.
- Full view moves Ingredient Loss, Buffer Ratio and Total Qty right after Ratio.
- Recipe Sheets save without prices; prices are required only on Submit for approval. Price Ready sheets hide Cost of FG, Cost of FG with Buffer and Loss by value (see [NPD recipes](npd-recipes.md)).

## Validation

`python tests/python/vm_upgrade_164_contract.py` checks the embedded source, the guards and the final verification. It also applies the bundle twice in a rolled-back transaction on the desktop `test` database and compares data hashes.

Regenerate the bundle with `scripts/Build-VMUpgrade164.ps1`; it never connects to a database.
