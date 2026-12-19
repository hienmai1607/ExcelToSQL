import {Fragment, useEffect, useMemo, useState} from 'react';
import {call, text, type Row} from './api';
import {EmptyState, ErrorNote, Pager} from './ui';
import {IconButton} from './icons';
import {goTo} from './route';
import {lazyComponent} from './lazy-component';
import {LATE, STATUS_HELP, WORK_STATUSES, WorkStatus} from './work-status';

/** Overview (docs/overview-report.md): every Opportunity with the workflow steps of its items. Each step circle is
 * split into one part per item: green done, red not done yet, gray not related to that item. */
const ItemStageSummary = lazyComponent(() => import('./item-stage-summary').then(m => m.ItemStageSummary));

type State = 'done' | 'open' | 'na';
type StepState = {state: State; detail: string; blocked?: boolean};
type Item = {
  ItemID: number;
  ItemNumber: string;
  ProductCode: string | null;
  ProductName: string | null;
  ItemStage: string;
  Status: string;
  Late: boolean;
  Mix: boolean;
  Children: number;
  WaitingOn: string[];
  Steps: Record<string, StepState>;
};
type Opportunity = {
  OpportunityID: number;
  OpportunityNumber: string;
  OpportunityDesc: string | null;
  CustomerName: string | null;
  HeaderStage: string;
  BidOpen: string;
  BidClose: string;
  EstimateDeliveryDate: string;
  SalesPerson: string | null;
  MarketCode: string | null;
  MarketName: string | null;
  UpdatedAt: string;
  Items: Item[];
  Progress: number;
  Status: string;
  StatusNote: string;
  Late: boolean;
  WaitingOn: Record<string, number>;
};
type Step = {Key: string; Lane: string; Label: string; Owner: string};
type Reply = {
  opportunities: Opportunity[];
  total: number;
  limit: number;
  truncated: boolean;
  markets: {Code: string; Name: string}[];
  salesPeople: string[];
  steps: Step[];
};
type Filters = {
  opportunity: string;
  customer: string;
  market: string;
  sales: string;
  bid_from: string;
  bid_to: string;
};
type Local = {status: string; waiting: string; step: string; stepState: '' | State; sort: string};
const emptyFilters: Filters = {
  opportunity: '',
  customer: '',
  market: '',
  sales: '',
  bid_from: '',
  bid_to: ''
};
const emptyLocal: Local = {status: '', waiting: '', step: '', stepState: '', sort: 'newest'};
/** The first step of each lane gets a divider on its left. */
const laneStart = (steps: Step[], index: number) =>
  index === 0 || steps[index - 1].Lane !== steps[index].Lane ? ' lane-start' : '';
const STATE_TEXT: Record<State, string> = {done: 'Complete', open: 'Not complete', na: 'Not related'};
const OWNERS = ['Sales', 'Packaging Manager', 'Packaging team', 'NPD Manager', 'NPD team', 'Customer', 'On hold'];
const itemName = (item: Item) =>
  'Item ' +
  item.ItemNumber +
  ' · ' +
  [item.ProductCode, item.ProductName].filter(Boolean).join(' · ') +
  (item.Mix ? ' (Mix of ' + item.Children + ')' : '');

