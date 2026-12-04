import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, CircleCheck, FileText, LoaderCircle, Plus, TriangleAlert, Upload, X } from 'lucide-react';
import type { AttachmentRef, Project, ToolRecord } from '../../lib/types';
import { useStore } from '../../lib/store';
import { TEAM_MODE } from '../../lib/backend';
import { deleteFile, putFile } from '../../lib/attachments';
import { fmtBytes, plural, todayISO, uid } from '../../lib/format';
import { getTool } from '../../lib/tools';
import { readMarkups } from '../../lib/markup';
import { Button, Modal, ProgressBar, cx } from '../ui';
import type { SheetRead } from './readSheets';
import { fileInUse, isSheetType, MAX_SHEET_BYTES, SHEET_ACCEPT, sheetFileOf } from './sheetFile';
import { guessDiscipline, looseSheetKey, sheetKey } from './sheetNames';
import './viewer.css';

/**
 * "Upload drawings" on the drawing log: pick or drop any number of PDFs (or pictures), check
 * what each sheet will be called, then save them all. A PDF with several pages becomes one
 * drawing per page, all showing the same uploaded file.
 *
 * The PDF reader is large, so it is only fetched once there is a file to read.
 */

type FileState = 'waiting' | 'reading' | 'read' | 'unreadable' | 'uploading' | 'saved' | 'failed';

interface Picked {
  key: string;
  file: File;
  state: FileState;
  pagesRead: number;
  pageCount: number;
  /** Why it couldn't be read or uploaded. */
  message: string;
}

/**
 * What happens to a sheet: a new drawing; the PDF for a drawing already in the log (attach, or
 * replace when that drawing already has one); a new revision of a drawing in the log, which
 * then becomes Superseded; or nothing.
 */
type Action = 'new' | 'skip' | `attach:${string}` | `revise:${string}`;

/** The fields of a row as they were read from the file, before anybody changed them. */
interface Read {
  title: string;
  discipline: string;
  revision: string;
}

interface Row {
  key: string;
  fileKey: string;
  page: number;
  sheetNumber: string;
  title: string;
  discipline: string;
  revision: string;
  read: Read;
  /** Fields the person typed or picked themselves: they are left alone when the action changes. */
  touched: Partial<Record<keyof Read, true>>;
  /** False when no sheet number could be read and one was made up from the file name. */
  sure: boolean;
  action: Action;
  /** The person chose the action themselves, so it is left alone when the sheet number changes. */
  chosen: boolean;
  saved: boolean;
}

const FALLBACK_DISCIPLINES = ['General', 'Civil', 'Architectural', 'Structural', 'Mechanical', 'Electrical', 'Plumbing', 'Fire Protection', 'Landscape'];

const targetOf = (a: Action) => (a.startsWith('attach:') || a.startsWith('revise:') ? a.slice(7) : '');
const modeOf = (a: Action): 'new' | 'skip' | 'attach' | 'revise' => (a.startsWith('attach:') ? 'attach' : a.startsWith('revise:') ? 'revise' : a === 'skip' ? 'skip' : 'new');
const str = (v: unknown) => (v == null ? '' : String(v));
const revText = (v: unknown) => str(v).trim() || '—';
const sameRev = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/** The revision after this one: 2 after 1, C after B. Empty when there is no telling. */
function nextRevision(rev: string): string {
  const t = rev.trim();
  if (/^\d{1,4}$/.test(t)) return String(Number(t) + 1);
  if (/^[A-Ya-y]$/.test(t)) return String.fromCharCode(t.toUpperCase().charCodeAt(0) + 1);
  return '';
}

/**
 * What a sheet whose number is already in the log does by default. A drawing that is listed but
 * has no PDF yet gets this one. A sheet that already has its PDF is never overwritten: this one
 * comes in as its next revision, and the drawing that was current stays in the log as Superseded,
 * with its own PDF and markups. Superseded and void drawings are offered in the list but never assumed.
 */
function defaultAction(list: ToolRecord[] | undefined, taken?: Set<string>): Action {
  if (!list?.length) return 'new';
  const current = list.filter((r) => r.status === 'Current');
  const pool = (current.length ? current : list).filter((r) => !taken?.has(r.id));
  const empty = pool.find((r) => !sheetFileOf(r));
  if (empty) return `attach:${empty.id}`;
  const live = pool.find((r) => r.status === 'Current');
  return live ? `revise:${live.id}` : 'new';
}

/** A row set to an action, with the fields nobody has touched filled to suit it. */
function settle(r: Row, action: Action, target: ToolRecord | undefined): Row {
  const mode = modeOf(action);
  const next: Row = { ...r, action };
  if (!r.touched.revision) {
    next.revision = r.read.revision || (target && mode === 'revise' ? nextRevision(str(target.revision)) : target && mode === 'attach' ? str(target.revision) : '');
  }
  // A new revision keeps the name and discipline the log already uses for that sheet.
  if (!r.touched.title) next.title = mode === 'revise' && target && str(target.title).trim() ? str(target.title) : r.read.title;
  if (!r.touched.discipline) next.discipline = mode === 'revise' && target && str(target.discipline) ? str(target.discipline) : r.read.discipline;
  return next;
}

