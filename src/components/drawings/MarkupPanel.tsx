import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Trash2, X } from 'lucide-react';
import type { AppData, Comment } from '../../lib/types';
import { TEAM_MODE } from '../../lib/backend';
import { contactById } from '../../lib/store';
import { fmtDateTime } from '../../lib/format';
import { colorHex, hasNote, kindLabel, type Markup } from '../../lib/markup';
import { ActivityFeed } from '../Activity';
import { Button, SegmentedTabs, cx } from '../ui';

export type PanelTab = 'markups' | 'comments';

const rowButton = 'focus-ring inline-grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-ink';

function nameOf(m: Markup): string {
  return m.kind === 'pin' ? `pin ${m.num ?? ''}`.trim() : m.kind === 'text' ? 'text note' : kindLabel(m.kind).toLowerCase();
}

const Row = memo(function Row({
  m,
  author,
  selected,
  editing,
  onChoose,
  onEdit,
  onSave,
  onDelete,
}: {
  m: Markup;
  author: string;
  selected: boolean;
  /** This row's note is being rewritten. */
  editing: boolean;
  onChoose: (id: string) => void;
  onEdit: (id: string | null) => void;
  onSave: (id: string, text: string) => void;
  onDelete: (id: string) => void;
}) {
  const [text, setText] = useState(m.text ?? '');
  // Start from the saved note each time editing begins (not whenever a teammate's change arrives).
  const saved = useRef(m.text ?? '');
  saved.current = m.text ?? '';
  useEffect(() => {
    if (editing) setText(saved.current);
  }, [editing]);
  const note = (m.text ?? '').trim();
  const what = nameOf(m);
  const canSave = m.kind === 'pin' || text.trim().length > 0;
  return (
    <li id={`markup-row-${m.id}`} className={cx('rounded-md border', selected ? 'border-brand bg-brand-soft' : 'border-transparent hover:bg-surface-2')} aria-current={selected ? 'true' : undefined}>
      <div className="flex items-start gap-1">
        <button type="button" className="focus-ring flex min-w-0 flex-1 items-start gap-2.5 rounded-md px-2 py-2 text-left" onClick={() => onChoose(m.id)} title="Show on the sheet">
          {m.kind === 'pin' ? (
            <span className="mt-0.5 inline-grid size-6 shrink-0 place-items-center rounded-full text-[12.5px] font-bold text-white tnum" style={{ background: colorHex(m.color) }}>
              {m.num ?? ''}
            </span>
          ) : (
            <span className="mt-[7px] ml-1.5 mr-1 size-3 shrink-0 rounded-full border border-black/15" style={{ background: colorHex(m.color) }} aria-hidden />
          )}
          <span className="min-w-0 flex-1">
            {m.kind === 'pin' ? (
              <span className={cx('block text-[14.5px] break-words whitespace-pre-wrap', note ? 'text-ink' : 'text-muted italic')}>
                <span className="sr-only">Pin {m.num}: </span>
                {note || 'No note yet'}
              </span>
            ) : (
              <span className="block text-[14.5px] break-words text-ink">
                <span className={cx('font-semibold', m.kind === 'text' && note && 'sr-only')}>{kindLabel(m.kind)}</span>
                {m.kind === 'text' && note && <span className="whitespace-pre-wrap">{note}</span>}
              </span>
            )}
            <span className="mt-0.5 block text-[12.5px] text-muted">
              {author} · {fmtDateTime(m.at) || 'No date'}
              {m.editedAt ? ' · edited' : ''}
            </span>
          </span>
        </button>
        <span className="flex shrink-0 items-center pt-1 pr-1">
          {hasNote(m) && (
            <button type="button" className={rowButton} aria-label={`Edit the note on ${what}`} title="Edit the note" aria-expanded={editing} onClick={() => onEdit(editing ? null : m.id)}>
              <Pencil size={15} />
            </button>
          )}
          <button type="button" className={rowButton} aria-label={`Delete ${what}`} title="Delete" onClick={() => onDelete(m.id)}>
            <Trash2 size={15} />
          </button>
        </span>
      </div>
      {editing && (
        <form
          className="px-2 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) onSave(m.id, text.trim());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onEdit(null);
            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              if (canSave) onSave(m.id, text.trim());
            }
          }}
        >
          <label className="sr-only" htmlFor={`markup-note-${m.id}`}>
            Note on {what}
          </label>
          <textarea id={`markup-note-${m.id}`} className="input min-h-[64px]!" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="mt-1.5 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => onEdit(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" type="submit" disabled={!canSave}>
              Save note
            </Button>
          </div>
        </form>
      )}
    </li>
  );
});

