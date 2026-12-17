# VM release: migrations 184-185 (email notifications, Recipe confirmation)

The VM database must be up to date through migration **183**. If it is still at 171, first run the three files in [172-183](vm-upgrade-179-to-183.md), in order and in the same maintenance window, then this one. Deploy the application files once, from this release.

| Migration | Change |
| --- | --- |
| 184 | The email queue, with retries ([email notifications](email-notifications.md)). |
| 185 | Recipe confirmation can be changed while a Packaging Request is open ([details](recipe-after-packaging-request.md)). |

No business data is changed. Power Automate settings are not deployed.

## Steps

1. Back up the application database. Keep a copy of the current `core/`, `templates/` and `webapp/dist/` folders.
2. Stop the API service and all of its worker processes.
3. Run `sqlcmd -b -S YOUR_SERVER -d YOUR_DATABASE -i upgrade_184_to_185_vm.sql`, or open it in SSMS SQLCMD mode, against the application database. It must end with `Upgrade 184-185 verified. Deploy matching application files before restarting.` After an error, fix the cause and run the whole file again. An error that starts with `Nothing was applied` left the database as it was.
4. Replace `core/`, `templates/` and `webapp/dist/` from the same commit. Replace the whole `webapp/dist/` folder, because its file names change with each build. Keep VM settings, credentials and service configuration.
5. Restart the API and its workers. Users hard-refresh their browsers (Ctrl+F5).

To go back, restore the database backup together with the old folders.

## Turn on emails for UAT, with real recipients

1. Compare `SELECT UserName FROM dbo.Users WHERE IsActive=1 ORDER BY UserName;` with the real mail addresses: the email goes to `UserName@<email domain>`. Deactivate test users, and check who has Packaging Manager and NPD Manager access, because all of them get the manager emails.
2. Create the flow, or add `bcc` to an older one ([how](email-notifications.md#create-the-flow)).
3. In **Administrator > Power Automate > Email notifications** enter the URL, the email domain, **BCC every email to**, **Text before the subject** = `[TEST]` and **App address for links** (the address users open). Leave **Send everything to (test mode)** blank.
4. Save, **Send test** to yourself, and check that the blind copy arrives too. Then select **Turned on** and save.

The VM needs outbound HTTPS access to Power Automate.

## Validation

`python tests/python/vm_upgrade_184_to_185_contract.py` checks the embedded source and guards, and applies the migrations twice in a rolled-back transaction on the desktop `test` database.

Regenerate the file with `scripts/Build-VMUpgrade184To185.ps1`; it never connects to a database.
