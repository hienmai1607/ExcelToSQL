import {useState} from 'react';
import {call, type Row} from './api';
import {Icon, IconButton} from './icons';
import {Modal, ErrorNote} from './ui';

export type CopySection = 'product' | 'packaging' | 'shipment';
export type CopySource = {key: number; label: string; summary?: string};
const SECTIONS: {key: CopySection; title: string; detail: string}[] = [
  {key: 'product', title: 'Product info', detail: 'Annual units, estimated award %, shelf price'},
  {key: 'packaging', title: 'Packaging requirements', detail: 'Packing Way, types, pallet and container requests'},
  {key: 'shipment', title: 'Shipment, Logistics & Others', detail: 'Ports, freight, co-man and other costs'}
];

/** Copy another item's information into this line: choose the item and which parts to copy. The line keeps its
 * own Product and grades; locked parts are not offered. Nothing is saved until the Opportunity is saved. */
export function ItemInfoCopy({
  number,
  sources,
  disabled,
  unavailable = {},
  notes = {},
  initial = ['product', 'packaging', 'shipment'],
  trigger = 'item',
  onCopy
}: {
  number: string;
  sources: CopySource[];
  disabled?: boolean;
  /** Why a part cannot be copied into this item (e.g. locked by a request); such parts are not offered. */
  unavailable?: Partial<Record<CopySection, string>>;
  /** Extra notes per part (e.g. what a Mix child keeps). */
  notes?: Partial<Record<CopySection, string>>;
  /** Parts ticked when the dialog opens. */
  initial?: CopySection[];
  /** item: the item header button. packaging: the Copy packaging button of the Packaging requirements section. */
  trigger?: 'item' | 'packaging';
  onCopy: (key: number, sections: CopySection[]) => void;
}) {
  const [open, setOpen] = useState(false),
    [source, setSource] = useState(''),
    [chosen, setChosen] = useState<CopySection[]>([]);
  const offered = SECTIONS.filter(s => !unavailable[s.key]);
  const picked = sources.find(x => String(x.key) === source);
  const selected = chosen.filter(s => !unavailable[s]);
  return (
    <span className={trigger === 'packaging' ? 'packaging-copy' : 'item-copy'}>
      <IconButton
        icon="copy"
        label={trigger === 'packaging' ? 'Copy packaging' : 'Copy information into item ' + number}
        disabled={disabled || !sources.length || !offered.length}
        onClick={() => {
          setSource('');
          setChosen(initial);
          setOpen(true);
        }}
      />
      {open && (
        <Modal
          className="dialog packaging-copy-dialog item-copy-dialog"
          label="Copy item information"
          onClose={() => setOpen(false)}
        >
          <header className="copy-dialog-heading">
            <h2>Copy into Item {number}</h2>
            <IconButton icon="close" label="Close copy popup" onClick={() => setOpen(false)} />
          </header>
          <label>
            Copy from
            <select aria-label="Copy information from item" value={source} onChange={e => setSource(e.target.value)}>
              <option value="">Choose an item</option>
              {sources.map(x => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          {picked?.summary && <p className="item-copy-source">{picked.summary}</p>}
          <fieldset className="item-copy-sections">
            <legend>What to copy</legend>
            {SECTIONS.map(s => (
              <label key={s.key} className={unavailable[s.key] ? 'unavailable' : undefined}>
                <input
                  type="checkbox"
                  aria-label={'Copy ' + s.title}
                  disabled={!!unavailable[s.key]}
                  checked={!unavailable[s.key] && chosen.includes(s.key)}
                  onChange={e => setChosen(e.target.checked ? [...chosen, s.key] : chosen.filter(x => x !== s.key))}
                />
                <span>
                  <b>{s.title}</b>
                  <small>{unavailable[s.key] ?? notes[s.key] ?? s.detail}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="item-copy-note">
            Item {number} keeps its own Product and grades. Copied values replace this item's values, blanks included.
            Nothing is saved until you save the Opportunity.
          </p>
          <div className="actions">
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={!picked || !selected.length}
              onClick={() => {
                onCopy(Number(source), selected);
                setOpen(false);
              }}
            >
              {selected.length === 1
                ? 'Copy ' + SECTIONS.find(s => s.key === selected[0])!.title
                : 'Copy ' + selected.length + ' parts'}
            </button>
          </div>
        </Modal>
      )}
    </span>
  );
}

export const copySectionTitle = (section: CopySection) => SECTIONS.find(s => s.key === section)!.title;

/** Copy items of another Opportunity of the same Customer into this (unsaved) form: choose the Opportunity,
 * then the items (Mix products bring their children). Items whose Product is already here, or no longer
 * available, are shown but cannot be ticked. */
export function OpportunityItemsCopy({
  customerID,
  customerName,
  currentID,
  disabled,
  blockedReason,
  onCopy
}: {
  customerID: string;
  customerName: string;
  currentID?: unknown;
  disabled?: boolean;
  /** Why a source item cannot be added (e.g. its Product is already in this Opportunity), or null. */
  blockedReason: (row: Row) => string | null;
  onCopy: (rows: Row[], label: string) => void;
}) {
  type Group = {id: string; number: string; description: string; stage: string; rows: Row[]; roots: Row[]};
  const [open, setOpen] = useState(false),
    [groups, setGroups] = useState<Group[] | null>(null),
    [source, setSource] = useState(''),
    [search, setSearch] = useState(''),
    [picked, setPicked] = useState<Set<string>>(new Set()),
    [error, setError] = useState('');
  async function load() {
    setOpen(true);
    setSource('');
    setSearch('');
    setError('');
    setGroups(null);
    try {
      const data = await call<{rows: Row[]}>(
        '/api/opportunity/grid?' + new URLSearchParams({customer_name: customerName, page_size: '500'})
      );
      const byOpportunity = new Map<string, Row[]>();
      // The customer filter is a name prefix; keep only this exact Customer and other Opportunities.
      for (const row of data.rows)
        if (String(row.CustomerID) === customerID && String(row.OpportunityID) !== String(currentID ?? ''))
          byOpportunity.set(String(row.OpportunityID), [...(byOpportunity.get(String(row.OpportunityID)) ?? []), row]);
      setGroups(
        [...byOpportunity]
          .map(([id, rows]) => ({
            id,
            rows,
            number: String(rows[0].OpportunityNumber),
            description: String(rows[0].OpportunityDesc ?? ''),
            stage: String(rows[0].HeaderStage ?? ''),
            roots: rows.filter(r => r.ItemID != null && !r.ParentItemID)
          }))
          .filter(g => g.roots.length)
      );
    } catch (e) {
      setError((e as Error).message);
      setGroups([]);
    }
  }
  const chosen = groups?.find(g => g.id === source);
  const children = (root: Row) => chosen?.rows.filter(r => String(r.ParentItemID) === String(root.ItemID)) ?? [];
  function choose(group: Group) {
    setSource(group.id);
    // Every item that can be added starts ticked.
    setPicked(new Set(group.roots.filter(r => !blockedReason(r)).map(r => String(r.ItemID))));
  }
  const term = search.trim().toLowerCase();
  const shown = (groups ?? []).filter(g => !term || (g.number + ' ' + g.description).toLowerCase().includes(term));
  const count = chosen ? chosen.roots.filter(r => picked.has(String(r.ItemID))).length : 0;
  return (
    <>
      <button
        type="button"
        className="opportunity-items-copy-button"
        aria-label="Copy items from another Opportunity"
        title={customerID ? 'Add items from another Opportunity of this Customer' : 'Choose the Customer first'}
        disabled={disabled || !customerID}
        onClick={() => void load()}
      >
        <Icon name="copy" />
        Copy items…
      </button>
      {open && (
        <Modal
          className="dialog packaging-copy-dialog opportunity-items-copy-dialog"
          label="Copy items from Opportunity"
          onClose={() => setOpen(false)}
        >
          <header className="copy-dialog-heading">
            <h2>Copy items from another Opportunity</h2>
            <IconButton icon="close" label="Close copy popup" onClick={() => setOpen(false)} />
          </header>
          <ErrorNote value={error} />
          <p className="item-copy-note">
            Opportunities of {customerName}. Copied items bring their Product info, Packaging requirements and Shipment,
            Logistics &amp; Others; Mix products bring their children. Nothing is saved until you save this Opportunity.
          </p>
          {groups && groups.length > 6 && (
            <label>
              Find an Opportunity
              <input
                aria-label="Find an Opportunity"
                value={search}
                placeholder="Number or description"
                onChange={e => setSearch(e.target.value)}
              />
            </label>
          )}
          <div
            className="config-suggestions opportunity-copy-sources"
            role="radiogroup"
            aria-label="Copy items from Opportunity"
          >
            {!groups && <p role="status">Loading Opportunities…</p>}
            {groups && !groups.length && <p className="empty">No other Opportunities with items for this Customer.</p>}
            {shown.map(g => (
              <button
                type="button"
                role="radio"
                key={g.id}
                aria-checked={source === g.id}
                aria-label={g.number + ' · ' + g.description}
                className={'config-suggestion' + (source === g.id ? ' selected' : '')}
                onClick={() => choose(g)}
              >
                <span className="config-suggestion-head">
                  <strong>{g.number}</strong>
                  <span>{g.description || '—'}</span>
                </span>
                <span className="config-suggestion-facts">
                  <span>
                    {g.roots.length} item{g.roots.length === 1 ? '' : 's'}
                  </span>
                  {g.stage && <span>{g.stage}</span>}
                </span>
              </button>
            ))}
          </div>
          {chosen && (
            <fieldset className="item-copy-sections" aria-label="Items to copy">
              <legend>Items to copy from {chosen.number}</legend>
              {chosen.roots.map((root, index) => {
                const id = String(root.ItemID),
                  reason = blockedReason(root),
                  kids = children(root);
                return (
                  <label key={id} className={reason ? 'unavailable' : undefined}>
                    <input
                      type="checkbox"
                      aria-label={'Copy item ' + (index + 1) + ' ' + String(root.ProductCode ?? '')}
                      disabled={!!reason}
                      checked={!reason && picked.has(id)}
                      onChange={e => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(id);
                        else next.delete(id);
                        setPicked(next);
                      }}
                    />
                    <span>
                      <b>
                        Item {index + 1} · {String(root.ProductCode ?? '')} · {String(root.ProductName ?? '')}
                      </b>
                      <small>
                        {reason ??
                          [
                            root.AnnualUnit != null && Number(root.AnnualUnit).toLocaleString() + ' annual units',
                            root.EstPctAwarded != null && String(root.EstPctAwarded) + '% award',
                            kids.length && 'Mix product (children from its current mix)'
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                      </small>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          )}
          <div className="actions">
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={!chosen || !count}
              onClick={() => {
                const roots = new Set(
                  chosen!.roots.filter(r => picked.has(String(r.ItemID))).map(r => String(r.ItemID))
                );
                onCopy(
                  chosen!.rows.filter(
                    r => r.ItemID == null || roots.has(String(r.ItemID)) || roots.has(String(r.ParentItemID))
                  ),
                  chosen!.number
                );
                setOpen(false);
              }}
            >
              {count ? 'Add ' + count + ' item' + (count === 1 ? '' : 's') : 'Add items'}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
