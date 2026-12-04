import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router';
import { ArrowLeft, ChevronLeft, ChevronRight, Ellipsis, EyeOff, FileDown, FileUp, ImageDown, LoaderCircle, Maximize, MoveHorizontal, Pencil, Printer, Trash2, TriangleAlert, ZoomIn, ZoomOut } from 'lucide-react';
import type { AttachmentRef, Project, ToolRecord } from '../../lib/types';
import { useStore } from '../../lib/store';
import { getTool } from '../../lib/tools';
import { getFile } from '../../lib/attachments';
import { downloadBlob } from '../../lib/csv';
import { fmtDate, plural, uid } from '../../lib/format';
import { acquireSheetFile, sheetErrorText, type SheetPage } from '../../lib/pdf';
import { hasNote, keepOnSheet, kindLabel, moveMarkup, nextPinNumber, toStored, type Markup, type MarkupColor, type MarkupWeight, type SheetSize } from '../../lib/markup';
import { StatusBadge } from '../values';
import { Button, ConfirmButton, Toast, cx } from '../ui';
import { canvasBlob, printPicture, releaseCanvas, renderMarkedUp } from './exportSheet';
import { Menu, MenuDivider, MenuItem } from './Menu';
import { MarkupPanel, type PanelTab } from './MarkupPanel';
import { NoteEditor } from './NoteEditor';
import { drawingsInOrder } from './sheetFile';
import { SheetView, type FitMode, type SheetViewEvents, type Tool } from './sheetView';
import { useMarkupSession } from './useMarkups';
import { useSheetPicker } from './useSheetPicker';
import { IconButton, TOOLS, ViewerToolbar } from './ViewerToolbar';
import './viewer.css';

/** What the person last chose, kept while the app is open so the next sheet starts the same way. */
const prefs: { color: MarkupColor; weight: MarkupWeight; panel: boolean | null; tab: PanelTab } = { color: 'red', weight: 1, panel: null, tab: 'markups' };

type NoteState = { mode: 'new'; kind: 'text' | 'pin'; x: number; y: number; size: number; color: MarkupColor; num?: number } | { mode: 'edit'; id: string };

interface ViewInfo {
  percent: number;
  fit: FitMode;
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);
  return on;
}

/**
 * Where the page's content area is. The viewer fills everything below the app header, beside the
 * navigation and short of anything the page makes room for on the right (the assistant panel),
 * whatever else is showing above it.
 */
function measureMain(): { top: number; left: number; right: number } {
  const main = document.querySelector('main');
  const header = document.querySelector('header');
  const r = main?.getBoundingClientRect();
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const width = document.documentElement.clientWidth;
  return { top: Math.round(Math.max(r?.top ?? 0, headerBottom, 0)), left: Math.round(Math.max(r?.left ?? 0, 0)), right: Math.round(Math.max(width - (r?.right ?? width), 0)) };
}

function useMainRect(): { top: number; left: number; right: number } {
  const [rect, setRect] = useState(measureMain);
  useLayoutEffect(() => {
    const update = () =>
      setRect((prev) => {
        const next = measureMain();
        return next.top === prev.top && next.left === prev.left && next.right === prev.right ? prev : next;
      });
    update();
    const main = document.querySelector('main');
    const ro = new ResizeObserver(update);
    if (main) ro.observe(main);
    ro.observe(document.body);
    // Notices that come and go above the page (offline, storage full) push the content down.
    const frame = main?.parentElement?.parentElement;
    const mo = new MutationObserver(update);
    if (frame) mo.observe(frame, { childList: true });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, { passive: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update);
    };
  }, []);
  return rect;
}

