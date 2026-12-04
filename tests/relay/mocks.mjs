// Stand-ins for the two services the relay talks to, for tests only.
//
//   startMockAnthropic(port)  answers POST /v1/messages and GET /v1/models in
//                             Anthropic's real wire format (shapes taken from the
//                             @anthropic-ai/sdk types), with pauses between events.
//   startMockDatabase(port)   answers Supabase's REST calls /rest/v1/rpc/<function>
//                             the way supabase/schema.sql's functions do.
//   startPgDatabase(port, db) the same address, but backed by the real functions in
//                             a local Postgres (through psql), for an end-to-end run.
//
// What a scripted answer does is chosen by a marker in the last user message,
// for example "[[e429]]" or "[[slow]]".
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

/** A sign-in token shaped like Supabase's (header.payload.signature). The mocks trust the payload. */
export function token(email, extra = {}) {
  return `${b64({ alg: 'ES256', typ: 'JWT' })}.${b64({ email, role: 'authenticated', sub: 'user-' + email, exp: Math.floor(Date.now() / 1000) + 3600, ...extra })}.SIGNATURE-${email.replace(/\W/g, '')}`;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return { text, json: text ? JSON.parse(text) : null };
  } catch {
    return { text, json: undefined };
  }
}

/* ------------------------------------------------------------------ Anthropic */

