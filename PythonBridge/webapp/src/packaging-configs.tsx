import {useCallback, useEffect, useMemo, useState} from 'react';
import {call, text, date, type Row} from './api';
import {Badge, EmptyState, ErrorNote, Modal, Pager} from './ui';
import {IconButton} from './icons';
import {RequestEditor} from './request-editor';
import {LinkedPackagingRequestView} from './linked-packaging-request';
import {pageAccess} from './workspace-access';
import {layerSummary} from './packaging-config-model';
import {timestamp} from './datetime';
import {configIdFrom, configNumber, goTo, useRoute} from './route';
import {useSession} from './session';

/** Packaging Configs: the accepted packaging of each Single or Mix product, kept as a reusable record
 * (PKC-…). Sales acceptance creates them; this page lists them and opens one read-only at
 * /workbench/packaging-configs/PKC-…, showing only the configuration (no request requirements or workflow). */
type Filters = {search: string; type: string; status: string};
type Product = {id: number; code: string};
type Reply = {rows: Row[]; total: number};
type Usage = Row & {
  Layers: {Layer: string; UnitPrice: number | null; CurrencyCode: string | null}[];
  Pallet: Row | null;
};
type Detail = {config: Row; items: Row[]; usages: Usage[]};
const money = (value: unknown, currency: unknown) =>
  value == null ? '—' : Number(value).toLocaleString(undefined, {maximumFractionDigits: 4}) + ' ' + text(currency);
const empty: Filters = {search: '', type: '', status: ''};
const sortable: Record<string, string> = {
  ConfigNumber: 'Config',
  ProductCode: 'Product',
  AcceptedAt: 'Accepted',
  LastUsedAt: 'Used'
};

