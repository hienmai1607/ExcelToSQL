/** Work status (docs/work-status.md): one status for each item and Opportunity, worked out by the API
 * (core/work_status.py) from the stage buttons and the Stage Summary evidence. The same words and colours are
 * used on the Opportunity list, the item grid and the Overview. */
export const WORK_STATUSES = [
  'Not started',
  'In work',
  'Ready to propose',
  'Proposed',
  'On hold',
  'Awarded',
  'Lost',
  'Abandoned',
  'Canceled',
  'No items'
] as const;
export const LATE = 'Late';
export const STATUS_HELP: Record<string, string> = {
  'Not started': 'No step finished yet',
  'In work': 'Product Review, Packaging, Recipe or TCB steps are still open',
  'Ready to propose': 'Every internal step is done: Sales can propose',
  Proposed: 'Waiting for the customer',
  'On hold': 'Paused with the On hold button',
  Awarded: 'Won',
  Lost: 'Not won',
  Abandoned: 'Stopped by Sales',
  Canceled: 'Canceled',
  'No items': 'The Opportunity has no items',
  [LATE]: 'The bid close date has passed and it is not proposed yet'
};
// Plain text without the list's "—" placeholder for empty values.
const plain = (value: unknown) => String(value ?? '').trim();
export const statusClass = (value: unknown) => 'work-status status-' + plain(value).toLowerCase().replaceAll(' ', '-');

/** The status pill, with a red Late mark and an optional short note (for example "1 of 2 ready"). */
export function WorkStatus({
  value,
  late,
  note,
  title
}: {
  value: unknown;
  late?: unknown;
  note?: unknown;
  title?: string;
}) {
  const status = plain(value);
  if (!status) return null;
  const help = [STATUS_HELP[status], late ? STATUS_HELP[LATE] : '', title].filter(Boolean).join('. ');
  return (
    <span className="work-status-line" title={help || undefined}>
      <span className="work-status-pills">
        <span className={statusClass(status)}>{status}</span>
        {!!late && <span className="work-status-late">{LATE}</span>}
      </span>
      {!!plain(note) && <small className="work-status-note">{plain(note)}</small>}
    </span>
  );
}
