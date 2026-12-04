import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { cx } from '../ui';

/** A button that opens a short list of actions. Closes on Escape, on a click elsewhere, and after a choice. */
export function Menu({ label, icon, text, children, align = 'right', buttonClass }: { label: string; icon: ReactNode; text?: string; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; buttonClass?: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    wrap.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]!.focus();
  };

  return (
    <div ref={wrap} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={text ? undefined : label}
        title={label}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'focus-ring inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-line-strong bg-surface text-[13.5px] font-semibold text-ink hover:bg-surface-2',
          text ? 'px-2.5' : 'w-9',
          buttonClass,
        )}
      >
        {icon}
        {text}
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className={cx('absolute top-full z-50 mt-1.5 w-[min(280px,calc(100vw-24px))] rounded-lg border border-line bg-surface p-1.5 shadow-xl', align === 'right' ? 'right-0' : 'left-0')}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

const itemClass = 'focus-ring flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[14.5px] font-medium text-ink hover:bg-surface-2 disabled:pointer-events-none disabled:opacity-50';

export function MenuItem({ icon, children, onClick, to, disabled }: { icon?: ReactNode; children: ReactNode; onClick?: () => void; to?: string; disabled?: boolean }) {
  const body = (
    <>
      <span className="shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </>
  );
  if (to) {
    return (
      <Link role="menuitem" to={to} className={itemClass} onClick={onClick}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" role="menuitem" className={itemClass} onClick={onClick} disabled={disabled}>
      {body}
    </button>
  );
}

export function MenuDivider() {
  return <div className="my-1.5 border-t border-line" role="separator" />;
}