export const USAGE = {
  hello: { start: { input_tokens: 1234, cache_creation_input_tokens: 200, cache_read_input_tokens: 5000, output_tokens: 3 }, end: { input_tokens: 1234, cache_creation_input_tokens: 200, cache_read_input_tokens: 5000, output_tokens: 57 } },
  // The closing event here carries only the output count, as the API does when the others have not changed.
  tool: { start: { input_tokens: 801, cache_creation_input_tokens: 0, cache_read_input_tokens: 9100, output_tokens: 1 }, end: { output_tokens: 91 } },
  slow: { start: { input_tokens: 4321, cache_creation_input_tokens: 11, cache_read_input_tokens: 22, output_tokens: 2 }, end: { output_tokens: 400 } },
  whole: { input_tokens: 77, cache_creation_input_tokens: 5, cache_read_input_tokens: 600, output_tokens: 19 },
  split: { start: { input_tokens: 15, cache_creation_input_tokens: 16, cache_read_input_tokens: 17, output_tokens: 1 }, end: { input_tokens: 15, cache_creation_input_tokens: 16, cache_read_input_tokens: 17, output_tokens: 18 } },
  // Opus declines part-way and another model finishes the answer. The top-level numbers cover only
  // the pass that produced the message; "iterations" lists both passes, and both are billed.
  fallback: {
    start: { input_tokens: 900, cache_creation_input_tokens: 0, cache_read_input_tokens: 40000, output_tokens: 1 },
    end: {
      input_tokens: 900, cache_creation_input_tokens: 40000, cache_read_input_tokens: 0, output_tokens: 300,
      iterations: [
        { type: 'message', model: 'claude-opus-5-5', input_tokens: 900, cache_read_input_tokens: 40000, cache_creation_input_tokens: 0, cache_creation: null, output_tokens: 2500 },
        { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 900, cache_read_input_tokens: 0, cache_creation_input_tokens: 40000, cache_creation: null, output_tokens: 300 },
      ],
    },
    total: { input_tokens: 1800, output_tokens: 2800, cache_read_input_tokens: 40000, cache_creation_input_tokens: 40000 },
  },
  // A long conversation summarised by the API before it answered: the summary pass is only in "iterations".
  compact: {
    whole: {
      input_tokens: 5000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 700,
      iterations: [
        { type: 'compaction', input_tokens: 180000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null, output_tokens: 3500 },
        { type: 'message', model: 'claude-opus-5-5', input_tokens: 5000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null, output_tokens: 700 },
      ],
    },
    total: { input_tokens: 185000, output_tokens: 4200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
};

const usageBlock = (u) => ({
  input_tokens: u.input_tokens,
  cache_creation_input_tokens: u.cache_creation_input_tokens,
  cache_read_input_tokens: u.cache_read_input_tokens,
  cache_creation: { ephemeral_5m_input_tokens: u.cache_creation_input_tokens, ephemeral_1h_input_tokens: 0 },
  output_tokens: u.output_tokens,
  output_tokens_details: null,
  server_tool_use: null,
  service_tier: 'standard',
  inference_geo: 'not_available',
  iterations: u.iterations ?? null,
  fallback_credit: null,
  speed: null,
});

const messageShell = (model, usage) => ({
  id: 'msg_01MockGroundworkRelay',
  type: 'message',
  role: 'assistant',
  model,
  content: [],
  stop_reason: null,
  stop_sequence: null,
  stop_details: null,
  container: null,
  context_management: null,
  diagnostics: null,
  usage: usageBlock(usage),
});

const apiError = (type, message) => ({ type: 'error', error: { type, message }, request_id: 'req_mock_' + type });

const ERRORS = {
  e400: [400, apiError('invalid_request_error', 'messages: at least one message is required'), {}],
  e401: [401, apiError('authentication_error', 'invalid x-api-key'), {}],
  e403: [403, apiError('permission_error', 'Your organization is not allowed to use this model in this region.'), {}],
  e404: [404, apiError('not_found_error', 'model: claude-opus-5-5'), {}],
  e413: [413, apiError('request_too_large', 'Request exceeds the maximum allowed number of bytes.'), {}],
  e429: [429, apiError('rate_limit_error', 'This request would exceed your organization’s rate limit of 50 requests per minute.'), {
    'retry-after': '0',
    'retry-after-ms': '40',
    'anthropic-ratelimit-requests-limit': '50',
    'anthropic-ratelimit-requests-remaining': '0',
    'anthropic-ratelimit-requests-reset': '2026-12-03T20:00:00Z',
    'x-should-retry': 'true',
  }],
  e500: [500, apiError('api_error', 'Internal server error'), { 'x-should-retry': 'false' }],
  e529: [529, apiError('overloaded_error', 'Overloaded'), { 'retry-after': '0', 'x-should-retry': 'false' }],
};

function lastUserText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const last = [...messages].reverse().find((m) => m?.role === 'user');
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  return (last.content ?? []).map((b) => (b?.type === 'text' ? b.text : '')).join(' ');
}

export function startMockAnthropic(port, { apiKey }) {
  const received = [];
  const state = { rejectKey: false, modelsDown: false };

  const server = http.createServer(async (req, res) => {
    const { json: body, text } = await readJson(req);
    const sentBytes = [];
    const entry = {
      method: req.method, url: req.url, headers: req.headers, rawHeaders: req.rawHeaders, body, text, closedEarly: false, done: false,
      /** Everything sent back so far, as text. */
      get sent() {
        return Buffer.concat(sentBytes).toString('utf8');
      },
    };
    received.push(entry);
    res.on('close', () => {
      if (!entry.done) entry.closedEarly = true;
    });
    const write = (chunk) => {
      sentBytes.push(Buffer.from(chunk));
      res.write(chunk);
    };
    const end = () => {
      entry.done = true;
      res.end();
    };
    const sendJson = (status, obj, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'request-id': obj?.request_id ?? 'req_mock_ok', ...headers });
      write(JSON.stringify(obj));
      end();
    };

    if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
      if (state.modelsDown) return sendJson(500, apiError('api_error', 'Internal server error'));
      if (state.rejectKey || req.headers['x-api-key'] !== apiKey) return sendJson(401, apiError('authentication_error', 'invalid x-api-key'));
      return sendJson(200, { data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-09-01T00:00:00Z' }], has_more: true, first_id: 'claude-opus-5-5', last_id: 'claude-opus-5-5' });
    }
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages') || req.url.startsWith('/v1/messages/')) {
      return sendJson(404, apiError('not_found_error', 'Not found'));
    }
    if (req.headers['x-api-key'] !== apiKey) return sendJson(401, apiError('authentication_error', 'invalid x-api-key'));

    const marker = /\[\[([\w:-]+)\]\]/.exec(lastUserText(body))?.[1] ?? 'hello';
    if (ERRORS[marker]) {
      const [status, obj, headers] = ERRORS[marker];
      return sendJson(status, obj, headers);
    }
    const model = body?.model ?? 'claude-opus-5-5';

    if (!body?.stream && marker === 'compact') {
      await sleep(60);
      return sendJson(200, {
        ...messageShell(model, USAGE.compact.whole),
        content: [
          { type: 'compaction', content: 'Summary of the conversation so far.', encrypted_content: 'EqMockCompaction==', signature: 'EqMockSig==' },
          { type: 'text', text: 'Three RFIs are open on the Library job.', citations: null },
        ],
        stop_reason: 'end_turn',
      });
    }
    if (!body?.stream) {
      await sleep(60);
      return sendJson(200, {
        ...messageShell(model, USAGE.whole),
        content: [{ type: 'text', text: 'Three RFIs are open on the Library job.', citations: null }],
        stop_reason: 'end_turn',
      }, { 'anthropic-organization-id': 'org-mock' });
    }

    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'request-id': 'req_mock_stream', 'anthropic-organization-id': 'org-mock' });
    res.flushHeaders();
    const event = (name, data) => write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    const finishWith = (stop_reason, usage, stop_details = null) => {
      event('message_delta', { type: 'message_delta', delta: { stop_reason, stop_sequence: null, stop_details, container: null }, usage: { server_tool_use: null, iterations: null, ...usage }, context_management: null });
      event('message_stop', { type: 'message_stop' });
      end();
    };
    const textBlock = async (index, pieces, pause) => {
      event('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '', citations: null } });
      for (const piece of pieces) {
        await sleep(pause);
        if (res.destroyed) return false;
        event('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
      }
      event('content_block_stop', { type: 'content_block_stop', index });
      return true;
    };

    if (marker === 'split') {
      // The same kind of answer, but delivered in awkward fragments: cut mid-line and mid-character, with Windows line ends.
      const lines = [
        ['message_start', { type: 'message_start', message: messageShell(model, USAGE.split.start) }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '', citations: null } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Zoë says: use ½” conduit — see détail 4/A-501. ✔' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null, stop_details: null, container: null }, usage: { server_tool_use: null, iterations: null, ...USAGE.split.end }, context_management: null }],
        ['message_stop', { type: 'message_stop' }],
      ];
      const bytes = Buffer.from(lines.map(([name, data]) => `event: ${name}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`).join(''), 'utf8');
      for (let at = 0; at < bytes.length; at += 7) {
        write(bytes.subarray(at, at + 7));
        if (at % 70 === 0) await sleep(3);
      }
      return end();
    }
    if (marker === 'noevent') {
      // Some proxies drop the "event:" lines; the data lines alone still say what they are.
      const data = (obj) => write(`data: ${JSON.stringify(obj)}\n\n`);
      data({ type: 'message_start', message: messageShell(model, USAGE.hello.start) });
      data({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '', citations: null } });
      data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Plain data lines.' } });
      data({ type: 'content_block_stop', index: 0 });
      data({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null, stop_details: null, container: null }, usage: { server_tool_use: null, iterations: null, ...USAGE.hello.end }, context_management: null });
      data({ type: 'message_stop' });
      return end();
    }

    if (marker === 'fallback') {
      // A mid-answer decline: the partial text stays, a "fallback" block marks the switch, and the other model carries on.
      event('message_start', { type: 'message_start', message: messageShell(model, USAGE.fallback.start) });
      await textBlock(0, ['Here is how ', 'to '], 40);
      event('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model }, to: { model: 'claude-opus-4-8' }, trigger: { type: 'refusal', category: 'cyber' } } });
      event('content_block_stop', { type: 'content_block_stop', index: 1 });
      await textBlock(2, ['The RFI log ', 'is on the Library job.'], 40);
      return finishWith('end_turn', USAGE.fallback.end);
    }

    if (marker === 'tool') {
      event('message_start', { type: 'message_start', message: messageShell(model, USAGE.tool.start) });
      event('ping', { type: 'ping' });
      await textBlock(0, ['Let me look that ', 'up.'], 40);
      event('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_01MockLookup', name: 'find_items', input: {}, caller: { type: 'direct' } } });
      for (const piece of ['{"tool": "rfis", ', '"status": "open", ', '"limit": 20}']) {
        await sleep(40);
        event('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: piece } });
      }
      event('content_block_stop', { type: 'content_block_stop', index: 1 });
      return finishWith('tool_use', USAGE.tool.end);
    }

    if (marker === 'slow' || marker === 'drop' || marker === 'midstream') {
      event('message_start', { type: 'message_start', message: messageShell(model, USAGE.slow.start) });
      event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '', citations: null } });
      for (let i = 0; i < 40; i++) {
        await sleep(100);
        if (res.destroyed) return;
        // Twenty characters a piece, so a test can work out how much had been sent.
        event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `piece ${String(i).padStart(2, '0')} out of 40. ` } });
        if (marker === 'drop' && i === 4) return res.destroy();
        if (marker === 'midstream' && i === 2) {
          event('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
          return end();
        }
      }
      event('content_block_stop', { type: 'content_block_stop', index: 0 });
      return finishWith('end_turn', USAGE.slow.end);
    }

    // The ordinary answer: a (hidden) thinking block, then text that arrives in pieces with pauses.
    event('message_start', { type: 'message_start', message: messageShell(model, USAGE.hello.start) });
    event('ping', { type: 'ping' });
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'EqMockSignature==' } });
    event('content_block_stop', { type: 'content_block_stop', index: 0 });
    await textBlock(1, ['Three RFIs ', 'are open ', 'on the ', 'Library job: ', 'RFI-004, RFI-007 ', 'and RFI-009.'], 90);
    const stop = /^stop:(\w+)$/.exec(marker)?.[1];
    if (stop === 'refusal') return finishWith('refusal', USAGE.hello.end, { type: 'refusal', category: 'cyber', explanation: 'This request was declined.', fallback_credit_token: null, fallback_has_prefill_claim: null, recommended_model: null });
    return finishWith(stop ?? 'end_turn', USAGE.hello.end);
  });

  return new Promise((resolve) => server.listen(port, () => resolve({ received, state, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) })));
}

