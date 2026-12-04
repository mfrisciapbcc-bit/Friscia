import type { SheetPage } from '../../lib/pdf';
import { drawMarkup, type DrawEnv, type Markup } from '../../lib/markup';

/**
 * The sheet with its markups burned in: as a picture to download, and for printing.
 * Markups are drawn by the same code that draws them on screen, so the copy matches the screen.
 */

// A canvas can only be so big (about 16 million pixels on iPhones and iPads), and phones have little
// memory to spare, so the copy is drawn at up to 200 dots per inch and scaled back for large sheets.
const lowMemory = () => {
  const mem = (navigator as { deviceMemory?: number }).deviceMemory;
  return (typeof mem === 'number' && mem <= 4) || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
};
const pixelBudget = () => (lowMemory() ? 9_000_000 : 16_000_000);
const PRINT_DPI = 200;

/** Canvas pixels per page unit for a full-sheet copy. */
export function exportScale(page: SheetPage, budget = pixelBudget()): number {
  const fits = Math.sqrt(budget / (page.width * page.height));
  if (page.unitsPerInch) return Math.min(PRINT_DPI / page.unitsPerInch, fits);
  // Pictures keep their own pixels; small ones are enlarged a little so markups stay smooth.
  const long = Math.max(page.width, page.height);
  return Math.min(Math.max(1, Math.min(2, 1800 / long)), fits);
}

function exportEnv(page: SheetPage, k: number): DrawEnv {
  return { pinR: Math.hypot(page.width, page.height) * 0.0058, minW: 1 / k };
}

/** Draws the whole sheet and its markups into a new canvas. */
export async function renderMarkedUp(page: SheetPage, markups: Markup[]): Promise<HTMLCanvasElement> {
  const k = exportScale(page);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(page.width * k));
  canvas.height = Math.max(1, Math.round(page.height * k));
  await page.render(canvas, k, 0, 0).promise;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');
  ctx.setTransform(k, 0, 0, k, 0, 0);
  const env = exportEnv(page, k);
  for (const m of markups) drawMarkup(ctx, m, env);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}

export function canvasBlob(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), type, quality));
}

/** Frees a canvas's memory now instead of whenever the browser gets round to it. */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

/* ---------- print ---------- */

let cleanupPrint: (() => void) | null = null;

/**
 * Prints one picture on its own page, without the app around it. The picture is put in a
 * print-only element at the end of <body>; viewer.css hides everything else while printing.
 */
export async function printPicture(blob: Blob, landscape: boolean): Promise<void> {
  cleanupPrint?.();
  const url = URL.createObjectURL(blob);
  const holder = document.createElement('div');
  holder.className = 'gw-print-sheet';
  const img = document.createElement('img');
  img.alt = '';
  img.src = url;
  holder.appendChild(img);
  // The paper is turned to match the sheet; the size of the paper stays the printer's choice.
  const style = document.createElement('style');
  style.textContent = `@page { size: ${landscape ? 'landscape' : 'portrait'}; margin: 0.25in; }`;
  document.head.appendChild(style);
  document.body.appendChild(holder);
  document.body.classList.add('gw-printing-sheet');

  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    cleanupPrint = null;
    window.removeEventListener('afterprint', cleanup);
    window.clearTimeout(timer);
    document.body.classList.remove('gw-printing-sheet');
    holder.remove();
    style.remove();
    URL.revokeObjectURL(url);
  };
  cleanupPrint = cleanup;
  // Phones return from print() straight away, so tidy up when printing reports it has finished
  // (or, failing that, after a long while).
  const timer = window.setTimeout(cleanup, 10 * 60 * 1000);
  window.addEventListener('afterprint', cleanup);
  try {
    await img.decode();
  } catch {
    // print anyway; the browser will finish loading the picture itself
  }
  window.print();
}
