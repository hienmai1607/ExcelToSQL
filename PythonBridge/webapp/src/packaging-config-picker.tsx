import {useEffect, useMemo, useState} from 'react';
import {call, text, date, type Row} from './api';
import {Modal, ErrorNote} from './ui';
import {IconButton} from './icons';
import {packagingOrders} from './packaging-orders';
import type {CopiedSection, Reply} from './packaging-copy-reference';
import {layerSummary} from './packaging-config-model';

/** Start from…: fill a packaging response from an accepted Packaging Config (recommended; suggestions first:
 * same product, same net weight, same layers) or from any other saved response. One flow for both: a
 * preview lists each section with what changes in the draft; ticked sections are copied into the draft only.
 * Prices are re-resolved from current masters and load plans recalculated. To combine sections from different
 * sources, copy again; Undo returns to the draft before the first copy. */
type Source = 'configs' | 'responses';
type Candidate = Record<string, unknown> & {Reasons: string[]; sections: string[]; SourceItemID: number; Label: string};
// Commercial values are re-resolved on copy; they are not configuration differences.
const commercial = /Price|PalletPricingJSON|MOQ/;

function sectionSummary(section: string, copied: CopiedSection) {
  const v = copied.values;
  if (section === 'Palletization')
    return [v.ResponsePalletSize, v.ResponsePalletStacking, v.CartonsPerLayer && v.CartonsPerLayer + ' / layer']
      .filter(Boolean)
      .join(' · ');
  const type = Object.keys(v).find(key => /PMType$/.test(key));
  return text(type ? v[type] : null);
}

export function changedFields(values: Record<string, string>, copied: Record<string, string>) {
  return Object.entries(copied).filter(
    ([key, value]) => !commercial.test(key) && String(values[key] ?? '') !== String(value ?? '')
  ).length;
}