/** The side panel: pinned comments, other markups, and the drawing's own comment thread. */
export const MarkupPanel = memo(function MarkupPanel({
  data,
  comments,
  markups,
  selectedId,
  hidden,
  tab,
  onTab,
  onHidden,
  onChoose,
  onSaveNote,
  onDelete,
  onComment,
  onClose,
}: {
  data: AppData;
  comments: Comment[];
  markups: Markup[];
  selectedId: string | null;
  hidden: boolean;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onHidden: (hidden: boolean) => void;
  onChoose: (id: string) => void;
  onSaveNote: (id: string, text: string) => void;
  onDelete: (id: string) => void;
  onComment: (text: string) => void;
  onClose: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const pins = useMemo(() => markups.filter((m) => m.kind === 'pin').sort((a, b) => (a.num ?? 0) - (b.num ?? 0) || a.at.localeCompare(b.at)), [markups]);
  const others = useMemo(() => markups.filter((m) => m.kind !== 'pin').reverse(), [markups]);
  const authors = useMemo(() => {
    const names = new Map<string, string>();
    for (const m of markups) if (!names.has(m.by)) names.set(m.by, contactById(data, m.by)?.name ?? 'Unknown user');
    return names;
  }, [markups, data]);
  const commentCount = comments.filter((c) => c.kind === 'comment').length;

  useEffect(() => {
    if (selectedId && tab === 'markups') document.getElementById(`markup-row-${selectedId}`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, tab]);

  const save = useCallback(
    (id: string, text: string) => {
      onSaveNote(id, text);
      setEditingId(null);
    },
    [onSaveNote],
  );

  const list = (items: Markup[]) => (
    <ol className="flex flex-col gap-0.5">
      {items.map((m) => (
        <Row key={m.id} m={m} author={authors.get(m.by) ?? 'Unknown user'} selected={m.id === selectedId} editing={m.id === editingId} onChoose={onChoose} onEdit={setEditingId} onSave={save} onDelete={onDelete} />
      ))}
    </ol>
  );

  return (
    <section id="sheet-panel" aria-label="Markups and comments" className="flex h-full min-h-0 flex-col bg-surface">
      <header className="flex shrink-0 items-center gap-2 border-b border-line py-2 pr-2 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-[17px] font-bold">Markups and comments</h2>
        <button type="button" className={rowButton} aria-label="Close markups and comments" title="Close" onClick={onClose}>
          <X size={18} />
        </button>
      </header>
      <div className="shrink-0 border-b border-line px-3 py-2">
        <SegmentedTabs
          value={tab}
          onChange={onTab}
          options={[
            { value: 'markups', label: `Markups (${markups.length})` },
            { value: 'comments', label: `Comments (${commentCount})` },
          ]}
        />
      </div>
      {/* The assistant button floats over the bottom corner: the end of the list can scroll clear of it. */}
      <div className={cx('min-h-0 flex-1 overflow-y-auto overscroll-contain', TEAM_MODE && 'pb-16')}>
        {tab === 'markups' ? (
          <div className="flex flex-col gap-4 p-3">
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-line px-3 py-2 text-[14px] font-semibold">
              Show markups on the sheet
              <button
                type="button"
                role="switch"
                aria-checked={!hidden}
                aria-label="Show markups on the sheet"
                onClick={() => onHidden(!hidden)}
                className={cx('focus-ring relative h-6 w-11 shrink-0 rounded-full transition-colors', hidden ? 'bg-line-strong' : 'bg-brand-fill')}
              >
                <span className={cx('absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform', !hidden && 'translate-x-5')} />
              </button>
            </label>
            <div>
              <h3 className="mb-1 px-1 text-[13px] font-semibold text-muted">Pinned comments ({pins.length})</h3>
              {pins.length ? list(pins) : <p className="px-1 text-[13.5px] text-ink-2">None yet. Choose the pinned comment tool, then click the spot on the sheet you want to ask or note something about.</p>}
            </div>
            <div>
              <h3 className="mb-1 px-1 text-[13px] font-semibold text-muted">Other markups ({others.length})</h3>
              {others.length ? list(others) : <p className="px-1 text-[13.5px] text-ink-2">None yet. Pick a tool above the sheet to cloud a change, draw, or type a note.</p>}
            </div>
          </div>
        ) : (
          <div className="p-3">
            <ActivityFeed data={data} comments={comments} onAdd={onComment} />
          </div>
        )}
      </div>
    </section>
  );
});
