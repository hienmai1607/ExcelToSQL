# Sample Tracking

NPD records each parcel of samples sent to a customer in **NPD / R&D → Sample Tracking** (`SMP-0000000001`). Migrations `173_sample_tracking.sql`, `175_sample_details.sql` (notes, dates, quantities and Mix children), `177_no_past_target_dates.sql` (planned dates) and `178_sample_ready_after_manager_approval.sql`; Recipe Code approval is migration `174_recipe_code_approval.sql` (see [Recipe Codes](recipe-codes.md#approval)).

## Sample required

Sales ticks **Sample required** on an Opportunity item:

- beside Special comments in **Recipe requirements**, also after the Recipe Request is created;
- beside Requested packaging layers in **Packaging requirements**, on the Single product or the Mix parent. It is locked with the other packaging requirements while a Packaging Request is open.

Once ticked, **Sample Note** and **Sample Date** (when the customer needs the sample) can be entered beside it. The Sample Date cannot be in the past; one already saved stays valid after it has passed. Both are optional, are locked together with the tick, and are removed when it is unticked. Packaging sees them in the **Packaging requirements** of the Packaging Request, NPD in the Recipe Request, on the Recipe Sheet and in Sample Tracking.

The **Sample** mark then shows in the Opportunity's Packaging Request and Recipe Request tabs, in Packaging Requests, Recipe Requests and on the Recipe Sheet. Changes are in the Opportunity change log. A tick does not block or start anything.

## What can be sent

| Sample | Source | When |
| --- | --- | --- |
| Recipe | Recipe Sheet linked to the item | Approved by the NPD manager, also while awaiting Sales |
| Packaging | Packaging Request of the item | Approved by the Packaging Manager, also while awaiting Sales, and confirmed **Sample ready** |

Recipes have no Sample ready tick: NPD prepares and sends them, so an approved Recipe Sheet is enough.

Packaging, Packaging Manager or Admin ticks **Sample ready** beside the item in the Packaging Request (Edit request). It can be ticked once the Packaging Manager approves the response (for a Mix, the parent and all children); it does not wait for Sales. Ticking opens **Sample Quantity** (required) and **Details Note**; **Save sample** saves them with the tick, and the **Complete Date** is the day of that save (Bangkok time). Correcting the quantity or note later keeps the date; unticking is saved at once, clears the date and keeps the details. The tick belongs to that request item, so another Opportunity that reuses the same Packaging Config is confirmed separately. A Mix is confirmed on its parent, with a quantity and note for the parent and, optionally, for each child. The Packaging Requests list then shows **Sample Ready**. Removing the tick does not change parcels already recorded.

Sales acceptance keeps the tick. If Sales returns the response, the tick is removed because the packaging can change; the quantity and note are kept, and Packaging ticks it again after the next approval.

A Packaging Config exists only once Sales accepts. Until then the sample shows its Packaging Request (`PCR-…`) with "No Packaging Config yet". A parcel sent earlier gets the config on acceptance, unless the response was returned and approved again after the sample was added: what was accepted is then not what was sent.

## The record

One record is one parcel for one customer. Its items can come from several Opportunities of that customer.

- **Header:** Customer, Market & Region, Destination, Dispatch Date, Courier Service, AWB No., Created By, Created At. Market & Region starts as the Market of the Customer master and can be changed. The customer is fixed once the record is created.
- **Recipe sample:** Opportunity / item, Recipe Code, NPD Description, Requirement, Unit Qty, Weight/Unit (g), Complete Date (optional, chosen by NPD), PIC, Requested By. Weight/Unit starts as the item's net weight.
- **Packaging sample:** Opportunity / item, Packaging Config (or Packaging Request), Quantity, Details Note, Complete Date, PIC, Requested By. Quantity and Details Note start as what Packaging entered and can be changed for the parcel; the Complete Date is Packaging's.
- **Mix:** recipes are approved per child, so recipe samples are listed under their Mix parent; ticking the parent takes every child (the newest approved sheet of each), and the children can be opened and changed one by one. A Mix packaging sample is ticked on the parent; its dropdown shows the quantity and note of each child, kept as they were when the sample was added.
- Requested By is the requester of the Recipe or Packaging Request. PIC starts as the PIC of that request and can be changed.
- Recipe Code and NPD Description are kept as they were when the sample was added.
- Once the customer is chosen, **Recipe samples** and **Packaging samples** list everything that can be sent, required samples first, with the last parcel each was sent in. Tick a row to put it in the parcel and fill in its details; required numbers have * and a red outline until they are filled in; only ticked rows are saved, and unticking one removes it from the parcel. A saved parcel shows its own samples first. Lists of more than 8 rows have a search box. A notice lists required samples that are not ready and what each waits for.
- Status is **Preparing** until there is a Dispatch Date, then **Dispatched**. A Dispatch Date needs a Courier Service and at least one sample. AWB No. can be added later.

## Access

Page `sample-tracking`: NPD, NPD Manager and Admin edit; Sales, Packaging and Packaging Manager display. 173 gives existing roles that edit Recipe Sheets edit access, and roles that see Opportunities or Packaging Requests display access.

## API

- `GET /api/sample-tracking`, `/lookups`, `/available?customer_id=`, `/{number}`
- `POST /api/sample-tracking` (with `CreationKey`) and `/{id}` (with `RowVersion`). History is in `dbo.NPDAudit`.
- `POST /api/packaging/items/{request item}/sample-ready` with `SampleReady`, the `RowVersion` (`SampleVersion` of the item) and `Items` (`ItemID`, `Quantity`, `DetailsNote` of the product or Mix parent and its children)

## Deployment and checks

Apply 172, 173 and 174 in that order (on the VM with the [combined file](vm-upgrade-172-to-174.md)), then 175 to 178 ([combined file](vm-upgrade-175-to-178.md)), deploy `core/` and `webapp/dist/` together, restart the API and hard-refresh.

```powershell
python tests/python/sample_tracking_desktop_contract.py   # desktop test DB, rolls back
python tests/python/recipe_codes_desktop_contract.py
npx.cmd playwright test tests/sample-tracking.spec.ts tests/recipe-codes.spec.ts tests/packaging-configs.spec.ts tests/recipe-components.spec.ts   # in webapp/
```
