import {tareBasisLabel} from './tare-basis';
import {AddMasterButton, canCreateMaster} from './add-master-button';
import {InlineMasterCreate} from './inline-master-create';
import {useSession} from './session';
import {useEffect, useState} from 'react';
import {call, date, type Row} from './api';
import {Modal, ErrorNote, InfoTip, Notification, Badge} from './ui';
import {timestamp} from './datetime';
import {IconButton} from './icons';
import './pkg-pricing.css';
import {decimalDisplay} from './number-format';
import {type GeometryMetrics} from './response-efficiency';

export type PricingComponent = {
  PriceID: number;
  PriceRowVersion: string;
  Quantity: string;
  DimensionID: number | null;
  DimensionRowVersion: string | null;
  D1: string | null;
  D2: string | null;
  D3: string | null;
};
type ParentGeometry = {
  DimensionID: number | null;
  DimensionRowVersion: string | null;
  D1: string | null;
  D2: string | null;
  D3: string | null;
};
export type PricingCalculation = Partial<ParentGeometry> & {
  PackagingOrder: 'Primary' | 'Secondary' | 'Tertiary' | 'Quaternary';
  LayerCount?: number;
  PackagingTypeID: number;
  SquareMeterUoMID: number | null;
  ReferencePricingMasterID?: number | null;
  components: PricingComponent[];
  Fingerprint?: string;
};
type Options = {
  parentType?: Row;
  isMixChild?: boolean;
  materials: (Row & {CopiedDimensions?: ParentGeometry})[];
  dimensions: Row[];
  uoms: Row[];
  types: (Row & {AncestorIDs: number[]})[];
  saved: Row[];
  savedComponents: Row[];
  componentSnapshot?: Row | null;
};
export type PricingResult = {
  FinalMOQ: string;
  UnitPrice: string;
  CurrencyCode: string;
  UnitUSDPrice: string | null;
  Fingerprint: string;
  Tare?: {KG: string | null; Missing: string[]};
  FinalLayerHeightMM?: string | null;
  ParentGeometryMetrics?: GeometryMetrics;
  ParentDimension?: Row | null;
  ParentMeasurements?: Row;
  components: (Row & Geometry)[];
};
type Result = PricingResult;
type Geometry = {
  PriceID: number;
  Factor: string | null;
  ReverseFactor: string | null;
  SourceUoMCode: string;
  TargetUoMCode: string | null;
  AreaPerMaterial: string | null;
  AreaPerProductUnit: string | null;
  AreaStatus: string | null;
  ConversionStatus: string | null;
};
const fmt = (v: unknown) => decimalDisplay(v, 9) ?? '—';
const conversionFmt = (v: unknown) => {
  const shown = decimalDisplay(v, 9);
  return shown === '0' && Number(v) > 0 ? (decimalDisplay(v, 18) ?? '—') : (shown ?? '—');
};
const effectiveDate = (p: Row) =>
  p.EffectiveFrom ? date(p.EffectiveFrom) + ' → ' + (p.EffectiveTo ? date(p.EffectiveTo) : 'Open-ended') : '—';
const validMeasurement = (v: string | null) => v === null || (/^\d{1,12}(\.\d{1,6})?$/.test(v) && Number(v) > 0);
const materialLabel = (p: Row) =>
  String(p.MaterialCode) + ' — ' + String(p.MaterialName) + ' · ' + String(p.PackagingType);
const seed = (p: Row): PricingComponent => ({
  PriceID: Number(p.PriceID),
  PriceRowVersion: String(p.PriceRowVersion),
  Quantity: '1',
  DimensionID: null,
  DimensionRowVersion: null,
  D1: null,
  D2: null,
  D3: null
});
const dimensionLabel = (d: Row) =>
  String(d.PackagingType) +
  ' · ' +
  ['D1', 'D2', 'D3']
    .filter(k => d[k + 'Name'])
    .map(k => String(d[k + 'Name']))
    .join(' / ');
const snapshotLabel = (s: Row | undefined | null) =>
  s ? 'Saved pricing #' + String(s.ID) + ' · ' + String(s.CreatedAt) : 'Previous saved calculation';
