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
