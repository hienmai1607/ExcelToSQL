import {useEffect, useState, type ReactNode} from 'react';
import {call, date} from './api';
import {IconButton} from './icons';
import {
  certificateState,
  type Certificate,
  type IngredientOptions,
  type IngredientTab,
  type SavedProfile
} from './ingredient-editor';
import {ingredientLabel, type NPDLookups, type NPDRow} from './npd-model';
import type {RecipeDetails} from './recipe-levels';
import {Badge, InfoTip, Notification} from './ui';

/** Ingredients Master views of a recipe, and the editor section where each is maintained. */
export const profileViews = {
  Documents: 'Documents',
  Allergens: 'Composition & allergens',
  Composition: 'Composition & allergens',
  Specification: 'Specification & safety',
  Certificates: 'Certificates',
  Markets: 'Markets'
} as const satisfies Record<string, IngredientTab>;
export type ProfileView = keyof typeof profileViews;

const FIELDS: Partial<Record<ProfileView, [string, string][]>> = {
  Composition: [
    ['Composition', 'Composition'],
    ['Additives', 'Additives'],
    ['FlavouringSubstances', 'Flavouring substances'],
    ['CountryOfOrigin', 'Country of origin'],
    ['PalmOil', 'Palm oil'],
    ['Hydrogenation', 'Hydrogenation'],
    ['GMO', 'GMO'],
    ['Irradiation', 'Irradiation'],
    ['ETO', 'ETO'],
    ['Vegan', 'Vegan'],
    ['Vegetarian', 'Vegetarian']
  ],
  Specification: [
    ['ShelfLife', 'Shelf-life'],
    ['MoistureMaxPct', 'Moisture %'],
    ['Form', 'Form'],
    ['StorageCondition', 'Storage condition'],
    ['Packing', 'Packing manner'],
    ['Microbiological', 'Microbiological'],
    ['HeavyMetals', 'Heavy metals'],
    ['Mycotoxin', 'Mycotoxin'],
    ['Pesticide', 'Pesticide']
  ],
  Markets: [
    ['MarketComply', 'Complies with markets'],
    ['MarketNotComply', 'Does not comply with markets'],
    ['Dosage', 'Dosage'],
    ['LabelName', 'Declaring name (on label)']
  ]
};
type Data = {options: IngredientOptions; rows: {ID: number; profile: SavedProfile | null}[]};
type Used = {id: number; where: string[]; nut: number; level: number; line: number};

/** Each ingredient once, with the levels that use it. */
function usedIngredients(details: RecipeDetails, nutName: (path: string) => string) {
  const used = new Map<number, Used>();
  details.Nuts.forEach((nut, n) =>
    nut.Levels.forEach((level, l) =>
      level.Ingredients.forEach(({IngredientID: id}, line) => {
        if (!id) return;
        const entry = used.get(id) ?? {id, where: [], nut: n, level: l, line},
          place = nutName(nut.GradePath) + ' · Level ' + (l + 1);
        if (!entry.where.includes(place)) entry.where.push(place);
        used.set(id, entry);
      })
    )
  );
  return [...used.values()];
}
const cell = (value: unknown): ReactNode => {
  const shown = value === 'Y' ? 'Yes' : value === 'N' ? 'No' : String(value ?? '');
  return shown ? <div className="recipe-profile-text">{shown}</div> : <span className="muted">—</span>;
};

/** Profiles of comma-separated ingredient IDs. */
function useIngredientProfiles(ids: string, lookups: NPDLookups) {
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState('');
  // Lookups are reloaded after an ingredient is saved, which refreshes this view too.
  useEffect(() => {
    let active = true;
    setError('');
    if (ids)
      call<Data>(
        '/api/npd/ingredients/profiles?' +
          ids
            .split(',')
            .map(id => 'ids=' + id)
            .join('&')
      )
        .then(result => active && setData(result))
        .catch(e => {
          if (!active) return;
          setData(null);
          setError((e as Error).message);
        });
    return () => {
      active = false;
    };
  }, [ids, lookups]);
  return {data, error};
}

