import {useEffect, useState, type ReactNode} from 'react';
import type {MasterLayout} from './master-config';
import {useProfile} from './profile';
import {IconButton} from './icons';
import {ColumnResizer} from './column-widths';
import {ColumnOrder, LayoutPanel, Notification, PageSizeSetting} from './ui';

export const recipeHeaderColumns: Record<string, string> = {
  RequestNumber: 'Request',
  ItemCount: 'Items',
  OpportunityNumber: 'Opportunity',
  CustomerName: 'Customer',
  RequestDue: 'Request due',
  Status: 'Status',
  Unassigned: 'Unassigned',
  AssignedToMe: 'Assigned to me',
  RequestedByName: 'Requested by',
  RequestedAt: 'Requested at'
};
export const recipeItemColumns: Record<string, string> = {
  Review: 'Review',
  ProductCode: 'Product',
  ProductName: 'Product name',
  AnnualUnit: 'Annual units',
  WeightGrams: 'Net weight (g)',
  EstimatedAwardedMT: 'Estimated awarded MT',
  LaunchingDate: 'Estimate Delivery Date',
  SpecialComments: 'Special comments',
  Sheet: 'Recipe Sheet',
  Status: 'Stage',
  PIC: 'PIC'
};
export const recipeFilters = {
  header: {
    search: 'Code, description or reference',
    status: 'Status',
    created_by: 'Created by',
    assigned_to: 'Assigned to'
  },
  items: {search: 'Product or comments', pic: 'PIC', status: 'Stage'}
};
type Kind = 'header' | 'items';
export const recipeColumns = (kind: Kind) => (kind === 'header' ? recipeHeaderColumns : recipeItemColumns);
const required = {header: ['RequestNumber', 'ItemCount'], items: ['Review', 'ProductCode']};
const defaultWidths = {
  header: {
    RequestNumber: 170,
    ItemCount: 90,
    OpportunityNumber: 170,
    CustomerName: 280,
    RequestDue: 130,
    Status: 110,
    Unassigned: 110,
    AssignedToMe: 140,
    RequestedByName: 140,
    RequestedAt: 200
  },
  items: {
    Review: 360,
    ProductCode: 165,
    ProductName: 270,
    AnnualUnit: 120,
    WeightGrams: 120,
    EstimatedAwardedMT: 160,
    LaunchingDate: 140,
    SpecialComments: 270,
    Sheet: 165,
    Status: 110,
    PIC: 150
  }
};
export const defaultRecipeView = (kind: Kind): MasterLayout => ({
  columns: Object.keys(recipeColumns(kind)).filter(c => c !== 'PIC'),
  column_widths: defaultWidths[kind],
  filters: kind === 'header' ? ['search'] : [],
  values: {},
  sort: kind === 'header' ? [{column: 'RequestedAt', direction: 'desc'}] : [],
  page_size: kind === 'header' ? 25 : 10
});
export const recipeActiveFilters = (view: MasterLayout) =>
  Object.fromEntries(view.filters.filter(k => view.values[k]).map(k => [k, view.values[k]]));