/** A ring split into parts, drawn clockwise from the top with a small gap between parts. */
export function StepRing({
  parts,
  size = 34,
  label,
  center
}: {
  parts: {state: State; weight?: number; blocked?: boolean}[];
  size?: number;
  label: string;
  center?: string;
}) {
  const r = size / 2 - 4,
    c = size / 2,
    total = parts.reduce((sum, p) => sum + (p.weight ?? 1), 0) || 1,
    gap = parts.length > 1 ? Math.min(14, 120 / parts.length) : 0;
  let start = 0;
  const arcs = parts.map((part, index) => {
    const sweep = ((part.weight ?? 1) / total) * 360,
      from = start + gap / 2,
      to = start + sweep - gap / 2;
    start += sweep;
    if (sweep <= 0) return null;
    if (parts.length === 1 || sweep >= 359.9)
      return <circle key={index} className={'ring-' + part.state} cx={c} cy={c} r={r} />;
    const point = (deg: number) => {
      const rad = ((deg - 90) * Math.PI) / 180;
      return [c + r * Math.cos(rad), c + r * Math.sin(rad)].map(n => n.toFixed(2)).join(' ');
    };
    return (
      <path
        key={index}
        className={'ring-' + part.state + (part.blocked ? ' ring-blocked' : '')}
        d={`M ${point(from)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${point(Math.max(from + 0.5, to))}`}
      />
    );
  });
  return (
    <svg className="step-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
      <circle className="ring-track" cx={c} cy={c} r={r} />
      {arcs}
      {center && (
        <text x={c} y={c} dominantBaseline="central" textAnchor="middle">
          {center}
        </text>
      )}
    </svg>
  );
}

type Tip = {step: Step; opportunity: Opportunity; left: number; top: number; above: boolean};
const centerText = (done: number, related: number, items: number) =>
  !related ? '–' : items === 1 ? (done ? '✓' : '') : done + '/' + related;

function StepCell({
  step,
  opportunity,
  onTip,
  start
}: {
  step: Step;
  opportunity: Opportunity;
  onTip: (tip: Tip | null) => void;
  start: boolean;
}) {
  const items = opportunity.Items,
    states = items.map(item => item.Steps[step.Key] ?? {state: 'na' as State, detail: ''}),
    done = states.filter(s => s.state === 'done').length,
    related = states.filter(s => s.state !== 'na').length;
  const label =
    step.Lane +
    ' ' +
    step.Label +
    ': ' +
    (related ? done + ' of ' + related + ' items complete' : 'not related to any item');
  // The details float over the page, outside the scrolling table, so they are never cut off.
  const show = (el: HTMLElement) => {
    const box = el.getBoundingClientRect(),
      above = box.bottom + 260 > window.innerHeight;
    onTip({
      step,
      opportunity,
      left: Math.min(Math.max(8, box.left + box.width / 2 - 170), window.innerWidth - 348),
      top: above ? box.top - 6 : box.bottom + 6,
      above
    });
  };
  return (
    <td className={'overview-step' + (start ? ' lane-start' : '')}>
      <span
        className="overview-step-target"
        tabIndex={0}
        aria-label={label}
        onMouseEnter={e => show(e.currentTarget)}
        onMouseLeave={() => onTip(null)}
        onFocus={e => show(e.currentTarget)}
        onBlur={() => onTip(null)}
      >
        <StepRing parts={states} label={label} center={centerText(done, related, items.length)} />
      </span>
    </td>
  );
}

