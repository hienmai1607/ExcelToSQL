# On hold and Abandoned

Two more stages for Opportunity items, and for the whole Opportunity. Migration `186_opportunity_on_hold_abandoned.sql`.

| Stage | Use | Rules |
| --- | --- | --- |
| On hold | The customer pauses; work may continue later | Needs a reason. **Resume** brings the item back to the stage it had before (Draft or Proposed). |
| Abandoned | The deal stops without a customer decision: no reply, the project was dropped | Needs a reason. Cannot be undone. Counts as finished, like Awarded, Lost and Canceled. |

Lost means that the customer chose someone else. Canceled means that our side stopped the item.

## One item

On the **Stage Summary** tab of the Opportunity:

- **Put on hold**, from Draft, In progress, Revising or Proposed. The item and its TCB become read-only, as for Proposed. The card shows "On hold" with the reason.
- **Resume**, from On hold.
- **Abandon**, from Draft, In progress, Revising, Proposed or On hold.
- **Cancel item** is also possible from On hold.

The children of a Mix follow their parent.

## Requests follow the item

Open Packaging and Recipe Requests of the item follow its stage. The dialog says which requests are affected.

| Item change | Its open requests | Email |
| --- | --- | --- |
| Put on hold | Show **On hold** in the request lists and in the review. The PIC and the managers cannot save, submit, approve or return them. | "Request on hold" to the PIC and the managers of that team |
| Resume | Work continues where it stopped. | "Request resumed" to the same people |
| Cancel or Abandon | Are canceled, also when they are Awaiting Sales. A Recipe Sheet that waits for approval or for Sales goes back to Returned and its request line is closed. The note says "Canceled by Sales" with the reason. | "Request canceled" to the same people |

Work that Sales already accepted is kept. One email is sent per request, with the reason, after the change is saved.

## The whole Opportunity

The Stage Summary heading has buttons for all items at once:

| Button | Result |
| --- | --- |
| Put Opportunity on hold | Every open item (Draft or Proposed) is put on hold, and the Opportunity becomes On hold. Items that are already finished keep their stage. Needs a reason. |
| Resume Opportunity | The Opportunity goes back to Draft, and every item on hold goes back to its earlier stage. |
| Abandon Opportunity | Every open or on-hold item becomes Abandoned, and the Opportunity is closed. Needs a reason. |

- While the Opportunity is on hold, nothing in it can be edited and no request can be created. Its items can only be abandoned or canceled.
- An Opportunity whose items all end Abandoned or Canceled becomes **Abandoned**. When one of them is Awarded or Lost, it becomes **Closed**. When all are Canceled, it stays **Canceled**.
- The Opportunities list can be filtered by On hold and Abandoned.
- Each change is in the stage history and the Opportunity change log, with the reason.

## How it works

- SQL: the item and Opportunity stage checks accept the new stages, and `dbo.TransactionStageTransition` lists the new steps. `usp_Opportunity_ItemStage_Transition` refuses other changes while the Opportunity is on hold (52734), and treats an Abandoned Opportunity as closed. `usp_Opportunity_HeaderStage_Transition` closes an Opportunity as Abandoned only when every item is finished, and puts it on hold only when an item is on hold (52724).
- API (`core/opportunity_stage_api.py`): `POST /api/opportunity/items/{id}/stage` with `Hold`, `Resume` or `Abandon`; `POST /api/opportunity/{id}/stage` with `Hold`, `Resume` or `Abandon` for the whole Opportunity, with its RowVersion. Resume reads the earlier stage from the stage history. A repeated request with the same RequestID is applied once. `core/request_hold.py` finds and cancels the open requests; the emails are the events `RequestsOnHold`, `RequestsResumed` and `RequestsCanceled`.
- Triggers on `PackagingConfigurationRequestItem`, `NPDRecipeRequestItem` and `NPDRecipeSheet` refuse every change to an open request whose Opportunity item is on hold (53187). The API answers 409 "Sales put this Opportunity item on hold. Its requests wait until Sales resumes it." On a Recipe Sheet only the team's work is refused (status, approval, Sales review, lines, calculation): when the NPD Manager approves or renames a shared Recipe Code, the copy into sheets that reuse it still goes through.

## Deployment

Apply `sql/186_opportunity_on_hold_abandoned.sql` after 185, deploy the API and `webapp/dist` from the same commit, restart the API and hard-refresh. The migration is rerunnable and changes no data. The three new emails are on by default; switch them off in the Email settings if they are not wanted.

## Checks

```powershell
python tests/python/opportunity_stage_desktop_contract.py   # rolls back
python tests/python/notifications_contract.py               # rolls back
npx.cmd playwright test tests/opportunity-stages.spec.ts    # in webapp/
```