function dimensionChoices(data: Options, price: Row): Row[] {
  const ancestors = data.types.find(t => Number(t.ID) === Number(price.PackagingTypeID))?.AncestorIDs || [];
  return data.dimensions.filter(d => ancestors.includes(Number(d.PackagingTypeID)));
}
function previousComponent(components: Row[], price: Row): Row | undefined {
  const exact = components.find(c => Number(c.CurrentPriceID ?? c.PriceID) === Number(price.PriceID));
  if (exact) return exact;
  // Compare a replaced price tier only when its material/vendor/basis/tier is unambiguous.
  const matches = components.filter(
    c =>
      Number(c.MaterialID) === Number(price.MaterialID) &&
      c.VendorID === price.VendorID &&
      c.CurrencyCode === price.CurrencyCode &&
      c.PriceUoM === price.PriceUoM &&
      Number(c.VendorMOQ) === Number(price.VendorMOQ) &&
      Number(c.QuantityTo) === Number(price.QuantityTo)
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function pricingResponseValues(input: PricingCalculation, result: PricingResult): Record<string, string> {
  const price: Record<string, string> =
    input.PackagingOrder === 'Primary'
      ? {
          FirstPMMOQ: result.FinalMOQ,
          PrimaryPricePerUnit: result.UnitPrice,
          PrimaryPriceCurrencyCode: result.CurrencyCode
        }
      : input.PackagingOrder === 'Secondary'
        ? {
            SecondPMMOQ: result.FinalMOQ,
            SecondaryPricePerUnit: result.UnitPrice,
            SecondaryPriceCurrencyCode: result.CurrencyCode
          }
        : input.PackagingOrder === 'Tertiary'
          ? {
              ThirdPMMOQ: result.FinalMOQ,
              TertiaryPricePerUnit: result.UnitPrice,
              TertiaryPriceCurrencyCode: result.CurrencyCode
            }
          : {
              FourthPMMOQ: result.FinalMOQ,
              QuaternaryPricePerUnit: result.UnitPrice,
              QuaternaryPriceCurrencyCode: result.CurrencyCode
            };
  return {
    LoadPlanJSON: '',
    ContainerPlansJSON: '{}',
    ...price,
    ...(result.FinalLayerHeightMM != null ? {HeightMM: result.FinalLayerHeightMM} : {})
  };
}

const blankParent: ParentGeometry = {DimensionID: null, DimensionRowVersion: null, D1: null, D2: null, D3: null};
function restoredParent(input: PricingCalculation | undefined, data: Options, typeID: number): ParentGeometry {
  const parents = data.dimensions.filter(d => Number(d.PackagingTypeID) === typeID);
  const selected =
    parents.find(d => Number(d.ID) === input?.DimensionID) ?? (parents.length === 1 ? parents[0] : undefined);
  // Legacy component measurements stay in history; explicitly re-enter them at parent level.
  const current =
    selected && input?.DimensionID === Number(selected.ID) && input.DimensionRowVersion === String(selected.RowVersion);
  return selected
    ? {
        DimensionID: Number(selected.ID),
        DimensionRowVersion: String(selected.RowVersion),
        D1: current ? (input?.D1 ?? null) : null,
        D2: current ? (input?.D2 ?? null) : null,
        D3: current ? (input?.D3 ?? null) : null
      }
    : blankParent;
}

export function PkgPricing({
  itemID,
  order,
  typeID,
  layerCount = 2,
  displayOrder = order,
  referenceSetup,
  initial,
  initialResult,
  editable = true,
  onClose,
  onApply
}: {
  itemID: number;
  order: 'Primary' | 'Secondary' | 'Tertiary' | 'Quaternary';
  typeID: number;
  layerCount?: number;
  displayOrder?: string;
  referenceSetup?: {input?: PricingCalculation | null; materials?: Row[]};
  initial?: PricingCalculation;
  initialResult?: PricingResult;
  editable?: boolean;
  onClose: () => void;
  onApply: (input: PricingCalculation, result: Result) => void;
}) {
  const session = useSession(),
    [newPriceMaterial, setNewPriceMaterial] = useState<string | null>(null),
    [catalogRevision, setCatalogRevision] = useState(0);
  const [options, setOptions] = useState<Options | null>(null),
    [lines, setLines] = useState<PricingComponent[]>([]),
    [areaUnit, setAreaUnit] = useState('');
  const [parent, setParent] = useState<ParentGeometry>(blankParent);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [result, setResult] = useState<Result | null>(null),
    [search, setSearch] = useState(''),
    [dirty, setDirty] = useState(false);
  const [referenceID, setReferenceID] = useState<number | null>(null),
    [unavailable, setUnavailable] = useState<Row[]>(
      Array.isArray(referenceSetup?.materials) && Number(referenceSetup?.input?.PackagingTypeID) === typeID
        ? referenceSetup.materials.filter((m: Row) => !m.PriceID)
        : []
    );
  const [previousComponents, setPreviousComponents] = useState<Row[]>([]),
    [previousSource, setPreviousSource] = useState('');
  const [geometry, setGeometry] = useState<{key: string; rows: Geometry[]; error: string; loading: boolean}>({
    key: '',
    rows: [],
    error: '',
    loading: false
  });

  useEffect(() => {
    let active = true;
    setBusy(true);
    call<Options>(
      '/api/packaging/items/' + itemID + '/pricing?packaging_type_id=' + typeID + '&packaging_order=' + order
    )
      .then(data => {
        if (!active) return;
        setOptions(data);
        if (catalogRevision > 0) {
          setLines(current =>
            current.map(c => {
              const p = data.materials.find(p => Number(p.PriceID) === c.PriceID);
              return p ? {...c, PriceRowVersion: String(p.PriceRowVersion)} : c;
            })
          );
          setResult(null);
          setDirty(true);
          return;
        }
        const applied = initialResult && initial?.Fingerprint === initialResult.Fingerprint;
        setPreviousComponents(applied ? initialResult.components : data.savedComponents || []);
        setPreviousSource(applied ? 'Last applied calculation (not saved yet)' : snapshotLabel(data.componentSnapshot));
        const unit = data.uoms.find(
          u => u.IsSquareMeter || ['m2', 'm²', 'sqm'].includes(String(u.UoMCode).toLowerCase())
        );
        setAreaUnit(String(unit?.ID ?? ''));
        const saved = data.saved.find(s => s.IsCurrent && Number(s.PackagingTypeID) === typeID);
        const copied = referenceSetup?.input;
        const prior =
          initial ??
          (copied?.PackagingTypeID === typeID ? copied : undefined) ??
          (saved?.InputJSON ? (JSON.parse(String(saved.InputJSON)) as PricingCalculation) : undefined);
        setParent(restoredParent(prior, data, typeID));
        if (prior?.components.some(c => c.D1 || c.D2 || c.D3))
          setError(
            'This older setup stored child measurements. Enter them once in Parent dimensions; the saved history is unchanged.'
          );
        else if (
          prior?.DimensionID &&
          String(data.dimensions.find(d => Number(d.ID) === prior.DimensionID)?.RowVersion) !==
            prior.DimensionRowVersion
        )
          setError('Parent dimension definition changed. Re-enter parent measurements.');
        if (prior) {
          const previous = prior ?? (JSON.parse(String(saved!.InputJSON)) as PricingCalculation);
          setReferenceID(previous.ReferencePricingMasterID ?? null);
          setLines(
            previous.components
              .filter(c => data.materials.some(p => Number(p.PriceID) === c.PriceID))
              .map(c => {
                const price = data.materials.find(p => Number(p.PriceID) === c.PriceID)!,
                  dimension = dimensionChoices(data, price).find(d => Number(d.ID) === c.DimensionID);
                const changed =
                  c.DimensionID !== null && (!dimension || String(dimension.RowVersion) !== c.DimensionRowVersion);
                if (changed) setError('Dimension definitions changed. Re-enter measurements before recalculating.');
                return {
                  ...c,
                  PriceRowVersion: String(price.PriceRowVersion),
                  DimensionID: dimension && !changed && dimension.ParentDimensionID != null ? c.DimensionID : null,
                  DimensionRowVersion:
                    dimension && !changed && dimension.ParentDimensionID != null ? String(dimension.RowVersion) : null,
                  D1: null,
                  D2: null,
                  D3: null
                };
              })
          );
          setAreaUnit(String(previous.SquareMeterUoMID ?? unit?.ID ?? ''));
        }
      })
      .catch(e => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [itemID, typeID, order, catalogRevision]);
  function close() {
    if (!busy && (!dirty || window.confirm('Discard calculator changes?'))) onClose();
  }
  function invalidate() {
    setResult(null);
    setDirty(true);
    setError('');
  }
  function change(index: number, patch: Partial<PricingComponent>) {
    invalidate();
    setLines(xs => xs.map((x, i) => (i === index ? {...x, ...patch} : x)));
  }
  function add(p: Row) {
    if (
      lines.length &&
      (options?.parentType?.CopyDim ||
        p.CopyDim ||
        lines.some(c => options?.materials.find(m => Number(m.PriceID) === c.PriceID)?.CopyDim))
    )
      return;
    invalidate();
    setLines(xs => [...xs, seed(p)]);
  }
  const copyDim =
    !!options?.parentType?.CopyDim ||
    !!(referenceSetup?.materials?.length === 1 && referenceSetup.materials[0].CopyDim) ||
    lines.some(c => !!options?.materials.find(p => Number(p.PriceID) === c.PriceID)?.CopyDim);
  const copyPrice =
    lines.length === 1 ? options?.materials.find(p => Number(p.PriceID) === lines[0].PriceID) : undefined;
  useEffect(() => {
    if (copyDim) {
      setResult(null);
      const copied = referenceSetup?.input;
      setParent(
        copyPrice?.CopiedDimensions ||
          (options && copied?.PackagingTypeID === typeID ? restoredParent(copied, options, typeID) : blankParent)
      );
    }
  }, [copyDim, copyPrice, options, referenceSetup, typeID]);
  const parentDimensions = options?.dimensions.filter(d => Number(d.PackagingTypeID) === typeID) || [];
  const parentDefinition = parentDimensions.find(d => Number(d.ID) === parent.DimensionID);
  const shipping = !!options?.parentType?.Shipping;
  const heightRequired =
    shipping &&
    !options?.isMixChild &&
    ['Primary', 'Secondary', 'Tertiary', 'Quaternary'].indexOf(order) + 1 === layerCount;
  const hasArea = lines.some(
    c => options?.materials.find(p => Number(p.PriceID) === c.PriceID)?.CalculationBasis === 'Square meter'
  );
  const geometryRequest = JSON.stringify({
    PackagingOrder: order,
    PackagingTypeID: typeID,
    SquareMeterUoMID: Number(areaUnit) || null,
    ...parent,
    components: lines.filter(
      c =>
        options?.materials.find(p => Number(p.PriceID) === c.PriceID)?.CalculationBasis === 'Square meter' &&
        validMeasurement(c.Quantity) &&
        (['D1', 'D2', 'D3'] as const).every(k => validMeasurement(parent[k]))
    )
  });
  useEffect(() => {
    const input = JSON.parse(geometryRequest) as PricingCalculation;
    if (!input.components.length) return;
    let active = true;
    setGeometry({key: geometryRequest, rows: [], error: '', loading: true});
    const timer = window.setTimeout(() => {
      call<{components: Geometry[]}>('/api/packaging/items/' + itemID + '/pricing/geometry', input)
        .then(reply => {
          if (active) setGeometry({key: geometryRequest, rows: reply.components, error: '', loading: false});
        })
        .catch(e => {
          if (active) setGeometry({key: geometryRequest, rows: [], error: (e as Error).message, loading: false});
        });
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [itemID, geometryRequest]);
  const missingMaterials = unavailable.filter(
    m =>
      !lines.some(
        line =>
          Number(options?.materials.find(p => Number(p.PriceID) === line.PriceID)?.MaterialID) === Number(m.MaterialID)
      )
  );
  function payload(): PricingCalculation {
    return {
      PackagingOrder: order,
      LayerCount: layerCount,
      PackagingTypeID: typeID,
      SquareMeterUoMID: hasArea ? Number(areaUnit) || null : null,
      ReferencePricingMasterID: referenceID,
      ...parent,
      components: lines
    };
  }
  async function calculate() {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (copyDim && (lines.length !== 1 || copyPrice?.CopyDimensionError))
        throw new Error(
          String(copyPrice?.CopyDimensionError || 'Copy Dim. requires exactly one material with maintained dimensions.')
        );
      if (heightRequired && !parent.D3)
        throw new Error('Enter the parent D3 Height for the last confirmed packaging layer.');
      const reply = await call<{calculation: Result}>('/api/packaging/items/' + itemID + '/pricing/preview', payload());
      setResult(reply.calculation);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal label={displayOrder + ' Pricing Calculator'} className="dialog pkg-pricing-dialog" onClose={close}>
      <div
        className="pricing-calculator-layout"
        onKeyDown={e => {
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
            e.preventDefault();
            if (lines.length && !busy && !missingMaterials.length) void calculate();
          }
        }}
      >
        {newPriceMaterial !== null && (
          <InlineMasterCreate
            entity="prices"
            initialValues={newPriceMaterial ? {MaterialID: newPriceMaterial} : {}}
            lockedFields={newPriceMaterial ? ['MaterialID'] : []}
            onClose={() => setNewPriceMaterial(null)}
            onSaved={() => {
              setNewPriceMaterial(null);
              invalidate();
              setCatalogRevision(v => v + 1);
            }}
          />
        )}
        <header className="customer-editor-heading">
          <h2>
            {displayOrder} Pricing Calculator
            <InfoTip
              text={
                'Effective prices today (UTC), from active child types. Quantity from is used as vendor MOQ. Quantities and totals are per one ' +
                order.toLowerCase() +
                ' packaging unit. Apply, then save the response to store the snapshot.'
              }
            />
          </h2>
          <IconButton icon="close" label="Close pricing calculator" disabled={busy} onClick={close} />
        </header>

        <div className="pricing-calculator-body">
          <ErrorNote value={error} />
          {!options ? (
            <p>Loading materials…</p>
          ) : (
            <>
              {missingMaterials.length > 0 && (
                <section className="panel" aria-label="Copied materials without pricing">
                  <strong>Copied materials — price blank</strong>
                  {missingMaterials.map((r, i) => (
                    <p key={i}>
                      {String(r.MaterialCode)} — {String(r.MaterialName)}: no applicable price.{' '}
                      {canCreateMaster(session, 'prices') && (
                        <AddMasterButton entity="prices" onClick={() => setNewPriceMaterial(String(r.MaterialID))} />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          invalidate();
                          setUnavailable(xs => xs.filter(x => x !== r));
                        }}
                      >
                        Remove copied material
                      </button>
                    </p>
                  ))}
                  <p>Maintain an applicable price, then add the material from the list before calculating.</p>
                </section>
              )}

              <section className="panel" aria-label="Parent dimensions">
                <h3>
                  {copyDim ? 'Final dimensions (copied)' : 'Parent dimensions'}
                  {shipping && (
                    <InfoTip text="Shipping D3 is Height. It is required only for the last confirmed packaging layer of a normal or mix parent Product, where it supplies Shipping height (mm). Mix children and intermediate layers need it only when a component formula uses D3." />
                  )}
                </h3>
                {copyDim ? (
                  <p aria-label="Copied final dimensions">
                    {parentDefinition ? dimensionLabel(parentDefinition) + ': ' : ''}
                    {(['D1', 'D2', 'D3'] as const)
                      .filter(k => parent[k] != null)
                      .map(k => fmt(parent[k]) + ' ' + String(parentDefinition?.[k + 'Unit'] ?? ''))
                      .join(' × ') || 'Select a material to copy its dimensions.'}
                  </p>
                ) : (
                  <div className="pricing-entry-grid">
                    <label>
                      Parent dimension definition
                      <select
                        aria-label="Parent dimension definition"
                        value={parent.DimensionID ?? ''}
                        disabled={busy || copyDim}
                        onChange={e => {
                          invalidate();
                          const d = parentDimensions.find(d => String(d.ID) === e.target.value);
                          setParent(
                            d
                              ? {...blankParent, DimensionID: Number(d.ID), DimensionRowVersion: String(d.RowVersion)}
                              : blankParent
                          );
                          setLines(xs => xs.map(x => ({...x, DimensionID: null, DimensionRowVersion: null})));
                        }}
                      >
                        <option value="">Choose parent definition</option>
                        {parentDimensions.map(d => (
                          <option key={String(d.ID)} value={String(d.ID)}>
                            {dimensionLabel(d)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {parentDefinition &&
                      (['D1', 'D2', 'D3'] as const)
                        .filter(k => parentDefinition[k + 'Name'])
                        .map(k => (
                          <label key={k}>
                            {k +
                              ' — ' +
                              (shipping && k === 'D3' ? 'Height' : String(parentDefinition[k + 'Name'])) +
                              ' (' +
                              String(parentDefinition[k + 'Unit']) +
                              ')' +
                              (heightRequired && k === 'D3' ? ' *' : '')}
                            <input
                              aria-label={'Parent ' + k}
                              type="number"
                              min="0.000001"
                              step="0.000001"
                              required={heightRequired && k === 'D3'}
                              disabled={busy || copyDim}
                              value={parent[k] ?? ''}
                              onChange={e => {
                                invalidate();
                                setParent(p => ({...p, [k]: e.target.value || null}));
                              }}
                            />
                          </label>
                        ))}
                  </div>
                )}
                {!parentDimensions.length && (
                  <p className="muted">
                    Maintain a dimension definition on the parent Packaging Type before entering measurements.
                  </p>
                )}
                {copyDim && (
                  <p className="muted">
                    Copy Dim.: select exactly one material. Final dimensions are copied from its Packaging Material
                    record and cannot be entered manually.
                  </p>
                )}
                {copyPrice?.CopyDimensionError && <p role="alert">{String(copyPrice.CopyDimensionError)}</p>}
                <p className="muted">
                  Parent measurements feed each child's Convert from parent fx. Occupied m²/m³ describe shipping space
                  only. Material measurements are maintained once in Packaging Material.
                </p>
              </section>
              <label>
                Find material
                <span className="pricing-type-field">
                  <input
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder="Material code, name or type"
                  />
                  {canCreateMaster(session, 'prices') && (
                    <AddMasterButton entity="prices" onClick={() => setNewPriceMaterial('')} />
                  )}
                </span>
              </label>
              <div className="pricing-catalog">
                <table>
                  <thead>
                    <tr>
                      <th>Select</th>
                      <th>Material / child type</th>
                      <th>Basis</th>
                      <th>Tare weight</th>
                      <th>Vendor</th>
                      <th>Effective price</th>
                      <th>Effective date</th>
                      <th>Vendor MOQ</th>
                      <th>Quantity to (exclusive)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {options.materials
                      .filter(p => materialLabel(p).toLowerCase().includes(search.toLowerCase()))
                      .map((p, i) => (
                        <tr key={String(p.PriceID ?? 'none-' + p.MaterialID) + '-' + i}>
                          <td>
                            <IconButton
                              icon="plus"
                              label={'Add ' + String(p.MaterialCode) + ' price ' + String(p.PriceID ?? 'unavailable')}
                              disabled={
                                busy ||
                                !p.PriceID ||
                                p.CalculationBasis === 'Volume' ||
                                lines.some(l => l.PriceID === Number(p.PriceID)) ||
                                (lines.length > 0 && (copyDim || !!p.CopyDim)) ||
                                !!p.CopyDimensionError
                              }
                              onClick={() => add(p)}
                            />
                          </td>
                          <td>
                            {materialLabel(p)}
                            {canCreateMaster(session, 'prices') && (
                              <AddMasterButton
                                entity="prices"
                                selectedValue={p.PriceID as number | undefined}
                                onEdited={() => {
                                  invalidate();
                                  setCatalogRevision(v => v + 1);
                                }}
                                onClick={() => setNewPriceMaterial(String(p.MaterialID))}
                              />
                            )}{' '}
                            {p.CopyDimensionError && <small role="alert">{String(p.CopyDimensionError)}</small>}
                          </td>
                          <td>{String(p.CalculationBasis)}</td>
                          <td style={{whiteSpace: 'nowrap'}}>
                            {p.TareWeight != null && p.TareWeightBasis
                              ? fmt(p.TareWeight) + ' ' + tareBasisLabel(p.TareWeightBasis, p.UnitOfMeasure)
                              : '—'}
                          </td>
                          <td>{String(p.VendorName ?? 'No vendor')}</td>
                          <td>
                            {p.PriceID
                              ? fmt(p.UnitPrice) + ' ' + String(p.CurrencyCode) + ' / ' + String(p.PriceUoM)
                              : 'No effective price'}
                          </td>
                          <td className="pricing-effective-date">{effectiveDate(p)}</td>
                          <td>{fmt(p.VendorMOQ)}</td>
                          <td>{fmt(p.QuantityTo)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
                {options.materials.length === 0 && (
                  <p>No active materials for this type. Assign materials and effective prices in the masters.</p>
                )}
              </div>
              {hasArea && (
                <label>
                  Square-meter UoM (formula output)
                  <select
                    aria-label="Square-meter UoM"
                    disabled={busy}
                    value={areaUnit}
                    onChange={e => {
                      invalidate();
                      setAreaUnit(e.target.value);
                    }}
                  >
                    <option value="">Choose the UoM representing m²</option>
                    {options.uoms
                      .filter(
                        u =>
                          u.IsSquareMeter ||
                          ['m2', 'm²', 'm^2', 'sqm', 'sq m'].includes(String(u.UoMCode).toLowerCase())
                      )
                      .map(u => (
                        <option key={String(u.ID)} value={String(u.ID)}>
                          {String(u.UoMCode)} — {String(u.UoMName ?? '')}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <div className="pricing-components">
                {lines.map((line, index) => {
                  const price = options.materials.find(p => Number(p.PriceID) === line.PriceID)!;
                  const dimensions = dimensionChoices(options, price).filter(
                    d =>
                      Number(d.ParentDimensionID) === parent.DimensionID &&
                      Number(d.PackagingTypeID) === Number(price.PackagingTypeID)
                  );
                  const childDefinition =
                    dimensions.find(d => Number(d.ID) === line.DimensionID) ??
                    (dimensions.length === 1 ? dimensions[0] : undefined);
                  const supplierDefinition = options.dimensions.find(
                    d => Number(d.ID) === Number(price.SupplierDimensionID)
                  );
                  const computed = result?.components[index];
                  const previous = previousComponent(previousComponents, price);
                  const live =
                    computed?.Factor != null
                      ? computed
                      : geometry.key === geometryRequest
                        ? geometry.rows.find(g => g.PriceID === line.PriceID)
                        : undefined;
                  const liveError = !computed && geometry.key === geometryRequest ? geometry.error : '';
                  const geometryPending = !computed && geometry.key === geometryRequest && geometry.loading;
                  return (
                    <section className="panel" key={line.PriceID} aria-label={'Pricing component ' + (index + 1)}>
                      <header>
                        <strong>
                          {index + 1}. {materialLabel(price)}
                        </strong>
                        <IconButton
                          icon="close"
                          label={'Remove component ' + (index + 1)}
                          disabled={busy}
                          onClick={() => {
                            invalidate();
                            setLines(xs => xs.filter((_, i) => i !== index));
                          }}
                        />
                      </header>
                      <div className="pricing-entry-grid">
                        <label>
                          Quantity per product packaging unit
                          <input
                            aria-label={'Component ' + (index + 1) + ' quantity'}
                            type="number"
                            min="0.000001"
                            step={price.CalculationBasis === 'Count' ? '1' : '0.000001'}
                            value={line.Quantity}
                            disabled={busy}
                            onChange={e => change(index, {Quantity: e.target.value})}
                          />
                        </label>
                        {dimensions.length > 1 && (
                          <label>
                            Convert from parent definition
                            <select
                              aria-label={'Component ' + (index + 1) + ' conversion definition'}
                              value={line.DimensionID ?? ''}
                              disabled={busy}
                              onChange={e => {
                                const d = dimensions.find(x => String(x.ID) === e.target.value);
                                change(index, {
                                  DimensionID: d ? Number(d.ID) : null,
                                  DimensionRowVersion: d ? String(d.RowVersion) : null
                                });
                              }}
                            >
                              <option value="">Choose child definition</option>
                              {dimensions.map(d => (
                                <option key={String(d.ID)} value={String(d.ID)}>
                                  {String(d.ConvertFromParentFormula ?? 'Count: 1')} (#{String(d.ID)})
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        {price.CalculationBasis === 'Square meter' && (
                          <label>
                            Material dimensions
                            <span>
                              {['D1', 'D2', 'D3']
                                .filter(k => price['Supplier' + k] != null)
                                .map(k => k + ': ' + fmt(price['Supplier' + k]))
                                .join(' × ') || 'Not maintained; update Packaging Material.'}
                            </span>
                          </label>
                        )}
                        {dimensions.length === 0 && price.CalculationBasis === 'Square meter' && (
                          <p className="muted">
                            No square-meter dimension definition available. Maintain one before calculating.
                          </p>
                        )}
                      </div>
                      <p className="muted">Effective date: {effectiveDate(price)}</p>
                      {parentDefinition && (
                        <p className="muted">
                          Convert from parent fx:{' '}
                          {String(
                            childDefinition?.ConvertFromParentFormula ??
                              (price.CalculationBasis === 'Count' ? '1' : 'Missing child formula')
                          )}
                        </p>
                      )}
                      {supplierDefinition && (
                        <p className="muted">
                          Material yield fx:{' '}
                          {String(supplierDefinition.ConvertFromSupplierFormula ?? 'Missing material formula')}
                        </p>
                      )}
                      {price.CalculationBasis === 'Square meter' && (
                        <section
                          className="pricing-area-details"
                          aria-label={'Component ' + (index + 1) + ' square-meter details'}
                          aria-busy={geometryPending}
                        >
                          <div className="pricing-conversion">
                            <span>Price-UoM conversion</span>
                            <strong>
                              {live?.Factor != null
                                ? '1 ' +
                                  live.SourceUoMCode +
                                  ' = ' +
                                  conversionFmt(live.Factor) +
                                  ' ' +
                                  live.TargetUoMCode +
                                  (live.SourceUoMCode !== live.TargetUoMCode
                                    ? ' · 1 ' +
                                      live.TargetUoMCode +
                                      ' = ' +
                                      conversionFmt(live.ReverseFactor) +
                                      ' ' +
                                      live.SourceUoMCode
                                    : '')
                                : '—'}
                            </strong>
                            <small>
                              {live?.ConversionStatus ||
                                'Supplier dimensions from Packaging Material Pricing; m² prices use factor 1.'}
                            </small>
                          </div>
                          <label>
                            Calculated area per material (m²)
                            <input
                              readOnly
                              aria-label={'Component ' + (index + 1) + ' area per material'}
                              value={live?.AreaPerMaterial != null ? fmt(live.AreaPerMaterial) : ''}
                            />
                          </label>
                          <label>
                            Calculated area per product packaging unit (m²)
                            <input
                              readOnly
                              aria-label={'Component ' + (index + 1) + ' area per packaging unit'}
                              value={live?.AreaPerProductUnit != null ? fmt(live.AreaPerProductUnit) : ''}
                            />
                          </label>
                          {(geometryPending || liveError || live?.AreaStatus || !live) && (
                            <p className="muted">
                              {geometryPending
                                ? 'Calculating area/conversion…'
                                : liveError ||
                                  live?.AreaStatus ||
                                  'Enter a positive quantity and valid dimension measurements.'}
                            </p>
                          )}
                        </section>
                      )}
                      {previous && (
                        <p
                          className="pricing-previous"
                          aria-label={'Component ' + (index + 1) + ' previous calculation'}
                        >
                          Previous calculated price:{' '}
                          <strong>
                            {fmt(previous.ProductUnitPrice)} {String(previous.CurrencyCode)} / packaging unit
                          </strong>{' '}
                          · Quantity: {fmt(previous.Quantity)} · Product MOQ: {fmt(previous.ProductMOQ)}
                          <small>{previousSource}</small>
                        </p>
                      )}
                      {computed && (
                        <p>
                          Price units used: {fmt(computed.Consumption)} · Product MOQ: {fmt(computed.ProductMOQ)} · Unit
                          price: {fmt(computed.ProductUnitPrice)} {String(computed.CurrencyCode)}
                        </p>
                      )}
                    </section>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <div className="pricing-calculator-actions">
          {' '}
          {result && (
            <div className="pricing-total" role="status">
              <strong>Packaging tare: {result.Tare?.KG != null ? fmt(result.Tare.KG) + ' kg' : 'Incomplete'}</strong>
              {!!result.Tare?.Missing.length && <span>Maintain tare for: {result.Tare.Missing.join(', ')}</span>}
              <strong>Final MOQ: {fmt(result.FinalMOQ)}</strong>
              <strong>
                Unit packaging price: {fmt(result.UnitPrice)} {result.CurrencyCode}
              </strong>
              {result.UnitUSDPrice !== null && <span>USD: {fmt(result.UnitUSDPrice)}</span>}
            </div>
          )}
          <div className="actions pricing-calculator-buttons">
            <button
              type="button"
              disabled={busy || !options || lines.length === 0 || unavailable.length > 0}
              onClick={calculate}
            >
              Calculate pricing
            </button>
            {editable && (
              <button
                type="button"
                className="primary"
                disabled={busy || !result || unavailable.length > 0}
                onClick={() => {
                  if (result) onApply({...payload(), Fingerprint: result.Fingerprint}, result);
                }}
              >
                Apply to response
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function PricingSnapshotContext({header}: {header: Row}) {
  let context: {Request?: Row; Product?: Row; ProductGradeVersion?: Row; ProductMixVersion?: Row} = {};
  try {
    if (header.ContextSnapshotJSON) context = JSON.parse(String(header.ContextSnapshotJSON));
  } catch {
    /* Older snapshots have no captured context. */
  }
  return (
    <details>
      <summary>Opportunity item and product versions</summary>
      <p>
        Opportunity item: {String(header.OpportunityItemID ?? 'Not captured')} · Product:{' '}
        {String(context.Request?.ProductCode ?? context.Product?.ProductCode ?? header.ProductID ?? 'Not captured')}
        {context.Request?.ProductName ? ' — ' + String(context.Request.ProductName) : ''}
      </p>
      {context.Request && (
        <p>
          Request: {String(context.Request.RequestNumber)} · Opportunity: {String(context.Request.OpportunityNumber)} ·
          Net weight: {fmt(context.Request.WeightGrams)} g · Shelf life: {fmt(context.Request.ShelfLifeDays)} days
        </p>
      )}
      <p>
        Grade version: {String(context.ProductGradeVersion?.Version ?? header.ProductGradeVersionID ?? 'Not captured')}{' '}
        · Mix version: {String(context.ProductMixVersion?.Version ?? header.ProductMixVersionID ?? 'Not captured')}
      </p>
      {header.SourcePricingMasterID && <p>Reference pricing #{String(header.SourcePricingMasterID)}</p>}
      {!header.ContextSnapshotJSON && (
        <p className="muted">This older snapshot has no captured product-version context.</p>
      )}
    </details>
  );
}

type Dimension = Row & {D1Name?: string; D2Name?: string; D3Name?: string};
const asObject = (value: unknown): Row | null => {
  if (!value) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as Row;
    } catch {
      return null;
    }
  }
  return typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null;
};

/** "Length 240 mm × Width 150 mm": named measurements of a stored dimension definition. */
function measurementText(dimension: unknown, measurements: unknown) {
  const d = asObject(dimension) as Dimension | null,
    m = asObject(measurements);
  if (!m) return null;
  const parts = ['D1', 'D2', 'D3']
    .filter(k => m[k] != null && m[k] !== '')
    .map(k => {
      const name = d?.[k + 'Name'],
        unit = d?.[k + 'Unit'];
      return (name ? String(name) + ' ' : '') + fmt(m[k]) + (unit ? ' ' + String(unit) : '');
    });
  return parts.length ? parts.join(' × ') : null;
}

function dimensionFormula(dimension: unknown) {
  const d = asObject(dimension);
  if (!d) return null;
  const formula = d.ConvertFromParentFormula ?? d.ConvertFromSupplierFormula ?? d.SquareMeterFormula;
  return formula ? String(formula) : null;
}

function exchangeText(c: Row) {
  if (String(c.CurrencyCode) === 'USD') return 'USD';
  return c.ExchangeRateToUSD == null
    ? 'Not needed'
    : fmt(c.ExchangeRateToUSD) + ' ' + String(c.CurrencyCode) + ' / USD';
}

function PricingSnapshotCard({snapshot}: {snapshot: {header: Row; components: Row[]}}) {
  const h = snapshot.header,
    stored = asObject(h.SnapshotJSON) ?? {},
    parent = measurementText(stored.ParentDimension, stored.ParentMeasurements),
    formula = dimensionFormula(stored.ParentDimension);
  return (
    <section
      className="panel pricing-snapshot"
      aria-label={String(h.PackagingOrder) + ' pricing ' + (h.IsCurrent ? 'current' : 'superseded')}
    >
      <header className="pricing-snapshot-head">
        <span className="pricing-snapshot-layer">{String(h.PackagingOrder)}</span>
        <h3>{String(h.PackagingTypeName ?? '')}</h3>
        <Badge value={h.IsCurrent ? 'Current' : 'Superseded'} />
        <span className="pricing-snapshot-saved">
          Saved by {String(h.CreatedByName ?? '—')} · {timestamp(h.CreatedAt) ?? '—'}
        </span>
      </header>
      <dl className="pricing-snapshot-facts">
        <div>
          <dt>Unit price</dt>
          <dd>
            {fmt(h.UnitPrice)} {String(h.CurrencyCode ?? '')}
          </dd>
        </div>
        <div>
          <dt>MOQ</dt>
          <dd>{fmt(h.FinalMOQ)}</dd>
        </div>
        {parent && (
          <div>
            <dt>Parent dimensions</dt>
            <dd>{parent}</dd>
          </div>
        )}
        {formula && (
          <div>
            <dt>Area formula</dt>
            <dd className="mono">{formula}</dd>
          </div>
        )}
      </dl>
      <table className="pricing-snapshot-table" aria-label={String(h.PackagingOrder) + ' materials'}>
        <thead>
          <tr>
            <th>Material</th>
            <th>Vendor</th>
            <th>Quantity / pkg unit</th>
            <th>Area (m²)</th>
            <th>Product MOQ</th>
            <th>Unit price</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.components.map((c, index) => (
            <tr key={index}>
              <td>
                <span className="pricing-material">
                  <strong>{String(c.MaterialCode)}</strong>
                  <span>{String(c.MaterialName ?? '')}</span>
                </span>
              </td>
              <td>{String(c.VendorName ?? 'No vendor')}</td>
              <td>{fmt(c.Quantity)}</td>
              <td>{c.CalculationBasis === 'Count' ? '—' : fmt(c.Area)}</td>
              <td>{fmt(c.ProductMOQ)}</td>
              <td>
                {fmt(c.ProductUnitPrice)} {String(c.CurrencyCode ?? '')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <details className="pricing-snapshot-sources">
        <summary>Price sources and conversions</summary>
        <table aria-label={String(h.PackagingOrder) + ' price sources'}>
          <thead>
            <tr>
              <th>Material</th>
              <th>Vendor price</th>
              <th>Quantity tier</th>
              <th>Valid</th>
              <th>Conversion</th>
              <th>Exchange rate</th>
              <th>Measurements</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.components.map((c, index) => {
              const conversion = asObject(c.Conversion),
                measured = measurementText(c.Dimension, c.Measurements),
                supplier = conversion ? measurementText(conversion.Dimension, conversion.Measurements) : null,
                componentFormula = dimensionFormula(c.Dimension);
              return (
                <tr key={index}>
                  <td>{String(c.MaterialName ?? c.MaterialCode)}</td>
                  <td>
                    {fmt(c.UnitPrice)} {String(c.CurrencyCode ?? '')} / {String(c.PriceUoM ?? '—')}
                  </td>
                  <td>
                    {c.VendorMOQ == null
                      ? '—'
                      : 'From ' + fmt(c.VendorMOQ) + (c.QuantityTo == null ? ' and above' : ' to ' + fmt(c.QuantityTo))}
                  </td>
                  <td>
                    {c.EffectiveFrom
                      ? date(c.EffectiveFrom) + (c.EffectiveTo ? ' – ' + date(c.EffectiveTo) : ' onwards')
                      : 'Not captured'}
                  </td>
                  <td>
                    Factor {fmt(c.Factor)} · uses {fmt(c.Consumption)} {String(c.PriceUoM ?? '')}
                  </td>
                  <td>{exchangeText(c)}</td>
                  <td>
                    {measured ?? '—'}
                    {componentFormula && <small className="mono">{componentFormula}</small>}
                    {supplier && (
                      <small>
                        Supplier (one {String(c.PriceUoM ?? 'unit')}): {supplier}
                      </small>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
      <PricingSnapshotContext header={h} />
    </section>
  );
}

export function PricingHistory({itemID, order, onClose}: {itemID: number; order?: string; onClose: () => void}) {
  const [data, setData] = useState<{header: Row; components: Row[]}[] | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    call<{snapshots: {header: Row; components: Row[]}[]}>('/api/packaging/items/' + itemID + '/pricing/history')
      .then(reply => {
        if (active) setData((reply.snapshots || []).filter(s => !order || s.header.PackagingOrder === order));
      })
      .catch(e => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [itemID, order]);
  const current = (data ?? []).filter(s => s.header.IsCurrent),
    earlier = (data ?? []).filter(s => !s.header.IsCurrent);
  return (
    <Modal
      label="Saved packaging pricing"
      className="dialog pkg-pricing-dialog pricing-history-dialog"
      onClose={onClose}
    >
      <header className="customer-editor-heading">
        <h2>Saved packaging pricing</h2>
        <IconButton icon="close" label="Close saved pricing" onClick={onClose} />
      </header>
      <p className="pricing-history-intro">
        Read only. Saved calculations keep the prices and dimensions used at the time; master changes do not rewrite
        them.
      </p>
      <ErrorNote value={error} />
      {data === null && !error ? (
        <p role="status">Loading snapshots…</p>
      ) : data?.length === 0 ? (
        <p className="empty">No saved calculations for this request item.</p>
      ) : (
        <>
          {current.map(s => (
            <PricingSnapshotCard key={String(s.header.ID)} snapshot={s} />
          ))}
          {earlier.length > 0 && (
            <details className="pricing-history-earlier" open={!current.length}>
              <summary>Earlier calculations ({earlier.length})</summary>
              {earlier.map(s => (
                <PricingSnapshotCard key={String(s.header.ID)} snapshot={s} />
              ))}
            </details>
          )}
        </>
      )}
    </Modal>
  );
}