function ZoomControls({ listeners, view, shown }: { listeners: Set<(info: ViewInfo) => void>; view: () => SheetView | null; shown: boolean }) {
  const [info, setInfo] = useState<ViewInfo>({ percent: 100, fit: 'sheet' });
  useEffect(() => {
    listeners.add(setInfo);
    return () => {
      listeners.delete(setInfo);
    };
  }, [listeners]);
  return (
    <div className={cx('no-print absolute bottom-3 left-3 z-10 items-center rounded-lg border border-line bg-surface p-0.5 shadow-md', shown ? 'flex' : 'hidden')} role="group" aria-label="Zoom">
      <IconButton label="Zoom out" title="Zoom out (−)" onClick={() => view()?.zoomBy(1 / 1.4)}>
        <ZoomOut size={18} />
      </IconButton>
      <button
        type="button"
        className="focus-ring h-9 min-w-[54px] rounded-md px-1 text-[13.5px] font-semibold text-ink tnum hover:bg-surface-2"
        aria-label={`Zoom is ${info.percent}%. Show at 100%`}
        title="Show at 100% (actual size for a PDF)"
        data-zoom-percent={info.percent}
        onClick={() => view()?.zoomToPercent(100)}
      >
        {info.percent}%
      </button>
      <IconButton label="Zoom in" title="Zoom in (+)" onClick={() => view()?.zoomBy(1.4)}>
        <ZoomIn size={18} />
      </IconButton>
      <span className="mx-0.5 h-6 w-px bg-line-strong" aria-hidden />
      <IconButton label="Fit width" title="Fit the width of the sheet" active={info.fit === 'width'} pressed={info.fit === 'width'} onClick={() => view()?.fitTo('width')}>
        <MoveHorizontal size={18} />
      </IconButton>
      <IconButton label="Fit sheet" title="Fit the whole sheet (0)" active={info.fit === 'sheet'} pressed={info.fit === 'sheet'} onClick={() => view()?.fitTo('sheet')}>
        <Maximize size={17} />
      </IconButton>
    </div>
  );
}

const navButton = 'focus-ring inline-grid size-9 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-surface-2 hover:text-ink';

const safeFileName = (s: string) =>
  s
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

