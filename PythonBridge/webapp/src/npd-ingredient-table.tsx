import {useState} from 'react';
import {directPriceValues, ingredientLabel} from './npd-model';
import {date, text} from './api';
import {IconButton} from './icons';
import {Modal} from './ui';
import {AddMasterButton} from './add-master-button';
import type {NPDLookups, NPDRow, RecipeCalculation, RecipeLine, RecipeQuote} from './npd-model';
import {finalProcessRows, type FinalProcessRow, type RecipeDetails} from './recipe-levels';

/** Ingredient options; the search box also finds them by Internal code and vendor. */
export const IngredientChoices = ({rows}: {rows: NPDRow[]}) =>
  rows.map(row => (
    <option
      key={row.ID}
      value={row.ID}
      disabled={row.Status === 'Block'}
      data-code={[row.InternalCode, row.SupplierName].filter(Boolean).join(' · ') || undefined}
    >
      {text(ingredientLabel(row))}
    </option>
  ));

type Props = {
  derived?: boolean;
  /** A reused Recipe Code: only prices and notes can change. */
  locked?: boolean;
  /** False for a Recipe Code without a request: no quantities, vendors or prices. */
  priced?: boolean;
  /** False while the sheet prices the seasoning only (Price Ready): nuts show no vendor or price. */
  nutPrices?: boolean;
  /** Final Process view: the Details levels. Shows only what enters each nut's last level. */
  finalProcess?: RecipeDetails | null;
  exchangeRate: string;
  estimatedMT: number;
  lines: RecipeLine[];
  calculation: RecipeCalculation | null;
  grades: Record<string, unknown>[];
  lookups: NPDLookups;
  canWrite: boolean;
  busy: boolean;
  canEditIngredients: boolean;
  canEditPrices: boolean;
  canEditVendors: boolean;
  onChange: (index: number, patch: Partial<RecipeLine>) => void;
  onRemove: (index: number) => void;
  onAdd: () => void;
  onRestore: (path: string) => void;
  onMaster: (kind: 'ingredients' | 'ingredient-prices', index: number, row?: NPDRow) => void;
  onAddVendor: (index: number) => void;
  onVendorEdited: () => Promise<void>;
};
// Manual Full-view buffer wins; otherwise RatioPct / (1 - LossPct / 100). Flat sheets keep nut loss at 0.
const lineBuffer = (line: RecipeLine) =>
  line.BufferRatioPct != null && line.BufferRatioPct !== ''
    ? Number(line.BufferRatioPct)
    : Number(line.RatioPct) / (1 - Number(line.LossPct) / 100);
const number = (value: unknown, digits = 2) =>
  value == null
    ? '\u2014'
    : Number(value).toLocaleString(undefined, {minimumFractionDigits: digits, maximumFractionDigits: digits});

export function RecipeNumberInput({
  label,
  value,
  disabled,
  max,
  digits = 2,
  placeholder,
  displayOnly = false,
  onChange
}: {
  label: string;
  value: string;
  disabled: boolean;
  max?: number;
  digits?: number;
  placeholder?: string;
  displayOnly?: boolean;
  onChange: (value: string) => void;
}) {
  const [focused, setFocused] = useState(false),
    [draft, setDraft] = useState('');
  const display = value === '' ? '' : Number(value).toFixed(digits);
  if (displayOnly)
    return (
      <output className="npd-price-display" aria-label={label} title={value}>
        {value === '' ? '\u2014' : number(value, digits)}
      </output>
    );
  return (
    <input
      className="npd-percentage"
      aria-label={label}
      title={value}
      type="number"
      min="0"
      max={max}
      step="0.000001"
      placeholder={placeholder}
      value={focused ? draft : display}
      disabled={disabled}
      onFocus={() => {
        setDraft(display);
        setFocused(true);
      }}
      onBlur={() => setFocused(false)}
      onChange={e => {
        setDraft(e.target.value);
        onChange(e.target.value);
      }}
    />
  );
}

