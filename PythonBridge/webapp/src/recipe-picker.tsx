import {useEffect, useState} from 'react';
import {call, text} from './api';
import {IconButton} from './icons';
import {Modal, Notification, SaveHint} from './ui';
import {newId} from './id';
import {ingredientLabel, npd, recipeNo, recipeNoDigits, type NPDLookups, type RecipeLine} from './npd-model';
import {detailsFromFlat, type NutRecipe, type RecipeDetails} from './recipe-levels';

type Source = {
  ID: number;
  ApprovalStatus?: string;
  SheetNumber: string;
  RecipeCategory: string | null;
  NPDDescription: string | null;
  Grades: {GradePath: string; Description: string}[];
  Lines: RecipeLine[];
  RecipeDetails?: RecipeDetails | null;
};

function useSources(search: string, itemID?: number) {
  const [rows, setRows] = useState<Source[]>([]),
    [total, setTotal] = useState(0),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      call<{rows: Source[]; total: number}>(
        '/api/npd/sheets/sources?' + new URLSearchParams({search, ...(itemID ? {item_id: String(itemID)} : {})})
      )
        .then(data => {
          if (!active) return;
          setRows(data.rows);
          setTotal(data.total);
          setError('');
        })
        .catch(e => active && setError((e as Error).message))
        .finally(() => active && setLoading(false));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search, itemID]);
  return {rows, total, loading, error};
}

function Search({label, value, onChange}: {label: string; value: string; onChange: (value: string) => void}) {
  return (
    <label>
      Search
      <input
        aria-label={label}
        placeholder="Code, description or status"
        maxLength={200}
        value={value}
        onChange={e => onChange(e.target.value)}
      />
    </label>
  );
}

function More({shown, total}: {shown: number; total: number}) {
  return total > shown ? (
    <p>
      Showing {shown} of {total} recipes. Search to narrow the list.
    </p>
  ) : null;
}

/** Recipe Codes whose nut types fit the request item. With onCreate it starts a new Recipe Sheet, which may also get a new code. */
export function ReuseRecipePicker({
  itemID,
  product,
  replaces = false,
  pending = false,
  onClose,
  onPick,
  onCreate
}: {
  itemID: number;
  product: string;
  /** The item already has a draft recipe, which the reused one replaces. */
  replaces?: boolean;
  /** The sheet is waiting for approval; another recipe needs prices and a new submission. */
  pending?: boolean;
  onClose: () => void;
  onPick: (id: number) => Promise<void>;
  onCreate?: () => Promise<void>;
}) {
  // On an existing sheet (replaces), onCreate starts a blank recipe instead of a new sheet.
  const newSheet = !!onCreate && !replaces,
    title = newSheet ? 'New Recipe Sheet' : 'Select Recipe Code';
  const [search, setSearch] = useState(''),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState('');
  const {rows, total, loading, error} = useSources(search, itemID);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFailed('');
    try {
      await action();
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal label={title} className="dialog npd-dialog recipe-picker" onClose={() => !busy && onClose()}>
      <header>
        <h2>{newSheet ? title + ' for ' + product : title}</h2>
        <IconButton icon="close" label={'Close ' + title} disabled={busy} onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={failed || error} error />
        {onCreate && (
          <section className="recipe-picker-new">
            <div>
              <h3>New Recipe Code</h3>
              <p>
                {replaces
                  ? 'Start a blank recipe for the nuts of this product. Its ingredients and prices are removed. It gets a new number when you save it with a new NPD Description.'
                  : 'Enter a new recipe for the nuts of this product.'}
              </p>
            </div>
            <button className="primary" disabled={busy} onClick={() => void run(onCreate)}>
              Create new Recipe Code
            </button>
          </section>
        )}
        {onCreate && <h3>Existing Recipe Code</h3>}
        <p>
          Recipe Codes with the same nuts as {product}. You complete the prices. A code that is not approved yet must be
          approved before this Recipe Sheet can be submitted.{replaces && ' It replaces the recipe now on this item.'}
          {pending && ' The sheet goes back to Draft, so its PIC can complete the prices and submit it again.'}
        </p>
        <Search label="Search Recipe Codes" value={search} onChange={setSearch} />
        <div className="table-wrap">
          <table aria-label="Reusable Recipe Codes">
            <thead>
              <tr>
                <th>Recipe Code</th>
                <th>Category</th>
                <th>NPD Description</th>
                <th>Nuts</th>
                <th>Approval</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.ID}>
                  <td>{row.SheetNumber}</td>
                  <td>{text(row.RecipeCategory)}</td>
                  <td>{text(row.NPDDescription)}</td>
                  <td>
                    {row.Grades.filter(g => row.Lines.some(l => l.Kind === 'Raw' && l.GradePath === g.GradePath))
                      .map(g => g.Description)
                      .join(', ')}
                  </td>
                  <td>{text(row.ApprovalStatus)}</td>
                  <td>
                    <button
                      className="primary"
                      disabled={busy}
                      aria-label={'Select ' + row.SheetNumber}
                      onClick={() => void run(() => onPick(row.ID))}
                    >
                      Select
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !rows.length && <p className="npd-empty">No Recipe Code has the same nuts.</p>}
        </div>
        <More shown={rows.length} total={total} />
      </div>
    </Modal>
  );
}

