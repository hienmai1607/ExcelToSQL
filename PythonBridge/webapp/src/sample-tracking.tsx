import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {ApiError, call, date, text, type Row} from './api';
import {Badge, EmptyState, ErrorNote, Modal, Notification, Pager, SaveHint, UNKNOWN_SAVE, blockedReason} from './ui';
import {DateInput} from './date-input';
import {IconButton} from './icons';
import {SampleLines, WaitingSamples, missingNumbers, sourceKey, type Line, type SampleType} from './sample-lines';
import {goTo, useRoute} from './route';
import {newId} from './id';
import {pageAccess} from './workspace-access';
import {timestamp} from './datetime';
import {useSession} from './session';

/** Sample Tracking (SMP-…, docs/sample-tracking.md): one record per parcel of samples sent to a customer.
 * Recipe samples come from approved Recipe Sheets, packaging samples from manager-approved Packaging
 * Requests confirmed Sample ready; one parcel can hold items of several Opportunities of its customer. */
type Reply = {rows: Row[]; total: number};
type Detail = {row: Row; items: Row[]; history?: Row[]};
type Lookups = {customers: Row[]; members: Row[]};
type Available = {recipes: Row[]; configs: Row[]; waiting: Row[]};
type HeaderDraft = {
  customer: string;
  marketRegion: string;
  destination: string;
  dispatchDate: string;
  courier: string;
  awb: string;
};
const str = (value: unknown) => (value == null ? '' : String(value));
const plain = (value: unknown) => (value == null ? '' : String(Number(value)));
const savedLine = (row: Row): Line => ({
  key: 'saved-' + String(row.ID),
  id: Number(row.ID),
  type: row.SampleType as SampleType,
  row,
  pic: str(row.PICUserID),
  requirement: str(row.Requirement),
  unitQty: plain(row.UnitQty),
  weight: plain(row.WeightPerUnitG),
  mockupQty: plain(row.MockupQty),
  remarks: str(row.Remarks),
  completeDate: str(row.CompleteDate).slice(0, 10)
});
const newLine = (type: SampleType, row: Row): Line => ({
  key: sourceKey(type, row),
  id: null,
  type,
  row,
  pic: str(row.PICUserID),
  requirement: '',
  unitQty: '',
  weight: type === 'Recipe' ? plain(row.WeightGrams) : '',
  // What Packaging entered with Sample ready.
  mockupQty: plain(row.SampleQuantity),
  remarks: str(row.SampleDetails),
  completeDate: str(row.CompleteDate).slice(0, 10)
});
const draftOf = (row?: Row): HeaderDraft => ({
  customer: str(row?.CustomerID),
  marketRegion: str(row?.MarketRegion),
  destination: str(row?.Destination),
  dispatchDate: str(row?.DispatchDate).slice(0, 10),
  courier: str(row?.Courier),
  awb: str(row?.AWBNo)
});
const emptyFilters = {search: '', status: ''};

