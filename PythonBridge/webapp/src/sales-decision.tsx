import {useEffect, useState} from 'react';
import {call} from './api';
import {ErrorNote, Modal} from './ui';
import {pageAccess} from './workspace-access';
import {useSession} from './session';
import type {SalesReview} from './sales-response-review';

/** Accept / Return buttons for the header of the Packaging Request or Recipe Sheet view, for the Sales requester or Admin. */
export function SalesDecision({review, onDone}: {review: SalesReview; onDone: () => void}) {
  const session = useSession(),
    recipe = review.Kind === 'recipe';
  const [action, setAction] = useState<'Accept' | 'Return' | null>(null),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [config, setConfig] = useState<{Status: string; ConfigNumber: string | null} | null>(null);
  // What acceptance will do with the Packaging Config (166): reuse an identical one, or create one.
  useEffect(() => {
    if (recipe || !pageAccess(session, 'packaging-configs')) return;
    let active = true;
    void call<{items: {ItemID: number; Status: string; ConfigNumber: string | null}[]}>(
      '/api/packaging-configs/match?request_id=' + review.RequestID
    )
      .then(result => {
        const family = Object.keys(review.GroupVersions ?? {[review.ID]: ''}).map(Number);
        const root = (result.items || []).find(m => family.includes(Number(m.ItemID)));
        if (active && root) setConfig(root);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [review.ID]);
  function open(next: 'Accept' | 'Return') {
    setNote('');
    setError('');
    setAction(next);
  }
  async function submit() {
    if (!action) return;
    setBusy(true);
    setError('');
    try {
      await call(`/api/opportunity/response-reviews/${review.Kind}/${review.ID}`, {
        Action: action,
        RowVersion: review.RowVersion,
        GroupVersions: review.GroupVersions ?? null,
        Comment: note.trim() || null
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the Sales review.');
      setBusy(false);
    }
  }
  const family = Object.keys(review.GroupVersions ?? {}).length > 1;
  const returning = action === 'Return';
  return (
    <div className="sales-decision">
      <button type="button" onClick={() => open('Return')}>
        Return
      </button>
      <button type="button" className="primary" onClick={() => open('Accept')}>
        Accept
      </button>
      {action && (
        <Modal
          label={returning ? 'Return ' + review.Kind + ' response' : 'Accept ' + review.Kind + ' response'}
          className="dialog sales-decision-dialog"
          onClose={() => {
            if (!busy) setAction(null);
          }}
        >
          <h2>{returning ? 'Return this response?' : 'Accept this response?'}</h2>
          <p>
            {returning
              ? `The response goes back to the ${recipe ? 'NPD' : 'Packaging'} team for changes. The current Opportunity result stays.`
              : recipe
                ? 'This Recipe Sheet becomes the recipe of the Opportunity, and its seasoning goes to TCB. It replaces the current one.'
                : 'The response becomes the packaging result of the Opportunity and replaces the current one.'}
            {family && ' This applies to the parent and all its child items.'}
          </p>
          {!returning && config && (
            <p className="sales-review-config" role="note">
              {config.Status === 'Matches'
                ? 'Packaging Config: identical to ' + config.ConfigNumber + '; acceptance reuses it.'
                : 'Packaging Config: acceptance creates a new config' +
                  (config.Status === 'Changed' ? ' (changed from ' + config.ConfigNumber + ').' : '.')}
            </p>
          )}
          <label>
            {returning ? 'Reason for return *' : 'Note (optional)'}
            <textarea
              aria-label="Sales review note"
              aria-required={returning}
              aria-invalid={returning && !note.trim()}
              rows={3}
              maxLength={2000}
              disabled={busy}
              value={note}
              onChange={e => setNote(e.target.value)}
            />
          </label>
          <ErrorNote value={error} />
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => setAction(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || (returning && !note.trim())}
              onClick={() => void submit()}
            >
              {busy ? 'Saving…' : returning ? 'Confirm return' : 'Confirm accept'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
