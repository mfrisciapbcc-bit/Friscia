/**
 * In-browser stand-in for @supabase/supabase-js, used only by the
 * `teamtest` build (see vite.config.ts) to exercise team mode end to end
 * without a real Supabase project. It mirrors the rules in
 * supabase/schema.sql: members-only access, admin-only team changes,
 * server-assigned record numbers, and live change events.
 *
 * State lives in localStorage so several tabs share one "database";
 * each tab keeps its own sign-in in sessionStorage.
 */
type Json = Record<string, unknown>;
type Row = { id: string; data: Json; project_id?: string; tool?: string; [k: string]: unknown };
interface Db {
  users: Record<string, string>;
  /** Names given at sign-up (user_metadata.full_name). */
  names?: Record<string, string>;
  members: { email: string; role: string; added_at: string; added_by: string | null }[];
  /** The team invite link: mirrors public.team_invite and its three functions. */
  invite?: { code: string | null; set_at: string; set_by: string | null } | null;
  tables: Record<string, Row[]>;
  files: Record<string, { type: string; text: string }>;
}

const DB_KEY = 'fake-supabase-db';
const SESSION_KEY = 'fake-supabase-session';
const ENTITY = ['projects', 'companies', 'contacts', 'records', 'app_settings'];

function seedDb(): Db {
  return {
    users: { 'admin@example.com': 'password123', 'outsider@example.com': 'password123' },
    members: [{ email: 'admin@example.com', role: 'admin', added_at: new Date().toISOString(), added_by: 'setup' }],
    tables: { projects: [], companies: [], contacts: [], records: [], app_settings: [] },
    files: {},
  };
}
function load(): Db {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) return JSON.parse(raw) as Db;
  } catch {
    /* fresh */
  }
  const d = seedDb();
  save(d);
  return d;
}
function save(d: Db) {
  localStorage.setItem(DB_KEY, JSON.stringify(d));
}

type Listener = (p: { table: string; eventType: 'INSERT' | 'UPDATE' | 'DELETE'; new: Row | Json; old: Json }) => void;
const listeners = new Set<Listener>();
function emit(table: string, eventType: 'INSERT' | 'UPDATE' | 'DELETE', row: Row | null, oldId?: string, local = true) {
  const payload = { table, eventType, new: row ?? {}, old: oldId ? { id: oldId } : {} };
  setTimeout(() => listeners.forEach((l) => l(payload)), 30);
  if (local) localStorage.setItem('fake-supabase-event', JSON.stringify({ ...payload, nonce: Math.random() }));
}
window.addEventListener('storage', (e) => {
  if (e.key !== 'fake-supabase-event' || !e.newValue) return;
  const p = JSON.parse(e.newValue);
  listeners.forEach((l) => l(p));
});

function sessionEmail(): string | null {
  const s = sessionStorage.getItem(SESSION_KEY);
  return s ? (JSON.parse(s) as { user: { email: string } }).user.email : null;
}
const isMember = () => !!sessionEmail() && load().members.some((m) => m.email === sessionEmail()!.toLowerCase());
const isAdmin = () => !!sessionEmail() && load().members.some((m) => m.email === sessionEmail()!.toLowerCase() && m.role === 'admin');
const rls = (msg = 'new row violates row-level security policy') => ({ data: null, error: { message: msg, code: '42501' } });
const ok = <T>(data: T) => ({ data, error: null });
const delay = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 15));

// Mirrors the database's members_guard trigger.
const NEEDS_ACCOUNT = 'This person has to create their account before they can be made an admin.';
const NEEDS_ADMIN = 'The team needs at least one admin. Make someone else an admin first.';
const guardError = (message: string) => ({ data: null, error: { message, code: '23514' } });
const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

