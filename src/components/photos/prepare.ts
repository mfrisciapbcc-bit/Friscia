import { shrinkPhoto, type ShrunkPhoto } from '../../lib/images';
import type { ShrinkJob, ShrinkReply } from './shrink.worker';

/**
 * Gets one picture ready to store. The work runs in a background worker so
 * the page never freezes; browsers without one do the same work on the page,
 * one picture at a time.
 */

/** The worker has gone away (or never started): do the work on the page instead. */
class WorkerGone extends Error {}

const TOO_LONG_MS = 120_000;

let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, { resolve: (r: ShrunkPhoto) => void; reject: (e: Error) => void; timer: number }>();

function retire(reusable: boolean) {
  worker?.terminate();
  worker = reusable ? undefined : null;
  for (const w of waiting.values()) {
    window.clearTimeout(w.timer);
    w.reject(new WorkerGone());
  }
  waiting.clear();
}

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const w = new Worker(new URL('./shrink.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<ShrinkReply>) => {
      const reply = e.data;
      const job = waiting.get(reply.id);
      if (!job) return;
      waiting.delete(reply.id);
      window.clearTimeout(job.timer);
      if (reply.ok) job.resolve(reply.result);
      else if (reply.cannotDraw) {
        // This browser's workers cannot draw pictures: stop using one.
        job.reject(new WorkerGone());
        retire(false);
      } else job.reject(new Error(reply.message));
    };
    w.onerror = () => retire(false);
    worker = w;
  } catch {
    worker = null;
  }
  return worker;
}

function inWorker(w: Worker, file: Blob): Promise<ShrunkPhoto> {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = window.setTimeout(() => {
      if (!waiting.delete(id)) return;
      reject(new Error('This photo took too long to get ready.'));
      retire(true); // it may be stuck: start a fresh one next time
    }, TOO_LONG_MS);
    waiting.set(id, { resolve, reject, timer });
    const job: ShrinkJob = { id, file };
    w.postMessage(job);
  });
}

let pageLine: Promise<unknown> = Promise.resolve();

/** On-page fallback, one at a time. */
function onPage(file: Blob, how: 'element' | 'any'): Promise<ShrunkPhoto> {
  const run = pageLine.then(() => shrinkPhoto(file, how));
  pageLine = run.catch(() => undefined);
  return run;
}

export async function preparePhoto(file: Blob): Promise<ShrunkPhoto> {
  const w = getWorker();
  if (w) {
    try {
      const result = await inWorker(w, file);
      // The worker's decoder could not open it. An <img> on the page sometimes can, so give that one try.
      return result.decoded ? result : await onPage(file, 'element');
    } catch (e) {
      if (!(e instanceof WorkerGone)) throw e;
    }
  }
  return onPage(file, 'any');
}
