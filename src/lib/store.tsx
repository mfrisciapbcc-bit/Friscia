import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppData, AttachmentRef, Comment, Company, Contact, ID, Project, Settings, StoredMarkup, ToolRecord } from './types';
import { buildSeedData } from './seed';
import { getTool, nounLower, type Ctx } from './tools';
import { todayISO, uid } from './format';
import { deleteFile } from './attachments';
import * as remote from './backend';
import { TEAM_MODE } from './backend';

const STORAGE_KEY = 'groundwork:data:v1';
export const DATA_VERSION = 1;

function loadData(): AppData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppData;
      if (parsed && parsed.version === DATA_VERSION && Array.isArray(parsed.projects)) return normalize(parsed);
    }
  } catch {
    // storage unavailable or corrupt: fall through to demo data
  }
  return buildSeedData();
}

function emptyData(): AppData {
  return { version: DATA_VERSION, settings: { currentUserId: '', companyName: '' }, projects: [], companies: [], contacts: [], records: {} };
}

function normalize(d: AppData): AppData {
  return {
    version: DATA_VERSION,
    settings: d.settings ?? { currentUserId: '', companyName: '' },
    projects: d.projects ?? [],
    companies: d.companies ?? [],
    contacts: (d.contacts ?? []).map((c) => ({ ...c, projectIds: c.projectIds ?? [] })),
    records: d.records ?? {},
  };
}

export function validateImport(json: unknown): AppData {
  const d = json as AppData;
  if (!d || typeof d !== 'object' || !Array.isArray(d.projects) || !Array.isArray(d.contacts) || typeof d.records !== 'object') {
    throw new Error('This file is not a Groundwork backup.');
  }
  return normalize({ ...d, version: DATA_VERSION });
}

export interface TeamInfo {
  email: string;
  /** The sign-in account's own id (not shown anywhere; used to give the person one fixed directory entry). */
  accountId?: string;
  /** The name the person gave when they created their account ('' for older accounts). */
  name: string;
  isAdmin: boolean;
  signOut: () => void;
}

export interface StoreApi {
  data: AppData;
  userId: ID;
  ctx: (project?: Project) => Ctx;
  updateSettings: (patch: Partial<Settings>) => void;
  saveProject: (p: Project) => void;
  deleteProject: (id: ID) => void;
  saveCompany: (c: Company) => void;
  deleteCompany: (id: ID) => void;
  saveContact: (c: Contact) => void;
  deleteContact: (id: ID) => void;
  createRecord: (toolKey: string, projectId: ID, values: Record<string, unknown>) => ToolRecord;
  updateRecord: (toolKey: string, id: ID, patch: Record<string, unknown>) => void;
  deleteRecord: (toolKey: string, id: ID) => void;
  addComment: (toolKey: string, id: ID, text: string, kind?: Comment['kind']) => void;
  updateComment: (toolKey: string, id: ID, commentId: ID, patch: Partial<Comment>) => void;
  /**
   * Markups on a drawing sheet. Each one is saved on its own (added, or replaced by id),
   * so two people marking up the same sheet at once both keep their work.
   */
  upsertMarkup: (drawingId: ID, markup: StoredMarkup) => void;
  removeMarkup: (drawingId: ID, markupId: ID) => void;
  /** Local mode: replace everything. Team mode: add/update everything in the file (nothing is deleted). */
  replaceAll: (d: AppData) => Promise<void>;
  resetDemo: () => Promise<void>;
  removeDemo: () => Promise<void>;
  clearAll: () => void;
  storageOk: boolean;
  /** Set in team mode. */
  team: TeamInfo | null;
  loading: boolean;
  syncError: string;
  dismissSyncError: () => void;
  refresh: () => Promise<void>;
  /** Resolves once every change made so far has been sent to the server (at once in single-user mode). */
  whenSaved: () => Promise<void>;
}

const StoreContext = createContext<StoreApi | null>(null);

const createOutcomes = new WeakMap<ToolRecord, Promise<void>>();

/**
 * Single-user mode: records someone is waiting to hear about, by id, until a save to this browser
 * that includes them succeeds (or they are left out of it, see saveLocal). `record` is the item as it
 * was made: while the item on screen is still that same object, nobody has changed it since.
 */