function StepTip({tip}: {tip: Tip}) {
  const {step, opportunity} = tip,
    states = opportunity.Items.map(item => item.Steps[step.Key] ?? {state: 'na' as State, detail: ''}),
    done = states.filter(s => s.state === 'done').length,
    related = states.filter(s => s.state !== 'na').length;
  return (
    <div
      className="overview-step-pop"
      role="tooltip"
      style={{left: tip.left, top: tip.top, transform: tip.above ? 'translateY(-100%)' : undefined}}
    >
      <strong>
        {opportunity.OpportunityNumber} · {step.Lane} · {step.Label}
      </strong>
      <span className="muted">
        {related ? done + ' of ' + related + ' complete' : 'Not related to any item'}
        {related > done ? ' · next: ' + step.Owner : ''}
      </span>
      <ul>
        {opportunity.Items.map((item, index) => (
          <li key={item.ItemID} className={'pop-' + states[index].state}>
            <i aria-hidden="true" />
            <span>
              <b>{itemName(item)}</b>
              {STATE_TEXT[states[index].state]}
              {states[index].detail ? ' · ' + states[index].detail : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Details({number}: {number: string}) {
  const [rows, setRows] = useState<Row[] | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    call<{rows: Row[]}>('/api/overview/' + encodeURIComponent(number) + '/items')
      .then(reply => active && setRows(reply.rows))
      .catch(e => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [number]);
  if (error) return <ErrorNote value={error} />;
  if (!rows) return <p className="muted">Loading the workflow of {number}…</p>;
  return <ItemStageSummary items={rows.filter(r => r.ItemID != null)} />;
}

export function Overview() {
  const [draft, setDraft] = useState(emptyFilters),
    [filters, setFilters] = useState(emptyFilters),
    [local, setLocal] = useState(emptyLocal),
    [data, setData] = useState<Reply | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0),
    [open, setOpen] = useState<string[]>([]),
    [page, setPage] = useState(1),
    [size, setSize] = useState(25),
    [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][]);
    call<Reply>('/api/overview' + (query.size ? '?' + query : ''))
      .then(reply => active && setData(reply))
      .catch(e => active && setError((e as Error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [filters, reload]);
  useEffect(() => setPage(1), [filters, local]);
  const steps = data?.steps ?? [];
  const lanes = useMemo(() => {
    const list: {lane: string; count: number}[] = [];
    for (const step of steps)
      if (list.at(-1)?.lane === step.Lane) list.at(-1)!.count++;
      else list.push({lane: step.Lane, count: 1});
    return list;
  }, [steps]);
  const shown = useMemo(() => {
    const list = (data?.opportunities ?? []).filter(
      o =>
        (!local.status || (local.status === LATE ? o.Late : o.Status === local.status)) &&
        (!local.waiting || (o.WaitingOn[local.waiting] ?? 0) > 0) &&
        (!local.step || o.Items.some(item => !local.stepState || item.Steps[local.step]?.state === local.stepState))
    );
    const by = {
      newest: (a: Opportunity, b: Opportunity) => b.OpportunityID - a.OpportunityID,
      bid: (a: Opportunity, b: Opportunity) => (a.BidClose || '9999').localeCompare(b.BidClose || '9999'),
      progress: (a: Opportunity, b: Opportunity) => a.Progress - b.Progress,
      customer: (a: Opportunity, b: Opportunity) => text(a.CustomerName).localeCompare(text(b.CustomerName)),
      updated: (a: Opportunity, b: Opportunity) => b.UpdatedAt.localeCompare(a.UpdatedAt)
    }[local.sort as 'newest'];
    return [...list].sort(by);
  }, [data, local]);
  const counts = useMemo(() => {
    const status: Record<string, number> = {},
      waiting: Record<string, number> = {};
    for (const o of data?.opportunities ?? []) {
      status[o.Status] = (status[o.Status] ?? 0) + 1;
      if (o.Late) status[LATE] = (status[LATE] ?? 0) + 1;
      for (const [owner, n] of Object.entries(o.WaitingOn)) waiting[owner] = (waiting[owner] ?? 0) + n;
    }
    return {status, waiting};
  }, [data]);
  // One ring per step for everything shown: the parts are the shares of item-steps done, open and not related.
  const totals = useMemo(
    () =>
      Object.fromEntries(
        steps.map(step => {
          const all = shown.flatMap(o => o.Items.map(i => i.Steps[step.Key]?.state ?? 'na'));
          return [
            step.Key,
            {
              done: all.filter(s => s === 'done').length,
              open: all.filter(s => s === 'open').length,
              na: all.filter(s => s === 'na').length
            }
          ];
        })
      ),
    [steps, shown]
  );
  const itemCount = shown.reduce((sum, o) => sum + o.Items.length, 0);
  const pageRows = shown.slice((page - 1) * size, page * size);
  const filtered = Object.values(filters).some(Boolean) || !!local.status || !!local.waiting || !!local.step;
  const apply = (next: Filters) => {
    setDraft(next);
    setFilters(next);
  };
  const toggle = (number: string) =>
    setOpen(list => (list.includes(number) ? list.filter(n => n !== number) : [...list, number]));
  const columns = 8 + steps.length;
  return (
    <div className="customers-page opportunity-page overview-page">
      <div className="customer-heading">
        <h1>Overview</h1>
        <span className="muted">Report · workflow of every Opportunity and its items</span>
      </div>
      <ErrorNote value={error} />
      <form
        className="filters overview-filters"
        onSubmit={e => {
          e.preventDefault();
          apply({...draft, opportunity: draft.opportunity.trim(), customer: draft.customer.trim()});
        }}
      >
        <label>
          Opportunity
          <input
            aria-label="Opportunity number"
            maxLength={50}
            placeholder="Starts with, e.g. OPP-2026"
            value={draft.opportunity}
            onChange={e => setDraft(d => ({...d, opportunity: e.target.value}))}
          />
        </label>
        <label>
          Customer
          <input
            aria-label="Customer"
            maxLength={200}
            placeholder="Starts with"
            value={draft.customer}
            onChange={e => setDraft(d => ({...d, customer: e.target.value}))}
          />
        </label>
        <label>
          Country
          <select aria-label="Country" value={draft.market} onChange={e => apply({...draft, market: e.target.value})}>
            <option value="">All countries</option>
            {data?.markets.map(m => (
              <option key={m.Code} value={m.Code}>
                {m.Code} · {m.Name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Sales person
          <select
            aria-label="Sales person"
            value={draft.sales}
            onChange={e => apply({...draft, sales: e.target.value})}
          >
            <option value="">Everyone</option>
            {data?.salesPeople.map(p => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label>
          Bid open from
          <input
            type="date"
            aria-label="Bid open from"
            value={draft.bid_from}
            onChange={e => apply({...draft, bid_from: e.target.value})}
          />
        </label>
        <label>
          to
          <input
            type="date"
            aria-label="Bid open to"
            value={draft.bid_to}
            onChange={e => apply({...draft, bid_to: e.target.value})}
          />
        </label>
        <button className="primary" disabled={loading}>
          Search
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            apply(emptyFilters);
            setLocal(emptyLocal);
          }}
        >
          Clear
        </button>
        <IconButton icon="refresh" label="Refresh Overview" disabled={loading} onClick={() => setReload(n => n + 1)} />
      </form>
      <div className="overview-refine" role="group" aria-label="Refine the report">
        <label>
          Status
          <select
            aria-label="Opportunity status"
            value={local.status}
            onChange={e => setLocal(l => ({...l, status: e.target.value}))}
          >
            <option value="">All statuses</option>
            {[...WORK_STATUSES, LATE].map(p => (
              <option key={p} title={STATUS_HELP[p]}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label>
          Waiting on
          <select
            aria-label="Waiting on"
            value={local.waiting}
            onChange={e => setLocal(l => ({...l, waiting: e.target.value}))}
          >
            <option value="">Anyone</option>
            {OWNERS.map(o => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </label>
        <label>
          Step
          <select aria-label="Step" value={local.step} onChange={e => setLocal(l => ({...l, step: e.target.value}))}>
            <option value="">Any step</option>
            {steps.map(s => (
              <option key={s.Key} value={s.Key}>
                {s.Lane} · {s.Label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Step status
          <select
            aria-label="Step status"
            value={local.stepState}
            disabled={!local.step}
            onChange={e => setLocal(l => ({...l, stepState: e.target.value as Local['stepState']}))}
          >
            <option value="">Any</option>
            <option value="open">Not complete</option>
            <option value="done">Complete</option>
            <option value="na">Not related</option>
          </select>
        </label>
        <label>
          Sort by
          <select aria-label="Sort by" value={local.sort} onChange={e => setLocal(l => ({...l, sort: e.target.value}))}>
            <option value="newest">Newest first</option>
            <option value="updated">Last updated</option>
            <option value="bid">Bid close, soonest first</option>
            <option value="progress">Least progress first</option>
            <option value="customer">Customer A-Z</option>
          </select>
        </label>
        <div className="overview-legend" aria-label="Legend">
          <span className="legend-done">Complete</span>
          <span className="legend-open">Not complete</span>
          <span className="legend-na">Not related</span>
        </div>
      </div>
      {data && (
        <div className="overview-kpis">
          <section aria-label="Opportunities by status">
            <h2>
              {data.opportunities.length} Opportunities{' '}
              <small>
                {itemCount} item{itemCount === 1 ? '' : 's'} shown
              </small>
            </h2>
            <div className="overview-chips">
              {[...WORK_STATUSES, LATE]
                .filter(p => counts.status[p])
                .map(p => (
                  <button
                    key={p}
                    type="button"
                    className={'overview-chip status-' + p.toLowerCase().replaceAll(' ', '-')}
                    title={STATUS_HELP[p]}
                    aria-pressed={local.status === p}
                    onClick={() => setLocal(l => ({...l, status: l.status === p ? '' : p}))}
                  >
                    <b>{counts.status[p]}</b> {p}
                  </button>
                ))}
            </div>
          </section>
          <section aria-label="Items waiting on">
            <h2>Waiting on</h2>
            <div className="overview-chips">
              {OWNERS.filter(o => counts.waiting[o]).map(o => (
                <button
                  key={o}
                  type="button"
                  className="overview-chip"
                  aria-pressed={local.waiting === o}
                  onClick={() => setLocal(l => ({...l, waiting: l.waiting === o ? '' : o}))}
                >
                  <b>{counts.waiting[o]}</b> {o}
                </button>
              ))}
              {!Object.keys(counts.waiting).length && <span className="muted">Nothing is waiting.</span>}
            </div>
          </section>
        </div>
      )}
      {data?.truncated && (
        <p className="notice" role="status">
          Showing the newest {data.limit} of {data.total} Opportunities. Narrow the filters to see the others.
        </p>
      )}
      <section className="panel" aria-busy={loading}>
        <div className="table-wrap overview-wrap" onScroll={() => setTip(null)}>
          <table className="overview-table" aria-label="Overview">
            <thead>
              <tr className="overview-lanes">
                <th colSpan={8} />
                {lanes.map(l => (
                  <th key={l.lane} colSpan={l.count} className={'lane lane-' + l.lane.toLowerCase()}>
                    {l.lane}
                  </th>
                ))}
              </tr>
              <tr>
                <th className="overview-toggle-column">
                  <span className="sr-only">Workflow</span>
                </th>
                <th>Opportunity</th>
                <th>Customer</th>
                <th>Country</th>
                <th>Sales person</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Waiting on</th>
                {steps.map((s, i) => (
                  <th key={s.Key} className={'overview-step-head lane-' + s.Lane.toLowerCase() + laneStart(steps, i)}>
                    {s.Label}
                  </th>
                ))}
              </tr>
              {!!shown.length && (
                <tr className="overview-totals">
                  <th colSpan={8} scope="row">
                    All shown · {itemCount} items
                  </th>
                  {steps.map((s, i) => {
                    const t = totals[s.Key],
                      related = t.done + t.open;
                    return (
                      <td key={s.Key} className={'overview-step' + laneStart(steps, i)}>
                        <StepRing
                          size={26}
                          label={s.Lane + ' ' + s.Label + ': ' + t.done + ' of ' + related + ' items complete'}
                          parts={[
                            {state: 'done' as State, weight: t.done},
                            {state: 'open' as State, weight: t.open},
                            {state: 'na' as State, weight: t.na}
                          ].filter(p => p.weight)}
                        />
                        <small>{related ? Math.round((100 * t.done) / related) + '%' : '–'}</small>
                      </td>
                    );
                  })}
                </tr>
              )}
            </thead>
            <tbody>
              {pageRows.map(o => {
                const expanded = open.includes(o.OpportunityNumber);
                return (
                  <Fragment key={o.OpportunityNumber}>
                    <tr className={expanded ? 'selected' : undefined}>
                      <td className="overview-toggle-column">
                        <IconButton
                          icon={expanded ? 'up' : 'down'}
                          label={(expanded ? 'Hide' : 'Show') + ' workflow of ' + o.OpportunityNumber}
                          aria-expanded={expanded}
                          disabled={!o.Items.length}
                          onClick={() => toggle(o.OpportunityNumber)}
                        />
                      </td>
                      <td className="overview-opportunity">
                        <button
                          type="button"
                          className="record-link"
                          aria-label={'Open ' + o.OpportunityNumber}
                          onClick={() => goTo({page: 'opportunities', record: o.OpportunityNumber})}
                        >
                          {o.OpportunityNumber}
                        </button>
                        <small title={text(o.OpportunityDesc)}>{text(o.OpportunityDesc)}</small>
                      </td>
                      <td className="overview-customer">{text(o.CustomerName)}</td>
                      <td className="overview-nowrap" title={text(o.MarketName)}>
                        {text(o.MarketCode)}
                      </td>
                      <td className="overview-nowrap">{text(o.SalesPerson)}</td>
                      <td className="overview-status">
                        <WorkStatus value={o.Status} late={o.Late} note={o.StatusNote} />
                        <small>
                          {o.Items.length} item{o.Items.length === 1 ? '' : 's'}
                          {o.BidClose ? ' · bid close ' + o.BidClose : ''}
                        </small>
                      </td>
                      <td className="overview-progress">
                        <span
                          className="overview-bar"
                          role="meter"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={o.Progress}
                          aria-label={'Progress of ' + o.OpportunityNumber}
                        >
                          <span style={{width: o.Progress + '%'}} />
                        </span>
                        <b>{o.Progress}%</b>
                      </td>
                      <td className="overview-waiting">
                        {Object.entries(o.WaitingOn).map(([owner, n]) => (
                          <span key={owner} className={'overview-owner' + (owner === 'On hold' ? ' held' : '')}>
                            {owner}
                            {o.Items.length > 1 ? ' · ' + n : ''}
                          </span>
                        ))}
                        {!Object.keys(o.WaitingOn).length && <span className="muted">—</span>}
                      </td>
                      {steps.map((s, i) => (
                        <StepCell key={s.Key} step={s} opportunity={o} onTip={setTip} start={!!laneStart(steps, i)} />
                      ))}
                    </tr>
                    {expanded && (
                      <tr className="overview-detail">
                        <td colSpan={columns}>
                          <div className="overview-items">
                            {o.Items.map(item => (
                              <span key={item.ItemID}>
                                <b>{itemName(item)}</b> <WorkStatus value={item.Status} late={item.Late} />
                                {item.WaitingOn.length ? ' waiting on ' + item.WaitingOn.join(', ') : ''}
                              </span>
                            ))}
                          </div>
                          <Details key={reload} number={o.OpportunityNumber} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {loading && !data ? (
          <div className="empty">Loading the Overview…</div>
        ) : (
          !loading &&
          !shown.length && (
            <EmptyState
              title={filtered ? 'No Opportunities match these filters.' : 'No Opportunities yet.'}
              hint={filtered ? 'Change or clear the filters to see more.' : undefined}
              onClear={
                filtered
                  ? () => {
                      apply(emptyFilters);
                      setLocal(emptyLocal);
                    }
                  : undefined
              }
            />
          )
        )}
        <Pager
          page={page}
          size={size}
          total={shown.length}
          busy={loading}
          onPage={setPage}
          onSize={n => {
            setSize(n);
            setPage(1);
          }}
          unit="Opportunities"
        />
      </section>
      {tip && <StepTip tip={tip} />}
    </div>
  );
}
