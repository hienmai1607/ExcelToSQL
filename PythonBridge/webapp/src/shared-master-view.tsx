import {useEffect, useState} from 'react';
import {call, text, type Row, type Page} from './api';
import {useProfile} from './profile';
import {IconButton} from './icons';
import {Badge, ErrorNote, Pager, Notification, LayoutPanel, ColumnOrder, PageSizeSetting} from './ui';
import {ResizableTable, ColumnResizer, columnWidth} from './column-widths';
import type {MasterLayout, MasterRule} from './master-config';
import './masters.css';
type Entity =
  | 'ports'
  | 'loss-defaults'
  | 'loss-processes'
  | 'categories'
  | 'grade-densities'
  | 'ingredients'
  | 'ingredient-prices'
  | 'npd-categories'
  | 'ingredient-groups';
const NPD: Entity[] = ['ingredients', 'ingredient-prices', 'npd-categories', 'ingredient-groups'];
const LOCAL_TEMPLATES: Partial<Record<Entity, string>> = {
  ingredients: 'Ingredients_Master_Local_Update.xlsm',
  'ingredient-prices': 'Ingredient_Pricing_Local_Update.xlsm'
};
type Props = {
  recordField?: string;
  recordFieldLabel?: string;
  filterKeys?: string[];
  /** Drop-down filters beyond Search and Status. */
  extraFilters?: Record<string, {label: string; options: [string, string][]}>;
  /** Columns users can add in Layout options but that start hidden. */
  hiddenByDefault?: string[];
  entity: Entity;
  title: string;
  newLabel: string;
  recordLabel: string;
  columns: Record<string, string>;
  initialSort: string;
  canWrite: boolean;
  revision: number;
  notice: string;
  onDismiss: () => void;
  onEdit: (row: Row | null) => void;
  display?: (row: Row, column: string) => string;
};
export function SharedMasterView({
  recordField,
  recordFieldLabel,
  extraFilters = {},
  filterKeys = ['search', 'status', ...Object.keys(extraFilters)],
  hiddenByDefault = [],
  entity,
  title,
  newLabel,
  recordLabel,
  columns,
  initialSort,
  canWrite,
  revision,
  notice,
  onDismiss,
  onEdit,
  display
}: Props) {
  const {profile, ready, saving, save} = useProfile();
  const defaults = (): MasterLayout => ({
    columns: Object.keys(columns).filter(c => c !== recordField && !hiddenByDefault.includes(c)),
    sort: [{column: initialSort, direction: 'asc'}],
    filters: filterKeys,
    values: {},
    page_size: 25
  });
  const [view, setView] = useState(defaults),
    [filters, setFilters] = useState<Record<string, string>>({}),
    [page, setPage] = useState(1),
    [refresh, setRefresh] = useState(0),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [actionError, setActionError] = useState(''),
    [message, setMessage] = useState(''),
    [layoutOpen, setLayoutOpen] = useState(false),
    [sortOpen, setSortOpen] = useState(false),
    [exporting, setExporting] = useState(false);
  const [data, setData] = useState<Page>({rows: [], total: 0, page: 1});
  const saved = JSON.stringify(profile.settings.shared_masters?.[entity] ?? null);
  useEffect(() => {
    if (ready) {
      const next = profile.settings.shared_masters?.[entity] ?? defaults();
      const visible = next.columns.filter(c => c in columns && c !== recordField),
        sort = next.sort.filter(r => r.column in columns),
        // A saved layout can name filters that the page no longer offers: they are not shown or sent.
        values = Object.fromEntries(Object.entries(next.values ?? {}).filter(([key]) => filterKeys.includes(key)));
      setView({
        ...next,
        filters: next.filters.filter(key => filterKeys.includes(key)),
        values,
        columns: visible.length ? visible : defaults().columns,
        sort: sort.length ? sort : defaults().sort,
        column_widths: Object.fromEntries(
          Object.entries(next.column_widths ?? {}).filter(([key]) => key === '_Actions' || key in columns)
        )
      });
      setFilters(values);
      setPage(1);
    }
  }, [ready, saved, entity]);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    const query = new URLSearchParams({
      page: String(page),
      page_size: String(view.page_size),
      sort: JSON.stringify(view.sort),
      ...filters
    });
    call<Page>((NPD.includes(entity) ? '/api/npd/' : '/api/') + entity + '?' + query)
      .then(result => {
        if (active) {
          setData(result);
          if (page > 1 && !result.rows.length) setPage(Math.max(1, Math.ceil(result.total / view.page_size)));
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
  }, [entity, page, view.page_size, view.sort, filters, refresh, revision]);
  function changeSort(sort: MasterRule[]) {
    setView(v => ({...v, sort}));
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
          : [...view.sort, rule]
        : [rule]
    );
  }
  async function persist() {
    setActionError('');
    try {
      await save({...profile.settings, shared_masters: {...profile.settings.shared_masters, [entity]: view}});
      setMessage('Layout and filters saved to your profile.');
    } catch (e) {
      setActionError((e as Error).message);
    }
  }
  async function exportPage() {
    setExporting(true);
    setActionError('');
    try {
      const exportColumns = recordField ? [recordField, ...view.columns] : view.columns;
      const headers: Record<string, string> = {'Content-Type': 'application/json'},
        user = sessionStorage.getItem('bridge.testUser');
      if (user) headers['X-User-Name'] = user;
      const response = await fetch((NPD.includes(entity) ? '/api/npd/' : '/api/') + entity + '/export', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({
          columns: exportColumns,
          rows: data.rows.map(row => exportColumns.map(column => (display ? display(row, column) : text(row[column]))))
        })
      });
      if (!response.ok) throw new Error('Excel export failed (' + response.status + ').');
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement('a');
      link.href = url;
      link.download = entity + '-current-view.xlsx';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }
  const filterLabel = (key: string) => extraFilters[key]?.label ?? (key === 'search' ? 'Search' : 'Status');
  // Editors receive the macro-enabled Local Update workbook; read-only users keep the static export.
  const localFile = canWrite ? LOCAL_TEMPLATES[entity] : undefined;
  async function localTemplate() {
    setExporting(true);
    setActionError('');
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'},
        user = sessionStorage.getItem('bridge.testUser');
      if (user) headers['X-User-Name'] = user;
      const response = await fetch('/api/workbench/master-excel/' + entity + '/download', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({layout: {...view, values: filters}, page})
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(
          typeof detail.detail === 'string' ? detail.detail : 'Excel download failed (' + response.status + ').'
        );
      }
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement('a');
      link.href = url;
      link.download = localFile!;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setMessage(
        'Open the downloaded workbook in desktop Excel. Use the Controls sheet for Save, Refresh, filters and pages. Enable macros only through your company-approved trust policy.'
      );
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }
  return (
    <>
      <div className="page-heading customer-heading">
        <h1>{title}</h1>
        {!canWrite && <Badge value="Read only" />}
      </div>
      <div className="view-toolbar" role="toolbar" aria-label="Master tasks">
        <IconButton icon="refresh" label="Refresh" disabled={busy} onClick={() => setRefresh(n => n + 1)} />
        <IconButton icon="sort" label="Sort options" aria-expanded={sortOpen} onClick={() => setSortOpen(v => !v)} />
        <IconButton
          icon="layout"
          label="Layout options"
          aria-expanded={layoutOpen}
          onClick={() => setLayoutOpen(v => !v)}
        />
        <IconButton
          icon="export"
          label="Excel local template"
          disabled={busy || exporting || !!error || (!localFile && !data.rows.length)}
          onClick={localFile ? localTemplate : exportPage}
        />
        <IconButton icon="save" label="Save layout to profile" disabled={!ready || saving} onClick={persist} />
      </div>
      {sortOpen && (
        <LayoutPanel className="layout-panel" aria-label="Master sort">
          <h2>Sort records</h2>
          {view.sort.map((rule, index) => (
            <div className="sort-rule" key={index}>
              <span>{index + 1}</span>
              <label>
                Column
                <select
                  aria-label={'Sort column ' + (index + 1)}
                  value={rule.column}
                  onChange={e =>
                    changeSort(view.sort.map((r, i) => (i === index ? {...r, column: e.target.value} : r)))
                  }
                >
                  {Object.entries(columns)
                    .filter(([key]) => key === rule.column || !view.sort.some(r => r.column === key))
                    .map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Direction
                <select
                  aria-label={'Sort direction ' + (index + 1)}
                  value={rule.direction}
                  onChange={e =>
                    changeSort(
                      view.sort.map((r, i) => (i === index ? {...r, direction: e.target.value as 'asc' | 'desc'} : r))
                    )
                  }
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              </label>
              <IconButton
                icon="up"
                label={'Raise sort priority ' + (index + 1)}
                disabled={!index}
                onClick={() => {
                  const next = [...view.sort];
                  [next[index], next[index - 1]] = [next[index - 1], next[index]];
                  changeSort(next);
                }}
              />
              <IconButton
                icon="close"
                label={'Remove sort ' + (index + 1)}
                onClick={() => changeSort(view.sort.filter((_, i) => i !== index))}
              />
            </div>
          ))}
          <div className="actions">
            <button
              disabled={view.sort.length >= Object.keys(columns).length}
              onClick={() =>
                changeSort([
                  ...view.sort,
                  {column: Object.keys(columns).find(key => !view.sort.some(r => r.column === key))!, direction: 'asc'}
                ])
              }
            >
              Add sort column
            </button>
            <button onClick={() => changeSort(defaults().sort)}>Reset sort</button>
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
              {Object.entries(columns)
                .filter(([key]) => key !== recordField)
                .map(([key, label]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={view.columns.includes(key)}
                      disabled={view.columns.length === 1 && view.columns.includes(key)}
                      onChange={() =>
                        setView(v => ({
                          ...v,
                          columns: v.columns.includes(key) ? v.columns.filter(c => c !== key) : [...v.columns, key]
                        }))
                      }
                    />
                    {label}
                  </label>
                ))}
            </fieldset>
            <fieldset>
              <legend>Column order</legend>
              <ColumnOrder
                columns={view.columns}
                labels={columns}
                onChange={columns => setView(v => ({...v, columns}))}
              />
            </fieldset>
            <fieldset>
              <legend>Visible filters</legend>
              {filterKeys.map(key => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={view.filters.includes(key)}
                    onChange={() => {
                      setView(v => ({
                        ...v,
                        filters: v.filters.includes(key) ? v.filters.filter(f => f !== key) : [...v.filters, key],
                        values: {...v.values, [key]: ''}
                      }));
                      setFilters(f => ({...f, [key]: ''}));
                      setPage(1);
                    }}
                  />
                  {filterLabel(key)}
                </label>
              ))}
            </fieldset>
          </div>
          <div className="actions">
            <button
              onClick={() => {
                setView(defaults());
                setFilters({});
                setPage(1);
              }}
            >
              Reset layout
            </button>
            <button className="primary" disabled={!ready || saving} onClick={persist}>
              Save layout to profile
            </button>
            <button onClick={() => setLayoutOpen(false)}>Close layout</button>
          </div>
        </LayoutPanel>
      )}
      <Notification
        value={notice || message}
        onDismiss={() => {
          onDismiss();
          setMessage('');
        }}
      />
      <ErrorNote value={error || actionError} />
      <form
        className="filters"
        onSubmit={e => {
          e.preventDefault();
          setFilters(view.values);
          setPage(1);
        }}
      >
        {view.filters.map(key => (
          <label key={key}>
            {filterLabel(key)}
            {extraFilters[key] ? (
              <select
                aria-label={extraFilters[key].label}
                value={view.values[key] ?? ''}
                onChange={e => setView(v => ({...v, values: {...v.values, [key]: e.target.value}}))}
              >
                <option value="">All</option>
                {extraFilters[key].options.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            ) : key === 'status' ? (
              <select
                aria-label="Status"
                value={view.values.status ?? ''}
                onChange={e => setView(v => ({...v, values: {...v.values, status: e.target.value}}))}
              >
                <option value="">All</option>
                <option>Active</option>
                <option>Block</option>
              </select>
            ) : (
              <input
                aria-label={
                  NPD.includes(entity)
                    ? 'Search ' + title
                    : entity === 'grade-densities'
                      ? 'Search grade densities'
                      : entity === 'ports'
                        ? 'Search ports'
                        : entity === 'categories'
                          ? 'Search categories'
                          : 'Search loss processes'
                }
                maxLength={200}
                placeholder={
                  entity === 'ingredients'
                    ? 'Name, code, SAP code, supplier or origin...'
                    : entity === 'ingredient-prices'
                      ? 'Ingredient or vendor starts with...'
                      : NPD.includes(entity)
                        ? 'Code or description starts with...'
                        : entity === 'grade-densities'
                          ? 'Search nuts or grades...'
                          : entity === 'ports'
                            ? 'Port, customer or market starts with...'
                            : entity === 'categories'
                              ? 'Category name starts with...'
                              : 'Process type starts with...'
                }
                value={view.values.search ?? ''}
                onChange={e => setView(v => ({...v, values: {...v.values, search: e.target.value}}))}
              />
            )}
          </label>
        ))}
        <button className="primary" disabled={busy}>
          Search
        </button>
        <button
          type="button"
          onClick={() => {
            setView(v => ({...v, values: {}}));
            setFilters({});
            setPage(1);
          }}
        >
          Clear
        </button>
      </form>
      <div className="panel" aria-busy={busy}>
        <div className="table-wrap">
          <ResizableTable
            aria-label={title}
            pinFirstColumn
            columns={view.columns}
            widths={view.column_widths}
            leading={[columnWidth(view.column_widths, '_Actions')]}
            onResize={(key, width) => setView(v => ({...v, column_widths: {...v.column_widths, [key]: width}}))}
          >
            <thead>
              <tr>
                <th className="customer-actions record-id-column">
                  {recordField ? (
                    <button className="sort-heading" onClick={e => quickSort(recordField, e.shiftKey)}>
                      {recordFieldLabel}
                      {view.sort.find(r => r.column === recordField)?.direction === 'desc' ? ' ↓' : ' ↑'}
                    </button>
                  ) : (
                    <span>Record</span>
                  )}
                  <ColumnResizer column="_Actions" label="Record" />
                  {canWrite && (
                    <IconButton icon="plus" label={newLabel} disabled={busy || !!error} onClick={() => onEdit(null)} />
                  )}
                </th>
                {view.columns.map(column => (
                  <th
                    key={column}
                    aria-sort={
                      view.sort[0]?.column === column
                        ? view.sort[0].direction === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                    }
                  >
                    <button
                      className="sort-heading"
                      aria-label={'Sort by ' + columns[column]}
                      onClick={e => quickSort(column, e.shiftKey)}
                    >
                      {columns[column]}
                      {view.sort.some(r => r.column === column) && (
                        <span>
                          {view.sort.find(r => r.column === column)!.direction === 'asc' ? '↑' : '↓'}
                          {view.sort.findIndex(r => r.column === column) + 1}
                        </span>
                      )}
                    </button>
                    <ColumnResizer column={column} label={columns[column]} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {busy || error || !data.rows.length ? (
                <tr>
                  <td colSpan={view.columns.length + 1} className="empty">
                    {busy ? 'Loading...' : error ? 'Unable to load records.' : 'No records found.'}
                  </td>
                </tr>
              ) : (
                data.rows.map(row => (
                  <tr key={String(row.ID)}>
                    <td className="customer-actions record-id-column">
                      <button
                        className="record-link"
                        aria-label={recordLabel + ' ' + row.ID}
                        onClick={() => onEdit(row)}
                      >
                        {!recordField ? '#' + row.ID : row[recordField] ? text(row[recordField]) : 'No code'}
                      </button>
                    </td>
                    {view.columns.map(column => (
                      <td key={column}>
                        {column === 'Status' ? (
                          <Badge value={row.Status} />
                        ) : display ? (
                          display(row, column)
                        ) : (
                          text(row[column])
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
          onSize={page_size => {
            setView(v => ({...v, page_size}));
            setPage(1);
          }}
        />
      </div>
    </>
  );
}
