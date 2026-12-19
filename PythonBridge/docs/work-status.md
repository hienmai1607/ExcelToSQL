# Work status

Every Opportunity and every item shows one **status** with the same words and colours on the Opportunity list,
the item grid of an Opportunity and the [Overview report](overview-report.md).

No SQL migration required.

## Why

The stored Stage only moves when Sales presses a stage button (Propose, Awarded, Lost, On hold, Abandon…). While
Packaging, Recipe and TCB work runs it stays **Draft**, so the old Stage column said "Draft" for almost every live
Opportunity. The status reads the same saved evidence as the **Stage Summary** tab instead.

## Item status

| Status | When |
| --- | --- |
| Not started | Open item, no step finished yet |
| In work | Some internal steps are still open: Product Review, Packaging, Recipe (if needed) or TCB |
| Ready to propose | Every related internal step is done; Sales can press Propose |
| Proposed | Proposed with the stage button; waiting for the customer |
| On hold, Awarded, Lost, Abandoned, Canceled | From the stage buttons |

The stage buttons always win: a Proposed item is Proposed even if a step was skipped. A Mix child shows its
parent's status, as on the Stage Summary tab.

**Late** is a separate red mark: the bid close date has passed and the item is Not started, In work or Ready to
propose.

Hover the status in the item grid to see who must act next (for example "Waiting on Packaging team").

## Opportunity status

1. The Opportunity is On hold, Abandoned or Canceled (header buttons) → that status.
2. No items → **No items**.
3. Every item is finished (Awarded, Lost, Abandoned or Canceled) → Awarded if any item is Awarded, otherwise Lost,
   then Abandoned, then Canceled. With both results the note says "1 awarded, 1 lost".
4. Every open item is On hold → **On hold**.
5. Otherwise the status of the **least advanced** open item (Not started < In work < Ready to propose < Proposed).
   A short note gives the rest, for example "1 of 2 ready" or "1 on hold".

The Opportunity is Late when one of its open items is Late. Hovering the status shows the % of steps done.

## Where it is shown

- **Opportunity list:** the column is now called **Status** (it was Stage). Clicking it still opens the Stage
  Summary. The **Status** filter offers the statuses and Late.
- **Item grid:** the item Stage column is now **Status**.
- **Overview:** the Status column, the status chips and the Status filter use the same words. The old
  "Opportunity stage" filter was removed.
- The Stage Summary tab keeps the stored stages: its buttons and history work as before.
- The Opportunity Excel workbook keeps the stored Stage column, which Local Update needs to know what can be
  edited. A Status filter saved in the layout is applied to the workbook page too; a sort on that column
  sorts by the stored stage the workbook shows.

## Filtering and sorting

Without a status filter or a sort on Status, the list pages in SQL as before and adds the status to the page it
shows. With either, the API reads the newest **300** matching Opportunities (in pages of 50), works out their
status, then filters, sorts and pages them. If more than 300 match, the list says so and asks for narrower filters.

A layout saved before this change with a stored stage in the filter (Draft, In progress, Closed) still filters on
the stored stage; the filter shows it as "Stage: Draft".

## Code

- `core/work_status.py`: the steps, item and Opportunity status, Late and `add_status` for list rows.
- `core/opportunity_views.py` `status_grid`: the Opportunity list with status, filter and sort. Used by
  `GET /api/opportunity/grid` and the Opportunity Excel page reader.
- `core/overview_api.py`: the Overview uses the same rules.
- `webapp/src/work-status.tsx` and `work-status.css`: the status pill, Late mark and note.

## Deployment

1. Deploy the API (`core/`) and `webapp/dist` from the same commit.
2. Restart the API; users hard-refresh.

## Verification

```powershell
python tests/python/overview_desktop_contract.py      # status rules, list filter/sort on the desktop test DB
python tests/python/opportunity_views_contract.py
cd webapp; npx.cmd playwright test tests/work-status.spec.ts tests/overview.spec.ts
```
