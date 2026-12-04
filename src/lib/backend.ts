import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AppData, Comment, Company, Contact, Project, StoredMarkup, ToolRecord } from './types';
import type { ToolDef } from './tools';
import { AI_MODELS, DEFAULT_AI_MODEL } from './aiModels';

/**
 * Team mode: when the site is built with VITE_SUPABASE_URL and
 * VITE_SUPABASE_ANON_KEY, data lives in a shared Supabase database and
 * people sign in. Without them the app runs in single-user browser mode.
 */
const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const key = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const supabase: SupabaseClient | null = url && key ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } }) : null;
export const TEAM_MODE = supabase !== null;

export type EntityTable = 'projects' | 'companies' | 'contacts' | 'records' | 'app_settings';

interface Row<T = unknown> {
  id: string;
  data: T;
  project_id?: string;
  tool?: string;
}

export interface Member {
  email: string;
  role: 'admin' | 'member';
  added_at: string;
  added_by: string | null;
}

function sb(): SupabaseClient {
  if (!supabase) throw new Error('Team mode is not configured');
  return supabase;
}

export function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return String(e);
}

function check<T extends { error: unknown }>(res: T): T {
  if (res.error) throw res.error;
  return res;
}

const PAGE = 1000;

async function selectAll<T>(table: EntityTable): Promise<Row<T>[]> {
  const out: Row<T>[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb()
      .from(table)
      .select(table === 'records' ? 'id, project_id, tool, data' : 'id, data')
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as Row<T>[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

export function recordFromRow(row: Row<ToolRecord>): ToolRecord {
  return { ...row.data, id: row.id, projectId: row.project_id ?? row.data.projectId, comments: row.data.comments ?? [], attachments: row.data.attachments ?? [] };
}

export function contactFromRow(row: Row<Contact>): Contact {
  return { ...row.data, id: row.id, projectIds: row.data.projectIds ?? [] };
}

/** Load everything the team can see. */
export async function fetchAll(): Promise<AppData> {
  const [projects, companies, contacts, records, settings] = await Promise.all([
    selectAll<Project>('projects'),
    selectAll<Company>('companies'),
    selectAll<Contact>('contacts'),
    selectAll<ToolRecord>('records'),
    selectAll<{ companyName?: string }>('app_settings'),
  ]);
  const byTool: Record<string, ToolRecord[]> = {};
  for (const r of records) (byTool[r.tool ?? ''] ??= []).push(recordFromRow(r));
  return {
    version: 1,
    settings: { currentUserId: '', companyName: settings.find((s) => s.id === 'main')?.data.companyName ?? '' },
    projects: projects.map((r) => ({ ...r.data, id: r.id })),
    companies: companies.map((r) => ({ ...r.data, id: r.id })),
    contacts: contacts.map(contactFromRow),
    records: byTool,
  };
}

/* ---------- writes ---------- */

export async function upsertRows(table: Exclude<EntityTable, 'records'>, items: { id: string }[]) {
  for (let i = 0; i < items.length; i += 500) {
    check(await sb().from(table).upsert(items.slice(i, i + 500).map((d) => ({ id: d.id, data: d }))));
  }
}

export async function upsertRecords(items: { tool: string; r: ToolRecord }[]) {
  for (let i = 0; i < items.length; i += 500) {
    check(await sb().from('records').upsert(items.slice(i, i + 500).map(({ tool, r }) => ({ id: r.id, project_id: r.projectId, tool, data: r }))));
  }
}

/** Insert rows that aren't there yet; rows that already exist are left untouched. */
export async function insertRowsIfAbsent(table: Exclude<EntityTable, 'records'>, items: { id: string }[]) {
  if (!items.length) return;
  check(await sb().from(table).upsert(items.map((d) => ({ id: d.id, data: d })), { onConflict: 'id', ignoreDuplicates: true }));
}

export async function deleteRows(table: EntityTable, ids: string[]) {
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 200) check(await sb().from(table).delete().in('id', ids.slice(i, i + 200)));
}

/** Insert a record and let the server assign its number. Returns the number. */
export async function createRecord(tool: ToolDef, r: ToolRecord): Promise<string> {
  const { data, error } = await sb().rpc('create_record', {
    p_id: r.id,
    p_project_id: r.projectId,
    p_tool: tool.key,
    p_prefix: tool.numberPrefix,
    p_pad: tool.numberPad,
    p_data: r,
  });
  if (error) throw error;
  return String(data);
}

export async function patchRecord(id: string, patch: Record<string, unknown>) {
  check(await sb().rpc('patch_record', { p_id: id, p_patch: patch }));
}

export async function appendComment(id: string, comment: Comment, patch: Record<string, unknown> = {}) {
  check(await sb().rpc('append_comment', { p_id: id, p_comment: comment, p_patch: patch }));
}

/** Adds a markup to a drawing, or replaces the one with the same id, without touching anyone else's. */
export async function upsertMarkup(id: string, markup: StoredMarkup) {
  check(await sb().rpc('upsert_markup', { p_id: id, p_markup: markup }));
}

export async function removeMarkup(id: string, markupId: string) {
  check(await sb().rpc('remove_markup', { p_id: id, p_markup_id: markupId }));
}

export async function saveCompanyName(companyName: string) {
  check(await sb().from('app_settings').upsert({ id: 'main', data: { companyName } }));
}

/* ---------- live updates ---------- */

export interface Change {
  table: EntityTable;
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  row?: Row;
  oldId?: string;
}

/** Subscribe to changes made by anyone on the team. Returns an unsubscribe function. */
export function subscribe(onChange: (c: Change) => void): () => void {
  const channel = sb()
    .channel('groundwork-db')
    .on('postgres_changes', { event: '*', schema: 'public' }, (payload) => {
      const table = payload.table as EntityTable;
      if (!['projects', 'companies', 'contacts', 'records', 'app_settings'].includes(table)) return;
      const oldRow = payload.old as Partial<Row> | undefined;
      onChange({ table, type: payload.eventType, row: payload.eventType === 'DELETE' ? undefined : (payload.new as Row), oldId: oldRow?.id });
    })
    .subscribe();
  return () => void sb().removeChannel(channel);
}

/* ---------- team ---------- */

export async function checkMembership(): Promise<{ member: boolean; admin: boolean }> {
  const [m, a] = await Promise.all([sb().rpc('is_member'), sb().rpc('is_admin')]);
  if (m.error) throw m.error;
  return { member: m.data === true, admin: a.data === true };
}

export async function listMembers(): Promise<Member[]> {
  const { data, error } = await sb().from('members').select('email, role, added_at, added_by').order('email');
  if (error) throw error;
  return (data ?? []) as Member[];
}

/** Put an email on the team as a regular member. Someone already on the team is left exactly as they are. */
export async function addMember(email: string, addedBy: string) {
  check(await sb().from('members').upsert({ email: email.trim().toLowerCase(), role: 'member', added_by: addedBy }, { onConflict: 'email', ignoreDuplicates: true }));
}

/** The database accepted the request but changed no one: they were already removed, or your own access changed. */
const NOTHING_CHANGED = 'Nothing was changed. The team list may be out of date: reload the page and try again.';

/**
 * Give or take away admin rights. The database refuses to make someone an
 * admin before they have created their account, and to demote the last admin.
 */
export async function setMemberRole(email: string, role: Member['role']) {
  const { data } = check(await sb().from('members').update({ role }).eq('email', email).select('email'));
  if (!(data as unknown[] | null)?.length) throw new Error(NOTHING_CHANGED);
}

/** Removing someone also resets the invite link, inside the database, if one is on. */
export async function removeMember(email: string) {
  const { data } = check(await sb().from('members').delete().eq('email', email).select('email'));
  if (!(data as unknown[] | null)?.length) throw new Error(NOTHING_CHANGED);
}

/* ---------- invite link ---------- */

export interface Invite {
  code: string | null;
  set_at: string;
  set_by: string | null;
}

/** `added_by` value the database writes when someone joins through the invite link. */
export const JOINED_BY_INVITE = 'invite link';

const INVITE_KEY = 'groundwork:invite';
const INVITE_PARAM = 'join';
const INVITE_CODE = /^[A-Za-z0-9]{20,64}$/;
/** An opened-but-unused invite is forgotten after this long, so it can't join whoever uses the browser next week. */
const INVITE_TTL_MS = 60 * 60 * 1000;

/** True when the address bar is showing an invite link. */
export function isInviteHash(hash: string): boolean {
  return new RegExp(`^#/?${INVITE_PARAM}=`).test(hash);
}

/**
 * If the page was opened from an invite link (…/#join=CODE), remember the
 * code for this browser for an hour and take it out of the address bar.
 * The code rides in the part of the address after "#", which browsers never
 * send to any server, so it stays out of hosting logs.
 */
export function captureInviteFromUrl(): boolean {
  try {
    const url = new URL(window.location.href);
    if (!isInviteHash(url.hash)) return false;
    let code = '';
    try {
      code = decodeURIComponent(url.hash.slice(url.hash.indexOf('=') + 1)).trim();
    } catch {
      // malformed link: treated as no code
    }
    url.hash = '';
    window.history.replaceState(window.history.state, '', url.toString());
    if (!INVITE_CODE.test(code)) return false;
    localStorage.setItem(INVITE_KEY, JSON.stringify({ code, at: Date.now() }));
    return true;
  } catch {
    // Storage or history unavailable: the person can open the link again.
    return false;
  }
}

export function pendingInvite(): string {
  try {
    const raw = localStorage.getItem(INVITE_KEY);
    if (!raw) return '';
    let saved: { code?: unknown; at?: unknown } = {};
    try {
      saved = JSON.parse(raw) as typeof saved;
    } catch {
      // not ours, or damaged: dropped below
    }
    const fresh = typeof saved.at === 'number' && Date.now() - saved.at >= 0 && Date.now() - saved.at < INVITE_TTL_MS;
    if (typeof saved.code === 'string' && INVITE_CODE.test(saved.code) && fresh) return saved.code;
    localStorage.removeItem(INVITE_KEY);
    return '';
  } catch {
    return '';
  }
}

export function clearPendingInvite(): void {
  try {
    localStorage.removeItem(INVITE_KEY);
  } catch {
    // nothing to clear
  }
}

export function inviteUrl(code: string): string {
  return `${window.location.origin}${window.location.pathname}#${INVITE_PARAM}=${encodeURIComponent(code)}`;
}

/** A fresh, unguessable invite code (120 bits). */
export function newInviteCode(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/** Ask the database to add the signed-in person to the team. True when they are in. */
export async function joinTeam(code: string): Promise<boolean> {
  const { data, error } = await sb().rpc('join_team', { p_code: code });
  if (error) throw error;
  return data === true;
}

/** Admins only. Null when no invite link has ever been set up. */
export async function getInvite(): Promise<Invite | null> {
  const { data, error } = await sb().rpc('get_invite');
  if (error) throw error;
  return (data as Invite | null) ?? null;
}

/** Admins only. Pass a new code to turn the link on or reset it, or null to turn it off. */
export async function setInvite(code: string | null) {
  check(await sb().rpc('set_invite', { p_code: code }));
}

/* ---------- AI assistant ---------- */

/**
 * Where the assistant's relay lives: a small server function in the team's Supabase
 * project. It holds the AI key (the browser never sees it), checks that the caller is
 * on the team, and passes the conversation to the AI service.
 */
export function assistantEndpoint(): string {
  return `${url}/functions/v1/assistant`;
}

/** What the browser sends so the relay can check who is asking. Null when signed out. */
export async function assistantAuth(): Promise<{ token: string; apikey: string } | null> {
  const { data } = await sb().auth.getSession();
  const token = data.session?.access_token;
  return token && key ? { token, apikey: key } : null;
}

export interface AiSettings {
  /** One of the ids in aiModels.ts. */
  model: string;
  /** How many requests each person may send per day. */
  dailyLimit: number;
}

export const DEFAULT_AI_SETTINGS: AiSettings = { model: DEFAULT_AI_MODEL, dailyLimit: 300 };

/** The team's assistant settings, chosen by an admin on the Team page. Falls back to the defaults. */
export async function getAiSettings(): Promise<AiSettings> {
  try {
    const { data, error } = await sb().from('ai_settings').select('model, daily_limit').eq('id', 'main').maybeSingle();
    if (error || !data) return DEFAULT_AI_SETTINGS;
    const row = data as { model?: string | null; daily_limit?: number | null };
    return { model: row.model || DEFAULT_AI_SETTINGS.model, dailyLimit: row.daily_limit ?? DEFAULT_AI_SETTINGS.dailyLimit };
  } catch {
    return DEFAULT_AI_SETTINGS;
  }
}

/** Admins only (the database refuses anyone else). */
export async function saveAiSettings(next: AiSettings): Promise<void> {
  check(await sb().from('ai_settings').upsert({ id: 'main', model: next.model, daily_limit: next.dailyLimit }));
}

/** What the relay's connection check (GET /health) reports. */
export interface AssistantHealth {
  member: boolean;
  admin: boolean;
  /** An AI key has been saved for the function. */
  hasKey: boolean;
  /** Whether Anthropic accepts the key. Null when that was not, or could not be, tested. */
  keyWorks: boolean | null;
  /** The assistant's part of the database is installed. */
  database: boolean;
  /** The model ids the function will pass on. */
  models: string[];
  limit: number;
  usedToday: number;
}

/**
 * Where setting up the assistant has got to, as one answer:
 *   working        everything is connected
 *   paused         everything is connected, but the daily limit is 0, so nobody can use it
 *   not_added      the "assistant" function is not there (the address answers "not found")
 *   no_answer      the team database answers but the function gave nothing a browser may read:
 *                  not added yet, or Supabase's own sign-in check is still switched on for it
 *   sign_in_check  Supabase's own sign-in check turned the request away before the function ran
 *   no_database    the database update has not been run
 *   no_key         the AI key has not been saved
 *   key_rejected   Anthropic does not accept the saved key
 *   key_untested   a key is saved, but Anthropic could not be asked about it just now
 *   out_of_date    the function is an older copy that does not know the current models
 *   signed_out     this browser's sign-in has expired
 *   not_admin      the signed-in person is not an admin any more
 *   unreachable    nothing could be reached (no connection, or Supabase is not answering)
 */
export type AssistantState =
  | 'working'
  | 'paused'
  | 'not_added'
  | 'no_answer'
  | 'sign_in_check'
  | 'no_database'
  | 'no_key'
  | 'key_rejected'
  | 'key_untested'
  | 'out_of_date'
  | 'signed_out'
  | 'not_admin'
  | 'unreachable';

export interface AssistantCheck {
  state: AssistantState;
  health: AssistantHealth | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Does the team's Supabase project answer at all? Tells "the function is missing" apart from "no connection". */
export async function supabaseAnswers(): Promise<boolean> {
  try {
    const res = (await sb().rpc('is_member')) as { error: unknown; status?: number };
    return !res.error || (typeof res.status === 'number' && res.status > 0);
  } catch {
    return false;
  }
}

/** Runs the full connection check, including asking Anthropic whether the saved key works (admins only). */
export async function checkAssistant(): Promise<AssistantCheck> {
  const none = (state: AssistantState): AssistantCheck => ({ state, health: null });
  const auth = await assistantAuth();
  if (!auth) return none('signed_out');

  let res: Response;
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), 30_000);
  try {
    res = await fetch(`${assistantEndpoint()}/health?deep=1`, {
      headers: { authorization: `Bearer ${auth.token}`, apikey: auth.apikey },
      cache: 'no-store',
      signal: giveUp.signal,
    });
  } catch {
    // Nothing a browser is allowed to read came back. If the database answers, the connection is
    // fine and it is the function that is missing or closed off.
    return none((await supabaseAnswers()) ? 'no_answer' : 'unreachable');
  } finally {
    clearTimeout(timer);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // not JSON: handled by the checks below
  }
  const relay = isRecord(body) && typeof body.relay === 'string' ? body.relay : '';
  if (res.status === 404) return none('not_added');
  if (res.status === 401) return none(relay === 'not_signed_in' ? 'signed_out' : 'sign_in_check');
  if (!res.ok || !isRecord(body) || body.ok !== true) return none('unreachable');

  const health: AssistantHealth = {
    member: body.member === true,
    admin: body.admin === true,
    hasKey: body.hasKey === true,
    keyWorks: typeof body.keyWorks === 'boolean' ? body.keyWorks : null,
    database: body.database === true,
    models: Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === 'string') : [],
    limit: typeof body.limit === 'number' ? body.limit : 0,
    usedToday: typeof body.usedToday === 'number' ? body.usedToday : 0,
  };
  const state: AssistantState = !health.admin
    ? 'not_admin'
    : !health.database
      ? 'no_database'
      : !health.hasKey
        ? 'no_key'
        : health.keyWorks === false
          ? 'key_rejected'
          : AI_MODELS.some((m) => !health.models.includes(m.id))
            ? 'out_of_date'
            : health.keyWorks === null
              ? 'key_untested'
              : health.limit === 0
                ? 'paused'
                : 'working';
  return { state, health };
}

/** One person's use of one model over the period asked for. */
export interface AiUsageRow {
  email: string;
  model: string;
  /** Requests counted against the daily limit. */
  requests: number;
  requestsToday: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** Usage for the last so-many days. Admins get everyone's; anyone else only their own (the database decides). */
export async function getAiUsage(days = 30): Promise<AiUsageRow[]> {
  const { data, error } = await sb().rpc('ai_usage_summary', { p_days: days });
  if (error) throw error;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
  return (Array.isArray(data) ? data : []).filter(isRecord).map((r) => ({
    email: String(r.email ?? ''),
    model: String(r.model ?? ''),
    requests: n(r.requests),
    requestsToday: n(r.requests_today),
    inputTokens: n(r.input_tokens),
    outputTokens: n(r.output_tokens),
    cacheReadTokens: n(r.cache_read_tokens),
    cacheWriteTokens: n(r.cache_write_tokens),
  }));
}