/* ------------------------------------------------------------------ the database's REST address */

function whoIs(req, publishableKey) {
  if (req.headers.apikey !== publishableKey) return { status: 401, body: { message: 'Invalid API key', hint: 'Double check your Supabase `anon` or `service_role` API key.' } };
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  let claims = null;
  try {
    claims = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    // not a token
  }
  if (!claims) return { status: 401, body: { code: 'PGRST301', message: 'JWSError JWSInvalidSignature' } };
  if (claims.exp && claims.exp < Date.now() / 1000) return { status: 401, body: { code: 'PGRST303', message: 'JWT expired' } };
  return { claims };
}

const missingFunction = (fn) => ({ status: 404, body: { code: 'PGRST202', details: `Searched for the function public.${fn} with parameter p_model or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache.`, hint: null, message: `Could not find the function public.${fn} in the schema cache` } });

/** A scripted database: admin@, member@ and limit@ are on the team; anyone else is not. */
export function startMockDatabase(port, { publishableKey }) {
  const calls = [];
  const state = { missing: false, down: false, limit: 300, used: {}, finishDelay: 0, finishFails: false, tickets: new Map() };
  const roles = { 'admin@example.test': 'admin', 'member@example.test': 'member', 'limit@example.test': 'member' };

  const server = http.createServer(async (req, res) => {
    const { json: args } = await readJson(req);
    const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(req.url ?? '')?.[1] ?? '';
    const call = { fn, email: '', args, headers: req.headers, rawHeaders: req.rawHeaders, url: req.url, method: req.method, askedAt: Date.now(), answeredAt: 0 };
    const reply = (status, body) => {
      call.answeredAt = Date.now();
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const who = whoIs(req, publishableKey);
    const email = String(who.claims?.email ?? '').toLowerCase();
    call.email = email;
    calls.push(call);
    if (state.down) return reply(503, { message: 'upstream connect error' });
    if (who.status) return reply(who.status, who.body);
    const role = roles[email] ?? null;
    const used = state.used[email] ?? 0;

    if (fn === 'is_member') return reply(200, role !== null);
    if (fn === 'is_admin') return reply(200, role === 'admin');
    if (!['ai_begin', 'ai_finish', 'ai_status'].includes(fn) || state.missing) {
      const miss = missingFunction(fn);
      return reply(miss.status, miss.body);
    }
    if (fn === 'ai_status') {
      return reply(200, role ? { member: true, admin: role === 'admin', limit: state.limit, used } : { member: false, admin: false, limit: 0, used: 0 });
    }
    if (fn === 'ai_begin') {
      if (!role) return reply(200, { allowed: false, reason: 'not_member', limit: 0, used: 0, admin: false });
      if (used >= state.limit) return reply(200, { allowed: false, reason: 'limit', limit: state.limit, used, admin: role === 'admin' });
      state.used[email] = used + 1;
      const ticket = randomUUID();
      state.tickets.set(ticket, { email, model: args?.p_model });
      call.ticket = ticket;
      return reply(200, { allowed: true, reason: 'ok', limit: state.limit, used: used + 1, admin: role === 'admin', ticket });
    }
    // ai_finish returns nothing. A test can make it slow to prove nobody waits for it.
    // As in the database, a ticket works once and only for the person it was given to.
    const held = state.tickets.get(args?.p_ticket);
    call.ticketOk = Boolean(held && held.email === email);
    call.model = held?.model ?? null;
    if (call.ticketOk) {
      state.tickets.delete(args.p_ticket);
      if (args.p_answered === false) state.used[email] = Math.max(0, (state.used[email] ?? 0) - 1);
    }
    if (state.finishDelay) await sleep(state.finishDelay);
    if (state.finishFails) return reply(500, { code: 'XX000', message: 'could not record' });
    return reply(204);
  });

  return new Promise((resolve) => server.listen(port, () => resolve({ calls, state, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) })));
}

