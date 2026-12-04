// Groundwork assistant: the relay between the app and the AI service.
//
// This one file is a Supabase Edge Function named "assistant". To install or
// update it: Supabase dashboard > Edge Functions > open (or create) the
// function called "assistant" > paste this whole file > Deploy. Step-by-step
// instructions are in DEPLOY.md, "Turn on the assistant".
//
// What it does
//   The browser never sees the AI key. The app sends each conversation here,
//   together with the signed-in person's own sign-in. This function
//     1. asks the team database who that is, whether they are on the team and
//        whether they are under today's limit (the database function ai_begin
//        does all of that, and counts the request, in one step);
//     2. checks the request is an ordinary chat on an allowed model;
//     3. adds the AI key and passes the request to Anthropic;
//     4. streams the answer straight back, and afterwards tells the database
//        how many tokens it used (ai_finish) so the Team page can show usage.
//
// Settings (Edge Functions > Secrets)
//   ANTHROPIC_API_KEY   the AI key. The only thing the owner has to add.
//   SUPABASE_URL        provided by Supabase automatically.
//   ANTHROPIC_BASE_URL  optional, for automated tests only.
//   It never reads the service-role key: every database call is made with the
//   caller's own sign-in, so the database's rules apply to it like anyone else.
//
// "Verify JWT with legacy secret" must be switched OFF for this function. The
// project signs people in with the newer keys, which that older check does not
// understand; the sign-in is checked by the database in step 1 instead.
//
// Addresses (after .../functions/v1/assistant)
//   POST /v1/messages   same request and answer as Anthropic's POST /v1/messages
//   GET  /health        is everything connected? (?deep=1 also tests the key, admins only)
//
// Limits to know about (Supabase Edge Functions): a request is cut off after
// 150 seconds on the Free plan and 400 seconds on paid plans, and may use 2
// seconds of processor time, which is why this file does as little work on
// the answer as it can while passing it through.
//
// No imports and no build step, on purpose: it has to be pasteable.

// ---------------------------------------------------------------------------
// What is allowed through
// ---------------------------------------------------------------------------

// The models an admin can choose on the Team page.
// KEEP IN STEP with the ids in src/lib/aiModels.ts and in public.ai_model() in
// supabase/schema.sql (tests/relay/relay-test.mjs fails if they differ).
const ALLOWED_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

// The longest answer one request may ask for. Larger values are brought down to this.
const MAX_OUTPUT_TOKENS = 32000;

// The largest request accepted, in bytes: 10 MB. A conversation that fills the
// largest model's memory (about a million tokens) is roughly 4 MB of text, so
// this leaves room for a long conversation with tool results and a few pictures.
const MAX_BODY_BYTES = 10 * 1024 * 1024;

// The parts of a chat request that are passed on. Anything else is refused,
// because it could spend money another way or reach beyond a plain chat:
// Anthropic's own server-side tools and MCP servers (web search, code
// execution, containers), server-held threads, faster-but-dearer speed modes,
// billing and region overrides, and anything new this file does not know yet.
const PASSED_ON = new Set([
  'model', 'max_tokens', 'messages', 'system', 'stream', 'tools', 'tool_choice',
  'metadata', 'stop_sequences', 'thinking', 'output_config', 'output_format',
  'cache_control', 'context_management', 'compaction', 'diagnostics',
  'fallbacks', 'fallback_credit_token', 'service_tier',
  // Not supported by these models; passed on so Anthropic's own explanation comes back.
  'temperature', 'top_p', 'top_k',
]);
const FALLBACK_PASSED_ON = new Set(['model', 'max_tokens', 'output_config', 'thinking']);

// Answer headers from Anthropic that are handed back to the app (plus every anthropic-* header).
const PASSED_BACK = ['content-type', 'retry-after', 'retry-after-ms', 'request-id', 'x-should-retry'];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// deno-lint-ignore no-explicit-any
const runtime = globalThis as any;
const env = (name: string): string => String(runtime.Deno?.env?.get(name) ?? '').trim();