class Query {
  private filters: ((r: Row) => boolean)[] = [];
  private op: 'select' | 'upsert' | 'update' | 'delete' = 'select';
  private rows: Row[] = [];
  private patch: Json = {};
  private ignoreDuplicates = false;
  private rangeFrom = 0;
  private rangeTo = Infinity;
  constructor(private table: string) {}
  select() { return this; }
  order() { return this; }
  range(a: number, b: number) { this.rangeFrom = a; this.rangeTo = b; return this; }
  upsert(rows: Row | Row[], opts?: { ignoreDuplicates?: boolean }) { this.op = 'upsert'; this.rows = Array.isArray(rows) ? rows : [rows]; this.ignoreDuplicates = !!opts?.ignoreDuplicates; return this; }
  update(patch: Json) { this.op = 'update'; this.patch = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  in(col: string, vals: string[]) { this.filters.push((r) => vals.includes(String(r[col]))); return this; }
  eq(col: string, val: string) { this.filters.push((r) => String(r[col]) === val); return this; }
  then<T>(res: (v: { data: unknown; error: unknown }) => T, rej?: (e: unknown) => T) {
    return delay(this.run()).then(res, rej);
  }
  private run(): { data: unknown; error: unknown } {
    const db = load();
    if (this.table === 'members') {
      const me = sessionEmail()?.toLowerCase() ?? '';
      // Admins see everyone; anyone else sees only their own entry.
      if (this.op === 'select') return ok(isAdmin() ? db.members : db.members.filter((m) => m.email === me));
      if (!isAdmin()) return this.op === 'upsert' ? rls() : ok([]);
      const match = (m: Db['members'][number]) => this.filters.every((f) => f(m as unknown as Row));
      const otherAdmin = (email: string) => db.members.some((m) => m.role === 'admin' && m.email !== email);
      let touched: unknown[] | null = null;
      if (this.op === 'upsert') {
        for (const r of this.rows) {
          const existing = db.members.find((x) => x.email === String(r.email));
          if (existing && this.ignoreDuplicates) continue;
          const role = String(r.role ?? 'member');
          if (role === 'admin' && !db.users[String(r.email)]) return guardError(NEEDS_ACCOUNT);
          if (existing?.role === 'admin' && role !== 'admin' && !otherAdmin(existing.email)) return guardError(NEEDS_ADMIN);
          const m = { email: String(r.email), role, added_at: existing?.added_at ?? new Date().toISOString(), added_by: (r.added_by as string) ?? null };
          db.members = [...db.members.filter((x) => x.email !== m.email), m];
        }
      } else if (this.op === 'update') {
        touched = db.members.filter(match);
        for (const m of touched as Db['members']) {
          const role = String(this.patch.role ?? m.role);
          if (role === 'admin' && !db.users[m.email]) return guardError(NEEDS_ACCOUNT);
          if (m.role === 'admin' && role !== 'admin' && !otherAdmin(m.email)) return guardError(NEEDS_ADMIN);
          m.role = role;
        }
      } else {
        const gone = db.members.filter(match);
        for (const m of gone) if (m.role === 'admin' && !otherAdmin(m.email)) return guardError(NEEDS_ADMIN);
        db.members = db.members.filter((m) => !gone.includes(m));
        // Mirrors invite_reset_on_removal: every removal resets a live invite link.
        if (gone.length && db.invite?.code) db.invite = { code: hex(), set_at: new Date().toISOString(), set_by: me || 'removal' };
        touched = gone;
      }
      save(db);
      return ok(touched);
    }
    if (!ENTITY.includes(this.table)) return { data: null, error: { message: `relation "${this.table}" does not exist` } };
    const list = db.tables[this.table]!;
    if (this.op === 'select') return ok(isMember() ? list.slice(this.rangeFrom, this.rangeTo + 1) : []);
    if (!isMember()) return this.op === 'delete' ? ok([]) : rls();
    if (this.op === 'update') return { data: null, error: { message: 'update is not used on this table' } };
    if (this.op === 'upsert') {
      for (const r of this.rows) {
        const exists = db.tables[this.table]!.some((x) => x.id === r.id);
        if (exists && this.ignoreDuplicates) continue;
        const row = { ...r, updated_at: new Date().toISOString(), updated_by: sessionEmail() };
        db.tables[this.table] = exists ? db.tables[this.table]!.map((x) => (x.id === r.id ? row : x)) : [...db.tables[this.table]!, row];
        emit(this.table, exists ? 'UPDATE' : 'INSERT', row);
      }
    } else {
      const gone = list.filter((r) => this.filters.every((f) => f(r)));
      db.tables[this.table] = list.filter((r) => !gone.includes(r));
      gone.forEach((r) => emit(this.table, 'DELETE', null, r.id));
      if (this.table === 'projects') {
        const dead = db.tables.records!.filter((r) => gone.some((p) => p.id === r.project_id));
        db.tables.records = db.tables.records!.filter((r) => !dead.includes(r));
        dead.forEach((r) => emit('records', 'DELETE', null, r.id));
      }
    }
    save(db);
    return ok(null);
  }
}

function rpc(name: string, p: Json): Promise<{ data: unknown; error: unknown }> {
  const db = load();
  const records = db.tables.records!;
  const update = (id: string, fn: (d: Json) => Json) => {
    if (!isMember()) return ok(null);
    const r = records.find((x) => x.id === id);
    if (!r) return ok(null);
    r.data = fn(r.data);
    save(db);
    emit('records', 'UPDATE', r);
    return ok(null);
  };
  switch (name) {
    case 'is_member':
      return delay(ok(isMember()));
    case 'is_admin':
      return delay(ok(isAdmin()));
    case 'patch_record':
      return delay(update(String(p.p_id), (d) => ({ ...d, ...(p.p_patch as Json) })));
    case 'append_comment':
      return delay(update(String(p.p_id), (d) => ({ ...d, ...(p.p_patch as Json), comments: [...((d.comments as unknown[]) ?? []), p.p_comment] })));
    case 'upsert_markup': {
      const m = p.p_markup as Json;
      if (!m || !m.id) return delay(ok(null));
      return delay(
        update(String(p.p_id), (d) => {
          const list = Array.isArray(d.markups) ? (d.markups as Json[]) : [];
          return { ...d, markups: list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m] };
        }),
      );
    }
    case 'remove_markup':
      return delay(update(String(p.p_id), (d) => (Array.isArray(d.markups) ? { ...d, markups: (d.markups as Json[]).filter((x) => x.id !== p.p_markup_id) } : d)));
    case 'create_record': {
      if (!isMember()) return delay(rls());
      const same = records.filter((r) => r.project_id === p.p_project_id && r.tool === p.p_tool);
      const n = Math.max(0, ...same.map((r) => Number(/(\d+)\s*$/.exec(String(r.data.number))?.[1] ?? 0))) + 1;
      const pad = Number(p.p_pad);
      const num = String(p.p_prefix) + (String(n).length >= pad ? String(n) : String(n).padStart(pad, '0'));
      const row: Row = { id: String(p.p_id), project_id: String(p.p_project_id), tool: String(p.p_tool), data: { ...(p.p_data as Json), number: num } };
      records.push(row);
      save(db);
      emit('records', 'INSERT', row);
      return delay(ok(num));
    }
    case 'get_invite':
      if (!isAdmin()) return delay(rls('Only admins can see the invite link'));
      return delay(ok(db.invite ?? null));
    case 'set_invite': {
      if (!isAdmin()) return delay(rls('Only admins can change the invite link'));
      const code = (p.p_code as string | null) ?? null;
      if (code !== null && code.length < 20) return delay({ data: null, error: { message: 'Invite code is too short' } });
      db.invite = { code, set_at: new Date().toISOString(), set_by: sessionEmail() };
      save(db);
      return delay(ok(null));
    }
    case 'join_team': {
      const me = sessionEmail()?.toLowerCase() ?? '';
      if (!me) return delay(ok(false));
      if (db.members.some((m) => m.email === me)) return delay(ok(true));
      const code = db.invite?.code ?? null;
      if (!code || !p.p_code || p.p_code !== code) return delay(ok(false));
      db.members.push({ email: me, role: 'member', added_at: new Date().toISOString(), added_by: 'invite link' });
      save(db);
      return delay(ok(true));
    }
    default:
      return delay({ data: null, error: { message: `Could not find the function public.${name}`, code: 'PGRST202' } });
  }
}

