import { CannotDrawHere, shrinkPhoto, type ShrunkPhoto } from '../../lib/images';

/**
 * Shrinks photos off the main thread so the page keeps scrolling and
 * responding while a batch is being prepared. One picture at a time, which
 * keeps memory steady on phones.
 */
export interface ShrinkJob {
  id: number;
  file: Blob;
}

export type ShrinkReply = { id: number; ok: true; result: ShrunkPhoto } | { id: number; ok: false; cannotDraw: boolean; message: string };

const scope = self as unknown as { onmessage: ((e: MessageEvent<ShrinkJob>) => void) | null; postMessage: (reply: ShrinkReply) => void };

let line: Promise<void> = Promise.resolve();

scope.onmessage = (e) => {
  const { id, file } = e.data;
  line = line.then(async () => {
    try {
      scope.postMessage({ id, ok: true, result: await shrinkPhoto(file, 'bitmap') });
    } catch (err) {
      scope.postMessage({ id, ok: false, cannotDraw: err instanceof CannotDrawHere, message: err instanceof Error ? err.message : String(err) });
    }
  });
};
