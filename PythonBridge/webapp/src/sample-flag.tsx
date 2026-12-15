import {useEffect, useRef, useState} from 'react';
import {ApiError, call, date, text, type Row} from './api';
import {DateInput} from './date-input';
import {GroupedInput} from './numeric-input';
import {timestamp} from './datetime';
import {Badge, Notification} from './ui';
import {useSession} from './session';
import {pageAccess} from './workspace-access';

/** What Sales asks for on an Opportunity item (docs/sample-tracking.md). The note and date belong to the tick. */
export type SampleRequest = {required: boolean; note: string; date: string};
export const sampleRequest = (row: Row | undefined, kind: 'Recipe' | 'Packaging'): SampleRequest => ({
  required: !!row?.[kind + 'SampleRequired'],
  note: String(row?.[kind + 'SampleNote'] ?? ''),
  date: String(row?.[kind + 'SampleDate'] ?? '').slice(0, 10)
});
/** "Sample required" in the Recipe or Packaging requirements; once ticked, with its Sample Note and Sample Date. */
export function SampleRequired({
  kind,
  item,
  value,
  recorded,
  onChange
}: {
  kind: 'Recipe' | 'Packaging';
  item: string;
  value: SampleRequest;
  /** The saved date, which stays valid after it has passed. */
  recorded?: string;
  onChange: (value: SampleRequest) => void;
}) {
  return (
    <div className="sample-request">
      <label
        className="sample-required"
        title={
          kind === 'Recipe'
            ? 'NPD sends the customer a sample once the Recipe Sheet is approved.'
            : 'NPD sends the customer a mock-up once the Packaging Manager approves the packaging and Packaging confirms Sample ready.'
        }
      >
        <input
          type="checkbox"
          aria-label={kind + ' sample required item ' + item}
          checked={value.required}
          onChange={e => onChange({...value, required: e.target.checked})}
        />
        Sample required
      </label>
      {value.required && (
        <>
          <label className="sample-request-note">
            Sample Note
            <textarea
              aria-label={kind + ' sample note item ' + item}
              rows={1}
              maxLength={1000}
              value={value.note}
              onChange={e => onChange({...value, note: e.target.value})}
            />
          </label>
          <label className="sample-request-date">
            Sample Date
            <DateInput
              aria-label={kind + ' sample date item ' + item}
              title="When the customer needs the sample"
              planned
              recorded={recorded}
              value={value.date}
              onValueChange={next => onChange({...value, date: next})}
            />
          </label>
        </>
      )}
    </div>
  );
}
/** The note and date of Sales where the item is prepared, read-only. */
export function SampleRequestView({row, kind}: {row: Row; kind: 'Recipe' | 'Packaging'}) {
  const request = sampleRequest(row, kind);
  return request.required ? (
    <dl className="sample-request sample-request-view">
      <div>
        <dt>Sample Date</dt>
        <dd>{date(request.date)}</dd>
      </div>
      <div className="sample-request-note">
        <dt>Sample Note</dt>
        <dd>{text(request.note)}</dd>
      </div>
    </dl>
  ) : null;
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
/** Shown beside an approved request item once Packaging confirmed that its mock-up can be sent. */
export function SampleReadyBadge({row}: {row: Row}) {
  return row.SampleReady ? (
    <span title={confirmed(row)}>
      <Badge value="Sample Ready" />
    </span>
  ) : null;
}
const useCanConfirm = (readOnly: boolean) => {
  const session = useSession();
  return (
    !readOnly &&
    (session.is_admin || session.scopes.some(s => ['Packaging', 'PackagingManager'].includes(s))) &&
    pageAccess(session, 'requests', true)
  );
};
export type SampleReadyReply = Row & {Items: {ItemID: number; SampleQuantity: number | null; SampleDetails: string}[]};
const saveReady = (row: Row, ready: boolean, items: Row[] = []) =>
  call<SampleReadyReply>('/api/packaging/items/' + String(row.ItemID) + '/sample-ready', {
    SampleReady: ready,
    RowVersion: row.SampleVersion,
    Items: items
  });
const problem = (e: unknown) =>
  (e as Error).message +
  (e instanceof ApiError && e.status && e.status < 500 ? '' : ' It may have been saved. Refresh the items to check.');

/** The tick box in a Packaging Request. Ticking opens the details (SampleReadyDetails), which save both together;
 * removing the tick is saved at once. Others see the badge. */
export function SampleReady({
  row,
  readOnly,
  open,
  onOpen,
  onSaved
}: {
  row: Row;
  readOnly: boolean;
  /** Ticked, but not saved yet. */
  open: boolean;
  onOpen: (open: boolean) => void;
  onSaved: (reply: SampleReadyReply) => void;
}) {
  // The Packaging Manager approved it; it does not wait for Sales.
  const approved = ['Awaiting Sales', 'Approved'].includes(String(row.ItemStage)) && row.SampleReady != null,
    canConfirm = useCanConfirm(readOnly);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (!canConfirm) return <SampleReadyBadge row={row} />;
  if (!approved && !row.PackagingSampleRequired) return null;
  async function withdraw() {
    setBusy(true);
    setError('');
    try {
      onSaved(await saveReady(row, false));
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <label
        className="sample-required sample-ready"
        title={
          !approved
            ? 'Available once the Packaging Manager approves the packaging.'
            : row.SampleReady
              ? confirmed(row)
              : 'Tick when the mock-up can be sent, then enter its quantity. NPD can then add it in Sample Tracking.'
        }
      >
        <input
          type="checkbox"
          aria-label={'Sample ready item ' + String(row.ItemID)}
          disabled={!approved || busy}
          checked={!!row.SampleReady || open}
          onChange={e => (row.SampleReady ? void withdraw() : onOpen(e.target.checked))}
        />
        Sample ready
      </label>
      <Notification value={error} error />
    </>
  );
}
type ReadyDraft = {quantity: string; note: string};
/** Quantity and Details Note of a ready sample: of the Single product, or of the Mix parent and each child. */
export function SampleReadyDetails({
  rows,
  readOnly,
  onDirty,
  onSaved
}: {
  /** The Single product or Mix parent first, then its children. */
  rows: Row[];
  readOnly: boolean;
  onDirty: (dirty: boolean) => void;
  onSaved: (reply: SampleReadyReply) => void;
}) {
  const row = rows[0],
    mix = rows.length > 1,
    edit = useCanConfirm(readOnly),
    initial = rows.map(r => ({
      quantity: r.SampleQuantity == null ? '' : String(r.SampleQuantity),
      note: String(r.SampleDetails ?? '')
    }));
  const [drafts, setDrafts] = useState<ReadyDraft[]>(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const dirty = edit && (!row.SampleReady || JSON.stringify(drafts) !== JSON.stringify(initial));
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => report.current(dirty), [dirty]);
  useEffect(() => () => report.current(false), []);
  const valid = (value: string) => /^\d{1,7}$/.test(value) && Number(value) >= 1 && Number(value) <= 1000000,
    // The parent always needs a quantity; a child only when its sample is counted apart.
    wrong = (d: ReadyDraft, i: number) => (i === 0 || d.quantity !== '') && !valid(d.quantity),
    blocked = drafts.some(wrong);
  const change = (index: number, next: Partial<ReadyDraft>) =>
    setDrafts(all => all.map((d, i) => (i === index ? {...d, ...next} : d)));
  async function save() {
    setBusy(true);
    setError('');
    try {
      onSaved(
        await saveReady(
          row,
          true,
          rows.map((r, i) => ({
            ItemID: Number(r.ItemID),
            Quantity: drafts[i].quantity ? Number(drafts[i].quantity) : null,
            DetailsNote: drafts[i].note.trim() || null
          }))
        )
      );
    } catch (e) {
      setError(problem(e));
      setBusy(false);
    }
  }
  return (
    <section className="sample-ready-details" aria-label={'Sample details ' + String(row.ItemID)}>
      <table>
        <thead>
          <tr>
            {mix && <th>Item</th>}
            <th>Sample Quantity{edit && ' *'}</th>
            <th>Details Note</th>
            <th>Complete Date</th>
            {edit && (
              <th>
                <span className="sr-only">Save</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const id = String(r.ItemID);
            return (
              <tr key={id}>
                {mix && (
                  <td className={i ? 'sample-child' : undefined}>
                    <strong>{text(r.ProductCode)}</strong> {text(r.ItemDescription)}
                  </td>
                )}
                <td className="sample-number">
                  {edit ? (
                    <GroupedInput
                      aria-label={'Sample quantity item ' + id}
                      inputMode="numeric"
                      aria-required={i === 0 || undefined}
                      aria-invalid={wrong(drafts[i], i) || undefined}
                      disabled={busy}
                      value={drafts[i].quantity}
                      onChange={e => change(i, {quantity: e.target.value})}
                    />
                  ) : (
                    text(r.SampleQuantity)
                  )}
                </td>
                <td className="sample-note">
                  {edit ? (
                    <textarea
                      aria-label={'Sample details note item ' + id}
                      rows={1}
                      maxLength={1000}
                      disabled={busy}
                      value={drafts[i].note}
                      onChange={e => change(i, {note: e.target.value})}
                    />
                  ) : (
                    text(r.SampleDetails)
                  )}
                </td>
                <td className="sample-complete">
                  {i > 0 ? null : row.SampleReady ? (
                    <span title={confirmed(row)}>{date(row.SampleCompleteDate)}</span>
                  ) : (
                    <small>Set when saved</small>
                  )}
                </td>
                {edit && (
                  <td className="sample-save">
                    {i === 0 && (
                      <button
                        type="button"
                        className="primary"
                        title={blocked ? 'Enter the Sample Quantity as a whole number.' : undefined}
                        disabled={busy || blocked || !dirty}
                        onClick={() => void save()}
                      >
                        {busy ? 'Saving\u2026' : 'Save sample'}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <Notification value={error} error />
    </section>
  );
}