const localOutcomes = new Map<ID, { record: ToolRecord; resolve: () => void; reject: (e: Error) => void }>();

/**
 * For a record just made with createRecord: resolves once the server has stored it, or rejects if the
 * server refused it (the record then drops off the screen with the reload that follows). In
 * single-user mode, the same for this browser's storage: it rejects when the storage is full and
 * leaving the new record out is what lets everything else be saved; the record is then taken out again.
 */
export function whenCreated(record: ToolRecord): Promise<void> {
  if (TEAM_MODE) return createOutcomes.get(record) ?? Promise.resolve();
  return new Promise<void>((resolve, reject) => localOutcomes.set(record.id, { record, resolve, reject }));
}

/** A record deleted before it was saved has nothing left to wait for. */
function forgetLocal(ids: Iterable<ID>) {
  for (const id of ids) {
    localOutcomes.get(id)?.resolve();
    localOutcomes.delete(id);
  }
}

/** Resolves what was waiting on a save to this browser that has now stored `saved`. */
function settleLocal(saved: AppData) {
  if (!localOutcomes.size) return;
  for (const list of Object.values(saved.records)) {
    for (const r of list) {
      const waiting = localOutcomes.get(r.id);
      if (!waiting) continue;
      localOutcomes.delete(r.id);
      waiting.resolve();
    }
  }
}

function isQuotaError(e: unknown): boolean {
  return e instanceof DOMException && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014);
}

const withoutRecords = (records: AppData['records'], ids: Set<ID>): AppData['records'] =>
  Object.fromEntries(Object.entries(records).map(([k, list]) => [k, list.filter((r) => !ids.has(r.id))]));

/**
 * Writes `snapshot` to this browser's storage. When it does not fit, new records still waiting on
 * their first save that nobody has changed since they were made (photos being added) are left out,
 * but only if that is what lets the rest be saved: they are then rejected and returned in `left`, to
 * be taken off the screen. Anything else (a record someone typed or edited, a failure that is not
 * full storage, or storage that stays full without them) keeps everything on screen and returns ok false.
 */
function saveLocal(snapshot: AppData): { ok: boolean; left: Set<ID> } {
  const left = new Set<ID>();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    settleLocal(snapshot);
    return { ok: true, left };
  } catch (e) {
    if (!isQuotaError(e) || !localOutcomes.size) return { ok: false, left };
  }
  for (const list of Object.values(snapshot.records)) for (const r of list) if (localOutcomes.get(r.id)?.record === r) left.add(r.id);
  if (!left.size) return { ok: false, left };
  const rest = { ...snapshot, records: withoutRecords(snapshot.records, left) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rest));
  } catch {
    return { ok: false, left: new Set() };
  }
  settleLocal(rest);
  for (const id of left) {
    localOutcomes.get(id)?.reject(new Error("This browser's storage is full."));
    localOutcomes.delete(id);
  }
  return { ok: true, left };
}

