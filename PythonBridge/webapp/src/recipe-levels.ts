import {quantity, add, multiply, divide, type Fraction} from './packaging-summary-model';
import type {RecipeLine} from './npd-model';
import type {Row} from './api';
// LossPct/BaseLossPct: null or absent follows the level Loss; a value is a manual line override.
export type LevelIngredient = {IngredientID: number | null; RatioPct: string; LossPct?: string | null};
export type RecipeLevel = {
  ProcessName: string;
  ProcessTypeID?: number | null;
  LossPct?: string;
  BaseLossPct?: string | null;
  OutputName: string;
  BaseRatioPct: string;
  Ingredients: LevelIngredient[];
};
export const lineLoss = (level: RecipeLevel, value?: string | null) =>
  value == null || value === '' ? (level.LossPct ?? '0') : value;
export type DefaultRecipe = {
  ID: number;
  ProcessTypeID: number;
  RawGradeID?: number | null;
  GradeName?: string;
  RowVersion: string;
  SavedAt?: string;
  SavedBy?: string;
  Items: {IngredientID: number; RatioPct: string}[];
};
export const emptyLevel = (): RecipeLevel => ({
  ProcessName: '',
  ProcessTypeID: null,
  LossPct: '0',
  OutputName: '',
  BaseRatioPct: '100',
  Ingredients: []
});
export type NutRecipe = {GradePath: string; BlendRatioPct: string; Levels: RecipeLevel[]};
export type RecipeDetails = {Version: 1; Nuts: NutRecipe[]};
const q = (value: unknown) => quantity(value, true) ?? {n: 0n, d: 1n};
const hundred = q('100');
export function rounded(value: Fraction, places = 6) {
  const scale = 10n ** BigInt(places),
    n = ((value.n * scale * 2n) / value.d + 1n) / 2n;
  return String(n / scale) + (places ? '.' + String(n % scale).padStart(places, '0') : '');
}
/** Level Loss default: the exact nut grade row, then its All grades row, then the Process Type's own Loss %, then 0. */
export function defaultLevelLoss(
  defaults: Row[] | undefined,
  rawGradeID: unknown,
  processTypeID: number | null,
  processTypes?: Row[]
) {
  if (!processTypeID) return '0';
  const rows = (defaults ?? []).filter(r => Number(r.ProcessTypeID) === processTypeID);
  const match =
    rows.find(r => rawGradeID != null && Number(r.RawGradeID) === Number(rawGradeID)) ??
    rows.find(r => r.RawGradeID == null);
  if (match) return String(match.LossPct);
  const own = processTypes?.find(t => Number(t.ID) === processTypeID)?.LossPct;
  return own == null || own === '' ? '0' : String(own);
}
/** Active ingredient lines of a Process Type's Default Recipe; line 1 takes the remaining share. */
export function defaultRecipeLevel(
  level: RecipeLevel,
  recipe: DefaultRecipe,
  activeIngredient: (id: number) => boolean
): RecipeLevel {
  const items = recipe.Items.filter(i => activeIngredient(i.IngredientID));
  const total = items.reduce((sum, row) => add(sum, q(row.RatioPct)), q(0));
  return {
    ...level,
    BaseRatioPct: rounded(add(hundred, {n: -total.n, d: total.d})),
    Ingredients: items.map(i => ({IngredientID: i.IngredientID, RatioPct: String(i.RatioPct)}))
  };
}
/** The Default Recipe for a Process Type: the nut's exact grade first, otherwise All grades. */
export function defaultRecipeFor(
  recipes: DefaultRecipe[] | undefined,
  processTypeID: number | null | undefined,
  rawGradeID: unknown
) {
  if (!processTypeID) return undefined;
  const usable = (recipes ?? []).filter(r => r.ProcessTypeID === processTypeID && r.Items.length > 0);
  return (
    usable.find(r => r.RawGradeID != null && rawGradeID != null && Number(r.RawGradeID) === Number(rawGradeID)) ??
    usable.find(r => r.RawGradeID == null)
  );
}
/** Line 1 (nut or previous output) absorbs every ingredient change so the level totals 100%. */
export function balancedLevel(level: RecipeLevel): RecipeLevel {
  const total = level.Ingredients.reduce((sum, row) => add(sum, q(row.RatioPct || '0')), q(0)),
    rest = add(hundred, {n: -total.n, d: total.d});
  return {...level, BaseRatioPct: rest.n < 0n ? '0' : rounded(rest)};
}
/** True when the level's ingredient lines already equal the Default Recipe. */
export function sameAsDefault(level: RecipeLevel, recipe: DefaultRecipe) {
  const mine = level.Ingredients.filter(i => i.IngredientID)
    .map(i => i.IngredientID + ':' + Number(i.RatioPct))
    .sort()
    .join('|');
  return (
    mine ===
    recipe.Items.map(i => i.IngredientID + ':' + Number(i.RatioPct))
      .sort()
      .join('|')
  );
}
export function levelTotal(level: RecipeLevel) {
  return rounded(level.Ingredients.reduce((sum, row) => add(sum, q(row.RatioPct)), q(level.BaseRatioPct)));
}
export function detailsFromFlat(lines: RecipeLine[]): RecipeDetails {
  const raw = lines.filter(r => r.Kind === 'Raw'),
    total = raw.reduce((sum, row) => add(sum, q(row.RatioPct)), q(0));
  return {
    Version: 1,
    Nuts: raw.map(row => ({
      GradePath: row.GradePath!,
      BlendRatioPct: rounded(
        total.n ? multiply(divide(q(row.RatioPct), total), hundred) : divide(hundred, q(raw.length))
      ),
      Levels: [
        {
          ...emptyLevel(),
          BaseRatioPct: rounded(total),
          Ingredients: lines
            .filter(r => r.Kind === 'Seasoning')
            .map(r => ({IngredientID: r.IngredientID, RatioPct: r.RatioPct}))
        }
      ]
    }))
  };
}
// Mirrors core/recipe_levels.flatten: each line entering a level is divided by its own yield (its override
// or the level Loss). Line 1 carries earlier-level output, so that material compounds through Line 1 of
// every later level. Full-view line loss is derived; a manual BufferRatioPct stays user-owned.
export function flattenDetails(details: RecipeDetails, pricing: RecipeLine[]): RecipeLine[] {
  const exact = new Map<string, {ratio: Fraction; buffer: Fraction; line: RecipeLine}>();
  const base = (kind: 'Raw' | 'Seasoning', path: string | null, id: number | null): RecipeLine => ({
    Kind: kind,
    GradePath: path,
    IngredientID: id,
    RatioPct: '0',
    LossPct: '0',
    PriceID: null,
    PriceMode: 'Auto'
  });
  const insert = (key: string, ratio: Fraction, factor: Fraction, line: RecipeLine) => {
    const old = exact.get(key);
    exact.set(key, {
      line: old?.line ?? line,
      ratio: add(old?.ratio ?? q(0), ratio),
      buffer: add(old?.buffer ?? q(0), multiply(ratio, factor))
    });
  };
  for (const nut of details.Nuts) {
    let carry = divide(q(nut.BlendRatioPct), hundred),
      factor = q(1);
    for (let index = nut.Levels.length - 1; index >= 0; index--) {
      const level = nut.Levels[index];
      const yieldOf = (value?: string | null) => {
        const loss = q(lineLoss(level, value));
        return divide({n: 100n * loss.d - loss.n, d: loss.d}, hundred);
      };
      level.Ingredients.forEach((row, i) =>
        insert(
          row.IngredientID ? 'I:' + row.IngredientID : 'Missing:' + nut.GradePath + ':' + index + ':' + i,
          multiply(carry, q(row.RatioPct)),
          divide(factor, yieldOf(row.LossPct)),
          base('Seasoning', null, row.IngredientID)
        )
      );
      carry = multiply(carry, divide(q(level.BaseRatioPct), hundred));
      factor = divide(factor, yieldOf(level.BaseLossPct));
    }
    insert('R:' + nut.GradePath, multiply(carry, hundred), factor, base('Raw', nut.GradePath, null));
  }
  const keys = [...exact.keys()].sort((a, b) => {
    const x = exact.get(a)!.line,
      y = exact.get(b)!.line;
    if (x.Kind !== y.Kind) return x.Kind === 'Raw' ? -1 : 1;
    if (x.Kind === 'Raw')
      return (
        details.Nuts.findIndex(n => n.GradePath === x.GradePath) -
        details.Nuts.findIndex(n => n.GradePath === y.GradePath)
      );
    return String(x.IngredientID ?? a).localeCompare(String(y.IngredientID ?? b), 'en', {numeric: false});
  });
  const rows = keys.map(key => {
    const value = exact.get(key)!;
    const old = pricing.find(
      r =>
        r.Kind === value.line.Kind &&
        (r.Kind === 'Raw' ? r.GradePath === value.line.GradePath : r.IngredientID === value.line.IngredientID)
    );
    const loss = value.buffer.n
      ? rounded(
          multiply(
            divide(
              {n: value.buffer.n * value.ratio.d - value.ratio.n * value.buffer.d, d: value.buffer.n * value.ratio.d},
              q(1)
            ),
            hundred
          )
        )
      : '0.000000';
    return {
      ...old,
      ...value.line,
      ...(old ? {...old} : {}),
      RatioPct: rounded(value.ratio),
      LossPct: Number(loss) >= 100 ? '99.999999' : loss
    };
  });
  const total = [...exact.values()].reduce((sum, row) => add(sum, row.ratio), q(0));
  if (total.n === 100n * total.d && rows.length) {
    let largest = 0;
    keys.forEach((key, index) => {
      const a = exact.get(key)!.ratio,
        b = exact.get(keys[largest])!.ratio;
      if (a.n * b.d > b.n * a.d) largest = index;
    });
    const units = rows.map(row => BigInt(row.RatioPct.replace('.', ''))),
      delta = 100000000n - units.reduce((a, b) => a + b, 0n),
      n = units[largest] + delta;
    rows[largest].RatioPct = String(n / 1000000n) + '.' + String(n % 1000000n).padStart(6, '0');
  }
  return rows;
}