/**
 * Can the saved AI key be sent at all? A key is plain letters, digits and
 * dashes. One pasted with curly quotes, a space or a line break in the middle,
 * or an invisible character from an email or a document, cannot go in a
 * request; Anthropic would never see it, so it is treated as a rejected key.
 */
const usableKey = (key: string): boolean => /^[\x21-\x7e]{1,500}$/.test(key);
const anthropicBase = (): string => (env('ANTHROPIC_BASE_URL') || 'https://api.anthropic.com').replace(/\/+$/, '');
const supabaseBase = (): string => env('SUPABASE_URL').replace(/\/+$/, '');

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The site is on another address and signs requests with a token, not cookies, so any origin may call. */
function cors(exposed: string[] = []): Record<string, string> {
  const names = ['x-should-retry', 'retry-after', 'retry-after-ms', 'request-id', ...exposed];
  return {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': [...new Set(names)].join(', '),
  };
}

function preflight(req: Request): Response {
  const asked = req.headers.get('access-control-request-headers') ?? '';
  const allowed = /^[\w\-, ]{1,2000}$/.test(asked)
    ? asked
    : 'authorization, apikey, content-type, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access';
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
      'access-control-allow-headers': allowed,
      'access-control-max-age': '86400',
      vary: 'access-control-request-headers',
    },
  });
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors(), ...headers },
  });
}

// Errors this function makes itself. They look like Anthropic's errors, plus a
// "relay" code the app goes by. They are never worth retrying automatically.
// These six codes are the whole list agreed with the app; do not add to it here alone.
const RELAY_ERRORS: Record<string, [number, string]> = {
  not_signed_in: [401, 'authentication_error'],
  not_on_team: [403, 'permission_error'],
  daily_limit: [429, 'rate_limit_error'],
  not_set_up: [503, 'api_error'],
  key_rejected: [502, 'api_error'],
  bad_request: [400, 'invalid_request_error'],
};

function refuse(code: string, message: string, extra: Json = {}, status?: number): Response {
  const [defaultStatus, type] = RELAY_ERRORS[code];
  return json(status ?? defaultStatus, { type: 'error', error: { type, message }, relay: code, ...extra }, { 'x-should-retry': 'false' });
}

/**
 * A passing problem: the team database or Anthropic could not be reached, or
 * something unexpected went wrong here. It is answered the way Anthropic
 * answers its own passing trouble (a 5xx "api_error", no relay code, no
 * "do not retry"), so the app's AI library simply tries again in a moment.
 */
function trouble(message: string, status = 503): Response {
  return json(status, { type: 'error', error: { type: 'api_error', message } });
}

const SAY = {
  signIn: 'Your sign-in has expired. Sign in again to use the assistant.',
  notOnTeam: 'Only people on the team can use the assistant.',
  noKey: 'The assistant has not been set up yet. An admin can finish setting it up on the Team page.',
  noDatabase: 'The assistant needs a database update before it can be used. An admin can see what to do on the Team page.',
  keyRejected: 'The AI key saved for the assistant is not being accepted. An admin needs to save a new one.',
  keyUnusable: 'The AI key saved for the assistant cannot be used as it is. An admin needs to save it again, copied exactly.',
  noDatabaseAnswer: 'The assistant could not reach the team database. Try again in a minute.',
  noAnthropicAnswer: 'The assistant could not reach the AI service. Try again in a minute.',
  wrongAddress: 'The assistant only answers chat requests (POST /v1/messages) and connection checks (GET /health).',
};

/** Which of this function's addresses was asked for, whatever Supabase put in front of it. */
function route(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  const at = parts.indexOf('assistant');
  return '/' + (at >= 0 ? parts.slice(at + 1) : parts).join('/');
}