export default function SheetViewer({ project, record, file, pageNumber }: { project: Project; record: ToolRecord; file: AttachmentRef; pageNumber: number }) {
  const store = useStore();
  const { data, userId } = store;
  const storeRef = useRef(store);
  storeRef.current = store;
  const navigate = useNavigate();
  const drawings = getTool('drawings')!;
  // The size of the sheet showing: markups are measured on it, and those made on a sheet of another size are scaled to it.
  const [sheetSize, setSheetSize] = useState<SheetSize | null>(null);
  const session = useMarkupSession(record.id, record.markups, sheetSize);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const { markups } = session;
  const rect = useMainRect();
  const wide = useMedia('(min-width: 768px)');
  const pageRef = useRef<SheetPage | null>(null);
  const picker = useSheetPicker(record, () => {
    const page = pageRef.current;
    return page ? { w: page.width, h: page.height } : null;
  });

  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<SheetView | null>(null);
  const viewListeners = useRef(new Set<(info: ViewInfo) => void>()).current;
  const getView = useCallback(() => viewRef.current, []);

  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorText, setErrorText] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [tool, setTool] = useState<Tool>('pan');
  const [color, setColor] = useState<MarkupColor>(prefs.color);
  const [weight, setWeight] = useState<MarkupWeight>(prefs.weight);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [panelOpen, setPanelOpen] = useState(() => prefs.panel ?? window.matchMedia('(min-width: 1024px)').matches);
  const [tab, setTab] = useState<PanelTab>(prefs.tab);
  const [note, setNote] = useState<NoteState | null>(null);
  const [draft, setDraft] = useState('');
  const [toast, setToast] = useState('');
  const [working, setWorking] = useState('');
  const [anchors, setAnchors] = useState<{ note: HTMLDivElement; selection: HTMLDivElement } | null>(null);

  const sheetNumber = String(record.sheetNumber ?? '');
  const title = String(record.title ?? '');
  const order = useMemo(() => drawingsInOrder(data, project.id), [data, project.id]);
  const index = order.findIndex((r) => r.id === record.id);
  const prev = index > 0 ? order[index - 1] : undefined;
  const next = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const sheetLink = (r: ToolRecord) => `/p/${project.id}/drawings/${r.id}`;
  const sheetName = (r: ToolRecord) => `${String(r.sheetNumber ?? '')} ${String(r.title ?? '')}`.trim();

  /* ---------- notes (text notes and the notes on pins) ---------- */

  /** A text note that would run off the sheet is slid back onto it. */
  const onSheet = (m: Markup): Markup => {
    const page = pageRef.current;
    return page ? keepOnSheet(m, page.width, page.height) : m;
  };

  const closeNote = useCallback(() => {
    setNote(null);
    setDraft('');
  }, []);

  /** Saves the note being written. A text note with no words is dropped; a pin is kept even without a note. */
  const finishNote = () => {
    const n = live.current.note;
    if (!n) return;
    const text = live.current.draft.trim();
    const now = new Date().toISOString();
    if (n.mode === 'new') {
      if (n.kind === 'pin') session.add({ id: uid('m'), kind: 'pin', color: n.color, size: 1, pts: [n.x, n.y], text, num: nextPinNumber(live.current.markups), by: userId, at: now });
      else if (text) session.add(onSheet({ id: uid('m'), kind: 'text', color: n.color, size: n.size, pts: [n.x, n.y], text, by: userId, at: now }));
    } else {
      const m = live.current.markups.find((x) => x.id === n.id);
      if (m && (m.text ?? '') !== text && (text || m.kind === 'pin')) session.change(onSheet({ ...m, text, editedAt: now }));
    }
    closeNote();
  };

  const openNote = (id: string) => {
    const m = live.current.markups.find((x) => x.id === id);
    if (!m || !hasNote(m)) return;
    finishNote();
    setSelectedId(id);
    setDraft(m.text ?? '');
    setNote({ mode: 'edit', id });
  };

  const removeMarkup = (id: string) => {
    const m = live.current.markups.find((x) => x.id === id);
    if (!m) return;
    if (live.current.note?.mode === 'edit' && live.current.note.id === id) closeNote();
    session.remove(id);
    setSelectedId((cur) => (cur === id ? null : cur));
    setToast(`${m.kind === 'pin' ? `Pin ${m.num ?? ''}`.trim() : kindLabel(m.kind)} deleted. Undo brings it back.`);
  };

  const chooseTool = (t: Tool) => {
    finishNote();
    setTool(t);
    if (t !== 'select') setSelectedId(null);
    if (t !== 'select' && t !== 'pan') setHidden(false);
  };

  /* ---------- download and print ---------- */

  const busy = useRef(false);
  const markedUpCopy = async (then: (blob: Blob, page: SheetPage) => void | Promise<void>, doing: string, failed: string) => {
    const page = pageRef.current;
    if (!page || busy.current) return;
    busy.current = true;
    setWorking(doing);
    try {
      const canvas = await renderMarkedUp(page, live.current.markups);
      try {
        await then(await canvasBlob(canvas, 'image/png'), page);
      } finally {
        releaseCanvas(canvas);
      }
    } catch {
      setToast(failed);
    } finally {
      busy.current = false;
      setWorking('');
    }
  };
  const downloadMarkedUp = () =>
    markedUpCopy((blob) => downloadBlob(`${safeFileName(`${sheetNumber} ${title}`) || 'Sheet'} - marked up.png`, blob), 'Making the marked-up copy…', "The marked-up copy couldn't be made. Try again, or zoom out first if this device is short on memory.");
  const printSheet = () => markedUpCopy((blob, page) => printPicture(blob, page.width >= page.height), 'Getting the sheet ready to print…', "The sheet couldn't be made ready to print. Try again.");
  const downloadOriginal = async () => {
    if (busy.current) return;
    busy.current = true;
    setWorking('Getting the original file…');
    try {
      const blob = await getFile(file.id);
      if (!blob) throw new Error('missing');
      downloadBlob(file.name, blob);
    } catch {
      setToast("The original file couldn't be downloaded.");
    } finally {
      busy.current = false;
      setWorking('');
    }
  };

  const deleteDrawing = () => {
    navigate(`/p/${project.id}/drawings`, { replace: true });
    storeRef.current.deleteRecord('drawings', record.id);
  };

  /* ---------- what the sheet reports back ---------- */

  // Everything the pointer and keyboard handlers need, as it is right now.
  const live = useRef({ tool, color, weight, selectedId, hidden, note, draft, markups, prev, next });
  live.current = { tool, color, weight, selectedId, hidden, note, draft, markups, prev, next };

  const handlers = useRef<SheetViewEvents>(null as unknown as SheetViewEvents);
  handlers.current = {
    onShape: (shape) => {
      session.add({ id: uid('m'), kind: shape.kind, color: shape.color, size: shape.size, pts: shape.pts, by: userId, at: new Date().toISOString() });
    },
    onPlace: (kind, x, y, size) => {
      finishNote();
      setHidden(false);
      setSelectedId(null);
      setDraft('');
      setNote({ mode: 'new', kind, x, y, size, color: live.current.color, num: kind === 'pin' ? nextPinNumber(live.current.markups) : undefined });
    },
    onMove: (id, pts) => {
      const m = live.current.markups.find((x) => x.id === id);
      if (m) session.change({ ...m, pts });
    },
    onSelect: (id) => {
      if (live.current.note) finishNote();
      setSelectedId(id);
    },
    onOpenNote: openNote,
    onView: (info) => viewListeners.forEach((fn) => fn(info)),
    onReady: () => setPhase('ready'),
    onRenderError: (message) => {
      setErrorText(message);
      setPhase('error');
    },
  };
  const actions = useRef({ chooseTool, removeMarkup, openNote, finishNote, printSheet, closeNote });
  actions.current = { chooseTool, removeMarkup, openNote, finishNote, printSheet, closeNote };

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new SheetView(host, {
      onShape: (s) => handlers.current.onShape(s),
      onPlace: (k, x, y, size) => handlers.current.onPlace(k, x, y, size),
      onMove: (id, pts) => handlers.current.onMove(id, pts),
      onSelect: (id) => handlers.current.onSelect(id),
      onOpenNote: (id) => handlers.current.onOpenNote(id),
      onView: (info) => handlers.current.onView(info),
      onReady: () => handlers.current.onReady(),
      onRenderError: (message) => handlers.current.onRenderError(message),
    });
    viewRef.current = view;
    setAnchors({ note: view.anchor('note'), selection: view.anchor('selection') });
    return () => {
      viewRef.current = null;
      pageRef.current = null;
      view.destroy();
    };
  }, []);

  // Open the file (once per file, however many of its pages are looked at) and show this sheet's page.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    let dead = false;
    setPhase('loading');
    setErrorText('');
    const lease = acquireSheetFile(file);
    lease.ready
      .then((f) => f.page(pageNumber))
      .then((page) => {
        if (dead) return;
        pageRef.current = page;
        setSheetSize((cur) => (cur && cur.w === page.width && cur.h === page.height ? cur : { w: page.width, h: page.height }));
        view.setPage(page);
      })
      .catch((e) => {
        if (dead) return;
        setErrorText(sheetErrorText(e));
        setPhase('error');
      });
    return () => {
      dead = true;
      pageRef.current = null;
      if (viewRef.current === view) view.setPage(null);
      lease.release();
    };
    // Keyed on the file's id: its other details don't change which file it is.
  }, [file.id, pageNumber, attempt]);

  useEffect(() => viewRef.current?.setMarkups(markups), [markups]);
  useEffect(() => viewRef.current?.setTool(tool), [tool]);
  useEffect(() => {
    viewRef.current?.setStyle(color, weight);
    prefs.color = color;
    prefs.weight = weight;
  }, [color, weight]);
  useEffect(() => viewRef.current?.setHidden(hidden), [hidden]);
  useEffect(() => viewRef.current?.setSelected(hidden ? null : selectedId), [selectedId, hidden]);
  useEffect(() => {
    prefs.panel = panelOpen;
    prefs.tab = tab;
  }, [panelOpen, tab]);

  // Somebody else (or an undo) removed the markup that was selected or being edited.
  useEffect(() => {
    if (selectedId && !markups.some((m) => m.id === selectedId)) setSelectedId(null);
    if (note?.mode === 'edit' && !markups.some((m) => m.id === note.id)) closeNote();
  }, [markups, selectedId, note, closeNote]);

  // The note being written is shown on the sheet before it is saved.
  const ghost = useMemo<Markup | null>(() => {
    if (!note || note.mode !== 'new') return null;
    if (note.kind === 'pin') return { id: '', kind: 'pin', color: note.color, size: 1, pts: [note.x, note.y], num: note.num, by: '', at: '' };
    const page = pageRef.current;
    const m: Markup = { id: '', kind: 'text', color: note.color, size: note.size, pts: [note.x, note.y], text: draft, by: '', at: '' };
    return page ? keepOnSheet(m, page.width, page.height) : m;
  }, [note, draft]);
  const noteTarget = note?.mode === 'edit' ? markups.find((m) => m.id === note.id) : undefined;

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.setGhost(ghost);
    const beside = ghost ?? noteTarget;
    view.setAnchor('note', wide && beside ? view.boxOf(beside) : null);
  }, [ghost, noteTarget, wide, anchors]);

  const selected = selectedId && !hidden && !note ? markups.find((m) => m.id === selectedId) : undefined;
  useLayoutEffect(() => {
    const place = () => {
      const view = viewRef.current;
      if (view) view.setAnchor('selection', selected ? view.boxOf(selected) : null);
    };
    place();
    // A pin keeps its size on screen, so the room it takes on the sheet changes with the zoom.
    viewListeners.add(place);
    return () => {
      viewListeners.delete(place);
    };
  }, [selected, anchors, viewListeners]);

  /* ---------- keyboard ---------- */

  useEffect(() => {
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const onKeyDown = (e: KeyboardEvent) => {
      const view = viewRef.current;
      if (!view || e.defaultPrevented) return;
      // A modal dialog or an open menu has the keyboard, and so does a panel beside the sheet
      // (the assistant) while the key is pressed in it.
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return;
      const s = live.current;
      const a = actions.current;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key;
      const lower = key.toLowerCase();
      if (mod && !e.altKey && !e.shiftKey && lower === 'p') {
        e.preventDefault();
        void a.printSheet();
        return;
      }
      if (typing(e.target)) return;
      if (mod && !e.altKey && lower === 'z') {
        e.preventDefault();
        a.finishNote();
        if (e.shiftKey) sessionRef.current.redo();
        else sessionRef.current.undo();
        return;
      }
      if (mod && !e.altKey && lower === 'y') {
        e.preventDefault();
        sessionRef.current.redo();
        return;
      }
      if (mod || e.altKey) return;
      const focus = document.activeElement;
      const onStage = focus === hostRef.current;
      const loose = onStage || !focus || focus === document.body;
      const sel = s.selectedId ? s.markups.find((m) => m.id === s.selectedId) : undefined;
      if (key === 'Escape') {
        if (view.cancelGesture()) return;
        if (s.note) a.closeNote();
        else if (s.selectedId) setSelectedId(null);
        else if (s.tool !== 'pan') a.chooseTool('pan');
        return;
      }
      if ((key === 'Delete' || key === 'Backspace') && sel) {
        e.preventDefault();
        a.removeMarkup(sel.id);
        return;
      }
      if (key === ' ') {
        // Space on a button presses the button; anywhere else it holds the sheet for dragging.
        if (!loose) return;
        e.preventDefault();
        if (!e.repeat) view.setSpaceHeld(true);
        return;
      }
      if (key === '+' || key === '=') {
        e.preventDefault();
        view.zoomBy(1.4);
        return;
      }
      if (key === '-' || key === '_') {
        e.preventDefault();
        view.zoomBy(1 / 1.4);
        return;
      }
      if (key === '0') {
        view.fitTo('sheet');
        return;
      }
      if (onStage) {
        const dir: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        const d = dir[key];
        if (d) {
          e.preventDefault();
          if (sel && !s.hidden) {
            // Arrow keys nudge the selected markup; with Shift, a pixel at a time.
            const step = (e.shiftKey ? 1 : 8) / view.scale;
            sessionRef.current.change(moveMarkup(sel, d[0] * step, d[1] * step), 'nudge');
          } else {
            view.panBy(-d[0] * 80, -d[1] * 80);
          }
          return;
        }
        if (key === 'Enter') {
          e.preventDefault();
          if (s.tool === 'text' || s.tool === 'pin') {
            const c = view.centerPoint();
            handlers.current.onPlace(s.tool, Math.round(c.x * 10) / 10, Math.round(c.y * 10) / 10, view.sizeNow(s.tool));
          } else if (sel && hasNote(sel)) {
            a.openNote(sel.id);
          }
          return;
        }
        if (key === 'PageDown' && s.next) {
          e.preventDefault();
          navigate(`/p/${project.id}/drawings/${s.next.id}`);
          return;
        }
        if (key === 'PageUp' && s.prev) {
          e.preventDefault();
          navigate(`/p/${project.id}/drawings/${s.prev.id}`);
          return;
        }
      }
      if (!e.shiftKey && key.length === 1) {
        const t = TOOLS.find((x) => x.shortcut.toLowerCase() === lower);
        if (t) a.chooseTool(t.key);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') viewRef.current?.setSpaceHeld(false);
    };
    const onBlur = () => viewRef.current?.setSpaceHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [navigate, project.id]);

  /* ---------- the side panel ---------- */

  const chooseFromPanel = useCallback((id: string) => {
    actions.current.finishNote();
    setHidden(false);
    setTool('select');
    setSelectedId(id);
    // Wait for the sheet to hear that markups are showing again before moving to this one.
    window.requestAnimationFrame(() => viewRef.current?.focusMarkup(id));
  }, []);
  const saveNoteFromPanel = useCallback((id: string, text: string) => {
    const m = live.current.markups.find((x) => x.id === id);
    const page = pageRef.current;
    if (!m || (m.text ?? '') === text) return;
    const changed = { ...m, text, editedAt: new Date().toISOString() };
    sessionRef.current.change(page ? keepOnSheet(changed, page.width, page.height) : changed);
  }, []);
  const deleteFromPanel = useCallback((id: string) => actions.current.removeMarkup(id), []);
  const addComment = useCallback((text: string) => storeRef.current.addComment('drawings', record.id, text), [record.id]);
  const closePanel = useCallback(() => setPanelOpen(false), []);
  const clearToast = useCallback(() => setToast(''), []);

  /* ---------- markups made on a sheet of another size ---------- */

  const resized = useMemo(() => markups.filter((m) => m.resized), [markups]);
  /** The scaled positions become the saved ones, for everybody. */
  const keepResized = () => {
    const sheet = sheetSize;
    if (!sheet) return;
    for (const m of resized) storeRef.current.upsertMarkup(record.id, toStored(m, sheet));
    setToast(`${plural(resized.length, 'markup')} kept in place.`);
  };
  const removeResized = () => {
    for (const m of resized) storeRef.current.removeMarkup(record.id, m.id);
    setSelectedId(null);
    setToast(`${plural(resized.length, 'markup')} deleted.`);
  };

  const commentCount = record.comments.filter((c) => c.kind === 'comment').length;
  const status = picker.busy || working;
  const noteLabel = note ? (note.mode === 'new' ? (note.kind === 'pin' ? `Note for pin ${note.num ?? ''}`.trim() : 'Text note') : noteTarget?.kind === 'pin' ? `Note for pin ${noteTarget.num ?? ''}`.trim() : 'Text note') : '';
  const noteIsPin = note ? (note.mode === 'new' ? note.kind === 'pin' : noteTarget?.kind === 'pin') : false;
  const editor = note && (
    <NoteEditor
      label={noteLabel}
      value={draft}
      onChange={setDraft}
      onSave={finishNote}
      onCancel={closeNote}
      saveLabel={note.mode === 'new' ? (noteIsPin ? 'Add pin' : 'Add note') : 'Save note'}
      canBeEmpty={noteIsPin}
      placeholder={noteIsPin ? 'What needs attention here?' : 'Type the note…'}
      className={wide ? 'w-[300px]' : 'w-full'}
    />
  );

  return (
    <div className="fixed bottom-0 z-30 flex flex-col bg-surface" style={{ top: rect.top, left: rect.left, right: rect.right }} data-sheet-viewer>
      <header className="no-print flex shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-line px-1.5 py-1.5 sm:px-2.5">
        <Link to={`/p/${project.id}/drawings`} className={navButton} aria-label="Back to the drawing log" title="Back to the drawing log">
          <ArrowLeft size={19} />
        </Link>
        <h1 className="flex min-w-0 flex-1 items-baseline gap-2 text-[18px] leading-tight font-bold sm:text-[21px]">
          <span className="shrink-0 tnum">{sheetNumber}</span>
          {/* Imported logs sometimes repeat the sheet number as the title: say it once. */}
          {title.trim().toLowerCase() !== sheetNumber.trim().toLowerCase() && <span className="truncate font-semibold text-ink-2">{title}</span>}
        </h1>
        <nav className="flex shrink-0 items-center" aria-label="Sheets in this project">
          {prev ? (
            <Link to={sheetLink(prev)} className={navButton} aria-label={`Previous sheet: ${sheetName(prev)}`} title={`Previous sheet: ${sheetName(prev)}`}>
              <ChevronLeft size={20} />
            </Link>
          ) : (
            <span className={cx(navButton, 'pointer-events-none opacity-35')} aria-hidden>
              <ChevronLeft size={20} />
            </span>
          )}
          <span className="hidden px-1 text-[13px] whitespace-nowrap text-ink-2 tnum sm:inline">{index >= 0 ? `${index + 1} of ${order.length}` : ''}</span>
          {next ? (
            <Link to={sheetLink(next)} className={navButton} aria-label={`Next sheet: ${sheetName(next)}`} title={`Next sheet: ${sheetName(next)}`}>
              <ChevronRight size={20} />
            </Link>
          ) : (
            <span className={cx(navButton, 'pointer-events-none opacity-35')} aria-hidden>
              <ChevronRight size={20} />
            </span>
          )}
        </nav>
        <div className="hidden shrink-0 items-center gap-1.5 pl-1 xl:flex">
          <Button size="sm" icon={<Pencil size={15} />} to={`/p/${project.id}/drawings/${record.id}/edit`}>
            Edit details
          </Button>
          <Button size="sm" icon={<ImageDown size={15} />} onClick={() => void downloadMarkedUp()} disabled={phase !== 'ready'}>
            Download marked-up copy
          </Button>
          <Button size="sm" icon={<Printer size={15} />} onClick={() => void printSheet()} disabled={phase !== 'ready'}>
            Print
          </Button>
        </div>
        <Menu label="Sheet actions" icon={<Ellipsis size={19} />} buttonClass="ml-1 shrink-0">
          {(close) => (
            <>
              <MenuItem icon={<Pencil size={17} />} to={`/p/${project.id}/drawings/${record.id}/edit`} onClick={close}>
                Edit details
              </MenuItem>
              <MenuItem
                icon={<FileUp size={17} />}
                onClick={() => {
                  close();
                  picker.choose();
                }}
              >
                Replace PDF
              </MenuItem>
              <MenuDivider />
              <MenuItem
                icon={<FileDown size={17} />}
                onClick={() => {
                  close();
                  void downloadOriginal();
                }}
              >
                Download original
              </MenuItem>
              <MenuItem
                icon={<ImageDown size={17} />}
                disabled={phase !== 'ready'}
                onClick={() => {
                  close();
                  void downloadMarkedUp();
                }}
              >
                Download marked-up copy
              </MenuItem>
              <MenuItem
                icon={<Printer size={17} />}
                disabled={phase !== 'ready'}
                onClick={() => {
                  close();
                  void printSheet();
                }}
              >
                Print
              </MenuItem>
              <MenuDivider />
              <div className="px-1 py-1">
                <ConfirmButton size="sm" label="Delete drawing" icon={<Trash2 size={15} />} prompt="Delete this drawing and its markups?" onConfirm={deleteDrawing} />
              </div>
            </>
          )}
        </Menu>
        <div className="flex basis-full items-center gap-x-2.5 overflow-hidden pr-1 pl-[42px] text-[13px] whitespace-nowrap text-ink-2">
          <span className="shrink-0">
            Rev <span className="font-semibold text-ink">{String(record.revision ?? '') || '—'}</span>
          </span>
          <span className="shrink-0">
            <StatusBadge tool={drawings} value={record.status} />
          </span>
          {!!record.setName && (
            <span className="min-w-0 truncate" title={String(record.setName)}>
              {String(record.setName)}
            </span>
          )}
          {!!record.issueDate && <span className="shrink-0">Issued {fmtDate(record.issueDate)}</span>}
          <span className="ml-auto hidden truncate text-muted lg:inline" title={file.name}>
            {pageNumber > 1 || file.type === 'application/pdf' ? `Page ${pageNumber} of ${file.name}` : file.name}
          </span>
        </div>
      </header>

      <ViewerToolbar
        tool={tool}
        onTool={chooseTool}
        color={color}
        onColor={setColor}
        weight={weight}
        onWeight={setWeight}
        canUndo={session.canUndo}
        canRedo={session.canRedo}
        onUndo={session.undo}
        onRedo={session.redo}
        canDelete={!!selected}
        onDelete={() => selectedId && removeMarkup(selectedId)}
        hidden={hidden}
        onHidden={setHidden}
        panelOpen={panelOpen}
        onPanel={() => setPanelOpen((o) => !o)}
        markupCount={markups.length}
        commentCount={commentCount}
      />

      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="relative min-h-0 min-w-0 flex-1">
          <div
            ref={hostRef}
            className="gw-stage absolute inset-0 overflow-hidden"
            tabIndex={0}
            role="application"
            aria-roledescription="drawing sheet"
            aria-label={`Sheet ${sheetNumber} ${title}`.trim()}
            aria-describedby="sheet-keys"
            data-phase={phase}
          />
          <p id="sheet-keys" className="sr-only">
            Arrow keys move the sheet, or the selected markup. Plus and minus zoom, zero fits the whole sheet. With the text note or pinned comment tool chosen, Enter places one in the middle of the view. Delete removes the selected markup.
          </p>

          {phase === 'loading' && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center">
              <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-2.5 text-[14.5px] font-semibold text-ink-2 shadow-md" role="status">
                <LoaderCircle size={18} className="animate-spin" /> Opening the sheet…
              </div>
            </div>
          )}

          {phase === 'error' && (
            <div className="absolute inset-0 grid place-items-center overflow-y-auto p-4">
              <div className="max-w-md rounded-lg border border-line bg-surface p-5 text-center shadow-md" role="alert">
                <div className="mx-auto mb-3 grid size-11 place-items-center rounded-full bg-danger-soft text-danger">
                  <TriangleAlert size={22} />
                </div>
                <div className="font-display text-[19px] font-bold">This sheet can't be shown</div>
                <p className="mt-1 text-[14.5px] break-words text-ink-2">{errorText}</p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
                  <Button variant="primary" icon={<FileUp size={16} />} onClick={picker.choose}>
                    Replace PDF
                  </Button>
                </div>
              </div>
            </div>
          )}

          {(status || (hidden && markups.length > 0) || (phase === 'ready' && resized.length > 0)) && (
            <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex flex-col items-center gap-2 px-3">
              {status && (
                <div className="flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-3.5 py-2 text-[14px] font-semibold text-ink shadow-md" role="status">
                  <LoaderCircle size={17} className="shrink-0 animate-spin" /> <span className="truncate">{status}</span>
                </div>
              )}
              {phase === 'ready' && resized.length > 0 && !status && (
                <div className="pointer-events-auto w-full max-w-xl rounded-lg border border-line-strong border-l-4 border-l-hivis bg-surface px-3.5 py-2.5 shadow-md" role="status" data-resized-notice>
                  <div className="flex items-start gap-2">
                    <TriangleAlert size={18} className="mt-0.5 shrink-0 text-ink-2" />
                    <p className="text-[14px] text-ink">
                      <span className="font-semibold">
                        {resized.length === 1 ? '1 markup was' : `${resized.length} markups were`} made on a sheet of a different size.
                      </span>{' '}
                      {resized.length === 1 ? 'It has' : 'They have'} been scaled to fit this one. Check {resized.length === 1 ? 'it still points' : 'they still point'} at the right place.
                    </p>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                    <ConfirmButton size="sm" label={resized.length === 1 ? 'Delete it' : 'Delete them'} icon={<Trash2 size={14} />} prompt={`Delete ${plural(resized.length, 'markup')}?`} onConfirm={removeResized} />
                    <Button size="sm" variant="primary" onClick={keepResized}>
                      {resized.length === 1 ? 'Keep it here' : 'Keep them here'}
                    </Button>
                  </div>
                </div>
              )}
              {hidden && markups.length > 0 && (
                <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-line bg-surface py-1 pr-1 pl-3 text-[13.5px] font-semibold text-ink-2 shadow-md">
                  <EyeOff size={16} /> Markups are hidden
                  <Button size="sm" onClick={() => setHidden(false)}>
                    Show
                  </Button>
                </div>
              )}
            </div>
          )}

          {editor && !wide && <div className="absolute inset-x-2 top-2 z-20">{editor}</div>}

          <ZoomControls listeners={viewListeners} view={getView} shown={phase === 'ready'} />
        </div>

        {panelOpen && (
          <aside className="gw-sheet-up no-print z-20 h-[56%] shrink-0 rounded-t-xl border-t border-line-strong bg-surface shadow-[0_-8px_24px_rgba(0,0,0,0.18)] md:h-auto md:w-[340px] md:rounded-none md:border-t-0 md:border-l md:border-line md:shadow-none xl:w-[380px]">
            <MarkupPanel
              data={data}
              comments={record.comments}
              markups={markups}
              selectedId={selectedId}
              hidden={hidden}
              tab={tab}
              onTab={setTab}
              onHidden={setHidden}
              onChoose={chooseFromPanel}
              onSaveNote={saveNoteFromPanel}
              onDelete={deleteFromPanel}
              onComment={addComment}
              onClose={closePanel}
            />
          </aside>
        )}
      </div>

      {anchors && wide && editor && createPortal(editor, anchors.note)}
      {anchors &&
        selected &&
        createPortal(
          <div className="flex items-center gap-0.5 rounded-lg border border-line-strong bg-surface p-1 whitespace-nowrap shadow-lg" role="group" aria-label="Selected markup">
            <span className="px-1.5 text-[13px] font-semibold text-ink-2">{selected.kind === 'pin' ? `Pin ${selected.num ?? ''}` : kindLabel(selected.kind)}</span>
            {hasNote(selected) && (
              <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => openNote(selected.id)}>
                Edit note
              </Button>
            )}
            <Button size="sm" variant="danger" icon={<Trash2 size={14} />} onClick={() => removeMarkup(selected.id)}>
              Delete
            </Button>
          </div>,
          anchors.selection,
        )}

      {picker.ui}
      {toast && <Toast message={toast} onDone={clearToast} />}
    </div>
  );
}
