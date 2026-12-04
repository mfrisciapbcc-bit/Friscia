import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../lib/store';
import { readMarkups, toStored, type Markup, type SheetSize } from '../../lib/markup';
import type { ID } from '../../lib/types';

/**
 * The markups on one sheet, and the edits made to them in this sitting.
 *
 * Every change is saved through the store one markup at a time, so teammates working on the
 * same sheet keep each other's work. Undo and redo cover what this person did since they
 * opened the sheet.
 *
 * In team mode the shared copy of a drawing arrives whole after every save. When several edits
 * are made quickly, the copy that answers the first save does not yet contain the later ones,
 * and they would blink off the sheet for a moment. So an edit made here stays in force for a
 * few seconds, by which time the shared copy has caught up.
 */
const HOLD_MS = 6000;
const MAX_UNDO = 100;

interface Step {
  undo: () => void;
  redo: () => void;
  /** Steps with the same tag made in quick succession count as one (nudging with the arrow keys). */
  tag?: string;
  at: number;
}

export interface MarkupSession {
  markups: Markup[];
  add: (m: Markup) => void;
  /** Replace a markup (moved, or its note changed). Changes that share a `tag` and follow each other closely undo as one. */
  change: (m: Markup, tag?: string) => void;
  remove: (id: ID) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

/**
 * `sheet` is the size of the sheet showing (null until it has loaded). Markups made on a sheet of
 * another size are scaled onto it, and every markup saved from here is measured on it.
 */
export function useMarkupSession(drawingId: ID, stored: unknown, sheet: SheetSize | null): MarkupSession {
  const store = useStore();
  const storeRef = useRef(store);
  storeRef.current = store;
  const team = !!store.team;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;

  const saved = useMemo(() => readMarkups(stored, sheet), [stored, sheet]);
  const held = useRef(new Map<ID, { m: Markup | null; until: number }>());
  const [tick, setTick] = useState(0);
  const timer = useRef(0);

  const markups = useMemo(() => {
    const now = Date.now();
    for (const [id, h] of held.current) if (h.until <= now) held.current.delete(id);
    if (!held.current.size) return saved;
    const out: Markup[] = [];
    const seen = new Set<ID>();
    for (const m of saved) {
      const h = held.current.get(m.id);
      seen.add(m.id);
      if (!h) out.push(m);
      else if (h.m) out.push(h.m);
    }
    for (const [id, h] of held.current) if (h.m && !seen.has(id)) out.push(h.m);
    return out;
    // `tick` is here so this runs again when a held edit is added or runs out.
  }, [saved, tick]);

  const latest = useRef(markups);
  latest.current = markups;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const apply = useCallback(
    (id: ID, given: Markup | null) => {
      // Once changed here, a markup scaled from a sheet of another size is saved as measured on this one.
      const m = given?.resized ? { ...given, resized: false } : given;
      if (team) {
        held.current.set(id, { m, until: Date.now() + HOLD_MS });
        setTick((t) => t + 1);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setTick((t) => t + 1), HOLD_MS + 50);
      }
      if (m) storeRef.current.upsertMarkup(drawingId, toStored(m, sheetRef.current));
      else storeRef.current.removeMarkup(drawingId, id);
    },
    [drawingId, team],
  );

  const done = useRef<Step[]>([]);
  const undone = useRef<Step[]>([]);
  const [counts, setCounts] = useState({ undo: 0, redo: 0 });
  const sync = () => setCounts({ undo: done.current.length, redo: undone.current.length });

  const record = useCallback((step: Step) => {
    const last = done.current[done.current.length - 1];
    if (step.tag && last && last.tag === step.tag && step.at - last.at < 1200) {
      last.redo = step.redo;
      last.at = step.at;
      undone.current = [];
      sync();
      return;
    }
    done.current.push(step);
    if (done.current.length > MAX_UNDO) done.current.shift();
    undone.current = [];
    sync();
  }, []);

  const add = useCallback(
    (m: Markup) => {
      apply(m.id, m);
      record({ undo: () => apply(m.id, null), redo: () => apply(m.id, m), at: Date.now() });
    },
    [apply, record],
  );

  const change = useCallback(
    (m: Markup, tag?: string) => {
      const before = latest.current.find((x) => x.id === m.id);
      apply(m.id, m);
      if (before) record({ undo: () => apply(m.id, before), redo: () => apply(m.id, m), tag: tag ? `${tag}:${m.id}` : undefined, at: Date.now() });
    },
    [apply, record],
  );

  const remove = useCallback(
    (id: ID) => {
      const before = latest.current.find((x) => x.id === id);
      if (!before) return;
      apply(id, null);
      record({ undo: () => apply(id, before), redo: () => apply(id, null), at: Date.now() });
    },
    [apply, record],
  );

  const undo = useCallback(() => {
    const step = done.current.pop();
    if (!step) return;
    step.undo();
    undone.current.push(step);
    sync();
  }, []);

  const redo = useCallback(() => {
    const step = undone.current.pop();
    if (!step) return;
    step.redo();
    done.current.push(step);
    sync();
  }, []);

  return { markups, add, change, remove, undo, redo, canUndo: counts.undo > 0, canRedo: counts.redo > 0 };
}
