import { isCancelled, type RenderJob, type SheetPage } from '../../lib/pdf';
import {
  drawMarkup,
  finishStroke,
  fontsChanged,
  hasNote,
  hitMarkup,
  markupBox,
  moveMarkup,
  normalizeCorners,
  roundPoints,
  sizeFor,
  type Box,
  type DrawEnv,
  type Markup,
  type MarkupColor,
  type MarkupKind,
  type MarkupWeight,
} from '../../lib/markup';

/**
 * The sheet on screen: zooming, panning, keeping the drawing sharp, and drawing markups by hand.
 *
 * It is plain DOM code rather than React because it has to react to every pointer movement and
 * every animation frame. The React page around it owns the data (which markups exist, who made
 * them, undo) and hears about finished gestures through the callbacks below.
 *
 * How the sheet stays sharp without a giant canvas:
 *  - a small picture of the whole page is drawn once and stretched to fit whatever the view is;
 *  - once the view settles, only the part of the page that is on screen is drawn again at the
 *    screen's own resolution and laid on top; until it is ready the previous picture stays up,
 *    stretched, and a render that is no longer wanted is cancelled.
 */

export type Tool = 'select' | 'pan' | MarkupKind;
export type FitMode = 'sheet' | 'width' | 'free';

export interface NewShape {
  kind: MarkupKind;
  color: MarkupColor;
  size: number;
  pts: number[];
}

export interface SheetViewEvents {
  /** A stroke or shape was finished. */
  onShape(shape: NewShape): void;
  /** The person tapped where a text note or a pin should go. */
  onPlace(kind: 'text' | 'pin', x: number, y: number, size: number): void;
  onMove(id: string, pts: number[]): void;
  onSelect(id: string | null): void;
  /** Double-click (or double-tap) on a text note or pin: edit its note. */
  onOpenNote(id: string): void;
  onView(info: { percent: number; fit: FitMode }): void;
  /** The first picture of the page is up. */
  onReady(): void;
  onRenderError(message: string): void;
}

interface View {
  s: number;
  x: number;
  y: number;
}

interface Bitmap {
  /** Canvas pixels per page unit. */
  k: number;
  /** Page position of the canvas's top-left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
}

type Gesture =
  | { kind: 'pan'; id: number; lastX: number; lastY: number; travel: number; tapDeselects: boolean }
  | { kind: 'draw'; id: number; tool: MarkupKind; raw: number[]; sx: number; sy: number; travel: number; size: number; color: MarkupColor; square: boolean }
  | { kind: 'place'; id: number; tool: 'text' | 'pin'; sx: number; sy: number; travel: number }
  | { kind: 'move'; id: number; markup: Markup; sx: number; sy: number; dx: number; dy: number; dragging: boolean }
  | { kind: 'pinch'; a: number; b: number; d0: number; cx0: number; cy0: number; view0: View }
  | { kind: 'wait' };

interface Anchor {
  el: HTMLDivElement;
  /** A page point, or a page rectangle to sit beside. */
  at: { x: number; y: number } | Box | null;
}

const PIN_PX = 12;
const BASE_PIXELS = 3_000_000;
const SETTLE_MS = 130;
const KEEP_ON_SCREEN = 96;

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
/** The most pixels the sharp picture may have: plenty for a large monitor, gentle on a phone's memory. */
const detailBudget = () => (coarse() ? 6_000_000 : 12_000_000);
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function makeCanvas(host: HTMLElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 0;
  c.height = 0;
  c.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;display:none;';
  host.appendChild(c);
  return c;
}

export class SheetView {
  private page: SheetPage | null = null;
  private W = 1;
  private H = 1;
  /** Screen pixels per page unit at "100%". */
  private unit = 1;

  private view: View = { s: 1, x: 0, y: 0 };
  private fit: FitMode = 'sheet';
  private cw = 0;
  private ch = 0;
  private dpr = 1;

  private paper: HTMLDivElement;
  private base: HTMLCanvasElement;
  private baseBitmap: Bitmap | null = null;
  private detail: [HTMLCanvasElement, HTMLCanvasElement];
  private front = 0;
  private detailBitmap: Bitmap | null = null;
  private ink: HTMLCanvasElement;
  private inkCtx: CanvasRenderingContext2D | null;

  private markups: Markup[] = [];
  private selectedId: string | null = null;
  private hidden = false;
  private ghost: Markup | null = null;
  private tool: Tool = 'pan';
  private color: MarkupColor = 'red';
  private weight: MarkupWeight = 1;
  private spaceHeld = false;

  private pointers = new Map<number, { x: number; y: number; type: string }>();
  private gesture: Gesture | null = null;
  private lastTap: { id: string; t: number } | null = null;
  private flash: { id: string; until: number } | null = null;

