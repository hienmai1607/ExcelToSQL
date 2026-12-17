import {useState} from 'react';
import {ApiError, call, type Row} from './api';
import {newId} from './id';
import {ErrorNote, Modal} from './ui';

type Action = 'Propose' | 'Award' | 'Lose' | 'Reopen' | 'Cancel';
const actions: Record<Action, {button: string; title: string; text: string; from: string[]; reason?: boolean}> = {
  Propose: {
    button: 'Mark as Proposed',
    title: 'Mark this item as Proposed?',
    text: 'The proposal was sent to the customer. The item and its TCB become read-only. Use Back to Draft to change them.',
    from: ['Draft', 'In progress', 'Revising']
  },
  Award: {
    button: 'Awarded',
    title: 'Mark this item as Awarded?',
    text: 'The customer accepted the proposal. This cannot be undone.',
    from: ['Proposed']
  },
  Lose: {
    button: 'Lost',
    title: 'Mark this item as Lost?',
    text: 'The customer declined the proposal. This cannot be undone.',
    from: ['Proposed'],
    reason: true
  },
  Reopen: {
    button: 'Back to Draft',
    title: 'Move this item back to Draft?',
    text: 'The item and its TCB can be edited again. Mark it as Proposed again after the changes.',
    from: ['Proposed', 'In progress', 'Revising']
  },
  Cancel: {
    button: 'Cancel item',
    title: 'Cancel this item?',
    text: 'The item is no longer needed. This cannot be undone.',
    from: ['Draft', 'In progress', 'Revising', 'Proposed'],
    reason: true
  }
};
const finished = (row: Row) => ['Awarded', 'Lost', 'Canceled'].includes(String(row.ItemStage));

/** Confirms one stage change. A retry after a lost answer sends the same RequestID, so it is applied once. */
function StageDialog({
  title,
  text,
  warnings,
  reason: needsReason,
  confirm,
  send,
  onClose,
  onDone
}: {
  title: string;
  text: string;
  warnings: string[];
  reason?: boolean;
  confirm: string;
  send: (body: {RequestID: string; Reason: string | null}) => Promise<unknown>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [requestID] = useState(newId),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [unsure, setUnsure] = useState(false),
    [error, setError] = useState('');
  // After a lost answer the change may be saved, so leaving the dialog reloads the Opportunity.
  const leave = unsure ? onDone : onClose;
  async function submit() {
    setBusy(true);
    setError('');
    try {
      await send({RequestID: requestID, Reason: reason.trim() || null});
      onDone();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      setUnsure(status < 400 || status >= 500 || status === 408);
      setError(e instanceof Error ? e.message : 'Could not change the stage.');
      setBusy(false);
    }
  }
  return (
    <Modal label={title} className="dialog sales-decision-dialog" onClose={() => !busy && leave()}>
      <h2>{title}</h2>
      <p>{text}</p>
      {warnings.map(warning => (
        <p key={warning} className="notice" role="note">
          {warning}
        </p>
      ))}
      <label>
        {needsReason ? 'Reason *' : 'Note (optional)'}
        <textarea
          aria-label="Stage reason"
          aria-required={!!needsReason}
          aria-invalid={!!needsReason && !reason.trim()}
          rows={3}
          maxLength={500}
          disabled={busy || unsure}
          value={reason}
          onChange={e => setReason(e.target.value)}
        />
      </label>
      <ErrorNote value={error} />
      <div className="actions">
        <button type="button" disabled={busy} onClick={leave}>
          {unsure ? 'Close and refresh' : 'Go back'}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || (needsReason && !reason.trim())}
          onClick={() => void submit()}
        >
          {busy ? 'Saving…' : unsure ? 'Try again' : confirm}
        </button>
      </div>
    </Modal>
  );
}

