// Searchable drop-downs. A long drop-down (10+ choices) opens a search panel instead of the browser's
// list: type any part of a name or code, move with Up/Down, Enter or click to choose, Esc to close.
// The real <select> stays in the page and keeps its value, events, validation and accessibility; the
// panel only sets select.value and fires `change`, exactly as choosing from the native list would.
// An option's data-code (codes, vendor) is searched too and shown in small text under the name.
// Choices shaped "CODE — Name" show the name first and the code in small text.
// Touch screens keep the native picker, which is better there.

const MIN_CHOICES = 10;
type Choice = {index: number; text: string; name: string; code: string; disabled: boolean};

let open: {select: HTMLSelectElement; panel: HTMLDivElement; input: HTMLInputElement; list: HTMLUListElement} | null =
  null;
let active = 0,
  shown: Choice[] = [];

function eligible(el: Element | null): el is HTMLSelectElement {
  return (
    el instanceof HTMLSelectElement &&
    !el.multiple &&
    !el.disabled &&
    el.size <= 1 &&
    !el.closest('[data-native-select]') &&
    Array.from(el.options).filter(o => o.value !== '').length >= MIN_CHOICES
  );
}

function choicesOf(select: HTMLSelectElement): Choice[] {
  return Array.from(select.options).map((o, index) => {
    const text = o.text.trim(),
      split = /^([A-Z][A-Z0-9]*-[A-Z0-9-]*\d[A-Z0-9-]*)\s+[—–-]\s+(.+)$/.exec(text);
    return {
      index,
      text,
      name: split ? split[2] : text,
      code: o.dataset.code || (split ? split[1] : ''),
      disabled: o.disabled
    };
  });
}

function matches(choice: Choice, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const text = (choice.text + ' ' + choice.code).toLowerCase();
  return q.split(/\s+/).every(part => text.includes(part));
}

function render() {
  if (!open) return;
  const {select, input, list} = open;
  shown = choicesOf(select).filter(c => c.text && matches(c, input.value));
  active = Math.min(Math.max(active, 0), Math.max(shown.length - 1, 0));
  list.replaceChildren(
    ...shown.map((c, i) => {
      const li = document.createElement('li');
      li.id = 'select-search-option-' + i;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === active));
      if (c.disabled) li.setAttribute('aria-disabled', 'true');
      if (c.index === select.selectedIndex) li.classList.add('is-current');
      const name = document.createElement('span');
      name.textContent = c.name;
      li.append(name);
      if (c.code) {
        const code = document.createElement('small');
        code.textContent = c.code;
        li.append(code);
      }
      li.addEventListener('mousedown', e => e.preventDefault());
      li.addEventListener('click', () => choose(c));
      li.addEventListener('mousemove', () => {
        if (active !== i) {
          active = i;
          highlight();
        }
      });
      return li;
    })
  );
  if (!shown.length) {
    const li = document.createElement('li');
    li.className = 'select-search-empty';
    li.textContent = 'No match for "' + input.value.trim() + '"';
    list.append(li);
  }
  highlight();
}

function highlight() {
  if (!open) return;
  Array.from(open.list.children).forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
  open.input.setAttribute('aria-activedescendant', shown[active] ? 'select-search-option-' + active : '');
  (open.list.children[active] as HTMLElement | undefined)?.scrollIntoView({block: 'nearest'});
}

function place() {
  if (!open) return;
  const r = open.select.getBoundingClientRect(),
    width = Math.min(Math.max(r.width, 440), window.innerWidth - 16),
    below = window.innerHeight - r.bottom,
    up = below < 260 && r.top > below;
  const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
  Object.assign(open.panel.style, {
    left: left + 'px',
    width: width + 'px',
    top: up ? '' : r.bottom + 4 + 'px',
    bottom: up ? window.innerHeight - r.top + 4 + 'px' : '',
    maxHeight: Math.max(160, Math.min(420, (up ? r.top : below) - 16)) + 'px'
  });
}

function close(focusSelect = true) {
  if (!open) return;
  const {select, panel} = open;
  open = null;
  panel.remove();
  select.removeAttribute('aria-expanded');
  if (focusSelect) select.focus();
}

function choose(choice: Choice | undefined) {
  if (!open || !choice || choice.disabled) return;
  const {select} = open;
  close();
  if (select.selectedIndex !== choice.index) {
    select.selectedIndex = choice.index;
    select.dispatchEvent(new Event('input', {bubbles: true}));
    select.dispatchEvent(new Event('change', {bubbles: true}));
  }
}

function show(select: HTMLSelectElement, initial: string) {
  close(false);
  const panel = document.createElement('div');
  panel.className = 'select-search';
  const input = document.createElement('input');
  input.type = 'text';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'select-search-list');
  input.setAttribute('aria-label', 'Search ' + (select.getAttribute('aria-label') || 'choices'));
  input.placeholder = 'Type to search…';
  input.value = initial;
  const list = document.createElement('ul');
  list.id = 'select-search-list';
  list.setAttribute('role', 'listbox');
  panel.append(input, list);
  // Inside an open modal <dialog> the panel must live in the dialog to stay above it.
  (select.closest('dialog[open]') ?? document.body).append(panel);
  open = {select, panel, input, list};
  select.setAttribute('aria-expanded', 'true');
  active = Math.max(
    0,
    choicesOf(select).findIndex(c => c.index === select.selectedIndex)
  );
  input.addEventListener('input', () => {
    active = 0;
    render();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = Math.min(Math.max(active + (e.key === 'ArrowDown' ? 1 : -1), 0), shown.length - 1);
      highlight();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(shown[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') close(false);
  });
  render();
  place();
  input.focus();
  if (initial) input.setSelectionRange(initial.length, initial.length);
}

export function installSelectSearch(doc: Document = document) {
  if (window.matchMedia?.('(pointer: coarse)').matches) return;
  doc.addEventListener(
    'mousedown',
    e => {
      if (open && !open.panel.contains(e.target as Node)) close(false);
      const select = (e.target as Element | null)?.closest?.('select') ?? null;
      if (e.button !== 0 || !eligible(select)) return;
      e.preventDefault();
      select.focus();
      show(select, '');
    },
    true
  );
  doc.addEventListener(
    'keydown',
    e => {
      const select = e.target as Element | null;
      if (open || !eligible(select) || e.ctrlKey || e.metaKey) return;
      const printable = e.key.length === 1 && e.key !== ' ' && !e.altKey;
      if (printable || e.key === ' ' || e.key === 'Enter' || (e.altKey && e.key === 'ArrowDown') || e.key === 'F4') {
        e.preventDefault();
        show(select, printable ? e.key : '');
      }
    },
    true
  );
  // A value set any other way (code, tests) closes a stale panel; scrolling moves it with its field.
  doc.addEventListener('change', e => open && e.target === open.select && close(false), true);
  window.addEventListener('resize', () => close(false));
  doc.addEventListener('scroll', e => open && !open.panel.contains(e.target as Node) && place(), true);
}