/* ---------- file storage (IndexedDB) ---------- */

let filesDb: Promise<IDBDatabase> | null = null;
function openFiles(): Promise<IDBDatabase> {
  filesDb ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('fake-supabase-files', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return filesDb;
}
async function fileTx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openFiles();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('files', mode);
    const req = fn(tx.objectStore('files'));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}
const filePut = (path: string, blob: Blob) => fileTx('readwrite', (s) => s.put(blob, path));
const fileGet = (path: string) => fileTx<Blob | undefined>('readonly', (s) => s.get(path));
const fileDelete = (path: string) => fileTx('readwrite', (s) => s.delete(path));

type AuthCb = (event: string, session: unknown) => void;
const authListeners = new Set<AuthCb>();
/** A stable made-up account id per email, shaped like the real ones (a UUID). */
function fakeUserId(email: string): string {
  let h = 0;
  for (let i = 0; i < email.length; i++) h = (Math.imul(h, 31) + email.charCodeAt(i)) | 0;
  return `00000000-0000-4000-8000-${(h >>> 0).toString(16).padStart(12, '0')}`;
}
function setSession(email: string | null, event: string) {
  const fullName = email ? load().names?.[email] : undefined;
  const session = email ? { access_token: 'fake', user: { id: fakeUserId(email), email, user_metadata: fullName ? { full_name: fullName } : {} } } : null;
  if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else sessionStorage.removeItem(SESSION_KEY);
  setTimeout(() => authListeners.forEach((cb) => cb(event, session)), 0);
  return session;
}

