import {
  useContext,
  Children,
  useEffect,
  useRef,
  useState,
  useId,
  type ReactNode,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import {ViewTrailContext, ViewTrail, viewLabel} from './view-trail';
import {createPortal} from 'react-dom';
import {text} from './api';
import {Icon, IconButton, type IconName} from './icons';
export function Badge({value}: {value: unknown}) {
  return <span className={'badge ' + String(value).toLowerCase().replaceAll(' ', '-')}>{text(value)}</span>;
}
export function Notification({
  value,
  error = false,
  severity,
  onDismiss
}: {
  value: string;
  error?: boolean;
  severity?: 'success' | 'error' | 'warning';
  onDismiss?: () => void;
}) {
  const tone = severity ?? (error ? 'error' : 'success');
  const ref = useRef<HTMLDivElement>(null),
    [dismissed, setDismissed] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const dismiss = () => {
    setDismissed(true);
    dismissRef.current?.();
  };
  useEffect(() => {
    setDismissed(false);
    if (!value) return;
    const frame = requestAnimationFrame(() => ref.current?.showPopover?.());
    return () => cancelAnimationFrame(frame);
  }, [value]);
  useEffect(() => {
    if (!value || tone !== 'success') return;
    const timer = window.setTimeout(dismiss, 12000);
    return () => window.clearTimeout(timer);
  }, [value, tone]);
  return value && !dismissed ? (
    <div
      ref={ref}
      popover="manual"
      className={'floating-notification notice ' + tone}
      role={tone === 'success' ? 'status' : 'alert'}
    >
      <span>{value}</span>
      <IconButton icon="close" label="Dismiss notification" onClick={dismiss} />
    </div>
  ) : null;
}
export function ErrorNote({value}: {value: string}) {
  return <Notification value={value} error />;
}
export function InfoTip({text, icon = 'info'}: {text: string; icon?: IconName}) {
  const trigger = useRef<HTMLSpanElement>(null),
    tip = useRef<HTMLSpanElement>(null),
    id = useId();
  const [open, setOpen] = useState(false);
  function position() {
    const node = trigger.current,
      popup = tip.current;
    if (!node || !popup) return;
    const anchor = node.getBoundingClientRect(),
      dialog = node.closest('dialog')?.getBoundingClientRect();
    const left = Math.max(8, dialog ? dialog.left + 8 : 8),
      right = Math.min(window.innerWidth - 8, dialog ? dialog.right - 8 : window.innerWidth - 8);
    const top = Math.max(8, dialog ? dialog.top + 8 : 8),
      bottom = Math.min(window.innerHeight - 8, dialog ? dialog.bottom - 8 : window.innerHeight - 8);
    popup.style.maxWidth = Math.max(1, Math.min(320, right - left)) + 'px';
    popup.style.maxHeight = Math.max(1, bottom - top) + 'px';
    const box = popup.getBoundingClientRect();
    popup.style.left = Math.max(left, Math.min(anchor.left, right - box.width)) + 'px';
    const below = anchor.bottom + 6;
    popup.style.top =
      Math.max(top, Math.min(below + box.height <= bottom ? below : anchor.top - box.height - 6, bottom - box.height)) +
      'px';
  }
  function show() {
    tip.current?.showPopover();
    position();
    setOpen(true);
  }
  function hide() {
    tip.current?.hidePopover();
    setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);
  return (
    <span
      ref={trigger}
      className="info-tip"
      tabIndex={0}
      role="note"
      aria-label={text}
      aria-describedby={open ? id : undefined}
      onMouseEnter={show}
      onMouseLeave={() => {
        if (document.activeElement !== trigger.current) hide();
      }}
      onFocus={show}
      onBlur={hide}
      onClick={show}
      onKeyDown={e => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          e.stopPropagation();
          hide();
        }
      }}
    >
      <Icon name={icon} />
      <span ref={tip} id={id} role="tooltip" popover="manual" className="info-tooltip">
        {text}
      </span>
    </span>
  );
}
export function FieldLabel({children, help}: {children: ReactNode; help?: string}) {
  return (
    <span className="field-label">
      <span className="field-label-text">{children}</span>
      {help && <InfoTip text={help} />}
    </span>
  );
}
export function LayoutPanel({children, ...props}: HTMLAttributes<HTMLElement>) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({block: 'nearest'});
  }, []);
  const parts = Children.toArray(children),
    footer = parts.pop();
  return (
    <aside ref={ref} {...props}>
      <div className="layout-panel-body">{parts}</div>
      <div className="layout-panel-footer">{footer}</div>
    </aside>
  );
}
export function ColumnOrder<T extends string>({
  columns,
  labels,
  onChange
}: {
  columns: T[];
  labels: Record<T, string>;
  onChange: (columns: T[]) => void;
}) {
  const [dragging, setDragging] = useState<T | null>(null);
  function move(from: T, to: T) {
    if (from === to) return;
    const next = columns.filter(c => c !== from);
    next.splice(columns.indexOf(to), 0, from);
    onChange(next);
  }
  function step(index: number, offset: number) {
    const next = [...columns];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next);
  }
  return (
    <ol className="column-order" aria-label="Column order">
      {columns.map((column, index) => (
        <li
          key={column}
          draggable
          onDragStart={e => {
            setDragging(column);
            e.dataTransfer.setData('text/plain', column);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragEnd={() => setDragging(null)}
          onDragOver={e => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          }}
          onDrop={e => {
            e.preventDefault();
            const source = e.dataTransfer.getData('text/plain') as T;
            if (columns.includes(source)) move(source, column);
            setDragging(null);
          }}
          className={dragging === column ? 'dragging' : ''}
        >
          <span className="drag-handle" title="Drag to reorder">
            <Icon name="drag" />
          </span>
          <span>{labels[column]}</span>
          <IconButton
            icon="up"
            label={'Move ' + labels[column] + ' left'}
            disabled={index === 0}
            onClick={() => step(index, -1)}
          />
          <IconButton
            icon="down"
            label={'Move ' + labels[column] + ' right'}
            disabled={index === columns.length - 1}
            onClick={() => step(index, 1)}
          />
        </li>
      ))}
    </ol>
  );
}
export function PageSizeSetting({value, onChange}: {value: number; onChange: (size: number) => void}) {
  const [input, setInput] = useState(String(value));
  useEffect(() => setInput(String(value)), [value]);
  const apply = () => {
    const size = Number(input);
    if (Number.isInteger(size) && size >= 1 && size <= 500) onChange(size);
    else setInput(String(value));
  };
  return (
    <label className="page-size-setting">
      Records per page
      <input
        aria-label="Records per page"
        type="number"
        min="1"
        max="500"
        step="1"
        value={input}
        onChange={e => setInput(e.target.value)}
        onBlur={apply}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}
export function Pager({
  page,
  size,
  total,
  hasMore = false,
  busy,
  onPage,
  onSize,
  unit = 'records'
}: {
  page: number;
  size: number;
  total?: number;
  hasMore?: boolean;
  busy: boolean;
  onPage: (n: number) => void;
  onSize: (n: number) => void;
  unit?: string;
}) {
  const [input, setInput] = useState(String(size));
  useEffect(() => setInput(String(size)), [size]);
  return (
    <div className="pager">
      <span>
        {total === undefined
          ? 'Page ' + page
          : total.toLocaleString() + ' ' + unit + ' · Page ' + page + ' of ' + Math.max(1, Math.ceil(total / size))}
      </span>
      <label>
        Per page{' '}
        <input
          aria-label="Rows per page"
          type="number"
          min="1"
          max="500"
          step="1"
          value={input}
          disabled={busy}
          onChange={e => setInput(e.target.value)}
          onBlur={() => {
            const n = Number(input);
            if (Number.isInteger(n) && n >= 1 && n <= 500) onSize(n);
            else setInput(String(size));
          }}
          onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </label>
      <IconButton icon="left" label="Previous" disabled={busy || page <= 1} onClick={() => onPage(page - 1)} />
      <IconButton
        icon="right"
        label="Next"
        disabled={busy || (total === undefined ? !hasMore : page * size >= total)}
        onClick={() => onPage(page + 1)}
      />
    </div>
  );
}

export function Modal({
  children,
  label,
  onClose,
  className = 'dialog',
  hidden = false,
  dirty = false
}: {
  children: ReactNode;
  label: string;
  onClose: () => void;
  className?: string;
  hidden?: boolean;
  /** Unsaved changes: shows "Unsaved changes" beside the title. */
  dirty?: boolean;
}) {
  const path = [...useContext(ViewTrailContext), viewLabel(label)];
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    if (!hidden) {
      node.showModal();
      // A dialog can name the control to start in.
      node.querySelector<HTMLElement>('[data-autofocus]')?.focus();
      // The browser focuses the first control. When that is a help icon its tip would open by itself.
      if (document.activeElement?.matches('.info-tip')) {
        node.tabIndex = -1;
        node.focus();
      }
    } else node.close();
    return () => node.close();
  }, [hidden]);
  // Ctrl+S (Cmd+S) saves from anywhere in the dialog: it presses the dialog's own enabled save button,
  // so every rule of that button (and its review step) still applies. The browser's "save page" never opens.
  useEffect(() => {
    const node = ref.current!;
    const save = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      e.stopPropagation();
      const button = Array.from(node.querySelectorAll<HTMLButtonElement>('button.primary')).find(
        b => !b.disabled && b.closest('dialog') === node && /save/i.test(b.textContent ?? '')
      );
      button?.click();
    };
    node.addEventListener('keydown', save);
    return () => node.removeEventListener('keydown', save);
  }, []);
  // Escape disabled form fieldsets, but retain workspace styles and session locking.
  // Portal events still bubble through React: keep submits inside this dialog.
  return createPortal(
    <ViewTrailContext.Provider value={path}>
      <dialog
        ref={ref}
        className={className}
        aria-label={label}
        data-dirty={dirty ? 'true' : undefined}
        onSubmit={e => e.stopPropagation()}
        onCancel={e => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      >
        {children}
        {!hidden && <ViewTrail path={path} />}
      </dialog>
    </ViewTrailContext.Provider>,
    document.querySelector('.app') || document.body
  );
}

