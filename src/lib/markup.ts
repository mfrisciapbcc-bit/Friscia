import type { ID, StoredMarkup } from './types';

/**
 * Markups drawn on a drawing sheet.
 *
 * Every coordinate is in page units, measured from the top-left corner of the sheet as it
 * is displayed: PDF points (1/72 inch) for PDFs, pixels for images. They do not depend on
 * zoom or screen size, so a markup sits in the same place for everyone. Coordinates are
 * rounded to a tenth of a unit and freehand strokes are thinned out before saving, which
 * keeps a markup to a few hundred bytes.
 */

export type MarkupKind = 'pen' | 'highlight' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'cloud' | 'text' | 'pin';
export type MarkupColor = 'red' | 'blue' | 'green' | 'orange' | 'black';
/** 0 thin, 1 medium, 2 thick. */
export type MarkupWeight = 0 | 1 | 2;

export interface Markup {
  id: ID;
  kind: MarkupKind;
  color: MarkupColor;
  /** Line width in page units. For a text note: the letter height. Not used by pins. */
  size: number;
  /**
   * x0, y0, x1, y1, … in page units.
   * pen, highlight: the stroke. line, arrow: start and end. rect, ellipse, cloud: two opposite
   * corners. text: the top-left corner of the note. pin: the spot the pin marks.
   */
  pts: number[];
  /** The words of a text note, or the note on a pinned comment. */
  text?: string;
  /** Pinned comments are numbered 1, 2, 3… per sheet. */
  num?: number;
  /** Directory id of the person who made it. */
  by: ID;
  /** When it was made (ISO timestamp). */
  at: string;
  /** When its note was last changed, if ever. */
  editedAt?: string;
  /**
   * Width and height (page units) of the sheet the coordinates were measured on. When the
   * drawing's file is replaced by one of another size, the markup is scaled to the new sheet.
   */
  sheet?: [number, number];
  /** Not saved: true when this markup was made on a sheet of another size and has been scaled to fit this one. */
  resized?: boolean;
}

export const MARKUP_KINDS: MarkupKind[] = ['pen', 'highlight', 'line', 'arrow', 'rect', 'ellipse', 'cloud', 'text', 'pin'];

export const MARKUP_COLORS: { key: MarkupColor; label: string; hex: string }[] = [
  { key: 'red', label: 'Red', hex: '#d92d20' },
  { key: 'blue', label: 'Blue', hex: '#1d4ed8' },
  { key: 'green', label: 'Green', hex: '#12813f' },
  { key: 'orange', label: 'Orange', hex: '#e8710a' },
  { key: 'black', label: 'Black', hex: '#14171c' },
];

export const MARKUP_WEIGHTS: { key: MarkupWeight; label: string }[] = [
  { key: 0, label: 'Thin' },
  { key: 1, label: 'Medium' },
  { key: 2, label: 'Thick' },
];

const KIND_LABEL: Record<MarkupKind, string> = {
  pen: 'Pen',
  highlight: 'Highlighter',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  cloud: 'Cloud',
  text: 'Text note',
  pin: 'Pinned comment',
};

export function kindLabel(kind: MarkupKind): string {
  return KIND_LABEL[kind];
}

export function colorHex(color: MarkupColor): string {
  return MARKUP_COLORS.find((c) => c.key === color)?.hex ?? MARKUP_COLORS[0]!.hex;
}

export const hasNote = (m: Pick<Markup, 'kind'>) => m.kind === 'text' || m.kind === 'pin';

/* ---------- reading and saving ---------- */

const minPoints: Record<MarkupKind, number> = { pen: 4, highlight: 4, line: 4, arrow: 4, rect: 4, ellipse: 4, cloud: 4, text: 2, pin: 2 };

