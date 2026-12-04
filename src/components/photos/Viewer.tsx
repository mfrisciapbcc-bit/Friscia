import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Check, ChevronLeft, ChevronRight, Download, FileImage, Link2, LoaderCircle, Trash2, X } from 'lucide-react';
import type { AppData } from '../../lib/types';
import { PHOTO_PHASES } from '../../lib/tools';
import { contactById } from '../../lib/store';
import { fmtBytes, fmtDate, fmtDateTime } from '../../lib/format';
import { Button, ConfirmButton, cx } from '../ui';
import { fileExtension, type Photo } from './model';
import { claimedKind } from '../../lib/images';
import { useFileUrl } from './useFileUrl';
import { keepFullSize, useFullSize, warmFullSize } from './fullSize';

interface ViewerProps {
  photo: Photo;
  /** Where this photo sits in the set being looked through, counting from 1. */
  position: number;
  total: number;
  prev?: Photo;
  next?: Photo;
  data: AppData;
  /** Areas already used on this project, offered as suggestions. */
  areas: string[];
  onGo: (id: string) => void;
  onClose: () => void;
  /** Saves a change; resolves once it has been sent on to the team database (at once in single-user mode). */
  onSave: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDelete: (photo: Photo) => void;
  onDownload: (photo: Photo) => void;
  onCopyLink: () => void;
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

/** One photo, large, over the page: step through the set, read and fix its details, download or delete it. */
export function Viewer(props: ViewerProps) {
  const { photo, position, total, prev, next, onGo, onClose } = props;
  const root = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const live = useRef({ prev, next, onGo, onClose });
  live.current = { prev, next, onGo, onClose };

  // The page behind stays where it is while the viewer is open.
  useEffect(() => {
    const el = document.documentElement;
    const before = { overflow: el.style.overflow, paddingRight: el.style.paddingRight };
    const scrollbar = window.innerWidth - el.clientWidth;
    el.style.overflow = 'hidden';
    if (scrollbar > 0) el.style.paddingRight = `${scrollbar}px`;
    closeBtn.current?.focus({ preventScroll: true });
    return () => {
      el.style.overflow = before.overflow;
      el.style.paddingRight = before.paddingRight;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof HTMLElement ? e.target : null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      const choosing = !!t && t.tagName === 'SELECT';
      const { prev: p, next: n } = live.current;
      if (e.key === 'Escape') {
        // (A field with something typed in it takes the first Esc itself, to put back what was there.)
        if (e.defaultPrevented) return;
        e.preventDefault();
        live.current.onClose();
      } else if (e.key === 'ArrowLeft' && !typing && !choosing) {
        if (p) live.current.onGo(p.id);
      } else if (e.key === 'ArrowRight' && !typing && !choosing) {
        if (n) live.current.onGo(n.id);
      } else if (e.key === 'Tab' && root.current) {
        // Keep the keyboard inside the viewer.
        const stops = Array.from(root.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => x.offsetParent !== null);
        if (!stops.length) return;
        const first = stops[0]!;
        const last = stops[stops.length - 1]!;
        const at = document.activeElement;
        if (!root.current.contains(at)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && at === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && at === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Have the neighbours ready so stepping through feels instant, and let go of every other full-size
  // picture: only the one on show and the two either side of it are held.
  useEffect(() => {
    keepFullSize([photo.image?.id, prev?.image?.id, next?.image?.id]);
    warmFullSize(next?.image?.id);
    warmFullSize(prev?.image?.id);
  }, [photo.image?.id, prev?.image?.id, next?.image?.id]);
  useEffect(() => () => keepFullSize([]), []);

  const title = photo.caption || `${photo.phase} photo`;
  const arrow = 'focus-ring absolute top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white hover:bg-black/75 sm:size-12';

  return (
    <div ref={root} role="dialog" aria-modal="true" aria-label={`Photo ${position} of ${total}: ${title}`} className="fixed inset-0 z-50 flex flex-col bg-[#0b0d10] lg:flex-row">
      <div className="relative min-h-0 flex-1">
        <Stage key={photo.id} photo={photo} hasPrev={!!prev} hasNext={!!next} onPrev={() => prev && onGo(prev.id)} onNext={() => next && onGo(next.id)} onDownload={() => props.onDownload(photo)} />
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-3 bg-gradient-to-b from-black/60 to-transparent px-3 pt-[max(10px,env(safe-area-inset-top))] pb-6 text-white">
          <span className="rounded-full bg-black/40 px-2.5 py-1 text-[13.5px] font-semibold tnum" aria-hidden>
            {position} of {total}
          </span>
          <button ref={closeBtn} type="button" onClick={onClose} className="focus-ring pointer-events-auto inline-flex h-10 items-center gap-1.5 rounded-full bg-black/50 pr-3.5 pl-2.5 text-[14px] font-semibold text-white hover:bg-black/75">
            <X size={18} /> Close
          </button>
        </div>
        {prev && (
          <button type="button" className={cx(arrow, 'left-2 sm:left-4')} onClick={() => onGo(prev.id)} aria-label="Previous photo">
            <ChevronLeft size={24} />
          </button>
        )}
        {next && (
          <button type="button" className={cx(arrow, 'right-2 sm:right-4')} onClick={() => onGo(next.id)} aria-label="Next photo">
            <ChevronRight size={24} />
          </button>
        )}
      </div>
      <aside className="max-h-[48%] shrink-0 overflow-y-auto overscroll-contain border-t border-line bg-surface text-ink lg:max-h-none lg:w-[380px] lg:border-t-0 lg:border-l" aria-label="Photo details">
        <Details key={photo.id} {...props} />
      </aside>
    </div>
  );
}

/* ---------- the picture ---------- */

function Stage({ photo, hasPrev, hasNext, onPrev, onNext, onDownload }: { photo: Photo; hasPrev: boolean; hasNext: boolean; onPrev: () => void; onNext: () => void; onDownload: () => void }) {
  const full = useFullSize(photo.image?.id);
  const thumb = useFileUrl(photo.thumb?.id);
  const [fullShown, setFullShown] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const mover = useRef<HTMLDivElement>(null);
  const touch = useRef<{ id: number; x: number; y: number } | null>(null);

  // A sideways swipe belongs to the viewer. Claiming it stops the browser from treating a quick flick
  // as a scroll of its own, which would swallow the next tap (on Close, say).
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    let from: { x: number; y: number } | null = null;
    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      from = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!from || e.touches.length !== 1 || !t || !e.cancelable) return;
      if (Math.abs(t.clientX - from.x) > Math.abs(t.clientY - from.y)) e.preventDefault();
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
    };
  }, []);

  const slide = (dx: number) => {
    const el = mover.current;
    if (!el) return;
    el.style.transition = dx ? 'none' : 'transform 160ms ease-out';
    el.style.transform = dx ? `translateX(${dx}px)` : '';
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse') return;
    // A second finger means a pinch, not a swipe.
    touch.current = e.isPrimary ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
    if (!e.isPrimary) slide(0);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const s = touch.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - s.y)) slide((dx > 0 && !hasPrev) || (dx < 0 && !hasNext) ? dx / 4 : dx);
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const s = touch.current;
    touch.current = null;
    slide(0);
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) onNext();
    else onPrev();
  };
  const onPointerCancel = () => {
    touch.current = null;
    slide(0);
  };

  const alt = [photo.caption || `${photo.phase} photo`, photo.area, photo.takenOn ? `taken ${fmtDate(photo.takenOn)}` : ''].filter(Boolean).join(', ');
  const cannotShow = !photo.image || (full.failed && !thumb.url);
  /** The file never arrived (as opposed to arriving in a format this browser can't draw). */
  const gone = !photo.image || full.missing;

  return (
    <div ref={stage} className="absolute inset-0 touch-pan-y touch-pinch-zoom overflow-hidden select-none" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}>
      <div ref={mover} className="absolute inset-0 p-2 pt-14 sm:p-4 sm:pt-14">
        {cannotShow ? (
          <div className="flex size-full flex-col items-center justify-center gap-3 px-14 text-center text-white sm:px-20">
            <span className="grid size-14 place-items-center rounded-full bg-white/10">
              <FileImage size={26} />
            </span>
            {gone ? (
              <>
                <div className="font-display text-[20px] font-bold">This picture could not be loaded</div>
                <p className="max-w-sm text-[14px] text-white/75">
                  {photo.image
                    ? 'The picture file did not come through. Check your connection and open the photo again. Photos brought in from a backup file come without their pictures, because backups only hold the details.'
                    : 'There is no picture file stored with this photo.'}
                </p>
              </>
            ) : (
              <>
                <div className="font-display text-[20px] font-bold">This picture can't be shown here</div>
                <p className="max-w-sm text-[14px] text-white/75">
                  {claimedKind(photo.image!.name, photo.image!.type) !== 'unknown'
                    ? `${photo.image!.name} appears to be damaged: it is a ${fileExtension(photo.image!.name) || 'picture'} file that will not open. You can still download it to check it on another device.`
                    : `${photo.image!.name} is ${fileExtension(photo.image!.name) ? `a ${fileExtension(photo.image!.name)} file` : 'in a format'} this browser can't open. It is stored safely as it was added. Download it to open it on your computer or phone.`}
                </p>
                <Button icon={<Download size={16} />} onClick={onDownload}>
                  Download {fmtBytes(photo.image!.size)}
                </Button>
              </>
            )}
          </div>
        ) : (
          // The pictures let touches through to the frame: the small one under a finger is swapped for the full-size one mid-swipe.
          <div className="relative size-full">
            {thumb.url && !fullShown && <img src={thumb.url} alt="" draggable={false} onError={thumb.onError} className="pointer-events-none absolute inset-0 size-full object-contain" />}
            {full.url && !full.failed && (
              <img
                src={full.url}
                alt={alt}
                draggable={false}
                data-photo-full
                onLoad={() => setFullShown(true)}
                onError={full.onError}
                className={cx('pointer-events-none absolute inset-0 size-full object-contain', !fullShown && 'opacity-0')}
              />
            )}
            {!fullShown && !full.failed && (
              <span className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center" role="status">
                <span className="inline-flex items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 text-[13px] font-semibold text-white">
                  <LoaderCircle size={15} className="animate-spin" /> Loading full size
                </span>
              </span>
            )}
            {full.failed && (
              <span className="absolute inset-x-0 bottom-3 flex justify-center px-3">
                <span className="rounded-md bg-black/70 px-3 py-1.5 text-center text-[13px] font-semibold text-white">Showing the small preview. The full-size picture could not be loaded.</span>
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- the details, edited in place ---------- */

type Editable = 'caption' | 'phase' | 'takenOn' | 'area' | 'notes';

/** After a change reaches the team database, how long to keep showing it over copies still on their way back. */
const SETTLE_MS = 1500;

function Details({ photo, data, areas, onSave, onDelete, onDownload, onCopyLink }: ViewerProps) {
  const [saved, setSaved] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      window.clearTimeout(timer.current);
    },
    [],
  );

  // In team mode every saved change comes back from the server, and a quick run of edits can bring back
  // an older copy (say, from before the area was typed) after a newer one. What was just typed here keeps
  // showing until its own change has gone through, so fields never jump back to what they were.
  const [mine, setMine] = useState<Partial<Record<Editable, { value: string; n: number }>>>({});
  const count = useRef(0);
  const shown = (k: Editable): string => mine[k]?.value ?? photo[k];

  const save = (patch: Partial<Record<Editable, string>>) => {
    const n = ++count.current;
    const keys = Object.keys(patch) as Editable[];
    setMine((m) => {
      const next = { ...m };
      for (const k of keys) next[k] = { value: patch[k] ?? '', n };
      return next;
    });
    const settle = () =>
      window.setTimeout(() => {
        if (!alive.current) return;
        setMine((m) => {
          const next = { ...m };
          for (const k of keys) if (next[k]?.n === n) delete next[k];
          return next;
        });
      }, SETTLE_MS);
    onSave(photo.id, patch).then(settle, settle);
    setSaved(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaved(false), 2200);
  };

  const by = contactById(data, photo.record.createdById);
  const size = [photo.width && photo.height ? `${photo.width} × ${photo.height} px` : '', photo.image ? fmtBytes(photo.image.size) : ''].filter(Boolean).join(' · ');

  return (
    <div className="flex flex-col gap-3.5 p-4 pb-[max(16px,env(safe-area-inset-bottom))]">
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h2 className="text-[18px] font-bold leading-tight">
          Photo <span className="tnum">{photo.number}</span>
        </h2>
        <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-ok" role="status" aria-live="polite">
          {saved && (
            <>
              <Check size={15} /> Saved
            </>
          )}
        </span>
      </div>

      <InlineField id="photo-caption" label="Caption" value={shown('caption')} placeholder="What does this photo show?" onCommit={(v) => save({ caption: v })} />

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="photo-phase">
            Phase
          </label>
          <select id="photo-phase" className="input" value={shown('phase')} onChange={(e) => save({ phase: e.target.value })}>
            {PHOTO_PHASES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>
        <InlineField id="photo-date" label="Date taken" kind="date" value={shown('takenOn')} onCommit={(v) => save({ takenOn: v })} />
      </div>

      <InlineField id="photo-area" label="Location / area" value={shown('area')} placeholder="Roof, north elevation, Room 104" list="photo-area-options" onCommit={(v) => save({ area: v })} />
      <datalist id="photo-area-options">
        {areas.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>

      <InlineField id="photo-notes" label="Notes" kind="multiline" value={shown('notes')} placeholder="Anything worth remembering about this photo" onCommit={(v) => save({ notes: v })} />

      <p className="text-[12.5px] text-muted">Changes are saved as you make them.</p>

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-t border-line pt-3.5 text-[13.5px]">
        <dt className="text-muted">Added by</dt>
        <dd>{by?.name ?? 'Not recorded'}</dd>
        <dt className="text-muted">Added on</dt>
        <dd>{fmtDateTime(photo.record.createdAt) || '—'}</dd>
        {size && (
          <>
            <dt className="text-muted">Picture</dt>
            <dd className="tnum">{size}</dd>
          </>
        )}
      </dl>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3.5">
        {photo.image && (
          <Button size="sm" icon={<Download size={15} />} onClick={() => onDownload(photo)}>
            Download
          </Button>
        )}
        <Button size="sm" icon={<Link2 size={15} />} onClick={onCopyLink}>
          Copy link
        </Button>
        <ConfirmButton size="sm" label="Delete" icon={<Trash2 size={15} />} prompt="Delete this photo?" onConfirm={() => onDelete(photo)} />
      </div>
    </div>
  );
}

/**
 * A field that saves itself: on leaving it, or on Enter. Esc puts back what
 * was there. If the photo changes under the cursor (a swipe to the next one),
 * whatever was typed is saved first rather than lost. Only what the person
 * actually typed is ever saved: a field that was merely visited never writes
 * back what it happened to be showing.
 */
function InlineField({ id, label, value, onCommit, kind = 'text', placeholder, list }: { id: string; label: string; value: string; onCommit: (v: string) => void; kind?: 'text' | 'multiline' | 'date'; placeholder?: string; list?: string }) {
  const [draft, setDraft] = useState(value);
  /** True from the first keystroke until the change is saved or taken back. */
  const typed = useRef(false);
  const live = useRef({ draft, value, onCommit });
  live.current = { draft, value, onCommit };

  // Someone else changed it (or it was saved): show the new value unless something is being typed here.
  useEffect(() => {
    if (!typed.current) setDraft(value);
  }, [value]);

  useEffect(
    () => () => {
      const l = live.current;
      if (typed.current && l.draft.trim() !== l.value && (kind !== 'date' || l.draft)) l.onCommit(l.draft.trim());
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const commit = () => {
    if (!typed.current) return;
    typed.current = false;
    const v = draft.trim();
    // A date can't be left empty: put the one it had back.
    if (kind === 'date' && !v) {
      setDraft(value);
      return;
    }
    if (v !== draft) setDraft(v);
    if (v !== value) onCommit(v);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      if (!typed.current) return; // nothing to take back: let Esc close the viewer
      e.preventDefault();
      e.stopPropagation();
      typed.current = false;
      setDraft(value);
    } else if (e.key === 'Enter' && kind !== 'multiline') {
      e.preventDefault();
      commit();
    }
  };
  const shared = {
    id,
    value: draft,
    placeholder,
    onBlur: commit,
    onKeyDown,
    onChange: (e: { target: { value: string } }) => {
      typed.current = true;
      setDraft(e.target.value);
    },
  };

  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {kind === 'multiline' ? (
        <textarea {...shared} className="input !min-h-[76px]" rows={3} />
      ) : (
        <input {...shared} type={kind === 'date' ? 'date' : 'text'} list={list} autoComplete="off" className="input" />
      )}
    </div>
  );
}
