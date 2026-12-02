import {decimalDisplay} from './number-format';

/** The headline of a container load, above the 3D scene: what fits, how heavy, how full. */
export function LoadKpis({
  cartons,
  pallets,
  netKG,
  grossKG,
  payloadKG,
  volumePercent
}: {
  cartons: number | null | undefined;
  pallets?: number | null;
  netKG: number | null | undefined;
  grossKG: number | null | undefined;
  payloadKG: number | null | undefined;
  volumePercent: number | null | undefined;
}) {
  const payloadShare =
    grossKG != null && payloadKG ? decimalDisplay((Number(grossKG) / Number(payloadKG)) * 100, 1, true) : null;
  const over = grossKG != null && payloadKG ? Number(grossKG) > Number(payloadKG) : false;
  return (
    <dl className="load-kpis" aria-label="Load result">
      <div className="load-kpi-main">
        <dt>Cartons / container</dt>
        <dd>{decimalDisplay(cartons, 0) ?? '—'}</dd>
      </div>
      {pallets != null && (
        <div>
          <dt>Pallets</dt>
          <dd>{decimalDisplay(pallets, 0)}</dd>
        </div>
      )}
      <div className={over ? 'load-kpi-over' : undefined}>
        <dt>Gross weight</dt>
        <dd>
          {grossKG == null ? 'Unknown' : decimalDisplay(grossKG, 1, true) + ' kg'}
          {payloadShare && <small>{payloadShare}% of payload</small>}
        </dd>
      </div>
      <div>
        <dt>Net weight</dt>
        <dd>{netKG == null ? 'Unknown' : decimalDisplay(netKG, 1, true) + ' kg'}</dd>
      </div>
      <div>
        <dt>Volume used</dt>
        <dd>{volumePercent == null ? '—' : decimalDisplay(volumePercent, 1, true) + '%'}</dd>
      </div>
    </dl>
  );
}
