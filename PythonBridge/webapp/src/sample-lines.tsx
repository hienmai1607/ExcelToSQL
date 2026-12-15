import {Fragment, useState} from 'react';
import {date, text, type Row} from './api';
import {DateInput} from './date-input';
import {parseDate} from './date-format';
import {GroupedInput} from './numeric-input';
import {SampleMark} from './sample-flag';
import {configNumber, goTo, sheetNumber} from './route';
import {pageAccess} from './workspace-access';
import {useSession} from './session';

/** The samples of one Sample Tracking record (sample-tracking.tsx): what is sent and what can be. */
export type SampleType = 'Recipe' | 'Packaging';
/** One sample of the form. Saved samples carry their ID; `row` holds what is shown but not edited. */
export type Line = {
  key: string;
  id: number | null;
  type: SampleType;
  row: Row;
  pic: string;
  requirement: string;
  unitQty: string;
  weight: string;
  mockupQty: string;
  remarks: string;
  /** Chosen by NPD for a recipe; for packaging the day Packaging ticked Sample ready. */
  completeDate: string;
};
const whole = (value: string) => /^\d{1,7}$/.test(value) && Number(value) >= 1 && Number(value) <= 1000000;
const grams = (value: string) => /^\d{1,12}(\.\d{1,3})?$/.test(value) && Number(value) > 0;
/** What is missing or not valid in a ticked sample, by its column names. */
const numberProblems = (line: Line) => ({
  unitQty: line.type === 'Recipe' && !whole(line.unitQty) ? 'Unit Qty (whole number)' : '',
  weight: line.type === 'Recipe' && !grams(line.weight) ? 'Weight/Unit (g)' : '',
  mockupQty: line.type === 'Packaging' && !whole(line.mockupQty) ? 'Quantity (whole number)' : '',
  completeDate:
    line.type === 'Recipe' && line.completeDate && !parseDate(line.completeDate) ? 'a valid Complete Date' : ''
});
export const missingNumbers = (line: Line) => Object.values(numberProblems(line)).filter(Boolean);
/** Which sheet or packaging, for which item: the same one is offered once per parcel. */
export const sourceKey = (type: SampleType, row: Row) =>
  [
    type,
    type === 'Recipe' ? row.RecipeSheetID : (row.PackagingConfigID ?? 'request-' + String(row.PackagingRequestItemID)),
    row.OpportunityItemID
  ].join(':');
/** Packaging has a Packaging Config once Sales accepts it; before that it is known by its Packaging Request. */
const packagingName = (row: Row) => String(row.ConfigNumber ?? 'PCR-' + String(row.RequestID));

