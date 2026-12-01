import {RecipeDetailsView} from './recipe-details';
import {detailsFromFlat, flattenDetails, type RecipeDetails} from './recipe-levels';
import {RecipeViewTools, RecipeViewHeading, useRecipeView, recipeActiveFilters, recipeFilters} from './npd-view';
import {ResizableTable} from './column-widths';
import {newId} from './id';
import {timestamp} from './datetime';
import {RecipeIngredientTable, RecipeNumberInput} from './npd-ingredient-table';
import {RecipeRequestItems} from './npd-request-items';
import {useSession} from './session';
import {SharedMasterView} from './shared-master-view';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {call, date, text, type Session} from './api';
import {Icon, IconButton} from './icons';
import {Badge, Modal, Notification, Pager, InfoTip, SaveHint} from './ui';
import {AddMasterButton, canCreateMaster} from './add-master-button';
import {InlineMasterCreate} from './inline-master-create';
import {pageAccess, workspacePages} from './workspace-access';
import {
  recipeMT,
  npd,
  emptyIngredient,
  emptyPrice,
  masterBody,
  seasoningLine,
  recipeLines,
  defaultRecipePrices,
  recipeRequestState,
  type NPDRow,
  type NPDLookups,
  type RecipeLine,
  type RecipeCalculation
} from './npd-model';
import './npd.css';
import {goTo, readRoute, sheetIdFrom, sheetNumber, useRoute} from './route';

const number = (value: unknown, digits = 6) =>
  value == null ? '—' : Number(value).toLocaleString(undefined, {maximumFractionDigits: digits});
const percentage = (value: unknown) =>
  value == null
    ? '\u2014'
    : Number(value).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
const message = (error: unknown) => (error instanceof Error ? error.message : 'Could not complete the request.');
const editable = (session: Session, page: string) => pageAccess(session, page, true);
const manager = (session: Session) =>
  editable(session, 'recipe-requests') &&
  (session.is_admin || session.scopes.some(s => s === 'NPD' || s === 'NPDManager'));
const owns = (session: Session, row: NPDRow) =>
  editable(session, 'recipe-sheets') && (session.is_admin || Number(row.PICUserID) === session.user_id);
function Field({label, children}: {label: string; children: ReactNode}) {
  return (
    <label>
      {label}
      {children}
    </label>
  );
}
function Select({
  label,
  value,
  rows,
  name,
  onChange,
  disabled = false
}: {
  label: string;
  value: unknown;
  rows: Record<string, unknown>[];
  name: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <select aria-label={label} value={String(value ?? '')} disabled={disabled} onChange={e => onChange(e.target.value)}>
      <option value="">Choose {label.toLowerCase()}</option>
      {rows.map(r => (
        <option key={String(r.ID)} value={String(r.ID)} disabled={r.Status === 'Block'}>
          {String(r[name])}
        </option>
      ))}
    </select>
  );
}
function MasterButton({
  label,
  selected,
  onClick,
  disabled
}: {
  label: string;
  selected?: unknown;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <IconButton
      className="add-master-button npd-master-button"
      icon={selected ? 'edit' : 'package'}
      label={(selected ? 'Edit ' : 'Add new ') + label}
      disabled={disabled}
      onClick={onClick}
    />
  );
}

