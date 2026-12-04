import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, FolderInput } from 'lucide-react';
import { PHOTO_PHASES, type PhotoPhase } from '../../lib/tools';
import { Button, cx } from '../ui';

/**
 * "Move to" for the selected photos: a button that opens a short list of the
 * phases. Nothing moves until a phase is actually chosen, so looking through
 * the list with the arrow keys is safe. A phase every selected photo is
 * already in is shown but cannot be chosen.
 */
export function MoveMenu({ disabled, already, onMove }: { disabled: boolean; already: (phase: PhotoPhase) => boolean; onMove: (phase: PhotoPhase) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = () => wrap.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]');
  const menuId = useId();

  const items = () => Array.from(wrap.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []);

  const close = (focusTrigger: boolean) => {
    setOpen(false);
    if (focusTrigger) trigger()?.focus();
  };

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target === trigger() && !disabled) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      // Close the list only; the selection stays.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      list[(at + step + list.length) % list.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      (e.key === 'Home' ? list[0] : list[list.length - 1])?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div ref={wrap} className="relative" onKeyDown={onKey}>
      <Button
        size="sm"
        icon={<FolderInput size={15} />}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        Move to
        <ChevronDown size={14} className={cx('-mr-0.5 transition-transform', open && 'rotate-180')} aria-hidden />
      </Button>
      {open && (
        <div id={menuId} role="menu" aria-label="Move selected photos to" className="absolute top-full left-0 z-30 mt-1.5 w-60 sm:right-0 sm:left-auto max-w-[calc(100vw-32px)] rounded-lg border border-line-strong bg-surface p-1 shadow-xl">
          {PHOTO_PHASES.map((p) => {
            const there = already(p);
            return (
              <button
                key={p}
                type="button"
                role="menuitem"
                aria-disabled={there || undefined}
                tabIndex={-1}
                onClick={() => {
                  if (there) return;
                  close(true);
                  onMove(p);
                }}
                className={cx(
                  'focus-ring flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-[14.5px] font-semibold sm:min-h-10',
                  there ? 'cursor-default text-muted' : 'text-ink hover:bg-surface-2 focus:bg-surface-2',
                )}
              >
                <span>{p}</span>
                {there && (
                  <span className="inline-flex items-center gap-1 text-[12.5px] font-medium">
                    <Check size={14} aria-hidden /> Already there
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