// ---------------------------------------------------------------------------
// The team database (always called with the caller's own sign-in)
// ---------------------------------------------------------------------------

interface Caller {
  authorization: string;
  apikey: string;
}

function callerOf(req: Request): Caller | null {
  const authorization = (req.headers.get('authorization') ?? '').trim();
  const apikey = (req.headers.get('apikey') ?? '').trim();
  if (!/^Bearer \S+$/i.test(authorization) || !apikey) return null;
  if (authorization.length > 8192 || apikey.length > 8192) return null;
  return { authorization, apikey };
}

interface DbAnswer {
  /** 0 when the database could not be reached at all. */
  status: number;
  data: unknown;
}

async function database(fn: string, args: Json, who: Caller): Promise<DbAnswer> {
  try {
    const res = await fetch(`${supabaseBase()}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { authorization: who.authorization, apikey: who.apikey, 'content-type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: leave as null
    }
    return { status: res.status, data };
  } catch {
    return { status: 0, data: null };
  }
}

/** The database answered, but the assistant's functions are missing or closed to the caller: the update has not been run. */
const notInstalled = (a: DbAnswer): boolean => a.status === 404 || a.status === 403 || a.status === 400;

// ---------------------------------------------------------------------------
// Checking a chat request before it is passed on
// ---------------------------------------------------------------------------

const shown = (name: string): string => name.replace(/[^\w.-]/g, '').slice(0, 40) || 'that setting';

/** A tool the app defines itself is fine. Anthropic's built-in tools (they have a "type") are not passed on. */
function toolProblem(tool: unknown): string | null {
  if (!isObject(tool)) return 'Every tool has to be an object.';
  if (tool.type != null && tool.type !== 'custom') {
    return `The built-in AI tool "${shown(String(tool.type))}" is switched off for this assistant. It only uses the tools built into the app.`;
  }
  return null;
}

// How deeply a request may nest. A real conversation goes about ten levels
// deep; far deeper than this could not even be passed on (it overflows).
const MAX_DEPTH = 200;

/**
 * A tool can also be defined part-way through a conversation: in a
 * "tool_addition" block, and inside the "tool_changes" a summarised
 * ("compaction") block carries. The same rule applies wherever one appears, so
 * the whole request is searched for tool definitions, at any depth. It walks
 * with a list rather than calling itself, so nothing can make it overflow.
 */
function toolsAddedOnTheWay(request: Json): string | null {
  const waiting: Array<[unknown, number]> = [[request, 0]];
  while (waiting.length > 0) {
    const [value, depth] = waiting.pop() as [unknown, number];
    if (depth > MAX_DEPTH) return 'The conversation is nested too deeply to send.';
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'object' && item !== null) waiting.push([item, depth + 1]);
      continue;
    }
    const obj = value as Json;
    if (obj.type === 'tool_definition') {
      const problem = toolProblem(obj.definition);
      if (problem) return problem;
    }
    for (const item of Object.values(obj)) if (typeof item === 'object' && item !== null) waiting.push([item, depth + 1]);
  }
  return null;
}

/** Returns a plain sentence saying what is wrong, or null when the request may go ahead. May lower max_tokens. */
function problemWith(body: unknown): string | null {
  if (!isObject(body)) return 'The request has to be a JSON object.';
  for (const key of Object.keys(body)) {
    if (PASSED_ON.has(key) || body[key] == null) continue;
    if (key === 'speed' && body[key] === 'standard') continue;
    if (key === 'mcp_servers' && Array.isArray(body[key]) && body[key].length === 0) continue;
    return `"${shown(key)}" is not something this assistant passes on to the AI service.`;
  }
  if (typeof body.model !== 'string' || !ALLOWED_MODELS.includes(body.model)) {
    // Usually the app was updated with a new model and this function was not: the Team page says so.
    return 'The AI model chosen on the Team page is not one this copy of the assistant function can use. An admin can choose another model there, or update the function if the Team page says it is out of date.';
  }
  if (body.tools != null) {
    if (!Array.isArray(body.tools)) return '"tools" has to be a list.';
    for (const tool of body.tools) {
      const problem = toolProblem(tool);
      if (problem) return problem;
    }
  }
  if (!Array.isArray(body.messages)) return '"messages" has to be a list.';
  const added = toolsAddedOnTheWay(body);
  if (added) return added;
  if (body.fallbacks != null && body.fallbacks !== 'default') {
    if (!Array.isArray(body.fallbacks)) return '"fallbacks" has to be "default" or a list.';
    for (const entry of body.fallbacks) {
      if (!isObject(entry) || typeof entry.model !== 'string' || !ALLOWED_MODELS.includes(entry.model)) {
        return `A fallback AI model has to be one of ${ALLOWED_MODELS.join(', ')}.`;
      }
      for (const key of Object.keys(entry)) {
        if (FALLBACK_PASSED_ON.has(key) || entry[key] == null) continue;
        if (key === 'speed' && entry[key] === 'standard') continue;
        return `"${shown(key)}" on a fallback model is not something this assistant passes on.`;
      }
      if (typeof entry.max_tokens === 'number' && entry.max_tokens > MAX_OUTPUT_TOKENS) entry.max_tokens = MAX_OUTPUT_TOKENS;
    }
  }
  if (typeof body.max_tokens === 'number' && body.max_tokens > MAX_OUTPUT_TOKENS) body.max_tokens = MAX_OUTPUT_TOKENS;
  return null;
}

async function readBody(req: Request): Promise<{ text: string } | { tooLarge: true }> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return { tooLarge: true };
  if (!req.body) return { text: '' };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return { tooLarge: true };
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(all) };
}

// ---------------------------------------------------------------------------
// Counting what an answer used, while it streams past
// ---------------------------------------------------------------------------

interface Tally {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** The final totals arrived (the answer finished normally). */
  complete: boolean;
  /** Characters of answer seen so far; only used to estimate an answer that was cut short. */
  characters: number;
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

function takeUsage(tally: Tally, usage: unknown): void {
  if (!isObject(usage)) return;
  // When the AI made more than one pass for this answer (it summarised a long
  // conversation first, or a model declined and another took over), the
  // top-level numbers cover only the last pass and "iterations" lists every
  // pass, each of which is billed. Then the passes are added up instead.
  if (Array.isArray(usage.iterations) && usage.iterations.length > 0) {
    const sum = (field: string): number =>
      (usage.iterations as unknown[]).reduce<number>((total, pass) => total + (isObject(pass) ? (count(pass[field]) ?? 0) : 0), 0);
    tally.input = sum('input_tokens');
    tally.output = sum('output_tokens');
    tally.cacheRead = sum('cache_read_input_tokens');
    tally.cacheWrite = sum('cache_creation_input_tokens');
    return;
  }
  // Anthropic sends running totals for the whole message, so later numbers replace earlier ones.
  tally.input = count(usage.input_tokens) ?? tally.input;
  tally.output = count(usage.output_tokens) ?? tally.output;
  tally.cacheRead = count(usage.cache_read_input_tokens) ?? tally.cacheRead;
  tally.cacheWrite = count(usage.cache_creation_input_tokens) ?? tally.cacheWrite;
}

/** Reads the token counts out of a streamed answer (server-sent events) without holding any of it back. */
function streamWatcher(tally: Tally): (chunk: Uint8Array) => void {
  const decoder = new TextDecoder();
  let rest = '';
  let event = '';
  return (chunk) => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = lines.pop() ?? '';
    if (rest.length > 4_000_000) rest = '';
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line === '') event = '';
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) {
        // Only the three kinds of event that carry counts are opened; the rest go by untouched.
        const wanted = event === 'message_start' || event === 'message_delta' || event === 'content_block_delta' || (event === '' && line.includes('"message_', 5));
        if (wanted) readEvent(tally, line.slice(5));
      }
    }
  };
}

function readEvent(tally: Tally, text: string): void {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return;
  }
  if (!isObject(data)) return;
  if (data.type === 'message_start') {
    if (isObject(data.message)) takeUsage(tally, data.message.usage);
  } else if (data.type === 'message_delta') {
    takeUsage(tally, data.usage);
    tally.complete = true;
  } else if (data.type === 'content_block_delta' && isObject(data.delta)) {
    const piece = data.delta.text ?? data.delta.thinking ?? data.delta.partial_json;
    if (typeof piece === 'string') tally.characters += piece.length;
  }
}

/** Reads the token counts out of an answer that arrives in one piece (not streamed). */
function wholeWatcher(tally: Tally): { watch: (chunk: Uint8Array) => void; end: () => void } {
  const decoder = new TextDecoder();
  let text = '';
  return {
    watch: (chunk) => {
      if (text.length < 8_000_000) text += decoder.decode(chunk, { stream: true });
    },
    end: () => {
      const data: unknown = JSON.parse(text);
      if (!isObject(data)) return;
      takeUsage(tally, data.usage);
      tally.complete = true;
    },
  };
}

// ---------------------------------------------------------------------------
// POST /v1/messages
// ---------------------------------------------------------------------------

async function chat(req: Request, url: URL): Promise<Response> {
  const who = callerOf(req);
  if (!who) return refuse('not_signed_in', SAY.signIn);

  const read = await readBody(req);
  if ('tooLarge' in read) {
    return refuse('bad_request', 'This conversation has grown too large to send (over 10 MB). Start a new conversation.', {}, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(read.text);
  } catch {
    return refuse('bad_request', 'The request was not valid JSON.');
  }
  const problem = problemWith(body);
  if (problem) return refuse('bad_request', problem);
  const request = body as Json;
  const model = request.model as string;

  const key = env('ANTHROPIC_API_KEY');
  if (!key || !usableKey(key)) {
    // Not set up yet, or the saved key cannot be sent. Still make sure the caller is someone who
    // should be told so; nothing is counted.
    const status = await database('ai_status', {}, who);
    if (status.status === 401) return refuse('not_signed_in', SAY.signIn);
    if (status.status === 200 && isObject(status.data) && status.data.member !== true) return refuse('not_on_team', SAY.notOnTeam);
    if (!key) return refuse('not_set_up', SAY.noKey);
    console.error('assistant: the saved AI key has a character in it that cannot be sent (check the ANTHROPIC_API_KEY secret).');
    return refuse('key_rejected', SAY.keyUnusable);
  }

  // Who is asking, are they on the team, are they under today's limit? Counts the request if so.
  const begin = await database('ai_begin', { p_model: model }, who);
  if (begin.status === 401) return refuse('not_signed_in', SAY.signIn);
  if (notInstalled(begin)) return refuse('not_set_up', SAY.noDatabase);
  if (begin.status !== 200 || !isObject(begin.data)) return trouble(SAY.noDatabaseAnswer);
  const verdict = begin.data;
  if (verdict.allowed !== true) {
    if (verdict.reason === 'limit') {
      const limit = count(verdict.limit) ?? 0;
      const used = count(verdict.used) ?? 0;
      const message = limit === 0
        ? 'The assistant is paused for now. An admin can turn it back on from the Team page.'
        : `You have used all ${limit} of today's assistant requests. The count starts again at midnight, Chicago time.`;
      return refuse('daily_limit', message, { limit, used });
    }
    return refuse('not_on_team', SAY.notOnTeam);
  }
  // The ticket this request reports its usage with (see ai_finish in schema.sql). It stays here:
  // it is never sent to the app, so nobody can report over this request's numbers.
  const ticket = typeof verdict.ticket === 'string' && verdict.ticket.length <= 100 ? verdict.ticket : null;
  if (!ticket) console.error('assistant: the database gave no ticket; usage will not be recorded (run the latest schema.sql).');
  /** Takes back the request just counted, for one Anthropic never answered. Runs on after the reply has gone. */
  const takeBack = () => {
    if (!ticket) return;
    const done = database('ai_finish', { p_ticket: ticket, p_answered: false }, who).then(() => {});
    try {
      runtime.EdgeRuntime?.waitUntil?.(done);
    } catch {
      // not on Supabase: the promise simply runs
    }
  };

  // Pass it on. Only the body, the query string and Anthropic's own two headers go with it;
  // nothing the caller sent to identify themselves ever reaches Anthropic.
  const headers: Record<string, string> = { 'x-api-key': key, 'content-type': 'application/json' };
  for (const name of ['anthropic-version', 'anthropic-beta']) {
    const value = req.headers.get(name);
    if (value && value.length <= 1000) headers[name] = value;
  }
  const stop = new AbortController();
  const onGone = () => stop.abort();
  req.signal?.addEventListener('abort', onGone);
  if (req.signal?.aborted) stop.abort();

  let answer: Response;
  try {
    answer = await fetch(`${anthropicBase()}/v1/messages${url.search}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      signal: stop.signal,
    });
  } catch {
    req.signal?.removeEventListener('abort', onGone);
    // The person stopped before any answer came. Anthropic may already have started, so it stays counted.
    if (stop.signal.aborted) return trouble('The question was stopped before the AI service answered.');
    // Anthropic could not be reached, so the request is not held against the person: the app tries again by itself.
    takeBack();
    return trouble(SAY.noAnthropicAnswer);
  }
  if (answer.status === 401) {
    // Anthropic turned the saved key away. This must not look like the person's own sign-in failing.
    req.signal?.removeEventListener('abort', onGone);
    await answer.body?.cancel().catch(() => {});
    console.error('assistant: Anthropic rejected the saved AI key (401).');
    takeBack();
    return refuse('key_rejected', SAY.keyRejected);
  }

  const back = new Headers();
  const exposed: string[] = [];
  answer.headers.forEach((value, name) => {
    if (PASSED_BACK.includes(name) || name.startsWith('anthropic-')) {
      back.set(name, value);
      exposed.push(name);
    }
  });
  for (const [name, value] of Object.entries(cors(exposed))) back.set(name, value);
  back.set('cache-control', 'no-cache');
  if (!answer.body) return new Response(null, { status: answer.status, headers: back });

  // Hand the answer back piece by piece as it arrives, reading the token counts as it goes by.
  const tally: Tally = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, complete: false, characters: 0 };
  const type = answer.headers.get('content-type') ?? '';
  const streamed = type.includes('text/event-stream');
  const whole = !streamed && answer.ok && type.includes('json') ? wholeWatcher(tally) : null;
  const watch = !answer.ok ? null : streamed ? streamWatcher(tally) : (whole?.watch ?? null);

  let recorded: () => void = () => {};
  // Keeps the function alive after the answer has been sent until the usage is written down.
  const settled = new Promise<void>((resolve) => (recorded = resolve));
  try {
    runtime.EdgeRuntime?.waitUntil?.(settled);
  } catch {
    // not on Supabase: the promise simply runs
  }

  let finished = false;
  const finish = (cutShort: boolean) => {
    if (finished) return;
    finished = true;
    req.signal?.removeEventListener('abort', onGone);
    try {
      if (!cutShort) whole?.end();
    } catch {
      // answer was not the JSON we expected: nothing to count
    }
    // An answer that was stopped part-way never sends its final count, so estimate it (about four characters a token).
    if (!tally.complete) tally.output = Math.max(tally.output, Math.ceil(tally.characters / 4));
    if (!ticket || tally.input + tally.output + tally.cacheRead + tally.cacheWrite === 0) return recorded();
    database('ai_finish', {
      p_ticket: ticket,
      p_input_tokens: tally.input,
      p_output_tokens: tally.output,
      p_cache_read_tokens: tally.cacheRead,
      p_cache_write_tokens: tally.cacheWrite,
    }, who)
      .then((saved) => {
        if (saved.status !== 200 && saved.status !== 204) console.error(`assistant: usage was not recorded (the database answered ${saved.status}).`);
      })
      .finally(recorded);
  };

  const reader = answer.body.getReader();
  const passThrough = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          finish(false);
          return;
        }
        controller.enqueue(value);
        try {
          watch?.(value);
        } catch {
          // counting must never get in the way of the answer
        }
      } catch (err) {
        // The connection to Anthropic broke, or the person stopped and it was cancelled.
        finish(true);
        controller.error(err);
      }
    },
    cancel() {
      // The person closed the page or pressed stop: stop the AI too, and keep what was used so far.
      stop.abort();
      finish(true);
    },
  });
  return new Response(passThrough, { status: answer.status, headers: back });
}

// ---------------------------------------------------------------------------
// GET /health
// ---------------------------------------------------------------------------

/** Asks Anthropic a free question to see whether the saved key is accepted. null when that could not be found out. */
async function keyWorks(key: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${anthropicBase()}/v1/models?limit=1`, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(15000),
    });
    await res.body?.cancel().catch(() => {});
    if (res.ok) return true;
    if (res.status === 401 || res.status === 403) return false;
    return null;
  } catch {
    return null;
  }
}

