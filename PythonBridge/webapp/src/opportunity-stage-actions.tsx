import {useState} from 'react';
import {ApiError, call, type Row} from './api';
import {newId} from './id';
import {ErrorNote, Modal} from './ui';

type Action = 'Propose' | 'Award' | 'Lose' | 'Reopen' | 'Hold' | 'Resume' | 'Abandon' | 'Cancel';
const open = ['Draft', 'In progress', 'Revising', 'Proposed'];
const terminal = ['Closed', 'Canceled', 'Abandoned'];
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
  Hold: {
    button: 'Put on hold',
    title: 'Put this item on hold?',
    text: 'Work on the item stops for now. The item and its TCB become read-only. Its open Packaging and Recipe requests are put on hold too. Resume brings everything back to where it is now.',
    from: open,
    reason: true
  },
  Resume: {
    button: 'Resume',
    title: 'Resume this item?',
    text: 'The item goes back to the stage it had before it was put on hold, and the teams can continue its requests.',
    from: ['On hold']
  },
  Abandon: {
    button: 'Abandon',
    title: 'Abandon this item?',
    text: 'The deal stopped without a customer decision, for example no reply or the project was dropped. Its open requests are canceled. This cannot be undone.',
    from: [...open, 'On hold'],
    reason: true
  },
  Cancel: {
    button: 'Cancel item',
    title: 'Cancel this item?',
    text: 'The item is no longer needed. Its open requests are canceled. This cannot be undone.',
    from: [...open, 'On hold'],
    reason: true
  }
};
const finished = (row: Row) => ['Awarded', 'Lost', 'Canceled', 'Abandoned'].includes(String(row.ItemStage));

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
  // While the whole Opportunity is on hold, its items can only be abandoned or canceled.
  const held = row.HeaderStage === 'On hold',
    available = (Object.keys(actions) as Action[]).filter(
      key => actions[key].from.includes(stage) && (!held || key === 'Abandon' || key === 'Cancel')
    );
  if (row.ParentItemID || terminal.includes(String(row.HeaderStage)) || !available.length) return null;
  const chosen = action && actions[action];
  return (
    <div className="stage-actions" role="group" aria-label={'Change stage of Item ' + row.ItemNumber}>
      {[...available]
        .sort((a, b) => weight(a) - weight(b))
        .map(key => (
          <button key={key} type="button" className={actionClass(key)} onClick={() => setAction(key)}>
            {actions[key].button}
          </button>
        ))}
      {action && chosen && (
        <StageDialog
          key={action}
          title={chosen.title}
          text={chosen.text + (family.length > 1 ? ' This applies to the parent and all its child items.' : '')}
          warnings={['Reopen', 'Resume'].includes(action) ? [] : stageWarnings(row, action)}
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

const leading = ['Propose', 'Award', 'Resume'],
  stopping = ['Abandon', 'Cancel'];
/** The next step comes first; steps that stop the item come last and look quieter. */
const weight = (key: string) => (leading.includes(key) ? 0 : stopping.includes(key) ? 2 : 1);
const actionClass = (key: string) => (leading.includes(key) ? 'primary' : stopping.includes(key) ? 'stop' : undefined);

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
          : action === 'Hold'
            ? 'It is put on hold too: the team cannot work on it until you resume the item. The PIC and managers get an email.'
            : action === 'Cancel' || action === 'Abandon'
              ? 'It will be canceled with your reason. The PIC and managers get an email.'
              : 'Ask the manager of that team to cancel it if it is no longer needed.')
    );
  if (action === 'Propose' && !evidence.TCBReviewComplete)
    warnings.push('The TCB Review of this item is not complete.');
  return warnings;
}

type WholeAction = 'Hold' | 'Resume' | 'Abandon';
const whole: Record<WholeAction, {button: string; text: string; reason?: boolean}> = {
  Hold: {
    button: 'Put Opportunity on hold',
    text: 'All open items are put on hold. Items that are Awarded, Lost, Canceled or Abandoned keep their stage. Their open requests are put on hold too. Nothing can be edited until the Opportunity is resumed.',
    reason: true
  },
  Resume: {
    button: 'Resume Opportunity',
    text: 'The Opportunity goes back to Draft, and every item on hold goes back to the stage it had before. The teams can continue the requests.'
  },
  Abandon: {
    button: 'Abandon Opportunity',
    text: 'All open and on-hold items become Abandoned, their open requests are canceled, and the Opportunity is closed. Items that are Awarded, Lost or Canceled keep their stage. This cannot be undone.',
    reason: true
  }
};

