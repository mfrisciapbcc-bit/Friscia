/**
 * The conversation engine: one conversation per browser tab, kept outside React so it carries on
 * while the panel is closed and can be picked up again after a reload.
 *
 * It is a state machine saved to sessionStorage rather than one long-running function, because a
 * proposed change can wait for the person's answer indefinitely:
 *
 *   idle ──send──▶ working ──(look-ups run at once, results go back)──▶ working ...
 *                     │                                   └─ a change is proposed ─▶ waiting
 *                     └─ answer finished / stopped / failed ─▶ idle        waiting ──all decided──▶ working
 *
 * Rules the API holds us to, and how they are kept:
 * - What the model said goes back exactly as it came (thinking blocks included); the history is
 *   only ever added to. The one exception is a refused request, whose unanswered tail is dropped
 *   as the API documentation asks.
 * - Every result for one assistant turn goes back in a single user message.
 * - Instructions and tool list never change (see instructions.ts and toolset.ts); what does change
 *   (date, person, page) travels in the person's own message.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { aiModel } from '../lib/aiModels';
import { assistantAuth, supabaseAnswers } from '../lib/backend';
import { todayISO } from '../lib/format';
import type { StoreApi } from '../lib/store';
import { companyById, contactById } from '../lib/store';
import { getTool, recordIdent } from '../lib/tools';
import { prepareChange, type ChangeName, type ChangePreview } from './changes';
import { ToolError, findProject, findRecord, findTool, projectLabel, type Json, type World } from './data';
import { SYSTEM } from './instructions';
import { CHAT_KEY, forgetChats, writeMeta } from './meta';
import { loadAiSettings, relayUrl } from './settings';
import { API_TOOLS, activityLine, checkInput, isChangeName, isToolName, runRead } from './toolset';

type Sdk = typeof import('@anthropic-ai/sdk');
let sdk: Sdk | null = null;
let sdkLoading: Promise<Sdk> | null = null;

/**
 * The SDK that talks to the AI service is the heaviest part of the assistant, so it is fetched as
 * its own file. Fetching starts as soon as this file loads, which is when the panel first opens.
 */
function loadSdk(): Promise<Sdk> {
  sdkLoading ??= import('@anthropic-ai/sdk').then(
    (m) => (sdk = m),
    (e) => {
      sdkLoading = null;
      throw e;
    },
  );
  return sdkLoading;
}
void loadSdk().catch(() => undefined);

type MessageParam = Anthropic.Beta.BetaMessageParam;
type BlockParam = Anthropic.Beta.BetaContentBlockParam;
type Message = Anthropic.Beta.BetaMessage;

export type NoticeAction = 'retry' | 'continue' | 'new' | 'team' | 'signout';

export interface ChangeItem {
  id: string;
  kind: 'change';
  callId: string;
  name: ChangeName;
  input: Json;
  state: 'pending' | 'approved' | 'declined' | 'failed';
  /** What the card said when it was proposed, and then when it was decided. */
  preview: ChangePreview;
  /** Why an approved change was not made: the item had changed underneath it, or the app could not save it. */
  reason?: 'changed' | 'save';
  link?: string;
}

export type Item =
  | { id: string; kind: 'user'; text: string }
  | { id: string; kind: 'assistant'; text: string; live?: boolean; stopped?: boolean }
  | { id: string; kind: 'activity'; text: string; ok: boolean }
  | ChangeItem
  | { id: string; kind: 'notice'; tone: 'error' | 'info'; text: string; actions: NoticeAction[] };

export type Status = 'idle' | 'working' | 'waiting';

interface Call {
  id: string;
  name: string;
  result?: { content: string; is_error?: boolean };
}

interface Saved {
  v: 1;
  owner: string;
  fingerprint: string;
  history: MessageParam[];
  items: Item[];
  calls: Call[] | null;
  status: Status;
  canRetry: boolean;
  notes: string[];
  tokens: number;
  warned: boolean;
  full: boolean;
  turnStart: number;
  turnChanges: string[];
}

export interface Banner {
  text: string;
  actions: NoticeAction[];
}

export interface View {
  items: Item[];
  status: Status;
  canRetry: boolean;
  /** The conversation has used up its room; only a new chat can carry on. */
  full: boolean;
  /** The app was updated under this conversation; only a new chat can carry on. */
  outdated: boolean;
  /** Said to screen readers when something finishes or needs the person. */
  announce: string;
  /** A setup problem found before the person asks anything. */
  banner: Banner | null;
  /** How much of today's allowance is used, shown only when it is nearly gone. */
  allowance: string;
}

const MAX_TOKENS = 32000;
const MAX_ROUNDS = 30;
const WARN_AT = 200_000;
const FULL_AT = 900_000;
const KEY = CHAT_KEY;

const SYSTEM_BLOCKS = [{ type: 'text' as const, text: SYSTEM, cache_control: { type: 'ephemeral' as const } }];

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

/** Changes whenever the instructions or the tool list do. A saved conversation is tied to the one it started with. */
const FINGERPRINT = hash(SYSTEM + JSON.stringify(API_TOOLS));

const DECLINED = 'The person chose "Don\'t do it", so this change was NOT made. Do not propose it again unless they ask. If it is not clear why, ask what they would like instead.';
const SUPERSEDED = 'The person did not approve this change; they sent a new message instead, so it was NOT made. Read their new message and go from there.';
const CUT_OFF = 'This call was not run because your reply was cut off before it was complete. Nothing was looked up or changed.';
const NOT_RUN = 'This call was not run because your reply ended without waiting for its result. Nothing was looked up or changed.';

