// Shows the full text of anything cut off, on hover: table cells (or elements inside them) whose text is
// clipped, and drop-downs or text boxes too narrow for their value. One listener for the whole workbench.
// Titles set by a screen itself are never replaced; automatic ones follow the current text.
const AUTO = 'data-auto-title';
let canvas: CanvasRenderingContext2D | null = null;

function clipped(el: Element) {
  return el.scrollWidth > el.clientWidth + 1;
}

/** Text shown by a drop-down or text box, and whether it is wider than the room inside the box. */
function controlOverflow(el: HTMLInputElement | HTMLSelectElement) {
  const text =
    el instanceof HTMLSelectElement
      ? (el.options[el.selectedIndex]?.text ?? '')
      : ['text', 'search', 'email', 'url', ''].includes(el.type)
        ? el.value
        : '';
  if (!text.trim()) return null;
  const cs = getComputedStyle(el);
  canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return null;
  canvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const arrow = el instanceof HTMLSelectElement && cs.appearance !== 'none' ? 20 : 0;
  const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - arrow;
  return canvas.measureText(text).width > room + 1 ? text.trim() : null;
}

function setAuto(el: Element, text: string | null) {
  if (el.hasAttribute('title') && !el.hasAttribute(AUTO)) return;
  if (text) {
    el.setAttribute('title', text);
    el.setAttribute(AUTO, '');
  } else if (el.hasAttribute(AUTO)) {
    el.removeAttribute('title');
    el.removeAttribute(AUTO);
  }
}

export function installTruncationTitles(root: Document = document) {
  const onControl = (event: Event) => {
    const el = event.target as Element | null;
    if (el instanceof HTMLSelectElement || el instanceof HTMLInputElement) setAuto(el, controlOverflow(el));
  };
  root.addEventListener(
    'mouseover',
    event => {
      const target = event.target as Element | null;
      if (target instanceof HTMLSelectElement || target instanceof HTMLInputElement) return onControl(event);
      const cell = target?.closest?.('td, th');
      if (!cell) return;
      for (let el: Element | null = target; el; el = el === cell ? null : el.parentElement) {
        if (el.matches('input, select, textarea, button')) return;
        if (el.hasAttribute('title') && !el.hasAttribute(AUTO)) return;
        const text = (el.textContent ?? '').trim();
        if (text && clipped(el)) return setAuto(el, text);
        setAuto(el, null);
      }
    },
    {passive: true}
  );
  // Keyboard users get the same text when a clipped box takes focus.
  root.addEventListener('focusin', onControl, {passive: true});
}
