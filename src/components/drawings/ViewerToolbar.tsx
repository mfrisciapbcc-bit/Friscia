import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Circle, Cloud, Eye, EyeOff, Hand, Highlighter, MapPin, MessagesSquare, Minus, MousePointer2, MoveUpRight, Pencil, Redo2, Square, Trash2, Type, Undo2 } from 'lucide-react';
import { MARKUP_COLORS, MARKUP_WEIGHTS, type MarkupColor, type MarkupWeight } from '../../lib/markup';
import { cx } from '../ui';
import type { Tool } from './sheetView';

export const TOOLS: { key: Tool; label: string; hint: string; shortcut: string; icon: ReactNode }[] = [
  { key: 'pan', label: 'Move the sheet', hint: 'Drag to move around the sheet', shortcut: 'H', icon: <Hand size={18} /> },
  { key: 'select', label: 'Select a markup', hint: 'Click a markup to select it, drag to move it', shortcut: 'V', icon: <MousePointer2 size={18} /> },
  { key: 'pen', label: 'Pen', hint: 'Draw freehand', shortcut: 'P', icon: <Pencil size={18} /> },
  { key: 'highlight', label: 'Highlighter', hint: 'Highlight an area', shortcut: 'Y', icon: <Highlighter size={18} /> },
  { key: 'line', label: 'Line', hint: 'Drag to draw a straight line', shortcut: 'L', icon: <Minus size={18} className="-rotate-45" /> },
  { key: 'arrow', label: 'Arrow', hint: 'Drag from the tail to the point', shortcut: 'A', icon: <MoveUpRight size={18} /> },
  { key: 'rect', label: 'Rectangle', hint: 'Drag from corner to corner', shortcut: 'R', icon: <Square size={17} /> },
  { key: 'ellipse', label: 'Ellipse', hint: 'Drag from corner to corner', shortcut: 'E', icon: <Circle size={17} /> },
  { key: 'cloud', label: 'Cloud', hint: 'Drag a revision cloud around a change', shortcut: 'C', icon: <Cloud size={18} /> },
  { key: 'text', label: 'Text note', hint: 'Click where the note should go, then type', shortcut: 'T', icon: <Type size={18} /> },
  { key: 'pin', label: 'Pinned comment', hint: 'Click a spot to pin a numbered comment to it', shortcut: 'N', icon: <MapPin size={18} /> },
];

export function IconButton({
  label,
  title,
  active,
  disabled,
  onClick,
  children,
  className,
  pressed,
}: {
  label: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  className?: string;
  /** Set for on/off buttons so screen readers announce the state. */
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'focus-ring inline-grid size-9 shrink-0 place-items-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-40',
        active ? 'bg-brand-fill text-white' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
        className,
      )}
    >
      {children}
    </button>
  );
}

const Divider = () => <span className="mx-1 h-6 w-px shrink-0 bg-line-strong" aria-hidden />;