function PriceList({
  quotes,
  selected,
  disabled,
  onSelect,
  onClose,
  onEdit,
  onAdd
}: {
  quotes: RecipeQuote[];
  selected?: number;
  disabled: boolean;
  onSelect: (id: number) => void;
  onClose: () => void;
  onEdit?: (quote: RecipeQuote) => void;
  onAdd?: () => void;
}) {
  const [sort, setSort] = useState('match'),
    [descending, setDescending] = useState(false);
  const sorted = [...quotes].sort((a, b) => {
    let difference =
      sort === 'match'
        ? quotes.indexOf(a) - quotes.indexOf(b)
        : sort === 'vendor'
          ? String(a.VendorName).localeCompare(String(b.VendorName))
          : sort === 'date'
            ? String(a.EffectiveFrom).localeCompare(String(b.EffectiveFrom))
            : sort === 'moq'
              ? Number(a.QuantityFrom ?? 0) - Number(b.QuantityFrom ?? 0)
              : Number(a.USDPerKg) - Number(b.USDPerKg);
    return descending ? -difference : difference;
  });
  const heading = (key: string, label: string) => (
    <button
      className="record-link"
      onClick={() => {
        setDescending(sort === key ? !descending : false);
        setSort(key);
      }}
    >
      {label}
      {sort === key ? (descending ? ' \u2193' : ' \u2191') : ''}
    </button>
  );
  return (
    <Modal label="Applicable ingredient prices" className="dialog npd-dialog npd-price-list" onClose={onClose}>
      <header>
        <h2>Applicable ingredient prices</h2>
        <IconButton icon="close" label="Close price list" onClick={onClose} />
      </header>
      <div className="npd-body">
        <p className="muted">
          Effective quotes for the buffered ingredient quantity. Closest applicable MOQ first; then lowest USD price and
          most recent effective date.
        </p>
        <div className="table-scroll">
          <table aria-label="Applicable ingredient prices">
            <thead>
              <tr>
                <th>{heading('match', 'Nearest match')}</th>
                <th>{heading('vendor', 'Vendor')}</th>
                <th>{heading('moq', 'MOQ / tier')}</th>
                <th>Required qty</th>
                <th>Price (VND/KG)</th>
                <th>{heading('price', 'Price (USD/KG)')}</th>
                <th>{heading('date', 'Effective date')}</th>
                <th>Selection</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(quote => (
                <tr key={quote.ID} className={selected === quote.ID ? 'selected' : undefined}>
                  <td>#{quote.ID}</td>
                  <td>{text(quote.VendorName)}</td>
                  <td>
                    {number(quote.QuantityFrom, 3)} \u2192{' '}
                    {quote.QuantityTo == null ? 'Open' : number(quote.QuantityTo, 3)} {text(quote.BaseUoM)}
                  </td>
                  <td>
                    {number(quote.RequiredQuantity, 3)} {text(quote.BaseUoM)}
                  </td>
                  <td>{number(quote.VNDPerKg)}</td>
                  <td>{number(quote.USDPerKg)}</td>
                  <td>
                    {date(quote.EffectiveFrom)} \u2192 {quote.EffectiveTo ? date(quote.EffectiveTo) : 'Open'}
                  </td>
                  <td>
                    <span className="master-lookup-control">
                      <button disabled={disabled} onClick={() => onSelect(quote.ID)}>
                        {selected === quote.ID ? 'Selected' : 'Use price'}
                      </button>
                      {onEdit && (
                        <IconButton
                          icon="edit"
                          label={'Edit price ' + quote.ID}
                          disabled={disabled}
                          onClick={() => onEdit(quote)}
                        />
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <footer>{onAdd && <button onClick={onAdd}>Add new ingredient price</button>}</footer>
    </Modal>
  );
}

export function RecipeIngredientTable({
  derived = false,
  locked = false,
  priced = true,
  nutPrices = true,
  finalProcess = null,
  exchangeRate,
  estimatedMT,
  lines,
  calculation,
  grades,
  lookups,
  canWrite,
  busy,
  canEditIngredients,
  canEditPrices,
  canEditVendors,
  onChange,
  onRemove,
  onAdd,
  onRestore,
  onMaster,
  onAddVendor,
  onVendorEdited
}: Props) {
  const [priceList, setPriceList] = useState<number | null>(null);
  const disabled = !canWrite || busy,
    // Ingredients can be chosen, added and removed here; otherwise they are plain text without an action column.
    editsRecipe = canWrite && !derived;
  // USD/kg of a Full view line, as shown in its price column (direct price, else the applicable quote).
  const usdOf = (index: number) => {
    const line = lines[index];
    if (!line) return null;
    const raw = line.Kind === 'Raw',
      direct = directPriceValues(line, exchangeRate),
      manual = raw || line.PriceMode === 'Direct' || direct != null,
      calc = calculation?.Lines[index],
      value = direct?.USDPerKg ?? (manual ? undefined : (calc?.USDPerKg ?? calc?.Price?.USDPerKg));
    return value == null || value === '' ? null : Number(value);
  };
  const gradeName = (path: string) => String(grades.find(g => '0/' + g.ID === path)?.Grade ?? path);
  const rows: (FinalProcessRow | {kind: 'line'; index: number})[] = finalProcess
    ? finalProcessRows(finalProcess, lines, usdOf, gradeName)
    : lines.map((_, index) => ({kind: 'line' as const, index}));
  const shares = rows.filter((row): row is FinalProcessRow => 'ratio' in row);
  const total = finalProcess
      ? shares.reduce((sum, row) => sum + row.ratio, 0)
      : lines.reduce((sum, line) => sum + Number(line.RatioPct), 0),
    totalBuffer = finalProcess
      ? shares.reduce((sum, row) => sum + row.buffer, 0)
      : lines.reduce((sum, line, index) => sum + Number(calculation?.Lines[index]?.BufferRatio ?? lineBuffer(line)), 0);
  const rate = Number(exchangeRate) > 0 ? Number(exchangeRate) : null;
  const selectPrice = (index: number, id: number | null) =>
    onChange(index, {
      PriceID: id,
      PriceMode: 'Auto',
      DirectPricePerKg: null,
      DirectPriceCurrency: null,
      DirectVendorID: null
    });
  return (
    <section
      className="npd-ingredients-section"
      aria-label={finalProcess ? 'Final process ingredients' : 'Recipe ingredients'}
    >
      <div className="npd-table-heading">
        <h3>{finalProcess ? 'Final process ingredients' : 'Recipe ingredients'}</h3>
        <span>
          {finalProcess
            ? "What enters each nut's last level, as percentages of the finished recipe; earlier levels appear as one output line"
            : 'Ratios are percentages of the finished recipe'}
        </span>
      </div>
      {canWrite &&
        !derived &&
        grades.filter(
          g => String(g.ParentID) === '0' && !lines.some(line => line.Kind === 'Raw' && line.GradePath === '0/' + g.ID)
        ).length > 0 && (
          <label className="npd-restore-grade">
            Restore captured grade
            <select
              aria-label="Restore captured grade"
              value=""
              disabled={disabled}
              onChange={e => {
                if (e.target.value) onRestore(e.target.value);
              }}
            >
              <option value="">Choose grade</option>
              {grades
                .filter(
                  g =>
                    String(g.ParentID) === '0' &&
                    !lines.some(line => line.Kind === 'Raw' && line.GradePath === '0/' + g.ID)
                )
                .map(g => (
                  <option key={String(g.ID)} value={'0/' + g.ID}>
                    {String(g.Grade)}
                  </option>
                ))}
            </select>
          </label>
        )}
      <div className="table-scroll">
        <table
          className={'npd-recipe-table' + (finalProcess ? ' npd-final-process' : '') + (priced ? '' : ' npd-unpriced')}
          aria-label={finalProcess ? 'Final process ingredients' : 'Recipe ingredients'}
        >
          <colgroup>
            {[
              'number',
              'code',
              'name',
              'grade',
              'origin',
              'ratio',
              'loss',
              'buffer',
              'quantity',
              'source',
              'vendor',
              'vnd',
              'usd',
              'note',
              ...(editsRecipe ? ['action'] : [])
            ].map(name => (
              <col key={name} className={'npd-col-' + name} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {[
                'No.',
                'Code',
                'Ingredient',
                'Grade/ type/ nature',
                'Origin',
                'Ratio (%)',
                'Ingredient Loss (%)',
                'Buffer Ratio (%)',
                'Total Qty (KG)',
                '#',
                'Vendor',
                'Price (VND/KG)',
                'Price (USD/KG)',
                'Note'
              ].map(name => (
                <th key={name} scope="col" title={name === '#' ? 'Price source' : undefined}>
                  {name}
                </th>
              ))}
              {editsRecipe && (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, position) => {
              if (row.kind === 'output') {
                const usd = row.usdPerKg,
                  label = 'final line ' + (position + 1);
                return (
                  <tr key={'output-' + row.gradePath} className="npd-raw-row npd-output-row">
                    <td className="npd-line-number">{position + 1}</td>
                    <td className="npd-ingredient-code" title={row.gradePath}>
                      {row.gradePath}
                    </td>
                    <td title={'Output of Level ' + row.fromLevel}>
                      {row.name}
                      <span className="npd-output-level">{' \u00b7 Level ' + row.fromLevel + ' output'}</span>
                    </td>
                    <td className="npd-grade-name">{gradeName(row.gradePath)}</td>
                    <td>NA</td>
                    <td className="npd-numeric" aria-label={'Ratio ' + label}>
                      {number(row.ratio)}
                    </td>
                    <td className="npd-numeric" aria-label={'Loss ' + label}>
                      {number(row.loss)}
                    </td>
                    <td className="npd-numeric" aria-label={'Buffer ratio ' + label}>
                      {number(row.buffer)}
                    </td>
                    <td className="npd-numeric">{number((row.buffer / 100) * estimatedMT * 1000, 3)}</td>
                    <td>{'\u2014'}</td>
                    <td>{'\u2014'}</td>
                    <td
                      className="npd-numeric"
                      aria-label={'Price (VND/KG) ' + label}
                      title="Rolled-up cost of the earlier levels per kg of this output, including their losses"
                    >
                      {usd == null || rate == null ? '\u2014' : number(usd * rate)}
                    </td>
                    <td
                      className="npd-numeric"
                      aria-label={'Price (USD/KG) ' + label}
                      title="Rolled-up cost of the earlier levels per kg of this output, including their losses"
                    >
                      {number(usd)}
                    </td>
                    <td />
                    {editsRecipe && <td />}
                  </tr>
                );
              }
              const index = row.index,
                line = lines[index],
                share = 'ratio' in row ? row : null;
              const calc = calculation?.Lines[index],
                raw = line.Kind === 'Raw',
                grade = grades.find(g => '0/' + g.ID === line.GradePath),
                ingredient = lookups.ingredients.find(i => i.ID === line.IngredientID),
                buffer = lineBuffer(line),
                calculated = Number(line.RatioPct) / (1 - Number(line.LossPct) / 100),
                manualBuffer = line.BufferRatioPct != null && line.BufferRatioPct !== '',
                direct = directPriceValues(line, exchangeRate),
                manual = raw || line.PriceMode === 'Direct' || direct != null,
                quoted = manual ? undefined : calc?.Price,
                priceMaster = manual ? undefined : (quoted ?? calc?.SelectedPrice),
                multiple = (calc?.Candidates?.length ?? 0) > 1;
              const usd = direct?.USDPerKg ?? (manual && !raw ? undefined : (calc?.USDPerKg ?? quoted?.USDPerKg)),
                vnd = direct?.VNDPerKg ?? (manual && !raw ? undefined : (calc?.VNDPerKg ?? quoted?.VNDPerKg));
              function directPrice(currency: 'VND' | 'USD', value: string) {
                onChange(index, {
                  PriceID: null,
                  PriceMode: 'Direct',
                  DirectPricePerKg: value === '' ? null : value,
                  DirectPriceCurrency: value === '' ? null : currency
                });
              }
              return (
                <tr key={index} className={raw ? 'npd-raw-row' : 'npd-seasoning-row'}>
                  <td className="npd-line-number">{position + 1}</td>
                  <td
                    className="npd-ingredient-code"
                    title={raw ? (line.GradePath ?? '') : text(ingredient?.InternalCode)}
                  >
                    {raw ? line.GradePath : text(ingredient?.InternalCode)}
                  </td>
                  <td>
                    {raw ? (
                      <span title={String(grade?.Grade || line.GradePath)}>
                        {String(grade?.Grade || line.GradePath)}
                      </span>
                    ) : !editsRecipe ? (
                      <output aria-label={'Ingredient line ' + (index + 1)} title={text(ingredientLabel(ingredient))}>
                        {text(ingredientLabel(ingredient))}
                      </output>
                    ) : (
                      <span className="master-lookup-control">
                        <select
                          aria-label={'Ingredient line ' + (index + 1)}
                          title={text(ingredientLabel(ingredient))}
                          value={line.IngredientID ?? ''}
                          disabled={disabled}
                          onChange={e =>
                            onChange(index, {
                              IngredientID: Number(e.target.value) || null,
                              PriceID: null,
                              PriceMode: 'Auto',
                              DirectPricePerKg: null,
                              DirectPriceCurrency: null,
                              DirectVendorID: null
                            })
                          }
                        >
                          <option value="">Choose ingredient</option>
                          <IngredientChoices rows={lookups.ingredients} />
                        </select>
                        {canWrite && canEditIngredients && (
                          <IconButton
                            className="add-master-button npd-master-button"
                            icon={ingredient ? 'edit' : 'package'}
                            label={(ingredient ? 'Edit ' : 'Add new ') + 'ingredient line ' + (index + 1)}
                            disabled={disabled}
                            onClick={() => onMaster('ingredients', index, ingredient)}
                          />
                        )}
                      </span>
                    )}
                  </td>
                  <td
                    className="npd-grade-name"
                    title={
                      raw ? String(grade?.Grade || line.GradePath) : text(calc?.GradeNature ?? ingredient?.GradeNature)
                    }
                  >
                    {raw ? String(grade?.Grade || line.GradePath) : text(calc?.GradeNature ?? ingredient?.GradeNature)}
                  </td>
                  <td title={raw ? 'NA' : text(calc?.Origin ?? ingredient?.Origin)}>
                    {raw ? 'NA' : text(calc?.Origin ?? ingredient?.Origin)}
                  </td>
                  {share ? (
                    <>
                      <td className="npd-numeric" aria-label={'Ratio final line ' + (position + 1)}>
                        {number(share.ratio)}
                      </td>
                      <td className="npd-numeric" aria-label={'Loss final line ' + (position + 1)}>
                        {number(share.loss)}
                      </td>
                      <td className="npd-numeric" aria-label={'Buffer ratio final line ' + (position + 1)}>
                        {number(share.buffer)}
                      </td>
                      <td className="npd-numeric">{number((share.buffer / 100) * estimatedMT * 1000, 3)}</td>
                    </>
                  ) : (
                    <>
                      <td className="npd-numeric">
                        <RecipeNumberInput
                          label={'Ratio line ' + (index + 1)}
                          max={100}
                          value={line.RatioPct}
                          disabled={disabled || derived}
                          displayOnly={derived}
                          onChange={value => onChange(index, {RatioPct: value, PriceID: null})}
                        />
                      </td>
                      <td className="npd-numeric">
                        {derived ? (
                          <RecipeNumberInput
                            label={'Loss line ' + (index + 1)}
                            value={line.LossPct}
                            disabled
                            displayOnly
                            onChange={() => undefined}
                          />
                        ) : raw ? (
                          '\u2014'
                        ) : (
                          <RecipeNumberInput
                            label={'Loss line ' + (index + 1)}
                            max={99.999999}
                            value={line.LossPct}
                            disabled={disabled}
                            onChange={value => onChange(index, {LossPct: value, PriceID: null})}
                          />
                        )}
                      </td>
                      {derived ? (
                        <td
                          className={'npd-numeric' + (manualBuffer ? ' npd-buffer-manual' : '')}
                          title={
                            manualBuffer
                              ? 'Manual buffer. Calculated: ' + number(calc?.CalculatedBufferRatio ?? calculated, 6)
                              : undefined
                          }
                        >
                          <span className="npd-buffer-input">
                            <RecipeNumberInput
                              label={'Buffer ratio line ' + (index + 1)}
                              value={
                                manualBuffer
                                  ? String(line.BufferRatioPct)
                                  : String(calc?.CalculatedBufferRatio ?? calculated)
                              }
                              disabled={disabled}
                              displayOnly={!canWrite || locked}
                              onChange={value =>
                                onChange(index, {BufferRatioPct: value === '' ? null : value, PriceID: null})
                              }
                            />
                            {manualBuffer && canWrite && !locked && (
                              <IconButton
                                icon="refresh"
                                label={'Reset buffer line ' + (index + 1)}
                                disabled={disabled}
                                onClick={() => onChange(index, {BufferRatioPct: null, PriceID: null})}
                              />
                            )}
                          </span>
                        </td>
                      ) : (
                        <td className="npd-numeric" title={String(calc?.BufferRatio ?? buffer)}>
                          {number(calc?.BufferRatio ?? buffer)}
                        </td>
                      )}
                      <td
                        className="npd-numeric"
                        title={String(Number(calc?.TotalQtyMT ?? (buffer / 100) * estimatedMT) * 1000)}
                      >
                        {number(Number(calc?.TotalQtyMT ?? (buffer / 100) * estimatedMT) * 1000, 3)}
                      </td>
                    </>
                  )}
                  <td>
                    {raw ? (
                      '\u2014'
                    ) : (
                      <span className="master-lookup-control npd-price-source">
                        <select
                          aria-label={'Price line ' + (index + 1)}
                          title={
                            calc?.PriceIssue ??
                            (manual
                              ? 'Direct price'
                              : priceMaster
                                ? 'Price #' + priceMaster.ID
                                : 'Auto applicable tier')
                          }
                          value={manual ? 'direct' : (line.PriceID ?? '')}
                          disabled={disabled}
                          onChange={e =>
                            e.target.value === 'direct'
                              ? onChange(index, {
                                  PriceID: null,
                                  PriceMode: 'Direct',
                                  DirectPricePerKg: null,
                                  DirectPriceCurrency: null
                                })
                              : selectPrice(index, Number(e.target.value) || null)
                          }
                        >
                          <option value="direct">Direct</option>
                          <option value="">Auto{quoted ? ' #' + quoted.ID : ''}</option>
                          {line.PriceID && !calc?.Candidates?.some(p => p.ID === line.PriceID) && (
                            <option value={line.PriceID}>#{line.PriceID}</option>
                          )}
                          {calc?.Candidates?.map(p => (
                            <option key={p.ID} value={p.ID}>
                              #{p.ID}
                            </option>
                          ))}
                        </select>
                        {/* A read-only recipe, such as the Sales review, has no master buttons. */}
                        {multiple && (canWrite || canEditPrices) ? (
                          <IconButton
                            icon="calculator"
                            label={'View matching prices line ' + (index + 1)}
                            disabled={busy}
                            onClick={() => setPriceList(index)}
                          />
                        ) : (
                          canWrite &&
                          canEditPrices && (
                            <IconButton
                              className="add-master-button npd-master-button"
                              icon={priceMaster ? 'edit' : 'package'}
                              label={(priceMaster ? 'Edit ' : 'Add new ') + 'ingredient price line ' + (index + 1)}
                              disabled={disabled || !line.IngredientID}
                              onClick={() => onMaster('ingredient-prices', index, priceMaster)}
                            />
                          )
                        )}
                      </span>
                    )}
                  </td>
                  <td>
                    {raw && !nutPrices ? (
                      '\u2014'
                    ) : manual && ingredient?.SupplierID ? (
                      <span title="From Ingredients Master. Change it there.">{text(ingredient.SupplierName)}</span>
                    ) : manual ? (
                      <span className="master-lookup-control">
                        <select
                          aria-label={'Vendor line ' + (index + 1)}
                          title={text(lookups.vendors.find(v => v.ID === line.DirectVendorID)?.VendorName)}
                          value={line.DirectVendorID ?? ''}
                          disabled={disabled || (!raw && !line.IngredientID)}
                          onChange={e => onChange(index, {DirectVendorID: Number(e.target.value) || null})}
                        >
                          <option value="">No vendor</option>
                          {lookups.vendors.map(v => (
                            <option key={String(v.ID)} value={String(v.ID)}>
                              {text(v.VendorName)}
                            </option>
                          ))}
                        </select>
                        {canWrite && canEditVendors && (
                          <AddMasterButton
                            entity="vendors"
                            selectedValue={line.DirectVendorID}
                            disabled={disabled}
                            onClick={() => onAddVendor(index)}
                            onEdited={onVendorEdited}
                          />
                        )}
                      </span>
                    ) : (
                      <span title={text(priceMaster?.VendorName)}>{text(priceMaster?.VendorName)}</span>
                    )}
                  </td>
                  {raw && !nutPrices ? (
                    <>
                      <td className="npd-numeric">{'\u2014'}</td>
                      <td className="npd-numeric">{'\u2014'}</td>
                    </>
                  ) : (
                    <>
                      <td className="npd-numeric">
                        <RecipeNumberInput
                          label={'Price (VND/KG) line ' + (index + 1)}
                          displayOnly={!canWrite || (!raw && !manual)}
                          placeholder={raw ? '0.00' : undefined}
                          value={String(
                            line.DirectPriceCurrency === 'VND' ? (line.DirectPricePerKg ?? '') : (vnd ?? '')
                          )}
                          disabled={disabled || (!raw && (!line.IngredientID || !manual))}
                          onChange={value => directPrice('VND', value)}
                        />
                      </td>
                      <td className="npd-numeric">
                        <RecipeNumberInput
                          label={'Price (USD/KG) line ' + (index + 1)}
                          displayOnly={!canWrite || (!raw && !manual)}
                          placeholder={raw ? '0.00' : undefined}
                          value={String(
                            line.DirectPriceCurrency === 'USD' ? (line.DirectPricePerKg ?? '') : (usd ?? '')
                          )}
                          disabled={disabled || (!raw && (!line.IngredientID || !manual))}
                          onChange={value => directPrice('USD', value)}
                        />
                      </td>
                    </>
                  )}
                  <td>
                    <input
                      aria-label={'Note line ' + (index + 1)}
                      maxLength={2000}
                      title={line.Note ?? ''}
                      value={line.Note ?? ''}
                      disabled={disabled}
                      onChange={e => onChange(index, {Note: e.target.value})}
                    />
                  </td>
                  {editsRecipe && (
                    <td>
                      <IconButton
                        icon="close"
                        label={
                          raw
                            ? 'Remove grade ' + String(grade?.Grade || line.GradePath)
                            : 'Remove ingredient line ' + (index + 1)
                        }
                        disabled={busy || (raw && lines.filter(l => l.Kind === 'Raw').length === 1)}
                        onClick={() => onRemove(index)}
                      />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={5} scope="row">
                Total ratio
              </th>
              <td
                className={'npd-numeric ' + (Math.abs(total - 100) < 0.0000001 ? '' : 'npd-ratio-unbalanced')}
                aria-label="Total ratio"
              >
                {number(total)}%
              </td>
              <td />
              <td className="npd-numeric" aria-label="Total Buffer Ratio">
                {number(totalBuffer)}%
              </td>
              <td colSpan={(priced ? 6 : 1) + Number(editsRecipe)} />
            </tr>
          </tfoot>
        </table>
      </div>
      {canWrite && !derived && (
        <div className="npd-table-actions">
          <button disabled={busy} onClick={onAdd}>
            <span aria-hidden="true">+ </span>Add seasoning ingredient
          </button>
        </div>
      )}
      {priceList != null && (
        <PriceList
          quotes={calculation?.Lines[priceList]?.Candidates ?? []}
          selected={calculation?.Lines[priceList]?.Price?.ID}
          disabled={disabled}
          onSelect={id => {
            selectPrice(priceList, id);
            setPriceList(null);
          }}
          onClose={() => setPriceList(null)}
          onAdd={
            canEditPrices
              ? () => {
                  onMaster('ingredient-prices', priceList);
                  setPriceList(null);
                }
              : undefined
          }
          onEdit={
            canEditPrices
              ? quote => {
                  onMaster('ingredient-prices', priceList, quote);
                  setPriceList(null);
                }
              : undefined
          }
        />
      )}
    </section>
  );
}