/** Copies one nut's levels (ingredients, ratios and losses) to another nut. The nut itself does not change. */
export function CopyNutPicker({
  nut,
  grade,
  others,
  lookups,
  onClose,
  onCopy
}: {
  nut: NutRecipe;
  grade: string;
  /** The other nuts of the recipe being edited. */
  others: {name: string; nut: NutRecipe}[];
  lookups: NPDLookups;
  onClose: () => void;
  onCopy: (levels: NutRecipe['Levels']) => void;
}) {
  const [search, setSearch] = useState('');
  const {rows, total, loading, error} = useSources(search);
  const options = [
    ...others.map(o => ({key: o.nut.GradePath, code: 'This recipe', description: '', name: o.name, nut: o.nut})),
    ...rows
      .flatMap(row =>
        (row.RecipeDetails ?? detailsFromFlat(row.Lines)).Nuts.map(source => ({
          key: row.ID + ':' + source.GradePath,
          code: row.SheetNumber,
          description: text(row.NPDDescription),
          name: row.Grades.find(g => g.GradePath === source.GradePath)?.Description ?? source.GradePath,
          nut: source
        }))
      )
      // The same nut first, otherwise the server's order.
      .sort((a, b) => Number(b.name === grade) - Number(a.name === grade))
  ];
  const summary = (source: NutRecipe) =>
    source.Levels.flatMap(l => l.Ingredients)
      .filter(i => i.IngredientID)
      .map(
        i =>
          text(ingredientLabel(lookups.ingredients.find(r => r.ID === i.IngredientID))) + ' ' + Number(i.RatioPct) + '%'
      )
      .join(', ') || 'No ingredients';
  return (
    <Modal label="Copy nut recipe" className="dialog npd-dialog recipe-picker" onClose={onClose}>
      <header>
        <h2>Copy recipe to {grade}</h2>
        <IconButton icon="close" label="Close Copy nut recipe" onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={error} error />
        <p>
          Copies all levels with their ingredients, ratios and losses. {grade} and its share of the blend stay as they
          are.{nut.Levels.some(l => l.Ingredients.length) && ' The ingredients now on this nut are replaced.'}
        </p>
        <Search label="Search recipes to copy" value={search} onChange={setSearch} />
        <div className="table-wrap">
          <table aria-label="Recipes to copy">
            <thead>
              <tr>
                <th>Recipe Code</th>
                <th>NPD Description</th>
                <th>Nut</th>
                <th>Ingredients</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {options.map(o => (
                <tr key={o.key}>
                  <td>{o.code}</td>
                  <td>{o.description}</td>
                  <td>{o.name}</td>
                  <td>{summary(o.nut)}</td>
                  <td>
                    <button
                      className="primary"
                      aria-label={'Copy ' + o.name + ' from ' + o.code}
                      onClick={() => onCopy(structuredClone(o.nut.Levels))}
                    >
                      Copy
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !options.length && <p className="npd-empty">No approved recipe found.</p>}
        </div>
        <More shown={rows.length} total={total} />
      </div>
    </Modal>
  );
}

/** A Recipe Code without a Recipe Request: NPD chooses the nuts. It has no prices. */
export function NewRecipeDialog({
  lookups,
  onClose,
  onCreated
}: {
  lookups: NPDLookups;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const [category, setCategory] = useState(''),
    [number, setNumber] = useState(''),
    [description, setDescription] = useState(''),
    [nuts, setNuts] = useState<number[]>([]),
    [creationKey] = useState(() => newId()),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // Only the nut base (Level 1); the recipe then fits every grade under it.
  const grades = (lookups.nutGrades ?? []).filter(g => g.ParentGradeID == null);
  const missing = !category
    ? 'Choose a Category.'
    : !description.trim()
      ? 'Enter the NPD Description.'
      : nuts.length
        ? ''
        : 'Add at least one nut.';
  async function create() {
    setBusy(true);
    setError('');
    try {
      const saved = await npd.save('sheets', {
        CreationKey: creationKey,
        RecipeCategoryID: Number(category),
        NPDDescription: description.trim(),
        ...(Number(number) ? {RecipeNo: Number(number)} : {}),
        RawGradeIDs: nuts
      });
      onCreated(saved.row.ID);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal
      label="New Recipe Code"
      className="dialog npd-dialog recipe-new"
      dirty={!!(category || number || description || nuts.length)}
      onClose={() => !busy && onClose()}
    >
      <header>
        <h2>New Recipe Code</h2>
        <IconButton icon="close" label="Close New Recipe Code" disabled={busy} onClick={onClose} />
      </header>
      <div className="npd-body">
        <Notification value={error} error />
        <p>Created without a Recipe Request. Submit it for approval, and select it in a Recipe Sheet to add prices.</p>
        <label>
          Category *
          <select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)}>
            <option value="">Choose category</option>
            {(lookups.recipeCategories ?? [])
              .filter(c => c.Status === 'Active')
              .map(c => (
                <option key={c.ID} value={c.ID}>
                  {c.CategoryCode + ' · ' + c.CategoryName}
                </option>
              ))}
          </select>
        </label>
        <label>
          Recipe No.
          <input
            aria-label="Recipe No."
            inputMode="numeric"
            maxLength={4}
            placeholder="Auto"
            value={number}
            onChange={e => setNumber(recipeNoDigits(e.target.value))}
            onBlur={() => setNumber(n => (Number(n) ? recipeNo(Number(n)) : ''))}
          />
          <small>Leave empty for the next number of the Category.</small>
        </label>
        <label>
          NPD Description *
          <input
            aria-label="NPD Description"
            maxLength={300}
            list="npd-new-recipe-descriptions"
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
          <datalist id="npd-new-recipe-descriptions">
            {(lookups.recipes ?? [])
              .filter(r => String(r.CategoryID) === category)
              .map(r => (
                <option key={r.Description} value={r.Description} />
              ))}
          </datalist>
          <small>An existing description adds a new version of that recipe.</small>
        </label>
        <label>
          Nuts *
          <select
            aria-label="Add nut"
            value=""
            onChange={e => {
              const id = Number(e.target.value);
              if (id) setNuts(list => [...list, id]);
            }}
          >
            <option value="">Add nut</option>
            {grades
              .filter(g => !nuts.includes(g.ID))
              .map(g => (
                <option key={g.ID} value={g.ID}>
                  {g.Name}
                </option>
              ))}
          </select>
        </label>
        <ul className="recipe-new-nuts" aria-label="Chosen nuts">
          {nuts.map(id => {
            const name = grades.find(g => g.ID === id)?.Name ?? '#' + id;
            return (
              <li key={id}>
                {name}
                <IconButton
                  icon="close"
                  label={'Remove ' + name}
                  onClick={() => setNuts(list => list.filter(n => n !== id))}
                />
              </li>
            );
          })}
        </ul>
      </div>
      <footer>
        <div className="npd-actions">
          <SaveHint reason={busy ? '' : missing} />
          <button className="primary" disabled={busy || !!missing} onClick={() => void create()}>
            Create Recipe Code
          </button>
        </div>
      </footer>
    </Modal>
  );
}