function restoredRecipeView(kind: Kind, stored?: MasterLayout): MasterLayout {
  const initial = defaultRecipeView(kind);
  if (!stored) return initial;
  return {
    ...initial,
    ...stored,
    columns: [...new Set([...stored.columns.filter(c => c in recipeColumns(kind)), ...required[kind]])],
    column_widths: {...initial.column_widths, ...stored.column_widths},
    filters: stored.filters.filter(k => k in recipeFilters[kind]),
    sort: stored.sort.filter(r => r.column in recipeColumns(kind))
  };
}
export function useRecipeView(kind: Kind) {
  const {profile, ready, saving, save} = useProfile(),
    [view, setView] = useState(() => defaultRecipeView(kind)),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [savedFilters, setSavedFilters] = useState('{}'),
    [filterReset, setFilterReset] = useState(0);
  const stored = JSON.stringify(profile.settings.recipe_requests?.[kind] ?? null);
  useEffect(() => {
    if (ready) {
      const restored = restoredRecipeView(kind, profile.settings.recipe_requests?.[kind]);
      setView(restored);
      setSavedFilters(JSON.stringify(recipeActiveFilters(restored)));
    }
  }, [ready, stored, kind]);
  async function persist() {
    setError('');
    setMessage('');
    try {
      await save({...profile.settings, recipe_requests: {...profile.settings.recipe_requests, [kind]: view}});
      setMessage('Layout and sort saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save layout.');
    }
  }
  function quickSort(column: string, append: boolean) {
    if (column === 'Review') return;
    setView(v => {
      const rule = {
        column,
        direction: v.sort.find(s => s.column === column)?.direction === 'asc' ? ('desc' as const) : ('asc' as const)
      };
      return {...v, sort: append ? [...v.sort.filter(s => s.column !== column), rule] : [rule]};
    });
  }
  return {
    kind,
    view,
    setView,
    persist,
    quickSort,
    filterReset,
    reset: () => {
      setView(defaultRecipeView(kind));
      setFilterReset(n => n + 1);
    },
    canSave: ready && !saving,
    error,
    message,
    dismiss: () => setMessage(''),
    savedFilters
  };
}
type Control = ReturnType<typeof useRecipeView>;
export function RecipeViewTools({
  control,
  children,
  trailing
}: {
  control: Control;
  children?: ReactNode;
  trailing?: ReactNode;
}) {
  const [panel, setPanel] = useState<'layout' | 'sort' | null>(null),
    {kind, view, setView} = control,
    labels = recipeColumns(kind),
    title = kind === 'header' ? 'Recipe Request' : 'Recipe item',
    sortable = Object.keys(labels).filter(k => k !== 'Review');
  function moveSort(index: number, offset: number) {
    const sort = [...view.sort];
    [sort[index], sort[index + offset]] = [sort[index + offset], sort[index]];
    setView({...view, sort});
  }
  return (
    <div className="opportunity-view-tools npd-view-tools">
      <div className="view-toolbar">
        {children}
        <IconButton
          icon="layout"
          label={title + ' layout'}
          aria-pressed={panel === 'layout'}
          onClick={() => setPanel(panel === 'layout' ? null : 'layout')}
        />
        <IconButton
          icon="sort"
          label={title + ' sort'}
          aria-pressed={panel === 'sort'}
          onClick={() => setPanel(panel === 'sort' ? null : 'sort')}
        />
        {trailing}
      </div>
      {panel && (
        <LayoutPanel className="layout-panel" aria-label={title + ' ' + panel}>
          <h2>
            {title} {panel}
          </h2>
          {panel === 'layout' ? (
            <>
              <PageSizeSetting value={view.page_size} onChange={page_size => setView({...view, page_size})} />
              <div className="layout-options">
                <fieldset>
                  <legend>Visible columns</legend>
                  {Object.entries(labels).map(([key, label]) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={view.columns.includes(key)}
                        disabled={required[kind].includes(key)}
                        onChange={() =>
                          setView({
                            ...view,
                            columns: view.columns.includes(key)
                              ? view.columns.filter(k => k !== key)
                              : [...view.columns, key]
                          })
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
                    labels={labels}
                    onChange={columns => setView({...view, columns})}
                  />
                </fieldset>
                <fieldset>
                  <legend>Visible filters</legend>
                  {Object.entries(recipeFilters[kind]).map(([key, label]) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={view.filters.includes(key)}
                        onChange={() => {
                          const filters = view.filters.includes(key)
                            ? view.filters.filter(k => k !== key)
                            : [...view.filters, key];
                          setView({
                            ...view,
                            filters,
                            values: Object.fromEntries(Object.entries(view.values).filter(([k]) => filters.includes(k)))
                          });
                        }}
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
              </div>
            </>
          ) : (
            <>
              <p>Top rule first. Applies to all matching records before pagination.</p>
              {view.sort.map((rule, index) => (
                <div className="sort-rule" key={rule.column}>
                  <span>{index + 1}</span>
                  <label>
                    Column
                    <select
                      aria-label={'Sort column ' + (index + 1)}
                      value={rule.column}
                      onChange={e =>
                        setView({
                          ...view,
                          sort: view.sort.map((r, i) => (i === index ? {...r, column: e.target.value} : r))
                        })
                      }
                    >
                      {sortable
                        .filter(k => k === rule.column || !view.sort.some(r => r.column === k))
                        .map(k => (
                          <option key={k} value={k}>
                            {labels[k]}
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
                        setView({
                          ...view,
                          sort: view.sort.map((r, i) =>
                            i === index ? {...r, direction: e.target.value as 'asc' | 'desc'} : r
                          )
                        })
                      }
                    >
                      <option value="asc">Ascending</option>
                      <option value="desc">Descending</option>
                    </select>
                  </label>
                  <IconButton
                    icon="up"
                    label={'Raise sort priority ' + (index + 1)}
                    disabled={index === 0}
                    onClick={() => moveSort(index, -1)}
                  />
                  <IconButton
                    icon="down"
                    label={'Lower sort priority ' + (index + 1)}
                    disabled={index === view.sort.length - 1}
                    onClick={() => moveSort(index, 1)}
                  />
                  <IconButton
                    icon="close"
                    label={'Remove sort ' + (index + 1)}
                    onClick={() => setView({...view, sort: view.sort.filter((_, i) => i !== index)})}
                  />
                </div>
              ))}
              <button
                disabled={view.sort.length >= 8 || view.sort.length >= sortable.length}
                onClick={() => {
                  const column = sortable.find(k => !view.sort.some(r => r.column === k));
                  if (column) setView({...view, sort: [...view.sort, {column, direction: 'asc'}]});
                }}
              >
                Add sort rule
              </button>
            </>
          )}
          <Notification value={control.error} error />
          <Notification value={control.message} onDismiss={control.dismiss} />
          <div className="actions">
            <button onClick={control.reset}>Reset view</button>
            <button disabled={!control.canSave} onClick={() => void control.persist()}>
              Save layout to profile
            </button>
            <button onClick={() => setPanel(null)}>Close {panel}</button>
          </div>
        </LayoutPanel>
      )}
    </div>
  );
}
export function RecipeViewHeading({column, control}: {column: string; control: Control}) {
  const index = control.view.sort.findIndex(r => r.column === column),
    label = recipeColumns(control.kind)[column];
  return (
    <th
      aria-label={label}
      aria-sort={index === 0 ? (control.view.sort[0].direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      {column === 'Review' ? (
        label
      ) : (
        <button
          className="sort-heading"
          aria-label={'Sort by ' + label}
          onClick={e => control.quickSort(column, e.shiftKey)}
        >
          {label}
          {index >= 0 && (
            <span>
              {control.view.sort[index].direction === 'asc' ? '↑' : '↓'}
              {index + 1}
            </span>
          )}
        </button>
      )}
      <ColumnResizer column={column} label={label} />
    </th>
  );
}
