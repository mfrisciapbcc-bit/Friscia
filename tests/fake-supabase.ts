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
  /** The assistant's settings row: mirrors public.ai_settings. Absent means the seeded row (no model chosen, 300 a day). */
  ai_settings?: { model: string | null; daily_limit: number };
  /** The assistant's usage counts: mirrors public.ai_usage and its functions. */
  ai_usage?: AiUsage[];
  /** Requests under way: mirrors public.ai_tickets (ai_begin hands one out, ai_finish uses it up). */
  ai_tickets?: { ticket: string; day: string; email: string; model: string }[];
  /** A test sets this to stand in for a database where the assistant section of schema.sql has not been run. */
  ai_missing?: boolean;
}
interface AiUsage {
  day: string;
  email: string;
  model: string;
  requests: number;
  finished: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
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

// Mirrors the assistant section of schema.sql: the day starts at midnight Chicago time (public.ai_day).
const aiDay = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
const AI_MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// Mirrors public.ai_model(): the models the assistant may run on; anything else is "other".
const aiModelOf = (v: unknown) => (['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].includes(String(v)) ? String(v) : 'other');
const aiSettings = (db: Db) => db.ai_settings ?? { model: null, daily_limit: 300 };
const aiUsedToday = (db: Db, email: string) => (db.ai_usage ?? []).filter((u) => u.day === aiDay() && u.email === email).reduce((n, u) => n + u.requests, 0);
const clamp = (v: unknown, max: number) => Math.max(0, Math.min(Math.floor(Number(v) || 0), max));

class Query {
  private filters: ((r: Row) => boolean)[] = [];
  private op: 'select' | 'upsert' | 'update' | 'delete' = 'select';
  private rows: Row[] = [];
  private patch: Json = {};
  private ignoreDuplicates = false;
  private rangeFrom = 0;
  private rangeTo = Infinity;
  private single = false;
  constructor(private table: string) {}
  select(_columns?: string) { return this; }
  /** The first matching row, or null when there is none. */
  maybeSingle() { this.single = true; return this; }
  order() { return this; }
  range(a: number, b: number) { this.rangeFrom = a; this.rangeTo = b; return this; }
  upsert(rows: Row | Row[], opts?: { ignoreDuplicates?: boolean }) { this.op = 'upsert'; this.rows = Array.isArray(rows) ? rows : [rows]; this.ignoreDuplicates = !!opts?.ignoreDuplicates; return this; }
  update(patch: Json) { this.op = 'update'; this.patch = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  in(col: string, vals: string[]) { this.filters.push((r) => vals.includes(String(r[col]))); return this; }
  eq(col: string, val: string) { this.filters.push((r) => String(r[col]) === val); return this; }
  then<T>(res: (v: { data: unknown; error: unknown }) => T, rej?: (e: unknown) => T) {
    const out = this.run();
    const one = this.single && !out.error ? ok(Array.isArray(out.data) ? (out.data[0] ?? null) : (out.data ?? null)) : out;
    return delay(one).then(res, rej);
  }
  private run(): { data: unknown; error: unknown } {
    const db = load();
    if (this.table === 'ai_settings' && !db.ai_missing) {
      // Members read the one settings row; only admins change it.
      const current = aiSettings(db);
      if (this.op === 'select') return ok(isMember() ? [{ id: 'main', ...current }].filter((r) => this.filters.every((f) => f(r as unknown as Row))) : []);
      if (this.op === 'delete') return { data: null, error: { message: 'permission denied for table ai_settings', code: '42501' } };
      if (!isAdmin()) return this.op === 'upsert' ? rls() : ok([]);
      const next: Json = this.op === 'upsert' ? (this.rows[0] ?? {}) : this.patch;
      const model = next.model === undefined ? current.model : (next.model as string | null);
      const limit = next.daily_limit === undefined ? current.daily_limit : Number(next.daily_limit);
      if (model !== null && !AI_MODEL_NAME.test(String(model))) return guardError('new row for relation "ai_settings" violates check constraint "ai_settings_model_check"');
      if (!Number.isInteger(limit) || limit < 0 || limit > 10000) return guardError('new row for relation "ai_settings" violates check constraint "ai_settings_daily_limit_check"');
      db.ai_settings = { model, daily_limit: limit };
      save(db);
      return ok(null);
    }
    if (this.table === 'ai_usage' && !db.ai_missing) {
      // Read-only. Admins see every row, a member only their own; the functions are the only way to write.
      if (this.op !== 'select') return { data: null, error: { message: 'permission denied for table ai_usage', code: '42501' } };
      const me = sessionEmail()?.toLowerCase() ?? '';
      return ok((db.ai_usage ?? []).filter((u) => (isAdmin() || (isMember() && u.email === me)) && this.filters.every((f) => f(u as unknown as Row))));
    }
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

function rpc(name: string, p: Json): Promise<{ data: unknown; error: unknown; status?: number }> {
  // A test can set this to stand in for "no connection": the real client reports a failed request this way.
  if (localStorage.getItem('fake-supabase-offline')) return delay({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 });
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
    // The assistant's functions (schema.sql, "6b. Assistant"). Missing when a test says the update has not been run.
    case 'ai_status': {
      if (db.ai_missing) break;
      const me = sessionEmail()?.toLowerCase() ?? '';
      if (!isMember()) return delay(ok({ member: false, admin: false, limit: 0, used: 0 }));
      return delay(ok({ member: true, admin: isAdmin(), limit: aiSettings(db).daily_limit, used: aiUsedToday(db, me) }));
    }
    case 'ai_begin': {
      if (db.ai_missing) break;
      const me = sessionEmail()?.toLowerCase() ?? '';
      if (!isMember()) return delay(ok({ allowed: false, reason: 'not_member', limit: 0, used: 0, admin: false }));
      const limit = aiSettings(db).daily_limit;
      const used = aiUsedToday(db, me);
      if (used >= limit) return delay(ok({ allowed: false, reason: 'limit', limit, used, admin: isAdmin() }));
      const model = aiModelOf(p.p_model);
      const usage = (db.ai_usage ??= []);
      let row = usage.find((u) => u.day === aiDay() && u.email === me && u.model === model);
      if (!row) usage.push((row = { day: aiDay(), email: me, model, requests: 0, finished: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }));
      row.requests += 1;
      const ticket = crypto.randomUUID();
      (db.ai_tickets ??= []).push({ ticket, day: aiDay(), email: me, model });
      save(db);
      return delay(ok({ allowed: true, reason: 'ok', limit, used: used + 1, admin: isAdmin(), ticket }));
    }
    case 'ai_finish': {
      if (db.ai_missing) break;
      const me = sessionEmail()?.toLowerCase() ?? '';
      if (!isMember()) return delay(ok(null));
      // A ticket works once, for the person it was given to; it says which row the numbers go to.
      const at = (db.ai_tickets ?? []).findIndex((t) => t.ticket === p.p_ticket && t.email === me);
      if (at < 0) return delay(ok(null));
      const [held] = db.ai_tickets!.splice(at, 1);
      const row = (db.ai_usage ?? []).find((u) => u.day === held.day && u.email === me && u.model === held.model);
      if (row && p.p_answered === false) {
        if (row.requests > row.finished) row.requests -= 1;
      } else if (row) {
        // Capped at what one request can use: 3,000,000 read in all, 96,000 written.
        const input = clamp(p.p_input_tokens, 3_000_000);
        const read = clamp(p.p_cache_read_tokens, 3_000_000 - input);
        const write = clamp(p.p_cache_write_tokens, 3_000_000 - input - read);
        row.finished = Math.min(row.finished + 1, row.requests);
        row.input_tokens += input;
        row.output_tokens += clamp(p.p_output_tokens, 96_000);
        row.cache_read_tokens += read;
        row.cache_write_tokens += write;
      }
      save(db);
      return delay(ok(null));
    }
    case 'ai_usage_summary': {
      if (db.ai_missing) break;
      const me = sessionEmail()?.toLowerCase() ?? '';
      const days = Math.max(1, Math.min(Number(p.p_days ?? 30) || 30, 366));
      const since = aiDay(new Date(Date.now() - days * 86_400_000));
      const totals = new Map<string, Json & { requests: number; requests_today: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number }>();
      for (const u of db.ai_usage ?? []) {
        if (!(isAdmin() || (isMember() && u.email === me)) || u.day <= since) continue;
        const k = `${u.email}\n${u.model}`;
        const t = totals.get(k) ?? { email: u.email, model: u.model, requests: 0, requests_today: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
        t.requests += u.requests;
        if (u.day === aiDay()) t.requests_today += u.requests;
        t.input_tokens += u.input_tokens;
        t.output_tokens += u.output_tokens;
        t.cache_read_tokens += u.cache_read_tokens;
        t.cache_write_tokens += u.cache_write_tokens;
        totals.set(k, t);
      }
      return delay(ok([...totals.values()].sort((a, b) => `${a.email}\n${a.model}`.localeCompare(`${b.email}\n${b.model}`))));
    }
    default:
      break;
  }
  return delay({ data: null, error: { message: `Could not find the function public.${name}`, code: 'PGRST202' } });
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
/**
 * A sign-in token shaped like Supabase's (header.payload.signature), different for every sign-in,
 * so a test can follow one person's token and tell it apart from anyone else's. Nothing here
 * checks the signature; a stand-in database used by a test may read the payload.
 */
function accessToken(email: string): string {
  const part = (v: Json) => btoa(JSON.stringify(v)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: fakeUserId(email), email, role: 'authenticated', aal: 'aal1', session_id: hex(), iat: now, exp: now + 3600 })}.fake-signature-${hex()}`;
}

function setSession(email: string | null, event: string) {
  const fullName = email ? load().names?.[email] : undefined;
  const session = email ? { access_token: accessToken(email), user: { id: fakeUserId(email), email, user_metadata: fullName ? { full_name: fullName } : {} } } : null;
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
