import { PHOTO_PHASES, type PhotoPhase } from '../../lib/tools';
import type { AttachmentRef, ToolRecord } from '../../lib/types';
import { parseISODate, todayISO, addDays } from '../../lib/format';

/** A photo record read into a fixed shape, so the gallery and viewer don't each pick fields out of the raw record. */
export interface Photo {
  id: string;
  record: ToolRecord;
  number: string;
  caption: string;
  phase: PhotoPhase;
  /** yyyy-mm-dd, or '' when no date is known. */
  takenOn: string;
  /** hh:mm:ss when the camera recorded it; only used to keep a day's photos in order. */
  takenTime: string;
  area: string;
  notes: string;
  /** The full-size picture. */
  image?: AttachmentRef;
  /** The small preview. Missing when the browser that added the photo could not open the file. */
  thumb?: AttachmentRef;
  width: number;
  height: number;
  /** Stored size of the picture and its preview together. */
  bytes: number;
  /** Lower-case text that the search box looks through. */
  haystack: string;
  /** Identifies the file the photo came from (see duplicates.ts); '' for photos added before this was kept. */
  sourceKey: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);

function asRef(v: unknown): AttachmentRef | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Partial<AttachmentRef>;
  return typeof r.id === 'string' && r.id ? { id: r.id, name: str(r.name) || 'photo', size: num(r.size), type: str(r.type), addedAt: str(r.addedAt) } : undefined;
}

const cache = new WeakMap<ToolRecord, Photo>();

/** Records keep their identity until they change, so each one is only read once. */
export function toPhoto(r: ToolRecord): Photo {
  const hit = cache.get(r);
  if (hit) return hit;
  const image = asRef(r.image);
  const thumb = asRef(r.thumb);
  const phase = (PHOTO_PHASES as readonly string[]).includes(str(r.phase)) ? (r.phase as PhotoPhase) : 'Progress';
  const takenOn = parseISODate(str(r.takenOn)) ? str(r.takenOn).slice(0, 10) : '';
  const photo: Photo = {
    id: r.id,
    record: r,
    number: r.number,
    caption: str(r.caption),
    phase,
    takenOn,
    takenTime: str(r.takenTime),
    area: str(r.area),
    notes: str(r.notes),
    image,
    thumb,
    width: num(r.width),
    height: num(r.height),
    bytes: (image?.size ?? 0) + (thumb?.size ?? 0),
    haystack: `${str(r.caption)}\n${str(r.area)}\n${str(r.notes)}\n${r.number}`.toLowerCase(),
    sourceKey: str(r.sourceKey),
  };
  cache.set(r, photo);
  return photo;
}

const seq = (p: Photo) => Number(/(\d+)\s*$/.exec(p.number)?.[1] ?? 0);

/** Newest first: by day, then by time of day, then by the order they were added. Photos with no date go last. */
export function comparePhotos(a: Photo, b: Photo): number {
  if (a.takenOn !== b.takenOn) {
    if (!a.takenOn) return 1;
    if (!b.takenOn) return -1;
    return a.takenOn < b.takenOn ? 1 : -1;
  }
  if (a.takenTime !== b.takenTime) {
    if (!a.takenTime) return 1;
    if (!b.takenTime) return -1;
    return a.takenTime < b.takenTime ? 1 : -1;
  }
  return seq(b) - seq(a) || (a.record.createdAt < b.record.createdAt ? 1 : a.record.createdAt > b.record.createdAt ? -1 : 0);
}

export interface PhotoGroup {
  /** yyyy-mm-dd, or '' for photos with no date. */
  date: string;
  photos: Photo[];
}

/** Splits an already-sorted list into one group per day. */
export function groupByDay(sorted: Photo[]): PhotoGroup[] {
  const groups: PhotoGroup[] = [];
  for (const p of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.date === p.takenOn) last.photos.push(p);
    else groups.push({ date: p.takenOn, photos: [p] });
  }
  return groups;
}

const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

export function dayLabel(date: string): string {
  const d = parseISODate(date);
  if (!d) return 'No date';
  const today = todayISO();
  const text = dayFmt.format(d);
  if (date === today) return `Today, ${text}`;
  if (date === addDays(today, -1)) return `Yesterday, ${text}`;
  return text;
}

/** What each phase is for, in the words shown on screen. */
export const PHASE_INFO: Record<PhotoPhase, { what: string; emptyTitle: string; empty: string }> = {
  'Pre-construction': {
    what: 'Existing conditions, before work starts',
    emptyTitle: 'No pre-construction photos yet',
    empty: 'Pre-construction photos record the existing conditions before work starts. If damage or a hidden condition is questioned later, they show what was already there.',
  },
  Progress: {
    what: 'The work as it goes, including what gets covered up',
    emptyTitle: 'No progress photos yet',
    empty: 'Progress photos show the work as it goes, including what later gets covered up: underground, rough-ins, framing, waterproofing. Once the walls and ceilings close, they are the record of what is behind them.',
  },
  Final: {
    what: 'The finished work at turnover',
    emptyTitle: 'No final photos yet',
    empty: 'Final photos document the finished work at turnover. They show the condition everything was in when you handed it over, for closeout and for any warranty question afterwards.',
  },
};

/** The tabs across the top of the page and their names in the address bar. */
export type PhaseTab = 'all' | PhotoPhase;

const TAB_SLUGS: Record<PhaseTab, string> = { all: '', 'Pre-construction': 'pre-construction', Progress: 'progress', Final: 'final' };

export function tabSlug(tab: PhaseTab): string {
  return TAB_SLUGS[tab];
}

export function tabFromSlug(slug: string | null): PhaseTab {
  const hit = (Object.keys(TAB_SLUGS) as PhaseTab[]).find((t) => TAB_SLUGS[t] !== '' && TAB_SLUGS[t] === (slug ?? '').toLowerCase());
  return hit ?? 'all';
}

/** True for anything that looks like a picture, including phone formats the browser reports with no type. */
export function looksLikePicture(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return !file.type && /\.(jpe?g|png|heic|heif|webp|gif|bmp|tiff?|avif|dng)$/i.test(file.name);
}

export function fileExtension(name: string): string {
  const m = /\.([a-z0-9]{2,5})$/i.exec(name);
  return m ? m[1]!.toUpperCase() : '';
}
