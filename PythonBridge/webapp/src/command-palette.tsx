import {useEffect, useMemo, useRef, useState} from 'react';
import {Icon, type IconName} from './icons';
import {configIdFrom, configNumber, goTo, sheetIdFrom, sheetNumber} from './route';

/** Ctrl K / ⌘K: jump to any page the user can open, or straight to a record by its number
 * (OPP-2026-10373, RCP-0000028373 or RCP 28373). Empty search shows favourites and recent pages. */
export type PaletteItem = {key: string; label: string; icon: IconName; group: string};
type Result = {id: string; label: string; detail: string; icon: IconName; run: () => void};

const RECENT = 'bridge:recent-pages';
export function rememberPage(key: string) {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT) || '[]') as string[];
    localStorage.setItem(RECENT, JSON.stringify([key, ...list.filter(k => k !== key)].slice(0, 6)));
  } catch {
    /* storage unavailable: recent pages are only a convenience */
  }
}
function recentPages(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT) || '[]');
    return Array.isArray(list) ? list.filter(k => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function wordStarts(words: string[], q: string): boolean {
  if (!q) return true;
  if (!words.length) return false;
  const [word, ...rest] = words;
  for (let n = Math.min(word.length, q.length); n > 0; n--)
    if (word.startsWith(q.slice(0, n)) && wordStarts(rest, q.slice(n))) return true;
  return wordStarts(rest, q);
}

// Word starts rank above inner matches, so "pr" finds Products before "Packaging Pricing".
function score(label: string, query: string) {
  const text = label.toLowerCase(),
    q = query.toLowerCase().trim();
  if (!q) return 1;
  if (text.startsWith(q)) return 4;
  if (text.split(/[\s/-]+/).some(word => word.startsWith(q))) return 3;
  // Pieces of the query starting consecutive words (e.g. "ingp" → INGredient Pricing).
  if (wordStarts(text.split(/[\s/-]+/).filter(Boolean), q.replace(/\s/g, ''))) return 2.5;
  if (text.includes(q)) return 2;
  // All characters in order (e.g. "ingp" → Ingredient Pricing).
  let at = 0;
  for (const ch of q.replace(/\s/g, '')) {
    at = text.indexOf(ch, at);
    if (at < 0) return 0;
    at++;
  }
  return 1;
}

export function CommandPalette({
  items,
  favourites,
  canOpen,
  onNavigate,
  onClose
}: {
  items: PaletteItem[];
  favourites: string[];
  canOpen: (page: string) => boolean;
  onNavigate: (page: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(''),
    [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal?.();
    input.current?.focus();
  }, []);
  const results = useMemo<Result[]>(() => {
    const page = (item: PaletteItem): Result => ({
      id: 'page:' + item.key,
      label: item.label,
      detail: item.group,
      icon: item.icon,
      run: () => onNavigate(item.key)
    });
    const q = query.trim();
    const records: Result[] = [];
    const opp = /^opp[-\s]?(\d{4})[-\s]?(\d{1,6})$/i.exec(q);
    if (opp && canOpen('opportunities')) {
      const number = 'OPP-' + opp[1] + '-' + opp[2].padStart(5, '0');
      records.push({
        id: 'opp:' + number,
        label: 'Open ' + number,
        detail: 'Opportunity',
        icon: 'opportunity',
        run: () => goTo({page: 'opportunities', record: number})
      });
    }
    const rcp = /^rcp[-\s]?(\d{1,10})$/i.exec(q);
    const sheet = rcp ? sheetIdFrom(rcp[1]) : null;
    if (sheet && canOpen('recipe-sheets'))
      records.push({
        id: 'rcp:' + sheet,
        label: 'Open ' + sheetNumber(sheet),
        detail: 'Recipe Sheet',
        icon: 'notes',
        run: () => goTo({page: 'recipe-sheets', record: sheetNumber(sheet)})
      });
    const pkc = /^pkc[-\s]?(\d{1,10})$/i.exec(q);
    const config = pkc ? configIdFrom(pkc[1]) : null;
    if (config && canOpen('packaging-configs'))
      records.push({
        id: 'pkc:' + config,
        label: 'Open ' + configNumber(config),
        detail: 'Packaging Config',
        icon: 'layout',
        run: () => goTo({page: 'packaging-configs', record: configNumber(config)})
      });
    if (!q) {
      const byKey = new Map(items.map(item => [item.key, item]));
      const pinned = favourites.map(key => byKey.get(key)).filter((item): item is PaletteItem => !!item);
      const recent = recentPages()
        .map(key => byKey.get(key))
        .filter((item): item is PaletteItem => !!item && !favourites.includes(item.key));
      return [
        ...pinned.map(item => ({...page(item), detail: 'Favourite'})),
        ...recent.map(item => ({...page(item), detail: 'Recent'})),
        ...items.filter(item => !favourites.includes(item.key) && !recent.includes(item)).map(page)
      ];
    }
    const pages = items
      .map(item => ({item, s: Math.max(score(item.label, q), score(item.group + ' ' + item.label, q) - 1)}))
      .filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map(x => page(x.item));
    return [...records, ...pages];
  }, [query, items, favourites, canOpen, onNavigate]);
  useEffect(() => setActive(0), [query]);
  const choose = (result: Result | undefined) => {
    if (!result) return;
    onClose();
    result.run();
  };
  return (
    <dialog
      ref={dialog}
      className="command-palette"
      aria-label="Go to page or record"
      onCancel={e => {
        e.preventDefault();
        onClose();
      }}
      onClick={e => {
        if (e.target === dialog.current) onClose();
      }}
    >
      <div className="command-palette-search">
        <Icon name="search" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls="command-palette-results"
          aria-activedescendant={results[active] ? 'command-result-' + active : undefined}
          aria-label="Go to page or record"
          placeholder="Page name, OPP-2026-10373, RCP-28373 or PKC-12"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive(i => Math.min(i + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive(i => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(results[active]);
            }
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <ul id="command-palette-results" role="listbox" aria-label="Results">
        {results.map((result, index) => (
          <li
            key={result.id}
            id={'command-result-' + index}
            role="option"
            aria-selected={index === active}
            onMouseMove={() => index !== active && setActive(index)}
            onClick={() => choose(result)}
          >
            <Icon name={result.icon} />
            <span>{result.label}</span>
            <small>{result.detail}</small>
          </li>
        ))}
        {!results.length && <li className="command-palette-empty">No page or record matches “{query}”.</li>}
      </ul>
    </dialog>
  );
}