function label(r: ToolRecord): string {
  const status = r.status && r.status !== 'Current' ? ` (${String(r.status).toLowerCase()})` : '';
  return `${str(r.sheetNumber)} rev ${revText(r.revision)}${status}`;
}

const markupCount = (r: ToolRecord) => readMarkups(r.markups).length;

/**
 * For a one-sheet file whose name didn't give a number the log knows: does the name start with
 * one of the log's own sheet numbers, written with a space ("E1 01 Lighting.pdf" for sheet E1 01)?
 */
function fromLogNumber(fileName: string, lookup: (sheetNumber: string) => ToolRecord[]): Partial<SheetRead> {
  const tokens = fileName
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
    .split(/[\s_]+/)
    .filter(Boolean);
  for (let k = Math.min(3, tokens.length - 1); k >= 2; k--) {
    const found = lookup(tokens.slice(0, k).join(' '))[0];
    if (!found) continue;
    const sheetNumber = String(found.sheetNumber ?? '');
    const title = tokens
      .slice(k)
      .join(' ')
      .replace(/^[\s\-–—:.,]+/, '')
      .trim();
    return { sheetNumber, title: title || String(found.title ?? ''), discipline: guessDiscipline(sheetNumber) || String(found.discipline ?? '') || 'General', sure: true };
  }
  return {};
}