/** One sentence telling the viewer why a Recipe Sheet cannot be edited. */
function readOnlyReason(row: NPDRow, viewOnly: boolean) {
  const approval = String(row.ApprovalStatus ?? '');
  if (approval === 'Approved')
    return 'Approved — values are read-only. To change them, add a new Recipe Sheet version from its Recipe Request.';
  if (approval === 'Pending') return 'Submitted for approval — read-only until the manager returns it.';
  if (viewOnly) return 'View only — open the sheet from Recipe Sheets to edit it.';
  return 'Read-only — only the sheet PIC can edit Draft or Returned sheets.';
}
export function NPDWorkspace({page, session}: {page: string; session: Session}) {
  const resource = page === 'recipe-requests' ? 'requests' : page === 'recipe-sheets' ? 'sheets' : page;
  const headerView = useRecipeView('header'),
    [requestFilters, setRequestFilters] = useState<Record<string, string>>({});
  useEffect(() => {
    setRequestFilters({});
    setIndex(1);
  }, [headerView.filterReset]);
  const requestSize = headerView.view.page_size,
    requestSort = JSON.stringify(headerView.view.sort),
    requestFilterKeys = JSON.stringify(headerView.view.filters);
  useEffect(() => {
    setRequestFilters(JSON.parse(headerView.savedFilters));
    setIndex(1);
  }, [headerView.savedFilters]);
  useEffect(() => {
    setRequestFilters(v => Object.fromEntries(Object.entries(v).filter(([k]) => headerView.view.filters.includes(k))));
    setIndex(1);
  }, [requestFilterKeys]);
  useEffect(() => {
    if (resource === 'requests') setIndex(1);
  }, [requestSize, requestSort]);
  const [rows, setRows] = useState<NPDRow[]>([]),
    [total, setTotal] = useState(0),
    [index, setIndex] = useState(1),
    [size, setSize] = useState(25),
    [search, setSearch] = useState(''),
    [applied, setApplied] = useState(''),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [pic, setPic] = useState(''),
    [sheetStatus, setSheetStatus] = useState(''),
    [sheetFilters, setSheetFilters] = useState({pic: '', status: ''}),
    [sheetSort, setSheetSort] = useState({column: 'SheetNumber', direction: 'desc' as 'asc' | 'desc'});
  const [lookups, setLookups] = useState<NPDLookups | null>(null),
    [master, setMaster] = useState<{kind: string; row?: NPDRow} | null>(null),
    [request, setRequest] = useState<NPDRow | null>(null),
    [selected, setSelected] = useState<NPDRow | null>(null),
    [focusItem, setFocusItem] = useState<number | undefined>(),
    [sheet, setSheet] = useState<number | null>(null);
  const refresh = () => setRevision(n => n + 1);
  // On Recipe Sheets and Recipe Requests, /workbench/<page>/RCP-<id> opens that sheet (bookmark, shared link,
  // Back/Forward) and opening or closing a sheet updates the address; a sheet opened from a request keeps the
  // Recipe Requests page. The first render never rewrites the address.
  const sheetPage = page === 'recipe-sheets' || page === 'recipe-requests';
  const route = useRoute(),
    shownSheet = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (!sheetPage || route.page !== page) return;
    const wanted = sheetIdFrom(route.record);
    if (wanted !== sheet) setSheet(wanted);
  }, [page, route.page, route.record]);
  useEffect(() => {
    if (!sheetPage) return;
    if (shownSheet.current === undefined) {
      shownSheet.current = sheet;
      return;
    }
    if (sheet === shownSheet.current) return;
    shownSheet.current = sheet;
    const record = sheet ? sheetNumber(sheet) : null;
    if (readRoute().page === page && readRoute().record !== record) goTo({page, record});
  }, [sheet]);
  useEffect(() => setSelected(null), [resource, index, applied, size]);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    Promise.all([
      npd.list(
        resource,
        index,
        resource === 'requests' ? requestFilters.search || '' : applied,
        resource === 'requests' ? requestSize : size,
        resource === 'sheets'
          ? {...sheetFilters, sort: JSON.stringify([sheetSort])}
          : resource === 'requests'
            ? {...requestFilters, sort: requestSort}
            : undefined
      ),
      npd.lookups()
    ])
      .then(([data, lookup]) => {
        if (active) {
          setRows(data.rows);
          setTotal(data.total);
          setLookups(lookup);
        }
      })
      .catch(e => {
        if (active) setError(message(e));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [resource, index, applied, size, revision, sheetFilters, sheetSort, requestFilters, requestSort, requestSize]);
  const columns =
    resource === 'ingredients'
      ? ['IngredientCode', 'Description', 'GradeNature', 'Origin', 'BaseUoM', 'Status']
      : resource === 'ingredient-prices'
        ? [
            'IngredientCode',
            'Description',
            'VendorName',
            'UnitPrice',
            'CurrencyCode',
            'PriceUnit',
            'QuantityFrom',
            'QuantityTo',
            'EffectiveFrom',
            'EffectiveTo',
            'Status'
          ]
        : resource === 'requests'
          ? headerView.view.columns
          : [
              'SheetNumber',
              'RequestNumber',
              'ProductCode',
              'ProductName',
              'PIC',
              'Status',
              'ApprovalStatus',
              'Revision',
              'ApprovedByName'
            ];
  const labels: Record<string, string> = {
    AssignedToMe: 'Assigned to me',
    RequestedAt: 'Requested at',
    GradeNature: 'Grade/ type/ nature',
    IngredientCode: 'Ingredient code',
    BaseUoM: 'Base UoM',
    VendorName: 'Vendor',
    UnitPrice: 'Price',
    CurrencyCode: 'Currency',
    PriceUnit: 'Price unit',
    QuantityFrom: 'Quantity from',
    QuantityTo: 'Quantity to (exclusive)',
    EffectiveFrom: 'Effective from',
    EffectiveTo: 'Effective to',
    RequestNumber: 'Request',
    OpportunityNumber: 'Opportunity',
    CustomerName: 'Customer',
    RequestedByName: 'Requested by',
    RequestDue: 'Request due',
    ItemCount: 'Items',
    SheetNumber: 'Recipe sheet',
    ProductCode: 'Product',
    ProductName: 'Product name',
    ApprovalStatus: 'Approval',
    ApprovedByName: 'Approved by'
  };
  function open(row: NPDRow) {
    if (resource === 'requests') {
      setFocusItem(undefined);
      setRequest(row);
    } else if (resource === 'sheets') setSheet(row.ID);
    else setMaster({kind: resource, row});
  }
  if (resource === 'ingredients' || resource === 'ingredient-prices') {
    const cols = Object.fromEntries(columns.map(k => [k, labels[k] || k]));
    return (
      <section className="customers-page npd-master-page">
        <SharedMasterView
          entity={resource}
          title={workspacePages[page]}
          newLabel={resource === 'ingredients' ? 'New ingredient' : 'New ingredient price'}
          recordLabel={resource === 'ingredients' ? 'Edit ingredient' : 'Edit ingredient price'}
          recordField={resource === 'ingredients' ? 'IngredientCode' : undefined}
          recordFieldLabel={resource === 'ingredients' ? 'Ingredient code' : undefined}
          columns={cols}
          initialSort={resource === 'ingredients' ? 'IngredientCode' : 'Description'}
          revision={revision}
          notice=""
          onDismiss={() => {}}
          canWrite={editable(session, page)}
          onEdit={r =>
            setMaster({kind: resource, row: r ? {...r, ID: Number(r.ID), RowVersion: String(r.RowVersion)} : undefined})
          }
        />
        {master && lookups && (
          <NPDMaster
            kind={master.kind}
            row={master.row}
            session={session}
            lookups={lookups}
            onClose={() => setMaster(null)}
            onSaved={() => {
              setMaster(null);
              refresh();
            }}
          />
        )}
      </section>
    );
  }
  return (
    <section
      className={
        resource === 'requests' || resource === 'sheets'
          ? 'customers-page opportunity-page npd-workspace npd-requests-page' +
            (resource === 'sheets' ? ' npd-sheets-page' : '')
          : 'npd-workspace'
      }
    >
      <header className="section-heading">
        <h1>{workspacePages[page]}</h1>
        {resource === 'requests' ? (
          <RecipeViewTools control={headerView}>
            <IconButton icon="refresh" label="Refresh NPD" disabled={busy} onClick={refresh} />
          </RecipeViewTools>
        ) : (
          <IconButton icon="refresh" label="Refresh NPD" disabled={busy} onClick={refresh} />
        )}{' '}
        {['ingredients', 'ingredient-prices'].includes(resource) && editable(session, page) && (
          <button className="primary" disabled={!lookups} onClick={() => setMaster({kind: resource})}>
            Add {resource === 'ingredients' ? 'ingredient' : 'ingredient price'}
          </button>
        )}
      </header>
      {resource === 'requests' ? (
        headerView.view.filters.length > 0 && (
          <form
            className="filters npd-request-filters"
            onSubmit={e => {
              e.preventDefault();
              setRequestFilters(recipeActiveFilters(headerView.view));
              setIndex(1);
            }}
          >
            {headerView.view.filters.map(key => (
              <Field key={key} label={recipeFilters.header[key as keyof typeof recipeFilters.header]}>
                {key === 'status' ? (
                  <select
                    aria-label="Status"
                    value={headerView.view.values[key] || ''}
                    onChange={e => headerView.setView(v => ({...v, values: {...v.values, [key]: e.target.value}}))}
                  >
                    <option value="">All statuses</option>
                    {['Open', 'Completed', 'Closed'].map(status => (
                      <option key={status}>{status}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    placeholder="Starts with..."
                    maxLength={200}
                    value={headerView.view.values[key] || ''}
                    onChange={e => headerView.setView(v => ({...v, values: {...v.values, [key]: e.target.value}}))}
                  />
                )}
              </Field>
            ))}
            <button className="primary" disabled={busy}>
              Search
            </button>
            <button
              type="button"
              onClick={() => {
                headerView.setView(v => ({...v, values: {}}));
                setRequestFilters({});
                setIndex(1);
              }}
            >
              Clear
            </button>
          </form>
        )
      ) : (
        <form
          className={resource === 'sheets' ? 'filters npd-sheet-filters' : 'npd-search'}
          onSubmit={e => {
            e.preventDefault();
            setIndex(1);
            setApplied(search);
            if (resource === 'sheets') setSheetFilters({pic, status: sheetStatus});
          }}
        >
          <Field label="Code, description or reference">
            <input placeholder="Starts with…" value={search} onChange={e => setSearch(e.target.value)} />
          </Field>
          {resource === 'sheets' && (
            <>
              <Field label="PIC">
                <input
                  placeholder="Username starts with..."
                  maxLength={200}
                  value={pic}
                  onChange={e => setPic(e.target.value)}
                />
              </Field>
              <Field label="Status">
                <select aria-label="Status" value={sheetStatus} onChange={e => setSheetStatus(e.target.value)}>
                  <option value="">All statuses</option>
                  <optgroup label="Recipe status">
                    <option>Draft</option>
                    <option>Price Ready</option>
                    <option>Final</option>
                  </optgroup>
                  <optgroup label="Approval status">
                    <option value="Pending">Pending approval</option>
                    <option>Approved</option>
                    <option>Returned</option>
                  </optgroup>
                </select>
              </Field>
            </>
          )}
          <button className="primary" disabled={busy}>
            Search
          </button>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setApplied('');
              setPic('');
              setSheetStatus('');
              setSheetFilters({pic: '', status: ''});
              setIndex(1);
            }}
          >
            Clear
          </button>
        </form>
      )}
      <Notification value={error} error onDismiss={() => setError('')} />
      <div className="panel npd-record-list">
        <div className="table-wrap">
          <NPDListTable resource={resource} title={workspacePages[page]} control={headerView}>
            <thead>
              <tr>
                {columns.map(k =>
                  resource === 'requests' ? (
                    <RecipeViewHeading key={k} column={k} control={headerView} />
                  ) : (
                    <th
                      key={k}
                      aria-sort={
                        resource === 'sheets' && sheetSort.column === k
                          ? sheetSort.direction === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : undefined
                      }
                    >
                      {resource === 'sheets' ? (
                        <button
                          className="sort-heading"
                          aria-label={'Sort by ' + (labels[k] || k)}
                          onClick={() => {
                            setIndex(1);
                            setSheetSort({
                              column: k,
                              direction: sheetSort.column === k && sheetSort.direction === 'asc' ? 'desc' : 'asc'
                            });
                          }}
                        >
                          {labels[k] || k}
                          {sheetSort.column === k ? (
                            <span>{sheetSort.direction === 'asc' ? '\u2191' : '\u2193'}</span>
                          ) : null}
                        </button>
                      ) : (
                        labels[k] || k
                      )}
                    </th>
                  )
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.ID} className={selected?.ID === row.ID ? 'selected' : undefined}>
                  {columns.map((k, i) => (
                    <td key={k} title={String(row[k] ?? '')}>
                      {(resource === 'requests' ? k === 'RequestNumber' : i === 0) ? (
                        <button className="record-link" onClick={() => open(row)}>
                          {text(row[k])}
                        </button>
                      ) : k === 'ItemCount' ? (
                        <button
                          className="record-count"
                          aria-label={'View items for ' + row.RequestNumber}
                          onClick={() => setSelected(row)}
                        >
                          {number(row.ItemCount, 0)} items
                        </button>
                      ) : k === 'Status' || k === 'ApprovalStatus' ? (
                        <Badge value={row[k]} />
                      ) : (k.endsWith('From') && k.startsWith('Effective')) ||
                        (k.endsWith('To') && k.startsWith('Effective')) ||
                        k === 'RequestDue' ? (
                        date(row[k])
                      ) : k === 'RequestedAt' ? (
                        text(timestamp(row[k]))
                      ) : (
                        text(row[k])
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </NPDListTable>
          {!busy && !rows.length && <p className="npd-empty">No records found.</p>}
        </div>
        <Pager
          page={index}
          size={resource === 'requests' ? requestSize : size}
          total={total}
          busy={busy}
          onPage={setIndex}
          onSize={n => {
            if (resource === 'requests') headerView.setView(v => ({...v, page_size: n}));
            else setSize(n);
            setIndex(1);
          }}
        />
      </div>
      {selected && resource === 'requests' && (
        <RecipeRequestItems
          key={selected.ID}
          request={selected}
          revision={revision}
          canAssign={manager(session)}
          members={lookups?.members ?? []}
          onAssigned={refresh}
          canReadSheets={pageAccess(session, 'recipe-sheets')}
          allowDraftSheets={session.is_admin || session.scopes.some(scope => scope === 'NPD' || scope === 'NPDManager')}
          onClose={() => setSelected(null)}
          onOpenItem={item => {
            setFocusItem(item.ID);
            setRequest(selected);
          }}
          onSheet={setSheet}
        />
      )}
      {lookups && master && (
        <NPDMaster
          kind={master.kind}
          row={master.row}
          session={session}
          lookups={lookups}
          onClose={() => setMaster(null)}
          onSaved={() => {
            setMaster(null);
            refresh();
          }}
        />
      )}
      {lookups && request && (
        <RequestDetail
          key={request.ID + ':' + revision}
          row={request}
          focusItem={focusItem}
          lookups={lookups}
          session={session}
          onClose={() => {
            setRequest(null);
            refresh();
          }}
          onSheet={setSheet}
        />
      )}
      {lookups && sheet && (
        <SheetEditor
          id={sheet}
          lookups={lookups}
          session={session}
          onClose={() => {
            setSheet(null);
            refresh();
          }}
        />
      )}
    </section>
  );
}

function NPDListTable({
  resource,
  title,
  control,
  children
}: {
  resource: string;
  title: string;
  control: ReturnType<typeof useRecipeView>;
  children: ReactNode;
}) {
  return resource === 'requests' ? (
    <ResizableTable
      aria-label={title}
      columns={control.view.columns}
      widths={control.view.column_widths}
      disabled={!control.canSave}
      onResize={(key, width) => control.setView(v => ({...v, column_widths: {...v.column_widths, [key]: width}}))}
    >
      {children}
    </ResizableTable>
  ) : (
    <table aria-label={title}>{children}</table>
  );
}

function NPDMaster({
  kind,
  row,
  initial = {},
  session,
  lookups,
  onClose,
  onSaved
}: {
  kind: string;
  row?: NPDRow;
  initial?: Record<string, string>;
  session: Session;
  lookups: NPDLookups;
  onClose: () => void;
  onSaved: (row: NPDRow) => void;
}) {
  const defaults = kind === 'ingredients' ? emptyIngredient : emptyPrice;
  const [current, setCurrent] = useState(row),
    [values, setValues] = useState<Record<string, string>>(() =>
      Object.fromEntries(Object.keys(defaults).map(k => [k, String(row?.[k] ?? initial[k] ?? defaults[k])]))
    ),
    // An existing record is reloaded on open: start disabled so nothing typed before it arrives is overwritten.
    [busy, setBusy] = useState(!!row),
    [error, setError] = useState(''),
    [uncertain, setUncertain] = useState(false),
    [nested, setNested] = useState(false),
    [vendor, setVendor] = useState(false),
    [lookup, setLookup] = useState(lookups);
  useEffect(() => {
    if (!row) return;
    let active = true;
    setBusy(true);
    call<{row: NPDRow}>(`/api/npd/${kind}/${row.ID}`)
      .then(data => {
        if (active) {
          setCurrent(data.row);
          setValues(Object.fromEntries(Object.keys(defaults).map(k => [k, String(data.row[k] ?? defaults[k])])));
        }
      })
      .catch(e => {
        if (active) {
          setError(message(e));
          setUncertain(true);
        }
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [kind, row?.ID]);
  const title = (row ? 'Edit ' : 'New ') + (kind === 'ingredients' ? 'ingredient' : 'ingredient pricing'),
    canWrite = editable(session, kind),
    change = (k: string, v: string) => setValues(x => ({...x, [k]: v}));
  async function save() {
    setBusy(true);
    setError('');
    try {
      const data = await npd.save(kind, masterBody(kind, values, current));
      onSaved(data.row);
    } catch (e) {
      setError(message(e));
      if ((e as {status?: number}).status === 0 || ((e as {status?: number}).status ?? 0) >= 500) {
        setUncertain(true);
        setError('Save outcome unknown. Close and refresh before trying again. ' + message(e));
      }
    } finally {
      setBusy(false);
    }
  }
  const pick = (key: string, label: string, rows: Record<string, unknown>[], name: string) => (
    <Field label={label}>
      <Select
        label={label}
        value={values[key]}
        rows={rows}
        name={name}
        disabled={!canWrite || busy || uncertain}
        onChange={v => change(key, v)}
      />
    </Field>
  );
  const input = (key: string, label: string, type = 'text') => (
    <Field label={label}>
      <input
        type={type}
        required={['Description', 'UnitPrice', 'EffectiveFrom'].includes(key)}
        min={type === 'number' ? 0 : undefined}
        step="any"
        value={values[key]}
        disabled={!canWrite || busy || uncertain}
        onChange={e => change(key, e.target.value)}
      />
    </Field>
  );
  return (
    <Modal label={title} className="dialog npd-dialog npd-master" onClose={onClose}>
      <form
        onSubmit={e => {
          e.preventDefault();
          void save();
        }}
      >
        <header>
          <h2>{title}</h2>
          <IconButton icon="close" label="Close master" onClick={onClose} />
        </header>
        <div className="npd-body">
          <Notification value={error} error />
          {row && <p>{text(row.IngredientCode) || '#' + row.ID}</p>}
          <div className="npd-form-grid">
            {kind === 'ingredients' ? (
              <>
                {input('Description', 'Description')}
                {input('GradeNature', 'Grade/ type/ nature')}
                {input('Origin', 'Origin')}
                {pick('BaseUoMID', 'Base UoM', lookup.units, 'UoMCode')}
              </>
            ) : (
              <>
                <Field label="Ingredient">
                  <span className="master-lookup-control">
                    <Select
                      label="Ingredient"
                      value={values.IngredientID}
                      rows={lookup.ingredients}
                      name="Description"
                      disabled={!canWrite || busy || uncertain}
                      onChange={v => change('IngredientID', v)}
                    />
                    {editable(session, 'ingredients') && (
                      <MasterButton
                        label="ingredient"
                        selected={values.IngredientID}
                        disabled={busy || uncertain}
                        onClick={() => setNested(true)}
                      />
                    )}
                  </span>
                </Field>
                <Field label="Vendor">
                  <span className="master-lookup-control">
                    <Select
                      label="Vendor"
                      value={values.VendorID}
                      rows={lookup.vendors}
                      name="VendorName"
                      disabled={!canWrite || busy || uncertain}
                      onChange={v => change('VendorID', v)}
                    />
                    {canCreateMaster(session, 'vendors') && (
                      <AddMasterButton
                        entity="vendors"
                        selectedValue={values.VendorID}
                        disabled={!canWrite || busy || uncertain}
                        onClick={() => setVendor(true)}
                        onEdited={async () => setLookup(await npd.lookups())}
                      />
                    )}
                  </span>
                </Field>
                {input('UnitPrice', 'Price', 'number')}
                {pick('CurrencyID', 'Currency', lookup.currencies, 'CurrencyCode')}
                {pick('PriceUoMID', 'Price unit', lookup.units, 'UoMCode')}
                {input('QuantityFrom', 'Quantity from (ingredient base UoM)', 'number')}
                {input('QuantityTo', 'Quantity to (exclusive)', 'number')}
                {input('EffectiveFrom', 'Effective from', 'date')}
                {input('EffectiveTo', 'Effective to', 'date')}
                {input('ExchangeRateToUSD', 'Currency units per USD (other currencies)', 'number')}
              </>
            )}
            {pick(
              'Status',
              'Status',
              [
                {ID: 'Active', Name: 'Active'},
                {ID: 'Block', Name: 'Block'}
              ],
              'Name'
            )}
          </div>
          {kind !== 'ingredients' && (
            <p className="muted">
              Quantity tiers use the ingredient base UoM. USD, VND and customer currency use the Opportunity exchange
              rates; another currency needs its rate here.
            </p>
          )}
        </div>
        <footer>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          {canWrite && (
            <button className="primary" disabled={busy || uncertain}>
              Save master
            </button>
          )}
        </footer>
      </form>
      {vendor && (
        <InlineMasterCreate
          entity="vendors"
          onClose={() => setVendor(false)}
          onSaved={async records => {
            setVendor(false);
            if (records[0]?.ID) change('VendorID', String(records[0].ID));
            setLookup(await npd.lookups());
          }}
        />
      )}
      {nested && (
        <NPDMaster
          kind="ingredients"
          row={lookup.ingredients.find(i => i.ID === Number(values.IngredientID))}
          session={session}
          lookups={lookup}
          onClose={() => setNested(false)}
          onSaved={async saved => {
            setNested(false);
            change('IngredientID', String(saved.ID));
            setLookup(await npd.lookups());
          }}
        />
      )}
    </Modal>
  );
}

function RequestDetail({
  row,
  lookups,
  session,
  onClose,
  onSheet,
  focusItem,
  readOnly = false
}: {
  readOnly?: boolean;
  focusItem?: number;
  row: NPDRow;
  lookups: NPDLookups;
  session: Session;
  onClose: () => void;
  onSheet: (id: number) => void;
}) {
  const canManage = !readOnly && manager(session);
  const [items, setItems] = useState<NPDRow[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [pics, setPics] = useState<Record<number, string>>({}),
    [closeNotes, setCloseNotes] = useState<Record<number, string>>({});
  async function load() {
    setItems((await npd.items(row.ID)).rows);
  }
  useEffect(() => {
    void load().catch(e => setError(message(e)));
  }, [row.ID]);
  useEffect(() => {
    if (focusItem && items.length)
      document.getElementById('npd-request-item-' + focusItem)?.scrollIntoView({block: 'center'});
  }, [focusItem, items]);
  async function assign(item: NPDRow) {
    if (!recipeRequestState(item).assignable) return;
    setBusy(true);
    setError('');
    try {
      await npd.save(`request-items/${item.ID}/assign`, {
        RowVersion: item.RowVersion,
        PICUserID: Number(pics[item.ID] || item.PICUserID)
      });
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function closeItem(item: NPDRow) {
    setBusy(true);
    setError('');
    try {
      await npd.save(`request-items/${item.ID}/close`, {RowVersion: item.RowVersion, Comment: closeNotes[item.ID]});
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function create(item: NPDRow) {
    setBusy(true);
    setError('');
    try {
      const data = await npd.save(`request-items/${item.ID}/sheets`, {
        RowVersion: item.RowVersion,
        CreationKey: newId()
      });
      await load();
      onSheet(data.row.ID);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal label={String(row.RequestNumber)} className="dialog npd-dialog" onClose={onClose}>
      <header>
        <h2>{text(row.RequestNumber)}</h2>
        <IconButton icon="close" label="Close recipe request" onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={error} error />
        <div className="npd-metadata">
          <strong>
            {text(row.OpportunityNumber)} · {text(row.CustomerName)}
          </strong>
          <span>Requested by: {text(row.RequestedByName)}</span>
          <span>Request due: {date(row.RequestDue)}</span>
          <span>Note: {text(row.RequestNote)}</span>
        </div>
        {items.map(item => (
          <section className="npd-request-item" key={item.ID} id={'npd-request-item-' + item.ID}>
            <div className="npd-item-header">
              <h3 title={text(item.ProductCode) + ' - ' + text(item.ProductName)}>
                {text(item.ProductCode)} · {text(item.ProductName)}
              </h3>
              <Field label="Net weight (g)">
                <output>{number(item.WeightGrams)}</output>
              </Field>
              <Field label="Estimated awarded MT">
                <output>{number(item.EstimatedAwardedMT)}</output>
              </Field>
              <Field label="PIC">
                <span className="master-lookup-control">
                  {canManage && recipeRequestState(item).assignable ? (
                    <>
                      <Select
                        label={'PIC ' + item.ID}
                        value={pics[item.ID] ?? item.PICUserID}
                        rows={lookups.members}
                        name="UserName"
                        disabled={busy}
                        onChange={v => setPics(x => ({...x, [item.ID]: v}))}
                      />
                      <IconButton
                        icon="save"
                        label={'Save PIC ' + item.ID}
                        disabled={busy || !Number(pics[item.ID] || item.PICUserID)}
                        onClick={() => void assign(item)}
                      />
                    </>
                  ) : (
                    <output>{text(item.PIC)}</output>
                  )}
                </span>
              </Field>
              <Field label="Status">
                <span className="npd-item-status">
                  <Badge value={recipeRequestState(item).stage} />
                  {recipeRequestState(item).pending && canManage && !!item.LatestSheetID && (
                    <IconButton
                      icon="right"
                      label={'Review Recipe Sheet for ' + item.ProductCode}
                      onClick={() => onSheet(Number(item.LatestSheetID))}
                    />
                  )}
                </span>
              </Field>
            </div>
            <details>
              <summary>Recipe requirements and Grades</summary>
              <div className="npd-form-grid">
                <Field label="Estimate Delivery Date">
                  <output>{date(item.LaunchingDate)}</output>
                </Field>
                <Field label="Special comments">
                  <output>{text(item.SpecialComments)}</output>
                </Field>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Level 1 grade</th>
                    <th>Grade ratio (%)</th>
                  </tr>
                </thead>
                <tbody>
                  {(item.Grades as {GradePath: string; Description: string; RatioPct: string}[]).map(g => (
                    <tr key={g.GradePath}>
                      <td>{g.Description}</td>
                      <td>{g.RatioPct}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {canManage && !!item.IsLinked && (
                <div className="npd-search">
                  <Field label="Reason for closing request item">
                    <input
                      value={closeNotes[item.ID] ?? ''}
                      maxLength={2000}
                      onChange={e => setCloseNotes(x => ({...x, [item.ID]: e.target.value}))}
                    />
                  </Field>
                  <button disabled={busy || !closeNotes[item.ID]?.trim()} onClick={() => void closeItem(item)}>
                    Close request item
                  </button>
                </div>
              )}
            </details>
            {pageAccess(session, 'recipe-sheets') && (
              <RecipeSheetVersions
                item={item}
                onSheet={onSheet}
                busy={busy}
                onCreate={
                  !readOnly && owns(session, item) && item.IsLinked !== false ? () => void create(item) : undefined
                }
              />
            )}
          </section>
        ))}
      </div>
    </Modal>
  );
}

function RecipeSheetVersions({
  item,
  onSheet,
  onCreate,
  busy = false
}: {
  item: NPDRow;
  onSheet: (id: number) => void;
  onCreate?: () => void;
  busy?: boolean;
}) {
  const versions = Array.isArray(item.SheetVersions) ? (item.SheetVersions as NPDRow[]) : [];
  return (
    <section className="npd-sheet-versions" aria-label={'Recipe Sheet versions for ' + item.ProductCode}>
      <div className="npd-sheet-versions-heading">
        <h4>
          Recipe Sheet versions <span>({versions.length})</span>
        </h4>
        {onCreate && (
          <IconButton
            icon="plus"
            label={'Add new Recipe Sheet for ' + item.ProductCode}
            title={
              item.HasWorkingSheet
                ? 'Continue the existing draft, returned or submitted sheet before creating another version'
                : 'Add new Recipe Sheet'
            }
            disabled={busy || !!item.HasWorkingSheet}
            onClick={onCreate}
          />
        )}
      </div>
      <div className="table-wrap">
        <table aria-label={'Recipe Sheet versions for ' + item.ProductCode}>
          <thead>
            <tr>
              <th>Version</th>
              <th>Recipe Sheet</th>
              <th>PIC</th>
              <th>Status</th>
              <th>Approval</th>
              <th>Created Date</th>
              <th>Updated Date</th>
              <th>Approved by</th>
              <th>Opportunity link</th>
            </tr>
          </thead>
          <tbody>
            {versions.map(version => (
              <tr key={version.ID} className={version.IsCurrentApproved ? 'selected' : undefined}>
                <td>{text(version.Revision)}</td>
                <td>
                  <button
                    className="record-link"
                    aria-label={'View Recipe Sheet ' + version.SheetNumber + ' version ' + version.Revision}
                    onClick={() => onSheet(version.ID)}
                  >
                    {text(version.SheetNumber)}
                  </button>
                </td>
                <td>{text(version.PIC)}</td>
                <td>
                  <Badge value={version.Status} />
                </td>
                <td>
                  <Badge value={version.ApprovalStatus} />
                </td>
                <td className="npd-version-date">{text(timestamp(version.CreatedAt))}</td>
                <td className="npd-version-date">{text(timestamp(version.UpdatedAt))}</td>
                <td>{text(version.ApprovedByName)}</td>
                <td>{version.IsCurrentApproved ? 'Current approved sheet' : '\u2014'}</td>
              </tr>
            ))}
            {!versions.length && (
              <tr>
                <td colSpan={9} className="empty">
                  No Recipe Sheets yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function seasoningTotals(lines: RecipeLine[]) {
  const ratio = lines.filter(r => r.Kind === 'Seasoning').reduce((n, r) => n + Number(r.RatioPct), 0),
    total = lines.reduce((n, r) => n + Number(r.RatioPct), 0),
    buffer = lines.reduce(
      (n, r) =>
        n +
        (r.BufferRatioPct != null && r.BufferRatioPct !== ''
          ? Number(r.BufferRatioPct)
          : Number(r.RatioPct) / (1 - Number(r.LossPct) / 100)),
      0
    );
  return {ratio, loss: total ? (buffer / total - 1) * 100 : 0};
}

function SheetEditor({
  id,
  lookups,
  session,
  onClose,
  readOnly = false
}: {
  readOnly?: boolean;
  id: number;
  lookups: NPDLookups;
  session: Session;
  onClose: () => void;
}) {
  const [row, setRow] = useState<NPDRow | null>(null),
    [lines, setLines] = useState<RecipeLine[]>([]),
    [calculation, setCalculation] = useState<RecipeCalculation | null>(null),
    [status, setStatus] = useState('Draft'),
    [exchangeRate, setExchangeRate] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [comment, setComment] = useState(''),
    [dirty, setDirty] = useState(false),
    [lookup, setLookup] = useState(lookups),
    [vendorIndex, setVendorIndex] = useState<number | null>(null),
    [master, setMaster] = useState<{kind: string; index: number; row?: NPDRow} | null>(null);
  const [details, setDetails] = useState<RecipeDetails | null>(null),
    [recipeView, setRecipeView] = useState<'details' | 'full' | 'final'>('full'),
    [detailMaster, setDetailMaster] = useState<{nut: number; level: number; ingredient: number; row?: NPDRow} | null>(
      null
    );
  const pricingSequence = useRef(0);
  // Any edit schedules one debounced server preview; Save/review cancel a pending one.
  const [edits, setEdits] = useState(0),
    [pricing, setPricing] = useState(false),
    previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queuePreview = () => setEdits(n => n + 1);
  const cancelPreview = () => {
    clearTimeout(previewTimer.current);
    pricingSequence.current++;
    setPricing(false);
  };
  async function load() {
    const sequence = ++pricingSequence.current,
      result = await npd.sheet(id);
    if (sequence !== pricingSequence.current) return;
    const initialDetails =
      result.calculation?.RecipeDetails ??
      (result.row.Status === 'Draft' && result.lines.length && result.lines.every(line => line.Kind === 'Raw')
        ? detailsFromFlat(result.lines)
        : null);
    if (initialDetails && !result.calculation?.RecipeDetails) setRecipeView('details');
    const writable =
      !readOnly && owns(session, result.row) && ['Draft', 'Returned'].includes(String(result.row.ApprovalStatus));
    const current = writable
      ? (
          await call<{calculation: RecipeCalculation}>(`/api/npd/sheets/${id}/preview`, {
            RowVersion: result.row.RowVersion,
            Status: 'Draft',
            ExchangeRateVNDPerUSD: result.row.ExchangeRateVNDPerUSD || null,
            Lines: result.lines,
            RecipeDetails: initialDetails
          })
        ).calculation
      : result.calculation;
    if (sequence !== pricingSequence.current) return;
    const next = current?.Lines && writable ? defaultRecipePrices(result.lines, current) : result.lines;
    setDetails(current?.RecipeDetails ?? initialDetails);
    setRow(result.row);
    setLines(next);
    setStatus(String(result.row.Status));
    setExchangeRate(String(result.row.ExchangeRateVNDPerUSD ?? ''));
    setCalculation(current?.Lines ? current : null);
    setDirty(next.some((line, index) => line !== result.lines[index]));
  }
  useEffect(() => {
    void load().catch(e => setError(message(e)));
    return () => {
      pricingSequence.current++;
    };
  }, [id]);
  const managerReview = !readOnly && !!row && row.ApprovalStatus === 'Pending' && manager(session);
  const canWrite =
    !readOnly &&
    !!row &&
    ((owns(session, row) && ['Draft', 'Returned'].includes(String(row.ApprovalStatus))) ||
      (managerReview && editable(session, 'recipe-sheets')));
  async function refreshPricing(nextLines: RecipeLine[], sequence: number, recipeDetails = details) {
    setPricing(true);
    try {
      const result = await call<{calculation: RecipeCalculation}>(`/api/npd/sheets/${id}/preview`, {
        RowVersion: row?.RowVersion,
        Status: 'Draft',
        ExchangeRateVNDPerUSD: exchangeRate || null,
        Lines: nextLines,
        RecipeDetails: recipeDetails
      });
      if (sequence === pricingSequence.current) {
        setCalculation(result.calculation);
        setLines(current =>
          defaultRecipePrices(recipeDetails ? recipeLines(result.calculation.Lines) : current, result.calculation)
        );
      }
    } catch (e) {
      if (sequence === pricingSequence.current) setError(message(e));
    } finally {
      if (sequence === pricingSequence.current) setPricing(false);
    }
  }
  useEffect(() => {
    if (!edits || !canWrite) return;
    clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => {
      void refreshPricing(lines, ++pricingSequence.current, details);
    }, 400);
    return () => clearTimeout(previewTimer.current);
  }, [edits]);
  useEffect(() => () => clearTimeout(previewTimer.current), []);
  // Keep the previous totals while a refresh is pending unless lines were added or removed.
  const staleCalculation = (count: number) => setCalculation(c => (c && c.Lines.length === count ? c : null));
  function change(index: number, patch: Partial<RecipeLine>) {
    const next = lines.map((line, i) => (i === index ? {...line, ...patch} : line));
    setLines(next);
    setDirty(true);
    if (Object.keys(patch).every(k => k === 'Note' || k === 'IngredientNote')) return;
    staleCalculation(next.length);
    queuePreview();
  }

  function changeDetails(value: RecipeDetails) {
    setDetails(value);
    setDirty(true);
    setError('');
    const next = flattenDetails(value, lines);
    setLines(next);
    staleCalculation(next.length);
    queuePreview();
  }
  const body = () => ({
    RowVersion: row?.RowVersion,
    Status: status,
    ExchangeRateVNDPerUSD: exchangeRate || null,
    Lines: lines,
    RecipeDetails: details
  });
  async function calculate(save = false) {
    cancelPreview();
    setBusy(true);
    setError('');
    try {
      const result = await call<{row?: NPDRow; lines?: RecipeLine[]; calculation: RecipeCalculation}>(
        `/api/npd/sheets/${id}${save ? '' : '/preview'}`,
        body()
      );
      setCalculation(result.calculation);
      if (save && result.row) {
        setDetails(result.calculation.RecipeDetails ?? details);
        setRow(result.row);
        setLines(result.lines || recipeLines(result.calculation.Lines));
        setDirty(false);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function review(Action: string) {
    cancelPreview();
    setBusy(true);
    setError('');
    try {
      await npd.save(`sheets/${id}/review`, {
        RowVersion: row?.RowVersion,
        Action,
        Comment: comment || null,
        ...(Action === 'Approve' && dirty ? {Changes: body()} : {})
      });
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function masterSaved(saved: NPDRow) {
    const target = master!;
    setMaster(null);
    setError('');
    try {
      setLookup(await npd.lookups());
      const patch: Partial<RecipeLine> =
        target.kind === 'ingredients'
          ? {
              IngredientID: saved.ID,
              ...(lines[target.index].IngredientID === saved.ID
                ? {}
                : {
                    PriceID: null,
                    PriceMode: 'Auto',
                    DirectPricePerKg: null,
                    DirectPriceCurrency: null,
                    DirectVendorID: null
                  })
            }
          : {
              PriceID: saved.ID,
              PriceMode: 'Auto',
              DirectPricePerKg: null,
              DirectPriceCurrency: null,
              DirectVendorID: null
            };
      const next = lines.map((line, index) => (index === target.index ? {...line, ...patch} : line));
      setLines(next);
      setDirty(true);
      staleCalculation(next.length);
      queuePreview();
    } catch (e) {
      setError('Master saved. Close and refresh the sheet before continuing. ' + message(e));
    }
  }

  return (
    <Modal
      label={String(row?.SheetNumber || 'Recipe Sheet')}
      className={'dialog npd-dialog npd-sheet' + (row && !canWrite ? ' npd-sheet-readonly' : '')}
      dirty={dirty}
      onClose={onClose}
    >
      <header>
        <h2>{text(row?.SheetNumber) || 'Recipe Sheet'}</h2>
        {row && (
          <>
            <Badge value={row.Status} />
            <span
              className={'badge ' + String(row.ApprovalStatus).toLowerCase()}
              aria-label={'Approval status: ' + text(row.ApprovalStatus)}
              title="Manager approval status. Draft means not yet submitted; Sales acceptance publishes manager-approved Price Ready or Final sheets to TCB."
            >
              Approval: {text(row.ApprovalStatus)}
            </span>
            {row.SalesReviewStatus === 'Pending' && <Badge value="Awaiting Sales" />}
          </>
        )}
        <IconButton icon="close" label="Close recipe sheet" onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={error} error />
        {row && !canWrite && (
          <p className="npd-readonly-note" role="note">
            <Icon name="lock" />
            {readOnlyReason(row, readOnly)}
          </p>
        )}
        {row && (
          <>
            <div className="npd-metadata npd-sheet-metadata">
              <strong title={text(row.ProductCode) + ' · ' + text(row.ProductName)}>
                {text(row.ProductCode)} · {text(row.ProductName)}
              </strong>
              <span>
                {text(row.RequestNumber)} · Revision {text(row.Revision)}
              </span>
              <span>PIC: {text(row.PIC)}</span>
              <span>Approved by: {text(row.ApprovedByName)}</span>
            </div>
            <div className="npd-sheet-header" aria-label="Recipe Sheet header">
              <Field label="Status">
                <Select
                  label="Sheet status"
                  value={status}
                  rows={(managerReview ? ['Price Ready', 'Final'] : ['Draft', 'Price Ready', 'Final']).map(Name => ({
                    ID: Name,
                    Name
                  }))}
                  name="Name"
                  disabled={!canWrite || busy}
                  onChange={v => {
                    pricingSequence.current++;
                    setStatus(v);
                    setDirty(true);
                    setCalculation(null);
                  }}
                />
              </Field>
              <Field label="Net weight (g)">
                <output>
                  {Number(row.WeightGrams).toLocaleString(undefined, {
                    minimumFractionDigits: 3,
                    maximumFractionDigits: 3
                  })}
                </output>
              </Field>
              <Field label="MOQ · recipe MT">
                <output>
                  {recipeMT(row, lines).toLocaleString(undefined, {minimumFractionDigits: 3, maximumFractionDigits: 3})}
                </output>
              </Field>
              <Field label="Estimate Delivery Date">
                <output>{date(row.LaunchingDate)}</output>
              </Field>
              <Field label="Exchange rate (VND / USD)">
                <RecipeNumberInput
                  label="Exchange rate (VND / USD)"
                  displayOnly={!canWrite}
                  value={exchangeRate}
                  disabled={!canWrite || busy}
                  onChange={value => {
                    setExchangeRate(value);
                    setDirty(true);
                    queuePreview();
                  }}
                />
              </Field>
              <Field label="Special comments">
                <output className="npd-sheet-comments" title={String(row.SpecialComments ?? '')}>
                  {text(row.SpecialComments)}
                </output>
              </Field>
            </div>
            <div className="recipe-sheet-view-tabs" role="tablist" aria-label="Recipe views">
              <button role="tab" aria-selected={recipeView === 'details'} onClick={() => setRecipeView('details')}>
                Details
              </button>
              <button role="tab" aria-selected={recipeView === 'full'} onClick={() => setRecipeView('full')}>
                Full view
              </button>
              {details && (
                <button role="tab" aria-selected={recipeView === 'final'} onClick={() => setRecipeView('final')}>
                  Final Process
                </button>
              )}
            </div>
            {recipeView === 'details' ? (
              details ? (
                <RecipeDetailsView
                  value={details}
                  grades={JSON.parse(String(row.GradeSnapshot)).items}
                  lookups={lookup}
                  disabled={!canWrite || busy}
                  canMaster={editable(session, 'ingredients')}
                  onMaster={(nut, level, ingredient, row) => setDetailMaster({nut, level, ingredient, row})}
                  onChange={changeDetails}
                  onSaveDefault={async (id, grade, items, version) => {
                    await npd.saveDefaultRecipe(id, {RawGradeID: grade, RowVersion: version, Items: items});
                    setLookup(await npd.lookups());
                  }}
                />
              ) : (
                <section className="recipe-details-setup">
                  <p>
                    This saved recipe has no processing levels. Set up one level per nut from its current ratios, then
                    name the outputs and add further levels. Pricing stays in Full view.
                  </p>
                  {canWrite && (
                    <button onClick={() => changeDetails(detailsFromFlat(lines))}>Set up processing levels</button>
                  )}
                </section>
              )
            ) : (
              <RecipeIngredientTable
                derived={!!details}
                finalProcess={recipeView === 'final' ? details : null}
                exchangeRate={exchangeRate}
                estimatedMT={recipeMT(row, lines)}
                lines={lines}
                calculation={calculation}
                grades={JSON.parse(String(row.GradeSnapshot)).items}
                lookups={lookup}
                canWrite={canWrite}
                busy={busy}
                canEditIngredients={editable(session, 'ingredients')}
                canEditPrices={editable(session, 'ingredient-prices')}
                canEditVendors={canCreateMaster(session, 'vendors')}
                onAddVendor={setVendorIndex}
                onVendorEdited={async () => setLookup(await npd.lookups())}
                onChange={change}
                onRestore={path => {
                  const next: RecipeLine[] = [
                    ...lines.filter(line => line.Kind === 'Raw'),
                    {Kind: 'Raw', GradePath: path, RatioPct: '0', LossPct: '0', IngredientID: null, PriceID: null},
                    ...lines
                      .filter(line => line.Kind === 'Seasoning')
                      .map(line =>
                        line.PriceMode !== 'Direct' && line.DirectPricePerKg == null ? {...line, PriceID: null} : line
                      )
                  ];
                  setLines(next);
                  setDirty(true);
                  setCalculation(null);
                  queuePreview();
                }}
                onRemove={index => {
                  const next = lines
                    .filter((_, i) => i !== index)
                    .map(line =>
                      line.Kind === 'Seasoning' && line.PriceMode !== 'Direct' && line.DirectPricePerKg == null
                        ? {...line, PriceID: null}
                        : line
                    );
                  setLines(next);
                  setDirty(true);
                  setCalculation(null);
                  queuePreview();
                }}
                onAdd={() => {
                  setLines(values => [...values, seasoningLine()]);
                  setDirty(true);
                  setCalculation(null);
                  queuePreview();
                }}
                onMaster={(kind, index, row) => setMaster({kind, index, row})}
              />
            )}
            {calculation?.Warnings.map(w => (
              <p className="npd-warning" key={w}>
                {w}
              </p>
            ))}
            {calculation?.Issues.map(w => (
              <p className="npd-warning" key={w}>
                {w}
              </p>
            ))}
            {!!row.ReviewComment && <p>Review note: {text(row.ReviewComment)}</p>}
            {!readOnly && row.ApprovalStatus === 'Pending' && manager(session) && (
              <Field label="Review note">
                <textarea maxLength={2000} value={comment} onChange={e => setComment(e.target.value)} />
              </Field>
            )}
            <InfoTip text="Ratios must total 100%. Keep only the Level 1 grades involved in seasoning. Ratios describe those grades; ingredient quantities use the retained grades’ share of estimated awarded MT. Ingredient loss buffers required quantities and pricing tiers. Seasoning cost is added directly in TCB. TCB receives this sheet after manager approval and Sales acceptance." />
          </>
        )}
      </div>
      <footer>
        <div className="npd-totals npd-cost-summary" aria-label="Recipe cost summaries">
          {/* Price Ready sheets price the seasoning only: finished-good cost and value loss are hidden. */}
          {status !== 'Price Ready' && (
            <>
              <span>
                Cost of FG ($/kg)<strong>{percentage(calculation?.CostFGUSDPerKg)}</strong>
              </span>
              <span>
                Cost of FG with Buffer ($/kg)<strong>{percentage(calculation?.CostFGWithBufferUSDPerKg)}</strong>
              </span>
            </>
          )}
          <span>
            Loss by weight (%)
            <strong aria-label="Loss by weight (%)">
              {percentage(
                calculation?.LossWeightBasis === 'Recipe'
                  ? (calculation.LossByWeightPct ?? calculation.SeasoningLossPct)
                  : seasoningTotals(lines).loss
              )}
              %
            </strong>
          </span>
          {status !== 'Price Ready' && (
            <span>
              Loss by value (%)
              <strong>
                {percentage(calculation?.LossByValuePct)}
                {calculation?.LossByValuePct != null ? '%' : ''}
              </strong>
            </span>
          )}
          <span>
            Seasoning price ($/kg)<strong>{percentage(calculation?.SeasoningUSDPerKg)}</strong>
          </span>
          <span>
            Seasoning price ($/lbs)<strong>{percentage(calculation?.SeasoningUSDPerLb)}</strong>
          </span>
          <span>
            Seasoning Ratio<strong>{percentage(calculation?.SeasoningRatio ?? seasoningTotals(lines).ratio)}%</strong>
          </span>
        </div>
        <div className="npd-actions">
          {canWrite && (
            <>
              {pricing && (
                <span className="npd-pricing-status" role="status">
                  Updating totals…
                </span>
              )}
              {/* Save stores edits only: enabled once something changed (a manager's Save changes keeps the sheet Pending). */}
              <SaveHint reason={busy || dirty ? '' : 'No changes yet.'} />
              <button
                className="primary"
                disabled={busy || !dirty}
                title={dirty ? undefined : 'No changes to save'}
                onClick={() => void calculate(true)}
              >
                {managerReview ? 'Save changes' : 'Save sheet'}
              </button>
              {!managerReview && (
                <button
                  disabled={
                    busy ||
                    dirty ||
                    status === 'Draft' ||
                    Number(
                      calculation?.LossWeightBasis === 'Recipe'
                        ? calculation.SeasoningLossPct
                        : seasoningTotals(lines).loss
                    ) >= 100
                  }
                  onClick={() => void review('Submit')}
                >
                  Submit for approval
                </button>
              )}
            </>
          )}
          {!readOnly && row?.ApprovalStatus === 'Pending' && manager(session) && (
            <>
              <button
                title={
                  dirty ? 'Save changes before returning the sheet' : 'Return the sheet to the PIC with a review note'
                }
                disabled={busy || dirty || !comment.trim()}
                onClick={() => void review('Return')}
              >
                Return
              </button>
              <button className="primary" disabled={busy || status === 'Draft'} onClick={() => void review('Approve')}>
                Approve recipe
              </button>
            </>
          )}
        </div>
      </footer>
      {master && (
        <NPDMaster
          kind={master.kind}
          row={master.row}
          initial={
            master.kind === 'ingredient-prices'
              ? {
                  IngredientID: String(lines[master.index].IngredientID),
                  VendorID: String(lines[master.index].DirectVendorID ?? ''),
                  UnitPrice: lines[master.index].DirectPricePerKg ?? '',
                  CurrencyID: String(
                    lookup.currencies.find(c => c.CurrencyCode === lines[master.index].DirectPriceCurrency)?.ID ?? ''
                  ),
                  PriceUoMID: String(lookup.units.find(u => String(u.UoMCode).toUpperCase() === 'KG')?.ID ?? '')
                }
              : {}
          }
          session={session}
          lookups={lookup}
          onClose={() => setMaster(null)}
          onSaved={saved => void masterSaved(saved)}
        />
      )}
      {detailMaster && (
        <NPDMaster
          kind="ingredients"
          row={detailMaster.row}
          session={session}
          lookups={lookup}
          onClose={() => setDetailMaster(null)}
          onSaved={async saved => {
            const target = detailMaster;
            setDetailMaster(null);
            setLookup(await npd.lookups());
            if (details)
              changeDetails({
                ...details,
                Nuts: details.Nuts.map((n, i) =>
                  i === target.nut
                    ? {
                        ...n,
                        Levels: n.Levels.map((l, j) =>
                          j === target.level
                            ? {
                                ...l,
                                Ingredients: l.Ingredients.map((r, k) =>
                                  k === target.ingredient ? {...r, IngredientID: saved.ID} : r
                                )
                              }
                            : l
                        )
                      }
                    : n
                )
              });
          }}
        />
      )}
      {vendorIndex != null && (
        <InlineMasterCreate
          entity="vendors"
          onClose={() => setVendorIndex(null)}
          onSaved={async records => {
            const index = vendorIndex;
            setVendorIndex(null);
            setLookup(await npd.lookups());
            if (records[0]?.ID) change(index, {DirectVendorID: Number(records[0].ID)});
          }}
        />
      )}
    </Modal>
  );
}

export function LinkedRecipeRecord({
  kind,
  id,
  focusItem,
  onClose
}: {
  kind: 'request' | 'sheet';
  id: number;
  focusItem?: number;
  onClose: () => void;
}) {
  const session = useSession(),
    [lookup, setLookup] = useState<NPDLookups | null>(null),
    [request, setRequest] = useState<NPDRow | null>(null),
    [sheet, setSheet] = useState<number | null>(null),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setLookup(null);
    setRequest(null);
    setError('');
    Promise.all([npd.lookups(), kind === 'request' ? npd.request(id) : Promise.resolve(null)])
      .then(([lookups, result]) => {
        if (active) {
          setLookup(lookups);
          setRequest(result?.row ?? null);
        }
      })
      .catch(e => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [kind, id, retry]);
  if (lookup && (kind === 'sheet' || request))
    return (
      <>
        {kind === 'sheet' ? (
          <SheetEditor id={id} lookups={lookup} session={session} readOnly onClose={onClose} />
        ) : (
          <RequestDetail
            row={request!}
            focusItem={focusItem}
            lookups={lookup}
            session={session}
            readOnly
            onClose={onClose}
            onSheet={setSheet}
          />
        )}{' '}
        {sheet && <SheetEditor id={sheet} lookups={lookup} session={session} readOnly onClose={() => setSheet(null)} />}
      </>
    );
  return (
    <Modal
      label={kind === 'request' ? 'Recipe Request view' : 'Recipe Sheet view'}
      className="dialog npd-dialog"
      onClose={onClose}
    >
      <header>
        <h2>{kind === 'request' ? 'Recipe Request' : 'Recipe Sheet'}</h2>
        <IconButton icon="close" label="Close linked recipe" onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={error} error />
        {error ? (
          <button onClick={() => setRetry(n => n + 1)}>Retry loading recipe</button>
        ) : (
          <p role="status">Loading recipe...</p>
        )}
      </div>
    </Modal>
  );
}