  private anchors = new Map<string, Anchor>();
  private drawQueued = false;
  private viewQueued = false;
  private settleTimer = 0;
  private animFrame = 0;
  /** Where a running zoom or fit animation is heading, so quick repeated presses add up. */
  private animTarget: View | null = null;
  private needBase = false;
  private wantDetail: Bitmap | null = null;
  private pumping = false;
  private job: RenderJob | null = null;
  private jobIsDetail = false;
  private settling = false;
  private ready = false;
  private destroyed = false;
  private observer: ResizeObserver;
  private cleanups: (() => void)[] = [];

  constructor(
    private host: HTMLElement,
    private events: SheetViewEvents,
  ) {
    this.paper = document.createElement('div');
    this.paper.style.cssText = 'position:absolute;left:0;top:0;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.14),0 2px 10px rgba(0,0,0,.18);pointer-events:none;display:none;';
    host.appendChild(this.paper);
    this.base = makeCanvas(host);
    this.detail = [makeCanvas(host), makeCanvas(host)];
    this.ink = makeCanvas(host);
    this.ink.style.display = 'block';
    this.ink.dataset.layer = 'markups';
    this.inkCtx = this.ink.getContext('2d');

    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      host.addEventListener(type, fn as EventListener, opts);
      this.cleanups.push(() => host.removeEventListener(type, fn as EventListener, opts));
    };
    on('pointerdown', this.onPointerDown);
    on('pointermove', this.onPointerMove);
    on('pointerup', this.onPointerUp);
    on('pointercancel', this.onPointerUp);
    on('wheel', this.onWheel, { passive: false });
    on('contextmenu', (e) => {
      if (!this.isUi(e.target)) e.preventDefault();
    });

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.resize();

    // Text notes are measured with the app's font; measure again once it has arrived.
    const fonts = document.fonts;
    if (fonts?.addEventListener) {
      const onFonts = () => {
        fontsChanged();
        this.queueDraw();
      };
      fonts.addEventListener('loadingdone', onFonts);
      this.cleanups.push(() => fonts.removeEventListener('loadingdone', onFonts));
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.job?.cancel();
    this.observer.disconnect();
    this.cleanups.forEach((fn) => fn());
    window.clearTimeout(this.settleTimer);
    cancelAnimationFrame(this.animFrame);
    this.page?.cleanup();
    for (const c of [this.base, ...this.detail, this.ink]) {
      // Hand the picture memory back straight away rather than waiting for the garbage collector.
      c.width = 0;
      c.height = 0;
      c.remove();
    }
    this.paper.remove();
    this.anchors.forEach((a) => a.el.remove());
  }

  /* ---------- what to show ---------- */

  setPage(page: SheetPage | null): void {
    this.job?.cancel();
    this.page?.cleanup();
    this.page = page;
    this.ready = false;
    this.baseBitmap = null;
    this.detailBitmap = null;
    this.wantDetail = null;
    this.base.style.display = 'none';
    this.detail.forEach((c) => (c.style.display = 'none'));
    this.paper.style.display = page ? 'block' : 'none';
    if (!page) {
      this.queueDraw();
      return;
    }
    this.W = page.width;
    this.H = page.height;
    this.unit = page.unitsPerInch ? 96 / page.unitsPerInch : 1;
    this.fit = 'sheet';
    this.applyFit();
    this.needBase = true;
    void this.pump();
  }

  setMarkups(list: Markup[]): void {
    this.markups = list;
    // A markup being dragged that somebody else just deleted has nothing left to move.
    const g = this.gesture;
    if (g?.kind === 'move' && !list.some((m) => m.id === g.markup.id)) this.gesture = { kind: 'wait' };
    this.queueDraw();
    this.placeAnchors();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.queueDraw();
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.queueDraw();
  }

  /** A note being written that isn't saved yet, shown where it will go. */
  setGhost(m: Markup | null): void {
    this.ghost = m;
    this.queueDraw();
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.updateCursor();
  }

  setStyle(color: MarkupColor, weight: MarkupWeight): void {
    this.color = color;
    this.weight = weight;
  }

  setSpaceHeld(held: boolean): void {
    this.spaceHeld = held;
    this.updateCursor();
  }

  /** True while the pointer is in the middle of drawing, moving or pinching. */
  get gesturing(): boolean {
    return !!this.gesture && this.gesture.kind !== 'wait';
  }

  /** Abandon whatever the pointer is in the middle of (Escape). */
  cancelGesture(): boolean {
    const g = this.gesture;
    if (!g || g.kind === 'wait') return false;
    this.gesture = this.pointers.size ? { kind: 'wait' } : null;
    this.queueDraw();
    return true;
  }

  /** Screen pixels per page unit, and the size presets that follow from it. */
  get scale(): number {
    return this.view.s;
  }