/** Ingredient data to look at before submitting or approving a recipe. Information only: it blocks nothing. */
export function RecipeIngredientChecks({ids, lookups}: {ids: number[]; lookups: NPDLookups}) {
  const key = [...new Set(ids)].join(','),
    {data, error} = useIngredientProfiles(key, lookups);
  if (!key || (!data && !error)) return null;
  if (!data) return <p className="npd-warning">Ingredient checks could not be loaded. {error}</p>;
  const total = {review: 0, Expired: 0, 'Expiring soon': 0, Obsolete: 0, Testing: 0};
  const found = key.split(',').flatMap(id => {
    const profile = data.rows.find(r => r.ID === Number(id))?.profile,
      notes: string[] = [];
    if ((profile?.AllergenStatus ?? 'Not reviewed') === 'Not reviewed') {
      total.review++;
      notes.push('allergens not reviewed');
    }
    for (const state of ['Expired', 'Expiring soon'] as const) {
      const names = (data.options?.certificates ?? [])
        .filter(c => {
          const saved = profile?.Certificates?.find(x => x.CertType === c.Code);
          return saved && certificateState(saved as Certificate, data.options.expiryWarningDays) === state;
        })
        .map(c => c.Name);
      total[state] += names.length;
      if (names.length) notes.push(state.toLowerCase() + ': ' + names.join(', '));
    }
    const qualification = profile?.Qualification;
    if (qualification === 'Obsolete' || qualification === 'Testing') {
      total[qualification]++;
      notes.push('qualification ' + qualification);
    }
    const name = String(ingredientLabel(lookups.ingredients.find(i => i.ID === Number(id))) ?? '#' + id);
    return notes.length ? [{id, name, notes}] : [];
  });
  if (!found.length) return null;
  const summary = [
    [total.review, 'with allergens not reviewed'],
    [total.Expired, total.Expired === 1 ? 'expired certificate' : 'expired certificates'],
    [total['Expiring soon'], total['Expiring soon'] === 1 ? 'certificate expiring soon' : 'certificates expiring soon'],
    [total.Obsolete, 'Obsolete'],
    [total.Testing, 'in Testing']
  ]
    .filter(([count]) => count)
    .map(part => part.join(' '));
  return (
    <details className="npd-checks">
      <summary>
        <strong>Check ingredients before approval:</strong> {summary.join(' · ')}
      </summary>
      <ul>
        {found.map(f => (
          <li key={f.id}>
            <strong>{f.name}</strong>: {f.notes.join('; ')}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What the Ingredients Master records for every ingredient of the recipe, across all nuts and levels. */
export function RecipeIngredientProfiles({
  view,
  details,
  nutName,
  lookups,
  tabs,
  onEdit
}: {
  view: ProfileView;
  details: RecipeDetails;
  nutName: (path: string) => string;
  lookups: NPDLookups;
  tabs: ReactNode;
  onEdit?: (used: Used, row: NPDRow) => void;
}) {
  const used = usedIngredients(details, nutName),
    ids = used.map(u => u.id).join(',');
  const {data, error} = useIngredientProfiles(ids, lookups);
  const rows = used.map(u => ({
    ...u,
    row: lookups.ingredients.find(i => i.ID === u.id),
    profile: data?.rows.find(r => r.ID === u.id)?.profile
  }));
  const options = data?.options;
  const certificate = (profile: SavedProfile | null | undefined, code: string) => {
    const saved = profile?.Certificates?.find(c => c.CertType === code);
    return saved && ({...saved, state: certificateState(saved as Certificate, options!.expiryWarningDays)} as const);
  };
  const contains = (options?.allergens ?? []).filter(a =>
      rows.some(r => r.profile?.Allergens.some(x => x.AllergenKey === a.AllergenKey))
    ),
    unreviewed = rows.filter(r => (r.profile?.AllergenStatus ?? 'Not reviewed') === 'Not reviewed').length;
  const inState = (state: string) =>
    rows.reduce(
      (sum, r) =>
        sum + (options?.certificates ?? []).filter(c => certificate(r.profile, c.Code)?.state === state).length,
      0
    );
  const columns: {key: string; label: string; show: (profile?: SavedProfile | null) => ReactNode}[] = !options
    ? []
    : view === 'Allergens'
      ? [
          {
            key: 'status',
            label: 'Allergen review',
            show: p => <Badge value={p?.AllergenStatus ?? 'Not reviewed'} />
          },
          ...contains.map(a => ({
            key: a.AllergenKey,
            label: a.AllergenName,
            show: (p?: SavedProfile | null) => {
              const found = p?.Allergens.find(x => x.AllergenKey === a.AllergenKey);
              return found ? (
                <strong className="recipe-profile-allergen">{found.Detail || 'Contains'}</strong>
              ) : (
                cell(p?.AllergenStatus && p.AllergenStatus !== 'Not reviewed' ? 'N' : '')
              );
            }
          })),
          ...(rows.some(r => r.profile?.AllergenComments)
            ? [
                {
                  key: 'comments',
                  label: 'Allergen comments',
                  show: (p?: SavedProfile | null) => cell(p?.AllergenComments)
                }
              ]
            : [])
        ]
      : view === 'Certificates'
        ? options.certificates.map(c => ({
            key: c.Code,
            label: c.Name,
            show: p => {
              const saved = certificate(p, c.Code);
              if (!saved?.state) return cell(saved?.CertStatus);
              return (
                <span
                  className="recipe-profile-certificate"
                  title={[saved.Agency, saved.CertName, saved.Note].filter(Boolean).join('\n') || undefined}
                >
                  <Badge value={saved.state} />
                  {date(saved.ExpiryDate)}
                </span>
              );
            }
          }))
        : view === 'Documents'
          ? options.documents.map(d => ({
              key: d.Code,
              label: d.Name,
              show: p => {
                const answer = p?.Documents?.find(x => x.DocKey === d.Code);
                return (
                  <>
                    {(answer?.Received || !answer?.Comments) && cell(answer?.Received)}
                    {answer?.Comments && <small className="recipe-profile-comment">{answer.Comments}</small>}
                  </>
                );
              }
            }))
          : FIELDS[view]!.map(([key, label]) => ({key, label, show: p => cell(p?.[key])}));
  return (
    <>
      <div className="recipe-nut-heading">
        <div className="recipe-profile-summary" role="status">
          <strong>
            {used.length} ingredient{used.length === 1 ? '' : 's'}
          </strong>
          {options && !!used.length && view === 'Allergens' && (
            <>
              <span>
                {contains.length
                  ? 'Contains ' + contains.map(a => a.AllergenName).join(', ')
                  : unreviewed
                    ? 'No allergens recorded'
                    : 'No allergens'}
              </span>
              {!!unreviewed && <span className="badge pending">{unreviewed} not reviewed</span>}
              <span className="muted">Nuts not included</span>
            </>
          )}
          {options && view === 'Certificates' && (
            <>
              {!!inState('Expired') && <span className="badge expired">{inState('Expired')} expired</span>}
              {!!inState('Expiring soon') && (
                <span className="badge expiring-soon">{inState('Expiring soon')} expiring soon</span>
              )}
            </>
          )}
          <InfoTip text="Current data from the Ingredients Master for every ingredient in this recipe, across all nuts and levels. Nuts are not in the Ingredients Master. A dash means not recorded." />
        </div>
        {tabs}
      </div>
      <Notification value={error} error />
      {!used.length ? (
        <p className="muted">This recipe has no ingredients yet.</p>
      ) : !data ? (
        !error && <p className="muted">Loading…</p>
      ) : (
        <div
          className="recipe-profile-scroll"
          tabIndex={0}
          role="region"
          aria-label={'Ingredient ' + view.toLowerCase()}
        >
          <table className={'recipe-profiles recipe-profiles-' + view.toLowerCase()} aria-label={view}>
            <thead>
              <tr>
                <th>Ingredient</th>
                {columns.map(c => (
                  <th key={c.key}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({row, profile, ...u}) => (
                <tr key={u.id}>
                  <th scope="row">
                    <div>
                      <span>
                        {String(ingredientLabel(row) ?? '#' + u.id)}
                        <small title={u.where.join('\n')}>
                          {[row?.InternalCode, u.where[0] + (u.where.length > 1 ? ' +' + (u.where.length - 1) : '')]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </span>
                      {onEdit && row && (
                        <IconButton
                          icon="edit"
                          label={'Edit ' + view.toLowerCase() + ' of ' + ingredientLabel(row)}
                          onClick={() => onEdit(u, row)}
                        />
                      )}
                    </div>
                  </th>
                  {columns.map(c => (
                    <td key={c.key}>{c.show(profile)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
