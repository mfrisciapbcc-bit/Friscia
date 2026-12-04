import { useSyncExternalStore } from 'react';
import type { AttachmentRef, ToolRecord } from '../../lib/types';
import type { PhotoPhase } from '../../lib/tools';
import { deleteFile, putBlob, putFile } from '../../lib/attachments';
import { TEAM_MODE } from '../../lib/backend';
import { toISODate, todayISO, uid } from '../../lib/format';
import type { ShrunkPhoto } from '../../lib/images';
import { preparePhoto } from './prepare';

/**
 * The upload line for photos. It lives outside the page so a batch keeps
 * going if someone looks at an RFI in the meantime, and the Photos page picks
 * the progress back up when they return. Closing or reloading the tab while
 * photos are still going up asks first.
 */

export interface BatchOptions {
  projectId: string;
  phase: PhotoPhase;
  area: string;
  caption: string;
  /** One date for every photo in the batch, or null to use each photo's own date. */
  date: string | null;
}

/** `saving`: the picture is stored and the photo is on screen, and its entry is still on its way to the team database. */
export type UploadStatus = 'waiting' | 'preparing' | 'uploading' | 'saving' | 'done' | 'failed';

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  projectId: string;
  phase: PhotoPhase;
  status: UploadStatus;
  /** Why it failed, in plain words. */
  error?: string;
  /** The photo record, once it has been added. */
  photoId?: string;
}

interface Job {
  item: UploadItem;
  file: File;
  options: BatchOptions;
  /** Kept after a failed upload so a retry doesn't shrink the picture again. */
  prepared?: ShrunkPhoto;
}

/** A message that is already fit to show as it is. */
class PlainError extends Error {}

/** Photos going up at the same time. */
const AT_ONCE = 3;
/** A file the browser cannot open is stored as it is, so it cannot be shrunk. Past this size it is refused. */
const MAX_UNSHRUNK_BYTES = 30 * 1024 * 1024;

/** What the upload line needs from the store: make the photo's entry, and know when the server has it. */
export interface PhotoSink {
  create: (projectId: string, values: Record<string, unknown>) => ToolRecord;
  whenSaved: () => Promise<void>;
}

let sink: PhotoSink | null = null;
let jobs: Job[] = [];
let snapshot: readonly UploadItem[] = [];
let running = 0;
let guarding = false;
const listeners = new Set<() => void>();

export const isActive = (s: UploadStatus) => s === 'waiting' || s === 'preparing' || s === 'uploading' || s === 'saving';

function onBeforeUnload(e: BeforeUnloadEvent) {
  e.preventDefault();
  e.returnValue = '';
}

function emit() {
  snapshot = jobs.map((j) => j.item);
  const busy = snapshot.some((i) => isActive(i.status));
  if (busy !== guarding) {
    guarding = busy;
    if (busy) window.addEventListener('beforeunload', onBeforeUnload);
    else window.removeEventListener('beforeunload', onBeforeUnload);
  }
  listeners.forEach((l) => l());
}

function update(job: Job, patch: Partial<UploadItem>) {
  job.item = { ...job.item, ...patch };
  emit();
}

function whenTaken(job: Job, p: ShrunkPhoto): { takenOn: string; takenTime?: string } {
  let own: { takenOn: string; takenTime?: string };
  const saved = job.file.lastModified ? new Date(job.file.lastModified) : null;
  if (p.takenOn) own = { takenOn: p.takenOn, takenTime: p.takenTime };
  else if (saved && !isNaN(saved.getTime()) && saved.getFullYear() >= 1990) own = { takenOn: toISODate(saved), takenTime: saved.toTimeString().slice(0, 8) };
  else own = { takenOn: todayISO() };
  return job.options.date ? { takenOn: job.options.date, takenTime: own.takenTime } : own;
}

