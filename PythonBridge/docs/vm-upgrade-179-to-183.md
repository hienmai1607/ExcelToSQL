# VM release: migrations 179-183 (ingredient uniqueness, cost calculators, moisture text, Power Automate)

The VM database must be up to date through migration **178**. If it is still at 171, run these files in order, in the same maintenance window and with one deployment of the application files of this release:

1. [upgrade_172_to_174_vm.sql](../sql/deploy/upgrade_172_to_174_vm.sql) ([172-174](vm-upgrade-172-to-174.md))
2. [upgrade_175_to_178_vm.sql](../sql/deploy/upgrade_175_to_178_vm.sql) ([175-178](vm-upgrade-175-to-178.md))
3. [upgrade_179_to_183_vm.sql](../sql/deploy/upgrade_179_to_183_vm.sql)

If `179_ingredient_description_vendor.sql` was already run on its own, run the third file as it is: 179 then changes nothing.

| Migration | Change |
| --- | --- |
| 179 | An ingredient is unique by description and vendor. |
| 180 | Calculator lines for the Logistics, Co-Man and Others costs ([cost calculators](cost-calculators.md)). |
| 181 | Moisture % of an ingredient is text. Saved numbers keep their value. |
| 182 | Power Automate endpoints kept by an Administrator ([endpoints](webhook-endpoints.md)). |
| 183 | Which attachments were copied to SharePoint ([attachments](attachments-sharepoint.md)). |

The release also has the [stage buttons](opportunity-stages.md) for Sales, which need no migration. Opportunities, requests, recipes, prices and TCB data are not changed.

## Steps

1. Back up the application database. Keep a copy of the current `core/`, `templates/` and `webapp/dist/` folders.
2. Stop the API service and all of its worker processes.
3. Run `sqlcmd -b -S YOUR_SERVER -d YOUR_DATABASE -i upgrade_179_to_183_vm.sql`, or open it in SSMS SQLCMD mode, against the application database. It must end with `Upgrade 179-183 verified. Deploy matching application files before restarting.` After an error, fix the cause and run the whole file again. An error that starts with `Nothing was applied` left the database as it was.
4. Replace `core/`, `templates/` and `webapp/dist/` from the same commit. Replace the whole `webapp/dist/` folder, because its file names change with each build. Keep VM settings, credentials and service configuration.
5. Restart the API and its workers. Users hard-refresh their browsers (Ctrl+F5).

To go back, restore the database backup together with the old folders.

## After the upgrade

- Nothing is sent to Power Automate until an Administrator saves and turns on an endpoint in **Administrator > Power Automate**. The VM needs outbound HTTPS access to it. Set **App address for links** to the address that users open, and keep test mode on until the emails look right.
- Test sign-in has no password, so anyone on a listed PC can act as Admin and change the endpoints. Move to real sign-in before real use.

## Validation

`python tests/python/vm_upgrade_179_to_183_contract.py` checks the embedded source and guards, and applies the migrations twice in a rolled-back transaction on the desktop `test` database. On 2026-12-17 the files were also run with `sqlcmd` on a temporary restore of a December 8 backup: 167-171, the refusal before 178, 172-174, 175-178, 179-183 and a rerun of 179-183. The result had the same procedures and columns as the desktop database.

Regenerate the file with `scripts/Build-VMUpgrade179To183.ps1`; it never connects to a database.