function parseMarkup(v: unknown): Markup | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id) return null;
  if (typeof o.kind !== 'string' || !(MARKUP_KINDS as string[]).includes(o.kind)) return null;
  const kind = o.kind as MarkupKind;
  if (!Array.isArray(o.pts) || o.pts.length < minPoints[kind] || o.pts.length % 2 !== 0) return null;
  if (!o.pts.every((n) => typeof n === 'number' && isFinite(n))) return null;
  const color = MARKUP_COLORS.some((c) => c.key === o.color) ? (o.color as MarkupColor) : 'red';
  return {
    id: o.id,
    kind,
    color,
    size: typeof o.size === 'number' && isFinite(o.size) && o.size > 0 ? o.size : 1,
    pts: o.pts as number[],
    text: typeof o.text === 'string' ? o.text : undefined,
    num: typeof o.num === 'number' && isFinite(o.num) ? o.num : undefined,
    by: typeof o.by === 'string' ? o.by : '',
    at: typeof o.at === 'string' ? o.at : '',
    editedAt: typeof o.editedAt === 'string' ? o.editedAt : undefined,
    sheet: Array.isArray(o.sheet) && o.sheet.length === 2 && o.sheet.every((n) => typeof n === 'number' && isFinite(n) && n > 0) ? [o.sheet[0] as number, o.sheet[1] as number] : undefined,
  };
}

/** Width and height of a sheet, in page units. */
export interface SheetSize {
  w: number;
  h: number;
}

/** True when two sheet sizes differ by more than rounding. */
export function sameSize(a: readonly [number, number], b: SheetSize): boolean {
  return Math.abs(a[0] - b.w) <= Math.max(0.5, b.w * 0.002) && Math.abs(a[1] - b.h) <= Math.max(0.5, b.h * 0.002);
}

/**
 * A markup measured on a sheet of another size, moved onto `to`: every point keeps its place
 * relative to the edges of the paper, and line widths and lettering grow or shrink with it.
 */
export function rescaleMarkup(m: Markup, to: SheetSize): Markup {
  if (!m.sheet || sameSize(m.sheet, to)) return m.sheet ? m : { ...m, sheet: [round1(to.w), round1(to.h)] };
  const sx = to.w / m.sheet[0];
  const sy = to.h / m.sheet[1];
  return {
    ...m,
    pts: m.pts.map((v, i) => round1(v * (i % 2 === 0 ? sx : sy))),
    size: Math.max(0.01, round2(m.size * Math.sqrt(sx * sy))),
    sheet: [round1(to.w), round1(to.h)],
    resized: true,
  };
}

const parsed = new WeakMap<object, Markup | null>();

const fitted = new WeakMap<Markup, { key: string; m: Markup }>();

/**
 * The markups saved on a drawing (record.markups). Anything that isn't a markup is left out.
 * With `sheet` (the size of the sheet now showing), markups made on a sheet of another size are
 * scaled onto this one and marked `resized`.
 */
export function readMarkups(value: unknown, sheet?: SheetSize | null): Markup[] {
  if (!Array.isArray(value)) return [];
  const out: Markup[] = [];
  const key = sheet ? `${sheet.w}x${sheet.h}` : '';
  for (const v of value) {
    if (!v || typeof v !== 'object') continue;
    // The same stored object always gives the same Markup, so drawing caches keyed on it stay warm.
    let m = parsed.get(v as object);
    if (m === undefined) {
      m = parseMarkup(v);
      parsed.set(v as object, m);
    }
    if (!m) continue;
    if (sheet && m.sheet && !sameSize(m.sheet, sheet)) {
      let hit = fitted.get(m);
      if (!hit || hit.key !== key) {
        hit = { key, m: rescaleMarkup(m, sheet) };
        fitted.set(m, hit);
      }
      m = hit.m;
    }
    out.push(m);
  }
  return out;
}

/**
 * The shape handed to the store's upsertMarkup: the markup itself, without empty fields.
 * `sheet` is the size of the sheet its coordinates are measured on (the one showing now).
 */
