import {useState} from 'react';
// Mix rows can contain nested captured grade data.
import {decimalDisplay} from './number-format';
import {GradeTree} from './grade-tree';
import {Modal, Badge} from './ui';
import {IconButton} from './icons';
import {mixPackingWay} from './mix-packing';

export type MixStructure = {MixVersionID?: unknown; items: Record<string, unknown>[]};
export function withMixPacking(mix: MixStructure | null, rows: unknown): MixStructure | null {
  if (!mix) return null;
  let children: unknown = rows;
  try {
    if (typeof children === 'string') children = JSON.parse(children);
  } catch {
    children = null;
  }
  const packing = Array.isArray(children) ? (children as Record<string, unknown>[]) : [];
  return {
    ...mix,
    items: mix.items.map(c => {
      const matches = packing.filter(p => Number(p.ProductID) === Number(c.ProductID));
      return {
        ...c,
        PackingWay: mixPackingWay(c.UnitQuantity ?? c.MixUnitQuantity, matches.length === 1 ? matches[0] : undefined)
      };
    })
  };
}
export function parseMixStructure(value: unknown): MixStructure | null {
  try {
    const result = typeof value === 'string' ? JSON.parse(value) : value;
    if (result && Array.isArray(result.items)) return result as MixStructure;
  } catch {
    /* Old requests are not reconstructed from today's Master. */
  }
  return null;
}
export function mixFormula(mix: MixStructure | null | undefined) {
  return mix
    ? 'Mix Product = ' +
        (mix.items
          .map(
            c =>
              (decimalDisplay(c.UnitQuantity ?? c.MixUnitQuantity, 4) || '?') +
              ' × ' +
              String(c.ProductName ?? c.ProductCode ?? 'Product')
          )
          .join(' + ') || 'No captured child Products.')
    : undefined;
}
export function MixStructureDialog({mix, onClose}: {mix: MixStructure; onClose: () => void}) {
  const [grades, setGrades] = useState(false);
  const quantity = (c: MixStructure['items'][number]) => c.UnitQuantity ?? c.MixUnitQuantity;
  const sectionID = (c: MixStructure['items'][number], i: number) => 'mix-child-' + String(c.ProductID ?? i);
  const totalUnits = mix.items.reduce((n, c) => n + (Number(quantity(c)) || 0), 0),
    totalGrams = mix.items.every(c => c.WeightGrams != null && quantity(c) != null)
      ? mix.items.reduce((n, c) => n + Number(quantity(c)) * Number(c.WeightGrams), 0)
      : null;
  return (
    <Modal label="Product structure" className="dialog grade-dialog mix-structure-dialog" onClose={onClose}>
      <div className="customer-editor-heading">
        <div>
          <h2>
            Product structure <Badge value="Read only" />
          </h2>
          <p>Saved mix composition. Packaging requirements remain separate for each child Product.</p>
        </div>
        <IconButton icon="close" label="Close product structure" onClick={onClose} />
      </div>
      <div className="mix-structure-toolbar">
        <div className="grade-view-tabs segmented" role="group" aria-label="Product structure view">
          <button type="button" aria-pressed={!grades} onClick={() => setGrades(false)}>
            Product Mix
          </button>
          <button type="button" aria-pressed={grades} onClick={() => setGrades(true)}>
            Grade
          </button>
        </div>
        {/* The composition: one chip per child; in the Grade view a chip jumps to that child's tree. */}
        <ul className="mix-composition" aria-label={mixFormula(mix)}>
          {mix.items.map((c, i) => (
            <li key={String(c.ProductID ?? i)}>
              {grades ? (
                <button
                  type="button"
                  title={'Go to ' + String(c.ProductCode ?? '')}
                  onClick={() =>
                    document.getElementById(sectionID(c, i))?.scrollIntoView({behavior: 'smooth', block: 'start'})
                  }
                >
                  <b>{decimalDisplay(quantity(c), 4) || '?'} ×</b> {String(c.ProductName ?? c.ProductCode ?? 'Product')}
                </button>
              ) : (
                <span>
                  <b>{decimalDisplay(quantity(c), 4) || '?'} ×</b> {String(c.ProductName ?? c.ProductCode ?? 'Product')}
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
      {!mix.items.length ? (
        <p>No Product Mix structure was captured.</p>
      ) : !grades ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Unit quantity</th>
                <th>Net weight (g)</th>
                <th title="Child packing ratios multiplied by the number of final child packs in the parent.">
                  Packing way
                </th>
              </tr>
            </thead>
            <tbody>
              {mix.items.map((c, i) => (
                <tr key={String(c.ProductID ?? i)}>
                  <td>
                    {String(c.ProductCode ?? '')} · {String(c.ProductName ?? '')}
                  </td>
                  <td>{decimalDisplay(c.UnitQuantity ?? c.MixUnitQuantity, 4)}</td>
                  <td>{decimalDisplay(c.WeightGrams, 2) || '—'}</td>
                  <td>{typeof c.PackingWay === 'string' ? c.PackingWay : '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Mix total</th>
                <td>{decimalDisplay(totalUnits, 4)} units</td>
                <td>{totalGrams == null ? '—' : decimalDisplay(totalGrams, 2)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <div className="grade-groups">
          {mix.items.map((c, i) => {
            let snapshot: any = c.ProductGradeSnapshot;
            try {
              if (typeof snapshot === 'string') snapshot = JSON.parse(snapshot);
            } catch {
              snapshot = null;
            }
            const items = (snapshot?.items || []).map((g: any) => ({
              ...g,
              ParentID: String(g.ParentID),
              RatioPct: String(g.RatioPct)
            }));
            const materials = items
              .filter((g: any) => g.RawMaterialID && g.RawMaterialCode && g.RawMaterialName)
              .map((g: any) => ({
                ID: g.RawMaterialID,
                GradeID: g.RawGradeID,
                MaterialCode: g.RawMaterialCode,
                MaterialName: g.RawMaterialName,
                Status: 'Active'
              }));
            return (
              <section
                className="panel grade-group"
                key={String(c.ProductID ?? i)}
                id={sectionID(c, i)}
                aria-label={'Child grades ' + c.ProductCode}
              >
                <header className="grade-group-heading">
                  <span className="grade-group-quantity" title="Units of this product in one mix">
                    × {decimalDisplay(quantity(c), 4)}
                  </span>
                  <h3>{String(c.ProductName ?? '')}</h3>
                  <small>{String(c.ProductCode ?? '')}</small>
                </header>
                {items.length ? (
                  <GradeTree
                    items={items}
                    readonly
                    busy={false}
                    disabled
                    rawGrades={[]}
                    rawMaterials={materials}
                    onAdd={() => {}}
                    onRemove={() => {}}
                    onChange={() => {}}
                  />
                ) : (
                  <p>No grade snapshot was captured for this child Product.</p>
                )}
              </section>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
