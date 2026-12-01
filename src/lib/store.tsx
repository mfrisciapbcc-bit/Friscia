import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppData, Comment, Company, Contact, ID, Project, Settings, ToolRecord } from './types';
import { buildSeedData } from './seed';
import { getTool, nounLower, type Ctx } from './tools';
import { todayISO, uid } from './format';
import { deleteFile } from './attachments';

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
  replaceAll: (d: AppData) => void;
  resetDemo: () => void;
  clearAll: () => void;
  storageOk: boolean;
}

const StoreContext = createContext<StoreApi | null>(null);

export function nextNumber(records: ToolRecord[], projectId: ID, prefix: string, pad: number): string {
  let max = 0;
  for (const r of records) {
    if (r.projectId !== projectId) continue;
    const m = /(\d+)\s*$/.exec(r.number ?? '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(pad, '0')}`;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AppData>(loadData);
  const [storageOk, setStorageOk] = useState(true);
  const saveTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        setStorageOk(true);
      } catch {
        setStorageOk(false);
      }
    }, 250);
    return () => window.clearTimeout(saveTimer.current);
  }, [data]);

  const userId = data.settings.currentUserId;

  const ctx = useCallback((project?: Project): Ctx => ({ data, project, userId }), [data, userId]);

  const mutate = useCallback((fn: (d: AppData) => AppData) => setData((d) => fn(d)), []);

  const api = useMemo<StoreApi>(() => {
    const upsert = <T extends { id: ID }>(list: T[], item: T) =>
      list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];

    const event = (text: string, authorId: ID): Comment => ({ id: uid('c'), authorId, date: new Date().toISOString(), text, kind: 'event' });

    return {
      data,
      userId,
      ctx,
      storageOk,
      updateSettings: (patch) => mutate((d) => ({ ...d, settings: { ...d.settings, ...patch } })),
      saveProject: (p) => mutate((d) => ({ ...d, projects: upsert(d.projects, p) })),
      deleteProject: (id) =>
        mutate((d) => ({
          ...d,
          projects: d.projects.filter((p) => p.id !== id),
          contacts: d.contacts.map((c) => ({ ...c, projectIds: c.projectIds.filter((x) => x !== id) })),
          records: Object.fromEntries(Object.entries(d.records).map(([k, list]) => [k, list.filter((r) => r.projectId !== id)])),
        })),
      saveCompany: (c) => mutate((d) => ({ ...d, companies: upsert(d.companies, c) })),
      deleteCompany: (id) =>
        mutate((d) => ({ ...d, companies: d.companies.filter((c) => c.id !== id), contacts: d.contacts.filter((c) => c.companyId !== id) })),
      saveContact: (c) => mutate((d) => ({ ...d, contacts: upsert(d.contacts, c) })),
      deleteContact: (id) => mutate((d) => ({ ...d, contacts: d.contacts.filter((c) => c.id !== id) })),
      createRecord: (toolKey, projectId, values) => {
        const tool = getTool(toolKey)!;
        const now = new Date().toISOString();
        const list = data.records[toolKey] ?? [];
        const record: ToolRecord = {
          ...values,
          id: uid('r'),
          projectId,
          number: nextNumber(list, projectId, tool.numberPrefix, tool.numberPad),
          createdAt: now,
          updatedAt: now,
          createdById: userId,
          comments: [event(`Created ${nounLower(tool.singular)}`, userId)],
          attachments: (values.attachments as ToolRecord['attachments']) ?? [],
        };
        mutate((d) => {
          const current = d.records[toolKey] ?? [];
          // Re-number against the latest state in case of concurrent creates.
          record.number = nextNumber(current, projectId, tool.numberPrefix, tool.numberPad);
          return { ...d, records: { ...d.records, [toolKey]: [...current, record] } };
        });
        return record;
      },
      updateRecord: (toolKey, id, patch) => {
        const tool = getTool(toolKey);
        mutate((d) => {
          const list = d.records[toolKey] ?? [];
          return {
            ...d,
            records: {
              ...d.records,
              [toolKey]: list.map((r) => {
                if (r.id !== id) return r;
                const next: ToolRecord = { ...r, ...patch, updatedAt: new Date().toISOString() };
                const sf = tool?.statusField;
                if (sf && patch[sf] !== undefined && patch[sf] !== r[sf]) {
                  next.comments = [...(next.comments ?? []), event(`Changed status from ${String(r[sf] ?? '—')} to ${String(patch[sf])}`, userId)];
                  const dateKey = tool?.statusDates?.[String(patch[sf])];
                  if (dateKey && !patch[dateKey]) next[dateKey] = todayISO();
                }
                return next;
              }),
            },
          };
        });
      },
      deleteRecord: (toolKey, id) => {
        const rec = (data.records[toolKey] ?? []).find((r) => r.id === id);
        rec?.attachments?.forEach((a) => void deleteFile(a.id));
        mutate((d) => ({ ...d, records: { ...d.records, [toolKey]: (d.records[toolKey] ?? []).filter((r) => r.id !== id) } }));
      },
      addComment: (toolKey, id, text, kind = 'comment') =>
        mutate((d) => ({
          ...d,
          records: {
            ...d.records,
            [toolKey]: (d.records[toolKey] ?? []).map((r) =>
              r.id === id
                ? { ...r, updatedAt: new Date().toISOString(), comments: [...(r.comments ?? []), { id: uid('c'), authorId: userId, date: new Date().toISOString(), text, kind }] }
                : r,
            ),
          },
        })),
      updateComment: (toolKey, id, commentId, patch) =>
        mutate((d) => ({
          ...d,
          records: {
            ...d.records,
            [toolKey]: (d.records[toolKey] ?? []).map((r) =>
              r.id === id ? { ...r, comments: r.comments.map((c) => (c.id === commentId ? { ...c, ...patch } : c)) } : r,
            ),
          },
        })),
      replaceAll: (d) => setData(normalize(d)),
      resetDemo: () => setData(buildSeedData()),
      clearAll: () =>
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
        }),
    };
  }, [data, userId, ctx, mutate, storageOk]);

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