/**
 * The assistant's reply as it goes back into the history: exactly as it came, except after a
 * server-side fallback part-way through. Then the reply holds what the declined model had started
 * (thinking and tool calls) before the last `fallback` block, and the API asks for those to be left
 * out (text stays, and the fallback block stays exactly where it was). Tool calls left out are never
 * run and get no result. See the SDK's BetaFallbackBlockParam and the refusals-and-fallback guide.
 */
export function echoable(content: Message['content']): BlockParam[] {
  let boundary = -1;
  content.forEach((b, i) => {
    if (b.type === 'fallback') boundary = i;
  });
  const blocks = content as unknown as BlockParam[];
  if (boundary < 0) return [...blocks];
  const keep = new Set(['text', 'fallback']);
  // A server tool call is kept only with its result; this app uses no server tools, so any is left out.
  return blocks.filter((b, i) => i >= boundary || keep.has(b.type));
}

let seq = 0;
const newId = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

function blank(owner: string): Saved {
  return { v: 1, owner, fingerprint: FINGERPRINT, history: [], items: [], calls: null, status: 'idle', canRetry: false, notes: [], tokens: 0, warned: false, full: false, turnStart: 0, turnChanges: [] };
}

function clean(text: string, max = 80): string {
  return text.replace(/[<>\r\n]+/g, ' ').trim().slice(0, max);
}

