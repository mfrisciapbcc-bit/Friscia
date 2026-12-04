import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useStore } from '../../lib/store';
import type { ToolRecord } from '../../lib/types';
import { TEAM_MODE } from '../../lib/backend';
import { deleteFile, putFile } from '../../lib/attachments';
import { fmtBytes } from '../../lib/format';
import { forgetSheetFile, isCancelled, openSheetBlob, sheetErrorText, sheetKindOf, type RenderJob, type SheetFile } from '../../lib/pdf';
import { readMarkups, toStored, type SheetSize } from '../../lib/markup';
import { Button, Modal } from '../ui';
import { findSheetPage } from './readSheets';
import { fileInUse, isSheetType, MAX_SHEET_BYTES, SHEET_ACCEPT, sheetFileOf } from './sheetFile';

/**
 * Adding the file behind one drawing, or swapping it for another: checks the file, asks which
 * page when a PDF holds several sheets, uploads it and points the drawing at it.
 */
export interface SheetPicker {
  /** Open the file chooser. */
  choose: () => void;
  /** Use files that were dropped on the page. */
  take: (files: ArrayLike<File> | null | undefined) => void;
  /** What is going on right now ("Uploading …"), or empty. */
  busy: string;
  /** The hidden file input and the dialogs; render it once somewhere on the page. */
  ui: ReactNode;
}

interface Asking {
  file: File;
  opened: SheetFile;
  page: number;
  found: boolean;
}

/** A small picture of one page, so the person can see they have the right one. */
function PagePreview({ opened, page }: { opened: SheetFile; page: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'drawing' | 'done' | 'failed'>('drawing');
  useEffect(() => {
    let dead = false;
    let job: RenderJob | null = null;
    setState('drawing');
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const p = await opened.page(page);
          if (dead) return;
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const css = Math.min(300 / p.width, 220 / p.height);
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(p.width * css * dpr));
          canvas.height = Math.max(1, Math.round(p.height * css * dpr));
          canvas.style.width = `${Math.round(p.width * css)}px`;
          canvas.style.height = `${Math.round(p.height * css)}px`;
          canvas.className = 'block';
          job = p.render(canvas, css * dpr, 0, 0);
          await job.promise;
          if (dead) return;
          holder.current?.replaceChildren(canvas);
          setState('done');
        } catch (e) {
          if (!dead && !isCancelled(e)) setState('failed');
        }
      })();
    }, 120);
    return () => {
      dead = true;
      window.clearTimeout(timer);
      job?.cancel();
    };
  }, [opened, page]);
  return (
    <div className="relative grid min-h-[120px] min-w-[160px] place-items-center overflow-hidden rounded-md border border-line bg-white">
      <div ref={holder} />
      {state !== 'done' && (
        <div className="absolute inset-0 grid place-items-center bg-white/70 text-[13px] text-black/70">{state === 'failed' ? "This page couldn't be drawn" : <LoaderCircle size={18} className="animate-spin" aria-label="Drawing the page" />}</div>
      )}
    </div>
  );
}

/**
 * `sheetSize` tells the size of the sheet showing now, when there is one. Markups are measured on
 * the sheet they were drawn on, so when the new file is another size they can be scaled onto it.
 */
