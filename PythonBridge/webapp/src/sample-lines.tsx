import {useState} from 'react';
import {text, type Row} from './api';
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
};
const whole = (value: string) => /^\d{1,7}$/.test(value) && Number(value) >= 1 && Number(value) <= 1000000;
const grams = (value: string) => /^\d{1,12}(\.\d{1,3})?$/.test(value) && Number(value) > 0;
/** The required numbers of a ticked sample that are empty or not valid, by their column names. */
const numberProblems = (line: Line) => ({
  unitQty: line.type === 'Recipe' && !whole(line.unitQty) ? 'Unit Qty (whole number)' : '',
  weight: line.type === 'Recipe' && !grams(line.weight) ? 'Weight/Unit (g)' : '',
  mockupQty: line.type === 'Packaging' && !whole(line.mockupQty) ? 'Mock-up Qty (whole number)' : ''
});
export const missingNumbers = (line: Line) => Object.values(numberProblems(line)).filter(Boolean);
/** Which sheet or config, for which item: the same one is offered once per parcel. */
export const sourceKey = (type: SampleType, row: Row) =>
  [type, type === 'Recipe' ? row.RecipeSheetID : row.PackagingConfigID, row.OpportunityItemID].join(':');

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
      <small>
        {text(row.OpportunityNumber)} {type && <SampleMark kind={type} show={row.SampleRequired} />}
      </small>
      <strong>{text(row.ProductCode)}</strong>
      <span>{text(row.ProductName)}</span>
    </span>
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
  onToggle: (line: Line) => void;
}) {
  const recipe = type === 'Recipe',
    session = useSession(),
    title = recipe ? 'Recipe samples' : 'Packaging samples';
  const [search, setSearch] = useState('');
  const find = search.trim().toLocaleLowerCase(),
    count = rows.filter(r => chosen.has(r.key)).length;
  // A search never hides what is in the parcel.
  const shown = rows.filter(
    ({key, row: r}) =>
      !find ||
      chosen.has(key) ||
      [r.OpportunityNumber, r.ProductCode, r.ProductName, r.RecipeCode, r.NPDDescription, r.ConfigNumber].some(v =>
        String(v ?? '')
          .toLocaleLowerCase()
          .includes(find)
      )
  );
  const open = (page: string, record: string, label: unknown) =>
    pageAccess(session, page) ? (
      <button type="button" className="record-link" aria-label={'Open ' + record} onClick={() => goTo({page, record})}>
        {text(label)}
      </button>
    ) : (
      text(label)
    );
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
                  </>
                ) : (
                  <>
                    <th>Packaging Config</th>
                    <th>Mock-up Qty{canEdit && ' *'}</th>
                    <th>Remarks</th>
                  </>
                )}
                <th>PIC</th>
                <th>Requested By</th>
                {canEdit && <th>Last sent in</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map(line => {
                const row = line.row,
                  code = String(row.ProductCode),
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
                  <tr key={line.key} className={canEdit && !picked ? 'sample-unpicked' : undefined}>
                    {canEdit && (
                      <td className="sample-tick">
                        <input
                          type="checkbox"
                          aria-label={'Include ' + String(recipe ? row.RecipeCode : row.ConfigNumber) + ' for ' + code}
                          disabled={disabled}
                          checked={picked}
                          onChange={() => onToggle(line)}
                        />
                      </td>
                    )}
                    <td>
                      <Item row={row} type={type} />
                    </td>
                    {recipe ? (
                      <>
                        <td>{open('recipe-sheets', sheetNumber(Number(row.RecipeSheetID)), row.RecipeCode)}</td>
                        <td>{text(row.NPDDescription)}</td>
                        <td className="sample-note">{note('Requirement', 'requirement')}</td>
                        <td className="sample-number">{quantity('Unit Qty', 'unitQty')}</td>
                        <td className="sample-number">{quantity('Weight/Unit (g)', 'weight')}</td>
                      </>
                    ) : (
                      <>
                        <td>
                          {open('packaging-configs', configNumber(Number(row.PackagingConfigID)), row.ConfigNumber)}
                        </td>
                        <td className="sample-number">{quantity('Mock-up Qty', 'mockupQty')}</td>
                        <td className="sample-note">{note('Remarks', 'remarks')}</td>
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
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
