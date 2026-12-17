import {RecipeDetailsView} from './recipe-details';
import {RecipeIngredientChecks} from './recipe-ingredient-profiles';
import {NewRecipeDialog, ReuseRecipePicker} from './recipe-picker';
import {detailsFromFlat, flattenDetails, type RecipeDetails} from './recipe-levels';
import {RecipeViewTools, RecipeViewHeading, useRecipeView, recipeActiveFilters, recipeFilters} from './npd-view';
import {ResizableTable} from './column-widths';
import {newId} from './id';
import {timestamp} from './datetime';
import {RecipeIngredientTable, RecipeNumberInput} from './npd-ingredient-table';
import {RecipeRequestItems} from './npd-request-items';
import {useSession} from './session';
import {SharedMasterView} from './shared-master-view';
import {IngredientEditor, loadIngredientOptions, type IngredientOptions, type IngredientTab} from './ingredient-editor';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {call, date, text, type Row, type Session} from './api';
import {Icon, IconButton} from './icons';
import {SalesDecision} from './sales-decision';
import type {SalesReview} from './sales-response-review';
import {SampleMark} from './sample-flag';
import {Badge, Modal, Notification, Pager, InfoTip, SaveHint} from './ui';
import {AddMasterButton, canCreateMaster} from './add-master-button';
import {InlineMasterCreate} from './inline-master-create';
import {pageAccess, workspacePages} from './workspace-access';
import {
  ingredientLabel,
  isManual,
  recipeNo,
  recipeNoDigits,
  kgUnit,
  recipeMT,
  npd,
  emptyPrice,
  masterBody,
  seasoningLine,
  recipeLines,
  defaultRecipePrices,
  seasoningPrice,
  recipeRequestState,
  type NPDRow,
  type NPDLookups,
  type RecipeLine,
  type RecipeCalculation,
  type RecipeDuplicate,
  type RecipeNumbering
} from './npd-model';
import {lazyComponent} from './lazy-component';
import './npd.css';
import {goTo, readRoute, sheetIdFrom, sheetNumber, useRoute} from './route';