export function PackagingConfigs() {
  const route = useRoute();
  const [draft, setDraft] = useState<Filters>(empty),
    [filters, setFilters] = useState<Filters>(empty),
    [product, setProduct] = useState<Product | null>(null),
    [sort, setSort] = useState(''),
    [page, setPage] = useState(1),
    [size, setSize] = useState(25),
    [reload, setReload] = useState(0);
  const [data, setData] = useState<Reply>({rows: [], total: 0}),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const query = new URLSearchParams({
      search: filters.search,
      config_type: filters.type,
      status: filters.status,
      page: String(page),
      page_size: String(size),
      sort,
      ...(product ? {product_id: String(product.id)} : {})
    });
    call<Reply>('/api/packaging-configs?' + query.toString())
      .then(reply => {
        if (active) setData(reply);
      })
      .catch(e => {
        if (active) {
          setData({rows: [], total: 0});
          setError(e.message);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filters, product, sort, page, size, reload]);
  const filtered = !!product || Object.values(filters).some(v => v !== '');
  const clearFilters = () => {
    setDraft(empty);
    setFilters(empty);
    setProduct(null);
    setPage(1);
  };
  const toggleSort = (column: string) => {
    setSort(current =>
      current === column + ':asc' ? column + ':desc' : current === column + ':desc' ? '' : column + ':asc'
    );
    setPage(1);
  };
  const ariaSort = (column: string) =>
    sort === column + ':asc' ? 'ascending' : sort === column + ':desc' ? 'descending' : 'none';
  const open = configIdFrom(route.record);
  return (
    <div className="customers-page opportunity-page packaging-configs-page">
      <div className="customer-heading">
        <h1>Packaging Configs</h1>
        <p className="packaging-configs-intro">
          The accepted packaging of each Single or Mix product. Open one to see the full response, or find it with Copy
          reference when answering a new request.
        </p>
      </div>
      <ErrorNote value={error} />
      <form
        className="filters"
        onSubmit={e => {
          e.preventDefault();
          setPage(1);
          setFilters({...draft, search: draft.search.trim()});
        }}
      >
        <label>
          Search
          <input
            aria-label="Search Packaging Configs"
            maxLength={200}
            placeholder="PKC number or product"
            value={draft.search}
            onChange={e => setDraft(d => ({...d, search: e.target.value}))}
          />
        </label>
        <label>
          Type
          <select
            aria-label="Config type"
            value={draft.type}
            onChange={e => {
              const type = e.target.value;
              setDraft(d => ({...d, type}));
              setFilters(f => ({...f, type}));
              setPage(1);
            }}
          >
            <option value="">All types</option>
            <option>Single</option>
            <option>Mix</option>
          </select>
        </label>
        <label>
          Status
          <select
            aria-label="Config status"
            value={draft.status}
            onChange={e => {
              const status = e.target.value;
              setDraft(d => ({...d, status}));
              setFilters(f => ({...f, status}));
              setPage(1);
            }}
          >
            <option value="">All statuses</option>
            <option>Active</option>
            <option>Duplicate</option>
          </select>
        </label>
        <button className="primary" disabled={loading}>
          Search
        </button>
        <button type="button" disabled={loading} onClick={clearFilters}>
          Clear
        </button>
        <IconButton
          icon="refresh"
          label="Refresh Packaging Configs"
          disabled={loading}
          onClick={() => setReload(n => n + 1)}
        />
      </form>
      {product && (
        <p className="packaging-config-filter">
          Showing configs for product <strong>{product.code}</strong>
          <button
            type="button"
            onClick={() => {
              setProduct(null);
              setPage(1);
            }}
          >
            Show all products
          </button>
        </p>
      )}
      <section className="panel" aria-busy={loading}>
        <div className="table-wrap">
          <table className="packaging-config-table" aria-label="Packaging Configs">
            <thead>
              <tr>
                {(['ConfigNumber', 'ProductCode'] as const).map(column => (
                  <th key={column} aria-sort={ariaSort(column)}>
                    <button type="button" className="sort-heading" onClick={() => toggleSort(column)}>
                      {sortable[column]}
                    </button>
                  </th>
                ))}
                <th>Type</th>
                <th>Packaging layers</th>
                <th>Net weight (g)</th>
                <th>Pallet</th>
                <th>Container</th>
                <th aria-sort={ariaSort('LastUsedAt')}>
                  <button type="button" className="sort-heading" onClick={() => toggleSort('LastUsedAt')}>
                    Used
                  </button>
                </th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {!loading &&
                data.rows.map(row => {
                  const layers = layerSummary(row);
                  return (
                    <tr key={String(row.ID)}>
                      <td>
                        <button
                          type="button"
                          className="record-link"
                          aria-label={'Open Packaging Config ' + String(row.ConfigNumber)}
                          onClick={() => goTo({page: 'packaging-configs', record: String(row.ConfigNumber)})}
                        >
                          {text(row.ConfigNumber)}
                        </button>
                      </td>
                      <td>
                        <span className="config-product">
                          <strong>{text(row.ProductCode)}</strong>
                          <span>{text(row.ProductName)}</span>
                        </span>
                      </td>
                      <td>{row.ConfigType === 'Mix' ? 'Mix · ' + Number(row.ChildCount) + ' children' : 'Single'}</td>
                      <td title={layers.label}>
                        <span className="config-layers">{layers.short}</span> {layers.label}
                      </td>
                      <td>{row.NetWeightGrams == null ? '—' : Number(row.NetWeightGrams).toLocaleString()}</td>
                      <td>{text(row.PalletSize)}</td>
                      <td>{text(row.ContainerType)}</td>
                      <td>
                        <span className="config-product">
                          <strong>{Number(row.UsageCount) || 0}×</strong>
                          <span>last {date(row.LastUsedAt)}</span>
                        </span>
                      </td>
                      <td>
                        <Badge value={row.Status} />
                        {row.DuplicateOf && <small className="config-duplicate-of">of {text(row.DuplicateOf)}</small>}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
        {loading && !data.rows.length ? (
          <div className="empty">Loading Packaging Configs…</div>
        ) : (
          !loading &&
          !data.rows.length && (
            <EmptyState
              title={filtered ? 'No Packaging Configs match these filters.' : 'No Packaging Configs yet.'}
              hint={
                filtered
                  ? 'Change or clear the filters to see more.'
                  : 'A config is saved when Sales accepts a packaging response.'
              }
              onClear={filtered ? clearFilters : undefined}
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
          unit="configs"
        />
      </section>
      {open && (
        <PackagingConfigView
          id={open}
          onClose={() => goTo({page: 'packaging-configs', record: null})}
          onProduct={next => {
            setProduct(next);
            setDraft(empty);
            setFilters(empty);
            setPage(1);
            goTo({page: 'packaging-configs', record: null});
          }}
        />
      )}
    </div>
  );
}

/** One config, read-only: a summary banner above the accepted request items. */
export function PackagingConfigView({
  id,
  onClose,
  onProduct
}: {
  id: number;
  onClose: () => void;
  onProduct?: (product: Product) => void;
}) {
  const session = useSession();
  const [detail, setDetail] = useState<Detail | null>(null),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [source, setSource] = useState(false);
  useEffect(() => {
    let active = true;
    setDetail(null);
    setError('');
    call<Detail>('/api/packaging-configs/' + encodeURIComponent(configNumber(id)))
      .then(reply => {
        if (active) setDetail(reply);
      })
      .catch(e => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [id, retry]);
  const items = detail?.items;
  const loadItems = useCallback(
    (_request: number, page: number, size = 200) =>
      Promise.resolve({
        rows: (items ?? []).slice((page - 1) * size, page * size),
        total: items?.length ?? 0,
        page,
        page_size: size
      }),
    [items]
  );
  // The dialog needs a request identity for its loader only; no request details are shown.
  const request = useMemo(() => (detail ? {RequestID: detail.config.RequestID} : null), [detail]);
  if (!detail || !request)
    return (
      <Modal label="Packaging Config" className="dialog opportunity-editor record-dialog" onClose={onClose}>
        <header className="customer-editor-heading">
          <h2>{configNumber(id)}</h2>
          <IconButton icon="close" label="Close Packaging Config" onClick={onClose} />
        </header>
        {error ? (
          <>
            <ErrorNote value={error} />
            <button type="button" onClick={() => setRetry(n => n + 1)}>
              Retry
            </button>
          </>
        ) : (
          <p role="status">Loading Packaging Config…</p>
        )}
      </Modal>
    );
  const c = detail.config,
    layers = layerSummary(c),
    others = Number(c.ProductConfigCount) - 1;
  const banner = (
    <section className="panel packaging-config-banner" aria-label="Packaging Config summary">
      <div className="packaging-config-facts">
        <div>
          <span>Status</span>
          <Badge value={c.Status} />
        </div>
        <div>
          <span>Product</span>
          <strong>
            {text(c.ProductCode)} · {text(c.ProductName)}
          </strong>
        </div>
        <div>
          <span>Type</span>
          <strong>{c.ConfigType === 'Mix' ? 'Mix · ' + Number(c.ChildCount) + ' children' : 'Single'}</strong>
        </div>
        <div>
          <span>Packaging layers</span>
          <strong>
            {layers.label} ({layers.count})
          </strong>
        </div>
        <div>
          <span>Pallet</span>
          <strong>{text(c.PalletSize)}</strong>
        </div>
        <div>
          <span>First accepted</span>
          <strong>
            {text(timestamp(c.AcceptedAt))} · {text(c.AcceptedByName)}
          </strong>
        </div>
        <div>
          <span>Used</span>
          <strong>
            {Number(c.UsageCount) || 0}× · last {date(c.LastUsedAt)}
          </strong>
        </div>
      </div>
      <div className="packaging-config-actions">
        {/* Traceability only: the request number, opened read-only; no request details live in the config. */}
        {c.RequestNumber && pageAccess(session, 'requests') && (
          <button
            type="button"
            aria-label={'Open source request ' + String(c.RequestNumber)}
            onClick={() => setSource(true)}
          >
            Source request {text(c.RequestNumber)}
          </button>
        )}
        {onProduct && others > 0 && (
          <button type="button" onClick={() => onProduct({id: Number(c.ProductID), code: String(c.ProductCode)})}>
            {others} other config{others === 1 ? '' : 's'} for this product
          </button>
        )}
      </div>
      {c.Status === 'Duplicate' && (
        <p className="notice">
          Identical to{' '}
          <button
            type="button"
            className="record-link"
            onClick={() => goTo({page: 'packaging-configs', record: String(c.DuplicateOf)})}
          >
            {text(c.DuplicateOf)}
          </button>
          , which was accepted earlier. Both were accepted before configs were matched; new identical responses use{' '}
          {text(c.DuplicateOf)}.
        </p>
      )}
      {detail.usages.length > 0 && (
        <details className="config-usages">
          <summary>Use history ({detail.usages.length})</summary>
          <table aria-label="Packaging Config use history">
            <thead>
              <tr>
                <th>Accepted</th>
                <th>By</th>
                <th>Layer prices / unit</th>
                <th>Pallet price</th>
              </tr>
            </thead>
            <tbody>
              {detail.usages.map(usage => (
                <tr key={String(usage.ID)}>
                  <td>{text(timestamp(usage.AcceptedAt))}</td>
                  <td>{text(usage.AcceptedByName)}</td>
                  <td>
                    {usage.Layers.length
                      ? usage.Layers.map(l => l.Layer + ' ' + money(l.UnitPrice, l.CurrencyCode)).join(' · ')
                      : '—'}
                  </td>
                  <td>{usage.Pallet ? money(usage.Pallet.UnitPrice, usage.Pallet.CurrencyCode) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {c.SnapshotOrigin === 'Migration' && (
        <p className="packaging-config-note">
          Accepted before Packaging Configs existed; captured from the approved response on{' '}
          {text(timestamp(c.SnapshotCapturedAt))}.
        </p>
      )}
    </section>
  );
  return (
    <>
      <RequestEditor
        request={request}
        readOnly
        canAssign={false}
        user={session.username}
        title={String(c.ConfigNumber)}
        dialogLabel="Packaging Config view"
        banner={banner}
        configLinks={false}
        configurationOnly
        loadItems={loadItems}
        onClose={onClose}
        onSaved={() => {}}
      />
      {source && (
        <LinkedPackagingRequestView
          id={Number(c.RequestID)}
          number={String(c.RequestNumber)}
          onClose={() => setSource(false)}
        />
      )}
    </>
  );
}
