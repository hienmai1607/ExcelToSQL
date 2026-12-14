import {useEffect, useState} from 'react';
import {ApiError, call, text, type Row} from './api';
import {timestamp} from './datetime';
import {Badge, Notification} from './ui';
import {useSession} from './session';
import {pageAccess} from './workspace-access';

/** "Sample required" on an Opportunity item (docs/sample-tracking.md): the tick box in its Recipe or
 * Packaging requirements, and the mark shown wherever the item is requested. */
export function SampleRequired({
  kind,
  item,
  checked,
  onChange
}: {
  kind: 'Recipe' | 'Packaging';
  item: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className="sample-required"
      title={
        kind === 'Recipe'
          ? 'NPD sends the customer a sample once the Recipe Sheet is approved.'
          : 'NPD sends the customer a mock-up once Sales accepts the packaging and Packaging confirms Sample ready.'
      }
    >
      <input
        type="checkbox"
        aria-label={kind + ' sample required item ' + item}
        checked={checked}
        onChange={e => onChange(e.target.checked)}
      />
      Sample required
    </label>
  );
}
export function SampleMark({kind, show}: {kind: 'Recipe' | 'Packaging'; show: unknown}) {
  return show ? (
    <span className="sample-mark" title={kind + ' sample required'}>
      Sample<span className="sr-only"> required</span>
    </span>
  ) : null;
}

const confirmed = (row: Row) =>
  'Confirmed by ' + text(row.SampleReadyByName) + ' \u00b7 ' + text(timestamp(row.SampleReadyAt));
/** Shown beside an accepted request item once Packaging confirmed that its mock-up can be sent. */
export function SampleReadyBadge({row}: {row: Row}) {
  return row.SampleReady ? (
    <span title={confirmed(row)}>
      <Badge value="Sample Ready" />
    </span>
  ) : null;
}
/** The tick box in a Packaging Request: saved at once, apart from the response. Others see the badge. */
export function SampleReady({row, readOnly, onSaved}: {row: Row; readOnly: boolean; onSaved?: () => void}) {
  const session = useSession(),
    accepted = row.ItemStage === 'Approved' && row.SampleReady != null;
  const [state, setState] = useState(row),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // Only a reload with another answer replaces what was just saved.
  useEffect(() => setState(row), [row.ItemID, row.SampleReady, row.SampleReadyAt]);
  const canConfirm =
    !readOnly &&
    (session.is_admin || session.scopes.some(s => ['Packaging', 'PackagingManager'].includes(s))) &&
    pageAccess(session, 'requests', true);
  if (!canConfirm) return <SampleReadyBadge row={state} />;
  if (!accepted && !row.PackagingSampleRequired) return null;
  async function save(ready: boolean) {
    setBusy(true);
    setError('');
    try {
      const saved = await call<Row>('/api/packaging/items/' + String(row.ItemID) + '/sample-ready', {
        SampleReady: ready
      });
      setState(s => ({...s, ...saved}));
      onSaved?.();
    } catch (e) {
      const known = e instanceof ApiError && e.status && e.status < 500;
      setError((e as Error).message + (known ? '' : ' It may have been saved. Tick again to be sure.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <label
        className="sample-required sample-ready"
        title={
          !accepted
            ? 'Available once Sales accepts the packaging.'
            : state.SampleReady
              ? confirmed(state)
              : 'Tick when the mock-up can be sent. NPD can then add it in Sample Tracking.'
        }
      >
        <input
          type="checkbox"
          aria-label={'Sample ready item ' + String(row.ItemID)}
          disabled={!accepted || busy}
          checked={!!state.SampleReady}
          onChange={e => void save(e.target.checked)}
        />
        Sample ready
      </label>
      <Notification value={error} error />
    </>
  );
}
