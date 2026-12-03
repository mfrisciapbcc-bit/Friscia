import { Suspense, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router';
import { LoaderCircle, X } from 'lucide-react';
import type { Tone } from '../lib/tools';
import { initials } from '../lib/format';

export function cx(...parts: (string | number | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const variantClass: Record<Variant, string> = {
  primary: 'bg-brand-fill text-white hover:bg-brand-fill-hover border border-transparent shadow-sm',
  secondary: 'bg-surface text-ink border border-line-strong hover:bg-surface-2',
  ghost: 'text-ink-2 hover:bg-surface-2 hover:text-ink border border-transparent',
  danger: 'bg-surface text-danger border border-line-strong hover:bg-danger-soft',
};

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md';
  icon?: ReactNode;
  to?: string;
}

export function Button({ variant = 'secondary', size = 'md', icon, to, className, children, ...rest }: BtnProps) {
  const cls = cx(
    'focus-ring inline-flex items-center justify-center gap-1.5 rounded-md font-semibold whitespace-nowrap transition-colors disabled:opacity-50 disabled:pointer-events-none',
    size === 'sm' ? 'h-8 px-2.5 text-[13px]' : 'h-10 px-3.5 text-[14px]',
    variantClass[variant],
    className,
  );
  if (to) {
    return (
      <Link to={to} className={cls}>
        {icon}
        {children}
      </Link>
    );
  }
  return (
    <button type="button" className={cls} {...rest}>
      {icon}
      {children}
    </button>
  );
}

export function Badge({ tone = 'gray', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cx(`tone-${tone}`, 'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12.5px] font-semibold whitespace-nowrap leading-5', className)}>
      <span className={cx(`dot-${tone}`, 'size-1.5 rounded-full')} aria-hidden />
      {children}
    </span>
  );
}

export function Avatar({ name, size = 28, hivis = false }: { name: string; size?: number; hivis?: boolean }) {
  return (
    <span
      className={cx('inline-grid shrink-0 place-items-center rounded-full font-semibold', hivis ? 'bg-hivis text-[#13161b]' : 'bg-brand-soft text-brand')}
      style={{ width: size, height: size, fontSize: size * 0.4 }}
      aria-hidden
    >
      {initials(name) || '?'}
    </span>
  );
}

export function Panel({ title, actions, children, className, bodyClass, id }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string; id?: string }) {
  return (
    <section id={id} className={cx('rounded-lg border border-line bg-surface print-plain', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          {title && <h2 className="text-[17px] font-bold leading-tight">{title}</h2>}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={bodyClass ?? 'p-4'}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, eyebrow, meta, actions, icon }: { title: ReactNode; eyebrow?: ReactNode; meta?: ReactNode; actions?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {eyebrow && <div className="mb-1 text-[13px] text-muted">{eyebrow}</div>}
        <h1 className="flex items-center gap-2.5 text-[30px] font-bold leading-[1.08] sm:text-[34px]">
          {icon && <span className="text-brand">{icon}</span>}
          <span className="min-w-0">{title}</span>
        </h1>
        {meta && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[14px] text-ink-2">{meta}</div>}
      </div>
      {actions && <div className="no-print flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, sub, tone, to }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'danger' | 'ok' | 'brand'; to?: string }) {
  const body = (
    <>
      <div className="text-[13px] font-semibold text-muted">{label}</div>
      <div
        className={cx(
          'font-display mt-1 text-[28px] font-bold leading-none tnum',
          tone === 'danger' ? 'text-danger' : tone === 'ok' ? 'text-ok' : tone === 'brand' ? 'text-brand' : 'text-ink',
        )}
      >
        {value}
      </div>
      {sub && <div className="mt-1.5 text-[13px] text-ink-2">{sub}</div>}
    </>
  );
  const cls = 'block rounded-lg border border-line bg-surface px-4 py-3.5';
  return to ? (
    <Link to={to} className={cx(cls, 'focus-ring hover:border-brand')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      {icon && <div className="mb-3 grid size-12 place-items-center rounded-full bg-brand-soft text-brand">{icon}</div>}
      <div className="font-display text-[19px] font-bold">{title}</div>
      {children && <div className="mt-1 max-w-md text-[14px] text-ink-2">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button');
    first?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx('flex max-h-[92vh] w-full flex-col rounded-t-xl border border-line bg-surface shadow-2xl sm:rounded-xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-[20px] font-bold">{title}</h2>
          <button type="button" onClick={onClose} className="focus-ring rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/**
 * A button that asks for confirmation inline (no browser confirm dialogs).
 * Red by default, for deletes; pass tone="plain" for actions that aren't destructive.
 */
export function ConfirmButton({ label, confirmLabel = 'Yes, delete', onConfirm, icon, size = 'md', prompt = 'Are you sure?', tone = 'danger' }: { label: string; confirmLabel?: string; onConfirm: () => void; icon?: ReactNode; size?: 'sm' | 'md'; prompt?: string; tone?: 'danger' | 'plain' }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button variant={tone === 'danger' ? 'danger' : 'secondary'} size={size} icon={icon} onClick={() => setAsking(true)}>
        {label}
      </Button>
    );
  return (
    <span className={cx('inline-flex flex-wrap items-center gap-2 rounded-md border px-2 py-1', tone === 'danger' ? 'border-danger/40 bg-danger-soft' : 'border-line-strong bg-surface-2')}>
      <span className={cx('text-[13px] font-semibold', tone === 'danger' ? 'text-danger' : 'text-ink')}>{prompt}</span>
      <Button
        size="sm"
        variant={tone === 'danger' ? 'danger' : 'primary'}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  );
}

export function KeyValue({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[14px]">
      {items.map((it) => (
        <div key={it.label} className="contents">
          <dt className="text-muted">{it.label}</dt>
          <dd className="text-ink">{it.value === '' || it.value == null ? <span className="text-muted">—</span> : it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProgressBar({ value, tone = 'brand', className }: { value: number; tone?: 'brand' | 'danger' | 'ok'; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={cx('h-1.5 w-full overflow-hidden rounded-full bg-line', className)} role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cx('h-full rounded-full', tone === 'danger' ? 'bg-danger' : tone === 'ok' ? 'bg-ok' : 'bg-brand')} style={{ width: `${v}%` }} />
    </div>
  );
}

export function SegmentedTabs<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex flex-wrap rounded-md border border-line-strong bg-surface p-0.5" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx('focus-ring rounded px-3 py-1.5 text-[13.5px] font-semibold', value === o.value ? 'bg-brand-fill text-white' : 'text-ink-2 hover:text-ink')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  useEffect(() => {
    const t = window.setTimeout(onDone, 2600);
    return () => window.clearTimeout(t);
  }, [message, onDone]);
  return (
    <div className="no-print fixed bottom-[max(16px,env(safe-area-inset-bottom))] left-1/2 z-[60] -translate-x-1/2 rounded-lg bg-ink px-4 py-2.5 text-[14px] font-semibold text-surface shadow-lg" role="status">
      {message}
    </div>
  );
}

/** Wraps a page that is downloaded on demand, showing a quiet loading line meanwhile. */
export function LazyPage({ children, label = 'Loading…' }: { children: ReactNode; label?: string }) {
  return (
    <Suspense
      fallback={
        <div className="flex items-center gap-2 py-16 text-muted" role="status">
          <LoaderCircle size={18} className="animate-spin" /> {label}
        </div>
      }
    >
      {children}
    </Suspense>
  );
}