export function PackagingConfigPicker({
  itemID,
  start,
  layers,
  child,
  values,
  configs = true,
  onClose,
  onApply
}: {
  itemID: number;
  start: number;
  layers: number;
  child: boolean;
  /** The item's current draft, to show what each section would change. */
  values: Record<string, string>;
  /** Packaging Configs are available (migration 166 and page access); otherwise only saved responses. */
  configs?: boolean;
  onClose: () => void;
  onApply: (reply: Reply, source: string) => void;
}) {
  const sections = useMemo(
    () => [...packagingOrders.slice(start - 1, start - 1 + layers), ...(!child ? ['Palletization'] : [])],
    [start, layers, child]
  );
  const [source, setSource] = useState<Source>(configs ? 'configs' : 'responses'),
    [search, setSearch] = useState(''),
    [rows, setRows] = useState<Candidate[]>([]),
    [loading, setLoading] = useState(true),
    [selected, setSelected] = useState<Candidate | null>(null),
    [preview, setPreview] = useState<Reply | null>(null),
    [checked, setChecked] = useState<Record<string, boolean>>({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(() => {
      const request =
        source === 'configs'
          ? call<{rows: Row[]}>(
              '/api/packaging/items/' +
                itemID +
                '/config-suggestions?' +
                new URLSearchParams({search, start: String(start), layers: String(layers)}).toString()
            ).then(reply =>
              reply.rows.map(r => ({
                ...r,
                Reasons: (r.Reasons as unknown as string[]) ?? [],
                sections: (r.sections as unknown as string[]) ?? [],
                SourceItemID: Number(r.SourceItemID),
                Label: String(r.ConfigNumber)
              }))
            )
          : call<{rows: Row[]}>(
              '/api/packaging/items/' + itemID + '/copy-references?search=' + encodeURIComponent(search)
            ).then(reply =>
              reply.rows.map(r => ({
                ...r,
                Reasons: [],
                sections: (r.sections as unknown as string[]) ?? [],
                SourceItemID: Number(r.ID),
                PalletSize: r.ResponsePalletSize,
                // Older replies carry only the section list; the layers follow from it.
                LayerStart:
                  r.LayerStart ?? packagingOrders.indexOf(((r.sections as unknown as string[]) ?? [])[0] as never) + 1,
                LayerCount:
                  r.LayerCount ?? ((r.sections as unknown as string[]) ?? []).filter(x => x !== 'Palletization').length,
                Label: String(r.RequestNumber) + ' · ' + String(r.ProductCode)
              }))
            );
      request
        .then(list => {
          if (active) setRows(list);
        })
        .catch(e => {
          if (active) setError(e.message);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [itemID, search, start, layers, source]);
  const available = (row: Candidate) => sections.filter(section => row.sections.includes(section));
  async function choose(row: Candidate) {
    setSelected(row);
    setPreview(null);
    setError('');
    const copy = available(row);
    if (!copy.length) return;
    setBusy(true);
    try {
      const reply = await call<Reply>('/api/packaging/items/' + itemID + '/copy-references/preview', {
        LayerCount: layers,
        sections: Object.fromEntries(copy.map(section => [section, row.SourceItemID]))
      });
      setPreview(reply);
      setChecked(Object.fromEntries(Object.keys(reply.sections).map(section => [section, true])));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const chosen = preview ? Object.keys(preview.sections).filter(section => checked[section]) : [];
  return (
    <Modal
      label="Start from"
      className="dialog pkg-pricing-dialog packaging-config-picker"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <header className="customer-editor-heading">
        <h2>Start from…</h2>
        <IconButton icon="close" label="Close Start from" disabled={busy} onClick={onClose} />
      </header>
      <ErrorNote value={error} />
      <p className="packaging-config-picker-intro">
        Copy configuration, dimensions and materials into this response. Prices are looked up again in current masters
        and the load plan is recalculated. Nothing is saved until you save the response. To combine sections from
        different sources, copy again.
      </p>
      <div className="packaging-config-picker-search">
        {configs && (
          <div className="grade-view-tabs segmented" role="group" aria-label="Copy from">
            <button
              type="button"
              aria-pressed={source === 'configs'}
              disabled={busy}
              onClick={() => {
                setSource('configs');
                setSelected(null);
                setPreview(null);
              }}
            >
              Packaging Configs
            </button>
            <button
              type="button"
              aria-pressed={source === 'responses'}
              disabled={busy}
              onClick={() => {
                setSource('responses');
                setSelected(null);
                setPreview(null);
              }}
            >
              Any saved response
            </button>
          </div>
        )}
        <label>
          {source === 'configs' ? 'Find a config' : 'Find a response'}
          <input
            aria-label={source === 'configs' ? 'Find a Packaging Config' : 'Find a saved response'}
            value={search}
            disabled={busy}
            placeholder={source === 'configs' ? 'PKC number or product' : 'PKC, request, opportunity or product'}
            onChange={e => {
              setSearch(e.target.value);
              setSelected(null);
              setPreview(null);
            }}
          />
        </label>
      </div>
      <div
        className="config-suggestions"
        role="radiogroup"
        aria-label={source === 'configs' ? 'Packaging Config suggestions' : 'Saved responses'}
      >
        {loading && <p role="status">Loading…</p>}
        {!loading && !rows.length && (
          <p className="empty">{source === 'configs' ? 'No Packaging Configs match.' : 'No saved responses match.'}</p>
        )}
        {!loading &&
          rows.map(row => {
            const usable = available(row),
              summary = layerSummary(row as Row);
            return (
              <button
                type="button"
                role="radio"
                aria-checked={selected?.SourceItemID === row.SourceItemID}
                aria-label={'Use ' + row.Label}
                key={row.Label + ':' + row.SourceItemID}
                className={'config-suggestion' + (selected?.SourceItemID === row.SourceItemID ? ' selected' : '')}
                disabled={busy || !usable.length}
                title={usable.length ? undefined : 'None of this response’s sections are available here.'}
                onClick={() => void choose(row)}
              >
                <span className="config-suggestion-head">
                  <strong>{row.Label}</strong>
                  <span>
                    {source === 'configs'
                      ? text(row.SourceProductCode ?? row.ProductCode) + ' · ' + text(row.ProductName)
                      : text(row.ProductName) + ' · ' + text(row.OpportunityNumber)}
                  </span>
                </span>
                <span className="config-suggestion-reasons">
                  {row.Reasons.map(reason => (
                    <span className="config-reason" key={reason}>
                      {reason}
                    </span>
                  ))}
                  {source === 'responses' && !!row.PackagingConfigNumber && (
                    <span className="config-reason">{String(row.PackagingConfigNumber)}</span>
                  )}
                </span>
                <span className="config-suggestion-facts">
                  <span>
                    <b>{summary.short}</b> {summary.label}
                  </span>
                  {source === 'configs' && (
                    <span>
                      Net weight {row.NetWeightGrams == null ? '—' : Number(row.NetWeightGrams).toLocaleString()} g
                    </span>
                  )}
                  <span>Pallet {text(row.PalletSize)}</span>
                  {source === 'configs' && (
                    <span>
                      Used {Number(row.UsageCount) || 0}× · last {date(row.LastUsedAt)}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
      </div>
      {selected && (
        <section className="panel config-preview" aria-label="Sections to copy">
          <h3>Copy from {selected.Label}</h3>
          {busy && !preview && <p role="status">Preparing preview…</p>}
          {preview && (
            <table>
              <thead>
                <tr>
                  <th>Copy</th>
                  <th>Section</th>
                  <th>From source</th>
                  <th>In this draft</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(preview.sections).map(([section, copied]) => {
                  const changes = changedFields(values, copied.values);
                  return (
                    <tr key={section}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'Copy ' + section}
                          checked={!!checked[section]}
                          onChange={e => setChecked({...checked, [section]: e.target.checked})}
                        />
                      </td>
                      <th scope="row">{section}</th>
                      <td>
                        {sectionSummary(section, copied)}
                        {copied.materials?.length > 0 && (
                          <small>
                            {copied.materials
                              .map(m => String(m.MaterialCode) + (m.UnitPrice == null ? ' (price blank)' : ''))
                              .join(', ')}
                          </small>
                        )}
                        {copied.warnings.map((warning, index) => (
                          <small className="config-preview-warning" key={index}>
                            {warning}
                          </small>
                        ))}
                      </td>
                      <td>
                        {changes ? changes + (changes === 1 ? ' field changes' : ' fields change') : 'Same as draft'}
                      </td>
                    </tr>
                  );
                })}
                {sections
                  .filter(section => !preview.sections[section])
                  .map(section => (
                    <tr key={section} className="config-preview-missing">
                      <td>
                        <input type="checkbox" aria-label={'Copy ' + section} disabled checked={false} />
                      </td>
                      <th scope="row">{section}</th>
                      <td colSpan={2}>Not in this source; left unchanged.</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      <div className="actions">
        <button type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !preview || !chosen.length}
          onClick={() => {
            if (preview && selected)
              onApply(
                {sections: Object.fromEntries(chosen.map(section => [section, preview.sections[section]]))},
                selected.Label
              );
          }}
        >
          Copy {chosen.length ? chosen.length + ' section' + (chosen.length === 1 ? '' : 's') : 'sections'}
        </button>
      </div>
    </Modal>
  );
}