async function health(req: Request, url: URL): Promise<Response> {
  const who = callerOf(req);
  if (!who) return refuse('not_signed_in', SAY.signIn);
  const key = env('ANTHROPIC_API_KEY');

  let member = false;
  let admin = false;
  let installed = false;
  let limit = 0;
  let usedToday = 0;
  const status = await database('ai_status', {}, who);
  if (status.status === 401) return refuse('not_signed_in', SAY.signIn);
  if (status.status === 200 && isObject(status.data)) {
    installed = true;
    member = status.data.member === true;
    admin = status.data.admin === true;
    limit = count(status.data.limit) ?? 0;
    usedToday = count(status.data.used) ?? 0;
  } else if (notInstalled(status)) {
    // The assistant's part of the database is missing. The team list itself is older, so ask that who this is.
    const [isMember, isAdmin] = await Promise.all([database('is_member', {}, who), database('is_admin', {}, who)]);
    if (isMember.status === 401) return refuse('not_signed_in', SAY.signIn);
    member = isMember.status === 200 && isMember.data === true;
    admin = isAdmin.status === 200 && isAdmin.data === true;
  } else {
    return trouble(SAY.noDatabaseAnswer);
  }

  const deep = url.searchParams.get('deep') === '1';
  return json(200, {
    ok: true,
    member,
    admin,
    hasKey: key !== '',
    keyWorks: admin && deep && key ? (usableKey(key) ? await keyWorks(key) : false) : null,
    database: installed,
    models: ALLOWED_MODELS,
    limit,
    usedToday,
  });
}

// ---------------------------------------------------------------------------

async function handle(req: Request): Promise<Response> {
  try {
    if (req.method === 'OPTIONS') return preflight(req);
    const url = new URL(req.url);
    const path = route(url.pathname);
    if (path === '/v1/messages' && req.method === 'POST') return await chat(req, url);
    if (path === '/health' && req.method === 'GET') return await health(req, url);
    return refuse('bad_request', SAY.wrongAddress);
  } catch (err) {
    // Never the request, the answer, a token or a key: only what kind of thing went wrong.
    console.error(`assistant: unexpected problem (${err instanceof Error ? err.name : 'unknown'}).`);
    return trouble('The assistant ran into a problem. Try again in a minute.', 500);
  }
}

runtime.Deno.serve(handle);
