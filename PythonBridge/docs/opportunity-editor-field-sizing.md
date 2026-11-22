# Opportunity editor: field sizing

The New/Edit Opportunity dialog sizes each box by what it holds, instead of stretching every box to a grid column. Long numeric rows used to leave large empty boxes and a lot of scrolling.

## Rules (`webapp/src/entry-sizing.css`, loaded last in `styles.ts`)

| Kind | Size | Examples |
|---|---|---|
| Percentages | compact (6.75rem minimum) | Duty %, Interest %, Co-Man fee % |
| Counts and whole numbers | 9rem minimum | Annual units, Interest days, Max pallet height |
| Money and rates | 11rem minimum in Shipment/Others, 9rem in Product Info and the header | Freight (USD/cont), Shelf price, VND / USD |
| Dates | fixed 10rem | Bid open, Bid close, Estimate Delivery Date |
| Short choices | 13rem minimum (Pallet size and stacking 16rem) | Container Type, Incoterm |
| Free text | takes the remaining space | Customer, Description, Product, Special comments |

- **Labels stay on one line.** A field is as wide as the larger of its label and its minimum, so every row's labels and boxes line up.
- **Rows wrap at their natural width**, instead of stretching boxes to fill a column.
- **Composite fields share their space:** amount + currency, margin basis + value, value + calculator, choice + edit icon.
- **Below 700px**, fields share the row two per line.

The rules apply only inside `.opportunity-entry-dialog`; request editors and other screens are unchanged.

## Result (1920×1080, three-item Opportunity, all sections open)

| | Before | After |
|---|---|---|
| Dialog content height | 1,730 px | 1,493 px (−14 %) |
| Shipment / Logistics / Co-Man / Others boxes | 330 px each, 5 per row | 95–165 px, 7–9 per row |
| Exchange rate, dates | 157 px | 140–166 px |
| Annual units, Shelf price | 199 px | 126 px |
| Pallet size / stacking / height | 415 px each | 224 / 224 / 126 px, comments use the rest of the row |
| No of Primary Unit | 296 px | 126 px |

No SQL migration and no API change are required. Deploy `webapp/dist/` and have users hard-refresh.

## Verification

Run the specs that open the editor, for example:

```powershell
npx.cmd playwright test tests/shipment.spec.ts tests/requirement-sections.spec.ts tests/opportunity-edit.spec.ts
```

They check that each row is aligned, that Product Info stays on one row, and that nothing overflows at 1920px or 390px. Failures listed in `tests/quarantine.txt` predate this change.

**To size a new field:**
- A percentage without an accessible label ending in `%` can use the `entry-pct` class.
- Other fields are sized by their `inputMode` and control type.
