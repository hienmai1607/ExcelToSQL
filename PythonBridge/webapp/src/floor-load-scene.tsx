import {useMemo} from 'react';
import {LoadScene} from './load-scene';
import {floorVisualization, sectionDescription, type FloorPosition, type Dimensions3D} from './load-visualization';
export function FloorLoadScene({
  positions,
  count,
  tiers,
  cartonHeight,
  bounds,
  label
}: {
  positions: FloorPosition[];
  count: number;
  tiers?: number;
  cartonHeight: number;
  bounds: Dimensions3D;
  label: string;
}) {
  const model = useMemo(
    () => floorVisualization(positions, count, tiers ?? Math.floor(bounds.height / cartonHeight), cartonHeight, bounds),
    [positions, count, tiers, cartonHeight, bounds]
  );
  return (
    <>
      <LoadScene boxes={model.boxes} bounds={bounds} label={label} loadingDirection />
      {model.error ? (
        <p className="load-warning" role="alert">
          {model.error}
        </p>
      ) : (
        <div className="load-section-legend" aria-label="Load section counts">
          <span className="load-legend-row">
            <i className="load-detail-key" />
            <span>
              <b>Detailed back section</b> · {sectionDescription(model.detailed)}
            </span>
          </span>
          <span className="load-legend-row">
            <i className="load-group-key" />
            <span>
              <b>Grouped remaining block</b> · {sectionDescription(model.grouped)}
            </span>
          </span>
          <span className="load-legend-total">Total represented: {model.total.toLocaleString('en-US')} cartons</span>
          <details className="load-legend-notes">
            <summary>How this view is drawn</summary>
            <small>Back wall → doors. Rows run along the length; cartons/row/layer run across the width.</small>
            <small>
              The detailed back section covers {((model.cutMM / bounds.length) * 100).toFixed(1)}% of the container
              length, aligned to complete rows.
              {model.grouped.envelope
                ? ' The grouped block is an enclosing envelope; gaps and the partial row are not drawn individually.'
                : ''}
            </small>
            <small>Best feasible upright arrangement found; overall 3D maximum is not guaranteed.</small>
          </details>
        </div>
      )}
    </>
  );
}