async function store(job: Job, p: ShrunkPhoto): Promise<{ image: AttachmentRef; thumb?: AttachmentRef }> {
  const stem = job.file.name.replace(/\.[^.]+$/, '') || 'photo';
  if (p.decoded && p.full && p.thumb) {
    const full = p.keptOriginal ? new File([job.file], job.file.name, { type: 'image/jpeg' }) : new File([p.full], `${stem}.jpg`, { type: 'image/jpeg' });
    const [a, b] = await Promise.allSettled([putFile(full), putBlob(p.thumb, `${stem}-thumb.jpg`)]);
    if (a.status === 'fulfilled' && b.status === 'fulfilled') return { image: a.value, thumb: b.value };
    // One half made it and the other didn't: take the stray file back out so nothing is left behind.
    if (a.status === 'fulfilled') void deleteFile(a.value.id);
    if (b.status === 'fulfilled') void deleteFile(b.value.id);
    throw a.status === 'rejected' ? a.reason : (b as PromiseRejectedResult).reason;
  }
  if (job.file.size > MAX_UNSHRUNK_BYTES) throw new PlainError('This browser cannot open this file to shrink it, and it is too big to keep as it is (over 30 MB).');
  return { image: await putFile(job.file) };
}

async function run(job: Job) {
  try {
    update(job, { status: 'preparing', error: undefined });
    job.prepared ??= await preparePhoto(job.file);
    const p = job.prepared;
    update(job, { status: 'uploading' });
    const { image, thumb } = await store(job, p);
    if (!sink) {
      void deleteFile(image.id);
      if (thumb) void deleteFile(thumb.id);
      throw new PlainError('Open the Photos page and try again.');
    }
    const values: Record<string, unknown> = {
      caption: job.options.caption,
      phase: job.options.phase,
      area: job.options.area,
      notes: '',
      ...whenTaken(job, p),
      image,
      attachments: thumb ? [image, thumb] : [image],
    };
    if (thumb) values.thumb = thumb;
    if (p.width && p.height) {
      values.width = p.width;
      values.height = p.height;
    }
    const { create, whenSaved } = sink;
    const record = create(job.options.projectId, values);
    job.prepared = undefined;
    // The photo is on screen now. Leaving is still guarded until the team database has its entry too
    // (changes reach it one after another, so a big batch can trail behind the uploads a little);
    // meanwhile this photo's slot is free for the next one.
    update(job, { status: 'saving', photoId: record.id });
    void whenSaved().then(() => {
      if (job.item.status === 'saving') update(job, { status: 'done' });
    });
  } catch (e) {
    const fallback = TEAM_MODE ? 'Could not upload. Check your connection and try again.' : 'Could not be saved in this browser. Its storage may be full.';
    update(job, { status: 'failed', error: e instanceof PlainError ? e.message : fallback });
  }
}

function pump() {
  while (running < AT_ONCE) {
    // `run` moves the photo out of "waiting" before it does anything else, so it is never picked twice.
    const next = jobs.find((j) => j.item.status === 'waiting');
    if (!next) return;
    running++;
    void run(next).finally(() => {
      running--;
      pump();
    });
  }
}

/* ---------- what the page calls ---------- */

/** The Photos page hands over the store's "create a photo record" action. */
export function setPhotoSink(s: PhotoSink) {
  sink = s;
}

export function addPhotos(files: File[], options: BatchOptions) {
  for (const file of files) {
    jobs.push({ file, options, item: { id: uid('up'), name: file.name || 'photo', size: file.size, projectId: options.projectId, phase: options.phase, status: 'waiting' } });
  }
  emit();
  pump();
}

/** Try a failed photo again (or all of them for a project). */
export function retryUploads(projectId: string, id?: string) {
  for (const j of jobs) {
    if (j.item.status === 'failed' && j.item.projectId === projectId && (!id || j.item.id === id)) j.item = { ...j.item, status: 'waiting', error: undefined };
  }
  emit();
  pump();
}

/** Drop photos from the line: the failed ones, the ones still waiting their turn, or the ones already added. */
export function clearUploads(projectId: string, which: 'failed' | 'waiting' | 'done', id?: string) {
  jobs = jobs.filter((j) => !(j.item.projectId === projectId && j.item.status === which && (!id || j.item.id === id)));
  emit();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Every photo in the line, in the order it was chosen. */
export function useUploads(): readonly UploadItem[] {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}
