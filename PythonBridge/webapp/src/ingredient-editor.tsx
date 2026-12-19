import {useEffect, useRef, useState, type ReactNode} from 'react';
import {call, type Row, type Session} from './api';
import {AddMasterButton, canCreateMaster} from './add-master-button';
import {IconButton} from './icons';
import {InlineMasterCreate} from './inline-master-create';
import {emptyIngredient, kgUnit, masterBody, npd, type NPDLookups, type NPDRow} from './npd-model';
import {Badge, Modal, Notification} from './ui';
import {pageAccess} from './workspace-access';

export type IngredientOptions = {
  groups: {Code: string; Name: string; Status?: string}[];
  factories: string[];
  qualifications: string[];
  allergens: {AllergenKey: string; AllergenName: string; MarketNote: string | null}[];
  suppliers: {ID: number; VendorName: string; Status: string; SupplierCode: string | null}[];
  certificates: {Code: string; Name: string}[];
  certificateStatuses: string[];
  /** Certificates with a status, agency and name; the others have an expiry date and a note. */
  detailedCertificates: string[];
  expiryWarningDays: number;
  documents: {Code: string; Name: string}[];
  documentAnswers: string[];
};
const noOptions: IngredientOptions = {
  groups: [],
  factories: [],
  qualifications: [],
  allergens: [],
  suppliers: [],
  certificates: [],
  certificateStatuses: [],
  detailedCertificates: [],
  expiryWarningDays: 60,
  documents: [],
  documentAnswers: []
};
export const loadIngredientOptions = async () => ({
  ...noOptions,
  ...(await call<Partial<IngredientOptions>>('/api/npd/ingredients/options'))
});

const FIELDS = [
  'GroupCode',
  'IngredientNo',
  'SupplierID',
  'Manufacturer',
  'InternalSpec',
  'Qualification',
  'Composition',
  'Additives',
  'FlavouringSubstances',
  'PalmOil',
  'Hydrogenation',
  'AllergenComments',
  'GMO',
  'Irradiation',
  'ETO',
  'Vegan',
  'Vegetarian',
  'CountryOfOrigin',
  'ShelfLife',
  'StorageCondition',
  'Packing',
  'MoistureMaxPct',
  'MoistureMethod',
  'Form',
  'Microbiological',
  'HeavyMetals',
  'Mycotoxin',
  'Pesticide',
  'ApplicationNote',
  'OtherCertificates',
  'OtherStatements',
  'MarketComply',
  'MarketNotComply',
  'Dosage',
  'LabelName'
] as const;
type Field = (typeof FIELDS)[number];
type Factory = {SAPName: string; SAPCode: string};
const CERTIFICATE_FIELDS = ['CertStatus', 'ExpiryDate', 'Agency', 'CertName', 'Note'] as const;
export type Certificate = Record<(typeof CERTIFICATE_FIELDS)[number], string>;
const noCertificate: Certificate = {CertStatus: '', ExpiryDate: '', Agency: '', CertName: '', Note: ''};
const isoDay = (offset = 0) => {
  const day = new Date();
  day.setDate(day.getDate() + offset);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('-');
};
/** Same rule as the Certificates column of the list. */
export const certificateState = ({CertStatus, ExpiryDate}: Certificate, warningDays: number) =>
  !ExpiryDate || (CertStatus && CertStatus !== 'Certified')
    ? ''
    : ExpiryDate < isoDay()
      ? 'Expired'
      : ExpiryDate <= isoDay(warningDays)
        ? 'Expiring soon'
        : 'Valid';
type Answer = {Received: string; Comments: string};
const noAnswer: Answer = {Received: '', Comments: ''};
type Profile = {
  fields: Record<Field, string>;
  allergenStatus: string;
  allergens: Record<string, string>;
  factories: Record<string, Factory>;
  certificates: Record<string, Certificate>;
  documents: Record<string, Answer>;
  supplierCode: string;
  newSupplier: string | null;
};
export type SavedProfile = Record<string, unknown> & {
  RowVersion: string;
  Allergens: {AllergenKey: string; Detail: string | null}[];
  Factories: {Factory: string; SAPName: string | null; SAPCode: string | null}[];
  Certificates?: ({CertType: string} & Record<keyof Certificate, string | null>)[];
  Documents?: {DocKey: string; Received: string | null; Comments?: string | null}[];
};
type Detail = {row: NPDRow; profile?: SavedProfile | null};