export function toStored(m: Markup, sheet?: SheetSize | null): StoredMarkup {
  const out: StoredMarkup = { id: m.id, kind: m.kind, color: m.color, size: m.size, pts: m.pts, by: m.by, at: m.at };
  if (m.text !== undefined) out.text = m.text;
  if (m.num !== undefined) out.num = m.num;
  if (m.editedAt) out.editedAt = m.editedAt;
  const size = sheet ? ([round1(sheet.w), round1(sheet.h)] as [number, number]) : m.sheet;
  if (size) out.sheet = size;
  return out;
}

export function nextPinNumber(markups: Markup[]): number {
  return markups.reduce((max, m) => (m.kind === 'pin' && m.num && m.num > max ? m.num : max), 0) + 1;
}

/* ---------- geometry ---------- */

export const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function roundPoints(pts: number[]): number[] {
  return pts.map(round1);
}

function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + t * dx - px;
  const y = ay + t * dy - py;
  return x * x + y * y;
}

/** Ramer–Douglas–Peucker: drop the points of a stroke that are within `tol` of the line through their neighbours. */
export function simplify(pts: number[], tol: number): number[] {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let worstD = tol2;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(pts[i * 2]!, pts[i * 2 + 1]!, pts[a * 2]!, pts[a * 2 + 1]!, pts[b * 2]!, pts[b * 2 + 1]!);
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2]!, pts[i * 2 + 1]!);
  return out;
}

/** The most points a saved stroke may have. */
export const MAX_STROKE_POINTS = 240;

/** A freehand stroke ready to save: thinned out, rounded, and never longer than MAX_STROKE_POINTS. */
export function finishStroke(raw: number[], tol: number): number[] {
  let t = Math.max(tol, 0.05);
  let out = simplify(raw, t);
  while (out.length / 2 > MAX_STROKE_POINTS) {
    t *= 1.6;
    out = simplify(raw, t);
  }
  const rounded: number[] = [];
  for (let i = 0; i < out.length; i += 2) {
    const x = round1(out[i]!);
    const y = round1(out[i + 1]!);
    const k = rounded.length;
    if (k >= 2 && rounded[k - 2] === x && rounded[k - 1] === y) continue;
    rounded.push(x, y);
  }
  if (rounded.length === 2) rounded.push(rounded[0]!, rounded[1]!);
  return rounded;
}

