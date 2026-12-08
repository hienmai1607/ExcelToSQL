import {DateInput} from './date-input';
import {BusinessDelete} from './business-delete';
import {ResizableTable, ColumnResizer, columnWidth} from './column-widths';
import {useEffect, useState} from 'react';
import {call, text, type Page, type Row} from './api';
import {useProfile} from './profile';
import {Badge, ErrorNote, Pager, PageSizeSetting, LayoutPanel, ColumnOrder, Notification, InfoTip} from './ui';
import {IconButton} from './icons';
import {MasterEditor} from './master-editor';
import {ProductStructure} from './product-mix';
import {
  masterConfig,
  requiredMasterColumns,
  enforceMasterColumns,
  defaultLayout,
  filterLabels,
  lookupLabel,
  displayValue,
  exportValue,
  type MasterEntity,
  type MasterLayout,
  type MasterRule,
  type Lookups
} from './master-config';
import './masters.css';
export function PackagingMaster({entity, canWrite}: {entity: MasterEntity; canWrite: boolean}) {
  const config = masterConfig[entity],
    {profile, ready, saving: profileSaving, save: saveProfile} = useProfile();
  const [view, setView] = useState<MasterLayout>(() => defaultLayout(entity)),
    [filters, setFilters] = useState<Record<string, string>>({}),
    [page, setPage] = useState(1),
    [revision, setRevision] = useState(0);
  const [data, setData] = useState<Page>({rows: [], total: 0, page: 1}),
    [lookups, setLookups] = useState<Lookups>({materials: [], currencies: [], creators: []});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [lookupError, setLookupError] = useState(''),
    [actionError, setActionError] = useState(''),
    [notice, setNotice] = useState('');
  const [layoutOpen, setLayoutOpen] = useState(false),
    [sortOpen, setSortOpen] = useState(false),
    [editing, setEditing] = useState<{row: Row | null} | null>(null),
    [exporting, setExporting] = useState(false),
    [grading, setGrading] = useState<Row | null>(null);
  const recordKey =
    entity === 'products'
      ? 'ProductCode'
      : entity === 'materials' || entity === 'raw-materials'
        ? 'MaterialCode'
        : null;
  const tableColumns = view.columns.filter(c => c !== recordKey);
  const recordLabel = (row: Row) => String((recordKey ? row[recordKey] : null) || '#' + row.ID);
  const saved = JSON.stringify(profile.settings.masters?.[entity] || null);
  useEffect(() => {
    if (ready) {
      const v = enforceMasterColumns(entity, profile.settings.masters?.[entity] || defaultLayout(entity));
      setView(v);
      setFilters(v.values);
      setPage(1);
    }
  }, [ready, saved, entity]);
  useEffect(() => {
    let active = true;
    setLookupError('');
    call<Lookups>('/api/workbench/masters/lookups' + '?entity=' + entity)
      .then(x => {
        if (active) setLookups(x);
      })
      .catch(e => {
        if (active) setLookupError(e.message);
      });
    return () => {
      active = false;
    };
  }, [revision, entity]);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    const query = new URLSearchParams({
      page: String(page),
      page_size: String(view.page_size),
      sort: JSON.stringify(view.sort),
      ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== ''))
    });
    call<Page>('/api/workbench/masters/' + entity + '?' + query)
      .then(x => {
        if (active) {
          setData(x);
          if (page > 1 && !x.rows.length) setPage(Math.max(1, Math.ceil(x.total / view.page_size)));
        }
      })
      .catch(e => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [entity, page, view.page_size, view.sort, filters, revision]);
  function changeSort(sort: MasterRule[]) {
    setView(x => ({...x, sort}));
    setPage(1);
  }
  function quickSort(column: string, append: boolean) {
    const rule: MasterRule = {
      column,
      direction: view.sort.find(r => r.column === column)?.direction === 'asc' ? 'desc' : 'asc'
    };
    changeSort(
      append
        ? view.sort.some(r => r.column === column)
          ? view.sort.map(r => (r.column === column ? rule : r))
          : view.sort.length < 8
            ? [...view.sort, rule]
            : view.sort
        : [rule]
    );
  }
  function toggleFilter(key: string) {
    setView(x => ({
      ...x,
      filters: x.filters.includes(key) ? x.filters.filter(k => k !== key) : [...x.filters, key],
      values: {...x.values, [key]: ''}
    }));
    setFilters(x => ({...x, [key]: ''}));
    setPage(1);
  }
  async function persist() {
    setActionError('');
    try {
      await saveProfile({...profile.settings, masters: {...profile.settings.masters, [entity]: view}});
      setNotice('Layout and filters saved to your profile.');
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Profile save failed.');
    }
  }
  async function localExcel() {
    setExporting(true);
    setActionError('');
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      const user = sessionStorage.getItem('bridge.testUser');
      if (user) headers['X-User-Name'] = user;
      const response = await fetch(
        entity === 'products'
          ? '/api/workbench/product-excel/download'
          : '/api/workbench/master-excel/' + entity + '/download',
        {
          method: 'POST',
          headers,
          credentials: 'same-origin',
          body: JSON.stringify({layout: {...view, values: filters}, page})
        }
      );
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.detail || 'Excel download failed (' + response.status + ').');
      }
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement('a');
      link.href = url;
      link.download =
        entity === 'packaging-types'
          ? 'Packaging_Type_Local_Update.xlsm'
          : entity === 'pallets'
            ? 'Pallet_Master_Local_Update.xlsm'
            : entity === 'raw-materials'
              ? 'Raw_Material_Local_Update.xlsm'
              : entity === 'raw-prices'
                ? 'Raw_Material_Pricing_Local_Update.xlsm'
                : entity === 'uoms'
                  ? 'UoM_Local_Update.xlsm'
                  : entity === 'vendors'
                    ? 'Vendor_Local_Update.xlsm'
                    : entity === 'products'
                      ? 'Product_Local_Update.xlsm'
                      : entity === 'materials'
                        ? 'Packaging_Material_Local_Update.xlsm'
                        : 'Packaging_Pricing_Local_Update.xlsm';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setNotice(
        'Open the downloaded workbook in desktop Excel. Use the Controls sheet for Save, Refresh, filters and pages. Enable macros only through your company-approved trust policy.'
      );
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Excel download failed.');
    } finally {
      setExporting(false);
    }
  }
  async function exportView() {
    setExporting(true);
    setActionError('');
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      const user = sessionStorage.getItem('bridge.testUser');
      if (user) headers['X-User-Name'] = user;
      const response = await fetch('/api/workbench/masters/' + entity + '/export', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({
          columns: view.columns,
          rows: data.rows.map(r => view.columns.map(c => exportValue(r, c)))
        })
      });
      if (!response.ok) throw new Error('Export failed (' + response.status + ').');
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement('a');
      link.href = url;
      link.download = entity + '-current-view.xlsx';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  }
  return (
    <section className="customers-page">
      <div className="page-heading customer-heading">
        <h1>{config.title}</h1>
        {!canWrite && <Badge value="Read only" />}
      </div>
      <div className="view-toolbar" role="toolbar" aria-label="Master tasks">
        <IconButton icon="refresh" label="Refresh" disabled={busy} onClick={() => setRevision(n => n + 1)} />
        <IconButton icon="sort" label="Sort options" aria-expanded={sortOpen} onClick={() => setSortOpen(x => !x)} />
        <IconButton
          icon="layout"
          label="Layout options"
          aria-expanded={layoutOpen}
          onClick={() => setLayoutOpen(x => !x)}
        />
        <IconButton
          icon="export"
          label="Excel local template"
          disabled={busy || exporting || !!error}
          onClick={canWrite && entity !== 'raw-grades' ? localExcel : exportView}
        />
      </div>
      {sortOpen && (
        <LayoutPanel className="layout-panel" aria-label="Master sort">
          <h2>Sort records</h2>
          <p>Top rule first. Sorting applies before pagination.</p>
          {view.sort.map((r, i) => (
            <div className="sort-rule" key={r.column}>
              <span>{i + 1}</span>
              <label>
                Column
                <select
                  aria-label={'Sort column ' + (i + 1)}
                  value={r.column}
                  onChange={e => changeSort(view.sort.map((s, n) => (n === i ? {...s, column: e.target.value} : s)))}
                >
                  {Object.entries(config.columns)
                    .filter(([c]) => c === r.column || !view.sort.some(s => s.column === c))
                    .map(([c, l]) => (
                      <option key={c} value={c}>
                        {l}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Direction
                <select
                  aria-label={'Sort direction ' + (i + 1)}
                  value={r.direction}
                  onChange={e =>
                    changeSort(
                      view.sort.map((s, n) => (n === i ? {...s, direction: e.target.value as 'asc' | 'desc'} : s))
                    )
                  }
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              </label>
              <IconButton
                icon="up"
                label={'Raise sort priority ' + (i + 1)}
                disabled={i === 0}
                onClick={() => {
                  const s = [...view.sort];
                  [s[i], s[i - 1]] = [s[i - 1], s[i]];
                  changeSort(s);
                }}
              />
              <IconButton
                icon="close"
                label={'Remove sort ' + (i + 1)}
                onClick={() => changeSort(view.sort.filter((_, n) => n !== i))}
              />
            </div>
          ))}
          <div className="actions">
            <button
              disabled={view.sort.length >= 8}
              onClick={() =>
                changeSort([
                  ...view.sort,
                  {
                    column: Object.keys(config.columns).find(c => !view.sort.some(s => s.column === c))!,
                    direction: 'asc'
                  }
                ])
              }
            >
              Add sort column
            </button>
            <button onClick={() => changeSort(defaultLayout(entity).sort)}>Reset sort</button>
            <button onClick={() => setSortOpen(false)}>Close sort</button>
          </div>
        </LayoutPanel>
      )}
      {layoutOpen && (
        <LayoutPanel className="layout-panel" aria-label="Master layout">
          <h2>Your layout</h2>
          <PageSizeSetting
            value={view.page_size}
            onChange={page_size => {
              setView(v => ({...v, page_size}));
              setPage(1);
            }}
          />
          <div className="layout-options">
            <fieldset>
              <legend>Visible columns</legend>
              {Object.entries(config.columns)
                .sort(([, a], [, b]) => a.localeCompare(b, 'en', {sensitivity: 'base'}))
                .map(([c, l]) => (
                  <label key={c}>
                    <input
                      type="checkbox"
                      checked={view.columns.includes(c)}
                      disabled={
                        requiredMasterColumns(entity).includes(c) ||
                        (view.columns.length === 1 && view.columns.includes(c))
                      }
                      title={requiredMasterColumns(entity).includes(c) ? 'Required column — always visible' : undefined}
                      onChange={() =>
                        setView(x => ({
                          ...x,
                          columns: x.columns.includes(c) ? x.columns.filter(k => k !== c) : [...x.columns, c]
                        }))
                      }
                    />
                    {l}
                  </label>
                ))}
            </fieldset>
            <fieldset>
              <legend>Column order</legend>
              <ColumnOrder
                columns={view.columns}
                labels={config.columns}
                onChange={columns => setView(v => ({...v, columns}))}
              />
            </fieldset>
            <fieldset>
              <legend>Visible filters</legend>
              {config.filters.map(f => (
                <label key={f}>
                  <input type="checkbox" checked={view.filters.includes(f)} onChange={() => toggleFilter(f)} />
                  {filterLabels[f]}
                </label>
              ))}
            </fieldset>
          </div>
          <div className="actions">
            <button
              onClick={() => {
                const v = defaultLayout(entity);
                setView(v);
                setFilters({});
                setPage(1);
              }}
            >
              Reset layout
            </button>
            <button className="primary" disabled={!ready || profileSaving} onClick={persist}>
              Save layout to profile
            </button>
            <button onClick={() => setLayoutOpen(false)}>Close layout</button>
          </div>
        </LayoutPanel>
      )}

      <Notification value={notice} onDismiss={() => setNotice('')} />
      <form
        className="filters"
        onSubmit={e => {
          e.preventDefault();
          setFilters(view.values);
          setPage(1);
        }}
      >
        {view.filters.map(f => (
          <label key={f}>
            {filterLabels[f]}
            {['material_id', 'currency_id', 'created_by', 'status'].includes(f) ? (
              <select
                aria-label={filterLabels[f]}
                value={view.values[f] || ''}
                onChange={e => setView(x => ({...x, values: {...x.values, [f]: e.target.value}}))}
              >
                <option value="">All</option>
                {f === 'status'
                  ? ['Active', 'Block'].map(v => <option key={v}>{v}</option>)
                  : (f === 'material_id'
                      ? lookups.materials
                      : f === 'currency_id'
                        ? lookups.currencies
                        : lookups.creators
                    ).map(r => (
                      <option key={String(r.ID)} value={String(r.ID)}>
                        {f === 'created_by'
                          ? text(r.UserName)
                          : lookupLabel(r, f === 'material_id' ? 'material' : 'currency')}
                      </option>
                    ))}
              </select>
            ) : f === 'as_of' ? (
              <DateInput
                aria-label={filterLabels[f]}
                value={view.values[f] || ''}
                onValueChange={value => setView(x => ({...x, values: {...x.values, [f]: value}}))}
              />
            ) : (
              <input
                aria-label={filterLabels[f]}
                type="text"
                maxLength={200}
                placeholder={
                  f === 'search'
                    ? entity === 'vendors'
                      ? 'Vendor name, NPD Code or address starts with…'
                      : 'Code or name starts with…'
                    : undefined
                }
                value={view.values[f] || ''}
                onChange={e => setView(x => ({...x, values: {...x.values, [f]: e.target.value}}))}
              />
            )}
          </label>
        ))}
        <button className="primary" disabled={busy} type="submit">
          Search
        </button>
        <button
          type="button"
          onClick={() => {
            setView(x => ({...x, values: {}}));
            setFilters({});
            setPage(1);
          }}
        >
          Clear
        </button>
      </form>
      <ErrorNote value={error || lookupError || actionError} />
      <div className="panel" aria-busy={busy}>
        <div className="table-wrap">
          <ResizableTable
            pinFirstColumn
            disabled={!ready || profileSaving}
            columns={tableColumns}
            widths={view.column_widths}
            leading={[columnWidth(view.column_widths, recordKey || '_Actions')]}
            onResize={(key, width) => setView(v => ({...v, column_widths: {...v.column_widths, [key]: width}}))}
          >
            <thead>
              <tr>
                <th
                  className="customer-actions record-id-column"
                  aria-sort={
                    recordKey && view.sort[0]?.column === recordKey
                      ? view.sort[0].direction === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : 'none'
                  }
                >
                  {recordKey ? (
                    <button
                      className="sort-heading"
                      aria-label={'Sort by ' + config.columns[recordKey]}
                      onClick={e => quickSort(recordKey, e.shiftKey)}
                    >
                      {config.columns[recordKey]}
                      {view.sort.some(s => s.column === recordKey) && (
                        <span>
                          {view.sort.find(s => s.column === recordKey)!.direction === 'asc' ? '↑' : '↓'}
                          {view.sort.findIndex(s => s.column === recordKey) + 1}
                        </span>
                      )}
                    </button>
                  ) : (
                    <span>Record</span>
                  )}
                  <ColumnResizer
                    column={recordKey || '_Actions'}
                    label={recordKey ? config.columns[recordKey] : 'Actions'}
                  />
                  {canWrite && (
                    <IconButton
                      icon="plus"
                      label={'New ' + config.singular}
                      disabled={!!editing || !!lookupError}
                      onClick={() => setEditing({row: null})}
                    />
                  )}
                </th>
                {tableColumns.map(c => {
                  const index = view.sort.findIndex(s => s.column === c);
                  return (
                    <th
                      key={c}
                      aria-sort={index === 0 ? (view.sort[0].direction === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <button
                        className="sort-heading"
                        aria-label={'Sort by ' + config.columns[c]}
                        onClick={e => quickSort(c, e.shiftKey)}
                      >
                        {config.columns[c]}
                        {index >= 0 && (
                          <span>
                            {view.sort[index].direction === 'asc' ? '↑' : '↓'}
                            {index + 1}
                          </span>
                        )}
                      </button>
                      <ColumnResizer column={c} label={config.columns[c]} />
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {busy || error || !data.rows.length ? (
                <tr>
                  <td colSpan={tableColumns.length + 1} className="empty">
                    {busy ? 'Loading…' : error ? 'Unable to load records.' : 'No records found.'}
                  </td>
                </tr>
              ) : (
                data.rows.map(r => (
                  <tr key={String(r.ID)}>
                    <td className="customer-actions record-id-column">
                      <div className="record-reference">
                        <button
                          className="record-link"
                          aria-label={(canWrite ? 'Edit ' : 'View ') + config.singular + ' ' + r.ID}
                          disabled={!!editing}
                          onClick={() => setEditing({row: r})}
                        >
                          {recordLabel(r)}
                        </button>
                        <BusinessDelete
                          entity={entity}
                          id={r.ID}
                          version={r.RowVersion}
                          label={config.singular + ' ' + recordLabel(r)}
                          allowed={canWrite}
                          disabled={!!editing || !!grading}
                          onDeleted={() => {
                            setNotice('Record deleted.');
                            setRevision(n => n + 1);
                          }}
                        />
                        {entity === 'products' && (
                          <IconButton
                            icon="grade"
                            label={'Grades for product ' + r.ID}
                            disabled={!!editing || !!grading}
                            onClick={() => setGrading(r)}
                          />
                        )}
                      </div>
                    </td>
                    {tableColumns.map(c => (
                      <td key={c}>
                        {c === 'IsMix' ? (
                          <Badge value={!r.IsMix ? 'Not enabled' : r.MixReady ? 'Active' : 'Setup required'} />
                        ) : c === 'Status' ? (
                          <Badge value={r.Status} />
                        ) : (
                          text(
                            entity === 'pallets' && c === 'PalletAreaMM2' && r.PalletAreaMM2 == null
                              ? r.ConversionStatus
                              : displayValue(r, c)
                          )
                        )}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </ResizableTable>
        </div>
        <Pager
          page={page}
          size={view.page_size}
          total={data.total}
          busy={busy}
          onPage={setPage}
          onSize={n => {
            setView(x => ({...x, page_size: n}));
            setPage(1);
          }}
        />
      </div>
      {editing && (
        <MasterEditor
          entity={entity}
          row={editing.row}
          readOnly={!canWrite}
          lookups={lookups}
          onClose={() => setEditing(null)}
          onSaved={count => {
            setNotice(count + ' record(s) saved.');
            setRevision(n => n + 1);
          }}
        />
      )}
      {grading && (
        <ProductStructure product={grading} onClose={() => setGrading(null)} onSaved={() => setRevision(n => n + 1)} />
      )}
    </section>
  );
}