export function SampleTracking() {
  const route = useRoute(),
    session = useSession(),
    canEdit = pageAccess(session, 'sample-tracking', true);
  const [draft, setDraft] = useState(emptyFilters),
    [filters, setFilters] = useState(emptyFilters),
    [page, setPage] = useState(1),
    [size, setSize] = useState(25),
    [reload, setReload] = useState(0),
    [creating, setCreating] = useState(false),
    [notice, setNotice] = useState('');
  const [data, setData] = useState<Reply>({rows: [], total: 0}),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const query = new URLSearchParams({...filters, page: String(page), page_size: String(size)});
    call<Reply>('/api/sample-tracking?' + query.toString())
      .then(reply => active && setData(reply))
      .catch(e => {
        if (!active) return;
        setData({rows: [], total: 0});
        setError(e.message);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [filters, page, size, reload]);
  const filtered = !!filters.search || !!filters.status;
  const apply = (next: typeof emptyFilters) => {
    setDraft(next);
    setFilters(next);
    setPage(1);
  };
  const saved = (number: string, created: boolean) => {
    setNotice(number + (created ? ' created.' : ' saved.'));
    setReload(n => n + 1);
  };
  return (
    <div className="customers-page opportunity-page sample-tracking-page">
      <div className="customer-heading">
        <h1>Sample Tracking</h1>
      </div>
      <Notification value={notice} onDismiss={() => setNotice('')} />
      <ErrorNote value={error} />
      <form
        className="filters"
        onSubmit={e => {
          e.preventDefault();
          apply({...draft, search: draft.search.trim()});
        }}
      >
        <label>
          Search
          <input
            aria-label="Search Sample Tracking"
            maxLength={200}
            placeholder="Sample No., customer, AWB, product or code"
            value={draft.search}
            onChange={e => setDraft(d => ({...d, search: e.target.value}))}
          />
        </label>
        <label>
          Status
          <select
            aria-label="Sample status"
            value={draft.status}
            onChange={e => apply({...draft, status: e.target.value})}
          >
            <option value="">All statuses</option>
            <option>Preparing</option>
            <option>Dispatched</option>
          </select>
        </label>
        <button className="primary" disabled={loading}>
          Search
        </button>
        <button type="button" disabled={loading} onClick={() => apply(emptyFilters)}>
          Clear
        </button>
        <IconButton
          icon="refresh"
          label="Refresh Sample Tracking"
          disabled={loading}
          onClick={() => setReload(n => n + 1)}
        />
      </form>
      <section className="panel" aria-busy={loading}>
        <div className="table-wrap">
          <table className="sample-tracking-table" aria-label="Sample Tracking">
            <thead>
              <tr>
                <th className="record-id-column">
                  <span>Sample No.</span>
                  {canEdit && <IconButton icon="plus" label="New Sample Tracking" onClick={() => setCreating(true)} />}
                </th>
                <th>Status</th>
                <th>Customer</th>
                <th>Market &amp; Region</th>
                <th>Destination</th>
                <th>Samples</th>
                <th>Dispatch Date</th>
                <th>Courier Service</th>
                <th>AWB No.</th>
                <th>Created By</th>
                <th>Created At</th>
              </tr>
            </thead>
            <tbody>
              {!loading &&
                data.rows.map(row => (
                  <tr key={String(row.ID)}>
                    <td>
                      <button
                        type="button"
                        className="record-link"
                        aria-label={'Open ' + String(row.SampleNumber)}
                        onClick={() => goTo({page: 'sample-tracking', record: String(row.SampleNumber)})}
                      >
                        {text(row.SampleNumber)}
                      </button>
                    </td>
                    <td>
                      <Badge value={row.DispatchDate ? 'Dispatched' : 'Preparing'} />
                    </td>
                    <td>{text(row.CustomerName)}</td>
                    <td>{text(row.MarketRegion)}</td>
                    <td className="sample-destination" title={str(row.Destination)}>
                      {text(row.Destination)}
                    </td>
                    <td>
                      {[
                        Number(row.RecipeCount) ? Number(row.RecipeCount) + ' recipe' : '',
                        Number(row.PackagingCount) ? Number(row.PackagingCount) + ' packaging' : ''
                      ]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                    </td>
                    <td>{date(row.DispatchDate)}</td>
                    <td>{text(row.Courier)}</td>
                    <td>{text(row.AWBNo)}</td>
                    <td>{text(row.CreatedByName)}</td>
                    <td>{text(timestamp(row.CreatedAt))}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {loading && !data.rows.length ? (
          <div className="empty">Loading Sample Tracking…</div>
        ) : (
          !loading &&
          !data.rows.length && (
            <EmptyState
              title={filtered ? 'No samples match these filters.' : 'No samples yet.'}
              hint={
                filtered
                  ? 'Change or clear the filters to see more.'
                  : canEdit
                    ? 'Create one for each parcel you send to a customer.'
                    : 'NPD creates one for each parcel sent to a customer.'
              }
              onClear={filtered ? () => apply(emptyFilters) : undefined}
            />
          )
        )}
        <Pager
          page={page}
          size={size}
          total={data.total}
          busy={loading}
          onPage={setPage}
          onSize={n => {
            setSize(n);
            setPage(1);
          }}
          unit="samples"
        />
      </section>
      {creating && (
        <SampleEditor
          detail={null}
          canEdit
          onClose={() => setCreating(false)}
          onSaved={fresh => {
            setCreating(false);
            saved(String(fresh.row.SampleNumber), true);
            goTo({page: 'sample-tracking', record: String(fresh.row.SampleNumber)});
          }}
        />
      )}
      {route.record && !creating && (
        <SampleRecord
          key={route.record}
          number={route.record}
          canEdit={canEdit}
          onClose={() => goTo({page: 'sample-tracking', record: null})}
          onSaved={number => saved(number, false)}
        />
      )}
    </div>
  );
}

/** Loads one record; every refresh starts the form again from what is saved. */
function SampleRecord({
  number,
  canEdit,
  onClose,
  onSaved
}: {
  number: string;
  canEdit: boolean;
  onClose: () => void;
  onSaved: (number: string) => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null),
    [error, setError] = useState(''),
    [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    setDetail(null);
    setError('');
    call<Detail>('/api/sample-tracking/' + encodeURIComponent(number))
      .then(reply => active && setDetail(reply))
      .catch(e => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [number, tick]);
  const load = () => setTick(n => n + 1);
  if (!detail)
    return (
      <Modal label="Sample Tracking" className="dialog npd-dialog sample-dialog" onClose={onClose}>
        <header>
          <div className="npd-record-title">
            <h2>{number}</h2>
          </div>
          <IconButton icon="close" label="Close Sample Tracking" onClick={onClose} />
        </header>
        <div className="npd-body">
          {error ? (
            <>
              <ErrorNote value={error} />
              <button type="button" onClick={load}>
                Retry
              </button>
            </>
          ) : (
            <p role="status">Loading sample…</p>
          )}
        </div>
      </Modal>
    );
  return (
    <SampleEditor
      key={tick}
      detail={detail}
      canEdit={canEdit}
      onClose={onClose}
      onRefresh={load}
      onSaved={fresh => {
        onSaved(String(fresh.row.SampleNumber));
        load();
      }}
    />
  );
}

function SampleEditor({
  detail,
  canEdit,
  onClose,
  onRefresh,
  onSaved
}: {
  detail: Detail | null;
  canEdit: boolean;
  onClose: () => void;
  onRefresh?: () => void;
  onSaved: (fresh: Detail) => void;
}) {
  const saved = detail?.row,
    title = saved ? String(saved.SampleNumber) : 'New Sample Tracking';
  const initial = useMemo(() => ({header: draftOf(saved), lines: (detail?.items ?? []).map(savedLine)}), [detail]);
  const [header, setHeader] = useState(initial.header),
    [lines, setLines] = useState<Line[]>(initial.lines),
    [lookups, setLookups] = useState<Lookups | null>(null),
    [available, setAvailable] = useState<Available | null>(null),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [error, setError] = useState(''),
    [loadError, setLoadError] = useState('');
  const posting = useRef(false),
    // The whole first request is kept: a retry after an unknown result must return the same record.
    creation = useRef<unknown>(null),
    // What was typed in a row that is unticked, so ticking it again brings it back.
    unticked = useRef(new Map<string, Line>());
  const dirty = JSON.stringify({header, lines}) !== JSON.stringify(initial);
  useEffect(() => {
    if (!canEdit) return;
    let active = true;
    call<Lookups>('/api/sample-tracking/lookups')
      .then(reply => active && setLookups(reply))
      .catch(e => active && setLoadError(e.message));
    return () => {
      active = false;
    };
  }, [canEdit]);
  useEffect(() => {
    setAvailable(null);
    if (!canEdit || !header.customer) return;
    let active = true;
    call<Available>('/api/sample-tracking/available?customer_id=' + header.customer)
      .then(reply => active && setAvailable(reply))
      .catch(e => active && setLoadError(e.message));
    return () => {
      active = false;
    };
  }, [canEdit, header.customer]);
  const leave = () => !busy && (!dirty || uncertain || window.confirm('Discard unsaved Sample Tracking changes?'));
  useEffect(() => {
    const navigate = (e: Event) => {
      if (!leave()) e.preventDefault();
    };
    const unload = (e: BeforeUnloadEvent) => {
      if (dirty || busy) e.preventDefault();
    };
    window.addEventListener('bridge:navigate', navigate);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('bridge:navigate', navigate);
      window.removeEventListener('beforeunload', unload);
    };
  }, [dirty, busy, uncertain]);
  const close = () => {
    if (leave()) onClose();
  };
  const change = useCallback(
    (key: string, next: Partial<Line>) =>
      setLines(all => all.map(line => (line.key === key ? {...line, ...next} : line))),
    []
  );
  // The parcel's saved samples first, then everything else that can be sent to this customer.
  const candidates = useMemo(() => {
    const offered = [
      ...(available?.recipes ?? []).map(row => newLine('Recipe', row)),
      ...(available?.configs ?? []).map(row => newLine('Packaging', row))
    ];
    const offer = new Map(offered.map(l => [l.key, l.row]));
    const own = new Set(initial.lines.map(l => sourceKey(l.type, l.row)));
    return [
      ...initial.lines.map(l => ({
        ...l,
        row: {...l.row, SampleRequired: offer.get(sourceKey(l.type, l.row))?.SampleRequired ?? null}
      })),
      ...offered.filter(l => !own.has(l.key))
    ];
  }, [available, initial]);
  const chosen = new Set(lines.map(l => l.key));
  // Typed values come from the ticked line, what is shown about the item from the candidate.
  const rows = canEdit
    ? candidates.map(c => {
        const line = lines.find(l => l.key === c.key);
        return line ? {...line, row: c.row} : c;
      })
    : lines;
  const toggle = (changed: Line[], on: boolean) => {
    const keys = new Set(changed.map(l => l.key));
    if (!on) {
      for (const line of lines) if (keys.has(line.key)) unticked.current.set(line.key, line);
      setLines(lines.filter(l => !keys.has(l.key)));
      return;
    }
    const added = changed
      .filter(line => !chosen.has(line.key))
      .map(line => unticked.current.get(line.key) ?? initial.lines.find(l => l.key === line.key) ?? line);
    const order = new Map(candidates.map((l, i) => [l.key, i]));
    setLines([...lines, ...added].sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0)));
  };
  const emptyText = (type: SampleType) =>
    !canEdit
      ? 'None in this parcel.'
      : !header.customer
        ? 'Choose the customer to see what can be sent.'
        : !available
          ? loadError
            ? 'The available samples could not be loaded.'
            : 'Loading available samples…'
          : type === 'Recipe'
            ? 'No approved Recipe Sheets for this customer. A Recipe Sheet can be sent once the NPD manager approves it.'
            : 'No packaging is Sample ready for this customer. Packaging ticks Sample ready in the Packaging Request once the Packaging Manager approves it.';
  const chooseCustomer = (customer: string) => {
    if (lines.length && !window.confirm('Changing the customer clears the samples already selected. Continue?')) return;
    const market = lookups?.customers.find(c => String(c.ID) === customer)?.MarketName;
    setLines([]);
    unticked.current.clear();
    setHeader(h => ({...h, customer, marketRegion: str(market)}));
  };
  const incomplete = lines.find(l => missingNumbers(l).length);
  const reason = blockedReason([
    [uncertain, saved ? UNKNOWN_SAVE : 'The result is unknown. Save again to recover the same record.'],
    [!header.customer, 'Choose a customer.'],
    [!!header.dispatchDate && !/^\d{4}-\d{2}-\d{2}$/.test(header.dispatchDate), 'Enter a valid Dispatch Date.'],
    [
      !!incomplete,
      incomplete
        ? 'Enter ' + missingNumbers(incomplete).join(' and ') + ' for ' + str(incomplete.row.ProductCode) + '.'
        : ''
    ],
    [!!header.dispatchDate && !header.courier.trim(), 'Enter the Courier Service before the Dispatch Date.'],
    [!!header.dispatchDate && !lines.length, 'Select at least one sample before the Dispatch Date.']
  ]);
  const recovering = uncertain && !saved,
    blocked = !recovering && (!!reason || !dirty);
  async function save() {
    if (posting.current || blocked) return;
    posting.current = true;
    setBusy(true);
    setError('');
    const body = creation.current ?? {
      ...(saved ? {RowVersion: saved.RowVersion} : {CreationKey: newId(), CustomerID: Number(header.customer)}),
      MarketRegion: header.marketRegion.trim() || null,
      Destination: header.destination.trim() || null,
      DispatchDate: header.dispatchDate || null,
      Courier: header.courier.trim() || null,
      AWBNo: header.awb.trim() || null,
      Items: lines.map(l => ({
        ID: l.id,
        SampleType: l.type,
        OpportunityItemID: Number(l.row.OpportunityItemID),
        PICUserID: l.pic ? Number(l.pic) : null,
        ...(l.type === 'Recipe'
          ? {
              RecipeSheetID: l.row.RecipeSheetID == null ? null : Number(l.row.RecipeSheetID),
              Requirement: l.requirement.trim() || null,
              UnitQty: Number(l.unitQty),
              WeightPerUnitG: l.weight,
              CompleteDate: l.completeDate || null
            }
          : {
              PackagingRequestItemID:
                l.row.PackagingRequestItemID == null ? null : Number(l.row.PackagingRequestItemID),
              MockupQty: Number(l.mockupQty),
              Remarks: l.remarks.trim() || null
            })
      }))
    };
    if (!saved) creation.current = body;
    try {
      onSaved(await call<Detail>('/api/sample-tracking' + (saved ? '/' + String(saved.ID) : ''), body));
    } catch (e) {
      const unknown = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
      setUncertain(unknown);
      if (!unknown) creation.current = null;
      setError((e as Error).message);
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }
  const frozen = busy || uncertain;
  const field = (label: string, node: ReactNode, wide = false) => (
    <label className={wide ? 'sample-wide' : undefined}>
      {label}
      {node}
    </label>
  );
  const textField = (label: string, key: keyof HeaderDraft, max: number, hint?: string, required = false) =>
    field(
      label + (required ? ' *' : ''),
      canEdit ? (
        <input
          aria-label={label}
          maxLength={max}
          placeholder={hint}
          aria-required={required || undefined}
          aria-invalid={(required && !header[key].trim()) || undefined}
          value={header[key]}
          onChange={e => setHeader(h => ({...h, [key]: e.target.value}))}
        />
      ) : (
        <output>{text(header[key])}</output>
      )
    );
  return (
    <Modal label={title} className="dialog npd-dialog sample-dialog" dirty={dirty} onClose={close}>
      <header>
        <div className="npd-record-title">
          <h2>{title}</h2>
          {saved && <Badge value={saved.DispatchDate ? 'Dispatched' : 'Preparing'} />}
        </div>
        {canEdit && (
          <>
            <SaveHint reason={busy || !dirty ? '' : reason} />
            <button type="button" className="primary" disabled={busy || blocked} onClick={() => void save()}>
              {busy ? 'Saving…' : recovering ? 'Save again' : 'Save'}
            </button>
          </>
        )}
        {onRefresh && (
          <IconButton icon="refresh" label="Refresh sample" disabled={busy} onClick={() => leave() && onRefresh()} />
        )}
        <IconButton icon="close" label="Close Sample Tracking" disabled={busy} onClick={close} />
      </header>
      <div className="npd-body">
        <Notification value={error || loadError} error />
        <fieldset className="sample-header" disabled={frozen}>
          {field(
            saved || !canEdit ? 'Customer' : 'Customer *',
            saved || !canEdit ? (
              <output>{text(saved?.CustomerName)}</output>
            ) : (
              <select
                aria-label="Customer"
                aria-required
                value={header.customer}
                disabled={!lookups}
                onChange={e => chooseCustomer(e.target.value)}
              >
                <option value="">{lookups ? 'Choose customer' : 'Loading customers…'}</option>
                {lookups?.customers.map(c => (
                  <option key={String(c.ID)} value={String(c.ID)}>
                    {text(c.CustomerName)}
                  </option>
                ))}
              </select>
            )
          )}
          {textField('Market & Region', 'marketRegion', 200, 'From the Customer master')}
          {field(
            'Destination',
            canEdit ? (
              <textarea
                aria-label="Destination"
                rows={1}
                maxLength={1000}
                placeholder="Company, contact and address"
                value={header.destination}
                onChange={e => setHeader(h => ({...h, destination: e.target.value}))}
              />
            ) : (
              <output>{text(header.destination)}</output>
            ),
            true
          )}
          {field(
            'Dispatch Date',
            canEdit ? (
              <DateInput
                aria-label="Dispatch Date"
                value={header.dispatchDate}
                onValueChange={dispatchDate => setHeader(h => ({...h, dispatchDate}))}
              />
            ) : (
              <output>{date(header.dispatchDate)}</output>
            )
          )}
          {textField('Courier Service', 'courier', 100, 'DHL, FedEx, hand delivery…', canEdit && !!header.dispatchDate)}
          {textField('AWB No.', 'awb', 100)}
          {saved && field('Created By', <output>{text(saved.CreatedByName)}</output>)}
          {saved && field('Created At', <output>{text(timestamp(saved.CreatedAt))}</output>)}
        </fieldset>
        {available && available.waiting.length > 0 && <WaitingSamples rows={available.waiting} />}
        {(['Recipe', 'Packaging'] as const).map(type => (
          <SampleLines
            key={type}
            type={type}
            rows={rows.filter(l => l.type === type)}
            chosen={chosen}
            members={lookups?.members ?? []}
            canEdit={canEdit}
            disabled={frozen}
            empty={emptyText(type)}
            onChange={change}
            onToggle={toggle}
          />
        ))}
        {!!detail?.history?.length && (
          <details className="sample-history">
            <summary>History ({detail.history.length})</summary>
            <ul>
              {detail.history.map((h, i) => (
                <li key={i}>
                  {{Create: 'Created', Dispatch: 'Dispatched'}[String(h.Action)] ?? 'Saved'} by {text(h.UserName)} ·{' '}
                  {text(timestamp(h.CreatedAt))}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Modal>
  );
}