function plain(markdown: string): string {
  return markdown
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function textOf(message: Pick<Message, 'content'>): string {
  return message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n');
}

/** Raised inside a run when the person pressed Stop. */
class Stopped extends Error {}

interface Explained {
  text: string;
  actions: NoticeAction[];
  /** True when this is about setup rather than this one request. */
  setup?: boolean;
}

/** Put a failure into plain words with a next step. Never shows a status code or a raw error. */
export function explain(err: unknown, isAdmin: boolean): Explained {
  const Client = sdk?.default;
  if (Client && err instanceof Client.APIError) {
    const body = (typeof err.error === 'object' && err.error !== null ? err.error : {}) as { type?: string; relay?: string; limit?: number; request_id?: string; error?: { type?: string; message?: string } };
    const message = String(body.error?.message ?? '');
    const relay = body.relay;
    const type: string | null = err.type;
    /** Shaped like an error from Anthropic itself (passed through by the relay), not from Supabase in front of it. */
    const fromAnthropic = body.type === 'error' && typeof body.error?.type === 'string' && !relay;
    if (relay === 'not_signed_in') {
      return { text: 'Your sign-in has expired, so the assistant could not answer. Sign out and back in, then ask again.', actions: ['retry', 'signout'] };
    }
    if (err.status === 401) {
      // Not from the relay (it marks every 401 of its own, and turns Anthropic's into key_rejected): Supabase
      // turned the request away before the relay ran, usually because its own sign-in check is still on.
      return isAdmin
        ? { text: 'Supabase turned the request away before it reached the assistant. Sign out and back in; if that does not fix it, check the assistant setup on the Team page (step 4).', actions: ['signout', 'team'] }
        : { text: 'Supabase turned the request away before it reached the assistant. Sign out and back in; if that does not fix it, ask a team admin to check the assistant setup.', actions: ['retry', 'signout'] };
    }
    if (relay === 'not_on_team') {
      return { text: 'You are signed in, but you are not on this team yet, so the assistant is not available to you. Ask a team admin to add you.', actions: [], setup: true };
    }
    if (relay === 'daily_limit' && body.limit === 0) {
      // An admin set the limit to 0, which pauses the assistant for everyone.
      return isAdmin
        ? { text: 'The assistant is paused, because the daily limit on the Team page is set to 0. Raise it there to turn the assistant back on.', actions: ['team'], setup: true }
        : { text: 'The assistant is paused for now. Ask a team admin to turn it back on.', actions: [], setup: true };
    }
    if (relay === 'daily_limit') {
      // The allowance is each person's own, not the team's, and every look-up uses one request.
      const mine = typeof body.limit === 'number' ? `all ${body.limit} of your assistant requests` : 'all your assistant requests';
      return {
        text: `You have used ${mine} for today. Each look-up the assistant makes counts as one. It resets tomorrow.${isAdmin ? " You can raise each person's daily limit on the Team page." : ''}`,
        actions: isAdmin ? ['team'] : [],
      };
    }
    if (err.status === 404 && fromAnthropic) {
      // Anthropic's own "not found": the chosen model is not available to the team's AI account.
      return isAdmin
        ? { text: "The AI model chosen for the assistant is not available on the team's AI account. Choose another model on the Team page.", actions: ['team'] }
        : { text: "The AI model chosen for the assistant is not available on the team's AI account. Ask a team admin to choose another one on the Team page.", actions: [] };
    }
    if (relay === 'not_set_up' || err.status === 404) {
      return isAdmin
        ? { text: 'The assistant is not set up yet. The setup steps are on the Team page.', actions: ['team'], setup: true }
        : { text: 'The assistant is not set up yet. Ask a team admin to finish setting it up.', actions: [], setup: true };
    }
    if (relay === 'key_rejected') {
      return isAdmin
        ? { text: "The AI service did not accept the team's AI key, so the assistant could not answer. Check the key on the Team page.", actions: ['team', 'retry'] }
        : { text: "The AI service did not accept the team's AI key, so the assistant could not answer. Ask a team admin to check the key on the Team page.", actions: ['retry'] };
    }
    if (err.status === 413 || type === 'request_too_large' || /prompt is too long/i.test(message)) {
      return { text: 'This conversation has grown too long to send. Start a new chat to carry on.', actions: ['new'] };
    }
    if (relay === 'bad_request') {
      const hint = isAdmin && !/Team page/.test(message) ? ' If it keeps happening, check the model chosen on the Team page.' : '';
      return { text: `The assistant could not send that. ${message || 'The request was not accepted.'}${hint}`, actions: isAdmin ? ['retry', 'team'] : ['retry', 'new'] };
    }
    if (err.status === 402 || type === 'billing_error' || /credit balance/i.test(message)) {
      return isAdmin
        ? { text: "The team's AI account is out of credit, so the assistant could not answer. Add credit in the Anthropic console, then try again.", actions: ['retry'] }
        : { text: "The team's AI account is out of credit, so the assistant could not answer. Ask a team admin to top it up.", actions: ['retry'] };
    }
    if (err instanceof Client.APIConnectionTimeoutError) {
      return { text: 'The AI service took too long to respond. Try again.', actions: ['retry'] };
    }
    if (err instanceof Client.APIConnectionError) {
      return typeof navigator !== 'undefined' && navigator.onLine === false
        ? { text: 'You are offline, so the assistant could not answer. Check your connection and try again.', actions: ['retry'] }
        : { text: 'The assistant could not be reached. Check your connection and try again.', actions: ['retry'] };
    }
    if (err.status === 429 || type === 'rate_limit_error') {
      return { text: 'The AI service is handling a lot of requests right now. Wait a minute and try again.', actions: ['retry'] };
    }
    if (err.status !== undefined && err.status >= 500 && err.status !== 529 && type === 'api_error' && !relay && !body.request_id && !err.requestID && message && message.length <= 200) {
      // A passing problem the relay itself reports (the team database or the AI service could not be
      // reached), in a plain sentence written to be shown. Anthropic's own errors carry a request id.
      return { text: message, actions: ['retry'] };
    }
    if (type === 'overloaded_error' || type === 'api_error' || type === 'timeout_error' || (err.status !== undefined && err.status >= 500)) {
      return { text: 'The AI service is busy right now. Try again in a moment.', actions: ['retry'] };
    }
    if (err.status === 403 || type === 'permission_error') {
      return { text: `The AI service would not accept this request.${isAdmin ? " Check the team's AI key on the Team page." : ' Ask a team admin to check the assistant setup on the Team page.'}`, actions: isAdmin ? ['team', 'retry'] : ['retry'] };
    }
    return { text: 'Something in this conversation could not be sent. Try again. If it keeps happening, start a new chat.', actions: ['retry', 'new'] };
  }
  return { text: 'The answer was interrupted and could not be finished. Check your connection and try again.', actions: ['retry'] };
}

/**
 * Like explain(), but when nothing came back at all it first asks whether the team's Supabase
 * answers. If it does, the connection is fine and it is the assistant's function that is missing or
 * closed off: Supabase's own "not found" for a function that was never added carries nothing a
 * browser may read, so it looks just like a lost connection.
 */
async function explainFailure(err: unknown, isAdmin: boolean): Promise<Explained> {
  const said = explain(err, isAdmin);
  const Client = sdk?.default;
  const unanswered = !!Client && err instanceof Client.APIConnectionError && !(err instanceof Client.APIConnectionTimeoutError);
  if (!unanswered || (typeof navigator !== 'undefined' && navigator.onLine === false) || !(await supabaseAnswers())) return said;
  return isAdmin
    ? { text: 'The assistant is not answering. It may not be set up yet. Press Check connection on the Team page to see what to do.', actions: ['team', 'retry'], setup: true }
    : { text: 'The assistant is not answering. It may not be set up yet. Ask a team admin to check it on the Team page.', actions: ['retry'], setup: true };
}

class Engine {
  private c: Saved = blank('');
  private store: StoreApi | null = null;
  private listeners = new Set<() => void>();
  private stream: ReturnType<Anthropic['beta']['messages']['stream']> | null = null;
  private stopping = false;
  private running = false;
  private outdated = false;
  private announce = '';
  private banner: Banner | null = null;
  private allowance = '';
  private healthAt = 0;
  /** Goes up whenever the conversation is replaced, so a run that is still unwinding can tell it is no longer wanted. */
  private epoch = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private view: View = this.makeView();

  // ── React plumbing ────────────────────────────────────────────────────────

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getView = (): View => this.view;

  private makeView(): View {
    return { items: this.c.items, status: this.c.status, canRetry: this.c.canRetry, full: this.c.full, outdated: this.outdated, announce: this.announce, banner: this.banner, allowance: this.allowance };
  }

  private emit(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.view = this.makeView();
    for (const fn of this.listeners) fn();
  }

  /** While text is streaming, redraw at most about 25 times a second. */
  private emitSoon(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => this.emit(), 40);
  }

  // ── Who is signed in, and their saved conversation ────────────────────────

  /** Called by the panel on every render so the engine always holds the store as it is now. */
  attach(store: StoreApi): void {
    this.store = store;
    const owner = store.team?.email ?? '';
    if (owner && owner !== this.c.owner) this.load(owner);
  }

  private load(owner: string): void {
    this.abandon();
    this.reset(owner);
    try {
      // A conversation belongs to one person. Anyone else's, left behind in this tab, is thrown away.
      forgetChats(owner);
      const raw = sessionStorage.getItem(KEY + owner);
      const saved = raw ? (JSON.parse(raw) as Saved) : null;
      if (saved && saved.v === 1 && saved.owner === owner && Array.isArray(saved.history) && Array.isArray(saved.items)) {
        this.c = saved;
        this.outdated = saved.fingerprint !== FINGERPRINT && saved.history.length > 0;
        // The page was reloaded in the middle of an answer: keep what had been said, as if Stop had been pressed.
        if (saved.status === 'working') this.settleInterrupted('The page was reloaded while you were answering, so your last reply was cut off.');
      }
    } catch {
      this.c = blank(owner);
    }
    this.emit();
    this.saveMeta();
  }

  private save(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.c.owner) return;
    try {
      if (this.c.history.length || this.c.items.length) sessionStorage.setItem(KEY + this.c.owner, JSON.stringify(this.c));
      else sessionStorage.removeItem(KEY + this.c.owner);
    } catch {
      // Storage is full or switched off. The chat carries on in memory; drop the stale copy so a
      // reload does not bring back an older version of this conversation.
      try {
        sessionStorage.removeItem(KEY + this.c.owner);
      } catch {
        /* nothing more to do */
      }
    }
    this.saveMeta();
  }

  private saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.save(), 500);
  }

  /** A few bytes the launcher can read without loading this file: is there a chat, and does it need the person? */
  private saveMeta(): void {
    if (this.c.owner) writeMeta(this.c.owner, { active: this.c.items.length > 0, attention: this.c.status === 'waiting' });
  }

  /**
   * Start from nothing for `owner`: the conversation and everything shown around it. The words for
   * screen readers, the setup notice and the allowance line belong to whoever was signed in, so
   * they go too, and the setup check runs again for the new person.
   */
  private reset(owner: string): void {
    this.c = blank(owner);
    this.outdated = false;
    this.announce = '';
    this.banner = null;
    this.allowance = '';
    this.healthAt = 0;
  }

  /** Drop whatever is in flight. The run notices the new epoch and leaves the conversation alone. */
  private abandon(): void {
    this.epoch++;
    this.stream?.abort();
    this.stream = null;
    this.running = false;
    this.stopping = false;
  }

  /**
   * The panel is going away. Stop talking to the AI service on this person's behalf. If they signed
   * out, nothing of theirs is left behind in this tab: not on screen, not for a screen reader, not
   * in storage.
   */
  detach(): void {
    if (this.running) this.stop();
    this.store = null;
    const owner = this.c.owner;
    void assistantAuth()
      .catch(() => null)
      .then((auth) => {
        // Still signed in (the app is only reloading its data): keep the conversation for when the panel returns.
        if (auth || this.store || this.c.owner !== owner) return;
        this.abandon();
        this.reset('');
        forgetChats();
        this.emit();
      });
  }

  // ── Small helpers ─────────────────────────────────────────────────────────

  private world(s: StoreApi = this.store!): World {
    return { data: s.data, userId: s.userId, today: todayISO(), ctx: s.ctx };
  }

  private isAdmin(): boolean {
    return !!this.store?.team?.isAdmin;
  }

  private setItems(next: Item[]): void {
    this.c.items = next;
  }

  private add(item: Item): void {
    this.c.items = [...this.c.items, item];
  }

  private patchItem(id: string, patch: Partial<Item>): void {
    this.c.items = this.c.items.map((it) => (it.id === id ? ({ ...it, ...patch } as Item) : it));
  }

  private notice(tone: 'error' | 'info', text: string, actions: NoticeAction[]): void {
    this.add({ id: newId(), kind: 'notice', tone, text, actions });
    this.announce = text;
  }

  /** Add to the conversation as the person. If their last message was never answered, the new blocks join it. */
  private pushUser(blocks: BlockParam[]): void {
    const last = this.c.history[this.c.history.length - 1];
    if (last && last.role === 'user') {
      const existing: BlockParam[] = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
      this.c.history[this.c.history.length - 1] = { role: 'user', content: [...existing, ...blocks] };
    } else this.c.history.push({ role: 'user', content: blocks });
  }

  /** The note the app adds to the person's message: the things that change and so must not be in the instructions. */
  private contextBlock(path: string): string {
    const w = this.world();
    const team = this.store?.team;
    const now = new Date();
    const lines = [`Today: ${now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} (${w.today})`];
    const me = contactById(w.data, w.userId);
    const company = me ? companyById(w.data, me.companyId) : undefined;
    const name = clean(me?.name || team?.name || team?.email || 'A team member');
    let who = `Asking: ${name}`;
    if (me?.title) who += `, ${clean(me.title)}`;
    if (company) who += ` at ${clean(company.name)}`;
    who += me ? ` (contact id ${me.id})` : ' (not linked to a person in the directory yet, so "me" and ball-in-court look-ups for them will not work; they can link themselves on the Settings page)';
    if (team?.isAdmin) who += '; a team admin';
    lines.push(who);
    lines.push(`On screen: ${this.screen(w, path)}`);
    for (const n of this.c.notes) lines.push(`Note: ${n}`);
    return `<context>\n${lines.join('\n')}\n</context>`;
  }

  private screen(w: World, path: string): string {
    const parts = path.split('/').filter(Boolean);
    if (parts[0] === 'p' && parts[1]) {
      const p = w.data.projects.find((x) => x.id === parts[1]);
      if (!p) return 'a project page';
      let s = `project ${clean(projectLabel(p))} (id ${p.id})`;
      const tool = getTool(parts[2]);
      if (tool) {
        s += `, ${tool.name} (tool ${tool.key})`;
        const r = parts[3] ? (w.data.records[tool.key] ?? []).find((x) => x.id === parts[3]) : undefined;
        if (r) s += `, looking at ${clean(recordIdent(tool, r))} (id ${r.id})`;
        else if (parts[3] === 'new') s += ', filling in a new one';
        else s += ', the list';
      } else if (parts[2] === 'directory') s += ', the project directory';
      else if (parts[2] === 'settings') s += ', the project settings';
      else s += ', the project home page';
      return s;
    }
    if (!parts.length) return 'the list of all projects';
    if (parts[0] === 'directory') return 'the company directory';
    if (parts[0] === 'settings') return 'the Settings page';
    if (parts[0] === 'team') return 'the Team page';
    if (parts[0] === 'projects') return 'the new project form';
    return 'a page of the app';
  }

  // ── What the person can do ────────────────────────────────────────────────

  /** Ask something. `path` is the page behind the panel, e.g. "/p/abc/rfis". */
  send(text: string, path: string): void {
    const said = text.trim();
    if (!said || !this.store || this.running || this.c.full || this.outdated) return;
    const blocks: BlockParam[] = [];
    if (this.c.status === 'waiting' && this.c.calls) {
      // Typing instead of answering the cards counts as "don't do it" for every card still waiting.
      for (const call of this.c.calls) if (!call.result) call.result = { content: SUPERSEDED };
      this.setItems(this.c.items.map((it) => (it.kind === 'change' && it.state === 'pending' ? { ...it, state: 'declined' } : it)));
      blocks.push(...this.resultBlocks(this.c.calls));
      this.c.calls = null;
    } else {
      this.c.turnStart = this.c.history.length - (this.c.history[this.c.history.length - 1]?.role === 'user' ? 1 : 0);
      this.c.turnChanges = [];
    }
    blocks.push({ type: 'text', text: this.contextBlock(path) }, { type: 'text', text: said });
    this.c.notes = [];
    this.pushUser(blocks);
    this.add({ id: newId(), kind: 'user', text: said });
    void this.run();
  }

  stop(): void {
    if (!this.running) return;
    this.stopping = true;
    this.stream?.abort();
  }

  retry(): void {
    if (this.running || !this.c.canRetry || this.c.history[this.c.history.length - 1]?.role !== 'user') return;
    void this.run();
  }

  newChat(): void {
    this.abandon();
    const owner = this.c.owner;
    this.c = blank(owner);
    this.outdated = false;
    this.announce = 'New chat started.';
    this.save();
    this.emit();
    // A good moment to look again at whether the assistant is set up.
    this.healthAt = 0;
    void this.checkSetup();
  }

  /**
   * What an approval card should say right now, from the item as it is at this moment. The card
   * passes the store it is being drawn with: the engine's own copy is only updated after a redraw,
   * so a teammate's edit arriving in one update would otherwise be shown one step late.
   */
  preview(item: ChangeItem, store: StoreApi | null = this.store): { preview: ChangePreview; stale: boolean; gone: 'item' | 'project' | null } {
    if (item.state !== 'pending' || !store) return { preview: item.preview, stale: false, gone: null };
    const w = this.world(store);
    try {
      return { preview: prepareChange(w, item.name, item.input).preview, stale: false, gone: null };
    } catch {
      // The item was changed or deleted after this was proposed. Show what was proposed, marked as no longer possible.
      return { preview: item.preview, stale: true, gone: this.gone(w, item) };
    }
  }

  /** Whether what a waiting card is about has been deleted since it was proposed. */
  private gone(w: World, item: ChangeItem): 'item' | 'project' | null {
    const exists = (fn: () => unknown) => {
      try {
        fn();
        return true;
      } catch (e) {
        // A name that now matches two things is not a deletion.
        return !(e instanceof ToolError) || e.ambiguous;
      }
    };
    const input = item.input;
    if (item.name === 'update_item' || item.name === 'add_comment') {
      if (!exists(() => findRecord(w.data, findTool(String(input.tool)), String(input.id)))) return 'item';
    } else if (!exists(() => findProject(w.data, String(input.project)))) return 'project';
    return null;
  }


  decide(itemId: string, approve: boolean): void {
    if (this.c.status !== 'waiting' || this.running) return;
    this.settle(itemId, approve);
    this.afterDecision();
  }

  async approveAll(): Promise<void> {
    if (this.c.status !== 'waiting' || this.running) return;
    this.running = true;
    try {
      const pending = this.c.items.filter((it): it is ChangeItem => it.kind === 'change' && it.state === 'pending');
      for (const item of pending) {
        this.settle(item.id, true);
        this.emit();
        // Let the store take the change in before the next one, so each is applied on top of the last.
        await new Promise((r) => setTimeout(r, 80));
      }
    } finally {
      this.running = false;
    }
    this.afterDecision();
  }

  private settle(itemId: string, approve: boolean): void {
    const item = this.c.items.find((it): it is ChangeItem => it.kind === 'change' && it.id === itemId);
    const call = this.c.calls?.find((x) => x.id === item?.callId);
    if (!item || !call || item.state !== 'pending' || !this.store) return;
    if (!approve) {
      call.result = { content: DECLINED };
      this.patchItem(item.id, { state: 'declined', preview: this.preview(item).preview });
      this.save();
      return;
    }
    try {
      const prepared = prepareChange(this.world(), item.name, item.input);
      const applied = prepared.apply(this.store);
      call.result = { content: JSON.stringify({ approved: true, ...applied.result }) };
      this.c.turnChanges.push(prepared.preview.heading);
      this.patchItem(item.id, { state: 'approved', preview: prepared.preview, link: applied.link ?? prepared.preview.link });
    } catch (e) {
      const changed = e instanceof ToolError;
      call.result = { content: changed ? `This change could NOT be made, because things changed after you proposed it: ${e.message}` : 'The person approved this change, but the app could not save it. It was NOT made.', is_error: true };
      this.patchItem(item.id, { state: 'failed', reason: changed ? 'changed' : 'save' });
    } finally {
      // Saved at once, card by card: if the page is reloaded part-way through "Approve all", the
      // cards come back as they really are, and a change already made is never offered again.
      this.save();
    }
  }

  private afterDecision(): void {
    const calls = this.c.calls;
    if (calls && calls.every((x) => x.result)) {
      this.pushUser(this.resultBlocks(calls));
      this.c.calls = null;
      void this.run();
      return;
    }
    this.save();
    this.emit();
  }

  private resultBlocks(calls: Call[]): BlockParam[] {
    return calls.map((x) => ({ type: 'tool_result' as const, tool_use_id: x.id, content: x.result?.content ?? DECLINED, ...(x.result?.is_error ? { is_error: true } : {}) }));
  }

  // ── The loop ──────────────────────────────────────────────────────────────

  private async run(): Promise<void> {
    if (this.running || !this.store) return;
    const epoch = this.epoch;
    this.running = true;
    this.stopping = false;
    this.c.status = 'working';
    this.c.canRetry = false;
    // An old problem is replaced by this attempt.
    const last = this.c.items[this.c.items.length - 1];
    if (last?.kind === 'notice' && last.tone === 'error') this.setItems(this.c.items.slice(0, -1));
    this.announce = '';
    this.save();
    this.emit();

    try {
      const settings = await loadAiSettings();
      const model = aiModel(settings.model);
      let pauses = 0;
      let rounds = 0;
      for (;;) {
        const message = await this.request(model, epoch);
        this.c.tokens = message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0) + message.usage.output_tokens;
        const next = this.handle(message);
        // A turn that keeps looking things up without ever answering is stopped rather than left to run on.
        if (next === 'again' && (++rounds >= MAX_ROUNDS || (message.stop_reason === 'pause_turn' && ++pauses > 5))) {
          this.notice('error', 'That took more steps than expected and was stopped. Ask again, perhaps for one thing at a time.', ['retry']);
          this.c.canRetry = true;
          break;
        }
        if (next !== 'again') break;
        this.save();
        this.emit();
      }
    } catch (err) {
      if (epoch !== this.epoch) return;
      if (err instanceof Stopped || this.stopping) this.settleInterrupted('The person pressed Stop while you were answering, so your last reply was cut off where they stopped it.');
      else await this.fail(err, epoch);
    } finally {
      // The conversation this run belonged to has been replaced: nothing here is ours to touch.
      if (epoch !== this.epoch) return;
      this.stream = null;
      this.running = false;
      this.stopping = false;
      if (this.c.status === 'working') this.c.status = 'idle';
      if (this.c.status === 'idle' && !this.c.canRetry) this.checkLength();
      this.save();
      this.emit();
      // Near the daily limit the count is on screen: bring it up to date after the requests just made.
      if (this.allowance) {
        this.healthAt = 0;
        void this.checkSetup();
      }
    }
  }

  /**
   * One request, shown as it streams. If the answer dies without the API reporting an error (the
   * connection dropped part-way through, or a tool call arrived garbled) it is asked for again, up
   * to twice. Nothing is run twice by this: look-ups and changes only ever run from a complete reply.
   * Errors the API reports are not retried here: the SDK has already retried the ones worth retrying.
   */
  private async request(model: ReturnType<typeof aiModel>, epoch: number): Promise<Message> {
    let reissues = 0;
    for (;;) {
      const liveId = newId();
      let shown = false;
      let connected = false;
      const Client = (await loadSdk()).default;
      try {
        // A fresh sign-in token for every request: they expire, and a conversation can sit for hours.
        const auth = await assistantAuth();
        if (this.stopping || epoch !== this.epoch) throw new Stopped();
        if (!auth) throw new Client.AuthenticationError(401, { relay: 'not_signed_in' }, 'Not signed in', new Headers());
        const client = new Client({ baseURL: relayUrl(), authToken: auth.token, defaultHeaders: { apikey: auth.apikey }, dangerouslyAllowBrowser: true });
        const stream = client.beta.messages.stream({
          model: model.id,
          max_tokens: MAX_TOKENS,
          output_config: { effort: model.effort },
          system: SYSTEM_BLOCKS,
          tools: API_TOOLS,
          messages: this.c.history,
          cache_control: { type: 'ephemeral' },
          ...(model.supportsFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        });
        this.stream = stream;
        stream.on('connect', () => {
          connected = true;
        });
        stream.on('streamEvent', (event, snapshot) => {
          if (epoch !== this.epoch || event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') return;
          const text = textOf(snapshot);
          if (!shown) {
            shown = true;
            this.add({ id: liveId, kind: 'assistant', text, live: true });
          } else this.patchItem(liveId, { text });
          this.emitSoon();
          this.saveSoon();
        });
        const message = await stream.finalMessage();
        if (epoch !== this.epoch) throw new Stopped();
        // An answer arrived, so whatever setup problem was showing is over.
        this.banner = null;
        // A stream that simply ends early gives a message with no stop reason: treat it as a dropped connection.
        if (!message.stop_reason) throw new Error('The answer stopped arriving.');
        // A refused reply may have streamed some words first; the API says to discard them.
        const text = message.stop_reason === 'refusal' ? '' : textOf(message);
        if (shown && text) this.patchItem(liveId, { text, live: false });
        else if (shown) this.setItems(this.c.items.filter((it) => it.id !== liveId));
        else if (text) this.add({ id: liveId, kind: 'assistant', text });
        return message;
      } catch (err) {
        if (this.stopping || epoch !== this.epoch) throw new Stopped();
        // Whatever was half shown is not part of the conversation; take it off the screen.
        this.setItems(this.c.items.filter((it) => it.id !== liveId));
        this.emit();
        // "Dropped" = the reply had started arriving and then the line went dead. The SDK reports that
        // as a connection error; one raised before any reply began has already been retried by the SDK.
        const dropped = !(err instanceof Client.APIError) || (err instanceof Client.APIConnectionError && connected);
        if (!dropped) throw err;
        if (reissues >= 2) throw new Error('The answer kept being cut off.');
        reissues++;
      }
    }
  }

  /** Decide what a finished response means. Returns 'again' when the loop should send the next request. */
  private handle(message: Message): 'again' | 'done' {
    const content = echoable(message.content);
    const uses = content.filter((b): b is Anthropic.Beta.BetaToolUseBlockParam => b.type === 'tool_use');

    switch (message.stop_reason) {
      case 'refusal': {
        // Declined by the model's safeguards. Following the API documentation, the request that was
        // refused is left out of the conversation so the next question starts from a clean place.
        this.c.history.length = Math.min(this.c.turnStart, this.c.history.length);
        if (this.c.turnChanges.length) this.c.notes.push(`Before an earlier request of theirs went unanswered, these changes were made with the person's approval: ${this.c.turnChanges.join('; ')}.`);
        this.c.calls = null;
        this.notice('info', "I can't help with that request. You can ask it a different way, ask something else, or start a new chat.", ['new']);
        return 'done';
      }
      case 'max_tokens':
      case 'model_context_window_exceeded': {
        // A reply cut off while the model was still thinking ends in a thinking block, possibly an
        // unfinished one with no signature. That cannot be the end of a turn that is sent back.
        while (content.length && ['thinking', 'redacted_thinking'].includes(content[content.length - 1].type)) content.pop();
        if (content.length) this.c.history.push({ role: 'assistant', content });
        // Never run a tool call from a reply that was cut off: it may be incomplete.
        if (uses.length && content.length) this.pushUser(uses.map((u) => ({ type: 'tool_result' as const, tool_use_id: u.id, content: CUT_OFF, is_error: true })));
        if (message.stop_reason === 'max_tokens') {
          this.notice('info', 'That answer was cut short because it reached the length limit. I can carry on from where it stopped.', ['continue']);
        } else {
          this.c.full = true;
          this.notice('info', 'This conversation has become too long for me to keep track of. Start a new chat to carry on.', ['new']);
        }
        return 'done';
      }
      case 'pause_turn':
        if (content.length) this.c.history.push({ role: 'assistant', content });
        return content.length ? 'again' : 'done';
      default:
        break;
    }

    if (!content.length) {
      this.notice('error', 'No answer came back. Try again.', ['retry']);
      this.c.canRetry = true;
      return 'done';
    }
    // Exactly as it came: thinking blocks, text and tool calls, untouched and in order.
    this.c.history.push({ role: 'assistant', content });
    if (message.stop_reason !== 'tool_use') {
      // The reply is finished. A tool call in a reply that did not stop to wait for results is not
      // run; it is answered as not run, so the conversation stays one the API will accept.
      if (uses.length) this.pushUser(uses.map((u) => ({ type: 'tool_result' as const, tool_use_id: u.id, content: NOT_RUN, is_error: true })));
      this.announce = `Assistant: ${plain(textOf(message)).slice(0, 1200)}`;
      return 'done';
    }
    if (!uses.length) return 'done';

    const w = this.world();
    const calls: Call[] = [];
    for (const use of uses) {
      const call: Call = { id: use.id, name: use.name };
      calls.push(call);
      if (!isToolName(use.name)) {
        call.result = { content: `There is no tool called "${use.name}". Use one of: ${API_TOOLS.map((t) => t.name).join(', ')}.`, is_error: true };
        continue;
      }
      const checked = checkInput(use.name, use.input);
      if (!checked.ok) {
        call.result = { content: checked.message, is_error: true };
        continue;
      }
      if (isChangeName(use.name)) {
        try {
          const prepared = prepareChange(w, use.name, checked.input);
          this.add({ id: newId(), kind: 'change', callId: use.id, name: use.name, input: checked.input, state: 'pending', preview: prepared.preview });
        } catch (e) {
          // A proposal that cannot be made goes back to the model to fix. The person is not shown a card for it.
          call.result = { content: e instanceof ToolError ? `This change was not proposed to the person because it cannot be made: ${e.message}` : 'This change could not be checked, so it was not proposed.', is_error: true };
        }
        continue;
      }
      const outcome = runRead(use.name, checked.input, w);
      call.result = { content: outcome.content, ...(outcome.ok ? {} : { is_error: true }) };
      this.add({ id: newId(), kind: 'activity', text: activityLine(use.name, checked.input, w, outcome), ok: outcome.ok });
    }

    if (calls.every((x) => x.result)) {
      // Every result for this turn goes back together, in one message.
      this.pushUser(this.resultBlocks(calls));
      return 'again';
    }
    this.c.calls = calls;
    this.c.status = 'waiting';
    const waiting = calls.filter((x) => !x.result).length;
    this.announce = waiting === 1 ? 'The assistant wants to make a change and needs your approval.' : `The assistant wants to make ${waiting} changes and needs your approval.`;
    return 'done';
  }

  /** Stop, or a reload mid-answer: keep the words that were shown and leave a conversation the API will accept. */
  private settleInterrupted(note: string): void {
    const live = this.c.items.find((it) => it.kind === 'assistant' && it.live);
    const text = live && live.kind === 'assistant' ? live.text.trimEnd() : '';
    if (live && text) {
      // Only the text goes into the record: a half-made tool call or thinking block cannot be sent back.
      this.patchItem(live.id, { text, live: false, stopped: true });
      if (this.c.history[this.c.history.length - 1]?.role === 'user') this.c.history.push({ role: 'assistant', content: [{ type: 'text', text }] });
      this.c.notes.push(note);
    } else {
      if (live) this.setItems(this.c.items.filter((it) => it.id !== live.id));
      this.c.notes.push('The person stopped you before you had answered their last message.');
      this.add({ id: newId(), kind: 'notice', tone: 'info', text: 'Stopped before an answer arrived.', actions: [] });
    }
    this.c.status = this.c.calls ? 'waiting' : 'idle';
    this.announce = 'Stopped.';
  }

  private async fail(err: unknown, epoch: number): Promise<void> {
    const said = await explainFailure(err, this.isAdmin());
    if (epoch !== this.epoch) return;
    this.notice('error', said.text, said.actions);
    this.c.canRetry = said.actions.includes('retry');
    if (said.setup) this.banner = { text: said.text, actions: said.actions.filter((a) => a === 'team') };
  }

  /** Long conversations cost more and slow down. Say so early, and stop before the model's limit. */
  private checkLength(): void {
    if (this.c.full) return;
    if (this.c.tokens >= FULL_AT) {
      this.c.full = true;
      this.notice('info', 'This conversation has reached the length I can keep track of. Start a new chat to carry on.', ['new']);
    } else if (this.c.tokens >= WARN_AT && !this.c.warned) {
      this.c.warned = true;
      this.notice('info', 'This conversation is getting long. For a new subject, starting a new chat keeps answers quick.', ['new']);
    }
  }

  // ── Setup check ───────────────────────────────────────────────────────────

  /** Ask the relay whether the assistant is ready, so a setup problem shows before the first question. */
  async checkSetup(): Promise<void> {
    if (!this.c.owner || Date.now() - this.healthAt < 120_000) return;
    this.healthAt = Date.now();
    // The answer is only wanted for the person (and conversation) that asked for it.
    const epoch = this.epoch;
    try {
      const auth = await assistantAuth();
      if (!auth) return;
      const Client = (await loadSdk()).default;
      const client = new Client({ baseURL: relayUrl(), authToken: auth.token, defaultHeaders: { apikey: auth.apikey }, dangerouslyAllowBrowser: true });
      const h = await client.get<{ member?: boolean; hasKey?: boolean; database?: boolean; limit?: number; usedToday?: number }>('/health', { maxRetries: 0 });
      if (epoch !== this.epoch) return;
      const admin = this.isAdmin();
      this.allowance = '';
      if (h.member === false) this.banner = { text: 'You are signed in, but you are not on this team yet, so the assistant is not available to you. Ask a team admin to add you.', actions: [] };
      else if (h.hasKey === false || h.database === false) {
        this.banner = admin ? { text: 'The assistant is not set up yet. The setup steps are on the Team page.', actions: ['team'] } : { text: 'The assistant is not set up yet. Ask a team admin to finish setting it up.', actions: [] };
      } else if (h.limit === 0) {
        this.banner = admin
          ? { text: 'The assistant is paused, because the daily limit on the Team page is set to 0. Raise it there to turn the assistant back on.', actions: ['team'] }
          : { text: 'The assistant is paused for now. Ask a team admin to turn it back on.', actions: [] };
      } else {
        this.banner = null;
        if (typeof h.limit === 'number' && typeof h.usedToday === 'number' && h.limit > 0) {
          if (h.usedToday >= h.limit) this.allowance = `You have used all ${h.limit} of your assistant requests for today. It resets tomorrow.`;
          else if (h.usedToday >= h.limit * 0.8) this.allowance = `You have ${h.limit - h.usedToday} of your ${h.limit} assistant requests left for today. Each look-up counts as one.`;
        }
      }
    } catch (err) {
      const said = await explainFailure(err, this.isAdmin());
      if (epoch !== this.epoch) return;
      // Only a real setup problem is worth a banner. A hiccup on this check is not; the first question will tell.
      this.banner = said.setup ? { text: said.text, actions: said.actions.filter((a) => a === 'team') } : null;
      if (!said.setup) this.healthAt = 0;
    }
    this.emit();
  }
}

export const engine = new Engine();