export default function DrawingsUpload({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [incoming, setIncoming] = useState<File[]>([]);
  const openRef = useRef(open);
  openRef.current = open;

  // Files dragged anywhere over the drawing log land in the upload.
  useEffect(() => {
    let depth = 0;
    const withFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const onOver = (e: DragEvent) => {
      if (!withFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!withFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      // Another dialog is up (not ours): leave it be. A panel beside the page (the assistant) is not in the way.
      if (!files.length || (!openRef.current && document.querySelector('[aria-modal="true"]'))) return;
      setIncoming(files);
      setOpen(true);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const taken = useCallback(() => setIncoming([]), []);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <Button icon={<Upload size={16} />} onClick={() => setOpen(true)}>
        Upload drawings
      </Button>
      {dragging &&
        !open &&
        createPortal(
          <div className="pointer-events-none fixed inset-0 z-[55] grid place-items-center bg-black/45 p-6">
            <div className="flex max-w-md flex-col items-center rounded-xl border-2 border-dashed border-brand bg-surface px-8 py-10 text-center shadow-2xl">
              <div className="mb-3 grid size-14 place-items-center rounded-full bg-brand-soft text-brand">
                <Upload size={26} />
              </div>
              <div className="font-display text-[22px] font-bold">Drop to upload drawings</div>
              <p className="mt-1 text-[14.5px] text-ink-2">You can check every sheet number and title before anything is saved.</p>
            </div>
          </div>,
          document.body,
        )}
      {open && <UploadDialog project={project} incoming={incoming} onTaken={taken} onClose={close} dragging={dragging} />}
    </>
  );
}

function UploadDialog({ project, incoming, onTaken, onClose, dragging }: { project: Project; incoming: File[]; onTaken: () => void; onClose: () => void; dragging: boolean }) {
  const store = useStore();
  const storeRef = useRef(store);
  storeRef.current = store;
  const disciplines = useMemo(() => getTool('drawings')?.fields.find((f) => f.key === 'discipline')?.options ?? FALLBACK_DISCIPLINES, []);

  const [picked, setPicked] = useState<Picked[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [setName, setSetName] = useState('Issued for Construction');
  const [issueDate, setIssueDate] = useState(todayISO);
  const [stage, setStage] = useState<'collect' | 'saving' | 'done'>('collect');
  const [progress, setProgress] = useState({ name: '', index: 0, count: 0, bytesDone: 0, bytesTotal: 1 });
  const [result, setResult] = useState({ created: 0, revised: 0, attached: 0 });
  const [leaving, setLeaving] = useState(false);
  const [showProblems, setShowProblems] = useState(false);

  const input = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const queue = useRef<Picked[]>([]);
  const reading = useRef(false);
  const removed = useRef(new Set<string>());
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const stageRef = useRef(stage);
  stageRef.current = stage;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * Drawings already in this project's log with a given sheet number. A-101 matches A101 and a-101;
   * failing that, A1.01 matches "A1 01" (logs and title blocks don't always write a number the same way).
   */
  const existing = useMemo(() => {
    const exact = new Map<string, ToolRecord[]>();
    const loose = new Map<string, ToolRecord[]>();
    const add = (map: Map<string, ToolRecord[]>, k: string, r: ToolRecord) => {
      if (!k) return;
      const list = map.get(k);
      if (list) list.push(r);
      else map.set(k, [r]);
    };
    for (const r of store.data.records.drawings ?? []) {
      if (r.projectId !== project.id) continue;
      add(exact, sheetKey(r.sheetNumber), r);
      add(loose, looseSheetKey(r.sheetNumber), r);
    }
    return (sheetNumber: string): ToolRecord[] => exact.get(sheetKey(sheetNumber)) ?? loose.get(looseSheetKey(sheetNumber)) ?? [];
  }, [store.data.records.drawings, project.id]);
  const existingRef = useRef(existing);
  existingRef.current = existing;
  const find = useMemo(() => {
    const byId = new Map((store.data.records.drawings ?? []).map((r) => [r.id, r]));
    return (id: string) => (id ? byId.get(id) : undefined);
  }, [store.data.records.drawings]);
  const findRef = useRef(find);
  findRef.current = find;

  const patchPicked = useCallback((key: string, patch: Partial<Picked>) => {
    if (alive.current) setPicked((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  }, []);

  const pump = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    try {
      const { readDrawingFile } = await import('./readSheets');
      while (queue.current.length && alive.current) {
        const p = queue.current.shift()!;
        if (removed.current.has(p.key)) continue;
        patchPicked(p.key, { state: 'reading' });
        try {
          const read = await readDrawingFile(p.file, (done, total) => patchPicked(p.key, { pagesRead: done, pageCount: total }));
          if (!alive.current || removed.current.has(p.key)) continue;
          patchPicked(p.key, { state: 'read', pageCount: read.pageCount, pagesRead: read.pageCount });
          // A sheet whose number is already in the log, and not already claimed by this upload, gets its PDF attached there.
          const claimed = new Set(rowsRef.current.map((r) => targetOf(r.action)).filter(Boolean));
          const fresh = read.sheets.map((s: SheetRead): Row => {
            if (read.pageCount === 1 && !(s.sure && existingRef.current(s.sheetNumber).length)) s = { ...s, ...fromLogNumber(p.file.name, existingRef.current) };
            const action = s.sure ? defaultAction(existingRef.current(s.sheetNumber), claimed) : 'new';
            const target = targetOf(action);
            if (target) claimed.add(target);
            const row: Row = {
              key: uid('s'),
              fileKey: p.key,
              page: s.page,
              sheetNumber: s.sheetNumber,
              title: s.title,
              discipline: s.discipline,
              revision: s.revision,
              read: { title: s.title, discipline: s.discipline, revision: s.revision },
              touched: {},
              sure: s.sure,
              action,
              chosen: false,
              saved: false,
            };
            return settle(row, action, findRef.current(target));
          });
          rowsRef.current = [...rowsRef.current, ...fresh];
          setRows((list) => [...list, ...fresh]);
        } catch (e) {
          patchPicked(p.key, { state: 'unreadable', message: e instanceof Error && e.name === 'SheetError' ? e.message : "This file couldn't be read." });
        }
      }
    } catch {
      // The reader itself couldn't be fetched.
      const waiting = queue.current.splice(0);
      for (const p of waiting) patchPicked(p.key, { state: 'unreadable', message: "The PDF reader couldn't be loaded. Check your connection, then add the file again." });
    } finally {
      reading.current = false;
    }
  }, [patchPicked]);

  const addFiles = useCallback(
    (list: ArrayLike<File> | null | undefined) => {
      if (stageRef.current !== 'collect') return;
      const fresh: Picked[] = [];
      for (const file of list ? Array.from(list) : []) {
        const same = (p: Picked) => p.file.name === file.name && p.file.size === file.size && p.file.lastModified === file.lastModified;
        if (pickedRef.current.some(same) || fresh.some(same)) continue;
        const p: Picked = { key: uid('u'), file, state: 'waiting', pagesRead: 0, pageCount: 0, message: '' };
        if (!isSheetType(file)) {
          p.state = 'unreadable';
          p.message = "Not a PDF, PNG or JPEG, so it can't be added as a drawing.";
        } else if (file.size > MAX_SHEET_BYTES) {
          p.state = 'unreadable';
          p.message = `${fmtBytes(file.size)} is over the 50 MB limit. Save the PDF at a smaller size, or split the set into smaller files.`;
        } else if (file.size === 0) {
          p.state = 'unreadable';
          p.message = 'The file is empty.';
        }
        fresh.push(p);
      }
      if (!fresh.length) return;
      pickedRef.current = [...pickedRef.current, ...fresh];
      setPicked((prev) => [...prev, ...fresh]);
      queue.current.push(...fresh.filter((p) => p.state === 'waiting'));
      void pump();
    },
    [pump],
  );

  useEffect(() => {
    if (!incoming.length) return;
    addFiles(incoming);
    onTaken();
  }, [incoming, addFiles, onTaken]);

  const removeFile = (key: string) => {
    removed.current.add(key);
    setPicked((list) => list.filter((p) => p.key !== key));
    setRows((list) => list.filter((r) => r.fileKey !== key));
  };

  /** A field typed or picked in the review list. */
  const editField = (key: string, field: 'title' | 'discipline' | 'revision', value: string) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, [field]: value, touched: { ...r.touched, [field]: true } } : r)));

  const chooseAction = (key: string, action: Action) => setRows((list) => list.map((r) => (r.key === key ? settle({ ...r, chosen: true }, action, find(targetOf(action))) : r)));

  const editNumber = (key: string, sheetNumber: string) => {
    setRows((list) =>
      list.map((r) => {
        if (r.key !== key || sheetNumber === r.sheetNumber) return r;
        // The discipline follows the sheet number until the person picks one themselves.
        const next: Row = { ...r, sheetNumber, sure: true, read: { ...r.read, discipline: guessDiscipline(sheetNumber) || r.read.discipline } };
        const options = existing(sheetNumber);
        let action = r.action;
        if (!r.chosen || (targetOf(r.action) && !options.some((o) => o.id === targetOf(r.action)))) {
          const taken = new Set(list.filter((x) => x.key !== key).map((x) => targetOf(x.action)).filter(Boolean));
          const match = defaultAction(options, taken);
          action = match !== 'new' ? match : r.action === 'skip' ? 'skip' : 'new';
          next.chosen = false;
        }
        return settle(next, action, find(targetOf(action)));
      }),
    );
  };

  /* ---------- what is wrong, and what will happen ---------- */

  const { problems, hints, counts } = useMemo(() => {
    const problems = new Map<string, string>();
    const hints = new Map<string, string>();
    const counts = { create: 0, revise: 0, attach: 0, skip: 0 };
    const newKeys = new Map<string, number>();
    const targets = new Map<string, number>();
    for (const r of rows) {
      if (r.action === 'new') newKeys.set(sheetKey(r.sheetNumber), (newKeys.get(sheetKey(r.sheetNumber)) ?? 0) + 1);
      const t = targetOf(r.action);
      if (t) targets.set(t, (targets.get(t) ?? 0) + 1);
    }
    for (const r of rows) {
      if (r.action === 'skip') {
        counts.skip++;
        continue;
      }
      const t = targetOf(r.action);
      const target = find(t);
      if (t && target) {
        const mode = modeOf(r.action);
        const num = str(target.sheetNumber);
        const marks = markupCount(target);
        const rev = r.revision.trim();
        const oldRev = str(target.revision).trim();
        if (mode === 'revise') counts.revise++;
        else counts.attach++;
        if ((targets.get(t) ?? 0) > 1) problems.set(r.key, `Two sheets in this upload are set to go on ${num}. Change one of them.`);
        else if (mode === 'revise' && !rev) problems.set(r.key, 'Enter the revision of this new sheet.');
        else if (mode === 'revise' && sameRev(rev, oldRev)) problems.set(r.key, `${num} is already at rev ${oldRev}. Enter the new revision, or choose what to do with this sheet.`);
        else if (mode === 'revise' && !r.title.trim()) problems.set(r.key, 'Enter a title.');
        if (mode === 'revise') {
          hints.set(r.key, `Adds rev ${rev || '—'} as the current ${num}. Rev ${revText(oldRev)} stays in the log marked Superseded, with its PDF${marks ? ` and its ${plural(marks, 'markup')}` : ''}.`);
        } else if (sheetFileOf(target)) {
          const revNote = rev && !sameRev(rev, oldRev) ? ` The drawing becomes rev ${rev}.` : '';
          hints.set(
            r.key,
            `The PDF now on ${num} rev ${revText(oldRev)} is swapped for this one and deleted.${
              marks === 1
                ? ' Its markup stays on the drawing and is scaled to the new sheet if that is a different size: check it afterwards.'
                : marks
                  ? ` Its ${marks} markups stay on the drawing and are scaled to the new sheet if that is a different size: check them afterwards.`
                  : ''
            }${revNote} To keep the old PDF, choose New revision instead.`,
          );
        } else if (rev && !sameRev(rev, oldRev)) {
          hints.set(r.key, `${num} is in the log as rev ${revText(oldRev)}. It becomes rev ${rev}.`);
        }
        continue;
      }
      counts.create++;
      const k = sheetKey(r.sheetNumber);
      if (!r.sheetNumber.trim()) problems.set(r.key, 'Enter a sheet number.');
      else if (!r.title.trim()) problems.set(r.key, 'Enter a title.');
      else if ((newKeys.get(k) ?? 0) > 1) problems.set(r.key, `Two sheets in this upload are numbered ${r.sheetNumber.trim()}. Change one, or skip it.`);
      else if (!r.sure) hints.set(r.key, "No sheet number could be read on this page, so this one comes from the file name. Check it's right.");
      else if (existing(r.sheetNumber).length) hints.set(r.key, `${r.sheetNumber.trim()} is already in the drawing log. This adds a second drawing with that number.`);
    }
    return { problems, hints, counts };
  }, [rows, existing, find]);

  const stillReading = picked.some((p) => p.state === 'waiting' || p.state === 'reading');
  const toSave = counts.create + counts.revise + counts.attach;
  const canSave = stage === 'collect' && !stillReading && toSave > 0;

  /* ---------- saving ---------- */

  const save = async (retry: boolean) => {
    if (!retry && problems.size) {
      setShowProblems(true);
      const first = rowsRef.current.find((r) => problems.has(r.key));
      if (first) document.getElementById(`upload-row-${first.key}`)?.scrollIntoView({ block: 'center' });
      return;
    }
    setStage('saving');
    stageRef.current = 'saving';
    const pending = (p: Picked) => rowsRef.current.some((r) => r.fileKey === p.key && r.action !== 'skip' && !r.saved);
    const files = pickedRef.current.filter((p) => (retry ? p.state === 'failed' : p.state === 'read') && pending(p));
    const bytesTotal = Math.max(1, files.reduce((n, p) => n + p.file.size, 0));
    let bytesDone = 0;
    const tally = { ...(retry ? result : { created: 0, revised: 0, attached: 0 }) };
    const replaced = new Set<string>();
    const set = setName.trim();

    for (let i = 0; i < files.length; i++) {
      const p = files[i]!;
      if (!alive.current) return;
      setProgress({ name: p.file.name, index: i + 1, count: files.length, bytesDone, bytesTotal });
      patchPicked(p.key, { state: 'uploading', message: '' });
      let ref: AttachmentRef;
      try {
        ref = await putFile(p.file);
      } catch {
        bytesDone += p.file.size;
        patchPicked(p.key, {
          state: 'failed',
          message: TEAM_MODE ? "Couldn't be uploaded. Check your connection and try again." : "Couldn't be saved in this browser, which may be out of storage space.",
        });
        continue;
      }
      bytesDone += p.file.size;
      const s = storeRef.current;
      const done: string[] = [];
      for (const row of rowsRef.current) {
        if (row.fileKey !== p.key || row.action === 'skip' || row.saved) continue;
        const target = targetOf(row.action) ? (s.data.records.drawings ?? []).find((r) => r.id === targetOf(row.action)) : undefined;
        const rev = row.revision.trim();
        if (target && modeOf(row.action) === 'revise') {
          // The new revision becomes the current sheet; the one it replaces stays in the log, PDF, markups and all.
          s.createRecord('drawings', project.id, {
            sheetNumber: str(target.sheetNumber) || row.sheetNumber.trim(),
            title: row.title.trim() || str(target.title),
            discipline: row.discipline || str(target.discipline),
            revision: rev,
            status: 'Current',
            setName: set || str(target.setName),
            issueDate,
            notes: '',
            sheetFile: ref,
            sheetPage: row.page,
          });
          if (target.status === 'Current') s.updateRecord('drawings', target.id, { status: 'Superseded' });
          s.addComment('drawings', target.id, `Superseded by rev ${rev} (${p.file.name})`, 'event');
          tally.revised++;
        } else if (target) {
          const old = sheetFileOf(target);
          const patch: Record<string, unknown> = { sheetFile: ref, sheetPage: row.page };
          // The set and date fill gaps on a drawing that is already logged; they never overwrite what it says.
          if (!target.setName && set) patch.setName = set;
          if (!target.issueDate && issueDate) patch.issueDate = issueDate;
          const revChanged = !!rev && !sameRev(rev, str(target.revision));
          if (revChanged) patch.revision = rev;
          s.updateRecord('drawings', target.id, patch);
          s.addComment('drawings', target.id, `${old ? `Replaced the sheet file with ${p.file.name}` : `Added the sheet file ${p.file.name}`}${revChanged ? `, now rev ${rev}` : ''}`, 'event');
          // The person chose to replace it, and was told the old PDF goes.
          if (old && old.id !== ref.id) replaced.add(old.id);
          tally.attached++;
        } else {
          // (Also where a sheet lands if the drawing it was going on has been deleted meanwhile.)
          s.createRecord('drawings', project.id, {
            sheetNumber: row.sheetNumber.trim(),
            title: row.title.trim() || row.sheetNumber.trim(),
            discipline: row.discipline,
            revision: rev || '0',
            status: 'Current',
            setName: set,
            issueDate,
            notes: '',
            sheetFile: ref,
            sheetPage: row.page,
          });
          tally.created++;
        }
        done.push(row.key);
      }
      rowsRef.current = rowsRef.current.map((r) => (done.includes(r.key) ? { ...r, saved: true } : r));
      if (alive.current) setRows(rowsRef.current);
      patchPicked(p.key, { state: 'saved' });
      // Let the screen catch up between files.
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }

    // PDFs that were replaced and that no drawing shows any more.
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    for (const id of replaced) if (!fileInUse(storeRef.current.data, id)) void deleteFile(id);
    if (!alive.current) return;
    setResult(tally);
    setStage('done');
    stageRef.current = 'done';
  };

  /* ---------- closing ---------- */

  const requestClose = useCallback(() => {
    if (stageRef.current === 'saving') return;
    if (stageRef.current === 'collect' && rowsRef.current.length) setLeaving(true);
    else onClose();
  }, [onClose]);

  const failed = picked.filter((p) => p.state === 'failed');
  const unreadable = picked.filter((p) => p.state === 'unreadable');

  const fileStatus = (p: Picked) => {
    const size = fmtBytes(p.file.size);
    switch (p.state) {
      case 'waiting':
        return <span className="text-muted">{size} · waiting to be read</span>;
      case 'reading':
        return (
          <span className="inline-flex items-center gap-1.5 text-ink-2" role="status">
            <LoaderCircle size={14} className="animate-spin" /> {p.pageCount > 1 ? `Reading page ${Math.min(p.pagesRead + 1, p.pageCount)} of ${p.pageCount}…` : 'Reading…'}
          </span>
        );
      case 'read':
        return (
          <span className="text-muted">
            {size} · {plural(p.pageCount, 'sheet')}
          </span>
        );
      case 'uploading':
        return (
          <span className="inline-flex items-center gap-1.5 text-ink-2">
            <LoaderCircle size={14} className="animate-spin" /> Uploading…
          </span>
        );
      case 'saved':
        return (
          <span className="inline-flex items-center gap-1.5 font-semibold text-ok">
            <CircleCheck size={15} /> Saved
          </span>
        );
      default:
        return (
          <span className="inline-flex items-start gap-1.5 font-semibold text-danger">
            <CircleAlert size={15} className="mt-0.5 shrink-0" /> {p.message}
          </span>
        );
    }
  };

  const footer =
    stage === 'collect' ? (
      leaving ? (
        <>
          <span className="mr-auto self-center text-[14px] font-semibold text-ink">Close without saving these {plural(rows.length, 'sheet')}?</span>
          <Button onClick={() => setLeaving(false)}>Keep going</Button>
          <Button variant="danger" onClick={onClose}>
            Discard
          </Button>
        </>
      ) : (
        <>
          {rows.length > 0 && (
            <span className="mr-auto self-center text-[13.5px] text-ink-2" data-upload-summary>
              {[
                counts.create ? `${plural(counts.create, 'new drawing')}` : '',
                counts.revise ? `${plural(counts.revise, 'new revision')}` : '',
                counts.attach ? `${plural(counts.attach, 'PDF')} for drawings already in the log` : '',
                counts.skip ? `${counts.skip} skipped` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          <Button onClick={requestClose}>Cancel</Button>
          <Button variant="primary" disabled={!canSave} onClick={() => void save(false)}>
            {stillReading ? 'Reading files…' : toSave ? `Save ${plural(toSave, 'sheet')}` : 'Save'}
          </Button>
        </>
      )
    ) : stage === 'saving' ? (
      <span className="mr-auto self-center text-[13.5px] text-ink-2">Keep this window open until the upload finishes.</span>
    ) : (
      <>
        {failed.length > 0 && <Button onClick={() => void save(true)}>Try the failed {failed.length === 1 ? 'file' : 'files'} again</Button>}
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </>
    );

  return (
    <Modal open onClose={requestClose} title="Upload drawings" wide footer={footer}>
      <input
        ref={input}
        type="file"
        multiple
        accept={SHEET_ACCEPT}
        className="hidden"
        aria-label="Drawing files"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          addFiles(files);
        }}
      />

      {stage === 'collect' && picked.length === 0 && (
        <div className={cx('flex flex-col items-center rounded-lg border-2 border-dashed px-5 py-10 text-center transition-colors', dragging ? 'border-brand bg-brand-soft' : 'border-line-strong bg-surface-2')}>
          <div className="mb-3 grid size-14 place-items-center rounded-full bg-brand-soft text-brand">
            <Upload size={26} />
          </div>
          <div className="font-display text-[21px] font-bold">{dragging ? 'Drop the files to add them' : 'Drop drawing PDFs here'}</div>
          <p className="mt-1 max-w-lg text-[14.5px] text-ink-2">
            One PDF per sheet, or a whole set in one PDF: every page becomes its own drawing. Sheet numbers and titles are read from the title block or the file name, and you can correct them before anything is saved. PNG and JPEG pictures work too.
          </p>
          <div className="mt-4">
            <Button variant="primary" icon={<Plus size={16} />} onClick={() => input.current?.click()}>
              Choose files
            </Button>
          </div>
          <p className="mt-3 text-[13px] text-muted">A file can be 50 MB at most.</p>
        </div>
      )}

      {stage === 'collect' && picked.length > 0 && (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_180px_auto] sm:items-end">
            <div>
              <label className="label" htmlFor="upload-set-name">
                Drawing set
              </label>
              <input id="upload-set-name" className="input" value={setName} onChange={(e) => setSetName(e.target.value)} placeholder="Issued for Construction" />
            </div>
            <div>
              <label className="label" htmlFor="upload-issue-date">
                Issue date
              </label>
              <input id="upload-issue-date" type="date" className="input" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
            </div>
            <Button icon={<Plus size={16} />} onClick={() => input.current?.click()}>
              Add more files
            </Button>
          </div>
          <p className="-mt-2 text-[13px] text-muted">The set and date go on every new drawing in this upload. A drawing already in the log keeps its own, unless it has none.</p>

          {picked.map((p) => {
            const mine = rows.filter((r) => r.fileKey === p.key);
            return (
              <section key={p.key} className="rounded-lg border border-line" aria-label={p.file.name}>
                <header className="flex items-start gap-2.5 border-b border-line bg-surface-2 px-3 py-2">
                  <FileText size={18} className="mt-0.5 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-semibold break-words">{p.file.name}</div>
                    <div className="text-[13px]">{fileStatus(p)}</div>
                    {p.state === 'reading' && p.pageCount > 1 && <ProgressBar className="mt-1.5 max-w-xs" value={(p.pagesRead / p.pageCount) * 100} />}
                  </div>
                  <button type="button" className="focus-ring rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label={`Remove ${p.file.name}`} title="Remove this file" onClick={() => removeFile(p.key)}>
                    <X size={17} />
                  </button>
                </header>
                {mine.length > 0 && (
                  <div className="flex flex-col divide-y divide-line">
                    <div className="gw-upload-row gw-upload-head px-3 py-1.5 text-[12.5px] font-semibold text-muted" aria-hidden>
                      <span className="[grid-area:page]">Page</span>
                      <span className="[grid-area:num]">Sheet number</span>
                      <span className="[grid-area:rev]">Rev</span>
                      <span className="[grid-area:title]">Title</span>
                      <span className="[grid-area:disc]">Discipline</span>
                      <span className="[grid-area:act]">What will happen</span>
                    </div>
                    {mine.map((r) => {
                      const target = targetOf(r.action);
                      const mode = modeOf(r.action);
                      const options = existing(r.sheetNumber);
                      const goesOn = target ? options.find((o) => o.id === target) : undefined;
                      // Attaching or replacing a PDF leaves the drawing's name as the log has it.
                      const attached = mode === 'attach' ? goesOn : undefined;
                      const problem = showProblems ? problems.get(r.key) : undefined;
                      const hint = hints.get(r.key);
                      const replacing = !!attached && !!sheetFileOf(attached);
                      const skipped = r.action === 'skip';
                      const where = `page ${r.page} of ${p.file.name}`;
                      const caption = 'mb-0.5 block text-[12px] font-semibold text-muted md:hidden';
                      return (
                        <div key={r.key} id={`upload-row-${r.key}`} className={cx('px-3 py-2.5', skipped && 'opacity-60')} data-upload-row>
                          <div className="gw-upload-row">
                            <div className="text-[13px] font-semibold text-ink-2 tnum [grid-area:page]">
                              <span className="md:hidden">Page </span>
                              {r.page}
                            </div>
                            <div className="min-w-0 [grid-area:num]">
                              <span className={caption} aria-hidden>
                                Sheet number
                              </span>
                              <input
                                className="input input-sm font-semibold tnum disabled:bg-surface-2 disabled:text-muted"
                                aria-label={`Sheet number, ${where}`}
                                aria-invalid={!!problem && !target}
                                value={r.sheetNumber}
                                disabled={skipped}
                                onChange={(e) => editNumber(r.key, e.target.value)}
                              />
                            </div>
                            <div className="min-w-0 [grid-area:rev]">
                              <span className={caption} aria-hidden>
                                Rev
                              </span>
                              <input
                                className="input input-sm tnum disabled:bg-surface-2 disabled:text-muted"
                                aria-label={`Revision, ${where}`}
                                aria-invalid={!!problem && mode === 'revise' && (!r.revision.trim() || (!!goesOn && sameRev(r.revision, str(goesOn.revision))))}
                                value={r.revision}
                                placeholder={mode === 'new' ? '0' : undefined}
                                disabled={skipped}
                                onChange={(e) => editField(r.key, 'revision', e.target.value)}
                              />
                            </div>
                            <div className="min-w-0 [grid-area:title]">
                              <span className={caption} aria-hidden>
                                Title
                              </span>
                              <input
                                className="input input-sm disabled:bg-surface-2 disabled:text-ink-2"
                                aria-label={`Title, ${where}`}
                                value={attached ? str(attached.title) : r.title}
                                disabled={skipped || !!attached}
                                title={attached ? 'The drawing already in the log keeps its title' : r.title}
                                onChange={(e) => editField(r.key, 'title', e.target.value)}
                              />
                            </div>
                            <div className="min-w-0 [grid-area:disc]">
                              <span className={caption} aria-hidden>
                                Discipline
                              </span>
                              <select className="input input-sm disabled:bg-surface-2 disabled:text-ink-2" aria-label={`Discipline, ${where}`} value={attached ? str(attached.discipline) : r.discipline} disabled={skipped || !!attached} onChange={(e) => editField(r.key, 'discipline', e.target.value)}>
                                {(() => {
                                  const shown = attached ? str(attached.discipline) : r.discipline;
                                  return (shown && !disciplines.includes(shown) ? [shown, ...disciplines] : disciplines).map((d) => <option key={d}>{d}</option>);
                                })()}
                              </select>
                            </div>
                            <div className="min-w-0 [grid-area:act]">
                              <span className={caption} aria-hidden>
                                What will happen
                              </span>
                              <select
                                className={cx('input input-sm', replacing && 'border-hivis')}
                                aria-label={`What will happen, ${where}`}
                                value={r.action}
                                onChange={(e) => chooseAction(r.key, e.target.value as Action)}
                              >
                                <option value="new">Add as a new drawing</option>
                                {options
                                  .filter((o) => o.status === 'Current')
                                  .map((o) => (
                                    <option key={`r${o.id}`} value={`revise:${o.id}`}>
                                      New revision of {str(o.sheetNumber)} (rev {revText(o.revision)} becomes superseded)
                                    </option>
                                  ))}
                                {options.map((o) => (
                                  <option key={`a${o.id}`} value={`attach:${o.id}`}>
                                    {sheetFileOf(o) ? `Replace the PDF on ${label(o)}` : `Attach to ${label(o)}, which has no PDF yet`}
                                  </option>
                                ))}
                                <option value="skip">Skip this sheet</option>
                              </select>
                            </div>
                          </div>
                          {problem && (
                            <p className="mt-1.5 flex items-start gap-1.5 text-[13px] font-semibold text-danger md:pl-12" role="alert">
                              <CircleAlert size={15} className="mt-0.5 shrink-0" /> {problem}
                            </p>
                          )}
                          {!problem && hint && !skipped && (
                            <p className={cx('mt-1.5 flex items-start gap-1.5 text-[13px] md:pl-12', replacing ? 'font-semibold text-ink' : 'text-ink-2')} data-upload-hint>
                              {replacing && <TriangleAlert size={15} className="mt-0.5 shrink-0 text-ink-2" />}
                              <span>{hint}</span>
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
          {showProblems && problems.size > 0 && (
            <p className="flex items-start gap-1.5 text-[14px] font-semibold text-danger" role="alert">
              <CircleAlert size={16} className="mt-0.5 shrink-0" /> {plural(problems.size, 'sheet needs', 'sheets need')} a fix before these can be saved.
            </p>
          )}
        </div>
      )}

      {stage === 'saving' && (
        <div className="flex flex-col gap-3 py-2" role="status">
          <div className="text-[15px] font-semibold">
            Uploading file {progress.index} of {progress.count}
          </div>
          <div className="text-[14px] break-words text-ink-2">{progress.name}</div>
          <div className="relative h-2 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((progress.bytesDone / progress.bytesTotal) * 100)}>
            <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${(progress.bytesDone / progress.bytesTotal) * 100}%` }} />
            <div className="gw-busy-bar absolute inset-y-0 left-0 w-1/4 rounded-full bg-brand/45" />
          </div>
          <ul className="mt-1 flex flex-col gap-1.5">
            {picked
              .filter((p) => p.state !== 'unreadable')
              .map((p) => (
                <li key={p.key} className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13.5px]">
                  <span className="min-w-0 break-words">{p.file.name}</span>
                  <span>{fileStatus(p)}</span>
                </li>
              ))}
          </ul>
        </div>
      )}

      {stage === 'done' && (
        <div className="flex flex-col gap-4 py-1">
          <div className="flex items-start gap-3">
            <div className={cx('grid size-11 shrink-0 place-items-center rounded-full', failed.length ? 'bg-danger-soft text-danger' : 'bg-brand-soft text-brand')}>{failed.length ? <CircleAlert size={22} /> : <CircleCheck size={22} />}</div>
            <div>
              <div className="font-display text-[20px] font-bold" data-upload-result>
                {result.created + result.revised + result.attached === 0
                  ? 'Nothing was saved'
                  : [
                      result.created ? `${plural(result.created, 'drawing')} added` : '',
                      result.revised ? `${plural(result.revised, 'new revision')} added` : '',
                      result.attached ? `${plural(result.attached, 'PDF')} attached to drawings already in the log` : '',
                    ]
                      .filter(Boolean)
                      .join(', ')}
              </div>
              <p className="mt-0.5 text-[14.5px] text-ink-2">{failed.length ? 'Some files could not be uploaded. Everything else is saved.' : 'They are in the drawing log now. Open a sheet to view it and mark it up.'}</p>
            </div>
          </div>
          {failed.length > 0 && (
            <div className="rounded-lg border border-danger/40 bg-danger-soft px-3.5 py-3" role="alert">
              <div className="text-[14px] font-bold text-danger">Not uploaded</div>
              <ul className="mt-1.5 flex flex-col gap-1.5 text-[14px]">
                {failed.map((p) => (
                  <li key={p.key}>
                    <span className="font-semibold break-words">{p.file.name}</span> <span className="text-ink-2">· {p.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {unreadable.length > 0 && (
            <div className="rounded-lg border border-line px-3.5 py-3">
              <div className="text-[14px] font-bold">Left out because they couldn't be read</div>
              <ul className="mt-1.5 flex flex-col gap-1.5 text-[14px]">
                {unreadable.map((p) => (
                  <li key={p.key}>
                    <span className="font-semibold break-words">{p.file.name}</span> <span className="text-ink-2">· {p.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
