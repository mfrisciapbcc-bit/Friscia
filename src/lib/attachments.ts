import type { AttachmentRef } from './types';
import { uid } from './format';
import { supabase } from './backend';

/**
 * Attachments live in the team's private Supabase storage bucket in team
 * mode, or in this browser's IndexedDB in single-user mode.
 */
const BUCKET = 'attachments';
const DB_NAME = 'groundwork-files';
const STORE = 'files';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } catch (e) {
      reject(e);
    }
  });
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function safeName(name: string): string {
  return name.replace(/[^\w.\-]+/g, '_').slice(-120) || 'file';
}

/** Saves something made in the browser (a resized photo, a thumbnail) as an attachment. */
export function putBlob(blob: Blob, name: string): Promise<AttachmentRef> {
  return putFile(new File([blob], name, { type: blob.type }));
}

export async function putFile(file: File): Promise<AttachmentRef> {
  const meta = { name: file.name, size: file.size, type: file.type, addedAt: new Date().toISOString() };
  if (supabase) {
    // The storage path is the attachment id.
    const id = `${new Date().getFullYear()}/${uid('f')}-${safeName(file.name)}`;
    const { error } = await supabase.storage.from(BUCKET).upload(id, file, { contentType: file.type || undefined, upsert: false });
    if (error) throw error;
    return { id, ...meta };
  }
  const db = await openDb();
  const id = uid('f');
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(file, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return { id, ...meta };
}

export async function getFile(id: string): Promise<Blob | undefined> {
  if (supabase) {
    const { data, error } = await supabase.storage.from(BUCKET).download(id);
    if (error) throw error;
    return data ?? undefined;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result as Blob | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteFile(id: string): Promise<void> {
  forgetFileUrl(id);
  try {
    if (supabase) {
      await supabase.storage.from(BUCKET).remove([id]);
      return;
    }
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

/** Deletes many stored files at once (a deleted project's photos and drawings). */
export async function deleteFiles(ids: string[]): Promise<void> {
  if (!ids.length) return;
  ids.forEach(forgetFileUrl);
  try {
    if (supabase) {
      for (let i = 0; i < ids.length; i += 100) await supabase.storage.from(BUCKET).remove(ids.slice(i, i + 100));
      return;
    }
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      for (const id of ids) tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

/**
 * A link the browser can show (an <img src>, a download link) for a stored file.
 * Each file is fetched once and kept while the page is open, so galleries and
 * viewers can ask for the same file as often as they like. Call forgetFileUrl
 * when a file is deleted.
 */
const urlCache = new Map<string, Promise<string>>();
const URL_CACHE_MAX = 400;

export function fileUrl(id: string): Promise<string> {
  let p = urlCache.get(id);
  if (p) {
    // Mark as recently used.
    urlCache.delete(id);
    urlCache.set(id, p);
    return p;
  }
  p = getFile(id).then((blob) => {
    if (!blob) throw new Error('This file is no longer available.');
    return URL.createObjectURL(blob);
  });
  urlCache.set(id, p);
  p.catch(() => {
    if (urlCache.get(id) === p) urlCache.delete(id);
  });
  if (urlCache.size > URL_CACHE_MAX) {
    const oldest = urlCache.keys().next().value;
    if (oldest !== undefined) forgetFileUrl(oldest);
  }
  return p;
}

export function forgetFileUrl(id: string): void {
  const p = urlCache.get(id);
  if (!p) return;
  urlCache.delete(id);
  p.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
}