  sizeNow(kind: MarkupKind): number {
    return sizeFor(kind, this.weight, this.view.s, Math.hypot(this.W, this.H));
  }

  /** The page point at the middle of what is on screen (clamped to the sheet). */
  centerPoint(): { x: number; y: number } {
    const { s, x, y } = this.view;
    return { x: Math.min(this.W, Math.max(0, (this.cw / 2 - x) / s)), y: Math.min(this.H, Math.max(0, (this.ch / 2 - y) / s)) };
  }

  /* ---------- floating bits that follow a spot on the sheet ---------- */

  /** An element kept beside a point or box on the sheet as the view moves. React renders into it. */
  anchor(name: string): HTMLDivElement {
    let a = this.anchors.get(name);
    if (!a) {
      const el = document.createElement('div');
      el.dataset.stageUi = '';
      el.style.cssText = 'position:absolute;left:0;top:0;z-index:5;display:none;cursor:default;-webkit-user-select:text;user-select:text;';
      this.host.appendChild(el);
      a = { el, at: null };
      this.anchors.set(name, a);
    }
    return a.el;
  }

  setAnchor(name: string, at: Anchor['at']): void {
    const a = this.anchors.get(name);
    if (!a) return;
    a.at = at;
    this.placeAnchors();
  }

  private placeAnchors(): void {
    const { s, x, y } = this.view;
    for (const a of this.anchors.values()) {
      if (!a.at) {
        a.el.style.display = 'none';
        continue;
      }
      a.el.style.display = 'block';
      const w = a.el.offsetWidth;
      const h = a.el.offsetHeight;
      let left: number;
      let top: number;
      if ('w' in a.at) {
        // Beside a box: centred above it, or below when there is no room above.
        left = x + (a.at.x + a.at.w / 2) * s - w / 2;
        top = y + a.at.y * s - h - 10;
        if (top < 8) top = y + (a.at.y + a.at.h) * s + 10;
      } else {
        left = x + a.at.x * s + 14;
        top = y + a.at.y * s + 14;
        if (top + h > this.ch - 8) top = y + a.at.y * s - h - 14;
        if (left + w > this.cw - 8) left = x + a.at.x * s - w - 14;
      }
      left = Math.min(Math.max(8, left), Math.max(8, this.cw - w - 8));
      top = Math.min(Math.max(8, top), Math.max(8, this.ch - h - 8));
      a.el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }
  }

  /* ---------- the view ---------- */

  private get minScale(): number {
    return Math.min(this.fitScale('sheet') * 0.5, this.unit * 0.1);
  }

  private get maxScale(): number {
    return this.unit * 8;
  }

  private fitScale(mode: 'sheet' | 'width'): number {
    const pad = this.cw < 640 ? 10 : 24;
    const sw = Math.max(40, this.cw - pad * 2) / this.W;
    const sh = Math.max(40, this.ch - pad * 2) / this.H;
    return mode === 'width' ? sw : Math.min(sw, sh);
  }

  private applyFit(): void {
    if (this.fit === 'free' || !this.page) return;
    const pad = this.cw < 640 ? 10 : 24;
    const s = this.fitScale(this.fit);
    const x = (this.cw - this.W * s) / 2;
    const y = this.fit === 'width' && this.H * s > this.ch - pad * 2 ? pad : (this.ch - this.H * s) / 2;
    this.setView({ s, x, y }, this.fit);
  }

  private clamp(v: View): View {
    const s = Math.min(this.maxScale, Math.max(this.minScale, v.s));
    const keepX = Math.min(KEEP_ON_SCREEN, this.cw / 3);
    const keepY = Math.min(KEEP_ON_SCREEN, this.ch / 3);
    return {
      s,
      x: Math.min(this.cw - keepX, Math.max(keepX - this.W * s, v.x)),
      y: Math.min(this.ch - keepY, Math.max(keepY - this.H * s, v.y)),
    };
  }

  private setView(v: View, fit: FitMode = 'free'): void {
    this.view = this.clamp(v);
    this.fit = fit;
    this.layout();
    this.queueDraw();
    this.placeAnchors();
    window.clearTimeout(this.settleTimer);
    this.settling = true;
    this.markIdle();
    this.settleTimer = window.setTimeout(() => {
      this.settling = false;
      this.requestDetail();
      this.markIdle();
    }, SETTLE_MS);
    if (!this.viewQueued) {
      this.viewQueued = true;
      requestAnimationFrame(() => {
        this.viewQueued = false;
        if (this.destroyed) return;
        const percent = Math.round((this.view.s / this.unit) * 100);
        this.host.dataset.zoom = String(percent);
        this.host.dataset.fit = this.fit;
        this.events.onView({ percent, fit: this.fit });
      });
    }
  }

