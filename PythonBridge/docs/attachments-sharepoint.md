# Attachments in SharePoint (183)

Each new Packaging Request attachment is also copied to SharePoint through the **Attachments** endpoint in **Administrator > Power Automate** ([how endpoints work](webhook-endpoints.md)). The app keeps its own file, and people keep opening attachments in the app as before. The copy is one way: a change or deletion in SharePoint does not come back.

Folder and file name, for example:

```
Presales / Northstar / OPP-2026-10093 / PCR-34020 drawing.pdf
(base)     (customer) (Opportunity)    (request) (file)
```

Characters that SharePoint does not accept become `_`. A second file with the same name becomes `drawing (2).pdf`. If a customer is renamed, later files go to a folder with the new name.

## Create the flow

Use a new flow, separate from the email one.

1. Trigger **When an HTTP request is received**, **Who can trigger the flow: Anyone**, with this schema:

   ```json
   {"type":"object","properties":{"event":{"type":"string"},"id":{"type":"string"},"folder":{"type":"string"},"fileName":{"type":"string"},"contentType":{"type":"string"},"contentBase64":{"type":"string"},"customer":{"type":"string"},"opportunity":{"type":"string"},"request":{"type":"string"},"uploadedBy":{"type":"string"}}}
   ```

2. **SharePoint: Create new folder**. Choose the site and the library. Folder Path = `folder`. It creates the customer and Opportunity folders when needed.
3. **SharePoint: Create file**. Same site. Folder Path = the library, then `folder`, e.g. `/Shared Documents/` followed by `folder`. File Name = `fileName`. File Content = this expression:

   ```
   base64ToBinary(triggerBody()?['contentBase64'])
   ```

4. Last, add **Response** with status code 200. The app then knows that the file was saved. Without it the app only knows that the flow started, and a failed save is not noticed.
5. Save the flow, copy the HTTP URL, and save it in the app with an optional **Base folder**. **Send test** saves `Presales test.txt` in the folder `_Test`.

If step 2 fails because the folder already exists, set **Create file** to also run after a failed step 2 (**Configure run after**).

## When a copy fails

The attachment stays saved in the app. The Power Automate page shows how many files are not in SharePoint yet. **Copy now** sends them, including files attached before the endpoint was turned on. A file that was saved in SharePoint although the answer was lost is sent again with the same name.

Results are in `dbo.PackagingAttachmentCopy`: `Copied` (the flow answered 200), `Accepted` (202, without Response action) or `Failed` with the reason.

## Access

SharePoint has its own permissions. Anyone who can open the library sees the files, whatever their role in the app, so limit the library to the same people. The file content passes through Power Automate and may be kept in its run history; turn on **Secure inputs** in the settings of the trigger and of Create file to hide it there.

## Deployment

On the VM use the [combined file](vm-upgrade-179-to-183.md). Apply `sql/183_attachment_copies.sql` after 182, deploy the API and `webapp/dist` from the same commit, restart the API and hard-refresh.

## Checks

```powershell
python tests/python/attachment_copy_contract.py    # sends nothing; database changes roll back
npx.cmd playwright test tests/webhook-endpoints.spec.ts   # in webapp/
```