export function ViewerToolbar({
  tool,
  onTool,
  color,
  onColor,
  weight,
  onWeight,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  canDelete,
  onDelete,
  hidden,
  onHidden,
  panelOpen,
  onPanel,
  markupCount,
  commentCount,
}: {
  tool: Tool;
  onTool: (t: Tool, e: React.MouseEvent) => void;
  color: MarkupColor;
  onColor: (c: MarkupColor) => void;
  weight: MarkupWeight;
  onWeight: (w: MarkupWeight) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  canDelete: boolean;
  onDelete: () => void;
  hidden: boolean;
  onHidden: (hidden: boolean) => void;
  panelOpen: boolean;
  onPanel: () => void;
  markupCount: number;
  commentCount: number;
}) {
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const mod = mac ? '⌘' : 'Ctrl+';
  const total = markupCount + commentCount;
  // On a narrow screen the tools scroll sideways; say so at whichever edge has more.
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 4;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      observer.disconnect();
    };
  }, []);
  const slide = (dir: 1 | -1) => {
    const el = scroller.current;
    if (el) el.scrollBy({ left: dir * Math.max(160, el.clientWidth * 0.7), behavior: 'smooth' });
  };
  return (
    <div className="no-print flex items-stretch border-b border-line bg-surface">
      <div className="relative flex min-w-0 flex-1">
        {more.left && (
          <div className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center bg-gradient-to-r from-surface from-60% to-transparent pr-5 pl-0.5">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Earlier tools"
              title="Earlier tools"
              onClick={() => slide(-1)}
              className="pointer-events-auto inline-grid h-9 w-6 place-items-center rounded-md text-ink-2 hover:bg-surface-2 hover:text-ink"
            >
              <ChevronLeft size={18} />
            </button>
          </div>
        )}
        {more.right && (
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10 flex items-center bg-gradient-to-l from-surface from-60% to-transparent pr-0.5 pl-5">
            <button
              type="button"
              tabIndex={-1}
              aria-label="More tools"
              title="More tools"
              onClick={() => slide(1)}
              className="pointer-events-auto inline-grid h-9 w-6 place-items-center rounded-md text-ink-2 hover:bg-surface-2 hover:text-ink"
            >
              <ChevronRight size={18} />
            </button>
          </div>
        )}
        <div
          ref={scroller}
          className="gw-toolbar-scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-2 py-1.5"
          role="toolbar"
          aria-label="Markup tools"
          onWheel={(e) => {
            // A plain mouse wheel over the tools slides them sideways.
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {TOOLS.map((t, i) => (
            <span key={t.key} className="contents">
              {i === 2 && <Divider />}
              <IconButton label={t.label} title={`${t.label} (${t.shortcut}): ${t.hint.charAt(0).toLowerCase()}${t.hint.slice(1)}`} active={tool === t.key} pressed={tool === t.key} onClick={(e) => onTool(t.key, e)}>
                {t.icon}
              </IconButton>
            </span>
          ))}
          <Divider />
          <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Colour">
            {MARKUP_COLORS.map((c) => (
              <button
                key={c.key}
                type="button"
                aria-label={c.label}
                title={`${c.label} markups`}
                aria-pressed={color === c.key}
                onClick={() => onColor(c.key)}
                className={cx('focus-ring inline-grid size-8 shrink-0 place-items-center rounded-full border-2', color === c.key ? 'border-ink' : 'border-transparent hover:border-line-strong')}
              >
                <span className="size-5 rounded-full border border-ink/30" style={{ background: c.hex }} />
              </button>
            ))}
          </div>
          <Divider />
          <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Line weight">
            {MARKUP_WEIGHTS.map((w) => (
              <IconButton key={w.key} label={`${w.label} line`} title={`${w.label} line and lettering`} active={weight === w.key} pressed={weight === w.key} onClick={() => onWeight(w.key)}>
                <span className="block w-5 rounded-full bg-current" style={{ height: [2, 4, 7][w.key] }} />
              </IconButton>
            ))}
          </div>
          <Divider />
          <IconButton label="Undo" title={`Undo (${mod}Z)`} disabled={!canUndo} onClick={onUndo}>
            <Undo2 size={18} />
          </IconButton>
          <IconButton label="Redo" title={`Redo (${mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`} disabled={!canRedo} onClick={onRedo}>
            <Redo2 size={18} />
          </IconButton>
          <IconButton label="Delete the selected markup" title="Delete the selected markup (Delete)" disabled={!canDelete} onClick={onDelete}>
            <Trash2 size={18} />
          </IconButton>
          <Divider />
          <button
            type="button"
            role="switch"
            aria-checked={!hidden}
            aria-label="Show markups"
            title={hidden ? 'Markups are hidden. Show them' : 'Hide all markups'}
            onClick={() => onHidden(!hidden)}
            className={cx('focus-ring inline-grid size-9 shrink-0 place-items-center rounded-md', hidden ? 'bg-surface-2 text-danger' : 'text-ink-2 hover:bg-surface-2 hover:text-ink')}
          >
            {hidden ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
      </div>
      <div className="flex shrink-0 items-center border-l border-line px-2">
        <button
          type="button"
          aria-expanded={panelOpen}
          aria-controls="sheet-panel"
          aria-label={total > 0 ? `Markups and comments, ${total}` : 'Markups and comments'}
          title={panelOpen ? 'Close markups and comments' : 'Open markups and comments'}
          onClick={onPanel}
          className={cx('focus-ring inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-[13.5px] font-semibold', panelOpen ? 'bg-brand-soft text-brand' : 'border border-line-strong text-ink hover:bg-surface-2')}
        >
          <MessagesSquare size={17} />
          <span className="hidden min-[1440px]:inline">Markups and comments</span>
          <span className="hidden min-[1300px]:inline min-[1440px]:hidden">Markups</span>
          {total > 0 && <span className={cx('rounded-full px-1.5 text-[12px] leading-5 tnum', panelOpen ? 'bg-surface text-brand' : 'bg-surface-2 text-ink-2')}>{total}</span>}
        </button>
      </div>
    </div>
  );
}
