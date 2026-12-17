# Recipe confirmation after a Packaging Request

Sales can change the recipe part of an Opportunity item while its Packaging Request is open:

- **Requires Recipe confirmation**, at the top of the Grade snapshot window
- Recipe requirements: Special comments and Sample required, with its note and date

The change is kept when the Opportunity is saved. After that the item can be selected for a Recipe Request as usual.

These stay locked while the Packaging Request is open: product, grades, quantities and packaging requirements. Shipment and costs were already editable. A linked Recipe Request still locks the grades and the Recipe confirmation; the tick is then shown but cannot be changed. Items that are no longer Draft are read-only.

Packaging is not affected: its request keeps the copy of the grades from when it was created.

## How it works

Migration 185 changes `tr_OpportunityItem_ProcessingLock` to compare the grades of `ProductGradeSnapshot` instead of the whole document. `split_shipment_edits` in `core/shipment_fields.py` saves the recipe part onto the stored grades; when the sent grades differ, the normal save and its lock apply.

## Deployment

On the VM use the [combined file](vm-upgrade-184-to-185.md). Apply `sql/185_recipe_after_packaging_request.sql` after 184, deploy the API and `webapp/dist` from the same commit, restart the API and hard-refresh.

## Checks

```powershell
python tests/python/recipe_after_packaging_request_contract.py    # real items, rolled back
npx.cmd playwright test tests/opportunity-edit.spec.ts             # in webapp/
```
