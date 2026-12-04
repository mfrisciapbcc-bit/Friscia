/**
 * Getting a camera picture ready to store: read when it was taken, turn it the
 * right way up, and shrink it. Storage is limited, so nothing bigger than it
 * needs to be is ever uploaded.
 *
 * Everything here works both on the page and inside a web worker (the Photos
 * page runs it in a worker so the screen never freezes while it works).
 */

/** Longest edge of the stored full-size picture, in pixels. */
export const FULL_MAX_EDGE = 2400;
export const FULL_QUALITY = 0.82;
/** Longest edge of the small preview shown in the gallery. */
export const THUMB_MAX_EDGE = 480;
export const THUMB_QUALITY = 0.7;

/* ------------------------------------------------------------------ */
/* What the camera wrote into the file (EXIF)                          */
/* ------------------------------------------------------------------ */

export interface PhotoMeta {
  /** EXIF orientation, 1 to 8. 1 means the pixels are already the right way up. */
  orientation: number;
  /** The day the picture was taken (yyyy-mm-dd), when the camera recorded it. */
  takenOn?: string;
  /** The time of day it was taken (hh:mm:ss), used to keep a day's photos in order. */
  takenTime?: string;
  /** True when the file is a JPEG. */
  jpeg: boolean;
}

/** How much of the file to look through for the camera's details. They sit at the front. */
const META_BYTES = 256 * 1024;

export async function readPhotoMeta(file: Blob): Promise<PhotoMeta> {
  try {
    return parsePhotoMeta(await file.slice(0, META_BYTES).arrayBuffer());
  } catch {
    return { orientation: 1, jpeg: false };
  }
}

export function parsePhotoMeta(buffer: ArrayBuffer): PhotoMeta {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
  const out: PhotoMeta = { orientation: 1, jpeg };
  try {
    const tiff = jpeg ? jpegExifStart(bytes, view) : otherExifStart(bytes);
    if (tiff >= 0) readTiff(view, tiff, out);
  } catch {
    // A damaged header just means no date and no rotation.
  }
  return out;
}

const isTiffHeader = (b: Uint8Array, i: number) =>
  i + 4 <= b.length && ((b[i] === 0x49 && b[i + 1] === 0x49 && b[i + 2] === 0x2a && b[i + 3] === 0x00) || (b[i] === 0x4d && b[i + 1] === 0x4d && b[i + 2] === 0x00 && b[i + 3] === 0x2a));

/** JPEG: walk the header segments to the one marked "Exif". */
function jpegExifStart(b: Uint8Array, view: DataView): number {
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) return -1;
    const marker = b[o + 1]!;
    if (marker === 0xff) {
      o += 1; // padding
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return -1; // picture data starts: no EXIF
    const size = view.getUint16(o + 2);
    if (marker === 0xe1 && size >= 14 && b[o + 4] === 0x45 && b[o + 5] === 0x78 && b[o + 6] === 0x69 && b[o + 7] === 0x66 && b[o + 8] === 0 && b[o + 9] === 0 && isTiffHeader(b, o + 10)) {
      return o + 10;
    }
    o += 2 + size;
  }
  return -1;
}

/**
 * Other formats (HEIC from an iPhone, PNG, WebP, TIFF) keep the same block of
 * camera details in different wrappers. Rather than unpack each one, look for
 * the block itself: an "Exif" label followed closely by its header.
 */
function otherExifStart(b: Uint8Array): number {
  if (isTiffHeader(b, 0)) return 0;
  for (let i = 0; i + 16 <= b.length; i++) {
    const c = b[i]!;
    if (c !== 0x45 && c !== 0x65) continue; // E or e
    if ((b[i + 1]! | 0x20) !== 0x78 || (b[i + 2]! | 0x20) !== 0x69 || (b[i + 3]! | 0x20) !== 0x66) continue; // x i f
    for (const gap of [6, 4, 8]) if (isTiffHeader(b, i + gap)) return i + gap;
  }
  return -1;
}

