import {palletDimensionLabel} from './pallet-label';
import {useState, type ReactNode} from 'react';
import type {Row} from './api';
import {FieldLabel} from './ui';
import {parseMixStructure, mixFormula, type MixStructure} from './mix-structure';
import {requirementFields, type PackagingField, fieldValues, fieldPayload} from './packaging-fields';
import {selectableType, layerCount, packagingOrders, packagingStart, globalOrder} from './packaging-orders';
import {requestedContainerType, shipmentValues} from './shipment-sections';

const logistics = ['PalletStacking', 'MaxPalletHeightMM'];
const choices: Record<string, string[]> = {
  ContainerRequest: ['20DC', '20RC', '40DC', '40HC', '40RHC'],
  ConfigurationRequest: ['Pallet load', 'Floor load', 'Both'],
  PalletStacking: ['Single', 'Double'],
  Transparency: ['Transparent', 'Opaque', 'NA'],
  SecondaryTransparency: ['Transparent', 'Opaque', 'NA'],
  TertiaryTransparency: ['Transparent', 'Opaque', 'NA'],
  QuaternaryTransparency: ['Transparent', 'Opaque', 'NA'],
  PackagingLayerCount: ['1', '2', '3', '4']
};
for (const prefix of ['', 'Secondary', 'Tertiary', 'Quaternary']) {
  choices[prefix + 'RecyclableRequirement'] = ['Yes', 'No', 'NA'];
  choices[prefix + 'RecycledContent'] = ['Yes', 'No', 'NA'];
  choices[prefix + 'MetalizedAluminum'] = ['Metalized', 'Aluminum', 'NA'];
}
export const webRequirementFields: PackagingField[] = [
  {key: 'PalletSpecialComments', label: 'Pallet special comments', max: 1000, parentOnly: true},
  ...requirementFields.filter(f => !['PackagingType', 'ShelfLifeDays', 'MaxPalletHeightM'].includes(f.key)),
  {key: 'MaxPalletHeightMM', label: 'Max pallet height (mm)', numeric: true, integer: true, parentOnly: true},
  ...['Secondary', 'Tertiary', 'Quaternary'].flatMap(layer => [
    {key: layer + 'RecyclableRequirement', label: layer + ' recyclable requirement', max: 200},
    {key: layer + 'RecycledContent', label: layer + ' recycled content', max: 200},
    {key: layer + 'MetalizedAluminum', label: layer + ' metalized / aluminum', max: 100},
    {key: layer + 'SpecialComments', label: layer + ' special comments', max: 1000}
  ]),
  {key: 'PrimaryTypeID', label: 'Primary Type'},
  {key: 'SecondaryTypeID', label: 'Secondary Type'},
  {key: 'SecondaryTransparency', label: 'Secondary Transparent / opaque'},
  {key: 'NumberOfPrimary', label: 'Number of Primary', numeric: true, integer: true},
  {key: 'PackagingLayerCount', label: 'Requested packaging layers', numeric: true, integer: true},
  {key: 'TertiaryTypeID', label: 'Tertiary Type'},
  {key: 'TertiaryTransparency', label: 'Tertiary Transparent / opaque'},
  {key: 'NumberOfSecondary', label: 'Number of Secondary', numeric: true, integer: true},
  {key: 'QuaternaryTypeID', label: 'Quaternary Type'},
  {key: 'QuaternaryTransparency', label: 'Quaternary Transparent / opaque'},
  {key: 'NumberOfTertiary', label: 'Number of Tertiary', numeric: true, integer: true}
];
export const webRequirementFieldsFor = (child: boolean) =>
  webRequirementFields.filter(f => !child || (!f.parentOnly && f.key !== 'ConfigurationRequest'));