export function nextNumber(records: ToolRecord[], projectId: ID, prefix: string, pad: number): string {
  let max = 0;
  for (const r of records) {
    if (r.projectId !== projectId) continue;
    const m = /(\d+)\s*$/.exec(r.number ?? '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(pad, '0')}`;
}

const upsertById = <T extends { id: ID }>(list: T[], item: T) =>
  list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];

/** Apply a change from the server (ours or a teammate's) to local state. */
function applyChange(d: AppData, c: remote.Change): AppData {
  const id = c.row?.id ?? c.oldId;
  if (!id) return d;
  switch (c.table) {
    case 'projects':
      return { ...d, projects: c.row ? upsertById(d.projects, { ...(c.row.data as Project), id }) : d.projects.filter((x) => x.id !== id) };
    case 'companies':
      return { ...d, companies: c.row ? upsertById(d.companies, { ...(c.row.data as Company), id }) : d.companies.filter((x) => x.id !== id) };
    case 'contacts':
      return { ...d, contacts: c.row ? upsertById(d.contacts, remote.contactFromRow(c.row as never)) : d.contacts.filter((x) => x.id !== id) };
    case 'app_settings':
      return c.row && id === 'main' ? { ...d, settings: { ...d.settings, companyName: String((c.row.data as { companyName?: string }).companyName ?? '') } } : d;
    case 'records': {
      if (!c.row) {
        return { ...d, records: Object.fromEntries(Object.entries(d.records).map(([k, list]) => [k, list.filter((r) => r.id !== id)])) };
      }
      const tool = c.row.tool ?? '';
      const rec = remote.recordFromRow(c.row as never);
      return { ...d, records: { ...d.records, [tool]: upsertById(d.records[tool] ?? [], rec) } };
    }
  }
}

const normName = (s: string | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const normEmail = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/**
 * Prepare an imported file so it merges with what the team already has:
 * a company with the same name, or a person with the same email (or the
 * same name at the same company), keeps the existing entry, and every
 * reference in the file is pointed at it. Blank details on the existing
 * entry are filled from the file, and project lists are combined.
 */
export function mergeIntoExisting(incoming: AppData, existing: AppData): AppData {
  const idMap = new Map<string, string>();
  const companies: Company[] = [];
  for (const c of incoming.companies) {
    const match = existing.companies.find((x) => x.id === c.id) ?? existing.companies.find((x) => normName(x.name) === normName(c.name));
    if (match && match.id !== c.id) idMap.set(c.id, match.id);
    companies.push(match ? ({ ...c, ...Object.fromEntries(Object.entries(match).filter(([, v]) => v !== '' && v != null)), id: match.id } as Company) : c);
  }
  const contacts: Contact[] = [];
  for (const c of incoming.contacts) {
    const companyId = idMap.get(c.companyId) ?? c.companyId;
    const match =
      existing.contacts.find((x) => x.id === c.id) ??
      (normEmail(c.email) ? existing.contacts.find((x) => normEmail(x.email) === normEmail(c.email)) : undefined) ??
      existing.contacts.find((x) => normName(x.name) === normName(c.name) && x.companyId === companyId);
    if (match && match.id !== c.id) idMap.set(c.id, match.id);
    contacts.push(
      match
        ? ({ ...c, ...Object.fromEntries(Object.entries(match).filter(([, v]) => v !== '' && v != null)), id: match.id, projectIds: [...new Set([...match.projectIds, ...c.projectIds])] } as Contact)
        : { ...c, companyId },
    );
  }
  // Two file entries can land on the same existing one: keep one row per id.
  const byId = <T extends { id: string }>(list: T[], merge: (a: T, b: T) => T) => [...list.reduce((m, x) => m.set(x.id, m.has(x.id) ? merge(m.get(x.id)!, x) : x), new Map<string, T>()).values()];
  const uniqCompanies = byId(companies, (a) => a);
  const uniqContacts = byId(contacts, (a, b) => ({ ...a, projectIds: [...new Set([...a.projectIds, ...b.projectIds])] }));
  if (!idMap.size) return { ...incoming, companies: uniqCompanies, contacts: uniqContacts };
  // Point every reference in the file at the existing entries (exact id matches only).
  const swap = (v: unknown): unknown => {
    if (typeof v === 'string') return idMap.get(v) ?? v;
    if (Array.isArray(v)) return v.map(swap);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
    return v;
  };
  return {
    ...incoming,
    companies: uniqCompanies,
    contacts: uniqContacts.map((c) => ({ ...c, companyId: idMap.get(c.companyId) ?? c.companyId })),
    projects: incoming.projects.map((p) => swap(p) as Project),
    records: Object.fromEntries(Object.entries(incoming.records).map(([k, list]) => [k, list.map((r) => ({ ...(swap(r) as ToolRecord), id: r.id, projectId: r.projectId }))])),
  };
}

let seedNames: { companies: Map<string, string>; contacts: Map<string, string> } | null = null;
function seedRows() {
  if (!seedNames) {
    const s = buildSeedData();
    seedNames = { companies: new Map(s.companies.map((c) => [c.id, normName(c.name)])), contacts: new Map(s.contacts.map((c) => [c.id, normName(c.name)])) };
  }
  return seedNames;
}
/**
 * A practice (demo) company or person is one that still has both its demo id and its
 * demo name. Once renamed it is the team's own: for example the "you and your company"
 * entries kept by Clear all data in the single-user version and then imported here.
 */
export const isDemoCompany = (c: Company): boolean => seedRows().companies.get(c.id) === normName(c.name);
export const isDemoContact = (c: Contact): boolean => seedRows().contacts.get(c.id) === normName(c.name);

/**
 * The company new team members are filed under: the one named in Settings,
 * or the only general contractor in the directory. Never one of the practice
 * (demo) companies, and never a guess between several candidates.
 */
export function homeCompany(d: AppData): Company | undefined {
  const real = d.companies.filter((c) => !isDemoCompany(c));
  const named = normName(d.settings.companyName);
  const byName = named ? real.filter((c) => normName(c.name) === named) : [];
  if (byName.length) return byName[0];
  const contractors = real.filter((c) => c.type === 'General Contractor');
  return contractors.length === 1 ? contractors[0] : undefined;
}

/**
 * Directory id for a person created from their sign-in. It is always the same for the
 * same account, so a second tab or device can't create a double, and it never contains
 * the email itself (row ids can be seen by people outside the team when a row is deleted).
 */
export function selfContactId(email: string, accountId?: string): string {
  if (accountId && /^[A-Za-z0-9-]{8,64}$/.test(accountId)) return `ct_self_${accountId}`;
  // No account id to hand: a one-way fingerprint of the email.
  let h1 = 0xdeadbeef ^ email.length;
  let h2 = 0x41c6ce57 ^ email.length;
  for (let i = 0; i < email.length; i++) {
    const ch = email.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'ct_self_' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/**
 * What to do for a signed-in person nobody in the directory matches by email:
 * create them under the home company, attach them to their existing entry
 * there (same name, no email on record), or nothing when it isn't clear-cut.
 */
export function planSelfLink(d: AppData, email: string, rawName: string, accountId?: string): { kind: 'create' | 'attach'; contact: Contact } | null {
  const name = rawName.trim();
  if (!email || !name) return null; // older account with no name on file: the "link yourself" bar covers it
  if (d.contacts.some((c) => normEmail(c.email) === email)) return null; // already linked
  const home = homeCompany(d);
  if (!home) return null; // nothing to file them under yet
  // A same-name person at another firm is a different person: only look inside the home company.
  const sameName = d.contacts.filter((c) => c.companyId === home.id && normName(c.name) === normName(name));
  if (sameName.length === 0) {
    return { kind: 'create', contact: { id: selfContactId(email, accountId), companyId: home.id, name, title: '', email, phone: '', projectIds: d.projects.map((p) => p.id) } };
  }
  if (sameName.length === 1 && !normEmail(sameName[0]!.email)) {
    // Already listed (for example from job files) with no email on record: this is them.
    return { kind: 'attach', contact: { ...sameName[0]!, email } };
  }
  // Someone with this name is already tied to another email. Don't guess and don't
  // create a double: they confirm who they are from the "link yourself" bar.
  return null;
}

export function StoreProvider({ children, team }: { children: ReactNode; team?: TeamInfo }) {
  const [data, setData] = useState<AppData>(() => (TEAM_MODE ? emptyData() : loadData()));
  const [storageOk, setStorageOk] = useState(true);
  const [loading, setLoading] = useState(TEAM_MODE);
  const [syncError, setSyncError] = useState('');
  const saveTimer = useRef<number | undefined>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const teamRef = useRef(team);
  teamRef.current = team;
  /** True while this tab is writing an import, so nothing reacts to a half-written directory. */
  const importing = useRef(false);
  const selfLinkTried = useRef(false);
  /** Runs after every complete load; set further down once `push` exists. */
  const afterLoad = useRef<(fresh: AppData) => void>(() => {});

  /* ----- local mode: persist to this browser ----- */
  const unsaved = useRef<AppData | null>(null);
  /** Saves to this browser and shows the outcome. New photos the full storage cannot keep (see saveLocal) leave the screen. */
  const writeLocal = useCallback((snapshot: AppData): boolean => {
    const { ok, left } = saveLocal(snapshot);
    setStorageOk(ok);
    if (left.size) setData((d) => ({ ...d, records: withoutRecords(d.records, left) }));
    return ok;
  }, []);
  useEffect(() => {
    if (TEAM_MODE) return;
    unsaved.current = data;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      // Not saved: kept as unsaved, so leaving or hiding the page tries again.
      if (writeLocal(data)) unsaved.current = null;
    }, 250);
    return () => window.clearTimeout(saveTimer.current);
  }, [data]);

  // The save above waits for a quiet quarter second, and a long run of changes (a big photo upload)
  // keeps pushing it back. Closing or leaving the tab in the meantime must not lose that work.
  useEffect(() => {
    if (TEAM_MODE) return;
    const saveNow = (e: Event) => {
      const waiting = unsaved.current;
      if (!waiting || (e.type === 'visibilitychange' && document.visibilityState !== 'hidden')) return;
      unsaved.current = null;
      window.clearTimeout(saveTimer.current);
      // A failed save here shows the "can't be saved" banner, and is tried again when the page is hidden next.
      if (!writeLocal(waiting)) unsaved.current = waiting;
    };
    window.addEventListener('pagehide', saveNow);
    document.addEventListener('visibilitychange', saveNow);
    return () => {
      window.removeEventListener('pagehide', saveNow);
      document.removeEventListener('visibilitychange', saveNow);
    };
  }, [writeLocal]);

  /* ----- team mode: load, live updates, refresh on focus ----- */
  const refresh = useCallback(async () => {
    if (!TEAM_MODE) return;
    try {
      const fresh = await remote.fetchAll();
      setData(fresh);
      afterLoad.current(fresh);
    } catch (e) {
      setSyncError(`Couldn't load the latest data: ${remote.errorText(e)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!TEAM_MODE) return;
    void refresh();
    let unsubscribe = () => {};
    try {
      unsubscribe = remote.subscribe((c) => setData((d) => applyChange(d, c)));
    } catch {
      // Live updates are optional; focus refresh below still keeps data current.
    }
    let last = Date.now();
    const onFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - last > 15000) {
        last = Date.now();
        void refresh();
      }
    };
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(onFocus, 120000);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [refresh]);

  /**
   * Send a change to the server, in order. On failure, show it and reload the truth.
   * Returns that change's own outcome, for the few callers that need to know (it rejects if it failed).
   */
  const push = useCallback(
    (op: () => Promise<unknown>): Promise<void> => {
      if (!TEAM_MODE) return Promise.resolve();
      const run = queue.current.then(op);
      queue.current = run.catch((e) => {
        setSyncError(`Your last change didn't save: ${remote.errorText(e)}. Showing the latest saved data.`);
        void refresh();
      });
      const outcome = run.then(() => undefined);
      outcome.catch(() => undefined); // callers that don't ask are covered by the handler above
      return outcome;
    },
    [refresh],
  );

  // In team mode you are the directory person whose email matches your sign-in.
  const userId = useMemo(() => {
    if (!team) return data.settings.currentUserId;
    return data.contacts.find((c) => c.email?.trim().toLowerCase() === team.email)?.id ?? '';
  }, [team, data.contacts, data.settings.currentUserId]);

  const view = useMemo<AppData>(() => (team ? { ...data, settings: { ...data.settings, currentUserId: userId } } : data), [data, team, userId]);

  const ctx = useCallback((project?: Project): Ctx => ({ data: view, project, userId }), [view, userId]);

  const mutate = useCallback((fn: (d: AppData) => AppData) => setData((d) => fn(d)), []);

  // First arrival: put the person in the directory so there is nothing left for them to set up.
  // Decided only from a complete, freshly loaded copy of the data (never from half-arrived live
  // updates, and never in the middle of an import), and at most once per sign-in.
  afterLoad.current = (fresh) => {
    const t = teamRef.current;
    if (!t || importing.current || selfLinkTried.current) return;
    const plan = planSelfLink(fresh, t.email, t.name, t.accountId);
    if (!plan) return;
    selfLinkTried.current = true;
    const { contact } = plan;
    if (plan.kind === 'create') {
      // The id is fixed for this account, so a second tab or device writes the same entry, not a double.
      setData((d) => (d.contacts.some((c) => c.id === contact.id) ? d : { ...d, contacts: [...d.contacts, contact] }));
      push(() => remote.insertRowsIfAbsent('contacts', [contact]));
    } else {
      setData((d) => ({ ...d, contacts: upsertById(d.contacts, contact) }));
      push(() => remote.upsertRows('contacts', [contact]));
    }
  };

  const api = useMemo<StoreApi>(() => {
    const event = (text: string): Comment => ({ id: uid('c'), authorId: userId, date: new Date().toISOString(), text, kind: 'event' });
    const findRecord = (toolKey: string, id: ID) => (data.records[toolKey] ?? []).find((r) => r.id === id);
    const mapRecord = (toolKey: string, id: ID, fn: (r: ToolRecord) => ToolRecord) =>
      mutate((d) => ({ ...d, records: { ...d.records, [toolKey]: (d.records[toolKey] ?? []).map((r) => (r.id === id ? fn(r) : r)) } }));

    const importEverything = async (incoming: AppData, opts: { keepCompanyName?: boolean } = {}) => {
      const d = mergeIntoExisting(incoming, data);
      importing.current = true;
      try {
        await remote.upsertRows('companies', d.companies);
        await remote.upsertRows('contacts', d.contacts);
        await remote.upsertRows('projects', d.projects);
        await remote.upsertRecords(Object.entries(d.records).flatMap(([tool, list]) => list.map((r) => ({ tool, r }))));
        // A real backup names your company; the practice projects must not (it decides where new people are filed).
        if (!opts.keepCompanyName && d.settings.companyName && !data.settings.companyName) await remote.saveCompanyName(d.settings.companyName);
      } finally {
        importing.current = false;
      }
      await refresh();
    };

    return {
      data: view,
      userId,
      ctx,
      storageOk,
      team: team ?? null,
      loading,
      syncError,
      dismissSyncError: () => setSyncError(''),
      refresh,
      whenSaved: () => queue.current.then(() => undefined),
      updateSettings: (patch) => {
        if (team) {
          // Who you are comes from your sign-in; only the company name is shared.
          if (patch.companyName !== undefined) {
            mutate((d) => ({ ...d, settings: { ...d.settings, companyName: patch.companyName! } }));
            push(() => remote.saveCompanyName(patch.companyName!));
          }
          return;
        }
        mutate((d) => ({ ...d, settings: { ...d.settings, ...patch } }));
      },
      saveProject: (p) => {
        mutate((d) => ({ ...d, projects: upsertById(d.projects, p) }));
        push(() => remote.upsertRows('projects', [p]));
      },
      deleteProject: (id) => {
        const touched = data.contacts.filter((c) => c.projectIds.includes(id)).map((c) => ({ ...c, projectIds: c.projectIds.filter((x) => x !== id) }));
        // Its stored files (attachments, photos, drawing PDFs) are kept: a backup holds only their ids, so
        // restoring the backup taken before deleting (or a tab still showing the project) needs them.
        mutate((d) => ({
          ...d,
          projects: d.projects.filter((p) => p.id !== id),
          contacts: d.contacts.map((c) => ({ ...c, projectIds: c.projectIds.filter((x) => x !== id) })),
          records: Object.fromEntries(Object.entries(d.records).map(([k, list]) => [k, list.filter((r) => r.projectId !== id)])),
        }));
        if (!TEAM_MODE) forgetLocal(Object.values(data.records).flatMap((list) => list.filter((r) => r.projectId === id).map((r) => r.id)));
        push(async () => {
          await remote.deleteRows('projects', [id]); // records go with it
          await remote.upsertRows('contacts', touched);
        });
      },
      saveCompany: (c) => {
        mutate((d) => ({ ...d, companies: upsertById(d.companies, c) }));
        push(() => remote.upsertRows('companies', [c]));
      },
      deleteCompany: (id) => {
        const people = data.contacts.filter((c) => c.companyId === id).map((c) => c.id);
        mutate((d) => ({ ...d, companies: d.companies.filter((c) => c.id !== id), contacts: d.contacts.filter((c) => c.companyId !== id) }));
        push(async () => {
          await remote.deleteRows('contacts', people);
          await remote.deleteRows('companies', [id]);
        });
      },
      saveContact: (c) => {
        mutate((d) => ({ ...d, contacts: upsertById(d.contacts, c) }));
        push(() => remote.upsertRows('contacts', [c]));
      },
      deleteContact: (id) => {
        mutate((d) => ({ ...d, contacts: d.contacts.filter((c) => c.id !== id) }));
        push(() => remote.deleteRows('contacts', [id]));
      },
      createRecord: (toolKey, projectId, values) => {
        const tool = getTool(toolKey)!;
        const now = new Date().toISOString();
        const record: ToolRecord = {
          ...values,
          id: uid('r'),
          projectId,
          number: nextNumber(data.records[toolKey] ?? [], projectId, tool.numberPrefix, tool.numberPad),
          createdAt: now,
          updatedAt: now,
          createdById: userId,
          comments: [event(`Created ${nounLower(tool.singular)}`)],
          attachments: (values.attachments as ToolRecord['attachments']) ?? [],
        };
        mutate((d) => {
          const current = d.records[toolKey] ?? [];
          // Re-number against the latest state in case of concurrent creates.
          record.number = nextNumber(current, projectId, tool.numberPrefix, tool.numberPad);
          return { ...d, records: { ...d.records, [toolKey]: [...current, record] } };
        });
        const saved = push(async () => {
          // The server hands out the final number so teammates never get duplicates.
          const number = await remote.createRecord(tool, record);
          if (number !== record.number) mapRecord(toolKey, record.id, (r) => ({ ...r, number }));
        });
        createOutcomes.set(record, saved);
        return record;
      },
      updateRecord: (toolKey, id, patch) => {
        const tool = getTool(toolKey);
        const current = findRecord(toolKey, id);
        const full: Record<string, unknown> = { ...patch, updatedAt: new Date().toISOString() };
        let ev: Comment | undefined;
        const sf = tool?.statusField;
        if (current && sf && patch[sf] !== undefined && patch[sf] !== current[sf]) {
          ev = event(`Changed status from ${String(current[sf] ?? '—')} to ${String(patch[sf])}`);
          const dateKey = tool?.statusDates?.[String(patch[sf])];
          if (dateKey && !patch[dateKey]) full[dateKey] = todayISO();
        }
        mapRecord(toolKey, id, (r) => ({ ...r, ...full, comments: ev ? [...(r.comments ?? []), ev] : r.comments }));
        push(() => (ev ? remote.appendComment(id, ev, full) : remote.patchRecord(id, full)));
      },
      deleteRecord: (toolKey, id) => {
        const gone = findRecord(toolKey, id);
        gone?.attachments?.forEach((a) => void deleteFile(a.id));
        // A drawing's PDF can be shared by several sheets (one per page); delete it with the last of them.
        const sheet = (gone?.sheetFile as AttachmentRef | undefined)?.id;
        if (sheet && !(data.records[toolKey] ?? []).some((r) => r.id !== id && (r.sheetFile as AttachmentRef | undefined)?.id === sheet)) void deleteFile(sheet);
        mutate((d) => ({ ...d, records: { ...d.records, [toolKey]: (d.records[toolKey] ?? []).filter((r) => r.id !== id) } }));
        if (!TEAM_MODE) forgetLocal([id]);
        push(() => remote.deleteRows('records', [id]));
      },
      addComment: (toolKey, id, text, kind = 'comment') => {
        const now = new Date().toISOString();
        const c: Comment = { id: uid('c'), authorId: userId, date: now, text, kind };
        mapRecord(toolKey, id, (r) => ({ ...r, updatedAt: now, comments: [...(r.comments ?? []), c] }));
        push(() => remote.appendComment(id, c, { updatedAt: now }));
      },
      upsertMarkup: (drawingId, markup) => {
        mapRecord('drawings', drawingId, (r) => {
          const list = Array.isArray(r.markups) ? (r.markups as StoredMarkup[]) : [];
          return { ...r, markups: list.some((m) => m.id === markup.id) ? list.map((m) => (m.id === markup.id ? markup : m)) : [...list, markup] };
        });
        push(() => remote.upsertMarkup(drawingId, markup));
      },
      removeMarkup: (drawingId, markupId) => {
        mapRecord('drawings', drawingId, (r) => ({ ...r, markups: (Array.isArray(r.markups) ? (r.markups as StoredMarkup[]) : []).filter((m) => m.id !== markupId) }));
        push(() => remote.removeMarkup(drawingId, markupId));
      },
      updateComment: (toolKey, id, commentId, patch) => {
        const r = findRecord(toolKey, id);
        if (!r) return;
        const comments = r.comments.map((c) => (c.id === commentId ? { ...c, ...patch } : c));
        mapRecord(toolKey, id, (x) => ({ ...x, comments: x.comments.map((c) => (c.id === commentId ? { ...c, ...patch } : c)) }));
        push(() => remote.patchRecord(id, { comments }));
      },
      replaceAll: async (d) => {
        if (!team) {
          setData(normalize(d));
          return;
        }
        await importEverything(normalize(d));
      },
      resetDemo: async () => {
        if (!team) {
          setData(buildSeedData());
          return;
        }
        await importEverything(buildSeedData(), { keepCompanyName: true });
      },
      removeDemo: async () => {
        if (!team) return;
        const s = buildSeedData();
        const demoProjects = new Set(s.projects.map((p) => p.id));
        // Only people and companies that are still the practice ones: a renamed one is the team's own.
        const demoContacts = new Set(data.contacts.filter(isDemoContact).map((c) => c.id));
        const keepers = data.contacts.filter((c) => !demoContacts.has(c.id) && c.projectIds.some((p) => demoProjects.has(p))).map((c) => ({ ...c, projectIds: c.projectIds.filter((p) => !demoProjects.has(p)) }));
        await remote.deleteRows('projects', [...demoProjects]);
        await remote.deleteRows('contacts', [...demoContacts]);
        // Keep a demo company if someone real now works for it.
        const stillUsed = new Set(data.contacts.filter((c) => !demoContacts.has(c.id)).map((c) => c.companyId));
        await remote.deleteRows('companies', data.companies.filter(isDemoCompany).map((c) => c.id).filter((id) => !stillUsed.has(id)));
        await remote.upsertRows('contacts', keepers);
        await refresh();
      },
      clearAll: () => {
        if (team) return;
        setData((d) => {
          const me = d.contacts.find((c) => c.id === d.settings.currentUserId);
          const myCo = me ? d.companies.find((c) => c.id === me.companyId) : undefined;
          return {
            version: DATA_VERSION,
            settings: d.settings,
            projects: [],
            companies: myCo ? [myCo] : [],
            contacts: me ? [{ ...me, projectIds: [] }] : [],
            records: {},
          };
        });
      },
    };
  }, [data, view, userId, ctx, mutate, storageOk, team, loading, syncError, refresh, push]);

  return <StoreContext.Provider value={api}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreApi {
  const s = useContext(StoreContext);
  if (!s) throw new Error('useStore must be used inside StoreProvider');
  return s;
}

/* ---------- lookups ---------- */

export function contactById(data: AppData, id: unknown): Contact | undefined {
  return typeof id === 'string' ? data.contacts.find((c) => c.id === id) : undefined;
}

export function companyById(data: AppData, id: unknown): Company | undefined {
  return typeof id === 'string' ? data.companies.find((c) => c.id === id) : undefined;
}

export function projectContacts(data: AppData, projectId: ID | undefined): Contact[] {
  const list = projectId ? data.contacts.filter((c) => c.projectIds.includes(projectId)) : data.contacts;
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}

export function projectCompanies(data: AppData, projectId: ID | undefined): Company[] {
  if (!projectId) return [...data.companies].sort((a, b) => a.name.localeCompare(b.name));
  const ids = new Set(projectContacts(data, projectId).map((c) => c.companyId));
  const list = data.companies.filter((c) => ids.has(c.id));
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export function projectRecords(data: AppData, toolKey: string, projectId: ID): ToolRecord[] {
  return (data.records[toolKey] ?? []).filter((r) => r.projectId === projectId);
}