/** Items whose sample is ticked as required but cannot be sent yet, with what each waits for. */
export function WaitingSamples({rows}: {rows: Row[]}) {
  return (
    <details className="sample-waiting">
      <summary>
        {rows.length} required sample{rows.length === 1 ? ' is' : 's are'} not ready for this customer
      </summary>
      <ul>
        {rows.map((r, i) => (
          <li key={i}>
            <strong>
              {text(r.OpportunityNumber)} · {text(r.ProductCode)}
            </strong>{' '}
            {text(r.SampleType)} sample: {text(r.Reason)}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Item({row, type}: {row: Row; type?: SampleType}) {
  return (
    <span className="sample-item">
      {!!row.OpportunityNumber && (
        <small>
          {text(row.OpportunityNumber)} {type && <SampleMark kind={type} show={row.SampleRequired} />}
        </small>
      )}
      <strong>{text(row.ProductCode)}</strong>
      <span>{text(row.ProductName)}</span>
      {!!(row.SampleDate || row.SampleNote) && (
        <small className="sample-asked" title="Sample Date and Sample Note from Sales">
          {[row.SampleDate && 'Sample Date ' + date(row.SampleDate), row.SampleNote].filter(Boolean).join(' · ')}
        </small>
      )}
    </span>
  );
}
type MixChild = {ProductCode: string; ProductName: string; Quantity: number | null; DetailsNote: string | null};
const childrenOf = (line: Line) => (line.row.Children ?? []) as unknown as MixChild[];
/** Opens or closes the children of a Mix. */
function Children({count, open, label, onClick}: {count: number; open: boolean; label: string; onClick: () => void}) {
  return (
    <button type="button" className="sample-children" aria-expanded={open} aria-label={label} onClick={onClick}>
      <span aria-hidden="true">{open ? '\u25be' : '\u25b8'}</span> {count} child item{count === 1 ? '' : 's'}
    </button>
  );
}

/** Every sample that can be sent, ticked when it is in the parcel; only ticked rows are edited and saved. */
export function SampleLines({
  type,
  rows,
  chosen,
  members,
  canEdit,
  disabled,
  empty,
  onChange,
  onToggle
}: {
  type: SampleType;
  rows: Line[];
  chosen: Set<string>;
  members: Row[];
  canEdit: boolean;
  disabled: boolean;
  /** Why there are no rows, when there are none. */
  empty: string;
  onChange: (key: string, next: Partial<Line>) => void;
  onToggle: (lines: Line[], on: boolean) => void;
}) {
  const recipe = type === 'Recipe',
    session = useSession(),
    title = recipe ? 'Recipe samples' : 'Packaging samples';
  const [search, setSearch] = useState(''),
    // Children of a Mix that were opened or closed by hand, by parent item (recipes) or sample (packaging).
    [opened, setOpened] = useState<Record<string, boolean>>({});
  const find = search.trim().toLocaleLowerCase(),
    count = rows.filter(r => chosen.has(r.key)).length;
  // A search never hides what is in the parcel.
  const shown = rows.filter(
    ({key, row: r}) =>
      !find ||
      chosen.has(key) ||
      [
        r.OpportunityNumber,
        r.ProductCode,
        r.ProductName,
        r.ParentProductCode,
        r.ParentProductName,
        r.RecipeCode,
        r.NPDDescription,
        r.ConfigNumber,
        r.RequestID == null ? null : 'PCR-' + String(r.RequestID)
      ].some(v =>
        String(v ?? '')
          .toLocaleLowerCase()
          .includes(find)
      )
  );
  // Recipe samples of a Mix are its children: they are listed under their parent, where the first of them was.
  const families = new Map<string, Line[]>();
  for (const line of shown) {
    const parent = recipe && line.row.ParentItemID != null ? 'mix-' + String(line.row.ParentItemID) : line.key;
    families.set(parent, [...(families.get(parent) ?? []), line]);
  }
  const columns = (recipe ? 10 : 8) + (canEdit ? 1 : -1);
  const open = (page: string, record: string, label: unknown) =>
    pageAccess(session, page) ? (
      <button type="button" className="record-link" aria-label={'Open ' + record} onClick={() => goTo({page, record})}>
        {text(label)}
      </button>
    ) : (
      text(label)
    );
  const lineRow = (line: Line, child = false) => {
    const row = line.row,
      code = String(row.ProductCode),
      kids = childrenOf(line),
      picked = chosen.has(line.key);
    const note = (label: string, key: 'requirement' | 'remarks') =>
      !picked ? null : canEdit ? (
        <textarea
          aria-label={label + ' ' + code}
          rows={1}
          maxLength={1000}
          disabled={disabled}
          value={line[key]}
          onChange={e => onChange(line.key, {[key]: e.target.value})}
        />
      ) : (
        text(line[key])
      );
    const quantity = (label: string, key: 'unitQty' | 'weight' | 'mockupQty') =>
      !picked ? null : canEdit ? (
        <GroupedInput
          aria-label={label + ' ' + code}
          inputMode="decimal"
          aria-required
          aria-invalid={!!numberProblems(line)[key] || undefined}
          disabled={disabled}
          value={line[key]}
          onChange={e => onChange(line.key, {[key]: e.target.value})}
        />
      ) : (
        Number(line[key]).toLocaleString(undefined, {maximumFractionDigits: 3})
      );
    return (
      <tr
        key={line.key}
        className={
          [canEdit && !picked && 'sample-unpicked', child && 'sample-child-row'].filter(Boolean).join(' ') || undefined
        }
      >
        {canEdit && (
          <td className="sample-tick">
            <input
              type="checkbox"
              aria-label={'Include ' + String(recipe ? row.RecipeCode : packagingName(row)) + ' for ' + code}
              disabled={disabled}
              checked={picked}
              onChange={() => onToggle([line], !picked)}
            />
          </td>
        )}
        <td>
          <Item row={row} type={type} />
          {kids.length > 0 && (
            <Children
              count={kids.length}
              open={!!opened[line.key]}
              label={'Children of ' + code}
              onClick={() => setOpened(all => ({...all, [line.key]: !all[line.key]}))}
            />
          )}
        </td>
        {recipe ? (
          <>
            <td>{open('recipe-sheets', sheetNumber(Number(row.RecipeSheetID)), row.RecipeCode)}</td>
            <td>{text(row.NPDDescription)}</td>
            <td className="sample-note">{note('Requirement', 'requirement')}</td>
            <td className="sample-number">{quantity('Unit Qty', 'unitQty')}</td>
            <td className="sample-number">{quantity('Weight/Unit (g)', 'weight')}</td>
            <td className="sample-complete">
              {!picked ? null : canEdit ? (
                <DateInput
                  aria-label={'Complete Date ' + code}
                  disabled={disabled}
                  value={line.completeDate}
                  onValueChange={completeDate => onChange(line.key, {completeDate})}
                />
              ) : (
                date(line.completeDate)
              )}
            </td>
          </>
        ) : (
          <>
            <td>
              {row.PackagingConfigID != null ? (
                open('packaging-configs', configNumber(Number(row.PackagingConfigID)), row.ConfigNumber)
              ) : (
                <span
                  className="sample-no-config"
                  title="The Packaging Config is created when Sales accepts the packaging."
                >
                  {packagingName(row)}
                  <small>No Packaging Config yet</small>
                </span>
              )}
            </td>
            <td className="sample-number">{picked ? quantity('Quantity', 'mockupQty') : line.mockupQty}</td>
            <td className="sample-note">{picked ? note('Details Note', 'remarks') : line.remarks}</td>
            <td className="sample-complete">{date(line.completeDate)}</td>
          </>
        )}
        <td className="sample-pic">
          {canEdit && picked ? (
            <select
              aria-label={'PIC ' + code}
              disabled={disabled}
              value={line.pic}
              onChange={e => onChange(line.key, {pic: e.target.value})}
            >
              <option value="">Not assigned</option>
              {line.pic && !members.some(m => String(m.ID) === line.pic) && (
                <option value={line.pic}>{text(row.PIC)}</option>
              )}
              {members.map(m => (
                <option key={String(m.ID)} value={String(m.ID)}>
                  {text(m.UserName)}
                </option>
              ))}
            </select>
          ) : (
            text(row.PIC)
          )}
        </td>
        <td>{text(row.RequestedByName)}</td>
        {canEdit && <td>{line.id ? 'This parcel' : text(row.LastSample)}</td>}
      </tr>
    );
  };
  return (
    <section className="sample-section" aria-label={title}>
      <div className="sample-section-heading">
        <h3>
          {title}
          {canEdit && rows.length > 0 && (
            <small>
              {count} of {rows.length} selected
            </small>
          )}
        </h3>
        {canEdit && rows.length > 8 && (
          <input
            className="sample-search"
            aria-label={'Find ' + title.toLowerCase()}
            placeholder="Opportunity, product or code"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        )}
      </div>
      {!rows.length ? (
        <p className="sample-none">{empty}</p>
      ) : (
        <div className="table-wrap">
          <table className="sample-lines" aria-label={title}>
            <thead>
              <tr>
                {canEdit && (
                  <th className="sample-tick">
                    <span className="sr-only">Include</span>
                  </th>
                )}
                <th>Opportunity / Item</th>
                {recipe ? (
                  <>
                    <th>Recipe Code</th>
                    <th>NPD Description</th>
                    <th>Requirement</th>
                    <th>Unit Qty{canEdit && ' *'}</th>
                    <th>Weight/Unit (g){canEdit && ' *'}</th>
                    <th>Complete Date</th>
                  </>
                ) : (
                  <>
                    <th>Packaging</th>
                    <th>Quantity{canEdit && ' *'}</th>
                    <th>Details Note</th>
                    <th>Complete Date</th>
                  </>
                )}
                <th>PIC</th>
                <th>Requested By</th>
                {canEdit && <th>Last sent in</th>}
              </tr>
            </thead>
            <tbody>
              {[...families].map(([key, family]) => {
                const first = family[0];
                if (!key.startsWith('mix-'))
                  return (
                    <Fragment key={key}>
                      {lineRow(first)}
                      {opened[key] &&
                        childrenOf(first).map((c, i) => (
                          <tr key={i} className="sample-child-row sample-child-info">
                            {canEdit && <td />}
                            <td>
                              <Item row={c as unknown as Row} />
                            </td>
                            <td />
                            <td className="sample-number">{text(c.Quantity)}</td>
                            <td className="sample-note">{text(c.DetailsNote)}</td>
                            <td colSpan={columns - (canEdit ? 5 : 4)} />
                          </tr>
                        ))}
                    </Fragment>
                  );
                const picked = family.filter(l => chosen.has(l.key)),
                  // Of several approved sheets of one child, ticking the parent takes the newest.
                  items = new Set(family.map(l => l.row.OpportunityItemID)),
                  all = new Set(picked.map(l => l.row.OpportunityItemID)).size === items.size,
                  code = String(first.row.ParentProductCode),
                  expanded = !!find || (opened[key] ?? picked.length > 0);
                return (
                  <Fragment key={key}>
                    <tr className="sample-mix-row">
                      {canEdit && (
                        <td className="sample-tick">
                          <input
                            type="checkbox"
                            aria-label={'Include all children of ' + code}
                            disabled={disabled}
                            checked={all}
                            ref={box => {
                              if (box) box.indeterminate = !all && picked.length > 0;
                            }}
                            onChange={() => {
                              if (all) return onToggle(family, false);
                              const have = new Set(picked.map(l => l.row.OpportunityItemID));
                              const missing = family.filter(l => {
                                const add = !have.has(l.row.OpportunityItemID);
                                have.add(l.row.OpportunityItemID);
                                return add;
                              });
                              setOpened(o => ({...o, [key]: true}));
                              onToggle(missing, true);
                            }}
                          />
                        </td>
                      )}
                      <td>
                        <Item
                          row={{
                            OpportunityNumber: first.row.OpportunityNumber,
                            ProductCode: first.row.ParentProductCode,
                            ProductName: first.row.ParentProductName
                          }}
                        />
                        <Children
                          count={items.size}
                          open={expanded}
                          label={'Children of ' + code}
                          onClick={() => setOpened(o => ({...o, [key]: !expanded}))}
                        />
                      </td>
                      <td colSpan={columns - (canEdit ? 2 : 1)}>
                        {canEdit ? picked.length + ' of ' + items.size + ' child samples selected' : 'Mix'}
                      </td>
                    </tr>
                    {expanded && family.map(line => lineRow(line, true))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