export const webRequirementValues = (row?: Row) => ({
  ...fieldValues(row, webRequirementFields),
  ContainerRequest:
    requestedContainerType(fieldValues(row, webRequirementFields), shipmentValues(row?.ShipmentCostInfo)) ||
    String(row?.ContainerRequest ?? ''),
  ShelfLifeDays: String(row?.ShelfLifeDays ?? ''),
  MaxPalletHeightMM: String(
    row?.MaxPalletHeightMM ?? (row?.MaxPalletHeightM == null ? '' : Math.round(Number(row.MaxPalletHeightM) * 1000))
  ),
  PackagingLayerCount: String(row?.PackagingLayerCount ?? row?.RequestedLayerCount ?? 2)
});
const orderFor = (key: string) =>
  key === 'PrimaryTypeID'
    ? 'Primary'
    : key === 'SecondaryTypeID'
      ? 'Secondary'
      : key === 'TertiaryTypeID'
        ? 'Tertiary'
        : key === 'QuaternaryTypeID'
          ? 'Quaternary'
          : null;
function requirementActive(key: string, values: Record<string, string>) {
  const layers = layerCount(values.PackagingLayerCount);
  return !(
    (layers < 2 && (key.startsWith('Secondary') || key === 'NumberOfPrimary')) ||
    (layers < 3 && (key.startsWith('Tertiary') || key === 'NumberOfSecondary')) ||
    (layers < 4 && (key.startsWith('Quaternary') || key === 'NumberOfTertiary'))
  );
}
export function copyWebRequirements(
  target: Record<string, string>,
  source: Record<string, string>,
  targetChild: boolean,
  sourceChild: boolean
) {
  const result = {...target},
    sourceKeys = new Set(webRequirementFieldsFor(sourceChild).map(f => f.key));
  for (const field of webRequirementFieldsFor(targetChild))
    if (sourceKeys.has(field.key)) result[field.key] = source[field.key] || '';
  if (result.ConfigurationRequest === 'Floor load') for (const key of logistics) result[key] = '';
  return result;
}
export function webRequirementPayload(values: Record<string, string>, child: boolean) {
  const payload = fieldPayload(values, webRequirementFieldsFor(child));
  for (const key of Object.keys(payload)) if (!requirementActive(key, values)) payload[key] = null;
  if (values.ConfigurationRequest === 'Floor load')
    for (const key of logistics) if (key in payload) payload[key] = null;
  return {...payload, WebPackagingRequirements: true};
}
export function requirementError(
  values: Record<string, string>,
  original: Record<string, string> | undefined,
  types: Row[],
  pallets: Row[],
  child: boolean,
  mixParent = false,
  start = 1
) {
  if (layerCount(values.PackagingLayerCount) > Math.min(child ? 3 : 4, 5 - start))
    return 'Child and parent packaging together cannot exceed four layers; reserve at least one parent layer.';
  const fields = webRequirementFieldsFor(child).filter(
    f =>
      requirementActive(f.key, values) && (values.ConfigurationRequest !== 'Floor load' || !logistics.includes(f.key))
  );
  for (const f of fields) {
    const value = values[f.key]?.trim() || '';
    if (!value) continue;
    if (choices[f.key] && !choices[f.key].includes(value) && value !== original?.[f.key])
      return 'Choose a valid ' + f.label + '.';
    if (f.key === 'MaxPalletHeightMM' && (!/^\d{1,9}$/.test(value) || Number(value) <= 0))
      return 'Use a positive whole Max pallet height in millimeters.';
    if (
      f.numeric &&
      (!/^\d+(\.\d+)?$/.test(value) ||
        (f.integer && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647)))
    )
      return 'Check ' + f.label + '.';
    if (f.key === 'PalletSize' && value !== original?.PalletSize && !pallets.some(p => p.PalletSize === value))
      return 'Choose an active pallet footprint from Packaging Pricing.';
    const order = orderFor(f.key);
    if (
      order &&
      (value !== original?.[f.key] ||
        layerCount(values.PackagingLayerCount) !== layerCount(original?.PackagingLayerCount)) &&
      !types.some(
        t =>
          String(t.ID) === value &&
          selectableType(t, order, values.PackagingLayerCount, child, mixParent, start) &&
          t.ParentTypeID == null &&
          t.Status !== 'Block'
      )
    )
      return 'Choose an active top-level ' + f.label + '.';
  }
  return '';
}