/** Stage buttons of a Single item or Mix parent; the children of a Mix follow their parent. */
export function ItemStageActions({row, items, onDone}: {row: Row; items: Row[]; onDone: () => void}) {
  const [action, setAction] = useState<Action | null>(null);
  const stage = String(row.ItemStage ?? 'Draft'),
    family = [row, ...items.filter(i => Number(i.ParentItemID) === Number(row.ItemID))];
  const available = (Object.keys(actions) as Action[]).filter(key => actions[key].from.includes(stage));
  if (row.ParentItemID || ['Closed', 'Canceled'].includes(String(row.HeaderStage)) || !available.length) return null;
  const chosen = action && actions[action];
  return (
    <div className="stage-actions" role="group" aria-label={'Change stage of Item ' + row.ItemNumber}>
      {available.map(key => (
        <button
          key={key}
          type="button"
          className={key === 'Propose' || key === 'Award' ? 'primary' : undefined}
          onClick={() => setAction(key)}
        >
          {actions[key].button}
        </button>
      ))}
      {action && chosen && (
        <StageDialog
          key={action}
          title={chosen.title}
          text={chosen.text + (family.length > 1 ? ' This applies to the parent and all its child items.' : '')}
          warnings={action === 'Reopen' ? [] : stageWarnings(row, action)}
          reason={chosen.reason}
          confirm={chosen.button}
          send={body =>
            call(`/api/opportunity/items/${row.ItemID}/stage`, {
              ...body,
              Action: action,
              Versions: Object.fromEntries(family.map(i => [Number(i.ItemID), String(i.ItemRowVersion)]))
            })
          }
          onClose={() => setAction(null)}
          onDone={() => {
            setAction(null);
            onDone();
          }}
        />
      )}
    </div>
  );
}

/** Open work to know about before a stage change. It does not block the change. */
function stageWarnings(row: Row, action: Action) {
  let evidence: {
    TCBReviewComplete?: boolean;
    Recipe?: {Requested?: boolean; Approved?: boolean; State?: string; RequestNumber?: string};
  } = {};
  try {
    evidence = JSON.parse(String(row.StageSummaryJSON || '{}'));
  } catch {
    /* no saved progress */
  }
  const open = [];
  if (row.HasOpenPackagingRequest) open.push('Packaging Request ' + (row.OpenPackagingRequestNumber ?? ''));
  if (evidence.Recipe?.Requested && !evidence.Recipe.Approved && evidence.Recipe.State !== 'Closed')
    open.push('Recipe Request ' + (evidence.Recipe.RequestNumber ?? ''));
  const warnings = [];
  if (open.length)
    warnings.push(
      open.map(name => name.trim()).join(' and ') +
        (open.length > 1 ? ' are' : ' is') +
        ' still open. ' +
        (action === 'Propose'
          ? 'A recipe can be accepted only while the item is in Draft.'
          : 'Ask the manager of that team to cancel it if it is no longer needed.')
    );
  if (action === 'Propose' && !evidence.TCBReviewComplete)
    warnings.push('The TCB Review of this item is not complete.');
  return warnings;
}

/** Closes the Opportunity once every item is finished (Canceled when all its items are Canceled). */
export function OpportunityClose({header, items, onDone}: {header: Row; items: Row[]; onDone: () => void}) {
  const [open, setOpen] = useState(false);
  if (['Closed', 'Canceled'].includes(String(header.HeaderStage)) || !items.length) return null;
  const roots = items.filter(i => !i.ParentItemID),
    done = roots.filter(finished).length,
    all = items.every(finished),
    canceled = items.every(i => i.ItemStage === 'Canceled'),
    label = canceled ? 'Cancel Opportunity' : 'Close Opportunity';
  const requests = [
    ...new Set(items.filter(i => i.HasOpenPackagingRequest).map(i => String(i.OpenPackagingRequestNumber ?? '')))
  ];
  return (
    <div className="stage-actions">
      {!all && (
        <span className="muted">
          {done} of {roots.length} items finished. Close when every item is Awarded, Lost or Canceled.
        </span>
      )}
      <button type="button" className={all ? 'primary' : undefined} disabled={!all} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <StageDialog
          title={label + ' ' + header.OpportunityNumber + '?'}
          text={
            (canceled ? 'All its items are canceled. ' : '') +
            'The Opportunity becomes read-only. This cannot be undone. To work on it again, copy it to a new Opportunity.'
          }
          warnings={
            requests.length
              ? [
                  'Packaging Request ' +
                    requests.join(', ') +
                    ' is still open. Sales cannot accept it after closing. Ask the Packaging Manager to cancel it.'
                ]
              : []
          }
          confirm={label}
          send={body =>
            call(`/api/opportunity/${header.OpportunityID}/close`, {
              ...body,
              RowVersion: String(header.HeaderRowVersion)
            })
          }
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            onDone();
          }}
        />
      )}
    </div>
  );
}
