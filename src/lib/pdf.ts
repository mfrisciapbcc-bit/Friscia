import { getDocument, GlobalWorkerOptions, InvalidPDFException, PasswordException, RenderingCancelledException, VerbosityLevel, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
// The PDF engine does its heavy work in a background worker. Vite bundles the worker as its own
// file and gives back an address relative to this script, so it loads from any folder on any host.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import type { AttachmentRef } from './types';
import { getFile } from './attachments';
import { TEAM_MODE } from './backend';

/**
 * Drawing sheets: opening an uploaded PDF (or a PNG / JPEG image), drawing any part of a page
 * at any resolution, and reading the text of a page.
 *
 * This file pulls in the PDF engine, which is large. Only the drawing viewer and the upload
 * dialog (on demand) import it, so the rest of the app stays light.
 */

GlobalWorkerOptions.workerSrc = workerUrl;

// Fonts, character maps and scan decoders the engine fetches when a sheet needs them.
// vite.config.ts copies them next to the built app; in development they come from node_modules.
const DATA_BASE = import.meta.env.DEV ? new URL('/node_modules/pdfjs-dist/', window.location.origin).href : new URL('./pdfjs/', document.baseURI).href;

export type SheetKind = 'pdf' | 'image';

/** What kind of sheet a file is, from its type or its name. Null when it is neither a PDF nor a PNG / JPEG. */
export function sheetKindOf(type: string, name: string): SheetKind | null {
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (/^image\/(png|jpe?g)$/i.test(type) || /\.(png|jpe?g)$/i.test(name)) return 'image';
  return null;
}

/** A problem opening a sheet, with words that can be shown to the person as they are. */
export class SheetError extends Error {
  constructor(
    public code: 'missing' | 'password' | 'damaged' | 'unsupported' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'SheetError';
  }
}

export function sheetErrorText(e: unknown): string {
  if (e instanceof SheetError) return e.message;
  return "This file couldn't be opened.";
}

export interface RenderJob {
  /** Settles when drawing is finished. Rejects if it was cancelled (see isCancelled) or failed. */
  promise: Promise<void>;
  cancel(): void;
}

export function isCancelled(e: unknown): boolean {
  return e instanceof RenderingCancelledException;
}

/** A run of text on a page. x, y is the left end of its baseline, measured from the page's top-left corner. */
export interface SheetText {
  str: string;
  x: number;
  y: number;
  /** Length of the run. */
  w: number;
  /** Letter height. */
  h: number;
  /** False for text that runs up the page or at an angle. */
  flat: boolean;
}

export interface SheetPage {
  readonly kind: SheetKind;
  /** Size in page units: PDF points (1/72 inch) for PDFs, pixels for images. */
  readonly width: number;
  readonly height: number;
  /** Page units per inch when the true size is known (72 for PDFs), otherwise null. */
  readonly unitsPerInch: number | null;
  /**
   * Draws part of the page into the canvas, which must already have its pixel size set.
   * `k` is canvas pixels per page unit; (x, y) is the page position of the canvas's top-left corner.
   */
  render(canvas: HTMLCanvasElement, k: number, x: number, y: number): RenderJob;
  /** The text on the page (empty for images and for scanned sheets). */
  text(): Promise<SheetText[]>;
  /** Lets go of working memory once the page is no longer on screen. */
  cleanup(): void;
}

export interface SheetFile {
  readonly kind: SheetKind;
  readonly pageCount: number;
  /** 1-based. */
  page(n: number): Promise<SheetPage>;
  destroy(): void;
}

/* ---------- PDFs ---------- */

class PdfPage implements SheetPage {
  readonly kind = 'pdf' as const;
  readonly width: number;
  readonly height: number;
  readonly unitsPerInch = 72;

  constructor(private page: PDFPageProxy) {
    // The viewport applies the page's own rotation, so "top-left" is what the reader sees.
    const vp = page.getViewport({ scale: 1 });
    this.width = vp.width;
    this.height = vp.height;
  }

  render(canvas: HTMLCanvasElement, k: number, x: number, y: number): RenderJob {
    const viewport = this.page.getViewport({ scale: k, offsetX: -x * k, offsetY: -y * k });
    const task = this.page.render({ canvas, viewport, background: '#ffffff' });
    return { promise: task.promise.then(() => undefined), cancel: () => task.cancel() };
  }

  async text(): Promise<SheetText[]> {
    const content = await this.page.getTextContent();
    const vp = this.page.getViewport({ scale: 1 });
    const out: SheetText[] = [];
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number];
      const [x, y] = vp.convertToViewportPoint(e, f) as [number, number];
      const [x2, y2] = vp.convertToViewportPoint(e + a, f + b) as [number, number];
      const angle = Math.atan2(y2 - y, x2 - x);
      out.push({ str: item.str, x, y, w: item.width, h: Math.hypot(c, d) || item.height, flat: Math.abs(angle) < 0.2 });
    }
    return out;
  }

  cleanup(): void {
    try {
      this.page.cleanup();
    } catch {
      // still drawing: the engine cleans up when it finishes
    }
  }
}

class PdfFile implements SheetFile {
  readonly kind = 'pdf' as const;
  readonly pageCount: number;
  private pages = new Map<number, Promise<SheetPage>>();

  constructor(
    private task: PDFDocumentLoadingTask,
    private doc: PDFDocumentProxy,
  ) {
    this.pageCount = doc.numPages;
  }

  page(n: number): Promise<SheetPage> {
    const num = Math.min(Math.max(1, Math.round(n) || 1), this.pageCount);
    let p = this.pages.get(num);
    if (!p) {
      p = this.doc.getPage(num).then((page) => new PdfPage(page));
      this.pages.set(num, p);
      p.catch(() => this.pages.delete(num));
    }
    return p;
  }

