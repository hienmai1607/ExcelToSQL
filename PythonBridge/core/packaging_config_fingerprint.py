"""Fingerprint of a packaging configuration: what the packaging *is*, never what it cost.

Two accepted responses for the same product with the same fingerprint are the same Packaging Config
(migration 166 reuses the config instead of creating a duplicate). Built from the item rows the request
editor reads (request_views.item_read), parent first, children by product.

Included: layer structure, packaging type and material per layer, units per layer, dimensions, net weight
basis and density, pallet, stacking, cartons/layers, container choice and Same config.
Excluded: prices, vendors, price tiers and MOQs (they change over time), load-plan and efficiency results
(recalculated), tare weights (derived from material masters), notes, dates, users, IDs and request info."""
import hashlib
import json
from decimal import Decimal, InvalidOperation

ORDERS = ('Primary', 'Secondary', 'Tertiary', 'Quaternary')
SCALARS = (
    'PackagingLayerStart', 'ResponseLayerCount',
    'FirstPMType', 'SecondPMType', 'ThirdPMType', 'FourthPMType',
    'UnitsPerCarton', 'UnitsPerTertiary', 'UnitsPerQuaternary',
    'HeightMM', 'WidthMM', 'LengthMM', 'ApplicableNetWeightGrams', 'NutDensity',
    'ResponsePalletMaterialID', 'ResponsePalletSize', 'ResponsePalletStacking', 'ResponseMaxPalletHeightMM',
    'CartonsPerLayer', 'LayersPerPallet', 'SelectedContainerType',
    'CartonsPerContainerFloor', 'PalletsPerContainer', 'LayersPerContainer', 'SameConfig',
)


def value(v):
    """One canonical form per value: numbers at 6 decimals without trailing zeros, trimmed case-folded text."""
    if v is None or v == '':
        return None
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float, Decimal)):
        number = Decimal(str(v))
    else:
        text = str(v).strip()
        if text.lower() in ('true', 'false'):
            return text.lower() == 'true'
        try:
            number = Decimal(text)
        except InvalidOperation:
            return ' '.join(text.casefold().split()) or None
    number = number.quantize(Decimal('0.000001')).normalize()
    return format(number, 'f') if number != 0 else '0'


def parsed(v):
    if isinstance(v, (dict, list)):
        return v
    try:
        return json.loads(v) if v else None
    except (TypeError, ValueError):
        return None


def layer_pricing(snapshot):
    """Packaging type, outer dimensions and materials of one priced layer; prices and vendors left out."""
    data = parsed(snapshot)
    if not isinstance(data, dict):
        return None
    inputs = data.get('InputJSON') or {}
    components = sorted(
        ([value(c.get('MaterialID')), value(c.get('Quantity')), value(c.get('MaterialD1') or c.get('D1')),
          value(c.get('MaterialD2') or c.get('D2')), value(c.get('MaterialD3') or c.get('D3'))]
         for c in data.get('components') or [] if isinstance(c, dict)),
        key=lambda c: json.dumps(c))
    return {'Type': value(data.get('PackagingTypeID')), 'D1': value(inputs.get('D1')), 'D2': value(inputs.get('D2')),
            'D3': value(inputs.get('D3')), 'Components': components}


def dimension_captures(captures):
    data = parsed(captures)
    if not isinstance(data, dict):
        return None
    result = {}
    for order in sorted(data):
        layer = data[order] if isinstance(data[order], dict) else {}
        result[order] = {
            'Type': value(layer.get('PackagingTypeName')),
            'Dimensions': sorted([value(d.get('Name')), value(d.get('Unit')), value(d.get('Value'))]
                                 for d in layer.get('Dimensions') or [] if isinstance(d, dict)),
        }
    return result or None


def item_configuration(row):
    config = {key: value(row.get(key)) for key in SCALARS}
    profiles = parsed(row.get('ContainerLoadProfiles'))
    config['ContainerLoadProfiles'] = (
        {k: {f: value(v) for f, v in sorted((p or {}).items())} for k, p in sorted(profiles.items())}
        if isinstance(profiles, dict) else None)
    config['Layers'] = {order: layer_pricing(row.get(order + 'LayerPricingSnapshot')) for order in ORDERS}
    config['Dimensions'] = dimension_captures(row.get('LayerDimensionCaptures'))
    return config


def family_configuration(items):
    """Parent (the row without ParentItemID) first, then each child keyed by its product."""
    parent = [r for r in items if not r.get('ParentItemID')]
    children = sorted((r for r in items if r.get('ParentItemID')),
                      key=lambda r: (str(r.get('ProductID')), str(r.get('MixChildNumber')), str(r.get('ItemID'))))
    return {'Parent': [item_configuration(r) for r in parent],
            'Children': [{'ProductID': value(r.get('ProductID')), **item_configuration(r)} for r in children]}


def fingerprint(items):
    canonical = json.dumps(family_configuration(items), sort_keys=True, separators=(',', ':'), ensure_ascii=True)
    return hashlib.sha256(canonical.encode('ascii')).hexdigest()