function readTiff(view: DataView, start: number, out: PhotoMeta): void {
  const len = view.byteLength;
  const little = view.getUint16(start) === 0x4949;
  if (view.getUint16(start + 2, little) !== 42) return;

  const ascii = (entry: number): string => {
    const count = view.getUint32(entry + 4, little);
    const at = count <= 4 ? entry + 8 : start + view.getUint32(entry + 8, little);
    if (count > 64 || at + count > len) return '';
    let s = '';
    for (let i = 0; i < count; i++) {
      const ch = view.getUint8(at + i);
      if (!ch) break;
      s += String.fromCharCode(ch);
    }
    return s;
  };
  const walk = (ifd: number, each: (tag: number, entry: number) => void) => {
    if (ifd <= 0 || ifd + 2 > len) return;
    const n = Math.min(view.getUint16(ifd, little), 400);
    for (let i = 0; i < n; i++) {
      const entry = ifd + 2 + i * 12;
      if (entry + 12 > len) return;
      each(view.getUint16(entry, little), entry);
    }
  };

  let exifIfd = 0;
  let changed = '';
  let original = '';
  let digitized = '';
  walk(start + view.getUint32(start + 4, little), (tag, entry) => {
    if (tag === 0x0112) {
      const o = view.getUint16(entry + 8, little);
      if (o >= 1 && o <= 8) out.orientation = o;
    } else if (tag === 0x0132) changed = ascii(entry);
    else if (tag === 0x8769) exifIfd = start + view.getUint32(entry + 8, little);
  });
  walk(exifIfd, (tag, entry) => {
    if (tag === 0x9003) original = ascii(entry); // DateTimeOriginal: when the shutter was pressed
    else if (tag === 0x9004) digitized = ascii(entry);
  });
  for (const text of [original, digitized, changed]) {
    const when = parseExifDate(text);
    if (when) {
      out.takenOn = when.date;
      out.takenTime = when.time;
      return;
    }
  }
}

/** "2025:03:04 14:05:59" to a date and a time. Rejects the blanks and zeros some cameras write. */
export function parseExifDate(text: string): { date: string; time?: string } | null {
  const m = /^(\d{4})\D(\d{2})\D(\d{2})(?:\D(\d{2})\D(\d{2})(?:\D(\d{2}))?)?/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1990 || y > new Date().getFullYear() + 1 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined || Number(m[4]) > 23 || Number(m[5]) > 59) return { date };
  return { date, time: `${m[4]}:${m[5]}:${m[6] && Number(m[6]) <= 59 ? m[6] : '00'}` };
}

/* ------------------------------------------------------------------ */
/* Shrinking                                                           */
/* ------------------------------------------------------------------ */

export interface ShrunkPhoto {
  /** False when this browser cannot open the picture (HEIC in Chrome, for example). Then there is no `full` or `thumb`. */
  decoded: boolean;
  /** The full-size copy to store: a JPEG no bigger than FULL_MAX_EDGE. */
  full?: Blob;
  /** The small preview for the gallery. */
  thumb?: Blob;
  /** Pixel size of `full`, the right way up. */
  width?: number;
  height?: number;
  /** True when `full` is the file exactly as it came in, because it was already a small JPEG. */
  keptOriginal?: boolean;
  takenOn?: string;
  takenTime?: string;
}