  destroy(): void {
    this.pages.clear();
    void this.task.destroy().catch(() => undefined);
  }
}

async function openPdf(blob: Blob): Promise<SheetFile> {
  const data = new Uint8Array(await blob.arrayBuffer());
  const task = getDocument({
    data,
    cMapUrl: `${DATA_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${DATA_BASE}standard_fonts/`,
    wasmUrl: `${DATA_BASE}wasm/`,
    iccUrl: `${DATA_BASE}iccs/`,
    // Pages are drawn on this thread, a slice at a time, into canvases the viewer owns.
    disableWorkerRendering: true,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const doc = await task.promise;
    return new PdfFile(task, doc);
  } catch (e) {
    void task.destroy().catch(() => undefined);
    if (e instanceof PasswordException) throw new SheetError('password', 'This PDF is locked with a password. Save a copy without the password and upload that.');
    if (e instanceof InvalidPDFException) throw new SheetError('damaged', "This PDF is damaged or isn't really a PDF, so it can't be opened.");
    throw new SheetError('failed', "This PDF couldn't be opened.");
  }
}

/* ---------- images ---------- */

class ImagePage implements SheetPage {
  readonly kind = 'image' as const;
  readonly width: number;
  readonly height: number;
  readonly unitsPerInch = null;

  constructor(private bitmap: ImageBitmap) {
    this.width = bitmap.width;
    this.height = bitmap.height;
  }

  render(canvas: HTMLCanvasElement, k: number, x: number, y: number): RenderJob {
    const ctx = canvas.getContext('2d');
    if (!ctx) return { promise: Promise.reject(new Error('No canvas')), cancel: () => undefined };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(k, 0, 0, k, -x * k, -y * k);
    ctx.drawImage(this.bitmap, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return { promise: Promise.resolve(), cancel: () => undefined };
  }

  text(): Promise<SheetText[]> {
    return Promise.resolve([]);
  }

  cleanup(): void {}
}

async function openImage(blob: Blob): Promise<SheetFile> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new SheetError('damaged', "This picture is damaged or too large to open, so it can't be shown.");
  }
  const page = new ImagePage(bitmap);
  return {
    kind: 'image',
    pageCount: 1,
    page: () => Promise.resolve(page),
    destroy: () => bitmap.close(),
  };
}

/** Opens a PDF or picture that is already in memory (for example a file the person just picked). */
export function openSheetBlob(blob: Blob, kind: SheetKind): Promise<SheetFile> {
  return kind === 'pdf' ? openPdf(blob) : openImage(blob);
}

/* ---------- opened files, kept per uploaded file ---------- */

interface Entry {
  ready: Promise<SheetFile>;
  users: number;
  idleSince: number;
  timer?: number;
}

/** How long an opened file nobody is looking at stays in memory, and how many of them may. */
const IDLE_MS = 90_000;
const IDLE_KEEP = 2;

const opened = new Map<string, Entry>();

function close(id: string) {
  const e = opened.get(id);
  if (!e) return;
  opened.delete(id);
  window.clearTimeout(e.timer);
  e.ready.then((f) => f.destroy()).catch(() => undefined);
}

function trimIdle() {
  const idle = [...opened.entries()].filter(([, e]) => e.users === 0).sort((a, b) => b[1].idleSince - a[1].idleSince);
  idle.slice(IDLE_KEEP).forEach(([id]) => close(id));
}

export interface SheetLease {
  ready: Promise<SheetFile>;
  /** Call once when the sheet is no longer shown. */
  release(): void;
}

/**
 * Opens the uploaded file behind a drawing. A file is downloaded and opened once however many
 * sheets (pages) of it are viewed, stays open briefly after the last viewer leaves so that
 * stepping through a set is instant, and is then let go.
 */
export function acquireSheetFile(ref: AttachmentRef): SheetLease {
  let e = opened.get(ref.id);
  if (!e) {
    const kind = sheetKindOf(ref.type, ref.name);
    const ready = (async () => {
      if (!kind) throw new SheetError('unsupported', 'This kind of file cannot be shown here. Replace it with a PDF, PNG or JPEG.');
      let blob: Blob | undefined;
      try {
        blob = await getFile(ref.id);
      } catch {
        blob = undefined;
      }
      if (!blob) {
        throw new SheetError('missing', TEAM_MODE ? `${ref.name} couldn't be downloaded. It may have been removed, or you may be offline.` : `${ref.name} is not stored in this browser. It was probably added on another computer.`);
      }
      return openSheetBlob(blob, kind);
    })();
    const entry: Entry = { ready, users: 0, idleSince: 0 };
    e = entry;
    opened.set(ref.id, entry);
    ready.catch(() => {
      // Don't remember a failure: the next visit tries again.
      if (opened.get(ref.id) === entry) opened.delete(ref.id);
    });
  }
  const entry = e;
  entry.users++;
  window.clearTimeout(entry.timer);
  let released = false;
  return {
    ready: entry.ready,
    release: () => {
      if (released) return;
      released = true;
      entry.users--;
      if (entry.users > 0 || opened.get(ref.id) !== entry) return;
      entry.idleSince = Date.now();
      entry.timer = window.setTimeout(() => entry.users === 0 && opened.get(ref.id) === entry && close(ref.id), IDLE_MS);
      trimIdle();
    },
  };
}

/** Forget an opened file right away (it was replaced or deleted). */
export function forgetSheetFile(id: string): void {
  const e = opened.get(id);
  if (e && e.users === 0) close(id);
}