  private place(canvas: HTMLCanvasElement, b: Bitmap): void {
    const { s, x, y } = this.view;
    canvas.style.transform = `translate(${x + b.x * s}px, ${y + b.y * s}px) scale(${s / b.k})`;
  }

  private layout(): void {
    const { s, x, y } = this.view;
    this.paper.style.transform = `translate(${x}px, ${y}px)`;
    this.paper.style.width = `${this.W * s}px`;
    this.paper.style.height = `${this.H * s}px`;
    if (this.baseBitmap) this.place(this.base, this.baseBitmap);
    if (this.detailBitmap) this.place(this.detail[this.front]!, this.detailBitmap);
  }

  private resize(): void {
    if (this.destroyed) return;
    const cw = this.host.clientWidth;
    const ch = this.host.clientHeight;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (cw === this.cw && ch === this.ch && dpr === this.dpr) return;
    const center = this.page && this.cw ? { px: (this.cw / 2 - this.view.x) / this.view.s, py: (this.ch / 2 - this.view.y) / this.view.s } : null;
    this.cw = cw;
    this.ch = ch;
    this.dpr = dpr;
    this.ink.width = Math.max(1, Math.round(cw * dpr));
    this.ink.height = Math.max(1, Math.round(ch * dpr));
    this.ink.style.width = `${cw}px`;
    this.ink.style.height = `${ch}px`;
    if (!this.page || !cw || !ch) {
      this.queueDraw();
      return;
    }
    if (this.fit !== 'free') this.applyFit();
    else if (center) this.setView({ s: this.view.s, x: cw / 2 - center.px * this.view.s, y: ch / 2 - center.py * this.view.s });
    this.drawNow();
  }

  zoomAt(factor: number, sx = this.cw / 2, sy = this.ch / 2): void {
    if (!this.page) return;
    const s = Math.min(this.maxScale, Math.max(this.minScale, this.view.s * factor));
    const r = s / this.view.s;
    this.setView({ s, x: sx - (sx - this.view.x) * r, y: sy - (sy - this.view.y) * r });
  }

  zoomBy(factor: number): void {
    if (!this.page) return;
    const from = this.animTarget ?? this.view;
    const s = Math.min(this.maxScale, Math.max(this.minScale, from.s * factor));
    const r = s / from.s;
    this.animateTo({ s, x: this.cw / 2 - (this.cw / 2 - from.x) * r, y: this.ch / 2 - (this.ch / 2 - from.y) * r }, 'free', 140);
  }

  /** 100 means actual size for a PDF (one inch on the sheet is one inch on a typical screen). */
  zoomToPercent(percent: number): void {
    this.zoomBy(((percent / 100) * this.unit) / (this.animTarget ?? this.view).s);
  }

  fitTo(mode: 'sheet' | 'width'): void {
    if (!this.page) return;
    this.fit = mode;
    const pad = this.cw < 640 ? 10 : 24;
    const s = this.fitScale(mode);
    const y = mode === 'width' && this.H * s > this.ch - pad * 2 ? pad : (this.ch - this.H * s) / 2;
    this.animateTo({ s, x: (this.cw - this.W * s) / 2, y }, mode, 180);
  }

  panBy(dx: number, dy: number): void {
    this.setView({ s: this.view.s, x: this.view.x + dx, y: this.view.y + dy });
  }

  /** Bring a markup to the middle of the screen and make it stand out for a moment. */
  focusMarkup(id: string): void {
    const m = this.markups.find((x) => x.id === id);
    if (!m || !this.page) return;
    let s = this.view.s;
    const box = markupBox(m, this.env(s));
    const big = Math.max(box.w / (this.cw * 0.6), box.h / (this.ch * 0.6)) * s;
    if (big > 1) s = s / big;
    else if (m.kind !== 'pin' && Math.max(box.w, box.h) * s < 28) s = Math.min(this.unit * 1.5, 110 / Math.max(box.w, box.h, 1e-3));
    s = Math.min(this.maxScale, Math.max(this.minScale, s));
    this.flash = { id, until: performance.now() + 1400 };
    this.animateTo({ s, x: this.cw / 2 - (box.x + box.w / 2) * s, y: this.ch / 2 - (box.y + box.h / 2) * s }, 'free', 260);
  }

  /** The person has taken over (pointer or wheel): stop where the view is now. */
  private stopAnimation(): void {
    cancelAnimationFrame(this.animFrame);
    if (!this.animTarget) return;
    this.animTarget = null;
    this.setView(this.view, 'free');
  }