export function RequirementSections({
  values,
  types = [],
  pallets = [],
  child = false,
  showShipment = true,
  onChange,
  row,
  mix,
  view = 'all',
  compact = false,
  sample
}: {
  values: Record<string, string>;
  types?: Row[];
  pallets?: Row[];
  child?: boolean;
  showShipment?: boolean;
  shelfLife?: unknown;
  onChange?: (key: string, value: string) => void;
  row?: Row;
  mix?: MixStructure | null;
  view?: 'all' | 'packaging' | 'palletization';
  compact?: boolean;
  /** "Sample required" beside the requested layers: a tick box, or the mark when read-only. */
  sample?: ReactNode;
}) {
  const readOnly = !onChange;
  const structure = child ? null : (mix ?? parseMixStructure(row?.ProductMixSnapshot ?? row?.MixStructure));
  const mixParent = !!structure,
    start = Number(row?.RequestedPackagingLayerStart) || packagingStart(row);
  const unitLabel = (layer: string) => 'No of ' + globalOrder(layer, start) + ' Unit';
  const unitHelp = mixFormula(structure);
  const layers = layerCount(values.PackagingLayerCount);
  const [selectedLayer, setSelectedLayer] = useState(0);
  const activeLayer = Math.min(selectedLayer, layers - 1);
  function input(key: string, label: string, help?: string, bare = false) {
    const value = values[key] || '';
    if (readOnly) {
      const display = key.endsWith('TypeID') ? row?.[key.replace('ID', 'Name')] : value;
      if (bare)
        return (
          <p
            key={key}
            className={
              'packing-cell-value' +
              (['NumberOfPrimary', 'NumberOfSecondary', 'NumberOfTertiary'].includes(key)
                ? ' packing-fixed-quantity'
                : '')
            }
            title={String(display || '')}
          >
            {['NumberOfSecondary', 'NumberOfTertiary'].includes(key) && (
              <span className="packing-multiplier" aria-hidden="true">
                {String.fromCharCode(215)}
              </span>
            )}
            <span>{String(display || '—')}</span>
          </p>
        );
      return (
        <div
          className={'packaging-readonly-field' + (key.endsWith('SpecialComments') ? ' requirement-comments' : '')}
          key={key}
        >
          <FieldLabel help={help}>{label}</FieldLabel>
          <p
            className={
              ['NumberOfPrimary', 'NumberOfSecondary', 'NumberOfTertiary'].includes(key)
                ? 'packing-fixed-quantity'
                : undefined
            }
          >
            {['NumberOfSecondary', 'NumberOfTertiary'].includes(key) && (
              <span className="packing-multiplier" aria-hidden="true">
                {String.fromCharCode(215)}
              </span>
            )}
            <span>{String(display || '—')}</span>
          </p>
        </div>
      );
    }
    const order = orderFor(key);
    const options = order
      ? types
          .filter(
            t =>
              selectableType(t, order, values.PackagingLayerCount, child, mixParent, start) &&
              t.ParentTypeID == null &&
              t.Status !== 'Block'
          )
          .map(t => ({id: String(t.ID), label: String(t.PackagingType)}))
      : key === 'PalletSize'
        ? pallets.map(p => ({id: String(p.PalletSize), label: palletDimensionLabel(p)}))
        : choices[key]
            ?.filter(v => key !== 'PackagingLayerCount' || Number(v) <= Math.min(child ? 3 : 4, 5 - start))
            .map(v => ({
              id: v,
              label:
                key === 'PackagingLayerCount'
                  ? v + ' — ' + packagingOrders.slice(start - 1, start + Number(v) - 1).join(' + ')
                  : v
            }));
    const Wrapper = bare ? 'span' : 'label';
    return (
      <Wrapper
        key={key}
        className={
          (bare ? 'packing-cell-control' : '') +
          (key.endsWith('SpecialComments') ? (bare ? ' ' : '') + 'requirement-comments' : '')
        }
      >
        {!bare && <FieldLabel help={help}>{label}</FieldLabel>}
        {options ? (
          <>
            <select aria-label={label} value={value} onChange={e => onChange!(key, e.target.value)}>
              <option value="">
                {key === 'PalletSize' ? 'Not specified (optional)' : 'Choose ' + label.toLowerCase()}
              </option>
              {value && !options.some(o => o.id === value) && (
                <option value={value} disabled>
                  {String(order ? row?.[order + 'TypeName'] || 'Existing type #' + value : value)} (existing value —
                  unavailable)
                </option>
              )}
              {options.map(o => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            {key === 'PalletSize' && !pallets.length && (
              <small>
                No active pallet dimensions. Maintain Length and Width for a Pallet material in Packaging Pricing.
              </small>
            )}
          </>
        ) : (
          <span className="packing-quantity-input">
            {['NumberOfSecondary', 'NumberOfTertiary'].includes(key) && (
              <span className="packing-multiplier" aria-hidden="true">
                {String.fromCharCode(215)}
              </span>
            )}
            <input
              aria-label={label}
              maxLength={webRequirementFields.find(f => f.key === key)?.max || 24}
              inputMode={
                ['MaxPalletHeightMM', 'NumberOfPrimary', 'NumberOfSecondary'].includes(key) ? 'decimal' : undefined
              }
              value={value}
              onChange={e => onChange!(key, e.target.value)}
            />
          </span>
        )}
      </Wrapper>
    );
  }
  const requirementKeys = ['RecyclableRequirement', 'RecycledContent', 'MetalizedAluminum', 'SpecialComments'],
    requirementLabels = ['Recyclable requirement', 'Recycled content', 'Metalized / aluminum', 'Special comments'];
  const requirements = (prefix: string) => requirementKeys.map((key, i) => input(prefix + key, requirementLabels[i]));
  function packingQuantity(layer: string, index: number, bare = false) {
    if (index < layers - 1)
      return input(
        ['NumberOfPrimary', 'NumberOfSecondary', 'NumberOfTertiary'][index],
        unitLabel(layer),
        unitHelp,
        bare
      );
    if (bare)
      return (
        <p className="packing-cell-value packing-fixed-quantity">
          {index > 0 && (
            <span className="packing-multiplier" aria-hidden="true">
              {String.fromCharCode(215)}
            </span>
          )}
          <span>1</span>
        </p>
      );
    return (
      <div className="packaging-readonly-field">
        <FieldLabel help={unitHelp}>{unitLabel(layer)}</FieldLabel>
        <p className="packing-fixed-quantity">
          {index > 0 && (
            <span className="packing-multiplier" aria-hidden="true">
              {String.fromCharCode(215)}
            </span>
          )}
          <span>1</span>
        </p>
      </div>
    );
  }
  return (
    <div className={'requirement-sections' + (readOnly ? ' requirement-view' : '')}>
      {view !== 'palletization' && (
        <>
          <section aria-label="Packing Way request">
            <div className="response-section-heading">
              <h4>Packing Way</h4>
              <div className="request-layer-choice">
                {input(
                  'PackagingLayerCount',
                  'Requested packaging layers',
                  'Up to four packaging layers across child and parent.'
                )}
              </div>
              {sample}
            </div>
          </section>
          {compact && (
            <div className="opportunity-layer-tabs" role="group" aria-label="Packaging layers">
              {packagingOrders.slice(0, layers).map((layer, i) => (
                <button key={layer} type="button" aria-pressed={activeLayer === i} onClick={() => setSelectedLayer(i)}>
                  {globalOrder(layer, start)}
                </button>
              ))}
            </div>
          )}
          {!compact && (
            <table className="packing-way-table" aria-label="Packing Way layers" data-layers={layers}>
              <colgroup>
                <col className="packing-col-layer" />
                <col className="packing-col-units" />
                <col className="packing-col-type" />
                <col span={4} className="packing-col-choice" />
                <col className="packing-col-comments" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Layer</th>
                  <th scope="col">
                    <FieldLabel help={unitHelp}>Units</FieldLabel>
                  </th>
                  <th scope="col">{readOnly ? 'Requested type' : 'Type'}</th>
                  <th scope="col">Transparent / opaque</th>
                  {requirementLabels.map(label => (
                    <th scope="col" key={label}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {packagingOrders.slice(0, layers).map((layer, i) => {
                  const name = globalOrder(layer, start),
                    prefix = i === 0 ? '' : layer;
                  return (
                    <tr key={layer} data-layer={name} aria-label={layer + ' packaging requirements'}>
                      <th scope="row" title={layer + ' packaging'}>
                        <span className="packaging-layer-symbol">{['I', 'II', 'III', 'IV'][start + i - 1]}</span>
                        <span className="packing-layer-name">{name}</span>
                      </th>
                      <td data-label={unitLabel(layer)}>{packingQuantity(layer, i, true)}</td>
                      <td data-label="Type">
                        {input(
                          layer + 'TypeID',
                          readOnly ? 'Requested ' + name + ' Type' : name + ' Type',
                          undefined,
                          true
                        )}
                      </td>
                      <td data-label="Transparent / opaque">
                        {input(
                          i === 0 ? 'Transparency' : layer + 'Transparency',
                          i === 0 ? 'Transparent / opaque' : layer + ' Transparent / opaque',
                          undefined,
                          true
                        )}
                      </td>
                      {requirementKeys.map((key, k) => (
                        <td key={key} data-label={requirementLabels[k]}>
                          {input(prefix + key, requirementLabels[k], undefined, true)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="packaging-request-layers" data-layers={layers} hidden={!compact}>
            {packagingOrders.slice(0, layers).map((layer, i) =>
              !compact || i !== activeLayer ? null : (
                <section
                  key={layer}
                  aria-label={layer + ' packaging requirements'}
                  data-layer={globalOrder(layer, start)}
                >
                  <h4 aria-label={layer + ' packaging'} title={layer + ' packaging'}>
                    <span className="packaging-layer-symbol">{['I', 'II', 'III', 'IV'][start + i - 1]}</span>
                  </h4>
                  <div className="layer-packing-way">{packingQuantity(layer, i)}</div>
                  <div className="packaging-entry-grid">
                    {input(
                      layer + 'TypeID',
                      readOnly
                        ? 'Requested ' + globalOrder(layer, start) + ' Type'
                        : globalOrder(layer, start) + ' Type'
                    )}
                    {input(
                      i === 0 ? 'Transparency' : layer + 'Transparency',
                      i === 0 ? 'Transparent / opaque' : layer + ' Transparent / opaque'
                    )}
                    {requirements(i === 0 ? '' : layer)}
                  </div>
                </section>
              )
            )}
          </div>
        </>
      )}
      {!child && showShipment && view === 'all' && (
        <section aria-label="Container and Configuration">
          <h4>Container and Configuration</h4>
          <div className="packaging-entry-grid">
            {!child && input('ContainerRequest', 'Container Type')}
            {input('ConfigurationRequest', 'Configuration request')}
          </div>
        </section>
      )}
      {!child && view !== 'packaging' && (
        <section aria-label="Palletization request">
          <h4>Palletization</h4>
          <div className="packaging-entry-grid pallet-requirement-grid">
            {input('PalletSize', 'Pallet size')}
            {values.ConfigurationRequest !== 'Floor load' && (
              <>
                {input('PalletStacking', 'Pallet stacking')}
                {input('MaxPalletHeightMM', 'Max pallet height (mm)')}
              </>
            )}
            {input('PalletSpecialComments', 'Special comments')}
          </div>
        </section>
      )}
      {child && view === 'palletization' && (
        <p className="opportunity-testing-empty">Palletization is maintained on the parent item.</p>
      )}
      {row?.PackagingType != null && (
        <section>
          <h4>Legacy packaging type</h4>
          <p>{String(row.PackagingType)}</p>
        </section>
      )}
    </div>
  );
}
