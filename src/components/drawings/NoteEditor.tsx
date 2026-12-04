import { useEffect, useRef } from 'react';
import { Button, cx } from '../ui';

/** The small box for typing a text note or the note on a pinned comment. */
export function NoteEditor({
  label,
  value,
  onChange,
  onSave,
  onCancel,
  saveLabel,
  canBeEmpty,
  placeholder,
  className,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  saveLabel: string;
  /** A pin can be dropped first and its note written later; a text note needs words. */
  canBeEmpty?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const ok = canBeEmpty || value.trim().length > 0;
  return (
    <form
      className={cx('rounded-lg border border-line-strong bg-surface p-2.5 shadow-xl', className)}
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onSave();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          if (ok) onSave();
        }
      }}
    >
      <label className="label" htmlFor="sheet-note-text">
        {label}
      </label>
      <textarea id="sheet-note-text" ref={ref} className="input min-h-[68px]!" rows={3} maxLength={2000} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      <div className="mt-2 flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!ok} title="Ctrl+Enter also saves">
          {saveLabel}
        </Button>
      </div>
    </form>
  );
}