/* ------------------------------------------------------------------ the same address, backed by real Postgres */

function psql(db, sql, vars) {
  return new Promise((resolve) => {
    const args = ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', db];
    for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
    const child = spawn('psql', [...args, '-f', '-'], { env: { PGHOST: 'localhost', PGPORT: '54333', PGUSER: 'postgres', ...process.env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', () => resolve({ ok: false, out: '', err: 'psql is not available' }));
    child.on('close', (code) => resolve({ ok: code === 0, out: out.trim(), err: err.trim() }));
    child.stdin.end(sql);
  });
}

const PG_CALLS = {
  ai_begin: `select public.ai_begin(p_model => :'args'::jsonb ->> 'p_model');`,
  ai_finish: `select public.ai_finish(p_ticket => (:'args'::jsonb ->> 'p_ticket')::uuid, p_input_tokens => coalesce((:'args'::jsonb ->> 'p_input_tokens')::bigint, 0), p_output_tokens => coalesce((:'args'::jsonb ->> 'p_output_tokens')::bigint, 0), p_cache_read_tokens => coalesce((:'args'::jsonb ->> 'p_cache_read_tokens')::bigint, 0), p_cache_write_tokens => coalesce((:'args'::jsonb ->> 'p_cache_write_tokens')::bigint, 0), p_answered => coalesce((:'args'::jsonb ->> 'p_answered')::boolean, true));`,
  ai_status: `select public.ai_status();`,
  is_member: `select public.is_member();`,
  is_admin: `select public.is_admin();`,
};
// The named parameters each function really has; a call with any other name fails, as it would through Supabase.
const PG_PARAMS = { ai_begin: ['p_model'], ai_finish: ['p_ticket', 'p_input_tokens', 'p_output_tokens', 'p_cache_read_tokens', 'p_cache_write_tokens', 'p_answered'], ai_status: [], is_member: [], is_admin: [] };

/** Serves /rest/v1/rpc/<function> by running the real function in Postgres as the signed-in person. */
export function startPgDatabase(port, db, { publishableKey }) {
  const server = http.createServer(async (req, res) => {
    const { json: args } = await readJson(req);
    const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(req.url ?? '')?.[1] ?? '';
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
    };
    const who = whoIs(req, publishableKey);
    if (who.status) return reply(who.status, who.body);
    if (!PG_CALLS[fn] || Object.keys(args ?? {}).some((k) => !PG_PARAMS[fn].includes(k))) {
      const miss = missingFunction(fn);
      return reply(miss.status, miss.body);
    }
    const sql = `set role authenticated;\nselect set_config('request.jwt.claims', :'claims', false);\n${PG_CALLS[fn]}\n`;
    const ran = await psql(db, sql, { claims: JSON.stringify(who.claims), args: JSON.stringify(args ?? {}) });
    if (!ran.ok) {
      if (/does not exist/.test(ran.err)) {
        const miss = missingFunction(fn);
        return reply(miss.status, miss.body);
      }
      if (/permission denied/.test(ran.err)) return reply(403, { code: '42501', message: ran.err });
      return reply(500, { message: ran.err });
    }
    const last = ran.out.split('\n').pop() ?? '';
    if (fn === 'ai_finish') return reply(204);
    if (fn === 'is_member' || fn === 'is_admin') return reply(200, last === 't');
    return reply(200, last);
  });
  return new Promise((resolve) => server.listen(port, () => resolve({ close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) })));
}

/** Runs SQL as the database owner (for setting a test database up and looking at the result). */
export const runSql = (db, sql) => psql(db, sql, {});

export async function pgAvailable() {
  const ran = await psql('postgres', 'select 1;', {});
  return ran.ok;
}