/** Why a save button is disabled: the first rule that applies. Busy/loading states give no message
 * because they pass on their own. */
export function blockedReason(rules: [boolean, string][]) {
  return rules.find(([applies]) => applies)?.[1] ?? '';
}
export const UNKNOWN_SAVE = 'The last save result is unknown. Refresh before saving again.';
/** A short note beside a disabled save button saying what to do. */
export function SaveHint({reason}: {reason: string}) {
  return reason ? <span className="save-blocked-hint">{reason}</span> : null;
}

/** One look for "nothing to show": the message, an optional hint, and Clear filters when filters hide rows. */
export function EmptyState({title, hint, onClear}: {title: string; hint?: string; onClear?: () => void}) {
  return (
    <div className="empty empty-state">
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
      {onClear && (
        <button type="button" onClick={onClear}>
          Clear filters
        </button>
      )}
    </div>
  );
}

export type MenuItem = {
  label: string;
  /** Accessible name when it should say more than the visible label (e.g. which item it acts on). */
  ariaLabel?: string;
  onClick: () => void;
  disabled?: boolean;
  /** Destructive: shown last, apart and in red. */
  danger?: boolean;
  hint?: string;
};

/** A button that opens a short list of actions. Escape or a click outside closes it; arrow keys move between
 * items. Items are role="menuitem" buttons and keep their own accessible names. */
