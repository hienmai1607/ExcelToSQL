import {useEffect, useRef, useState} from 'react';
import {Modal, ErrorNote} from './ui';
import {IconButton} from './icons';
import './warehouse-cost.css';
import {costTotal, grouped, type CostLine} from './cost-lines';

/** A cost or percentage as the sum of named lines. Enter in the last amount adds a line and starts its name. */
export function LineCalculator({
  label,
  title,
  name,
  unit = '',
  percent = false,
  decimals = 2,
  headings,
  initial,
  readOnly = false,
  apply = 'Apply',
  hint,
  onApply,
  onClose
}: {
  /** Accessible name of the dialog. */
  label: string;
  title: string;
  /** Name of the total and of a first line. */
  name: string;
  unit?: string;
  percent?: boolean;
  decimals?: number;
  headings: {name: string; amount: string; add: string; remove: string};
  initial: CostLine[];
  readOnly?: boolean;
  apply?: string;
  /** The total in another currency. */
  hint?: (total: string) => string;
  onApply: (lines: CostLine[], total: string) => void;
  onClose: () => void;
}) {
  const [lines, setLines] = useState<CostLine[]>(() => (initial.length ? initial : [{Name: name, Amount: ''}]));
  const body = useRef<HTMLTableSectionElement>(null),
    added = useRef(false);
  // Nothing entered: applying clears the cost.
  const blank = !lines.length || (lines.length === 1 && !lines[0].Amount),
    total = blank ? '' : costTotal(lines, percent, decimals),
    converted = total ? hint?.(total) : '';
  useEffect(() => {
    if (!added.current) return;
    added.current = false;
    body.current?.querySelector<HTMLInputElement>('tr:last-child input')?.focus();
  }, [lines.length]);
  const patch = (index: number, change: Partial<CostLine>) =>
    setLines(rows => rows.map((row, i) => (i === index ? {...row, ...change} : row)));
  function add() {
    if (lines.length >= 50) return;
    added.current = true;
    setLines(rows => [...rows, {Name: '', Amount: ''}]);
  }
  return (
    <Modal label={label} className="dialog warehouse-cost-dialog line-calculator-dialog" onClose={onClose}>
      <header className="customer-editor-heading">
        <h2>{title}</h2>
        <IconButton icon="close" label={'Close ' + label.toLowerCase()} onClick={onClose} />
      </header>
      <div className="warehouse-cost-content">
        <table className="cost-lines" aria-label={title + ' lines'}>
          <thead>
            <tr>
              <th>{headings.name}</th>
              <th>
                {headings.amount} ({unit || '%'})
              </th>
              <th />
            </tr>
          </thead>
          <tbody ref={body}>
            {lines.map((line, index) => (
              <tr key={index}>
                <td>
                  <input
                    aria-label={headings.name + ' line ' + (index + 1)}
                    maxLength={100}
                    readOnly={readOnly}
                    value={line.Name}
                    onChange={e => patch(index, {Name: e.target.value})}
                  />
                </td>
                <td>
                  <input
                    aria-label={headings.amount + ' line ' + (index + 1)}
                    inputMode="decimal"
                    data-autofocus={index === 0 || undefined}
                    readOnly={readOnly}
                    value={line.Amount}
                    onChange={e => patch(index, {Amount: e.target.value.replace(/[,\s]/g, '')})}
                    onKeyDown={e => {
                      if (e.key !== 'Enter' || readOnly) return;
                      e.preventDefault();
                      if (index < lines.length - 1)
                        body.current
                          ?.querySelectorAll<HTMLInputElement>('input[inputmode=decimal]')
                          [index + 1]?.focus();
                      else if (line.Amount) add();
                    }}
                  />
                </td>
                <td>
                  {!readOnly && (
                    <IconButton
                      icon="close"
                      label={headings.remove + ' ' + (index + 1)}
                      onClick={() => setLines(rows => rows.filter((_, i) => i !== index))}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!readOnly && lines.length < 50 && (
          <button type="button" className="link cost-line-add" aria-label={headings.add} onClick={add}>
            + {headings.add}
          </button>
        )}
        <ErrorNote
          value={
            total === null
              ? `Each line needs a name and ${percent ? 'a percentage from 0 to 100' : 'an amount'} with up to ${decimals === 4 ? 'four' : 'two'} decimals` +
                (percent ? '; the total must not exceed 100%.' : '.')
              : ''
          }
        />
      </div>
      <footer className="warehouse-cost-footer">
        <div>
          <strong role="status">
            {name}: {total ? grouped(total) + (percent ? '%' : ' ' + unit) : '—'}
          </strong>
          {converted && <small className="cost-conversion">{converted}</small>}
        </div>
        {!readOnly && (
          <div className="actions">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={total === null}
              onClick={() => {
                onApply(blank ? [] : lines.map(line => ({Name: line.Name.trim(), Amount: line.Amount})), total!);
                onClose();
              }}
            >
              {apply}
            </button>
          </div>
        )}
      </footer>
    </Modal>
  );
}