/** A Final Process row: either a Full view line shown with its final-level share, or a nut's
 * previous-level output (display-only, priced at the rolled-up cost of its earlier levels). */
export type FinalProcessRow =
  | {kind: 'line'; index: number; ratio: number; loss: number; buffer: number}
  | {
      kind: 'output';
      gradePath: string;
      name: string;
      fromLevel: number;
      ratio: number;
      loss: number;
      buffer: number;
      usdPerKg: number | null;
    };

/** What enters the last level of every nut, as % of the finished recipe (blend-weighted, so the table
 * totals 100% like Full view). Each nut contributes its raw grade (single-level nut) or its previous
 * output, plus the last level's ingredients; the same ingredient is combined across nuts. An output's
 * cost per kg rolls up its earlier levels: each input is divided by its yield, as in Full view buffers.
 * usdPerKg(i) is the USD/kg price of Full view line i (null when unknown). */
export function finalProcessRows(
  details: RecipeDetails,
  lines: RecipeLine[],
  usdPerKg: (index: number) => number | null,
  gradeName: (path: string) => string
): FinalProcessRow[] {
  const pct = (value: unknown) => Number(value || 0);
  const yieldOf = (level: RecipeLevel, value?: string | null) => 1 - Number(lineLoss(level, value)) / 100;
  const rawIndex = (path: string) => lines.findIndex(line => line.Kind === 'Raw' && line.GradePath === path);
  const ingredientIndex = (id: number) =>
    lines.findIndex(line => line.Kind === 'Seasoning' && line.IngredientID === id);
  const nuts: FinalProcessRow[] = [],
    ingredients = new Map<number, {ratio: number; buffer: number}>();
  for (const nut of details.Nuts) {
    const blend = pct(nut.BlendRatioPct) / 100,
      levels = nut.Levels,
      last = levels[levels.length - 1];
    if (!last) continue;
    const ratio = blend * pct(last.BaseRatioPct),
      baseYield = yieldOf(last, last.BaseLossPct),
      share = {ratio, loss: (1 - baseYield) * 100, buffer: baseYield > 0 ? ratio / baseYield : ratio};
    if (levels.length === 1) {
      const index = rawIndex(nut.GradePath);
      if (index >= 0) nuts.push({kind: 'line', index, ...share});
    } else {
      const previous = levels[levels.length - 2];
      let cost = usdPerKg(rawIndex(nut.GradePath));
      for (const level of levels.slice(0, -1)) {
        if (cost == null) break;
        let next = (pct(level.BaseRatioPct) / 100 / yieldOf(level, level.BaseLossPct)) * cost;
        for (const ingredient of level.Ingredients) {
          const price = ingredient.IngredientID ? usdPerKg(ingredientIndex(ingredient.IngredientID)) : null;
          if (price == null) {
            next = NaN;
            break;
          }
          next += (pct(ingredient.RatioPct) / 100 / yieldOf(level, ingredient.LossPct)) * price;
        }
        cost = Number.isFinite(next) ? next : null;
      }
      nuts.push({
        kind: 'output',
        gradePath: nut.GradePath,
        name: previous.OutputName || (previous.ProcessName + ' ' + gradeName(nut.GradePath)).trim(),
        fromLevel: levels.length - 1,
        usdPerKg: cost,
        ...share
      });
    }
    for (const ingredient of last.Ingredients) {
      if (!ingredient.IngredientID) continue;
      const ratio = blend * pct(ingredient.RatioPct),
        y = yieldOf(last, ingredient.LossPct),
        total = ingredients.get(ingredient.IngredientID) ?? {ratio: 0, buffer: 0};
      ingredients.set(ingredient.IngredientID, {
        ratio: total.ratio + ratio,
        buffer: total.buffer + (y > 0 ? ratio / y : ratio)
      });
    }
  }
  const combined: FinalProcessRow[] = [];
  for (const [id, total] of ingredients) {
    const index = ingredientIndex(id);
    if (index < 0) continue;
    combined.push({
      kind: 'line',
      index,
      ratio: total.ratio,
      buffer: total.buffer,
      loss: total.buffer ? (1 - total.ratio / total.buffer) * 100 : 0
    });
  }
  return [...nuts, ...combined];
}
