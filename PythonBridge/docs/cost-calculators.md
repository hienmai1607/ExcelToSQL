# Cost calculators (180)

In the Opportunity item, these costs are entered in a calculator, as Duty % and WH Cost already were:

- **Logistics:** Fobbing, Freight, Import clearance, Port - WH, Overage, Shortage & Damage %
- **Co-Man:** WH - Co-Man WH, Co-Man Overhead, Freight to Customer, Spoilage Allowance %, Payment Term %, Co-Man fee %, Broker Fee %
- **Others:** Initial Design, Other fixed costs

## Use

Click anywhere in the box to open its calculator. It starts with one line named after the cost, so a single amount needs only the number and **Apply**. Enter in the last amount adds a line. Each line needs a name and an amount with up to two decimals; percentages may total at most 100%. Applying with no amount clears the cost. Cancel keeps the earlier value.

The box shows the total and its unit. Costs in customer currency also show the USD value. A cost saved before this change opens as one line; nothing is rewritten until it is applied. Interest %, Interest days, Margin and Payment term are still typed directly.

## Storage

The lines are kept in `ShipmentCostInfo`, beside the totals that TCB already uses:

- `CostBreakdown` for Logistics and Co-Man, `OthersBreakdown` for Others
- format: `{"FreightUSDPerContainer":[{"Name":"Ocean freight","Amount":"1500.00"}]}`, 1 to 50 lines for each cost

Each Mix child owns its `OthersBreakdown`; Logistics and Co-Man belong to the parent. The API and `usp_OpportunityShipment_Validate` reject lines that do not add up to the cost. A cost typed or cleared in the Excel workbook replaces its lines. The workbook itself did not change.

## Deployment

1. Back up the database and stop the API.
2. Apply `sql/180_shipment_cost_breakdowns.sql` after 179. It changes only the validator and can be rerun.
3. Deploy the API and `webapp/dist` from the same commit, start the API and hard-refresh the browser.

Apply the migration before the new files: the old validator rejects the new lines, so Opportunity saves would fail.

## Checks

```powershell
python tests/python/shipment_cost_breakdown_contract.py
python tests/python/shipment_duty_contract.py
npx.cmd playwright test tests/shipment.spec.ts   # in webapp/
```
