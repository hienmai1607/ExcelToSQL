/** Calculator lines of the shipment costs: pure helpers shared by the calculator and shipment validation (no UI/CSS imports). */
export type CostLine = {Name: string; Amount: string};
/** Costs with a calculator: the value that keeps their lines, and the name of a first line. */
export const costCalculators: Record<string, {owner: 'CostBreakdown' | 'OthersBreakdown'; name: string}> = {
  FobbingUSDPerContainer: {owner: 'CostBreakdown', name: 'Fobbing'},
  FreightUSDPerContainer: {owner: 'CostBreakdown', name: 'Freight'},
  ImportClearanceCustomerPerContainer: {owner: 'CostBreakdown', name: 'Import clearance'},
  PortToWHCustomerPerContainer: {owner: 'CostBreakdown', name: 'Port - WH'},
  OverageShortageDamagePct: {owner: 'CostBreakdown', name: 'Overage, Shortage & Damage'},
  WHToCoManWHUSDPerPallet: {owner: 'CostBreakdown', name: 'WH - Co-Man WH'},
  CoManOverheadUSDPerPallet: {owner: 'CostBreakdown', name: 'Co-Man Overhead'},
  FreightToCustomerUSDPerPallet: {owner: 'CostBreakdown', name: 'Freight to Customer'},
  SpoilageAllowancePct: {owner: 'CostBreakdown', name: 'Spoilage Allowance'},
  PaymentTermPct: {owner: 'CostBreakdown', name: 'Payment Term'},
  CoManFeePct: {owner: 'CostBreakdown', name: 'Co-Man fee'},
  BrokerFeePct: {owner: 'CostBreakdown', name: 'Broker Fee'},
  InitialDesignUSD: {owner: 'OthersBreakdown', name: 'Initial Design'},
  InitialDesignCustomer: {owner: 'OthersBreakdown', name: 'Initial Design'},
  OtherFixedCostsUSD: {owner: 'OthersBreakdown', name: 'Other fixed costs'}
};
function breakdown(raw: string): Record<string, CostLine[]> {
  try {
    const value = JSON.parse(raw || 'null');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
/** Saved lines of one cost. A value entered without lines (Excel, or before calculators) opens as one line. */
export function costLines(raw: string, key: string, current: string): CostLine[] {
  const saved = breakdown(raw)[key];
  if (Array.isArray(saved))
    return saved.map(line => ({Name: String(line?.Name ?? ''), Amount: String(line?.Amount ?? '')}));
  return [{Name: costCalculators[key].name, Amount: current}];
}
/** The stored lines with those of one cost replaced; none removes them. */
export function withCostLines(raw: string, key: string, lines: CostLine[]) {
  const next = {...breakdown(raw)};
  if (lines.length) next[key] = lines;
  else delete next[key];
  return Object.keys(next).length ? JSON.stringify(next) : '';
}
/** The stored lines of the costs that are sent, for example only one currency of Initial Design. */
export function sentCostLines(raw: string, sent: (key: string) => boolean) {
  const kept = Object.fromEntries(Object.entries(breakdown(raw)).filter(([key]) => sent(key)));
  return Object.keys(kept).length ? kept : null;
}
/** Exact sum; null when a line is incomplete or invalid, or percentages exceed 100%. At least two decimals are shown. */
export function costTotal(lines: CostLine[], percent: boolean, decimals = 2): string | null {
  const valid = new RegExp('^\\d{1,17}(\\.\\d{1,' + decimals + '})?$'),
    scale = 10n ** BigInt(decimals);
  let units = 0n;
  for (const line of lines) {
    if (!line.Name.trim() || line.Name.trim().length > 100 || !valid.test(line.Amount)) return null;
    const [whole, tail = ''] = line.Amount.split('.');
    units += BigInt(whole) * scale + BigInt(tail.padEnd(decimals, '0'));
  }
  if (units > (percent ? 100n : 10n ** 17n) * scale - (percent ? 0n : 1n)) return null;
  const tail = String(units % scale)
    .padStart(decimals, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0');
  return units / scale + '.' + tail;
}
/** A cost whose saved lines do not add up to its value. */
export function costMismatch(values: Record<string, string>) {
  for (const owner of ['CostBreakdown', 'OthersBreakdown'] as const)
    for (const [key, lines] of Object.entries(breakdown(values[owner] || ''))) {
      if (!costCalculators[key] || !values[key]) continue;
      const total = costTotal(lines, key.endsWith('Pct'));
      if (total === null || Number(total) !== Number(values[key])) return costCalculators[key].name;
    }
  return '';
}
export const grouped = (value: string) => value.replace(/^\d+/, whole => whole.replace(/\B(?=(\d{3})+$)/g, ','));