export function MenuButton({
  label,
  ariaLabel,
  icon,
  items,
  disabled = false,
  className = ''
}: {
  label?: string;
  ariaLabel: string;
  icon?: IconName;
  items: MenuItem[];
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false),
    [place, setPlace] = useState<{top?: number; bottom?: number; left?: number; right?: number}>({});
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    list = useRef<HTMLDivElement>(null),
    id = useId();
  // The open list is rendered outside table cells and scroll areas (sticky columns would paint over it):
  // into the surrounding <dialog> when there is one (the top layer), otherwise into the page body.
  const host = open ? (trigger.current?.closest('dialog') ?? document.body) : null;
  const inside = (target: EventTarget | null) =>
    !!root.current?.contains(target as Node) || !!list.current?.contains(target as Node);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    // The list is fixed to the viewport (so table and dialog scroll areas never clip it); scrolling or
    // resizing would leave it behind its button, so it closes instead.
    const close = (e: Event) => {
      if (!inside(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    list.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    return () => {
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  function toggle() {
    if (!open && trigger.current) {
      const r = trigger.current.getBoundingClientRect();
      // Open towards the middle of the window: from the button's left edge in the left half, from its
      // right edge otherwise; downwards, or upwards when the button is near the bottom.
      const side =
        r.left + r.width / 2 < window.innerWidth / 2
          ? {left: r.left}
          : {right: Math.max(8, window.innerWidth - r.right)};
      setPlace(
        r.bottom + 40 * items.length + 24 > window.innerHeight && r.top > window.innerHeight / 2
          ? {bottom: window.innerHeight - r.top + 4, ...side}
          : {top: r.bottom + 4, ...side}
      );
    }
    setOpen(o => !o);
  }
  if (!items.length) return null;
  const ordered = [...items.filter(i => !i.danger), ...items.filter(i => i.danger)];
  function keys(e: ReactKeyboardEvent) {
    if (e.key === 'Escape') {
      if (!open) return;
      // Close only the menu: without preventDefault the browser also closes the surrounding <dialog>.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const enabled = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const at = enabled.indexOf(document.activeElement as HTMLButtonElement);
    enabled[(at + (e.key === 'ArrowDown' ? 1 : enabled.length - 1)) % enabled.length]?.focus();
  }
  return (
    <div className={'menu-button ' + className} ref={root} onKeyDown={keys}>
      <button
        type="button"
        ref={trigger}
        className={label ? 'menu-button-trigger' : 'menu-button-trigger icon-only'}
        aria-label={ariaLabel}
        title={label ? undefined : ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={toggle}
      >
        {icon && <Icon name={icon} />}
        {label && <span>{label}</span>}
        {label && <Icon name="down" />}
      </button>
      {open &&
        host &&
        createPortal(
          <div
            ref={list}
            className="menu-button-list"
            role="menu"
            id={id}
            aria-label={ariaLabel}
            style={{position: 'fixed', ...place}}
          >
            {ordered.map((item, index) => (
              <button
                type="button"
                role="menuitem"
                key={index}
                aria-label={item.ariaLabel ?? item.label}
                disabled={item.disabled}
                className={(item.danger ? 'danger' : '') + (item.danger && index > 0 ? ' separated' : '')}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                <span>{item.label}</span>
                {item.hint && <small>{item.hint}</small>}
              </button>
            ))}
          </div>,
          host
        )}
    </div>
  );
}