/** Thrown when this place (an older browser's worker) has no way to draw pictures at all. */
export class CannotDrawHere extends Error {
  constructor() {
    super('Pictures cannot be prepared here.');
    this.name = 'CannotDrawHere';
  }
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type Ctx2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** Phones refuse canvases much bigger than this many pixels. */
const MAX_CANVAS_AREA = 16_000_000;

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  if (typeof document === 'undefined') throw new CannotDrawHere();
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function context(canvas: AnyCanvas): Ctx2D {
  const ctx = (canvas as OffscreenCanvas).getContext('2d') as Ctx2D | null;
  if (!ctx) throw new CannotDrawHere();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function release(canvas: AnyCanvas) {
  canvas.width = 0;
  canvas.height = 0;
}

async function toJpeg(canvas: AnyCanvas, quality: number): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be saved as a JPEG.'))), 'image/jpeg', quality));
}

/**
 * A 2 x 1 pixel JPEG marked "turn me a quarter turn". Browsers that turn
 * pictures themselves report it as 1 x 2; the few that don't report 2 x 1,
 * and then the turning is done here.
 */
const TURNED_TEST_JPEG =
  '/9j/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI////////////////////////////////////////////////////2wBDAVVaWnhpeOuCguv/////////////////////////////////////////////////////////////////////////wAARCAABAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALQAf//Z';

let bitmapsTurn: Promise<boolean> | undefined;

function bitmapsTurnThemselves(): Promise<boolean> {
  bitmapsTurn ??= (async () => {
    try {
      const bytes = Uint8Array.from(atob(TURNED_TEST_JPEG), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      const turned = bmp.width < bmp.height;
      bmp.close();
      return turned;
    } catch {
      return true;
    }
  })();
  return bitmapsTurn;
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** True when the browser has already turned the picture the right way up. */
  turned: boolean;
  close: () => void;
}

/** How to open the file: the fast decoder (works in a worker), an <img> element (page only), or whichever works. */
export type DecodeWith = 'bitmap' | 'element' | 'any';

async function decode(file: Blob, how: DecodeWith): Promise<Decoded | null> {
  if (how !== 'element' && typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      if (bmp.width && bmp.height) return { source: bmp, width: bmp.width, height: bmp.height, turned: await bitmapsTurnThemselves(), close: () => bmp.close() };
      bmp.close();
    } catch {
      // not a format this decoder reads; try the next way
    }
  }
  if (how !== 'bitmap' && typeof Image !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('unreadable'));
        img.src = url;
      });
      // Every browser that gets here turns <img> pictures itself.
      if (img.naturalWidth && img.naturalHeight) return { source: img, width: img.naturalWidth, height: img.naturalHeight, turned: true, close: () => URL.revokeObjectURL(url) };
    } catch {
      // unreadable in this browser
    }
    URL.revokeObjectURL(url);
  }
  return null;
}

/** Line the drawing surface up so a picture stored on its side comes out upright. `w` and `h` are the finished size. */
function applyOrientation(ctx: Ctx2D, orientation: number, w: number, h: number) {
  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, w, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, w, h);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, h);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, w, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, w, h);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, h);
      break;
  }
}

/** Shrinks by halves until the target is reached, which keeps fine detail cleaner than one big jump. Leaves `canvas` itself alone. */
function shrinkTo(canvas: AnyCanvas, tw: number, th: number): AnyCanvas {
  let cur = canvas;
  while (cur.width > tw || cur.height > th) {
    const w = Math.max(tw, Math.ceil(cur.width / 2));
    const h = Math.max(th, Math.ceil(cur.height / 2));
    const next = makeCanvas(w, h);
    context(next).drawImage(cur, 0, 0, w, h);
    if (cur !== canvas) release(cur);
    cur = next;
  }
  return cur;
}

export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number; scale: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/**
 * Turns a picture file into what gets stored: a full-size JPEG no bigger than
 * 2400 px on its long edge, plus a small preview. A file this browser cannot
 * open comes back with `decoded: false` so the caller can keep the original.
 */