  private animateTo(target: View, fit: FitMode, ms: number): void {
    cancelAnimationFrame(this.animFrame);
    const from = this.view;
    const to = this.clamp(target);
    if (reducedMotion() || ms <= 0 || document.hidden) {
      this.animTarget = null;
      this.setView(to, fit);
      return;
    }
    const t0 = performance.now();
    this.animTarget = to;
    this.settling = true;
    this.markIdle();
    const step = (now: number) => {
      if (this.destroyed) return;
      const t = Math.min(1, (now - t0) / ms);
      if (t === 1) this.animTarget = null;
      const e = 1 - (1 - t) * (1 - t);
      // Scale eases geometrically so zooming feels even from start to finish.
      const s = from.s * Math.pow(to.s / from.s, e);
      const f = to.s === from.s ? e : (s - from.s) / (to.s - from.s);
      this.setView({ s, x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f }, t === 1 ? fit : 'free');
      if (t < 1) this.animFrame = requestAnimationFrame(step);
    };
    this.animFrame = requestAnimationFrame(step);
  }

  /* ---------- keeping the drawing sharp ---------- */

  private requestDetail(): void {
    if (this.destroyed || !this.page || !this.cw || !this.ch) return;
    const { s, x, y } = this.view;
    const budget = detailBudget();
    let k = s * this.dpr;
    const rect = (margin: number) => {
      const l = Math.max(0, (-x - margin) / s);
      const t = Math.max(0, (-y - margin) / s);
      const r = Math.min(this.W, (this.cw - x + margin) / s);
      const b = Math.min(this.H, (this.ch - y + margin) / s);
      return { l, t, r, b, area: Math.max(0, r - l) * Math.max(0, b - t) };
    };
    const tight = rect(0);
    if (tight.area <= 0) return;
    // A little extra around the edges so a small pan doesn't show the soft picture underneath.
    let want = rect(160);
    if (want.area * k * k > budget) want = tight;
    if (want.area * k * k > budget) k *= Math.sqrt(budget / (want.area * k * k));
    const cur = this.detailBitmap;
    if (cur && Math.abs(cur.k - k) / k < 0.01 && cur.x <= tight.l + 0.5 && cur.y <= tight.t + 0.5 && cur.x + cur.w / cur.k >= tight.r - 0.5 && cur.y + cur.h / cur.k >= tight.b - 0.5) return;
    this.wantDetail = { k, x: want.l, y: want.t, w: Math.max(1, Math.ceil((want.r - want.l) * k)), h: Math.max(1, Math.ceil((want.b - want.t) * k)) };
    // A sharp picture still being drawn is for a view that has moved on.
    if (this.job && this.jobIsDetail) this.job.cancel();
    void this.pump();
  }

  /** For tests and the loading hint: "1" once the picture on screen is as sharp as it is going to get. */
  private markIdle(): void {
    if (this.destroyed) return;
    this.host.dataset.idle = !this.settling && !this.pumping && !this.needBase && !this.wantDetail && this.ready ? '1' : '0';
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    this.markIdle();
    try {
      while (!this.destroyed && this.page && (this.needBase || this.wantDetail)) {
        const page = this.page;
        if (this.needBase) {
          this.needBase = false;
          const k = Math.min(Math.sqrt(BASE_PIXELS / (this.W * this.H)), page.kind === 'image' ? 1 : 4);
          const b: Bitmap = { k, x: 0, y: 0, w: Math.max(1, Math.round(this.W * k)), h: Math.max(1, Math.round(this.H * k)) };
          if (!(await this.renderInto(page, this.base, b, false))) continue;
          this.baseBitmap = b;
          this.base.style.display = 'block';
          this.layout();
          if (!this.ready) {
            this.ready = true;
            this.events.onReady();
          }
          if (!this.wantDetail) this.requestDetail();
          continue;
        }
        const target = this.wantDetail!;
        this.wantDetail = null;
        const back = this.detail[1 - this.front]!;
        if (!(await this.renderInto(page, back, target, true))) continue;
        const old = this.detail[this.front]!;
        this.front = 1 - this.front;
        this.detailBitmap = target;
        this.layout();
        back.style.display = 'block';
        old.style.display = 'none';
        old.width = 0;
        old.height = 0;
        this.host.dataset.detailK = String(Math.round(target.k * 1000) / 1000);
        this.host.dataset.detailPixels = String(target.w * target.h);
      }
    } finally {
      this.pumping = false;
      this.markIdle();
    }
  }

  /** Draws one picture. False when it was cancelled, failed, or the page changed meanwhile. */
  private async renderInto(page: SheetPage, canvas: HTMLCanvasElement, b: Bitmap, isDetail: boolean): Promise<boolean> {
    canvas.width = b.w;
    canvas.height = b.h;
    let job: RenderJob | null = null;
    try {
      job = page.render(canvas, b.k, b.x, b.y);
      this.job = job;
      this.jobIsDetail = isDetail;
      await job.promise;
    } catch (e) {
      if (!isCancelled(e) && !this.destroyed && this.page === page && !this.ready) this.events.onRenderError("This sheet couldn't be drawn. The file may be damaged.");
      return false;
    } finally {
      if (this.job === job) this.job = null;
    }
    return !this.destroyed && this.page === page;
  }