export function createClient() {
  return {
    auth: {
      getSession: async () => ok({ session: sessionStorage.getItem(SESSION_KEY) ? JSON.parse(sessionStorage.getItem(SESSION_KEY)!) : null }),
      onAuthStateChange: (cb: AuthCb) => {
        authListeners.add(cb);
        return { data: { subscription: { unsubscribe: () => authListeners.delete(cb) } } };
      },
      signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
        const db = load();
        if (db.users[email.toLowerCase()] !== password) return { data: { session: null }, error: { message: 'Invalid login credentials' } };
        return { data: { session: setSession(email.toLowerCase(), 'SIGNED_IN') }, error: null };
      },
      signUp: async ({ email, password, options }: { email: string; password: string; options?: { data?: { full_name?: string } } }) => {
        const db = load();
        if (db.users[email.toLowerCase()]) return { data: { session: null }, error: { message: 'User already registered' } };
        db.users[email.toLowerCase()] = password;
        if (options?.data?.full_name) db.names = { ...(db.names ?? {}), [email.toLowerCase()]: options.data.full_name };
        save(db);
        return { data: { session: setSession(email.toLowerCase(), 'SIGNED_IN') }, error: null };
      },
      signOut: async () => {
        setSession(null, 'SIGNED_OUT');
        return { error: null };
      },
      updateUser: async ({ password }: { password: string }) => {
        const db = load();
        db.users[sessionEmail()!] = password;
        save(db);
        return { data: {}, error: null };
      },
    },
    from: (table: string) => new Query(table),
    rpc,
    channel: () => {
      let fn: Listener | null = null;
      const ch = {
        on: (_t: string, _f: unknown, cb: Listener) => {
          fn = cb;
          return ch;
        },
        subscribe: () => {
          if (fn) listeners.add(fn);
          return ch;
        },
        unsubscribe: () => fn && listeners.delete(fn),
      };
      return ch;
    },
    removeChannel: (ch: { unsubscribe: () => void }) => ch.unsubscribe(),
    storage: {
      // Files are kept as real blobs in IndexedDB (shared by every tab), so PDFs and photos survive intact.
      from: () => ({
        upload: async (path: string, file: Blob) => {
          if (!isMember()) return rls();
          if (await fileGet(path)) return { data: null, error: { message: 'The resource already exists' } };
          await filePut(path, file);
          return ok({ path });
        },
        download: async (path: string) => {
          const f = isMember() ? await fileGet(path) : undefined;
          return f ? ok(f) : { data: null, error: { message: 'Object not found' } };
        },
        remove: async (paths: string[]) => {
          if (!isMember()) return ok(null);
          await Promise.all(paths.map((p) => fileDelete(p)));
          return ok(null);
        },
      }),
    },
  };
}
