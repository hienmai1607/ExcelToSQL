# VM release: migrations 175-178 (sample details, Ingredients Master rules, planned dates, Sample ready)

The VM database must be up to date through migration **174**. If it is still at 171, first run [upgrade_172_to_174_vm.sql](../sql/deploy/upgrade_172_to_174_vm.sql) ([172-174](vm-upgrade-172-to-174.md)), then [upgrade_175_to_178_vm.sql](../sql/deploy/upgrade_175_to_178_vm.sql), in the same maintenance window and with one deployment of the application files of this release.

| Migration | Change |
| --- | --- |
| 175 | Sample Note and Sample Date on Opportunity items; sample quantity and details per packaging item and Mix child; Complete Date in Sample Tracking. |
| 176 | Ingredients Master: document answers are Yes, Not applicable or Asking suppliers, with comments; shelf life is one text field; only Halal and Kosher keep a certificate status, agency and name. |
| 177 | Sample Date, Estimate Delivery Date and Response due cannot be in the past. Dates already saved stay valid. |
| 178 | **Sample ready** can be ticked once the Packaging Manager approves, without waiting for Sales. |

Migration 176 converts saved ingredient answers: "Y" becomes Yes, "SPEC" becomes Yes with the comment SPEC, other text moves to the comments, and certificate details other than Halal and Kosher move to their note. Sample ready answers are kept. Recipes, prices, Opportunities and TCB data are not changed.

## Steps

1. Back up the application database. Keep a copy of the current `core/`, `templates/` and `webapp/dist/` folders.
2. Stop the API service and all of its worker processes.
3. Run `sqlcmd -b -S YOUR_SERVER -d YOUR_DATABASE -i upgrade_175_to_178_vm.sql`, or open it in SSMS SQLCMD mode, against the application database. It must end with `Upgrade 175-178 verified. Deploy matching application files before restarting.` After an error, fix the cause and run the whole file again. An error that starts with `Nothing was applied` left the database as it was.
4. Replace `core/`, `templates/` and `webapp/dist/` from the same commit. Replace the whole `webapp/dist/` folder, because its file names change with each build. Keep VM settings, credentials and service configuration.
5. Restart the API and its workers. Users hard-refresh their browsers (Ctrl+F5).

To go back, restore the database backup together with the old folders: the application of 174 does not work with the database of 178.

## After the upgrade

- Download new Ingredients and Packaging master Local Update workbooks. Older downloads are refused.
- Packaging can tick Sample ready on requests that are Awaiting Sales.

Details: [Sample Tracking](sample-tracking.md), [Ingredient profile](ingredient-profile.md), [Planned dates](opportunity-estimate-delivery-date.md#planned-dates-cannot-be-in-the-past).

## Validation

`python tests/python/vm_upgrade_175_to_178_contract.py` checks the embedded source and guards, and applies the migrations twice in a rolled-back transaction on the desktop `test` database. On 2026-12-15 both files were also run with `sqlcmd` on a temporary restore of a 171 backup: the refusal before 174, 172-174, 175-178 and a rerun of 175-178. The result had the same procedures and columns as the desktop database.

Regenerate the file with `scripts/Build-VMUpgrade175To178.ps1`; it never connects to a database.