  /* ---------- markups on screen ---------- */

  private env(s = this.view.s): DrawEnv {
    return { pinR: PIN_PX / s, minW: 1 / s };
  }

  private queueDraw(): void {
    if (this.drawQueued || this.destroyed) return;
    this.drawQueued = true;
    requestAnimationFrame(() => {
      this.drawQueued = false;
      this.drawNow();
    });
  }

  private draft(): Markup | null {
    const g = this.gesture;
    if (g?.kind !== 'draw' || g.raw.length < 4) return null;
    const pts = g.tool === 'pen' || g.tool === 'highlight' ? g.raw : g.raw.slice(0, 2).concat(g.raw.slice(-2));
    return { id: '', kind: g.tool, color: g.color, size: g.size, pts, by: '', at: '' };
  }

  private drawNow(): void {
    const ctx = this.inkCtx;
    if (!ctx || this.destroyed) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.ink.width, this.ink.height);
    if (!this.page) return;
    const { s, x, y } = this.view;
    const env = this.env();
    ctx.setTransform(s * this.dpr, 0, 0, s * this.dpr, x * this.dpr, y * this.dpr);
    const left = -x / s;
    const top = -y / s;
    const right = (this.cw - x) / s;
    const bottom = (this.ch - y) / s;
    const g = this.gesture;
    const now = performance.now();
    let again = false;
    const shown = this.hidden ? [] : this.markups;
    for (let m of shown) {
      if (g?.kind === 'move' && g.dragging && g.markup.id === m.id) m = { ...m, pts: m.pts.map((v, i) => v + (i % 2 === 0 ? g.dx : g.dy)) };
      const b = markupBox(m, env);
      if (b.x > right || b.y > bottom || b.x + b.w < left || b.y + b.h < top) continue;
      if (this.flash?.id === m.id) {
        const leftMs = this.flash.until - now;
        if (leftMs > 0) {
          const pad = 9 / s;
          ctx.fillStyle = `rgba(245, 196, 0, ${0.45 * Math.min(1, leftMs / 500)})`;
          ctx.fillRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
          again = true;
        } else {
          this.flash = null;
        }
      }
      drawMarkup(ctx, m, env);
      if (m.id === this.selectedId) {
        const pad = 5 / s;
        ctx.save();
        ctx.lineWidth = 3 / s;
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
        ctx.lineWidth = 1.5 / s;
        ctx.strokeStyle = '#1f45c8';
        ctx.setLineDash([6 / s, 4 / s]);
        ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
        ctx.restore();
      }
    }
    const draft = this.draft();
    if (draft) drawMarkup(ctx, draft, env);
    if (this.ghost) drawMarkup(ctx, this.ghost, env);
    if (this.host.dataset.markupsShown !== String(shown.length)) this.host.dataset.markupsShown = String(shown.length);
    if (again) this.queueDraw();
  }

  /** The rectangle a markup covers right now (pins keep their screen size, so it depends on the zoom). */
  boxOf(m: Markup): Box {
    return markupBox(m, this.env());
  }

  /* ---------- pointer ---------- */

  private isUi(target: EventTarget | null): boolean {
    return target instanceof Element && target !== this.host && !!target.closest('[data-stage-ui]');
  }

  private local(e: { clientX: number; clientY: number }): { sx: number; sy: number } {
    const r = this.host.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  private toPage(sx: number, sy: number): [number, number] {
    return [(sx - this.view.x) / this.view.s, (sy - this.view.y) / this.view.s];
  }

  private onSheet(px: number, py: number): boolean {
    return px >= 0 && py >= 0 && px <= this.W && py <= this.H;
  }

  private hit(sx: number, sy: number, type: string): Markup | null {
    if (this.hidden) return null;
    const [px, py] = this.toPage(sx, sy);
    const env = this.env();
    const tol = (type === 'mouse' ? 6 : 14) / this.view.s;
    for (let i = this.markups.length - 1; i >= 0; i--) {
      if (hitMarkup(this.markups[i]!, px, py, tol, env)) return this.markups[i]!;
    }
    return null;
  }

  private updateCursor(over?: boolean): void {
    const g = this.gesture;
    let c = 'default';
    if (g?.kind === 'pan' || g?.kind === 'pinch') c = 'grabbing';
    else if (this.spaceHeld || this.tool === 'pan') c = 'grab';
    else if (this.tool === 'select') c = g?.kind === 'move' || over ? 'move' : 'default';
    else if (this.tool === 'text') c = 'text';
    else c = 'crosshair';
    this.host.style.cursor = c;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.isUi(e.target) || !this.page) return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    this.stopAnimation();
    this.host.focus({ preventScroll: true });
    const { sx, sy } = this.local(e);
    this.pointers.set(e.pointerId, { x: sx, y: sy, type: e.pointerType });
    try {
      this.host.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }

    const touches = [...this.pointers.entries()].filter(([, p]) => p.type === 'touch');
    if (e.pointerType === 'touch' && touches.length === 2) {
      // A second finger always means "move the sheet": drop whatever the first finger had started.
      const [a, pa] = touches[0]!;
      const [b, pb] = touches[1]!;
      this.gesture = { kind: 'pinch', a, b, d0: Math.max(1, Math.hypot(pa.x - pb.x, pa.y - pb.y)), cx0: (pa.x + pb.x) / 2, cy0: (pa.y + pb.y) / 2, view0: { ...this.view } };
      this.setAnchorHidden(false);
      this.queueDraw();
      this.updateCursor();
      return;
    }
    if (this.gesture) return;

    const [px, py] = this.toPage(sx, sy);
    const tool = this.tool;
    if (e.button === 1 || this.spaceHeld || tool === 'pan') {
      this.gesture = { kind: 'pan', id: e.pointerId, lastX: sx, lastY: sy, travel: 0, tapDeselects: false };
    } else if (tool === 'select') {
      const m = this.hit(sx, sy, e.pointerType);
      if (m) {
        if (m.id !== this.selectedId) this.events.onSelect(m.id);
        this.gesture = { kind: 'move', id: e.pointerId, markup: m, sx, sy, dx: 0, dy: 0, dragging: false };
      } else {
        this.gesture = { kind: 'pan', id: e.pointerId, lastX: sx, lastY: sy, travel: 0, tapDeselects: true };
      }
    } else if (tool === 'text' || tool === 'pin') {
      this.gesture = { kind: 'place', id: e.pointerId, tool, sx, sy, travel: 0 };
    } else {
      const cx = Math.min(this.W, Math.max(0, px));
      const cy = Math.min(this.H, Math.max(0, py));
      this.gesture = { kind: 'draw', id: e.pointerId, tool, raw: [cx, cy], sx, sy, travel: 0, size: this.sizeNow(tool), color: this.color, square: e.shiftKey };
    }
    this.updateCursor();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      if (e.pointerType === 'mouse' && this.tool === 'select' && !this.gesture && !this.isUi(e.target)) {
        const { sx, sy } = this.local(e);
        this.updateCursor(!!this.hit(sx, sy, 'mouse'));
      }
      return;
    }
    const { sx, sy } = this.local(e);
    const g = this.gesture;
    if (!g || g.kind === 'wait') {
      p.x = sx;
      p.y = sy;
      return;
    }
    if (g.kind === 'pinch') {
      p.x = sx;
      p.y = sy;
      const pa = this.pointers.get(g.a);
      const pb = this.pointers.get(g.b);
      if (!pa || !pb) return;
      const d = Math.max(1, Math.hypot(pa.x - pb.x, pa.y - pb.y));
      const cx = (pa.x + pb.x) / 2;
      const cy = (pa.y + pb.y) / 2;
      const s = Math.min(this.maxScale, Math.max(this.minScale, g.view0.s * (d / g.d0)));
      const r = s / g.view0.s;
      // The sheet point that was between the fingers stays between the fingers.
      this.setView({ s, x: cx - (g.cx0 - g.view0.x) * r, y: cy - (g.cy0 - g.view0.y) * r });
      return;
    }
    if (g.id !== e.pointerId) return;
    const step = Math.hypot(sx - p.x, sy - p.y);
    switch (g.kind) {
      case 'pan':
        g.travel += step;
        this.setView({ s: this.view.s, x: this.view.x + (sx - g.lastX), y: this.view.y + (sy - g.lastY) });
        g.lastX = sx;
        g.lastY = sy;
        break;
      case 'place':
        g.travel += step;
        break;
      case 'move': {
        if (!g.dragging && Math.hypot(sx - g.sx, sy - g.sy) > (p.type === 'mouse' ? 4 : 8)) g.dragging = true;
        if (g.dragging) {
          g.dx = (sx - g.sx) / this.view.s;
          g.dy = (sy - g.sy) / this.view.s;
          this.queueDraw();
          this.setAnchorHidden(true);
        }
        break;
      }
      case 'draw': {
        g.travel += step;
        g.square = e.shiftKey;
        // Fast strokes arrive bundled; unpacking them keeps handwriting smooth.
        const events = g.tool === 'pen' || g.tool === 'highlight' ? (e.getCoalescedEvents?.() ?? []) : [];
        const list = events.length ? events : [e];
        for (const ev of list) {
          const q = this.local(ev);
          let [x, y] = this.toPage(q.sx, q.sy);
          x = Math.min(this.W, Math.max(0, x));
          y = Math.min(this.H, Math.max(0, y));
          if (g.tool === 'pen' || g.tool === 'highlight') {
            const n = g.raw.length;
            if (Math.hypot(x - g.raw[n - 2]!, y - g.raw[n - 1]!) * this.view.s >= 1) g.raw.push(x, y);
          } else {
            [x, y] = this.constrain(g.tool, g.raw[0]!, g.raw[1]!, x, y, g.square);
            g.raw.length = 2;
            g.raw.push(x, y);
          }
        }
        this.queueDraw();
        break;
      }
    }
    p.x = sx;
    p.y = sy;
  };

  /** Shift: lines snap to 45 degrees, boxes become squares, ellipses circles. */
  private constrain(tool: MarkupKind, x0: number, y0: number, x: number, y: number, on: boolean): [number, number] {
    if (!on) return [x, y];
    const dx = x - x0;
    const dy = y - y0;
    if (tool === 'line' || tool === 'arrow') {
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(dx, dy);
      return [x0 + Math.cos(a) * len, y0 + Math.sin(a) * len];
    }
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return [x0 + Math.sign(dx || 1) * side, y0 + Math.sign(dy || 1) * side];
  }

  private selectionAnchorHidden = false;
  private setAnchorHidden(hidden: boolean): void {
    if (this.selectionAnchorHidden === hidden) return;
    this.selectionAnchorHidden = hidden;
    const a = this.anchors.get('selection');
    if (a) a.el.style.visibility = hidden ? 'hidden' : 'visible';
  }

  private onPointerUp = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    try {
      this.host.releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
    const g = this.gesture;
    if (!g) return;
    if (g.kind === 'wait') {
      if (!this.pointers.size) this.gesture = null;
      this.updateCursor();
      return;
    }
    if (g.kind === 'pinch') {
      if (e.pointerId !== g.a && e.pointerId !== g.b) return;
      // The finger still down does nothing until it lifts, so ending a pinch never leaves a stray mark.
      this.gesture = this.pointers.size ? { kind: 'wait' } : null;
      this.updateCursor();
      return;
    }
    if (g.id !== e.pointerId) return;
    this.gesture = this.pointers.size ? { kind: 'wait' } : null;
    const cancelled = e.type === 'pointercancel';
    const s = this.view.s;
    switch (g.kind) {
      case 'pan':
        if (!cancelled && g.tapDeselects && g.travel < 5 && this.selectedId) this.events.onSelect(null);
        break;
      case 'place': {
        const [px, py] = this.toPage(g.sx, g.sy);
        if (!cancelled && g.travel < (p.type === 'mouse' ? 6 : 12) && this.onSheet(px, py)) this.events.onPlace(g.tool, Math.round(px * 10) / 10, Math.round(py * 10) / 10, this.sizeNow(g.tool));
        break;
      }
      case 'move': {
        this.setAnchorHidden(false);
        if (cancelled) break;
        if (g.dragging) {
          const moved = moveMarkup(g.markup, g.dx, g.dy);
          // Shown in its new place at once; the page saves it and hands back the updated list.
          this.markups = this.markups.map((m) => (m.id === moved.id ? moved : m));
          this.events.onMove(moved.id, moved.pts);
        } else if (hasNote(g.markup)) {
          const now = performance.now();
          if (this.lastTap && this.lastTap.id === g.markup.id && now - this.lastTap.t < 400) {
            this.lastTap = null;
            this.events.onOpenNote(g.markup.id);
          } else {
            this.lastTap = { id: g.markup.id, t: now };
          }
        }
        break;
      }
      case 'draw': {
        if (cancelled || g.raw.length < 4) break;
        if (g.tool === 'pen' || g.tool === 'highlight') {
          if (g.travel < 4) break;
          this.events.onShape({ kind: g.tool, color: g.color, size: g.size, pts: finishStroke(g.raw, 0.6 / s) });
        } else {
          const [x0, y0, x1, y1] = g.raw as [number, number, number, number];
          if (Math.hypot(x1 - x0, y1 - y0) * s < 7) break;
          const pts = g.tool === 'line' || g.tool === 'arrow' ? roundPoints([x0, y0, x1, y1]) : roundPoints(normalizeCorners([x0, y0, x1, y1]));
          this.events.onShape({ kind: g.tool, color: g.color, size: g.size, pts });
        }
        break;
      }
    }
    this.queueDraw();
    this.updateCursor();
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.isUi(e.target) || !this.page) return;
    e.preventDefault();
    this.stopAnimation();
    const { sx, sy } = this.local(e);
    const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
    // Pinching on a trackpad arrives as a wheel with Ctrl held and small deltas.
    const speed = e.ctrlKey ? 0.012 : 0.0016;
    const delta = Math.max(-240, Math.min(240, e.deltaY * unit));
    this.zoomAt(Math.exp(-delta * speed), sx, sy);
  };
}