const RecipeCodeUpload = lazyComponent(() => import('./recipe-code-upload').then(m => m.RecipeCodeUpload));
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
/** One labelled value in a record header. */
function Fact({label, children}: {label: string; children: ReactNode}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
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
        <option
          key={String(r.ID)}
          value={String(r.ID)}
          disabled={r.Status === 'Block'}
          data-code={[r.InternalCode, r.SupplierName].filter(Boolean).join(' · ') || undefined}
        >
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

/** One sentence telling the viewer why a Recipe Sheet or Recipe Code cannot be edited. */
function readOnlyReason(row: NPDRow, viewOnly: boolean, recipeOnly: boolean) {
  const approval = String((recipeOnly ? row.CodeStatus : row.ApprovalStatus) ?? '');
  if (approval === 'Approved' && recipeOnly) return 'Approved — read-only. To change it, create a new version.';
  if (approval === 'Approved')
    return 'Approved — values are read-only. To change them, add a new Recipe Sheet from its Recipe Request.';
  if (recipeOnly && row.ReusedSheetID) return 'Read-only — this recipe is selected from a Recipe Code.';
  if (approval === 'Pending' && recipeOnly)
    return 'Waiting for approval — read-only until the manager approves or returns this Recipe Code.';
  if (approval === 'Pending') return 'Submitted for approval — read-only until the manager returns it.';
  if (viewOnly) return 'View only — open it from ' + (recipeOnly ? 'Recipe Code' : 'Recipe Sheets') + ' to edit it.';
  return 'Read-only — only the PIC can edit Draft or Returned recipes.';
}
export function NPDWorkspace({page, session}: {page: string; session: Session}) {
  const resource =
      page === 'recipe-requests' ? 'requests' : page === 'recipe-sheets' || page === 'recipe-codes' ? 'sheets' : page,
    codes = page === 'recipe-codes',
    title = codes ? 'Recipe Code' : workspacePages[page];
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
    [sheetSort, setSheetSort] = useState({column: codes ? 'RecipeCode' : 'ID', direction: 'desc' as 'asc' | 'desc'});
  const [lookups, setLookups] = useState<NPDLookups | null>(null),
    [master, setMaster] = useState<{kind: string; row?: NPDRow} | null>(null),
    [request, setRequest] = useState<NPDRow | null>(null),
    [selected, setSelected] = useState<NPDRow | null>(null),
    [focusItem, setFocusItem] = useState<number | undefined>(),
    [creating, setCreating] = useState(false),
    [uploading, setUploading] = useState(false),
    [chosen, setChosen] = useState<number[]>([]),
    [notice, setNotice] = useState(''),
    [sheet, setSheet] = useState<number | null>(null),
    [newCode, setNewCode] = useState<number | null>(null);
  const refresh = () => setRevision(n => n + 1);
  // Recipe Codes the user can submit (own Draft or Returned) or approve (Pending, manager) from the list.
  const reviewAction = (row: NPDRow) =>
    !codes || !editable(session, 'recipe-sheets')
      ? null
      : (row.ApprovalStatus === 'Draft' || row.ApprovalStatus === 'Returned') &&
          (session.is_admin || String(row.PIC ?? '').toLowerCase() === session.username.toLowerCase())
        ? 'Submit'
        : row.ApprovalStatus === 'Pending' && manager(session)
          ? 'Approve'
          : null;
  const reviewable = rows.filter(reviewAction),
    chosenRows = reviewable.filter(r => chosen.includes(Number(r.ID)));
  async function reviewChosen(action: 'Submit' | 'Approve') {
    const picked = chosenRows.filter(r => reviewAction(r) === action);
    setBusy(true);
    setError('');
    setNotice('');
    let failure = '';
    try {
      const result = await npd.reviewCodes(action, picked),
        failed = result.rows.filter(r => r.Error),
        ok = result.rows.length - failed.length;
      if (ok)
        setNotice(ok + ' Recipe Code' + (ok === 1 ? '' : 's') + (action === 'Submit' ? ' submitted.' : ' approved.'));
      failure = failed.map(f => picked.find(r => r.ID === f.ID)?.RecipeCode + ': ' + f.Error).join(' ');
    } catch (e) {
      failure = message(e) + ' Check the status in the list before you retry.';
    }
    reviewError.current = failure;
    refresh();
  }
  // Reading the list again clears its error; the refusals are shown after it.
  const reviewError = useRef('');
  // On Recipe Sheets, Recipe Code and Recipe Requests, /workbench/<page>/RCP-<id> opens that sheet (bookmark, shared link,
  // Back/Forward) and opening or closing a sheet updates the address; a sheet opened from a request keeps the
  // Recipe Requests page. The first render never rewrites the address.
  const sheetPage = page === 'recipe-sheets' || codes || page === 'recipe-requests';
  const route = useRoute(),
    shownSheet = useRef<number | null | undefined>(undefined),
    // A link such as /workbench/recipe-requests/RRQ-0000001712 (from a notification email) opens that request once.
    linkedRequest = useRef(page === 'recipe-requests' && /^RRQ-/i.test(route.record ?? '') ? route.record : null);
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
        codes ? 'sheets/codes' : resource,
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
      .then(async ([data, lookup]) => {
        const wanted = linkedRequest.current;
        if (active && wanted) {
          const match = (row: NPDRow) => row.RequestNumber === wanted,
            found = data.rows.find(match) ?? (await npd.list('requests', 1, wanted, 25)).rows.find(match);
          if (!active) return;
          linkedRequest.current = null;
          if (found) setSelected(found);
          else reviewError.current = wanted + ' was not found, or you do not have access to it.';
        }
        if (active) {
          setRows(data.rows);
          setChosen([]);
          setTotal(data.total);
          setLookups(lookup);
          if (reviewError.current) setError(reviewError.current);
          reviewError.current = '';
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
      ? [
          'InternalCode',
          'Description',
          'GroupName',
          'SupplierName',
          'Allergens',
          'Qualification',
          'Missing',
          'Status',
          'GradeNature',
          'Origin',
          'BaseUoM'
        ]
      : resource === 'ingredient-prices'
        ? [
            'InternalCode',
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
          : codes
            ? [
                'RecipeCode',
                'RecipeCategory',
                'NPDDescription',
                'Nuts',
                'PIC',
                'ApprovalStatus',
                'ApprovedByName',
                'SheetCount'
              ]
            : [
                'SheetNumber',
                'RecipeCode',
                'NPDDescription',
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
    InternalCode: 'Internal code',
    GroupName: 'Group',
    SupplierName: 'Vendor',
    Missing: 'Missing information',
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
    SheetNumber: 'Recipe Sheet',
    RecipeCode: 'Recipe Code',
    Nuts: 'Nut types',
    SheetCount: 'Recipe Sheets',
    RecipeCategory: 'Category',
    NPDDescription: 'NPD Description',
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
    if (resource === 'ingredients')
      return (
        <IngredientsPage
          columns={cols}
          title={workspacePages[page]}
          session={session}
          lookups={lookups}
          revision={revision}
          onRefresh={refresh}
        />
      );
    return (
      <section className="customers-page npd-master-page">
        <SharedMasterView
          entity={resource}
          title={workspacePages[page]}
          newLabel="New ingredient price"
          recordLabel="Edit ingredient price"
          columns={cols}
          initialSort="Description"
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
            (resource === 'sheets' ? ' npd-sheets-page' : '') +
            (codes ? ' npd-codes-page' : '')
          : 'npd-workspace'
      }
    >
      <header className="section-heading">
        <h1>{title}</h1>
        {resource === 'requests' ? (
          <RecipeViewTools control={headerView}>
            <IconButton icon="refresh" label="Refresh NPD" disabled={busy} onClick={refresh} />
          </RecipeViewTools>
        ) : (
          <IconButton icon="refresh" label="Refresh NPD" disabled={busy} onClick={refresh} />
        )}{' '}
        {codes && editable(session, 'recipe-sheets') && (
          <IconButton icon="upload" label="Upload recipes from Excel" onClick={() => setUploading(true)} />
        )}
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
          <Field label={codes ? 'Code or description' : 'Code, description or reference'}>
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
                  {codes ? (
                    <option>Draft</option>
                  ) : (
                    <optgroup label="Recipe status">
                      <option>Draft</option>
                      <option>Price Ready</option>
                      <option>Final</option>
                    </optgroup>
                  )}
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
      <Notification value={notice} onDismiss={() => setNotice('')} />
      {chosenRows.length > 0 && (
        <div className="npd-code-selection" role="group" aria-label="Selected Recipe Codes">
          <strong>{chosenRows.length} selected</strong>
          {(['Submit', 'Approve'] as const).map(action => {
            const n = chosenRows.filter(r => reviewAction(r) === action).length;
            return (
              n > 0 && (
                <button key={action} className="primary" disabled={busy} onClick={() => reviewChosen(action)}>
                  {action + ' ' + n + (n === 1 ? ' Recipe Code' : ' Recipe Codes')}
                </button>
              )
            );
          })}
          <button disabled={busy} onClick={() => setChosen([])}>
            Clear selection
          </button>
        </div>
      )}
      <div className="panel npd-record-list">
        <div className="table-wrap">
          <NPDListTable resource={codes ? 'codes' : resource} title={title} control={headerView}>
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
                      {codes && k === columns[0] && reviewable.length > 0 && (
                        <input
                          type="checkbox"
                          aria-label="Select all that can be submitted or approved"
                          title="Select all that can be submitted or approved"
                          disabled={busy}
                          checked={chosenRows.length === reviewable.length}
                          onChange={e => setChosen(e.target.checked ? reviewable.map(r => Number(r.ID)) : [])}
                        />
                      )}
                      {resource === 'sheets' && k !== 'Nuts' ? (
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
                      {codes && k === columns[0] && editable(session, 'recipe-sheets') && (
                        <IconButton
                          icon="plus"
                          label="New Recipe Code"
                          disabled={!lookups}
                          onClick={() => setCreating(true)}
                        />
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
                      {i === 0 && reviewable.length > 0 && (
                        <input
                          type="checkbox"
                          aria-label={'Select ' + row.RecipeCode}
                          disabled={busy || !reviewAction(row)}
                          checked={chosen.includes(Number(row.ID))}
                          onChange={e =>
                            setChosen(list =>
                              e.target.checked ? [...list, Number(row.ID)] : list.filter(n => n !== Number(row.ID))
                            )
                          }
                        />
                      )}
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
                          {number(row.ItemCount, 0)} {Number(row.ItemCount) === 1 ? 'item' : 'items'}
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
          onSheet={(id, create) => {
            setNewCode(create ? id : null);
            setSheet(id);
          }}
        />
      )}
      {uploading && (
        <RecipeCodeUpload
          onClose={saved => {
            setUploading(false);
            if (saved) refresh();
          }}
          onShowSaved={() => {
            setUploading(false);
            setSearch('');
            setApplied('');
            setPic(session.username);
            setSheetStatus('Draft');
            setSheetFilters({pic: session.username, status: 'Draft'});
            setIndex(1);
            refresh();
          }}
        />
      )}
      {lookups && creating && (
        <NewRecipeDialog
          lookups={lookups}
          onClose={() => setCreating(false)}
          onCreated={id => {
            setCreating(false);
            setSheet(id);
          }}
        />
      )}
      {lookups && sheet && (
        <SheetEditor
          key={sheet}
          id={sheet}
          code={codes}
          editCode={newCode === sheet}
          lookups={lookups}
          session={session}
          onOpen={setSheet}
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

function IngredientsPage({
  columns,
  title,
  session,
  lookups,
  revision,
  onRefresh
}: {
  columns: Record<string, string>;
  title: string;
  session: Session;
  lookups: NPDLookups | null;
  revision: number;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState<{row?: NPDRow} | null>(null),
    [notice, setNotice] = useState(''),
    [options, setOptions] = useState<IngredientOptions | null>(null);
  useEffect(() => {
    let active = true;
    // The list reports its own load error; without options the filters only offer All.
    loadIngredientOptions()
      .then(result => active && setOptions(result))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const saved = (message: string) => {
    setOpen(null);
    setNotice(message);
    onRefresh();
  };
  return (
    <section className="customers-page npd-master-page">
      <SharedMasterView
        entity="ingredients"
        title={title}
        newLabel="New ingredient"
        recordLabel="Edit ingredient"
        recordField="InternalCode"
        recordFieldLabel="Internal code"
        columns={columns}
        hiddenByDefault={['GradeNature', 'Origin', 'BaseUoM']}
        extraFilters={{
          group: {label: 'Group', options: (options?.groups ?? []).map(g => [g.Code, g.Name])},
          qualification: {label: 'Qualification', options: (options?.qualifications ?? []).map(q => [q, q])},
          certificate: {
            label: 'Certificates',
            options: [
              ['Expired', 'Any expired'],
              ['Expiring soon', 'Any expiring soon'],
              ['Valid', 'Any valid'],
              ['None', 'No expiry dates']
            ]
          },
          allergen: {
            label: 'Allergen',
            options: [
              ['Not reviewed', 'Not reviewed'],
              ['None', 'None'],
              ['Contains', 'Any allergen'],
              ...(options?.allergens ?? []).map((a): [string, string] => [a.AllergenKey, 'Contains ' + a.AllergenName])
            ]
          }
        }}
        initialSort="InternalCode"
        revision={revision}
        notice={notice}
        onDismiss={() => setNotice('')}
        canWrite={editable(session, 'ingredients')}
        onEdit={r => setOpen({row: r ? {...r, ID: Number(r.ID), RowVersion: String(r.RowVersion)} : undefined})}
      />
      {open && lookups && (
        <IngredientEditor
          row={open.row}
          session={session}
          lookups={lookups}
          onClose={() => setOpen(null)}
          onSaved={() => saved('Ingredient saved.')}
        />
      )}
    </section>
  );
}

type NPDMasterProps = {
  initialTab?: IngredientTab;
  kind: string;
  row?: NPDRow;
  initial?: Record<string, string>;
  session: Session;
  lookups: NPDLookups;
  onClose: () => void;
  onSaved: (row: NPDRow) => void;
};
function NPDMaster({kind, ...props}: NPDMasterProps) {
  return kind === 'ingredients' ? <IngredientEditor {...props} /> : <PriceMaster kind={kind} {...props} />;
}

function PriceMaster({kind, row, initial = {}, session, lookups, onClose, onSaved}: NPDMasterProps) {
  const defaults: Record<string, string> = {...emptyPrice, PriceUoMID: kgUnit(lookups.units)};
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
  const title = (row ? 'Edit ' : 'New ') + 'ingredient pricing',
    canWrite = editable(session, kind),
    change = (k: string, v: string) => setValues(x => ({...x, [k]: v})),
    // The ingredient's vendor is the reference: pricing shows it and cannot change it.
    ingredient = lookup.ingredients.find(i => i.ID === Number(values.IngredientID)),
    masterVendor = ingredient?.SupplierID;
  async function save() {
    setBusy(true);
    setError('');
    try {
      const data = await npd.save(kind, {
        ...masterBody(kind, values, current),
        ...(masterVendor ? {VendorID: null} : {})
      });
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
        required={['UnitPrice', 'EffectiveFrom'].includes(key)}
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
          {row && <p>{text(row.InternalCode || row.Description)}</p>}
          <div className="npd-form-grid">
            <>
              <Field label="Ingredient">
                <span className="master-lookup-control">
                  <Select
                    label="Ingredient"
                    value={values.IngredientID}
                    rows={lookup.ingredients.map(i => ({...i, Label: ingredientLabel(i)}))}
                    name="Label"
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
              {ingredient && masterVendor ? (
                <Field label="Vendor">
                  <input
                    readOnly
                    aria-label="Vendor"
                    title="From Ingredients Master. Change it there."
                    value={String((values.Status === 'Block' && current?.VendorName) || ingredient.SupplierName)}
                  />
                </Field>
              ) : (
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
              )}
              {input('UnitPrice', 'Price', 'number')}
              {pick('CurrencyID', 'Currency', lookup.currencies, 'CurrencyCode')}
              {pick('PriceUoMID', 'Price unit', lookup.units, 'UoMCode')}
              {input('QuantityFrom', 'Quantity from (ingredient base UoM)', 'number')}
              {input('QuantityTo', 'Quantity to (exclusive)', 'number')}
              {input('EffectiveFrom', 'Effective from', 'date')}
              {input('EffectiveTo', 'Effective to', 'date')}
              {input('ExchangeRateToUSD', 'Currency units per USD (other currencies)', 'number')}
            </>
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
          <p className="muted">
            Quantity tiers use the ingredient base UoM. USD, VND and customer currency use the Opportunity exchange
            rates; another currency needs its rate here.
          </p>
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
  /** create: open the new sheet with its Recipe Code popup. */
  onSheet: (id: number, create?: boolean) => void;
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
  const [adding, setAdding] = useState<NPDRow | null>(null);
  async function add(item: NPDRow, source?: number) {
    const data = await npd.save(`request-items/${item.ID}/sheets`, {
      RowVersion: item.RowVersion,
      CreationKey: newId(),
      ...(source ? {ReuseSheetID: source} : {})
    });
    setAdding(null);
    await load();
    onSheet(data.row.ID, !source);
  }
  return (
    <Modal label={String(row.RequestNumber)} className="dialog npd-dialog npd-request" onClose={onClose}>
      <header>
        <div className="npd-record-title">
          <h2>{text(row.RequestNumber)}</h2>
          <p>
            <span>{text(row.OpportunityNumber)}</span> {text(row.CustomerName)}
          </p>
        </div>
        <dl className="npd-record-facts">
          <Fact label="Requested by">{text(row.RequestedByName)}</Fact>
          <Fact label="Request due">{date(row.RequestDue)}</Fact>
          {!!row.RequestNote && (
            <Fact label="Note">
              <span className="npd-request-note" title={text(row.RequestNote)}>
                {text(row.RequestNote)}
              </span>
            </Fact>
          )}
        </dl>
        <IconButton icon="close" label="Close recipe request" onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={error} error />
        {items.map(item => (
          <section className="npd-request-item" key={item.ID} id={'npd-request-item-' + item.ID}>
            <div className="npd-item-header">
              <h3 title={text(item.ProductCode) + ' - ' + text(item.ProductName)}>
                {text(item.ProductCode)} · {text(item.ProductName)}{' '}
                <SampleMark kind="Recipe" show={item.RecipeSampleRequired} />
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
                {!!item.RecipeSampleRequired && (
                  <>
                    <Field label="Sample Note">
                      <output>{text(item.RecipeSampleNote)}</output>
                    </Field>
                    <Field label="Sample Date">
                      <output>{date(item.RecipeSampleDate)}</output>
                    </Field>
                  </>
                )}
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
                onNew={!readOnly && owns(session, item) && item.IsLinked !== false ? () => setAdding(item) : undefined}
              />
            )}
          </section>
        ))}
      </div>
      {adding && (
        <ReuseRecipePicker
          itemID={adding.ID}
          product={text(adding.ProductCode)}
          onClose={() => setAdding(null)}
          onPick={id => add(adding, id)}
          onCreate={() => add(adding)}
        />
      )}
    </Modal>
  );
}

function RecipeSheetVersions({
  item,
  onSheet,
  onNew,
  busy = false
}: {
  item: NPDRow;
  onSheet: (id: number) => void;
  onNew?: () => void;
  busy?: boolean;
}) {
  const versions = Array.isArray(item.SheetVersions) ? (item.SheetVersions as NPDRow[]) : [];
  return (
    <section className="npd-sheet-versions" aria-label={'Recipe Sheet versions for ' + item.ProductCode}>
      <div className="npd-sheet-versions-heading">
        <h4>
          Recipe Sheets <span>({versions.length})</span>
        </h4>
        {onNew && (
          <IconButton
            icon="plus"
            label={'New Recipe Sheet for ' + item.ProductCode}
            title={
              item.HasWorkingSheet
                ? 'Continue the existing draft, returned or submitted Recipe Sheet before creating another version'
                : 'New Recipe Sheet'
            }
            disabled={busy || !!item.HasWorkingSheet}
            onClick={onNew}
          />
        )}
      </div>
      <div className="table-wrap">
        <table aria-label={'Recipe Sheet versions for ' + item.ProductCode}>
          <thead>
            <tr>
              <th>Version</th>
              <th>Recipe Sheet</th>
              <th>Recipe Code</th>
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
                <td>{text(version.RecipeCode)}</td>
                <td>{text(version.PIC)}</td>
                <td>
                  <Badge value={version.Status} />
                </td>
                <td>
                  <Badge value={version.ApprovalStatus} />
                </td>
                <td className="npd-version-date">{text(timestamp(version.CreatedAt))}</td>
                <td className="npd-version-date">{text(timestamp(version.UpdatedAt))}</td>
                <td>{version.ApprovalStatus === 'Approved' ? text(version.ApprovedByName) : '\u2014'}</td>
                <td>{version.IsCurrentApproved ? 'Current approved recipe' : '\u2014'}</td>
              </tr>
            ))}
            {!versions.length && (
              <tr>
                <td colSpan={10} className="empty">
                  No Recipe Sheet yet.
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
  onOpen,
  code = false,
  editCode = false,
  draft,
  onSaved,
  readOnly = false,
  headerActions
}: {
  readOnly?: boolean;
  /** Buttons in the header, before Close (the Sales decision). */
  headerActions?: ReactNode;
  /** The Recipe Code only: the recipe is edited here, without request details or prices. A Recipe Sheet edits only prices. */
  code?: boolean;
  /** Open the Recipe Code popup of a new Recipe Sheet. */
  editCode?: boolean;
  /** Unsaved values of the Recipe Sheet that opened this popup; they are saved together with the recipe. */
  draft?: {lines: RecipeLine[]; status: string; exchangeRate: string};
  onSaved?: () => void;
  /** Opens another Recipe Code, after creating a new version. */
  onOpen?: (id: number) => void;
  id: number;
  lookups: NPDLookups;
  session: Session;
  onClose: () => void;
}) {
  const [row, setRow] = useState<NPDRow | null>(null),
    [sheets, setSheets] = useState<NPDRow[]>([]),
    [linkedCode, setLinkedCode] = useState<NPDRow | null>(null),
    // edit: the recipe of this sheet. linked: the Recipe Code it selected, which is not approved yet.
    [popup, setPopup] = useState<'' | 'view' | 'edit' | 'linked'>(''),
    [lines, setLines] = useState<RecipeLine[]>([]),
    [calculation, setCalculation] = useState<RecipeCalculation | null>(null),
    [status, setStatus] = useState('Draft'),
    [exchangeRate, setExchangeRate] = useState(''),
    // number: typed by NPD; null or empty = automatic.
    [recipe, setRecipe] = useState<{category: string; description: string; number: string | null}>({
      category: '',
      description: '',
      number: null
    }),
    [numbering, setNumbering] = useState<RecipeNumbering>(null),
    [reusing, setReusing] = useState(false),
    [duplicate, setDuplicate] = useState<RecipeDuplicate>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [comment, setComment] = useState(''),
    [dirty, setDirty] = useState(false),
    [lookup, setLookup] = useState(lookups),
    [vendorIndex, setVendorIndex] = useState<number | null>(null),
    [master, setMaster] = useState<{kind: string; index: number; row?: NPDRow} | null>(null);
  const [details, setDetails] = useState<RecipeDetails | null>(null),
    [recipeView, setRecipeView] = useState<'details' | 'full' | 'final'>('full'),
    [detailMaster, setDetailMaster] = useState<{
      nut: number;
      level: number;
      ingredient: number;
      row?: NPDRow;
      tab?: IngredientTab;
    } | null>(null);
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
    if (draft) {
      result.lines = draft.lines;
      result.row.Status = draft.status;
      result.row.ExchangeRateVNDPerUSD = draft.exchangeRate;
    }
    const recipeOnly = code || isManual(result.row);
    const initialDetails =
      result.calculation?.RecipeDetails ??
      (result.row.Status === 'Draft' && result.lines.length && result.lines.every(line => line.Kind === 'Raw')
        ? detailsFromFlat(result.lines)
        : null);
    const writable =
      !readOnly && owns(session, result.row) && ['Draft', 'Returned'].includes(String(result.row.ApprovalStatus));
    const preview = writable
      ? await call<{calculation: RecipeCalculation; duplicate?: RecipeDuplicate}>(`/api/npd/sheets/${id}/preview`, {
          RowVersion: result.row.RowVersion,
          Status: 'Draft',
          ExchangeRateVNDPerUSD: result.row.ExchangeRateVNDPerUSD || null,
          Lines: result.lines,
          RecipeDetails: initialDetails
        })
      : result;
    const current = preview.calculation;
    if (sequence !== pricingSequence.current) return;
    const next = current?.Lines && writable && !recipeOnly ? defaultRecipePrices(result.lines, current) : result.lines;
    setDetails(current?.RecipeDetails ?? initialDetails);
    setRow(result.row);
    setSheets(result.sheets ?? []);
    setLinkedCode(result.linkedCode ?? null);
    setLines(next);
    setStatus(String(result.row.Status));
    setExchangeRate(String(result.row.ExchangeRateVNDPerUSD ?? ''));
    setRecipe({
      category: String(result.row.RecipeCategoryID ?? ''),
      description: String(result.row.NPDDescription ?? ''),
      number: null
    });
    setNumbering(null);
    setDuplicate(preview.duplicate ?? null);
    setCalculation(current?.Lines ? current : null);
    setDirty(next.some((line, index) => line !== result.lines[index]));
  }
  useEffect(() => {
    void load()
      .then(() => editCode && setPopup('edit'))
      .catch(e => setError(message(e)));
    return () => {
      pricingSequence.current++;
    };
  }, [id]);
  const manualRecipe = isManual(row),
    recipeOnly = code || manualRecipe,
    recordNumber = text((recipeOnly && row?.RecipeCode) || row?.SheetNumber),
    noun = recipeOnly ? 'Recipe Code' : 'Recipe Sheet',
    reused = !!row?.ReusedSheetID,
    // A Recipe Sheet never edits the recipe itself.
    locked = reused || !recipeOnly;
  // A recipe without a request may have nuts that are not saved yet; their path is 0/<raw grade ID>.
  const grades = (): Row[] => {
    const captured: Row[] = JSON.parse(String(row!.GradeSnapshot)).items;
    if (!manualRecipe) return captured;
    const added = (details?.Nuts ?? []).map(n => Number(n.GradePath.slice(2)));
    return [
      ...captured,
      ...added
        .filter(id => !captured.some(g => g.ID === id))
        .map(id => ({
          ID: id,
          ParentID: '0',
          RawGradeID: id,
          Grade: lookup.nutGrades?.find(g => g.ID === id)?.Name ?? '#' + id
        }))
    ];
  };
  // The recipe is approved first, in its Recipe Code; then the Recipe Sheet with its prices.
  const codeStatus = String(row?.CodeStatus ?? 'Draft'),
    ownCode = !readOnly && !draft && !!row?.RecipeCode && !reused,
    canSubmitCode = ownCode && owns(session, row!) && ['Draft', 'Returned'].includes(codeStatus),
    canReviewCode = ownCode && codeStatus === 'Pending' && manager(session);
  const codeBlocked =
    !row || recipeOnly || codeStatus === 'Approved'
      ? ''
      : !row.RecipeCode
        ? 'Create the Recipe Code first.'
        : codeStatus === 'Pending'
          ? `Recipe Code ${row.RecipeCode} is waiting for approval.`
          : `Recipe Code ${row.RecipeCode} must be approved first.`;
  const managerReview = !readOnly && !!row && !manualRecipe && row.ApprovalStatus === 'Pending' && manager(session);
  const canWrite =
    !readOnly &&
    !!row &&
    !(code && reused) &&
    // An approved recipe changes only from its Recipe Sheet, or as a new version.
    !(recipeOnly && (codeStatus === 'Pending' || (codeStatus === 'Approved' && !draft))) &&
    ((owns(session, row) && ['Draft', 'Returned'].includes(String(row.ApprovalStatus))) ||
      (managerReview && !recipeOnly && editable(session, 'recipe-sheets')));
  const recipeBody = () => ({
    RecipeCategoryID: Number(recipe.category) || null,
    NPDDescription: recipe.description.trim() || null,
    ...(Number(recipe.number) ? {RecipeNo: Number(recipe.number)} : {})
  });
  // Until a preview says which number a save gives, show the saved one.
  const savedNumber = row?.RecipeCode ? String(row.RecipeCode).split('.')[0].slice(-4) : '',
    autoNumber = numbering?.RecipeNo
      ? recipeNo(numbering.RecipeNo)
      : recipe.category === String(row?.RecipeCategoryID ?? '')
        ? savedNumber
        : '';
  function changeRecipe(patch: Partial<typeof recipe>) {
    setRecipe(r => ({...r, ...patch}));
    setDirty(true);
    queuePreview();
  }
  const recipeMissing = () => {
    if (recipe.category && recipe.description.trim()) return false;
    setError(recipeOnly ? 'Choose a Category and enter the NPD Description.' : 'Select or create a Recipe Code first.');
    return true;
  };
  async function refreshPricing(nextLines: RecipeLine[], sequence: number, recipeDetails = details) {
    setPricing(true);
    try {
      const result = await call<{
        calculation: RecipeCalculation;
        duplicate?: RecipeDuplicate;
        number?: RecipeNumbering;
      }>(`/api/npd/sheets/${id}/preview`, {
        RowVersion: row?.RowVersion,
        Status: 'Draft',
        ExchangeRateVNDPerUSD: exchangeRate || null,
        Lines: nextLines,
        RecipeDetails: recipeDetails,
        ...recipeBody()
      });
      if (sequence === pricingSequence.current) {
        setDuplicate(result.duplicate ?? null);
        setNumbering(result.number ?? null);
        setCalculation(result.calculation);
        setLines(current => {
          const next = recipeDetails ? recipeLines(result.calculation.Lines) : current;
          return recipeOnly ? next : defaultRecipePrices(next, result.calculation);
        });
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

  function changeDetails(value: RecipeDetails, clearBuffers = false) {
    setDetails(value);
    setDirty(true);
    setError('');
    const next = flattenDetails(value, clearBuffers ? lines.map(line => ({...line, BufferRatioPct: null})) : lines);
    setLines(next);
    staleCalculation(next.length);
    queuePreview();
  }
  const body = () => ({
    RowVersion: row?.RowVersion,
    Status: manualRecipe ? 'Draft' : status,
    ExchangeRateVNDPerUSD: exchangeRate || null,
    Lines: lines,
    RecipeDetails: details,
    ...recipeBody()
  });
  async function calculate(save = false) {
    if (save && recipeMissing()) return;
    cancelPreview();
    setBusy(true);
    setError('');
    try {
      const result = await call<{
        row?: NPDRow;
        lines?: RecipeLine[];
        calculation: RecipeCalculation;
        duplicate?: RecipeDuplicate;
      }>(`/api/npd/sheets/${id}${save ? '' : '/preview'}`, body());
      setCalculation(result.calculation);
      setDuplicate(result.duplicate ?? null);
      if (save && result.row) {
        setDetails(result.calculation.RecipeDetails ?? details);
        setRow(result.row);
        setRecipe(r => ({...r, number: null}));
        setNumbering(null);
        setLines(result.lines || recipeLines(result.calculation.Lines));
        setDirty(false);
        onSaved?.();
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function reuse(source: number | null) {
    cancelPreview();
    const saved = await npd.save(`sheets/${id}/reuse`, {RowVersion: row?.RowVersion, ReuseSheetID: source});
    setReusing(false);
    // Unlocking keeps the prices typed so far; another Recipe Code replaces the recipe.
    if (source) await load();
    else {
      setRow(saved.row);
      setLinkedCode(null);
      setPopup('edit');
    }
  }
  /** The sheet's recipe is replaced: ask first. Its Recipe Code itself is kept (the server keeps a code only this sheet had). */
  function confirmLeave(fresh: boolean) {
    if (!row?.RecipeCode) return true;
    const code = text(row.RecipeCode);
    return window.confirm(
      (fresh
        ? 'Start a blank recipe? The ingredients and prices on this sheet are removed. '
        : 'Use another Recipe Code? The recipe on this sheet is replaced. ') +
        'Recipe Code ' +
        code +
        ' is kept in the Recipe Code list' +
        (row.ReusedSheetID ? '.' : ' as a Draft, so it can be selected again.')
    );
  }
  async function pickRecipe(source: number) {
    if (confirmLeave(false)) await reuse(source);
  }
  async function startNewRecipe() {
    if (!confirmLeave(true)) return;
    cancelPreview();
    await npd.save(`sheets/${id}/reuse`, {RowVersion: row?.RowVersion, NewRecipe: true});
    setReusing(false);
    await load();
    setPopup('edit');
  }
  async function newVersion() {
    const saved = await npd.save('sheets', {CreationKey: newId(), SourceSheetID: id});
    onOpen?.(saved.row.ID);
  }
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function review(Action: string) {
    if (Action !== 'Return' && recipeMissing()) return;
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
  async function reviewCode(Action: 'Submit' | 'Approve' | 'Return') {
    cancelPreview();
    setBusy(true);
    setError('');
    try {
      await npd.save(`sheets/${id}/code-review`, {
        RowVersion: row?.RowVersion,
        Action,
        Comment: Action === 'Submit' ? null : comment.trim() || null
      });
      setComment('');
      if (code && onSaved) onSaved();
      else await load();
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
      setError('Master saved. Close and refresh the recipe before continuing. ' + message(e));
    }
  }

  // A Recipe Code is entered in Details. An older recipe without levels keeps its ingredient table until they are set up.
  const view = !recipeOnly ? recipeView : details ? 'details' : 'full',
    buffered = recipeOnly && !!details && canWrite && lines.some(line => line.BufferRatioPct != null);
  const setupLevels = (
    <section className="recipe-details-setup">
      <p>
        This saved recipe has no processing levels. Set up one level per nut from its current ratios, then name the
        outputs and add further levels.
      </p>
      {canWrite && !locked && (
        <button onClick={() => changeDetails(detailsFromFlat(lines))}>Set up processing levels</button>
      )}
    </section>
  );
  // An earlier approver stays recorded on a returned or resubmitted sheet, so it is shown only while approved.
  const people = row && (
    <>
      <Fact label="PIC">{text(row.PIC)}</Fact>
      {(recipeOnly ? codeStatus : row.ApprovalStatus) === 'Approved' && (
        <Fact label="Approved by">{text(recipeOnly ? row.CodeApprovedByName : row.ApprovedByName)}</Fact>
      )}
    </>
  );
  const heading = text(row?.ProductCode) + ' · ' + text(row?.ProductName);
  return (
    <Modal
      label={
        code && draft
          ? 'Recipe Code ' + (row?.RecipeCode ? recordNumber : 'for ' + recordNumber)
          : row
            ? recordNumber
            : noun
      }
      className={
        'dialog npd-dialog npd-sheet' +
        (recipeOnly ? ' npd-code' : '') +
        (row && !canWrite ? ' npd-sheet-readonly' : '')
      }
      dirty={dirty}
      onClose={onClose}
    >
      <header>
        <div className="npd-record-title">
          <h2>{code && row && !row.RecipeCode ? 'New Recipe Code' : row ? recordNumber : noun}</h2>
          {row && (
            <p title={recipeOnly ? undefined : heading}>
              {recipeOnly ? (
                'Recipe Code'
              ) : (
                <>
                  <span>{text(row.ProductCode)}</span> {text(row.ProductName)}
                </>
              )}
            </p>
          )}
        </div>
        {row && (
          <>
            {recipeOnly && (
              <dl className="npd-record-facts">
                <Fact label="Recipe Sheets">
                  {sheets.slice(0, 3).map(s =>
                    onOpen ? (
                      <button
                        key={s.ID}
                        className="record-link"
                        onClick={() => goTo({page: 'recipe-sheets', record: sheetNumber(s.ID)})}
                      >
                        {text(s.SheetNumber)}
                      </button>
                    ) : (
                      <span key={s.ID}>{text(s.SheetNumber)}</span>
                    )
                  )}
                  {sheets.length > 3 && (
                    <span
                      title={sheets
                        .slice(3)
                        .map(s => text(s.SheetNumber))
                        .join(', ')}
                    >
                      +{sheets.length - 3}
                    </span>
                  )}
                  {!sheets.length && 'Not used yet'}
                </Fact>
                {people}
              </dl>
            )}
            {!recipeOnly && (
              <dl className="npd-record-facts">
                <Fact label="Recipe Request">{text(row.RequestNumber) + ' · Revision ' + text(row.Revision)}</Fact>
                <Fact label="Recipe Code">
                  {row.RecipeCode ? (
                    <button
                      className="record-link"
                      aria-label={'View Recipe Code ' + text(row.RecipeCode)}
                      title={dirty ? 'Shows the saved recipe' : undefined}
                      onClick={() => setPopup('view')}
                    >
                      {text(row.RecipeCode)}
                    </button>
                  ) : (
                    '—'
                  )}
                  {!!row.RecipeCode && (
                    <span
                      className={'badge ' + codeStatus.toLowerCase()}
                      aria-label={'Recipe Code approval: ' + codeStatus}
                      title="The Recipe Code is approved before its Recipe Sheet"
                    >
                      {codeStatus}
                    </span>
                  )}
                  {canWrite && !managerReview && !reused && (
                    <IconButton
                      icon={row.RecipeCode ? 'edit' : 'plus'}
                      label={row.RecipeCode ? 'Edit Recipe Code' : 'Create Recipe Code'}
                      title={
                        codeStatus === 'Pending'
                          ? 'This Recipe Code is waiting for approval'
                          : codeStatus === 'Approved'
                            ? 'Edit Recipe Code: a change becomes a new version that needs approval'
                            : undefined
                      }
                      disabled={busy || codeStatus === 'Pending'}
                      onClick={() => setPopup('edit')}
                    />
                  )}
                  {!readOnly && linkedCode && linkedCode.CodeStatus === 'Pending' && manager(session) && (
                    <IconButton
                      icon="check"
                      label="Review Recipe Code"
                      disabled={busy || dirty}
                      onClick={() => setPopup('linked')}
                    />
                  )}
                  {canWrite && !managerReview && linkedCode && owns(session, linkedCode) && (
                    <IconButton
                      icon="edit"
                      label="Edit Recipe Code"
                      disabled={busy || dirty || linkedCode.CodeStatus === 'Pending'}
                      title={
                        linkedCode.CodeStatus === 'Pending'
                          ? 'This Recipe Code is waiting for approval'
                          : dirty
                            ? 'Edit Recipe Code: save the Recipe Sheet first'
                            : 'Edit Recipe Code, or submit it for approval'
                      }
                      onClick={() => setPopup('linked')}
                    />
                  )}
                  {canWrite && (
                    <IconButton
                      icon="search"
                      label="Select Recipe Code"
                      title="Select another Recipe Code"
                      disabled={busy || (!reused && codeStatus === 'Pending')}
                      onClick={() => setReusing(true)}
                    />
                  )}
                  {canWrite && !managerReview && reused && (
                    <IconButton
                      icon="copy"
                      label="Edit as new version"
                      disabled={busy}
                      onClick={() => void act(() => reuse(null))}
                    />
                  )}
                </Fact>
                {people}
              </dl>
            )}
            {!recipeOnly && <Badge value={row.Status} />}
            <span
              className={'badge ' + String(recipeOnly ? codeStatus : row.ApprovalStatus).toLowerCase()}
              aria-label={'Approval status: ' + text(recipeOnly ? codeStatus : row.ApprovalStatus)}
              title={
                recipeOnly
                  ? 'The NPD manager approves the recipe here, before the Recipe Sheets that use it.'
                  : 'Manager approval status. Draft means not yet submitted; Sales acceptance publishes manager-approved Price Ready or Final recipes to TCB.'
              }
            >
              Approval: {text(recipeOnly ? codeStatus : row.ApprovalStatus)}
            </span>
            {!recipeOnly && row.SalesReviewStatus === 'Pending' && <Badge value="Awaiting Sales" />}
          </>
        )}
        {row && headerActions}
        <IconButton icon="close" label={'Close ' + noun} onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={error} error />
        {row && !canWrite && (
          <p className="npd-readonly-note" role="note">
            <Icon name="lock" />
            {headerActions
              ? 'Approved by the NPD manager. Accept it for the Opportunity, or return it with a reason.'
              : readOnlyReason(row, readOnly, recipeOnly)}
          </p>
        )}
        {row && (
          <>
            {duplicate && (
              <p className="notice error" role="status">
                Duplicate recipe: same ingredients, ratios and losses as{' '}
                {duplicate.Official ? 'official Recipe Code ' : 'Recipe Code '}
                <strong>{duplicate.RecipeCode}</strong> ({duplicate.NPDDescription}).{' '}
                {!duplicate.Official
                  ? 'That one is not approved yet; only the first to be approved becomes official.'
                  : duplicate.SameRecipe
                    ? 'Change the recipe to submit a new version.'
                    : 'Use that Category and NPD Description, or change the recipe. It cannot be submitted or approved as a new Recipe Code.'}
              </p>
            )}
            {recipeOnly ? (
              <div className="npd-recipe-identity">
                <Field label="Category *">
                  <Select
                    label="Category"
                    value={recipe.category}
                    rows={(lookup.recipeCategories ?? [])
                      .filter(c => c.Status === 'Active' || String(c.ID) === recipe.category)
                      .map(c => ({ID: c.ID, Name: c.CategoryCode + ' · ' + c.CategoryName}))}
                    name="Name"
                    disabled={!canWrite || busy || locked}
                    onChange={category => changeRecipe({category})}
                  />
                </Field>
                <Field label="Recipe No.">
                  <input
                    aria-label="Recipe No."
                    className="npd-recipe-no"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="Auto"
                    title="4-digit number in the Recipe Code. Leave it empty to number automatically."
                    aria-invalid={!!numbering?.Error}
                    value={recipe.number ?? autoNumber}
                    disabled={!canWrite || busy || locked}
                    onChange={e => changeRecipe({number: recipeNoDigits(e.target.value)})}
                    onBlur={() =>
                      setRecipe(r => ({...r, number: Number(r.number) ? recipeNo(Number(r.number)) : null}))
                    }
                  />
                </Field>
                <Field label="NPD Description *">
                  <input
                    aria-label="NPD Description"
                    maxLength={300}
                    list="npd-recipe-descriptions"
                    value={recipe.description}
                    disabled={!canWrite || busy || locked}
                    onChange={e => changeRecipe({description: e.target.value})}
                  />
                  <datalist id="npd-recipe-descriptions">
                    {(lookup.recipes ?? [])
                      .filter(r => String(r.CategoryID) === recipe.category)
                      .map(r => (
                        <option key={r.Description} value={r.Description} />
                      ))}
                  </datalist>
                </Field>
              </div>
            ) : (
              <div className="npd-recipe-identity npd-sheet-bar">
                <Field label="Category">
                  <output>{text(row.RecipeCategory)}</output>
                </Field>
                <Field label="NPD Description">
                  <output>{text(row.NPDDescription)}</output>
                </Field>
                {reused && (
                  <div className="npd-recipe-source">
                    {
                      <span>
                        Uses {linkedCode ? '' : 'approved '}Recipe Code <strong>{text(row.RecipeCode)}</strong>
                        {linkedCode &&
                          ' (PIC: ' +
                            text(linkedCode.PIC) +
                            '), which must be approved before this Recipe Sheet is submitted'}
                        .
                      </span>
                    }
                  </div>
                )}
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
                <InfoTip text="Ratios must total 100%. Keep only the Level 1 grades involved in seasoning. Ratios describe those grades; ingredient quantities use the retained grades’ share of estimated awarded MT. Ingredient loss buffers required quantities and pricing tiers. Seasoning cost is added directly in TCB. TCB receives this sheet after manager approval and Sales acceptance." />
              </div>
            )}
            {recipeOnly && numbering?.Error && (
              <p className="field-error" role="alert">
                {numbering.Error}
              </p>
            )}
            {!recipeOnly && (
              <div className="npd-sheet-header" aria-label={noun + ' header'}>
                <Field label="Status">
                  <Select
                    label="Recipe status"
                    value={status}
                    rows={['Draft', 'Price Ready', 'Final']
                      .filter(s => !(managerReview && s === 'Draft'))
                      .map(Name => ({ID: Name, Name}))}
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
                {!!row.RecipeSampleRequired && (
                  <Field label="Customer sample">
                    <output>
                      <SampleMark kind="Recipe" show />{' '}
                      {row.RecipeSampleDate ? date(row.RecipeSampleDate) : row.RecipeSampleNote ? '' : 'required'}
                      {!!row.RecipeSampleNote && (
                        <span className="sample-sheet-note" title={text(row.RecipeSampleNote)}>
                          {text(row.RecipeSampleNote)}
                        </span>
                      )}
                    </output>
                  </Field>
                )}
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
                    {recipeMT(row, lines).toLocaleString(undefined, {
                      minimumFractionDigits: 3,
                      maximumFractionDigits: 3
                    })}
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
            )}
            {recipeOnly && !details && canWrite && setupLevels}
            {buffered && (
              <p className="notice" role="status">
                Some lines have a Buffer Ratio typed by hand, which replaces their losses.{' '}
                <button disabled={busy} onClick={() => changeDetails(details!, true)}>
                  Use the losses below
                </button>
              </p>
            )}
            {view === 'details' ? (
              details ? (
                <RecipeDetailsView
                  value={details}
                  grades={grades()}
                  nutGrades={manualRecipe ? lookup.nutGrades : undefined}
                  lookups={lookup}
                  disabled={!canWrite || busy || locked}
                  displayOnly={!canWrite || locked}
                  canMaster={editable(session, 'ingredients')}
                  showProfiles={pageAccess(session, 'ingredients')}
                  onMaster={(nut, level, ingredient, row, tab) => setDetailMaster({nut, level, ingredient, row, tab})}
                  onChange={value => changeDetails(value)}
                  onSaveDefault={async (id, grade, items, version) => {
                    await npd.saveDefaultRecipe(id, {RawGradeID: grade, RowVersion: version, Items: items});
                    setLookup(await npd.lookups());
                  }}
                />
              ) : (
                setupLevels
              )
            ) : (
              <RecipeIngredientTable
                derived={!!details || locked}
                locked={locked}
                priced={!recipeOnly}
                nutPrices={status !== 'Price Ready'}
                finalProcess={view === 'final' ? details : null}
                exchangeRate={exchangeRate}
                estimatedMT={recipeMT(row, lines)}
                lines={lines}
                calculation={calculation}
                grades={grades()}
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
            {!recipeOnly &&
              calculation?.Warnings.map(w => (
                <p className="npd-warning" key={w}>
                  {w}
                </p>
              ))}
            {(canWrite || !recipeOnly) &&
              calculation?.Issues.map(w => (
                <p className="npd-warning" key={w}>
                  {w}
                </p>
              ))}
            {canWrite && !recipeOnly && pageAccess(session, 'ingredients') && (
              <RecipeIngredientChecks ids={lines.flatMap(l => l.IngredientID ?? [])} lookups={lookup} />
            )}
            {!!row.ReviewComment && <p>Review note: {text(row.ReviewComment)}</p>}
            {!!row.CodeComment && <p>Recipe Code review note: {text(row.CodeComment)}</p>}
            {((managerReview && !recipeOnly) || canReviewCode) && (
              <Field label="Review note">
                <textarea rows={1} maxLength={2000} value={comment} onChange={e => setComment(e.target.value)} />
              </Field>
            )}
          </>
        )}
      </div>
      <footer>
        <div className="npd-totals npd-cost-summary" aria-label="Recipe cost summaries">
          {/* Price Ready sheets price the seasoning only: finished-good cost and value loss are hidden. */}
          {!recipeOnly && status !== 'Price Ready' && (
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
          {!recipeOnly && status !== 'Price Ready' && (
            <span>
              Loss by value (%)
              <strong>
                {percentage(calculation?.LossByValuePct)}
                {calculation?.LossByValuePct != null ? '%' : ''}
              </strong>
            </span>
          )}
          {!recipeOnly && (
            <>
              <span>
                Seasoning price ($/kg)<strong>{percentage(seasoningPrice(calculation, 'SeasoningUSDPerKg'))}</strong>
              </span>
              <span>
                Seasoning price ($/lbs)<strong>{percentage(seasoningPrice(calculation, 'SeasoningUSDPerLb'))}</strong>
              </span>
            </>
          )}
          <span>
            Seasoning Ratio<strong>{percentage(calculation?.SeasoningRatio ?? seasoningTotals(lines).ratio)}%</strong>
          </span>
        </div>
        <div className="npd-actions">
          {onOpen && recipeOnly && codeStatus === 'Approved' && editable(session, 'recipe-sheets') && (
            <button className="primary" disabled={busy} onClick={() => void act(newVersion)}>
              New version
            </button>
          )}
          {canWrite && (
            <>
              {pricing && (
                <span className="npd-pricing-status" role="status">
                  Updating totals…
                </span>
              )}
              {/* Save stores edits only: enabled once something changed (a manager's Save changes keeps the sheet Pending). */}
              <SaveHint reason={busy || dirty ? '' : codeBlocked || 'No changes yet.'} />
              <button
                className="primary"
                disabled={busy || !dirty}
                title={dirty ? undefined : 'No changes to save'}
                onClick={() => void calculate(true)}
              >
                {managerReview ? 'Save changes' : 'Save recipe'}
              </button>
              {!managerReview && !recipeOnly && (
                <button
                  title={codeBlocked || undefined}
                  disabled={
                    busy ||
                    dirty ||
                    !!codeBlocked ||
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
          {canSubmitCode && (
            <button
              className={recipeOnly ? undefined : 'primary'}
              title={
                dirty
                  ? 'Save changes before submitting the Recipe Code'
                  : 'The NPD manager approves the recipe, without prices'
              }
              disabled={busy || dirty}
              onClick={() => void reviewCode('Submit')}
            >
              Submit Recipe Code
            </button>
          )}
          {canReviewCode && (
            <>
              <button
                title="Return the recipe to the PIC with a review note"
                disabled={busy || dirty || !comment.trim()}
                onClick={() => void reviewCode('Return')}
              >
                Return Recipe Code
              </button>
              <button className="primary" disabled={busy || dirty} onClick={() => void reviewCode('Approve')}>
                Approve Recipe Code
              </button>
            </>
          )}
          {managerReview && !recipeOnly && (
            <>
              <button
                title={
                  dirty ? 'Save changes before returning the recipe' : 'Return the recipe to the PIC with a review note'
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
      {popup && (
        <SheetEditor
          id={popup === 'linked' ? linkedCode!.ID : id}
          code
          readOnly={popup === 'view'}
          draft={popup === 'edit' ? {lines, status, exchangeRate} : undefined}
          lookups={lookup}
          session={session}
          onClose={() => setPopup('')}
          onSaved={() => {
            setPopup('');
            void load().catch(e => setError(message(e)));
          }}
        />
      )}
      {reusing && row && (
        <ReuseRecipePicker
          itemID={Number(row.RequestItemID)}
          product={text(row.ProductCode)}
          replaces
          pending={managerReview}
          onClose={() => setReusing(false)}
          onPick={pickRecipe}
          onCreate={managerReview ? undefined : startNewRecipe}
        />
      )}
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
                  PriceUoMID: kgUnit(lookup.units)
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
          initialTab={detailMaster.tab}
          session={session}
          lookups={lookup}
          onClose={() => setDetailMaster(null)}
          onSaved={async saved => {
            const target = detailMaster;
            setDetailMaster(null);
            setLookup(await npd.lookups());
            // Opened from an Ingredients Master view: the recipe itself does not change.
            if (details && !target.tab)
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
  onClose,
  reviews = [],
  onReviewed
}: {
  kind: 'request' | 'sheet';
  id: number;
  focusItem?: number;
  onClose: () => void;
  /** Sales reviews: their Recipe Sheets show Accept / Return in the header to the person who decides. */
  reviews?: SalesReview[];
  onReviewed?: () => void;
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
  const decision = (sheetID: number) => {
    const review = reviews.find(r => r.Kind === 'recipe' && r.CanReview && r.ID === sheetID);
    return review ? (
      <SalesDecision
        review={review}
        onDone={() => {
          onClose();
          onReviewed?.();
        }}
      />
    ) : undefined;
  };
  if (lookup && (kind === 'sheet' || request))
    return (
      <>
        {kind === 'sheet' ? (
          <SheetEditor
            id={id}
            lookups={lookup}
            session={session}
            readOnly
            headerActions={decision(id)}
            onClose={onClose}
          />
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
        {sheet && (
          <SheetEditor
            id={sheet}
            lookups={lookup}
            session={session}
            readOnly
            headerActions={decision(sheet)}
            onClose={() => setSheet(null)}
          />
        )}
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