/** Stage buttons for the whole Opportunity, and Close once every item is finished. */
export function OpportunityClose({header, items, onDone}: {header: Row; items: Row[]; onDone: () => void}) {
  const [dialog, setDialog] = useState<WholeAction | 'Close' | null>(null);
  if (terminal.includes(String(header.HeaderStage)) || !items.length) return null;
  const held = header.HeaderStage === 'On hold',
    roots = items.filter(i => !i.ParentItemID),
    done = roots.filter(finished).length,
    all = items.every(finished),
    canceled = items.every(i => i.ItemStage === 'Canceled'),
    abandoned = all && !canceled && items.every(i => ['Abandoned', 'Canceled'].includes(String(i.ItemStage))),
    label = canceled ? 'Cancel Opportunity' : 'Close Opportunity',
    available: WholeAction[] = held
      ? ['Resume', 'Abandon']
      : roots.some(i => open.includes(String(i.ItemStage ?? 'Draft')))
        ? ['Hold', 'Abandon']
        : roots.some(i => i.ItemStage === 'On hold')
          ? ['Abandon']
          : [];
  const requests = [
    ...new Set(items.filter(i => i.HasOpenPackagingRequest).map(i => String(i.OpenPackagingRequestNumber ?? '')))
  ];
  const openWork = requests.length
    ? [
        'Packaging Request ' +
          requests.join(', ') +
          ' is still open. Sales cannot accept it after closing. Ask the Packaging Manager to cancel it.'
      ]
    : [];
  const rule = 'Close when every item is Awarded, Lost, Canceled or Abandoned.';
  const close = () => setDialog(null),
    finish = () => {
      setDialog(null);
      onDone();
    };
  return (
    <div className="stage-actions" role="group" aria-label="Opportunity stage">
      {held ? (
        <span className="badge on-hold">Opportunity on hold</span>
      ) : (
        !all && (
          <span className="stage-progress" title={rule}>
            <span className="stage-progress-bar" aria-hidden="true">
              <span style={{width: (roots.length ? (done / roots.length) * 100 : 0) + '%'}} />
            </span>
            {done} of {roots.length} items finished
          </span>
        )
      )}
      {available.map(key => (
        <button
          key={key}
          type="button"
          className={key === 'Resume' ? 'primary' : key === 'Abandon' ? 'stop' : undefined}
          onClick={() => setDialog(key)}
        >
          {whole[key].button}
        </button>
      ))}
      {!held && (
        <button
          type="button"
          className={all ? 'primary' : undefined}
          disabled={!all}
          title={all ? undefined : rule}
          onClick={() => setDialog('Close')}
        >
          {label}
        </button>
      )}
      {dialog === 'Close' && (
        <StageDialog
          title={label + ' ' + header.OpportunityNumber + '?'}
          text={
            (canceled
              ? 'All its items are canceled. '
              : abandoned
                ? 'Its items are abandoned, so it becomes Abandoned. '
                : '') +
            'The Opportunity becomes read-only. This cannot be undone. To work on it again, copy it to a new Opportunity.'
          }
          warnings={openWork}
          confirm={label}
          send={body =>
            call(`/api/opportunity/${header.OpportunityID}/close`, {
              ...body,
              RowVersion: String(header.HeaderRowVersion)
            })
          }
          onClose={close}
          onDone={finish}
        />
      )}
      {dialog && dialog !== 'Close' && (
        <StageDialog
          key={dialog}
          title={whole[dialog].button + ' ' + header.OpportunityNumber + '?'}
          text={whole[dialog].text}
          warnings={dialog === 'Resume' ? [] : openWork}
          reason={whole[dialog].reason}
          confirm={whole[dialog].button}
          send={body =>
            call(`/api/opportunity/${header.OpportunityID}/stage`, {
              ...body,
              Action: dialog,
              RowVersion: String(header.HeaderRowVersion)
            })
          }
          onClose={close}
          onDone={finish}
        />
      )}
    </div>
  );
}
