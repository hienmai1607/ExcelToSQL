# Overview report

The **Overview** page (sidebar group **Reports**, address `/workbench/overview`) shows every Opportunity on one
row, with the workflow of all its items as step rings. It is read-only.

No SQL migration required.

## What a row shows

| Column | Meaning |
| --- | --- |
| Opportunity | The number. Click it to open the Opportunity. |
| Customer, Country | From the Opportunity header (Country = market). |
| Sales person | The user who created the Opportunity. |
| Status | Work status (below), with Late and a short note, the item count and the bid close date. |
| Progress | Finished steps / related steps for all items, in %. |
| Waiting on | Who must act next (Sales, Packaging Manager, Packaging team, NPD Manager, NPD team, Customer) or On hold, with the number of items. |
| Steps | One ring per step, grouped in lanes: Product, Packaging, Recipe, TCB, Customer. |

The arrow at the start of a row opens the Opportunity's own workflow: its items and the full
**Stage Summary** (the same view as the Stage Summary tab of the Opportunity).

## Step rings

Each ring is split into one part per item (a Mix counts as one item, as on the Stage Summary tab).

- **Green**: that item finished the step.
- **Red**: not finished yet.
- **Dark red**: returned or rejected (Packaging Approved).
- **Gray**: not related, for example no recipe is needed, the item was canceled or abandoned, or the item went
  past the step (Proposed, Awarded or Lost before it).

The center shows ✓ for one finished item, `done/related` for several, and `–` when no item is related. Hover or
focus a ring for each item's state and detail (request number, stage, PIC). The **All shown** row adds up the
rings of every Opportunity in the list.

Steps: Product Review; Packaging Requested, PIC assigned, Submitted, Approved; Recipe Requested, PIC assigned,
Submitted, Approved; TCB Entries, TCB Review; Proposed; Result (Awarded or Lost). The step evidence is the same
saved evidence the Stage Summary tab uses (`item_stage_summary.py`), so the two always agree.

## Opportunity status

The Status column uses the [work status](work-status.md), the same as the Opportunity list: Not started, In work,
Ready to propose, Proposed, On hold, Awarded, Lost, Abandoned, Canceled or No items, with a red **Late** mark when the
bid close date has passed and the work is not proposed yet. The expanded row shows each item's status.

## Filters

- Sent to the API: Opportunity, Customer, Country, Sales person, Bid open from/to.
- In the page: Status (including Late), Waiting on, Step + Step status (finished / not finished / returned), and Sort (newest,
  last updated, bid close, progress, customer). The status and Waiting-on chips above the table are filters too.

One report reads at most **300** Opportunities (newest first). When there are more, the page says so and asks
for narrower filters.

## Access

The page needs Overview display access (on by default for the Opportunity scope; set it under Administrator →
page permissions) and the Opportunity scope. The rows come from the Opportunity list query
(`opportunity_views.sorted_grid`), so the usual Opportunity access rules apply.

## API

- `GET /api/overview?opportunity=&customer=&sales=&market=&bid_from=&bid_to=` →
  `{opportunities, total, limit, truncated, markets, salesPeople, steps, statuses}`.
- `GET /api/overview/{opportunity_number}/items` → the item rows for the expanded workflow.

Code: `core/overview_api.py`, `webapp/src/overview.tsx`, `webapp/src/overview.css`.

## Deployment

1. Deploy the API (`core/`) and `webapp/dist` from the same commit.
2. Restart the API; users hard-refresh.

## Verification

```powershell
python tests/python/overview_desktop_contract.py   # step rules + read of the desktop test DB
cd webapp; npx.cmd playwright test tests/overview.spec.ts
```

Then open `/workbench/overview` and check that `/api/overview` is listed in `/openapi.json`.
