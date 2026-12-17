import {LineCalculator} from './line-calculator';
import {dutyLines} from './duty-model';

/** Duty % as the sum of its tax lines, with four decimals. */
export function DutyCalculator({
  value,
  current,
  readOnly = false,
  onApply,
  onClose
}: {
  value: string;
  current: string;
  readOnly?: boolean;
  onApply: (breakdown: string, total: string) => void;
  onClose: () => void;
}) {
  return (
    <LineCalculator
      label="Duty calculator"
      title="Duty %"
      name="Duty"
      percent
      decimals={4}
      headings={{name: 'Tax type', amount: 'Percentage', add: 'Add tax line', remove: 'Remove tax line'}}
      initial={dutyLines(value, current).map(line => ({Name: line.TaxType, Amount: line.Pct}))}
      readOnly={readOnly}
      apply="Apply duty"
      onApply={(lines, total) =>
        onApply(lines.length ? JSON.stringify(lines.map(line => ({TaxType: line.Name, Pct: line.Amount}))) : '', total)
      }
      onClose={onClose}
    />
  );
}