const toProfile = (saved?: SavedProfile | null): Profile => ({
  fields: Object.fromEntries(FIELDS.map(k => [k, String(saved?.[k] ?? '')])) as Record<Field, string>,
  allergenStatus: String(saved?.AllergenStatus ?? 'Not reviewed'),
  allergens: Object.fromEntries((saved?.Allergens ?? []).map(a => [a.AllergenKey, a.Detail ?? ''])),
  factories: Object.fromEntries(
    (saved?.Factories ?? []).map(f => [f.Factory, {SAPName: f.SAPName ?? '', SAPCode: f.SAPCode ?? ''}])
  ),
  certificates: Object.fromEntries(
    (saved?.Certificates ?? []).map(c => [
      c.CertType,
      Object.fromEntries(CERTIFICATE_FIELDS.map(k => [k, c[k] ?? ''])) as Certificate
    ])
  ),
  documents: Object.fromEntries(
    (saved?.Documents ?? []).map(d => [d.DocKey, {Received: d.Received ?? '', Comments: d.Comments ?? ''}])
  ),
  supplierCode: String(saved?.SupplierCode ?? ''),
  newSupplier: null
});
const palmHydrogenation = ['Non', 'Partly', 'Fully', 'Not recorded'];
const message = (error: unknown) => (error instanceof Error ? error.message : 'Could not complete the request.');
const tabs = [
  'General',
  'Documents',
  'Composition & allergens',
  'Specification & safety',
  'Certificates',
  'Markets'
] as const;
export type IngredientTab = (typeof tabs)[number];