export function useSheetPicker(record: ToolRecord, sheetSize?: () => SheetSize | null): SheetPicker {
  const store = useStore();
  const sizeRef = useRef(sheetSize);
  sizeRef.current = sheetSize;
  const storeRef = useRef(store);
  storeRef.current = store;
  const recordRef = useRef(record);
  recordRef.current = record;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const busyRef = useRef('');
  const [problem, setProblem] = useState('');
  const [asking, setAsking] = useState<Asking | null>(null);
  const askingRef = useRef<Asking | null>(null);
  askingRef.current = asking;
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      askingRef.current?.opened.destroy();
    };
  }, []);

  const working = useCallback((text: string) => {
    busyRef.current = text;
    if (alive.current) setBusy(text);
  }, []);

  const save = useCallback(
    async (file: File, page: number) => {
      const rec = recordRef.current;
      const old = sheetFileOf(rec);
      working(`Uploading ${file.name}…`);
      try {
        const ref = await putFile(file);
        const s = storeRef.current;
        // Markups that don't yet say which sheet they were measured on are stamped with the one
        // showing, so they can follow the new sheet if it is a different size.
        const size = old ? sizeRef.current?.() : null;
        if (size) for (const m of readMarkups(recordRef.current.markups)) if (!m.sheet) s.upsertMarkup(rec.id, toStored(m, size));
        s.updateRecord('drawings', rec.id, { sheetFile: ref, sheetPage: page });
        s.addComment('drawings', rec.id, old ? `Replaced the sheet file with ${file.name}` : `Added the sheet file ${file.name}`, 'event');
        if (old && old.id !== ref.id && !fileInUse(s.data, old.id, rec.id)) {
          void deleteFile(old.id);
          // The viewer lets go of the old file a moment after it switches to the new one.
          window.setTimeout(() => forgetSheetFile(old.id), 1500);
        }
      } catch {
        if (alive.current) {
          setProblem(
            TEAM_MODE
              ? `${file.name} couldn't be uploaded. Check your connection and try again.`
              : `${file.name} couldn't be saved in this browser. It may be out of storage space: free some up, or export a backup from Settings and remove files you no longer need.`,
          );
        }
      } finally {
        working('');
      }
    },
    [working],
  );

  const take = useCallback(
    (list: ArrayLike<File> | null | undefined) => {
      const files = list ? Array.from(list) : [];
      const file = files[0];
      if (!file || busyRef.current || askingRef.current) return;
      if (files.length > 1) {
        setProblem('One drawing takes one file. To add several sheets at once, go to the drawing log and choose Upload drawings.');
        return;
      }
      const kind = isSheetType(file) ? sheetKindOf(file.type, file.name) : null;
      if (!kind) {
        setProblem(`${file.name} isn't a PDF, PNG or JPEG, so it can't be shown as a drawing sheet.`);
        return;
      }
      if (file.size > MAX_SHEET_BYTES) {
        setProblem(`${file.name} is ${fmtBytes(file.size)}. A file can be 50 MB at most: save the PDF at a smaller size, or split the set into smaller files.`);
        return;
      }
      if (file.size === 0) {
        setProblem(`${file.name} is empty.`);
        return;
      }
      void (async () => {
        working('Checking the file…');
        let opened: SheetFile;
        try {
          opened = await openSheetBlob(file, kind);
        } catch (e) {
          working('');
          if (alive.current) setProblem(`${file.name}: ${sheetErrorText(e)}`);
          return;
        }
        if (!alive.current) {
          opened.destroy();
          return;
        }
        if (opened.pageCount > 1) {
          const sheetNumber = String(recordRef.current.sheetNumber ?? '');
          let guess = 0;
          if (sheetNumber) {
            working(`Looking for sheet ${sheetNumber} in the file…`);
            guess = await findSheetPage(opened, sheetNumber).catch(() => 0);
          }
          working('');
          if (!alive.current) {
            opened.destroy();
            return;
          }
          setAsking({ file, opened, page: guess || 1, found: guess > 0 });
          return;
        }
        opened.destroy();
        await save(file, 1);
      })();
    },
    [save, working],
  );

  const choose = useCallback(() => input.current?.click(), []);
  const clearProblem = useCallback(() => setProblem(''), []);
  const cancelAsking = useCallback(() => {
    askingRef.current?.opened.destroy();
    setAsking(null);
  }, []);
  const confirmAsking = () => {
    const a = askingRef.current;
    if (!a) return;
    const page = Math.min(Math.max(1, Math.round(a.page) || 1), a.opened.pageCount);
    a.opened.destroy();
    setAsking(null);
    void save(a.file, page);
  };

  const sheetNumber = String(record.sheetNumber ?? '');
  const pageCount = asking?.opened.pageCount ?? 1;
  const pageOk = !!asking && Number.isInteger(asking.page) && asking.page >= 1 && asking.page <= pageCount;

  const ui = (
    <>
      <input
        ref={input}
        type="file"
        accept={SHEET_ACCEPT}
        className="hidden"
        aria-label="Sheet file"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          take(files);
        }}
      />
      <Modal
        open={!!asking}
        onClose={cancelAsking}
        title="Which page is this sheet?"
        footer={
          <>
            <Button onClick={cancelAsking}>Cancel</Button>
            <Button variant="primary" onClick={confirmAsking} disabled={!pageOk}>
              {pageOk ? `Use page ${asking!.page}` : 'Use this page'}
            </Button>
          </>
        }
      >
        {asking && (
          <div className="flex flex-col gap-4">
            <p className="text-[15px]">
              <span className="font-semibold break-words">{asking.file.name}</span> has {pageCount} pages.{' '}
              {asking.found ? `Page ${asking.page} looks like sheet ${sheetNumber}.` : `Choose the page that shows ${sheetNumber ? `sheet ${sheetNumber}` : 'this sheet'}.`} Only that page is shown for this drawing.
            </p>
            <div className="flex flex-wrap items-start gap-4">
              <div>
                <label className="label" htmlFor="sheet-page-number">
                  Page
                </label>
                <input
                  id="sheet-page-number"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={pageCount}
                  className="input w-24"
                  value={Number.isFinite(asking.page) ? asking.page : ''}
                  aria-invalid={!pageOk}
                  onChange={(e) => {
                    const page = e.target.value === '' ? NaN : Number(e.target.value);
                    setAsking((a) => (a ? { ...a, page, found: false } : a));
                  }}
                />
                <div className="mt-1 text-[13px] text-muted">of {pageCount}</div>
              </div>
              {pageOk && <PagePreview opened={asking.opened} page={asking.page} />}
            </div>
            <p className="text-[13.5px] text-ink-2">To add every page as its own drawing, go to the drawing log and choose Upload drawings.</p>
          </div>
        )}
      </Modal>
      <Modal
        open={!!problem}
        onClose={clearProblem}
        title="This file can't be used"
        footer={
          <Button variant="primary" onClick={clearProblem}>
            OK
          </Button>
        }
      >
        <p className="text-[15px] break-words">{problem}</p>
      </Modal>
    </>
  );

  return { choose, take, busy, ui };
}
