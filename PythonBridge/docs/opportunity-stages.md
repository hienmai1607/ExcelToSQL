# Opportunity stages

Sales records the result of each item on the **Stage Summary** tab. Click the Stage of an Opportunity in the list to open it. The buttons need edit access to Opportunities.

| Button | From | Result |
| --- | --- | --- |
| Mark as Proposed | Draft | The item and its TCB become read-only |
| Back to Draft | Proposed | The item and its TCB can be edited again |
| Awarded | Proposed | Cannot be undone |
| Lost | Proposed | Needs a reason; cannot be undone |
| Put on hold | Draft or Proposed | Needs a reason. The item and its TCB become read-only |
| Resume | On hold | Back to the stage the item had before |
| Abandon | Draft, Proposed or On hold | Needs a reason; cannot be undone |
| Cancel item | Draft, Proposed or On hold | Needs a reason; cannot be undone |
| Close Opportunity | every item Awarded, Lost, Canceled or Abandoned | Cannot be undone |

The whole Opportunity can also be put on hold, resumed or abandoned: see [On hold and Abandoned](opportunity-on-hold-abandoned.md).

- The Opportunity stays in Draft until it is closed, so items that are not yet proposed can still be edited.
- The children of a Mix follow their parent.
- Closing an Opportunity whose items are all Canceled makes it Canceled instead of Closed. When they are all Abandoned or Canceled, it becomes Abandoned.
- Mark as Proposed, Awarded, Lost and Cancel item warn about open Packaging or Recipe Requests. Mark as Proposed also warns when the TCB Review is not complete. The warnings do not block the change.

## How it works

`POST /api/opportunity/items/{id}/stage` and `POST /api/opportunity/{id}/close` (`core/opportunity_stage_api.py`) run the existing `usp_Opportunity_ItemStage_Transition` and `usp_Opportunity_HeaderStage_Transition` steps in one transaction, for example Draft, In progress, Proposed. Every step stays in the stage history. A stale version is refused, and a retry with the same request ID is applied once.

## Deployment

No SQL migration required. Deploy the API and `webapp/dist` from the same commit, restart the API and hard-refresh the browser.

## Checks

```powershell
python tests/python/opportunity_stage_desktop_contract.py   # rolls back
npx.cmd playwright test tests/opportunity-stages.spec.ts    # in webapp/
```
