import {useState} from 'react';
import {IconButton} from './icons';
import {InfoTip, Modal} from './ui';
import {IngredientChoices, RecipeNumberInput} from './npd-ingredient-table';
import {
  balancedLevel,
  defaultLevelLoss,
  defaultRecipeFor,
  defaultRecipeLevel,
  emptyLevel,
  levelTotal,
  lineLoss,
  sameAsDefault,
  type DefaultRecipe,
  type RecipeDetails,
  type RecipeLevel
} from './recipe-levels';
import {ingredientLabel, type NPDLookups, type NPDRow} from './npd-model';
import type {Row} from './api';
import {CopyNutPicker} from './recipe-picker';
import {profileViews, RecipeIngredientProfiles, type ProfileView} from './recipe-ingredient-profiles';
import type {IngredientTab} from './ingredient-editor';
type DefaultItems = {IngredientID: number; RatioPct: string}[];
type Props = {
  value: RecipeDetails;
  grades: Row[];
  lookups: NPDLookups;
  disabled: boolean;
  /** Values as plain text, without controls. */
  displayOnly?: boolean;
  canMaster: boolean;
  /** Display access to the Ingredients Master: shows its data for the recipe's ingredients. */
  showProfiles?: boolean;
  /** Nuts NPD may add; only for a recipe without a request, whose nuts are not fixed. */
  nutGrades?: {ID: number; ParentGradeID?: number | null; Name: string}[];
  onMaster: (nut: number, level: number, ingredient: number, row?: NPDRow, tab?: IngredientTab) => void;
  onChange: (value: RecipeDetails) => void;
  onSaveDefault?: (
    processTypeID: number,
    rawGradeID: number | null,
    items: DefaultItems,
    rowVersion: string | null
  ) => Promise<void>;
};
const dash = '—';
export function RecipeDetailsView({
  value,
  grades,
  lookups,
  disabled,
  displayOnly = false,
  canMaster,
  showProfiles = false,
  nutGrades,
  onMaster,
  onChange,
  onSaveDefault
}: Props) {
  const [active, setActive] = useState(0),
    nut = value.Nuts[Math.min(active, value.Nuts.length - 1)],
    [copying, setCopying] = useState(false),
    [view, setView] = useState<'Recipe' | ProfileView>('Recipe');
  // A Default Recipe waiting for "replace existing lines?" and one waiting for "save as default?".
  const [replace, setReplace] = useState<{level: number; recipe: DefaultRecipe} | null>(null);
  // Saving defaults to the nut's exact grade; the manager can choose All grades instead.
  const [saving, setSaving] = useState<{
    level: number;
    processTypeID: number;
    rawGradeID: number | null;
    items: DefaultItems;
  } | null>(null);
  const [saveBusy, setSaveBusy] = useState(false),
    [saveError, setSaveError] = useState(''),
    [saved, setSaved] = useState('');
  const name = (path: string) => String(grades.find(g => '0/' + g.ID === path)?.Grade ?? path);
  const patchNut = (index: number, patch: Partial<typeof nut>) =>
    onChange({...value, Nuts: value.Nuts.map((n, i) => (i === index ? {...n, ...patch} : n))});
  const nutIndex = value.Nuts.indexOf(nut);
  // Any ingredient change rebalances line 1, so every level keeps totalling 100%.
  const patchLevel = (index: number, patch: Partial<RecipeLevel>) =>
    patchNut(nutIndex, {
      Levels: nut.Levels.map((l, i) =>
        i === index ? (patch.Ingredients ? balancedLevel({...l, ...patch}) : {...l, ...patch}) : l
      )
    });
  const rawGradeID = grades.find(g => '0/' + g.ID === nut.GradePath)?.RawGradeID;
  const activeIngredient = (id: number) => lookups.ingredients.some(i => i.ID === id && i.Status === 'Active');
  const processName = (id: number | null | undefined) =>
    String(lookups.processTypes?.find(t => Number(t.ID) === id)?.ProcessType ?? '');
  const defaultFor = (id: number | null | undefined) => defaultRecipeFor(lookups.defaultRecipes, id, rawGradeID);
  const gradeID = rawGradeID == null || rawGradeID === '' ? null : Number(rawGradeID);
  const savedVersion = (id: number, grade: number | null) =>
    lookups.defaultRecipes?.find(r => r.ProcessTypeID === id && (r.RawGradeID ?? null) === grade)?.RowVersion ?? null;
  // Choosing a Process Type applies its default Loss and, when one is saved, its Default Recipe:
  // straight away on an empty level, after confirmation when the level already has ingredient lines.
  const chooseProcess = (index: number, id: number | null) => {
    const level = {
      ...nut.Levels[index],
      ProcessTypeID: id,
      ProcessName: processName(id),
      LossPct: defaultLevelLoss(lookups.lossDefaults, rawGradeID, id, lookups.processTypes)
    };
    const recipe = defaultFor(id);
    if (recipe && !level.Ingredients.length)
      return patchLevel(index, defaultRecipeLevel(level, recipe, activeIngredient));
    patchLevel(index, level);
    if (recipe && !sameAsDefault(level, recipe)) setReplace({level: index, recipe});
  };
  const askSave = (index: number) => {
    const level = nut.Levels[index];
    setSaveError('');
    setSaved('');
    setSaving({
      level: index,
      processTypeID: Number(level.ProcessTypeID),
      rawGradeID: gradeID,
      items: level.Ingredients.filter(i => i.IngredientID).map(i => ({
        IngredientID: Number(i.IngredientID),
        RatioPct: String(i.RatioPct)
      }))
    });
  };
  async function saveDefault() {
    if (!saving || !onSaveDefault || saveBusy) return;
    setSaveBusy(true);
    setSaveError('');
    try {
      await onSaveDefault(
        saving.processTypeID,
        saving.rawGradeID,
        saving.items,
        savedVersion(saving.processTypeID, saving.rawGradeID)
      );
      setSaved(
        'Default recipe saved for ' +
          processName(saving.processTypeID) +
          ' · ' +
          (saving.rawGradeID == null ? 'All grades' : name(nut.GradePath)) +
          '.'
      );
      setSaving(null);
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaveBusy(false);
    }
  }
  const ingredientName = (id: number) =>
    String(ingredientLabel(lookups.ingredients.find(i => i.ID === id)) ?? '#' + id);
  // Line Loss follows the level Loss until edited; a manual value is highlighted and can be reset.
  const lossCell = (
    level: RecipeLevel,
    current: string | null | undefined,
    label: string,
    set: (value: string | null) => void
  ) => {
    const manual = current != null && current !== '';
    return (
      <td
        className={manual ? 'npd-buffer-manual' : ''}
        title={manual ? 'Manual line loss. Level Loss: ' + (level.LossPct ?? '0') + '%' : undefined}
      >
        <span className="npd-buffer-input">
          <RecipeNumberInput
            label={label}
            value={lineLoss(level, current)}
            max={99.999999}
            disabled={disabled}
            displayOnly={displayOnly}
            onChange={v => set(v === '' ? null : v)}
          />
          {manual && !disabled && <IconButton icon="refresh" label={'Reset ' + label} onClick={() => set(null)} />}
        </span>
      </td>
    );
  };
  const replacing = replace && nut.Levels[replace.level];
  const viewTabs = showProfiles && (
    <div className="grade-view-tabs segmented recipe-profile-tabs" role="group" aria-label="Ingredient data">
      {(['Recipe', ...Object.keys(profileViews)] as ('Recipe' | ProfileView)[]).map(v => (
        <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>
          {v}
        </button>
      ))}
    </div>
  );
  if (showProfiles && view !== 'Recipe')
    return (
      <section className="recipe-details-view" aria-label="Recipe Details">
        <RecipeIngredientProfiles
          view={view}
          details={value}
          nutName={name}
          lookups={lookups}
          tabs={viewTabs}
          onEdit={canMaster ? (u, row) => onMaster(u.nut, u.level, u.line, row, profileViews[view]) : undefined}
        />
      </section>
    );
  return (
    <section className="recipe-details-view" aria-label="Recipe Details">
      {saved && (
        <p className="recipe-default-saved" role="status">
          {saved}
        </p>
      )}
      <div className="recipe-nut-heading">
        <label className="recipe-nut-picker">
          Nut
          <select
            aria-label="Nut recipe"
            value={nut.GradePath}
            onChange={e => setActive(value.Nuts.findIndex(n => n.GradePath === e.target.value))}
          >
            {value.Nuts.map(n => (
              <option key={n.GradePath} value={n.GradePath}>
                {name(n.GradePath)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Final nut recipe in blend (%)
          <RecipeNumberInput
            key={nut.GradePath}
            label={'Nut blend ratio ' + nut.GradePath}
            value={nut.BlendRatioPct}
            max={100}
            disabled={disabled}
            displayOnly={displayOnly}
            onChange={v => patchNut(nutIndex, {BlendRatioPct: v})}
          />
        </label>
        {!disabled && (
          <IconButton icon="copy" label={'Copy recipe to ' + name(nut.GradePath)} onClick={() => setCopying(true)} />
        )}
        {!disabled && nutGrades && (
          <>
            <select
              aria-label="Add nut"
              value=""
              onChange={e => {
                if (!e.target.value) return;
                const rest = 100 - value.Nuts.reduce((sum, n) => sum + Number(n.BlendRatioPct || 0), 0);
                setActive(value.Nuts.length);
                onChange({
                  ...value,
                  Nuts: [
                    ...value.Nuts,
                    {
                      GradePath: '0/' + e.target.value,
                      BlendRatioPct: String(Math.max(0, Number(rest.toFixed(6)))),
                      Levels: [emptyLevel()]
                    }
                  ]
                });
              }}
            >
              <option value="">Add nut…</option>
              {nutGrades
                // Only the nut base (Level 1); the recipe then fits every grade under it.
                .filter(g => g.ParentGradeID == null && !value.Nuts.some(n => n.GradePath === '0/' + g.ID))
                .map(g => (
                  <option key={g.ID} value={g.ID}>
                    {g.Name}
                  </option>
                ))}
            </select>
            {value.Nuts.length > 1 && (
              <IconButton
                icon="close"
                label={'Remove nut ' + name(nut.GradePath)}
                onClick={() => {
                  const Nuts = value.Nuts.filter(n => n !== nut);
                  setActive(0);
                  onChange({...value, Nuts: Nuts.length === 1 ? [{...Nuts[0], BlendRatioPct: '100'}] : Nuts});
                }}
              />
            )}
          </>
        )}
        <InfoTip text="Each nut is processed separately. Later levels use the previous level output as their first line. Full view multiplies all level ratios by the final nut blend ratio and combines repeated Internal codes. Each line's Loss (%) follows the level Loss unless edited, and buffers that line; Line 1 carries the earlier output, so its loss compounds." />
        {viewTabs}
      </div>
      {copying && (
        <CopyNutPicker
          nut={nut}
          grade={name(nut.GradePath)}
          others={value.Nuts.filter(n => n !== nut).map(n => ({name: name(n.GradePath), nut: n}))}
          lookups={lookups}
          onClose={() => setCopying(false)}
          onCopy={Levels => {
            patchNut(nutIndex, {Levels});
            setCopying(false);
          }}
        />
      )}
      {nut.Levels.map((level, index) => {
        const label = nut.GradePath + ' Level ' + (index + 1),
          recipe = defaultFor(level.ProcessTypeID);
        return (
          <section className="recipe-level-card" key={index} aria-label={name(nut.GradePath) + ' Level ' + (index + 1)}>
            <header>
              <span className="recipe-level-title">
                <h4>Level {index + 1}</h4>
                {!disabled && index === nut.Levels.length - 1 && nut.Levels.length < 12 && (
                  <IconButton
                    icon="plus"
                    label="Add level"
                    onClick={() => patchNut(nutIndex, {Levels: [...nut.Levels, emptyLevel()]})}
                  />
                )}
              </span>
              <label>
                Output name
                {displayOnly ? (
                  <output aria-label={'Output name ' + label}>
                    {level.OutputName || (level.ProcessName + ' ' + name(nut.GradePath)).trim()}
                  </output>
                ) : (
                  <input
                    aria-label={'Output name ' + label}
                    maxLength={300}
                    value={level.OutputName}
                    disabled={disabled}
                    placeholder={(level.ProcessName + ' ' + name(nut.GradePath)).trim()}
                    onChange={e => patchLevel(index, {OutputName: e.target.value})}
                  />
                )}
              </label>
              <label className="recipe-level-process">
                Process type
                <span className="master-lookup-control">
                  {displayOnly ? (
                    <output aria-label={'Process type ' + label}>
                      {level.ProcessTypeID ? level.ProcessName || processName(level.ProcessTypeID) : 'No process'}
                    </output>
                  ) : (
                    <select
                      aria-label={'Process type ' + label}
                      value={level.ProcessTypeID ?? ''}
                      disabled={disabled}
                      onChange={e => chooseProcess(index, Number(e.target.value) || null)}
                    >
                      <option value="">No process</option>
                      {level.ProcessTypeID &&
                        !lookups.processTypes?.some(
                          t => Number(t.ID) === level.ProcessTypeID && t.Status === 'Active'
                        ) && (
                          <option value={level.ProcessTypeID}>
                            {level.ProcessName || '#' + level.ProcessTypeID} (inactive)
                          </option>
                        )}
                      {lookups.processTypes
                        ?.filter(t => t.Status === 'Active')
                        .map(t => (
                          <option key={String(t.ID)} value={String(t.ID)}>
                            {String(t.ProcessType)}
                          </option>
                        ))}
                    </select>
                  )}
                  {!displayOnly && lookups.canSaveDefaultRecipes && onSaveDefault && !!level.ProcessTypeID && (
                    <IconButton
                      icon="save"
                      label={
                        'Save default recipe for ' +
                        (level.ProcessName || processName(level.ProcessTypeID)) +
                        ' from ' +
                        label
                      }
                      disabled={saveBusy}
                      onClick={() => askSave(index)}
                    />
                  )}
                </span>
                {recipe && (
                  <InfoTip
                    text={
                      'Default recipe (' +
                      (recipe.RawGradeID == null ? 'All grades' : (recipe.GradeName ?? name(nut.GradePath))) +
                      '): ' +
                      recipe.Items.map(i => ingredientName(i.IngredientID) + ' ' + Number(i.RatioPct) + '%').join(
                        ', '
                      ) +
                      (recipe.SavedBy ? ' (saved by ' + recipe.SavedBy + ')' : '')
                    }
                  />
                )}
              </label>
              <label className="recipe-level-loss">
                Loss (%)
                <RecipeNumberInput
                  label={'Process loss ' + label}
                  value={level.LossPct ?? '0'}
                  max={99.999999}
                  disabled={disabled}
                  displayOnly={displayOnly}
                  onChange={v => patchLevel(index, {LossPct: v})}
                />
              </label>
              {!disabled && index === nut.Levels.length - 1 && index > 0 && (
                <IconButton
                  icon="close"
                  label={'Remove Level ' + (index + 1) + ' ' + nut.GradePath}
                  onClick={() => patchNut(nutIndex, {Levels: nut.Levels.slice(0, -1)})}
                />
              )}
            </header>
            <table aria-label={name(nut.GradePath) + ' Level ' + (index + 1) + ' ingredients'}>
              <colgroup>
                <col className="detail-col-number" />
                <col className="detail-col-code" />
                <col className="detail-col-ingredient" />
                <col />
                <col className="detail-col-origin" />
                <col className="detail-col-ratio" />
                <col className="detail-col-loss" />
                {!displayOnly && <col className="detail-col-action" />}
              </colgroup>
              <thead>
                <tr>
                  <th>
                    <span className="recipe-number-heading">
                      No.
                      {!disabled && (
                        <IconButton
                          icon="plus"
                          label="Add ingredient"
                          onClick={() =>
                            patchLevel(index, {
                              Ingredients: [...level.Ingredients, {IngredientID: null, RatioPct: '0'}]
                            })
                          }
                        />
                      )}
                    </span>
                  </th>
                  <th>Internal code</th>
                  <th>Ingredient / previous level output</th>
                  <th>Grade / type / nature</th>
                  <th>Origin</th>
                  <th>Ratio (%)</th>
                  <th>Loss (%)</th>
                  {!displayOnly && (
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                <tr className="npd-raw-row">
                  <td>1</td>
                  <td title={nut.GradePath}>{nut.GradePath}</td>
                  <td>
                    {index === 0
                      ? name(nut.GradePath)
                      : nut.Levels[index - 1].OutputName ||
                        (nut.Levels[index - 1].ProcessName + ' ' + name(nut.GradePath)).trim()}
                    <InfoTip text={index === 0 ? 'Captured nut grade' : 'Output from Level ' + index} />
                  </td>
                  <td>{name(nut.GradePath)}</td>
                  <td>NA</td>
                  <td title="100% minus the ingredient lines">
                    <RecipeNumberInput
                      label={'Base ratio ' + label}
                      value={level.BaseRatioPct}
                      disabled={disabled}
                      displayOnly
                      max={100}
                      onChange={() => undefined}
                    />
                  </td>
                  {lossCell(level, level.BaseLossPct, 'Line loss ' + label + ' line 1', v =>
                    patchLevel(index, {BaseLossPct: v})
                  )}
                  {!displayOnly && <td />}
                </tr>
                {level.Ingredients.map((row, i) => {
                  const ingredient = lookups.ingredients.find(r => r.ID === row.IngredientID),
                    line = label + ' line ' + (i + 2);
                  return (
                    <tr key={i}>
                      <td>{i + 2}</td>
                      <td title={String(ingredient?.InternalCode ?? dash)}>
                        {String(ingredient?.InternalCode ?? dash)}
                      </td>
                      <td>
                        {displayOnly ? (
                          <output aria-label={'Ingredient ' + line} title={String(ingredientLabel(ingredient) ?? dash)}>
                            {String(ingredientLabel(ingredient) ?? dash)}
                          </output>
                        ) : (
                          <span className="master-lookup-control">
                            <select
                              aria-label={'Ingredient ' + line}
                              value={row.IngredientID ?? ''}
                              disabled={disabled}
                              onChange={e =>
                                patchLevel(index, {
                                  Ingredients: level.Ingredients.map((r, j) =>
                                    j === i ? {...r, IngredientID: Number(e.target.value) || null} : r
                                  )
                                })
                              }
                            >
                              <option value="">Choose ingredient</option>
                              <IngredientChoices rows={lookups.ingredients} />
                            </select>
                            {canMaster && (
                              <IconButton
                                icon={ingredient ? 'edit' : 'package'}
                                label={(ingredient ? 'Edit' : 'Add') + ' ingredient master ' + line}
                                disabled={disabled}
                                onClick={() => onMaster(nutIndex, index, i, ingredient)}
                              />
                            )}
                          </span>
                        )}
                      </td>
                      <td>{String(ingredient?.GradeNature || dash)}</td>
                      <td>{String(ingredient?.Origin || dash)}</td>
                      <td>
                        <RecipeNumberInput
                          label={'Ingredient ratio ' + line}
                          value={row.RatioPct}
                          disabled={disabled}
                          displayOnly={displayOnly}
                          max={100}
                          onChange={v =>
                            patchLevel(index, {
                              Ingredients: level.Ingredients.map((r, j) => (j === i ? {...r, RatioPct: v} : r))
                            })
                          }
                        />
                      </td>
                      {lossCell(level, row.LossPct, 'Line loss ' + line, v =>
                        patchLevel(index, {
                          Ingredients: level.Ingredients.map((r, j) => (j === i ? {...r, LossPct: v} : r))
                        })
                      )}
                      {!displayOnly && (
                        <td>
                          {!disabled && (
                            <IconButton
                              icon="close"
                              label={'Remove ingredient ' + line}
                              onClick={() =>
                                patchLevel(index, {Ingredients: level.Ingredients.filter((_, j) => j !== i)})
                              }
                            />
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={5}>Total ratio</th>
                  <td className={Number(levelTotal(level)) === 100 ? '' : 'npd-ratio-unbalanced'}>
                    {Number(levelTotal(level)).toFixed(2)}%
                  </td>
                  <td />
                  {!displayOnly && <td />}
                </tr>
              </tfoot>
            </table>
          </section>
        );
      })}
      <div className="recipe-details-actions">
        {!disabled &&
          grades.some(g => String(g.ParentID) === '0' && !value.Nuts.some(n => n.GradePath === '0/' + g.ID)) && (
            <label>
              Restore nut
              <select
                aria-label="Restore nut recipe"
                value=""
                onChange={e => {
                  if (e.target.value)
                    onChange({
                      ...value,
                      Nuts: [...value.Nuts, {GradePath: e.target.value, BlendRatioPct: '0', Levels: [emptyLevel()]}]
                    });
                }}
              >
                <option value="">Choose captured nut grade</option>
                {grades
                  .filter(g => String(g.ParentID) === '0' && !value.Nuts.some(n => n.GradePath === '0/' + g.ID))
                  .map(g => (
                    <option key={String(g.ID)} value={'0/' + g.ID}>
                      {String(g.Grade)}
                    </option>
                  ))}
              </select>
            </label>
          )}
      </div>
      {replace && replacing && (
        <Modal label="Apply default recipe" className="dialog npd-confirm-dialog" onClose={() => setReplace(null)}>
          <header>
            <h2>Apply default recipe?</h2>
            <IconButton icon="close" label="Keep current lines" onClick={() => setReplace(null)} />
          </header>
          <p>
            {processName(replace.recipe.ProcessTypeID)} has a default recipe. Replace the {replacing.Ingredients.length}{' '}
            ingredient line(s) of Level {replace.level + 1} with it?
          </p>
          <ul className="recipe-default-items">
            {replace.recipe.Items.map(i => (
              <li key={i.IngredientID}>
                {ingredientName(i.IngredientID)}: {Number(i.RatioPct)}%
                {!activeIngredient(i.IngredientID) && ' (inactive, skipped)'}
              </li>
            ))}
          </ul>
          <footer>
            <button onClick={() => setReplace(null)}>Keep current lines</button>
            <button
              className="primary"
              onClick={() => {
                patchLevel(replace.level, defaultRecipeLevel(replacing, replace.recipe, activeIngredient));
                setReplace(null);
              }}
            >
              Replace with default
            </button>
          </footer>
        </Modal>
      )}
      {saving && (
        <Modal
          label="Save default recipe"
          className="dialog npd-confirm-dialog"
          onClose={() => {
            if (!saveBusy) setSaving(null);
          }}
        >
          <header>
            <h2>Save default recipe</h2>
            <IconButton
              icon="close"
              label="Cancel saving default recipe"
              disabled={saveBusy}
              onClick={() => setSaving(null)}
            />
          </header>
          <p>
            Save {saving.items.length ? 'these ingredient lines' : 'no ingredient lines (clears the default)'} as the
            default recipe for <strong>{processName(saving.processTypeID)}</strong>? It replaces the current default for
            the chosen grade and is offered whenever this Process Type is chosen. Only ingredient codes and ratios are
            saved.
          </p>
          <fieldset className="recipe-default-scope">
            <legend>Applies to</legend>
            {gradeID != null && (
              <label>
                <input
                  type="radio"
                  name="recipe-default-scope"
                  checked={saving.rawGradeID === gradeID}
                  onChange={() => setSaving({...saving, rawGradeID: gradeID})}
                />
                {name(nut.GradePath)} only
              </label>
            )}
            <label>
              <input
                type="radio"
                name="recipe-default-scope"
                checked={saving.rawGradeID == null}
                onChange={() => setSaving({...saving, rawGradeID: null})}
              />
              All grades
            </label>
          </fieldset>
          {!!saving.items.length && (
            <ul className="recipe-default-items">
              {saving.items.map(i => (
                <li key={i.IngredientID}>
                  {ingredientName(i.IngredientID)}: {Number(i.RatioPct)}%
                </li>
              ))}
            </ul>
          )}
          {saveError && (
            <p className="npd-warning" role="alert">
              {saveError}
            </p>
          )}
          <footer>
            <button className="primary" disabled={saveBusy} onClick={saveDefault}>
              {saveBusy ? 'Saving…' : 'Save default'}
            </button>
          </footer>
        </Modal>
      )}
    </section>
  );
}