/** Two opposite corners, as [left, top, right, bottom]. */
export function normalizeCorners(pts: number[]): number[] {
  const [x0, y0, x1, y1] = pts as [number, number, number, number];
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

export function moveMarkup(m: Markup, dx: number, dy: number): Markup {
  return { ...m, pts: m.pts.map((v, i) => round1(v + (i % 2 === 0 ? dx : dy))) };
}

/**
 * What drawing needs to know about the surface: how big a pin is and the thinnest line that
 * still shows, both in page units (they depend on the zoom, or on the resolution of an export).
 */
export interface DrawEnv {
  pinR: number;
  minW: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/* ---------- size presets ---------- */

const STROKE_PX = [2, 3.5, 6];
const HIGHLIGHT_PX = [10, 16, 24];
const TEXT_PX = [13, 17, 24];

/**
 * The size a new markup gets. Sizes are chosen as they look on screen at the moment of drawing
 * (so a line drawn zoomed out is still visible zoomed out), then stored in page units.
 * `scale` is screen pixels per page unit; `diag` the sheet's diagonal in page units.
 */
export function sizeFor(kind: MarkupKind, weight: MarkupWeight, scale: number, diag: number): number {
  const px = kind === 'text' ? TEXT_PX[weight]! : kind === 'highlight' ? HIGHLIGHT_PX[weight]! : STROKE_PX[weight]!;
  const lo = kind === 'text' ? diag / 700 : kind === 'highlight' ? diag / 1500 : diag / 6000;
  // A note typed while zoomed far out would otherwise come out with letters inches high on paper.
  const hi = kind === 'text' ? diag / 45 : kind === 'highlight' ? diag / 40 : diag / 150;
  return round2(Math.min(hi, Math.max(lo, px / scale)));
}

/* ---------- text notes ---------- */

const FONT_REF = 100;
const TEXT_FONT = `600 ${FONT_REF}px Barlow, "Segoe UI", system-ui, -apple-system, sans-serif`;
const TEXT_MAX_EM = 20;
const TEXT_LINE = 1.28;
const TEXT_PAD = 0.42;

interface TextLayout {
  lines: string[];
  w: number;
  h: number;
  gen: number;
}

let fontGen = 0;
let measureCtx: CanvasRenderingContext2D | null = null;
const layouts = new WeakMap<Markup, TextLayout>();

/** Call when web fonts finish loading: text notes are measured again with the real font. */
export function fontsChanged(): void {
  fontGen++;
}

function measurer(): CanvasRenderingContext2D | null {
  if (!measureCtx && typeof document !== 'undefined') {
    measureCtx = document.createElement('canvas').getContext('2d');
    if (measureCtx) measureCtx.font = TEXT_FONT;
  }
  return measureCtx;
}

function layoutText(m: Markup): TextLayout {
  const hit = layouts.get(m);
  if (hit && hit.gen === fontGen) return hit;
  const ctx = measurer();
  const em = (s: string) => (ctx ? ctx.measureText(s).width / FONT_REF : s.length * 0.55);
  const lines: string[] = [];
  for (const para of (m.text ?? '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && em(next) > TEXT_MAX_EM) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  while (lines.length > 1 && !lines[lines.length - 1]) lines.pop();
  const widest = lines.reduce((w, l) => Math.max(w, em(l)), 1);
  const layout: TextLayout = { lines, w: (widest + TEXT_PAD * 2) * m.size, h: (lines.length * TEXT_LINE + TEXT_PAD * 2 - (TEXT_LINE - 1)) * m.size, gen: fontGen };
  layouts.set(m, layout);
  return layout;
}

/* ---------- shapes ---------- */

/** One scallop of a revision cloud, from (ax, ay) to (bx, by), bulging to the left of the direction of travel. */
function cloudArc(ctx: CanvasRenderingContext2D, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const c = Math.hypot(dx, dy);
  if (c < 1e-6) return;
  // Centre sits a little inside the outline so each arc is a bit more than a third of a circle.
  const inset = 0.16 * c;
  const cx = (ax + bx) / 2 - (dy / c) * inset;
  const cy = (ay + by) / 2 + (dx / c) * inset;
  ctx.arc(cx, cy, Math.hypot(c / 2, inset), Math.atan2(ay - cy, ax - cx), Math.atan2(by - cy, bx - cx), false);
}

function cloudChord(m: Markup, env: DrawEnv): number {
  const [l, t, r, b] = normalizeCorners(m.pts) as [number, number, number, number];
  const w = Math.max(m.size, env.minW);
  return Math.max(w * 5.5, Math.min(w * 9, Math.min(r - l, b - t) / 2.5));
}

function cloudPath(ctx: CanvasRenderingContext2D, m: Markup, env: DrawEnv) {
  const [l, t, r, b] = normalizeCorners(m.pts) as [number, number, number, number];
  const chord = cloudChord(m, env);
  // Clockwise on screen (y grows downwards), so every scallop bulges outwards.
  const corners: [number, number][] = [
    [l, t],
    [r, t],
    [r, b],
    [l, b],
  ];
  ctx.moveTo(l, t);
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = corners[i]!;
    const [bx, by] = corners[(i + 1) % 4]!;
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(len / chord));
    for (let j = 0; j < n; j++) {
      cloudArc(ctx, ax + ((bx - ax) * j) / n, ay + ((by - ay) * j) / n, ax + ((bx - ax) * (j + 1)) / n, ay + ((by - ay) * (j + 1)) / n);
    }
  }
  ctx.closePath();
}

function arrowHead(m: Markup, env: DrawEnv): { len: number; half: number } {
  const w = Math.max(m.size, env.minW);
  const [x0, y0, x1, y1] = m.pts as [number, number, number, number];
  const len = Math.min(Math.max(w * 4.5, env.minW * 7), Math.hypot(x1 - x0, y1 - y0) * 0.7);
  return { len, half: len * 0.4 };
}

/**
 * Draws one markup. The context must already be scaled so one unit is one page unit.
 * The same code draws the screen overlay, the downloaded copy and the print, so they always match.
 */
export function drawMarkup(ctx: CanvasRenderingContext2D, m: Markup, env: DrawEnv): void {
  const hex = colorHex(m.color);
  const p = m.pts;
  const w = Math.max(m.size, env.minW);
  ctx.save();
  ctx.strokeStyle = hex;
  ctx.fillStyle = hex;
  ctx.lineWidth = w;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (m.kind) {
    case 'pen':
    case 'highlight': {
      if (m.kind === 'highlight') {
        ctx.globalAlpha = 0.36;
        ctx.lineCap = 'butt';
      }
      ctx.beginPath();
      ctx.moveTo(p[0]!, p[1]!);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i]!, p[i + 1]!);
      ctx.stroke();
      break;
    }
    case 'line': {
      ctx.beginPath();
      ctx.moveTo(p[0]!, p[1]!);
      ctx.lineTo(p[2]!, p[3]!);
      ctx.stroke();
      break;
    }
    case 'arrow': {
      const [x0, y0, x1, y1] = p as [number, number, number, number];
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const ux = (x1 - x0) / len;
      const uy = (y1 - y0) / len;
      const head = arrowHead(m, env);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1 - ux * head.len * 0.85, y1 - uy * head.len * 0.85);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - ux * head.len - uy * head.half, y1 - uy * head.len + ux * head.half);
      ctx.lineTo(x1 - ux * head.len + uy * head.half, y1 - uy * head.len - ux * head.half);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'rect': {
      const [l, t, r, b] = normalizeCorners(p) as [number, number, number, number];
      ctx.lineJoin = 'miter';
      ctx.strokeRect(l, t, r - l, b - t);
      break;
    }
    case 'ellipse': {
      const [l, t, r, b] = normalizeCorners(p) as [number, number, number, number];
      ctx.beginPath();
      ctx.ellipse((l + r) / 2, (t + b) / 2, Math.max((r - l) / 2, w / 2), Math.max((b - t) / 2, w / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'cloud': {
      ctx.beginPath();
      cloudPath(ctx, m, env);
      ctx.stroke();
      break;
    }
    case 'text': {
      const lay = layoutText(m);
      const border = Math.max(m.size * 0.07, env.minW);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillRect(p[0]!, p[1]!, lay.w, lay.h);
      ctx.lineWidth = border;
      ctx.lineJoin = 'miter';
      ctx.strokeRect(p[0]!, p[1]!, lay.w, lay.h);
      // Letters are drawn at a fixed reference size and scaled, so they measure the same at any zoom.
      const k = m.size / FONT_REF;
      ctx.translate(p[0]! + TEXT_PAD * m.size, p[1]! + TEXT_PAD * m.size);
      ctx.scale(k, k);
      ctx.font = TEXT_FONT;
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = hex;
      lay.lines.forEach((line, i) => ctx.fillText(line, 0, (i * TEXT_LINE + 0.78) * FONT_REF));
      break;
    }
    case 'pin': {
      const r = env.pinR;
      const label = String(m.num ?? '');
      ctx.beginPath();
      ctx.arc(p[0]!, p[1]!, r * 1.16, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p[0]!, p[1]!, r, 0, Math.PI * 2);
      ctx.fillStyle = hex;
      ctx.fill();
      const k = (r * (label.length > 2 ? 0.86 : 1.12)) / FONT_REF;
      ctx.translate(p[0]!, p[1]!);
      ctx.scale(k, k);
      ctx.font = `700 ${FONT_REF}px Barlow, "Segoe UI", system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, 0, FONT_REF * 0.06);
      break;
    }
  }
  ctx.restore();
}

/** The rectangle a markup covers, in page units. */
export function markupBox(m: Markup, env: DrawEnv): Box {
  const p = m.pts;
  if (m.kind === 'text') {
    const lay = layoutText(m);
    return { x: p[0]!, y: p[1]!, w: lay.w, h: lay.h };
  }
  if (m.kind === 'pin') {
    const r = env.pinR * 1.16;
    return { x: p[0]! - r, y: p[1]! - r, w: r * 2, h: r * 2 };
  }
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    if (p[i]! < l) l = p[i]!;
    if (p[i]! > r) r = p[i]!;
    if (p[i + 1]! < t) t = p[i + 1]!;
    if (p[i + 1]! > b) b = p[i + 1]!;
  }
  let pad = Math.max(m.size, env.minW) / 2;
  if (m.kind === 'cloud') pad += cloudChord(m, env) * 0.4;
  if (m.kind === 'arrow') pad = Math.max(pad, arrowHead(m, env).half);
  return { x: l - pad, y: t - pad, w: r - l + pad * 2, h: b - t + pad * 2 };
}

/** True when the point (page units) is on the markup, give or take `tol`. */
export function hitMarkup(m: Markup, x: number, y: number, tol: number, env: DrawEnv): boolean {
  const p = m.pts;
  const reach = tol + Math.max(m.size, env.minW) / 2;
  switch (m.kind) {
    case 'text': {
      const b = markupBox(m, env);
      return x >= b.x - tol / 2 && x <= b.x + b.w + tol / 2 && y >= b.y - tol / 2 && y <= b.y + b.h + tol / 2;
    }
    case 'pin':
      return Math.hypot(x - p[0]!, y - p[1]!) <= env.pinR * 1.16 + tol / 2;
    case 'rect':
    case 'cloud': {
      const [l, t, r, b] = normalizeCorners(p) as [number, number, number, number];
      const extra = m.kind === 'cloud' ? cloudChord(m, env) * 0.4 : 0;
      const d2 = Math.min(segDist2(x, y, l, t, r, t), segDist2(x, y, r, t, r, b), segDist2(x, y, r, b, l, b), segDist2(x, y, l, b, l, t));
      return d2 <= (reach + extra) * (reach + extra);
    }
    case 'ellipse': {
      const [l, t, r, b] = normalizeCorners(p) as [number, number, number, number];
      const rx = Math.max((r - l) / 2, 1e-3);
      const ry = Math.max((b - t) / 2, 1e-3);
      const v = Math.hypot((x - (l + r) / 2) / rx, (y - (t + b) / 2) / ry);
      return Math.abs(v - 1) * Math.min(rx, ry) <= reach;
    }
    default: {
      const r2 = reach * reach;
      for (let i = 0; i + 3 < p.length; i += 2) {
        if (segDist2(x, y, p[i]!, p[i + 1]!, p[i + 2]!, p[i + 3]!) <= r2) return true;
      }
      return false;
    }
  }
}

/**
 * A text note placed near the right or bottom edge is slid back onto the sheet (W x H page units),
 * so none of it is lost off the paper in the downloaded copy or the print. Other markups are unchanged.
 */
export function keepOnSheet(m: Markup, W: number, H: number): Markup {
  if (m.kind !== 'text' || m.pts.length < 2) return m;
  const lay = layoutText(m);
  const x = round1(Math.max(0, Math.min(m.pts[0]!, W - lay.w)));
  const y = round1(Math.max(0, Math.min(m.pts[1]!, H - lay.h)));
  return x === m.pts[0] && y === m.pts[1] ? m : { ...m, pts: [x, y] };
}

/** A short line for lists: the note of a pin or text note, otherwise the kind of markup. */
export function markupSummary(m: Markup): string {
  const note = (m.text ?? '').trim().replace(/\s+/g, ' ');
  if (m.kind === 'pin') return note || 'No note yet';
  if (m.kind === 'text') return note || 'Text note';
  return kindLabel(m.kind);
}
