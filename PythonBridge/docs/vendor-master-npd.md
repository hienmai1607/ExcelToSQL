# Vendor master shared with NPD

The **Vendors** page is shared by Packaging and NPD. NPD records the vendors of ingredients, and an active ingredient needs a vendor with an NPD Code, so NPD maintains vendors too.

| Role | Vendors |
|---|---|
| Packaging | View and edit (unchanged) |
| PackagingManager | View (unchanged) |
| NPD, NPDManager | View and edit: create, update, block, NPD Code, Excel Local Update, and **+ New vendor** from an ingredient |
| Admin | Everything (unchanged) |

NPD gets nothing else from Packaging: Packaging Materials, Prices and the other packaging masters keep their access. A role can still lower the Vendors page to **Display** or **None** for a user, in Administrator.

## How it is enforced

- Page defaults in `core/workspace_access.py`: `vendors` is `edit` for NPD and NPDManager.
- API: `VENDOR_SCOPES` (read) and `VENDOR_EDIT_SCOPES` (write) in `core/packaging_api.py`, used by the Vendors list, vendor batch save, inline vendor editing and the Vendor Excel workbook.
- SQL: migration `sql/172_vendor_master_npd.sql` adds two actions to `dbo.usp_Packaging_Authorize`: `VendorRead` (Packaging, PackagingManager, NPD, NPDManager) and `VendorMaintain` (Packaging, NPD, NPDManager). Admin passes both. `dbo.usp_Vendor_BatchV2` now checks `VendorMaintain` instead of `Maintain`. No data is changed.
- Workbench: the **Vendors** menu item and page are shown to NPD users.

## Deployment

1. Apply `sql/172_vendor_master_npd.sql` (requires 171; rerunnable):
   `sqlcmd -S <server> -E -C -d <db> -b -i sql/172_vendor_master_npd.sql`
2. Deploy the API and `webapp/dist` from the same commit, restart the API, and ask users to hard-refresh.

## Verification

```powershell
python tests/python/vendor_npd_access_desktop_contract.py
```

Sign in as an NPD user: **Vendors** appears in the menu, and a vendor can be created and edited. Packaging Materials and Prices stay hidden.