export async function shrinkPhoto(file: Blob, decodeWith: DecodeWith = 'any'): Promise<ShrunkPhoto> {
  const meta = await readPhotoMeta(file);
  const when = { takenOn: meta.takenOn, takenTime: meta.takenTime };
  const src = await decode(file, decodeWith);
  if (!src) return { decoded: false, ...when };

  let first: AnyCanvas | undefined;
  let fullCanvas: AnyCanvas | undefined;
  let thumbCanvas: AnyCanvas | undefined;
  try {
    // Only JPEGs carry a turn instruction the browser may have ignored.
    const orientation = src.turned || !meta.jpeg ? 1 : meta.orientation;
    const sideways = orientation >= 5;
    const uprightW = sideways ? src.height : src.width;
    const uprightH = sideways ? src.width : src.height;
    const full = fitWithin(uprightW, uprightH, FULL_MAX_EDGE);

    // First pass: turn it upright and take (at most) the first halving, on a white backing for see-through pictures.
    let w1 = Math.max(full.width, Math.ceil(uprightW / 2));
    let h1 = Math.max(full.height, Math.ceil(uprightH / 2));
    if (w1 * h1 > MAX_CANVAS_AREA) {
      const k = Math.sqrt(MAX_CANVAS_AREA / (w1 * h1));
      w1 = Math.max(full.width, Math.floor(w1 * k));
      h1 = Math.max(full.height, Math.floor(h1 * k));
    }
    first = makeCanvas(w1, h1);
    const ctx = context(first);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w1, h1);
    applyOrientation(ctx, orientation, w1, h1);
    ctx.drawImage(src.source, 0, 0, sideways ? h1 : w1, sideways ? w1 : h1);

    fullCanvas = shrinkTo(first, full.width, full.height);
    let fullBlob = await toJpeg(fullCanvas, FULL_QUALITY);

    const thumb = fitWithin(full.width, full.height, THUMB_MAX_EDGE);
    thumbCanvas = shrinkTo(fullCanvas, thumb.width, thumb.height);
    const thumbBlob = await toJpeg(thumbCanvas, THUMB_QUALITY);

    // A JPEG that was already small enough, upright, and no bigger than our copy is stored untouched: no quality lost.
    // (One stored on its side is always re-saved upright, so it looks right everywhere, not only where browsers turn it.)
    const keptOriginal = meta.jpeg && full.scale === 1 && meta.orientation === 1 && file.size <= fullBlob.size;
    if (keptOriginal) fullBlob = file;

    return { decoded: true, full: fullBlob, thumb: thumbBlob, width: full.width, height: full.height, keptOriginal, ...when };
  } finally {
    src.close();
    for (const c of new Set([first, fullCanvas, thumbCanvas])) if (c) release(c);
  }
}

/* ------------------------------------------------------------------ */
/* What kind of picture a file really is                               */
/* ------------------------------------------------------------------ */

export type PictureKind = 'jpeg' | 'png' | 'gif' | 'webp' | 'bmp' | 'heif' | 'tiff' | 'unknown';

/** Formats every current browser opens. A file of one of these that will not open is damaged, not unsupported. */
const OPENS_EVERYWHERE: ReadonlySet<PictureKind> = new Set<PictureKind>(['jpeg', 'png', 'gif', 'webp', 'bmp']);

/** Reads the kind from the first bytes of the file (at least 12), whatever its name says. */
export function sniffPicture(b: Uint8Array): PictureKind {
  const at = (i: number, text: string) => text.split('').every((ch, k) => b[i + k] === ch.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && at(1, 'PNG')) return 'png';
  if (at(0, 'GIF8')) return 'gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  if (at(0, 'BM') && b.length > 14) return 'bmp';
  if (at(4, 'ftyp')) return 'heif'; // HEIC, HEIF and AVIF all start this way
  if (isTiffHeader(b, 0)) return 'tiff'; // also camera raw files such as DNG
  return 'unknown';
}

/** The kind a file claims to be, from its type or the end of its name. */
export function claimedKind(name: string, type: string): PictureKind {
  const t = type.toLowerCase();
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  if (t === 'image/jpeg' || t === 'image/jpg' || ext === 'jpg' || ext === 'jpeg' || ext === 'jfif') return 'jpeg';
  if (t === 'image/png' || ext === 'png') return 'png';
  if (t === 'image/gif' || ext === 'gif') return 'gif';
  if (t === 'image/webp' || ext === 'webp') return 'webp';
  if (t === 'image/bmp' || ext === 'bmp') return 'bmp';
  return 'unknown';
}

/**
 * For a file the browser could not open: true when it is a kind every browser
 * opens (by its contents, or by its name when the contents are not recognised),
 * so the file itself must be damaged. False for formats like HEIC that some
 * browsers simply do not read, which are worth keeping as they are.
 */
export function looksDamaged(head: Uint8Array, name: string, type: string): boolean {
  const kind = sniffPicture(head);
  return OPENS_EVERYWHERE.has(kind !== 'unknown' ? kind : claimedKind(name, type));
}