export function IngredientEditor({
  row,
  initial = {},
  initialTab = 'General',
  session,
  lookups,
  onClose,
  onSaved
}: {
  row?: NPDRow;
  initial?: Record<string, string>;
  initialTab?: IngredientTab;
  session: Session;
  lookups: NPDLookups;
  onClose: () => void;
  onSaved: (row: NPDRow) => void;
}) {
  const masterValues = (from?: Record<string, unknown>) =>
    Object.fromEntries(
      Object.keys(emptyIngredient).map(k => [
        k,
        String(from?.[k] ?? initial[k] ?? (k === 'BaseUoMID' ? kgUnit(lookups.units) : emptyIngredient[k]))
      ])
    );
  const [current, setCurrent] = useState<NPDRow | undefined>(row),
    [values, setValues] = useState<Record<string, string>>(() => masterValues(row)),
    [profile, setProfile] = useState<Profile>(() => toProfile()),
    [options, setOptions] = useState<IngredientOptions>(noOptions),
    [tab, setTab] = useState<IngredientTab>(initialTab),
    // An existing record is reloaded on open: start disabled so nothing typed before it arrives is overwritten.
    [busy, setBusy] = useState(!!row),
    [error, setError] = useState(''),
    [uncertain, setUncertain] = useState(false),
    [vendor, setVendor] = useState(false);
  const version = useRef<string | null>(null),
    savedCode = useRef(''),
    savedQualification = useRef(''),
    baseline = useRef({master: JSON.stringify(values), profile: JSON.stringify(profile)});
  useEffect(() => {
    let active = true;
    loadIngredientOptions()
      .then(result => active && setOptions(result))
      .catch(e => active && setError(message(e)));
    if (row) {
      setBusy(true);
      call<Detail>(`/api/npd/ingredients/${row.ID}`)
        .then(data => {
          if (!active) return;
          const master = masterValues(data.row),
            next = toProfile(data.profile);
          setCurrent(data.row);
          setValues(master);
          setProfile(next);
          version.current = data.profile?.RowVersion ?? null;
          savedCode.current = next.supplierCode;
          savedQualification.current = next.fields.Qualification;
          baseline.current = {master: JSON.stringify(master), profile: JSON.stringify(next)};
        })
        .catch(e => {
          if (!active) return;
          setError(message(e));
          setUncertain(true);
        })
        .finally(() => active && setBusy(false));
    }
    return () => {
      active = false;
    };
  }, [row?.ID]);
  const canWrite = pageAccess(session, 'ingredients', true),
    disabled = !canWrite || busy || uncertain,
    profileDirty = JSON.stringify(profile) !== baseline.current.profile,
    dirty = profileDirty || JSON.stringify(values) !== baseline.current.master,
    title = (row ? 'Edit ' : 'New ') + 'ingredient';
  const set = (key: Field, value: string) => setProfile(p => ({...p, fields: {...p.fields, [key]: value}}));
  function chooseSupplier(id: string, list = options.suppliers) {
    const code = list.find(s => String(s.ID) === id)?.SupplierCode ?? '';
    savedCode.current = code;
    setProfile(p => ({
      ...p,
      supplierCode: code,
      newSupplier: id === 'new' ? '' : null,
      fields: {...p.fields, SupplierID: id === 'new' ? '' : id}
    }));
  }
  function close() {
    if (!canWrite || !dirty || uncertain || window.confirm('Discard unsaved changes?')) onClose();
  }
  async function save() {
    if (profile.allergenStatus === 'Contains' && !Object.keys(profile.allergens).length) {
      setTab('Composition & allergens');
      setError('Tick the allergens this ingredient contains, or choose None or Not reviewed.');
      return;
    }
    if (profile.fields.PalmOil === 'Y' && !palmHydrogenation.includes(profile.fields.Hydrogenation)) {
      setTab('Composition & allergens');
      setError('Contains palm oil/fat is Yes: choose Hydrogenation.');
      return;
    }
    if (profile.newSupplier != null && !profile.newSupplier.trim()) {
      setTab('General');
      setError('Enter the new vendor name, or choose a vendor.');
      return;
    }
    if (values.Status === 'Active') {
      const missing =
        !profile.fields.SupplierID && profile.newSupplier == null
          ? 'Vendor is required for an active ingredient.'
          : !profile.supplierCode.trim()
            ? 'Enter the NPD Code of the vendor. Active ingredients need it.'
            : '';
      if (missing) {
        setTab('General');
        setError(missing);
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      const {fields} = profile;
      const data = await npd.save('ingredients', {
        ...masterBody('ingredients', values, current),
        ...(profileDirty
          ? {
              Profile: {
                ...Object.fromEntries(FIELDS.map(k => [k, fields[k] || null])),
                SupplierID: Number(fields.SupplierID) || null,
                IngredientNo: Number(fields.IngredientNo) || null,
                RowVersion: version.current,
                NewSupplierName: profile.newSupplier?.trim() || null,
                AllergenStatus: profile.allergenStatus,
                Allergens:
                  profile.allergenStatus === 'Contains'
                    ? Object.entries(profile.allergens).map(([AllergenKey, d]) => ({AllergenKey, Detail: d || null}))
                    : [],
                Factories: Object.entries(profile.factories).map(([Factory, f]) => ({Factory, ...f})),
                Certificates: Object.entries(profile.certificates).map(([CertType, c]) => ({
                  CertType,
                  ...Object.fromEntries(CERTIFICATE_FIELDS.map(k => [k, c[k] || null]))
                })),
                Documents: Object.entries(profile.documents).map(([DocKey, d]) => ({
                  DocKey,
                  Received: d.Received || null,
                  Comments: d.Comments || null
                })),
                SupplierCode:
                  profile.supplierCode && profile.supplierCode !== savedCode.current ? profile.supplierCode : null
              }
            }
          : {})
      });
      onSaved(data.row);
    } catch (e) {
      const status = (e as {status?: number}).status;
      setError(message(e));
      if (status === 0 || (status ?? 0) >= 500) {
        setUncertain(true);
        setError('Save outcome unknown. Close and refresh before trying again. ' + message(e));
      }
    } finally {
      setBusy(false);
    }
  }
  const master = (key: string, label: string, max: number) => (
    <label>
      {label}
      <input
        required={key === 'Description'}
        maxLength={max}
        value={values[key]}
        disabled={disabled}
        onChange={e => setValues(v => ({...v, [key]: e.target.value}))}
      />
    </label>
  );
  const input = (key: Field, label: string, max: number) => (
    <label>
      {label}
      <input maxLength={max} value={profile.fields[key]} disabled={disabled} onChange={e => set(key, e.target.value)} />
    </label>
  );
  const area = (key: Field, label: string, max: number, rows = 3) => (
    <label className="ingredient-wide">
      {label}
      <textarea
        rows={rows}
        maxLength={max}
        value={profile.fields[key]}
        disabled={disabled}
        onChange={e => set(key, e.target.value)}
      />
    </label>
  );
  /** One line that grows with its text. */
  const grow = (
    label: string,
    hint: string,
    max: number,
    value: string,
    change: (value: string) => void,
    placeholder?: string
  ) => (
    <textarea
      className="ingredient-grow"
      rows={1}
      aria-label={label}
      title={hint || undefined}
      placeholder={placeholder}
      maxLength={max}
      value={value}
      disabled={disabled}
      onChange={e => change(e.target.value)}
    />
  );
  const select = (key: Field, label: string, choices: [string, string][], blank = 'Not recorded') => (
    <label>
      {label}
      <select
        aria-label={label}
        value={profile.fields[key]}
        disabled={disabled}
        onChange={e => set(key, e.target.value)}
      >
        <option value="">{blank}</option>
        {choices.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  const yesNo = (key: Field, label: string) =>
    select(key, label, [
      ['Y', 'Yes'],
      ['N', 'No']
    ]);
  const section = (heading: string, children: ReactNode, columns = '') => (
    <section className="ingredient-section">
      <h3>{heading}</h3>
      <div className={'npd-form-grid ' + columns}>{children}</div>
    </section>
  );
  const setAnswer = (code: string, key: keyof Answer, value: string) =>
    setProfile(p => ({...p, documents: {...p.documents, [code]: {...(p.documents[code] ?? noAnswer), [key]: value}}}));
  const {PalmOil, Hydrogenation} = profile.fields;
  // Without palm oil there is nothing to hydrogenate; with it the answer has to be chosen again.
  const choosePalmOil = (value: string) =>
    setProfile(p => ({
      ...p,
      fields: {
        ...p.fields,
        PalmOil: value,
        Hydrogenation:
          value === 'N'
            ? 'Not applicable'
            : value === 'Y' && palmHydrogenation.includes(p.fields.Hydrogenation)
              ? p.fields.Hydrogenation
              : ''
      }
    }));
  const setCertificate = (type: string, key: keyof Certificate, value: string) =>
    setProfile(p => ({
      ...p,
      certificates: {...p.certificates, [type]: {...(p.certificates[type] ?? noCertificate), [key]: value}}
    }));
  // Same formula as NPD's workbook and the list (INTERNAL_CODE in ingredient_profile.py).
  const {GroupCode, IngredientNo} = profile.fields,
    internalCode =
      GroupCode && Number(IngredientNo) && profile.supplierCode
        ? `RM.${GroupCode}-${String(Number(IngredientNo)).padStart(4, '0')}-${profile.supplierCode}`
        : '';
  const suppliers = options.suppliers.filter(s => s.Status === 'Active' || String(s.ID) === profile.fields.SupplierID);
  return (
    <Modal label={title} className="dialog npd-dialog npd-master ingredient-editor" onClose={close}>
      <form
        // Fields on a hidden tab cannot show the browser's own validation message.
        noValidate
        onSubmit={e => {
          e.preventDefault();
          if (!values.Description.trim() || !Number(values.BaseUoMID)) {
            setTab('General');
            setError('Description and Base UoM are required.');
          } else void save();
        }}
      >
        <header>
          <h2>{title}</h2>
          {row && (
            <span className="ingredient-title">
              <strong title={values.Description}>{values.Description}</strong>
              <span className="muted">{internalCode}</span>
              <Badge value={values.Status} />
            </span>
          )}
          <IconButton icon="close" label="Close master" onClick={close} />
        </header>
        <div className="npd-body">
          <Notification value={error} error />
          <div className="ingredient-tabs">
            <div className="grade-view-tabs segmented" role="group" aria-label="Ingredient sections">
              {tabs.map(t => (
                <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
                  {t}
                </button>
              ))}
            </div>
          </div>
          {tab === 'General' && (
            <>
              {section(
                'Ingredient',
                <>
                  <div className="ingredient-wide">{master('Description', 'Description', 300)}</div>
                  {master('GradeNature', 'Grade/ type/ nature', 150)}
                  {master('Origin', 'Origin', 150)}
                  {select(
                    'GroupCode',
                    'Group',
                    options.groups.filter(g => g.Status !== 'Block' || g.Code === GroupCode).map(g => [g.Code, g.Name])
                  )}
                  <label>
                    Base UoM
                    <select
                      aria-label="Base UoM"
                      value={values.BaseUoMID}
                      disabled={disabled}
                      onChange={e => setValues(v => ({...v, BaseUoMID: e.target.value}))}
                    >
                      <option value="">Choose base UoM</option>
                      {lookups.units.map(u => (
                        <option key={String(u.ID)} value={String(u.ID)}>
                          {String(u.UoMCode)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {select(
                    'Qualification',
                    'Qualification',
                    // A value that is no longer offered stays visible until it is changed.
                    [...new Set([...options.qualifications, savedQualification.current].filter(Boolean))].map(q => [
                      q,
                      q
                    ])
                  )}
                  <label>
                    Status
                    <select
                      aria-label="Status"
                      value={values.Status}
                      disabled={disabled}
                      onChange={e => setValues(v => ({...v, Status: e.target.value}))}
                    >
                      <option>Active</option>
                      <option>Block</option>
                    </select>
                  </label>
                </>
              )}
              {section(
                'Vendor and codes',
                <>
                  <label>
                    {values.Status === 'Active' ? 'Vendor *' : 'Vendor'}
                    <span className="master-lookup-control">
                      <select
                        aria-label="Vendor"
                        value={profile.newSupplier != null ? 'new' : profile.fields.SupplierID}
                        disabled={disabled}
                        onChange={e => chooseSupplier(e.target.value)}
                      >
                        <option value="">Not recorded</option>
                        {!canCreateMaster(session, 'vendors') && <option value="new">+ New vendor…</option>}
                        {suppliers.map(s => (
                          <option key={s.ID} value={s.ID}>
                            {s.VendorName + (s.SupplierCode ? ' (' + s.SupplierCode + ')' : '')}
                          </option>
                        ))}
                      </select>
                      {canCreateMaster(session, 'vendors') && (
                        <AddMasterButton
                          entity="vendors"
                          selectedValue={profile.fields.SupplierID}
                          disabled={disabled}
                          onClick={() => setVendor(true)}
                          onEdited={async () => {
                            const next = await loadIngredientOptions();
                            setOptions(next);
                            chooseSupplier(profile.fields.SupplierID, next.suppliers);
                          }}
                        />
                      )}
                    </span>
                    {profile.newSupplier != null && (
                      <input
                        aria-label="New vendor name"
                        placeholder="New vendor name"
                        maxLength={200}
                        value={profile.newSupplier}
                        disabled={disabled}
                        onChange={e => setProfile(p => ({...p, newSupplier: e.target.value}))}
                      />
                    )}
                  </label>
                  <label>
                    {values.Status === 'Active' ? 'NPD Code *' : 'NPD Code'}
                    <input
                      aria-label="NPD Code"
                      maxLength={10}
                      value={profile.supplierCode}
                      disabled={disabled || (!profile.fields.SupplierID && profile.newSupplier == null)}
                      onChange={e => setProfile(p => ({...p, supplierCode: e.target.value.toUpperCase()}))}
                    />
                    <small>Changes the Internal code of all ingredients from this vendor.</small>
                  </label>
                  {input('Manufacturer', 'Manufacturer', 300)}
                  <label>
                    No
                    <input
                      type="number"
                      aria-label="No"
                      min={1}
                      max={999999}
                      placeholder="Next number on save"
                      value={profile.fields.IngredientNo}
                      disabled={disabled}
                      onChange={e => set('IngredientNo', e.target.value)}
                    />
                  </label>
                  <label>
                    Internal code
                    <input readOnly value={internalCode} aria-label="Internal code" />
                    <small>RM.Group-No-NPD Code. Complete when the group and vendor are entered.</small>
                  </label>
                  {input('InternalSpec', 'Internal SPEC', 100)}
                </>
              )}
              <section className="ingredient-section">
                <h3>SAP name and code per factory</h3>
                <table className="ingredient-factories" aria-label="SAP per factory">
                  <thead>
                    <tr>
                      <th>Factory</th>
                      <th>SAP name</th>
                      <th>SAP code</th>
                    </tr>
                  </thead>
                  <tbody>
                    {options.factories.map(factory => (
                      <tr key={factory}>
                        <th scope="row">{factory}</th>
                        {(['SAPName', 'SAPCode'] as const).map(key => (
                          <td key={key}>
                            <input
                              aria-label={factory + (key === 'SAPName' ? ' SAP name' : ' SAP code')}
                              maxLength={key === 'SAPName' ? 300 : 30}
                              value={profile.factories[factory]?.[key] ?? ''}
                              disabled={disabled}
                              onChange={e =>
                                setProfile(p => ({
                                  ...p,
                                  factories: {
                                    ...p.factories,
                                    [factory]: {
                                      ...(p.factories[factory] ?? {SAPName: '', SAPCode: ''}),
                                      [key]: e.target.value
                                    }
                                  }
                                }))
                              }
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              {section('Application', area('ApplicationNote', 'Awarded SKUs and replacement notes', 20000, 5))}
            </>
          )}
          {tab === 'Documents' && (
            <section className="ingredient-section">
              <h3>Documents and statements received</h3>
              <div className="ingredient-documents">
                {options.documents.map(({Code, Name}) => {
                  const answer = profile.documents[Code] ?? noAnswer;
                  return (
                    <div key={Code}>
                      <span>{Name}</span>
                      <select
                        aria-label={Name}
                        className={answer.Received ? undefined : 'is-blank'}
                        value={answer.Received}
                        disabled={disabled}
                        onChange={e => setAnswer(Code, 'Received', e.target.value)}
                      >
                        <option value="">Not recorded</option>
                        {options.documentAnswers.map(v => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                      {grow(
                        Name + ' comments',
                        answer.Comments,
                        1000,
                        answer.Comments,
                        v => setAnswer(Code, 'Comments', v),
                        'Comments'
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="npd-form-grid">{area('OtherStatements', 'Other statements', 2000, 3)}</div>
            </section>
          )}
          {tab === 'Composition & allergens' && (
            <>
              <section className="ingredient-section">
                <h3>Allergens</h3>
                <div className="control-row">
                  <div className="grade-view-tabs segmented" role="group" aria-label="Allergen status">
                    {['Not reviewed', 'None', 'Contains'].map(status => (
                      <button
                        key={status}
                        type="button"
                        aria-pressed={profile.allergenStatus === status}
                        disabled={disabled}
                        onClick={() => setProfile(p => ({...p, allergenStatus: status}))}
                      >
                        {status}
                      </button>
                    ))}
                  </div>
                  {grow(
                    'Allergen comments',
                    'Comments about the allergens, e.g. may contain traces, source of the information',
                    2000,
                    profile.fields.AllergenComments,
                    value => set('AllergenComments', value),
                    'Comments (optional), e.g. may contain traces of milk'
                  )}
                </div>
                {profile.allergenStatus === 'Contains' && (
                  <div className="ingredient-allergens">
                    {options.allergens.map(a => {
                      const ticked = a.AllergenKey in profile.allergens;
                      return (
                        <div key={a.AllergenKey} className={ticked ? 'is-ticked' : undefined}>
                          <label className="ingredient-check">
                            <input
                              type="checkbox"
                              aria-label={a.AllergenName}
                              checked={ticked}
                              disabled={disabled}
                              onChange={e =>
                                setProfile(p => {
                                  const next = {...p.allergens};
                                  if (e.target.checked) next[a.AllergenKey] = '';
                                  else delete next[a.AllergenKey];
                                  return {...p, allergens: next};
                                })
                              }
                            />
                            <span>
                              {a.AllergenName}
                              {a.MarketNote && <small>{a.MarketNote}</small>}
                            </span>
                          </label>
                          {ticked && (
                            <input
                              aria-label={a.AllergenName + ' detail'}
                              placeholder={a.AllergenKey === 'SO2' ? 'e.g. Max 30 ppm' : 'Detail (optional)'}
                              maxLength={100}
                              value={profile.allergens[a.AllergenKey]}
                              disabled={disabled}
                              onChange={e =>
                                setProfile(p => ({...p, allergens: {...p.allergens, [a.AllergenKey]: e.target.value}}))
                              }
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
              {section(
                'Composition',
                <>
                  {area('Composition', 'Composition (ingredients)', 4000)}
                  {area('Additives', 'Additives', 2000, 2)}
                  {area('FlavouringSubstances', 'Flavouring substances', 4000, 2)}
                </>
              )}
              {section(
                'Treatment and diet',
                <div className="ingredient-wide ingredient-diet">
                  <label>
                    Contains palm oil/fat
                    <select
                      aria-label="Contains palm oil/fat"
                      value={PalmOil}
                      disabled={disabled}
                      onChange={e => choosePalmOil(e.target.value)}
                    >
                      <option value="">Not recorded</option>
                      <option value="Y">Yes</option>
                      <option value="N">No</option>
                    </select>
                  </label>
                  <label>
                    {PalmOil === 'Y' ? 'Hydrogenation *' : 'Hydrogenation'}
                    <select
                      aria-label="Hydrogenation"
                      value={PalmOil === 'Y' && !palmHydrogenation.includes(Hydrogenation) ? '' : Hydrogenation}
                      aria-invalid={PalmOil === 'Y' && !palmHydrogenation.includes(Hydrogenation)}
                      disabled={disabled || PalmOil !== 'Y'}
                      onChange={e => set('Hydrogenation', e.target.value)}
                    >
                      <option value="">{PalmOil === 'Y' ? 'Choose…' : '—'}</option>
                      {PalmOil !== 'Y' && <option>Not applicable</option>}
                      {palmHydrogenation.map(v => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  {yesNo('GMO', 'GMO')}
                  {yesNo('Irradiation', 'Irradiation')}
                  {yesNo('ETO', 'ETO')}
                  {yesNo('Vegan', 'Vegan')}
                  {yesNo('Vegetarian', 'Vegetarian')}
                </div>
              )}
              {section('Origin', area('CountryOfOrigin', 'Country of origin (raw material)', 1000, 2))}
            </>
          )}
          {tab === 'Specification & safety' && (
            <>
              {section(
                'Specification',
                <>
                  <label>
                    Shelf-life
                    {grow(
                      'Shelf-life',
                      'e.g. 12 months, sealed below 25°C',
                      1100,
                      profile.fields.ShelfLife,
                      v => set('ShelfLife', v),
                      'e.g. 12 months'
                    )}
                  </label>
                  {input('MoistureMaxPct', 'Moisture %', 300)}
                  {input('MoistureMethod', 'Moisture method', 300)}
                  {input('Form', 'Form', 100)}
                  {area('StorageCondition', 'Storage condition', 2000, 2)}
                  {area('Packing', 'Packing manner', 2000, 2)}
                </>,
                'ingredient-four'
              )}
              {section(
                'Food safety control',
                <>
                  {area('Microbiological', 'Microbiological', 4000, 2)}
                  {area('HeavyMetals', 'Heavy metals', 4000, 2)}
                  {area('Mycotoxin', 'Mycotoxin', 4000, 2)}
                  {area('Pesticide', 'Pesticide', 4000, 2)}
                </>,
                'ingredient-two'
              )}
            </>
          )}
          {tab === 'Certificates' && (
            <>
              {[true, false].map(detailed => {
                const list = options.certificates.filter(
                  c => options.detailedCertificates.includes(c.Code) === detailed
                );
                if (!list.length) return null;
                const heading = detailed ? list.map(c => c.Name).join(' and ') : 'Quality, organic and other standards';
                return (
                  <section className="ingredient-section" key={heading}>
                    <h3>{heading}</h3>
                    <div className="table-scroll">
                      <table
                        className={'ingredient-certificates' + (detailed ? ' is-detailed' : '')}
                        aria-label={heading}
                      >
                        <thead>
                          <tr>
                            <th>Certificate</th>
                            {detailed && <th>Status</th>}
                            <th>Expiry date</th>
                            <th>Validity</th>
                            {detailed && <th>Agency and type</th>}
                            {detailed && <th>Name on certificate</th>}
                            <th>Note</th>
                          </tr>
                        </thead>
                        <tbody>
                          {list.map(({Code, Name}) => {
                            const value = profile.certificates[Code] ?? noCertificate,
                              state = certificateState(value, options.expiryWarningDays);
                            const text = (key: 'Agency' | 'CertName' | 'Note', label: string, max: number) => (
                              <td>
                                {grow(Name + ' ' + label, value[key], max, value[key], v =>
                                  setCertificate(Code, key, v)
                                )}
                              </td>
                            );
                            return (
                              <tr key={Code}>
                                <th scope="row">{Name}</th>
                                {detailed && (
                                  <td>
                                    <select
                                      aria-label={Name + ' status'}
                                      value={value.CertStatus}
                                      disabled={disabled}
                                      onChange={e => setCertificate(Code, 'CertStatus', e.target.value)}
                                    >
                                      <option value="">Not recorded</option>
                                      {options.certificateStatuses.map(s => (
                                        <option key={s}>{s}</option>
                                      ))}
                                    </select>
                                  </td>
                                )}
                                <td>
                                  <input
                                    type="date"
                                    aria-label={Name + ' expiry date'}
                                    value={value.ExpiryDate}
                                    disabled={disabled}
                                    onChange={e => setCertificate(Code, 'ExpiryDate', e.target.value)}
                                  />
                                </td>
                                <td className="ingredient-validity">{state && <Badge value={state} />}</td>
                                {detailed && text('Agency', 'agency', 300)}
                                {detailed && text('CertName', 'name on certificate', 300)}
                                {text('Note', 'note', 2000)}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })}
              {section('Other', area('OtherCertificates', 'Other certificates', 2000, 2))}
            </>
          )}
          {tab === 'Markets' &&
            section(
              'Compliance and labelling',
              <>
                {area('MarketComply', 'Complies with markets', 4000, 5)}
                {area('MarketNotComply', 'Does not comply with markets', 4000, 2)}
                {area('Dosage', 'Dosage', 4000, 3)}
                {area('LabelName', 'Declaring name (on label)', 4000, 5)}
              </>
            )}
        </div>
        <footer>
          <button type="button" onClick={close}>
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
          onSaved={async (records: Row[]) => {
            setVendor(false);
            const next = await loadIngredientOptions();
            setOptions(next);
            if (records[0]?.ID) chooseSupplier(String(records[0].ID), next.suppliers);
          }}
        />
      )}
    </Modal>
  );
}
