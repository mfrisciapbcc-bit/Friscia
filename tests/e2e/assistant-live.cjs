/* eslint-disable */
// The assistant end to end, with nothing faked between the chat and the relay.
//
// What runs:
//   the app       the teamtest build (fake Supabase for sign-in and data), built so that the
//                 address it believes is Supabase is the relay below. The assistant code, the AI SDK,
//                 the Team page and the browser's cross-origin rules are all the real ones.
//   port 5316     the relay: supabase/functions/assistant/index.ts itself, under Node, through
//                 tests/relay/serve-node.mjs. A different origin from the app, so every request has a
//                 real preflight and a real streamed answer.
//   port 5317     a stand-in for Anthropic that streams scripted answers in the API's wire format, with pauses.
//   port 5318     a stand-in for the team database's REST address (ai_status, ai_begin, ai_finish,
//                 is_member, is_admin), which reads who is asking from the person's own sign-in token.
//
// How to run it (from the repository folder; the ports can be moved with LIVE_PORTS="relay,anthropic,database"):
//   TEAMTEST_SUPABASE_URL=http://127.0.0.1:5316 npx vite build --mode teamtest --outDir dist-teamtest-live
//   npx vite preview --mode teamtest --outDir dist-teamtest-live --port 5306 --strictPort --host 127.0.0.1 &
//   node tests/e2e/assistant-live.cjs http://127.0.0.1:5306 [folder for screenshots]
//   (stop the preview afterwards; the test starts and stops the relay and both stand-ins itself)
//
// No AI key is involved: the relay is given a made-up one, which only the stand-in for Anthropic accepts.
// Prints one PASS or FAIL line per check and exits non-zero on any failure or unexpected browser error.
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');

const BASE = (process.argv[2] || 'http://127.0.0.1:5306').replace(/\/$/, '');
const SHOTS = process.argv[3] || '';
const [RELAY_PORT, ANTHROPIC_PORT, DB_PORT] = (process.env.LIVE_PORTS || '5316,5317,5318').split(',').map(Number);
const ROOT = path.resolve(__dirname, '..', '..');
const RELAY_ORIGIN = `http://127.0.0.1:${RELAY_PORT}`;
const RELAY = `${RELAY_ORIGIN}/functions/v1/assistant`;
const PUBLISHABLE = 'fake-anon-key';
// Made-up values, each distinctive so the test can prove where they did and did not travel.
const API_KEY = 'sk-ant-api03-LIVE-TEST-ONLY-KEY-0000000000000000';
const SERVICE_ROLE = 'service-role-LIVE-CANARY-0000';
const OPUS = 'claude-opus-5-5';
const HAIKU = 'claude-haiku-5-5';

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` :: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600)}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 12000, step = 40) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const claimsOf = (token) => {
  try {
    return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
};

// ── Anthropic's wire format (shapes from the SDK's Beta types) ──────────────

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
  iterations: null,
  fallback_credit: null,
  speed: null,
});
let messageNo = 0;
const pieces = (s, n) => (s.length ? s.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) : []);
/** The events of one streamed answer. spec: { blocks, stop_reason, usage, size } */
function events(spec, model) {
  const u = { input_tokens: 1500, cache_creation_input_tokens: 0, cache_read_input_tokens: 9000, output_tokens: 60, ...(spec.usage || {}) };
  const out = [
    { type: 'message_start', message: { id: `msg_live_${++messageNo}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, stop_details: null, container: null, context_management: null, usage: usageBlock({ ...u, output_tokens: 1 }) } },
    { type: 'ping' },
  ];
  (spec.blocks || []).forEach((b, index) => {
    if (b.type === 'text') {
      out.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '', citations: null } });
      for (const p of pieces(b.text, b.size || spec.size || 24)) out.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: p } });
    } else if (b.type === 'thinking') {
      out.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      out.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } });
    } else if (b.type === 'tool_use') {
      out.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {}, caller: { type: 'direct' } } });
      for (const p of pieces(JSON.stringify(b.input), 19)) out.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } });
    }
    out.push({ type: 'content_block_stop', index });
  });
  out.push({
    type: 'message_delta',
    delta: { stop_reason: spec.stop_reason || 'end_turn', stop_sequence: null, stop_details: null, container: null },
    usage: { input_tokens: u.input_tokens, cache_creation_input_tokens: u.cache_creation_input_tokens, cache_read_input_tokens: u.cache_read_input_tokens, output_tokens: u.output_tokens, server_tool_use: null, iterations: null },
    context_management: null,
  });
  out.push({ type: 'message_stop' });
  return { list: out, usage: u };
}
const apiError = (type, message) => ({ type: 'error', error: { type, message }, request_id: `req_live_${type}` });
const say = (text, extra = {}) => ({ blocks: [{ type: 'text', text }], ...extra });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });

// ── The stand-in for Anthropic ──────────────────────────────────────────────

const anthropic = { queue: [], received: [], state: { rejectKey: false, modelsDown: false }, modelChecks: [] };
function startAnthropic() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
        anthropic.modelChecks.push({ headers: req.headers, url: req.url });
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_live_models' });
          res.end(JSON.stringify(body));
        };
        if (anthropic.state.modelsDown) return send(500, apiError('api_error', 'Internal server error'));
        if (anthropic.state.rejectKey || req.headers['x-api-key'] !== API_KEY) return send(401, apiError('authentication_error', 'invalid x-api-key'));
        return send(200, { data: [{ type: 'model', id: OPUS, display_name: 'Claude Opus 5.5', created_at: '2026-09-01T00:00:00Z' }], has_more: true, first_id: OPUS, last_id: OPUS });
      }
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {}
      const entry = { url: req.url, headers: req.headers, raw, body, closedEarly: false, done: false, textSent: '', usage: null, at: Date.now() };
      anthropic.received.push(entry);
      res.on('close', () => {
        if (!entry.done) entry.closedEarly = true;
      });
      const json = (status, obj, headers = {}) => {
        entry.done = true;
        res.writeHead(status, { 'content-type': 'application/json', 'request-id': obj.request_id || 'req_live_ok', ...headers });
        res.end(JSON.stringify(obj));
      };
      if (anthropic.state.rejectKey || req.headers['x-api-key'] !== API_KEY) return json(401, apiError('authentication_error', 'invalid x-api-key'));
      const next = anthropic.queue.shift();
      if (!next) return json(500, apiError('api_error', 'The test had no answer scripted for this request.'), { 'x-should-retry': 'false' });
      if (next.error) return json(next.error.status, next.error.body, next.error.headers || {});
      const { list, usage } = events(next, body?.model || OPUS);
      entry.usage = usage;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'request-id': `req_live_stream_${messageNo}`, 'anthropic-organization-id': 'org-live-test' });
      res.flushHeaders();
      for (const e of list) {
        if (entry.closedEarly || res.destroyed) return;
        if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') entry.textSent += e.delta.text;
        res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
        await sleep(next.delay === undefined ? 60 : next.delay);
      }
      entry.done = true;
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(ANTHROPIC_PORT, '127.0.0.1', () => resolve(server)));
}

// ── The stand-in for the team database ──────────────────────────────────────

const db = { calls: [], roles: {}, limit: 300, used: {}, missing: false, down: false, tickets: new Map(), tokens: new Set() };
function startDatabase() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let args = {};
      try {
        args = raw ? JSON.parse(raw) : {};
      } catch {}
      const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(req.url || '')?.[1] || '';
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1] || '';
      const claims = claimsOf(bearer);
      const email = String(claims?.email || '').toLowerCase();
      const call = { fn, args, email, token: bearer, apikey: req.headers.apikey, at: Date.now() };
      db.calls.push(call);
      if (bearer) db.tokens.add(bearer);
      const reply = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      if (db.down) return reply(503, { message: 'upstream connect error' });
      if (req.headers.apikey !== PUBLISHABLE) return reply(401, { message: 'Invalid API key' });
      if (!claims) return reply(401, { code: 'PGRST301', message: 'JWSError JWSInvalidSignature' });
      if (claims.exp && claims.exp < Date.now() / 1000) return reply(401, { code: 'PGRST303', message: 'JWT expired' });
      const role = db.roles[email] || null;
      const used = db.used[email] || 0;
      if (fn === 'is_member') return reply(200, role !== null);
      if (fn === 'is_admin') return reply(200, role === 'admin');
      if (!['ai_status', 'ai_begin', 'ai_finish'].includes(fn) || db.missing) {
        return reply(404, { code: 'PGRST202', details: null, hint: null, message: `Could not find the function public.${fn} in the schema cache` });
      }
      if (fn === 'ai_status') return reply(200, role ? { member: true, admin: role === 'admin', limit: db.limit, used } : { member: false, admin: false, limit: 0, used: 0 });
      if (fn === 'ai_begin') {
        if (!role) return reply(200, { allowed: false, reason: 'not_member', limit: 0, used: 0, admin: false });
        if (used >= db.limit) return reply(200, { allowed: false, reason: 'limit', limit: db.limit, used, admin: role === 'admin' });
        db.used[email] = used + 1;
        const ticket = randomUUID();
        call.ticket = ticket;
        db.tickets.set(ticket, { email, model: args.p_model });
        return reply(200, { allowed: true, reason: 'ok', limit: db.limit, used: used + 1, admin: role === 'admin', ticket });
      }
      // ai_finish: a ticket works once, for the person it was handed to.
      const held = db.tickets.get(args.p_ticket);
      call.ticketOk = Boolean(held && held.email === email);
      call.model = held ? held.model : null;
      if (call.ticketOk) {
        db.tickets.delete(args.p_ticket);
        if (args.p_answered === false) db.used[email] = Math.max(0, (db.used[email] || 0) - 1);
      }
      return reply(204);
    });
  });
  return new Promise((resolve) => server.listen(DB_PORT, '127.0.0.1', () => resolve(server)));
}
const dbCalls = (fn, since = 0) => db.calls.slice(since).filter((c) => c.fn === fn);

// ── The relay, and what stands at its address when it is not there ─────────

let relay = null;
let stub = null;
/** The relay running is today's copy with the normal settings. */
let relayNormal = false;
const relayLog = [];
async function stopRelay() {
  if (stub) {
    const s = stub;
    stub = null;
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  if (!relay) return;
  const child = relay;
  relay = null;
  await new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill();
  });
}
async function startRelay(extra = {}) {
  await stopRelay();
  const env = {
    ...process.env,
    PORT: String(RELAY_PORT),
    SUPABASE_URL: `http://127.0.0.1:${DB_PORT}`,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${ANTHROPIC_PORT}`,
    ANTHROPIC_API_KEY: API_KEY,
    // There on Supabase as well. The relay must never use it or let it out.
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE,
    SHIM_DISCONNECT: 'both',
    NODE_NO_WARNINGS: '1',
    ...extra,
  };
  for (const [k, v] of Object.entries(env)) if (v === null) delete env[k];
  relayNormal = Object.keys(extra).length === 0;
  const child = spawn(process.execPath, [path.join(ROOT, 'tests', 'relay', 'serve-node.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let up = false;
  const take = (d) => {
    const t = d.toString('utf8');
    if (t.includes('relay listening')) up = true;
    relayLog.push(t);
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  relay = child;
  if (!(await until(() => up, 10000))) throw new Error(`The relay did not start: ${relayLog.join('').slice(-400)}`);
}
/** Something other than the relay at its address: Supabase's own answers when the function is missing or closed off. */
async function startStub(kind) {
  await stopRelay();
  stub = http.createServer((req, res) => {
    const cors = kind === 'no_cors' ? {} : { 'access-control-allow-origin': '*' };
    if (req.method === 'OPTIONS' && kind !== 'no_cors') {
      res.writeHead(200, { ...cors, 'access-control-allow-headers': req.headers['access-control-request-headers'] || '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' });
      return res.end();
    }
    if (kind === 'gateway_401') {
      res.writeHead(401, { ...cors, 'content-type': 'application/json' });
      return res.end(JSON.stringify({ code: 401, message: 'Invalid JWT' }));
    }
    res.writeHead(404, { ...cors, 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Requested function was not found' }));
  });
  await new Promise((r) => stub.listen(RELAY_PORT, '127.0.0.1', r));
}
/** A copy of the relay from before the Haiku model was added: what an owner has after updating the app but not the function. */
function oldRelayCopy() {
  const src = fs.readFileSync(path.join(ROOT, 'supabase', 'functions', 'assistant', 'index.ts'), 'utf8');
  const old = src.replace(/const ALLOWED_MODELS = \[[^\]]*\];/, "const ALLOWED_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5'];");
  if (old === src) throw new Error('could not make the out-of-date copy');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'relay-old-'));
  const file = path.join(dir, 'index.ts');
  fs.writeFileSync(file, old);
  return file;
}

// ── Driving the page ────────────────────────────────────────────────────────

const panel = (page) => page.getByRole('dialog', { name: 'Assistant' });
const launcher = (page) => page.getByRole('button', { name: /^Open the assistant/ });
const box = (page) => panel(page).getByRole('textbox', { name: 'Message to the assistant' });
const answers = (page) => panel(page).locator('[data-assistant="answer"]');
const cards = (page) => panel(page).locator('[data-assistant="change"]');
const problems = (page) => panel(page).locator('[data-assistant="error"]');
const notices = (page) => panel(page).locator('[data-assistant="notice"]');
const lastUser = (body) => body.messages[body.messages.length - 1];
const resultsIn = (body) => (Array.isArray(lastUser(body).content) ? lastUser(body).content.filter((b) => b.type === 'tool_result') : []);

async function openPanel(page) {
  if (!(await panel(page).isVisible().catch(() => false))) await launcher(page).click();
  await panel(page).waitFor();
}
async function closePanel(page) {
  if (await panel(page).isVisible().catch(() => false)) await panel(page).getByRole('button', { name: 'Close the assistant' }).click();
  await sleep(150);
}
async function ask(page, words) {
  await box(page).fill(words);
  await box(page).press('Enter');
}
async function idle(page) {
  await panel(page).getByRole('button', { name: 'Stop' }).waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
  await sleep(150);
}
async function newChat(page) {
  await openPanel(page);
  const b = panel(page).getByRole('button', { name: 'New chat' }).first();
  if (await b.count()) await b.click();
  await sleep(120);
}
async function signIn(page, email, password) {
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForTimeout(500);
}
const sessionToken = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('fake-supabase-session') || 'null')?.access_token || '');
/** Stands in for Supabase handing the browser a new token (it does so about hourly). */
async function setToken(page, token) {
  await page.evaluate((t) => {
    const s = JSON.parse(sessionStorage.getItem('fake-supabase-session'));
    s.access_token = t;
    sessionStorage.setItem('fake-supabase-session', JSON.stringify(s));
  }, token);
}
const tokenFor = (email, extra = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: `user-${email}`, email, role: 'authenticated', session_id: randomUUID(), iat: now, exp: now + 3600, ...extra })}.fake-signature-${randomUUID().slice(0, 8)}`;
};
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
const fakeDb = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('fake-supabase-db') || '{}'));

let cleanup = null;
async function scenario(name, fn) {
  console.log(`== ${name}`);
  try {
    await fn();
  } catch (e) {
    check(`${name} ran to the end`, false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
  }
  anthropic.queue.length = 0;
  if (cleanup) await cleanup().catch((e) => console.log('cleanup problem:', e.message));
}

(async () => {
  const servers = [await startAnthropic(), await startDatabase()];
  await startRelay();
  db.roles = { 'admin@example.com': 'admin', 'pm@example.com': 'member' };

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const errors = [];
  let expecting = false;
  const network = [];
  const watch = (p, who) => {
    p.on('pageerror', (e) => errors.push(`${who} page error: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() !== 'error') return;
      // A request scripted to fail is logged by the browser. Expected inside an error scenario, nowhere else.
      if (expecting && /Failed to load resource|net::ERR_|CORS policy|blocked by CORS/.test(m.text())) return;
      errors.push(`${who} console error: ${m.text()}`);
    });
    p.on('request', (r) => network.push({ dir: 'out', url: r.url(), method: r.method(), headers: r.headers(), body: r.postData() || '' }));
    p.on('response', async (r) => {
      const entry = { dir: 'in', url: r.url(), status: r.status(), headers: await r.allHeaders().catch(() => ({})), body: '' };
      network.push(entry);
      if (r.url().startsWith(RELAY_ORIGIN)) entry.body = await r.text().catch(() => '');
    });
  };
  const page = await context.newPage();
  watch(page, 'admin');
  cleanup = async () => {
    expecting = false;
    anthropic.state.rejectKey = false;
    anthropic.state.modelsDown = false;
    db.missing = false;
    db.down = false;
    db.limit = 300;
    db.roles = { 'admin@example.com': 'admin', 'pm@example.com': 'member' };
    await page.evaluate(() => localStorage.removeItem('fake-supabase-offline')).catch(() => {});
    if (!relay || stub || !relayNormal) await startRelay();
    const held = claimsOf(await sessionToken(page).catch(() => ''));
    if (held && held.exp < Date.now() / 1000) await setToken(page, tokenFor(held.email));
  };

  // ── Set up: the admin signs in, links to the directory, adds a teammate and loads the demo projects ──
  await page.goto(BASE);
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
  await page.waitForTimeout(300);
  await signIn(page, 'admin@example.com', 'password123');
  await page.goto(`${BASE}/#/settings`);
  await page.waitForTimeout(300);
  await page.fill('#link-name', 'Dana Admin');
  await page.fill('#link-title', 'Senior PM');
  await page.fill('#link-newco', 'Test Builders LLC');
  await page.getByRole('button', { name: 'Link me' }).click();
  await page.waitForTimeout(400);
  await page.goto(`${BASE}/#/team`);
  await page.waitForTimeout(300);
  await page.fill('#new-member', 'pm@example.com');
  await page.getByRole('button', { name: 'Add to team' }).click();
  await page.waitForTimeout(300);
  await page.goto(`${BASE}/#/settings`);
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Load demo projects' }).click();
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/#/p/p_library`);
  await page.waitForTimeout(400);
  const firstToken = await sessionToken(page);
  check('the fake sign-in hands out a token shaped like Supabase\'s', claimsOf(firstToken)?.email === 'admin@example.com', firstToken);

  // ── 1. Opening the panel asks the real relay whether it is set up ──
  await scenario('opening the panel', async () => {
    const since = db.calls.length;
    await openPanel(page);
    check('the setup check reaches the database through the relay, as the person', await until(() => dbCalls('ai_status', since).some((c) => c.email === 'admin@example.com' && c.apikey === PUBLISHABLE)));
    await sleep(300);
    check('a working setup shows no setup notice', (await panel(page).locator('[data-assistant="banner"]').count()) === 0);
    const health = network.filter((n) => n.dir === 'out' && n.url.startsWith(`${RELAY}/health`));
    check('the check goes to the relay on its own origin', health.length > 0 && !health[0].url.startsWith(BASE), health.map((h) => h.url));
  });

  // ── 2. A question answered after two rounds of look-ups, the answer arriving piece by piece ──
  let lookups = [];
  await scenario('a question with look-ups', async () => {
    const sinceA = anthropic.received.length;
    const sinceDb = db.calls.length;
    const final = 'There are **two open RFIs** on the Northside library job. Both are waiting on the architect, and the older one is due this week, so it is worth a call today.';
    anthropic.queue.push({ blocks: [{ type: 'thinking', signature: 'SIG_LIVE_ONE' }, { type: 'text', text: 'Let me look that up.' }, use('toolu_live_1', 'list_projects', {})], stop_reason: 'tool_use', usage: { input_tokens: 2100, cache_creation_input_tokens: 14000, cache_read_input_tokens: 0, output_tokens: 75 } });
    anthropic.queue.push({ blocks: [{ type: 'thinking', signature: 'SIG_LIVE_TWO' }, use('toolu_live_2', 'search_items', { project: 'p_library', tool: 'rfis', state: 'open' })], stop_reason: 'tool_use', usage: { input_tokens: 650, cache_creation_input_tokens: 900, cache_read_input_tokens: 14000, output_tokens: 48 } });
    anthropic.queue.push({ blocks: [{ type: 'text', text: final }], size: 12, delay: 120, usage: { input_tokens: 820, cache_creation_input_tokens: 1300, cache_read_input_tokens: 14900, output_tokens: 61 } });
    await ask(page, 'Which RFIs are open on the library job?');

    // Watch the answer grow while the stand-in is still sending it.
    const seen = [];
    let whileSending = 0;
    const end = Date.now() + 25000;
    while (Date.now() < end) {
      const all = await answers(page).allInnerTexts().catch(() => []);
      const t = all.join('\n');
      if (t && seen[seen.length - 1] !== t) {
        seen.push(t);
        const last = anthropic.received[anthropic.received.length - 1];
        if (anthropic.received.length - sinceA === 3 && last && !last.done) whileSending++;
      }
      if (t.includes('worth a call today')) break;
      await sleep(30);
    }
    await idle(page);
    const growing = seen.filter((t) => t.includes('two open RFIs') || t.includes('There are'));
    check('the answer appears a piece at a time, while it is still arriving', whileSending >= 3 && growing.length >= 3, { whileSending, steps: seen.length });
    check('the whole answer is shown in the end', (await answers(page).last().innerText()).includes('worth a call today'));
    lookups = anthropic.received.slice(sinceA);
    check('three requests reached Anthropic (two rounds of look-ups, then the answer)', lookups.length === 3, lookups.length);
    check('the look-ups are shown as they happen', (await panel(page).locator('[data-assistant="activity"]').count()) >= 2);
    const r2 = lookups[1]?.body;
    const r3 = lookups[2]?.body;
    const res2 = r2 ? resultsIn(r2) : [];
    const res3 = r3 ? resultsIn(r3) : [];
    check('the project list went back to the AI from the team\'s real data', res2.length === 1 && res2[0].tool_use_id === 'toolu_live_1' && /Northside Branch Library Renovation/.test(JSON.stringify(res2[0].content)), JSON.stringify(res2).slice(0, 200));
    check('the RFI search went back to the AI', res3.length === 1 && res3[0].tool_use_id === 'toolu_live_2' && /RFI-/.test(JSON.stringify(res3[0].content)), JSON.stringify(res3).slice(0, 200));
    check('what the AI said (thinking included) goes back exactly as it came', r3 && JSON.stringify(r3.messages).includes('SIG_LIVE_ONE') && JSON.stringify(r3.messages).includes('SIG_LIVE_TWO'));
    const b = lookups[0]?.body || {};
    check('each request asks for the default model with the agreed settings', lookups.every((l) => l.body.model === OPUS && l.body.max_tokens === 32000 && l.body.output_config?.effort === 'medium' && l.body.stream === true && l.body.thinking === undefined && l.body.temperature === undefined && l.body.tool_choice === undefined), JSON.stringify({ model: b.model, max_tokens: b.max_tokens, output_config: b.output_config, thinking: b.thinking }));
    check('Opus requests carry the server-side fallback, header and field', lookups.every((l) => /server-side-fallback-2026-07-01/.test(l.headers['anthropic-beta'] || '') && l.body.fallbacks === 'default'), lookups.map((l) => l.headers['anthropic-beta']));
    check('the eleven tools and the cached instructions arrive intact', Array.isArray(b.tools) && b.tools.length === 11 && Array.isArray(b.system) && b.system[0].cache_control?.type === 'ephemeral');
    // The query string the SDK sent is what Anthropic saw.
    const sent = network.filter((n) => n.dir === 'out' && n.method === 'POST' && n.url.startsWith(`${RELAY}/v1/messages`)).slice(-3);
    check('the query string is passed on unchanged', sent.length === 3 && sent.every((s, i) => new URL(s.url).search === new URL(`http://x${lookups[i].url}`).search), { browser: sent.map((s) => s.url), anthropic: lookups.map((l) => l.url) });
    check('the relay adds the key, and only Anthropic\'s own headers go with it', lookups.every((l) => l.headers['x-api-key'] === API_KEY && !l.headers.authorization && !l.headers.apikey && !Object.keys(l.headers).some((h) => h.startsWith('x-stainless') || h === 'anthropic-dangerous-direct-browser-access') && /^\d{4}-\d{2}-\d{2}$/.test(l.headers['anthropic-version'] || '')), lookups.map((l) => Object.keys(l.headers)));

    // Counting: one ai_begin per request, one ai_finish per finished answer with exactly what Anthropic reported.
    await until(() => dbCalls('ai_finish', sinceDb).length >= 3, 4000);
    const begins = dbCalls('ai_begin', sinceDb);
    const finishes = dbCalls('ai_finish', sinceDb);
    check('every request is counted once, for the person asking, on the model asked for', begins.length === 3 && begins.every((c) => c.email === 'admin@example.com' && c.args.p_model === OPUS), begins.map((c) => [c.email, c.args.p_model]));
    const matches = lookups.map((l, i) => {
      const f = finishes.find((x) => x.args.p_ticket === begins[i]?.ticket);
      return f && f.ticketOk && f.args.p_input_tokens === l.usage.input_tokens && f.args.p_output_tokens === l.usage.output_tokens && f.args.p_cache_read_tokens === l.usage.cache_read_input_tokens && f.args.p_cache_write_tokens === l.usage.cache_creation_input_tokens;
    });
    check('the usage reported to ai_finish is exactly what Anthropic sent, request by request', finishes.length === 3 && matches.every(Boolean), { sent: lookups.map((l) => l.usage), reported: finishes.map((f) => f.args) });
    check('today\'s count for the person went up by three', db.used['admin@example.com'] === 3, db.used);
    await shot(page, 'live-desktop-light-answer');
  });

  // ── 3. What the browser can read across origins ──
  await scenario('headers the browser can read', async () => {
    const token = await sessionToken(page);
    anthropic.queue.push(say('Short answer.'));
    anthropic.queue.push({ error: { status: 429, body: apiError('rate_limit_error', 'Rate limited.'), headers: { 'retry-after': '7', 'retry-after-ms': '7000', 'anthropic-ratelimit-requests-remaining': '0', 'x-should-retry': 'true' } } });
    expecting = true;
    const seen = await page.evaluate(
      async ({ relay, token, apikey }) => {
        const h = { authorization: `Bearer ${token}`, apikey, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' };
        const body = JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hello' }] });
        const read = (res, names) => Object.fromEntries(names.map((n) => [n, res.headers.get(n)]));
        const ok = await fetch(`${relay}/v1/messages?beta=true`, { method: 'POST', headers: h, body });
        const okText = await ok.text();
        const limited = await fetch(`${relay}/v1/messages`, { method: 'POST', headers: h, body });
        await limited.text();
        const refused = await fetch(`${relay}/v1/messages`, { method: 'POST', headers: { ...h, authorization: 'Bearer nonsense' }, body });
        const refusedBody = await refused.json();
        return {
          ok: { status: ok.status, ...read(ok, ['content-type', 'request-id', 'anthropic-organization-id']), events: (okText.match(/^event: /gm) || []).length },
          limited: { status: limited.status, ...read(limited, ['retry-after', 'retry-after-ms', 'request-id', 'x-should-retry', 'anthropic-ratelimit-requests-remaining']) },
          refused: { status: refused.status, body: refusedBody, ...read(refused, ['x-should-retry']) },
        };
      },
      { relay: RELAY, token, apikey: PUBLISHABLE },
    );
    expecting = false;
    check('a streamed answer: its type and request id are readable from the page', seen.ok.status === 200 && /text\/event-stream/.test(seen.ok['content-type'] || '') && /^req_live_stream_/.test(seen.ok['request-id'] || '') && seen.ok['anthropic-organization-id'] === 'org-live-test' && seen.ok.events > 4, seen.ok);
    check('Anthropic\'s 429: retry-after, request-id, x-should-retry and its anthropic-* headers are readable', seen.limited.status === 429 && seen.limited['retry-after'] === '7' && seen.limited['retry-after-ms'] === '7000' && seen.limited['request-id'] === 'req_live_rate_limit_error' && seen.limited['x-should-retry'] === 'true' && seen.limited['anthropic-ratelimit-requests-remaining'] === '0', seen.limited);
    check('a relay error: the agreed shape, and x-should-retry: false is readable', seen.refused.status === 401 && seen.refused.body.type === 'error' && seen.refused.body.error?.type === 'authentication_error' && seen.refused.body.relay === 'not_signed_in' && seen.refused['x-should-retry'] === 'false', seen.refused);
  });

  // ── 4. A fresh sign-in token for every request ──
  await scenario('a new sign-in token', async () => {
    const fresh = tokenFor('admin@example.com');
    await setToken(page, fresh);
    const since = db.calls.length;
    anthropic.queue.push(say('Yes, still here.'));
    await ask(page, 'Are you still there?');
    await idle(page);
    const begin = dbCalls('ai_begin', since)[0];
    check('the next request carries the token the browser holds now', begin && begin.token === fresh, begin && begin.token.slice(0, 20));
    await until(() => dbCalls('ai_finish', since).length > 0, 3000);
    check('and its usage is reported with that same token', dbCalls('ai_finish', since)[0]?.token === fresh);
  });

  // ── 5. A change proposed, approved and really made ──
  await scenario('a change approved', async () => {
    const data = await fakeDb(page);
    const rfi = (data.tables?.records || []).find((r) => r.tool === 'rfis' && r.project_id === 'p_library' && r.data?.status === 'Open');
    check('the demo data has an open RFI to work with', !!rfi);
    if (!rfi) return;
    const since = anthropic.received.length;
    anthropic.queue.push({ blocks: [{ type: 'text', text: `I can close ${rfi.data.number} for you.` }, use('toolu_live_change', 'update_item', { tool: 'rfis', id: rfi.id, fields: { status: 'Closed' } })], stop_reason: 'tool_use' });
    anthropic.queue.push(say(`Done. ${rfi.data.number} is closed.`));
    await ask(page, `Close ${rfi.data.number}, the architect answered it.`);
    const card = cards(page).last();
    await card.waitFor({ timeout: 15000 });
    check('the change is shown as a card waiting for approval', (await card.getAttribute('data-state')) === 'pending' && /Closed/.test(await card.innerText()));
    check('nothing is changed before approval', (await fakeDb(page)).tables.records.find((r) => r.id === rfi.id).data.status === 'Open');
    check('the conversation waits for the person: no request goes out', (await sleep(600), anthropic.received.length - since === 1));
    await shot(page, 'live-desktop-light-card');
    await card.getByRole('button', { name: 'Approve', exact: true }).click();
    await until(async () => (await fakeDb(page)).tables.records.find((r) => r.id === rfi.id).data.status === 'Closed', 6000);
    check('approving it really closes the RFI in the team data', (await fakeDb(page)).tables.records.find((r) => r.id === rfi.id).data.status === 'Closed');
    await until(() => anthropic.received.length - since === 2, 8000);
    await idle(page);
    const back = anthropic.received[since + 1]?.body;
    const res = back ? resultsIn(back) : [];
    check('the AI is told the change was approved and made', res.length === 1 && res[0].tool_use_id === 'toolu_live_change' && /"approved":true/.test(String(res[0].content)), JSON.stringify(res).slice(0, 200));
    check('the answer after it is shown', (await answers(page).last().innerText()).includes('is closed'));
    await page.goto(`${BASE}/#/p/p_library/rfis/${rfi.id}`);
    await page.waitForTimeout(500);
    check('the RFI page shows it closed', (await page.locator('select[aria-label="Change status"]').inputValue().catch(() => '')) === 'Closed' || /Closed/.test(await page.locator('main').innerText()));
  });

  // ── 6. Stop part-way through an answer ──
  await scenario('stop', async () => {
    await openPanel(page);
    const sinceDb = db.calls.length;
    const long = Array.from({ length: 40 }, (_, i) => `Line ${String(i).padStart(2, '0')} of the long answer. `).join('');
    anthropic.queue.push({ blocks: [{ type: 'text', text: long }], size: 29, delay: 150, usage: { input_tokens: 3333, cache_creation_input_tokens: 44, cache_read_input_tokens: 15555, output_tokens: 900 } });
    await ask(page, 'Give me a long answer.');
    await until(async () => /Line 04/.test((await answers(page).allInnerTexts()).join(' ')), 15000);
    const entry = anthropic.received[anthropic.received.length - 1];
    await panel(page).getByRole('button', { name: 'Stop' }).click();
    const stoppedAt = Date.now();
    check('Stop cancels the request at Anthropic, through the relay', await until(() => entry.closedEarly, 4000), { closedEarly: entry.closedEarly, done: entry.done });
    console.log(`   (Anthropic saw the hang-up ${Date.now() - stoppedAt} ms after Stop)`);
    const sentChars = entry.textSent.length;
    await sleep(800);
    check('Anthropic stopped sending once the request was cancelled', entry.textSent.length === sentChars && sentChars < long.length, { sent: entry.textSent.length, of: long.length });
    await idle(page);
    const shown = (await answers(page).last().innerText()).trim();
    check('the words already shown stay on screen', /Line 0[0-4]/.test(shown) && !/Line 39/.test(shown), shown.slice(-80));
    check('the panel is ready for the next question', await box(page).isEnabled());
    await until(() => dbCalls('ai_finish', sinceDb).length > 0, 4000);
    const f = dbCalls('ai_finish', sinceDb)[0];
    const estimate = Math.ceil(entry.textSent.length / 4);
    check('the usage of the stopped answer is still reported: what Anthropic said it read, and an estimate of what it wrote', f && f.ticketOk && f.args.p_input_tokens === 3333 && f.args.p_cache_read_tokens === 15555 && f.args.p_cache_write_tokens === 44 && f.args.p_output_tokens >= estimate - 8 && f.args.p_output_tokens <= estimate, { reported: f && f.args, estimate, chars: entry.textSent.length });
  });

  // ── 7. An admin changes the model while the chat is open ──
  await scenario('changing the model during a chat', async () => {
    await page.goto(`${BASE}/#/team`);
    await page.waitForTimeout(400);
    await openPanel(page);
    const form = page.locator('#assistant');
    await form.getByText('Claude Haiku 5.5', { exact: true }).click();
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await form.getByText('Saved. It applies to the next question anyone asks.').waitFor({ timeout: 6000 });
    check('the panel stays open while the setting is saved', await panel(page).isVisible());
    const sinceA = anthropic.received.length;
    const sinceDb = db.calls.length;
    anthropic.queue.push({ blocks: [{ type: 'thinking', signature: 'SIG_HAIKU' }, use('toolu_live_h1', 'get_project', { project: 'p_library' })], stop_reason: 'tool_use' });
    anthropic.queue.push(say('The library job is on schedule.'));
    await ask(page, 'How is the library job doing?');
    await until(() => anthropic.received.length - sinceA >= 2, 15000);
    await idle(page);
    const asked = anthropic.received.slice(sinceA);
    check('the next question goes to the newly chosen model', asked.length === 2 && asked.every((a) => a.body.model === HAIKU), asked.map((a) => a.body.model));
    check('Haiku requests leave out the fallback header and field', asked.every((a) => !/server-side-fallback/.test(a.headers['anthropic-beta'] || '') && a.body.fallbacks === undefined), asked.map((a) => [a.headers['anthropic-beta'], a.body.fallbacks]));
    check('the earlier conversation, Opus\'s reasoning included, is carried over unchanged', JSON.stringify(asked[0].body.messages).includes('SIG_LIVE_ONE'));
    check('the relay counts it under the new model', dbCalls('ai_begin', sinceDb).every((c) => c.args.p_model === HAIKU) && dbCalls('ai_begin', sinceDb).length === 2);
    await until(() => dbCalls('ai_finish', sinceDb).length >= 2, 3000);
    check('and its usage is reported against those requests', dbCalls('ai_finish', sinceDb).every((c) => c.ticketOk && c.model === HAIKU));
    // Back to the default for the rest of the run.
    await closePanel(page);
    await form.getByText('Claude Opus 5.5', { exact: true }).click();
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await form.getByText('Saved. It applies to the next question anyone asks.').waitFor({ timeout: 6000 });
  });

  // ── 8. Every relay error, and Anthropic's own, as the person sees them ──
  const errorCase = async (name, setup, expected, buttons, after) => {
    await scenario(`error: ${name}`, async () => {
      await page.goto(`${BASE}/#/p/p_library`);
      await page.waitForTimeout(250);
      await newChat(page);
      if (setup) await setup();
      expecting = true;
      await ask(page, `Question for the ${name} check`);
      const el = problems(page).last();
      const shown = await until(async () => ((await problems(page).count()) ? (await el.locator('p').first().innerText()).trim() : ''), 25000);
      check(`${name}: the panel says so in plain words`, expected.test(shown || ''), shown);
      if (buttons) {
        const labels = (await el.getByRole('button').allInnerTexts()).map((t) => t.trim());
        check(`${name}: it offers the right next step`, JSON.stringify(labels) === JSON.stringify(buttons), labels);
      }
      check(`${name}: no code, status number or raw error is shown`, !/\b(4\d\d|5\d\d)\b|error_type|relay|_error|\{/.test(shown || ''), shown);
      await idle(page);
      if (after) await after(shown);
    });
  };

  await errorCase(
    'sign-in expired',
    async () => setToken(page, tokenFor('admin@example.com', { exp: Math.floor(Date.now() / 1000) - 60 })),
    /^Your sign-in has expired, so the assistant could not answer\. Sign out and back in, then ask again\.$/,
    ['Try again', 'Sign out'],
    async () => setToken(page, tokenFor('admin@example.com')),
  );
  await errorCase(
    'not on the team',
    async () => {
      db.roles = { 'pm@example.com': 'member' };
    },
    /^You are signed in, but you are not on this team yet, so the assistant is not available to you\. Ask a team admin to add you\.$/,
    [],
  );
  await errorCase(
    'daily limit',
    async () => {
      db.limit = 5;
      db.used['admin@example.com'] = 5;
    },
    /^You have used all 5 of your assistant requests for today\. Each look-up the assistant makes counts as one\. It resets tomorrow\. You can raise each person's daily limit on the Team page\.$/,
    ['Open the Team page'],
    async () => {
      const since = anthropic.received.length;
      await sleep(200);
      check('daily limit: the request never reaches Anthropic', anthropic.received.length === since);
      db.used['admin@example.com'] = 0;
    },
  );
  await errorCase(
    'assistant paused (limit 0)',
    async () => {
      db.limit = 0;
    },
    /^The assistant is paused, because the daily limit on the Team page is set to 0\. Raise it there to turn the assistant back on\.$/,
    ['Open the Team page'],
  );
  await errorCase(
    'no AI key saved',
    async () => startRelay({ ANTHROPIC_API_KEY: null }),
    /^The assistant is not set up yet\. The setup steps are on the Team page\.$/,
    ['Open the Team page'],
  );
  await errorCase(
    'database update not run',
    async () => {
      db.missing = true;
    },
    /^The assistant is not set up yet\. The setup steps are on the Team page\.$/,
    ['Open the Team page'],
  );
  await errorCase(
    'AI key rejected',
    async () => {
      anthropic.state.rejectKey = true;
    },
    /^The AI service did not accept the team's AI key, so the assistant could not answer\. Check the key on the Team page\.$/,
    ['Open the Team page', 'Try again'],
  );
  await errorCase(
    'an out-of-date function and a model it does not know',
    async () => {
      await startRelay({ RELAY_SOURCE: oldRelayCopy() });
      await page.evaluate((m) => {
        const db = JSON.parse(localStorage.getItem('fake-supabase-db'));
        db.ai_settings = { model: m, daily_limit: 300 };
        localStorage.setItem('fake-supabase-db', JSON.stringify(db));
      }, HAIKU);
    },
    /^The assistant could not send that\. The AI model chosen on the Team page is not one this copy of the assistant function can use\. An admin can choose another model there, or update the function if the Team page says it is out of date\.$/,
    ['Try again', 'Open the Team page'],
    async () => {
      await page.evaluate(() => {
        const db = JSON.parse(localStorage.getItem('fake-supabase-db'));
        db.ai_settings = { model: 'claude-opus-5-5', daily_limit: 300 };
        localStorage.setItem('fake-supabase-db', JSON.stringify(db));
      });
      await startRelay();
    },
  );
  let downTries = 0;
  await errorCase(
    'team database unreachable',
    async () => {
      db.down = true;
      downTries = db.calls.length;
    },
    /^The assistant could not reach the team database\. Try again in a minute\.$/,
    ['Try again'],
    async () => check('team database unreachable: the AI library tried twice more by itself first', dbCalls('ai_begin', downTries).length === 3, dbCalls('ai_begin', downTries).length),
  );
  await errorCase(
    'Anthropic overloaded',
    async () => anthropic.queue.push({ error: { status: 529, body: apiError('overloaded_error', 'Overloaded'), headers: { 'x-should-retry': 'false' } } }),
    /^The AI service is busy right now\. Try again in a moment\.$/,
    ['Try again'],
  );
  let limitedFrom = 0;
  await errorCase(
    'Anthropic rate limit',
    async () => {
      limitedFrom = anthropic.received.length;
      for (let i = 0; i < 3; i++) anthropic.queue.push({ error: { status: 429, body: apiError('rate_limit_error', 'Rate limited.'), headers: { 'retry-after-ms': '50', 'x-should-retry': 'true' } } });
    },
    /^The AI service is handling a lot of requests right now\. Wait a minute and try again\.$/,
    ['Try again'],
    async () => check('Anthropic rate limit: the AI library honoured retry-after and tried three times', anthropic.received.length - limitedFrom === 3, anthropic.received.length - limitedFrom),
  );
  await errorCase(
    'model not available on the account (Anthropic 404)',
    async () => anthropic.queue.push({ error: { status: 404, body: apiError('not_found_error', 'model: claude-opus-5-5') } }),
    /^The AI model chosen for the assistant is not available on the team's AI account\. Choose another model on the Team page\.$/,
    ['Open the Team page'],
  );
  await errorCase(
    'function not deployed (Supabase 404)',
    async () => startStub('not_found'),
    /^The assistant is not set up yet\. The setup steps are on the Team page\.$/,
    ['Open the Team page'],
  );
  await errorCase(
    'function not deployed, and Supabase\'s 404 unreadable (no CORS)',
    async () => startStub('no_cors'),
    /^The assistant is not answering\. It may not be set up yet\. Press Check connection on the Team page to see what to do\.$/,
    ['Open the Team page', 'Try again'],
    async () => {
      check('the same notice shows at the top of the panel', /^The assistant is not answering/.test(await panel(page).locator('[data-assistant="banner"]').innerText().catch(() => '')));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
      await sleep(250);
      await shot(page, 'live-chat-phone-dark-not-answering');
      await page.setViewportSize({ width: 1360, height: 900 });
      await page.emulateMedia({ colorScheme: 'light' });
    },
  );
  await errorCase(
    'no connection at all',
    async () => {
      await startStub('no_cors');
      await stopRelay();
      await page.evaluate(() => localStorage.setItem('fake-supabase-offline', '1'));
    },
    /^The assistant could not be reached\. Check your connection and try again\.$/,
    ['Try again'],
  );
  await errorCase(
    'Supabase sign-in check still on (Supabase 401)',
    async () => startStub('gateway_401'),
    /^Supabase turned the request away before it reached the assistant\. Sign out and back in; if that does not fix it, check the assistant setup on the Team page \(step 4\)\.$/,
    ['Sign out', 'Open the Team page'],
  );

  // ── 9. The allowance line, then a teammate who is not an admin ──
  await scenario('the allowance line', async () => {
    db.used['admin@example.com'] = 250;
    await page.goto(`${BASE}/#/p/p_library`);
    await newChat(page);
    const line = panel(page).getByText('You have 50 of your 300 assistant requests left for today. Each look-up counts as one.');
    check('nearly used up: the panel says how many are left', await until(() => line.isVisible().catch(() => false), 5000));
    await shot(page, 'live-desktop-light-allowance');
    db.used['admin@example.com'] = 0;
  });

  await scenario('a teammate', async () => {
    const pm = await context.newPage();
    watch(pm, 'teammate');
    await pm.goto(BASE);
    await pm.waitForTimeout(300);
    await pm.getByRole('button', { name: 'Create an account' }).click();
    await pm.fill('#login-name', 'Pam Member');
    await pm.fill('#login-email', 'pm@example.com');
    await pm.fill('#login-password', 'secret123');
    await pm.fill('#login-confirm', 'secret123');
    await pm.getByRole('button', { name: 'Create account' }).click();
    await pm.waitForTimeout(700);
    await pm.goto(`${BASE}/#/p/p_library`);
    await pm.waitForTimeout(400);
    const since = db.calls.length;
    await openPanel(pm);
    anthropic.queue.push(say('Hello Pam.'));
    await ask(pm, 'Hello');
    await idle(pm);
    check('a teammate\'s request is counted under their own email', dbCalls('ai_begin', since).length === 1 && dbCalls('ai_begin', since)[0].email === 'pm@example.com');
    const pmToken = await sessionToken(pm);
    check('each person\'s own token is used, not the admin\'s', dbCalls('ai_begin', since)[0].token === pmToken && pmToken !== (await sessionToken(page)));
    db.limit = 1;
    expecting = true;
    await ask(pm, 'And again');
    const el = problems(pm).last();
    const shown = await until(async () => ((await problems(pm).count()) ? (await el.locator('p').first().innerText()).trim() : ''), 10000);
    check('a teammate at the limit is told so, without the admin\'s Team page button', /^You have used all 1 of your assistant requests for today\. Each look-up the assistant makes counts as one\. It resets tomorrow\.$/.test(shown) && (await el.getByRole('button').count()) === 0, shown);
    expecting = false;
    db.limit = 300;
    await pm.close();
  });

  // ── 10. "Check connection" on the Team page, against the real relay, in each state ──
  const states = [
    ['working', null],
    ['paused', async () => { db.limit = 0; }],
    ['no_key', async () => startRelay({ ANTHROPIC_API_KEY: null })],
    ['key_rejected', async () => { anthropic.state.rejectKey = true; }],
    ['key_untested', async () => { anthropic.state.modelsDown = true; }],
    ['no_database', async () => { db.missing = true; }],
    ['out_of_date', async () => startRelay({ RELAY_SOURCE: oldRelayCopy() })],
    ['not_admin', async () => { db.roles = { 'admin@example.com': 'member' }; }],
    ['signed_out', async () => setToken(page, tokenFor('admin@example.com', { exp: Math.floor(Date.now() / 1000) - 60 }))],
    ['not_added', async () => startStub('not_found')],
    ['sign_in_check', async () => startStub('gateway_401')],
    ['no_answer', async () => startStub('no_cors')],
    ['unreachable', async () => {
      await startStub('no_cors');
      await stopRelay();
      await page.evaluate(() => localStorage.setItem('fake-supabase-offline', '1'));
    }],
  ];
  for (const [state, setup] of states) {
    await scenario(`Check connection: ${state}`, async () => {
      if ((await page.evaluate(() => location.hash)) !== '#/team') {
        await page.goto(`${BASE}/#/team`);
        await page.waitForTimeout(400);
      }
      await closePanel(page);
      if (setup) await setup();
      expecting = true;
      const deepBefore = anthropic.modelChecks.length;
      const status = page.locator('#assistant [data-assistant-state]');
      await page.locator('#assistant').getByRole('button', { name: 'Check connection' }).click();
      await until(async () => (await status.getAttribute('data-assistant-state')) === 'checking', 3000, 20);
      const got = await until(async () => {
        const s = await status.getAttribute('data-assistant-state');
        return s && s !== 'checking' ? s : '';
      }, 20000);
      check(`Check connection says "${state}"`, got === state, `${got}: ${await status.innerText().catch(() => '')}`);
      if (state === 'working') {
        check('the key test reached Anthropic with the saved key, from the relay only', anthropic.modelChecks.length === deepBefore + 1 && anthropic.modelChecks[deepBefore].headers['x-api-key'] === API_KEY && !anthropic.modelChecks[deepBefore].headers.authorization);
        await shot(page, 'live-team-desktop-light-working');
      }
      if (state === 'out_of_date') await shot(page, 'live-team-desktop-light-out-of-date');
      if (state === 'signed_out') await setToken(page, tokenFor('admin@example.com'));
    });
  }

  // ── 11. Nothing secret anywhere the browser can see ──
  await scenario('secrets', async () => {
    const tokens = [...db.tokens];
    const blob = JSON.stringify(network);
    check('the AI key never appears in anything the browser sent or received', !blob.includes(API_KEY) && !blob.includes('LIVE-TEST-ONLY-KEY'));
    check('the service-role key never appears in anything the browser sent or received', !blob.includes(SERVICE_ROLE));
    check('no request from the browser carries an x-api-key header', network.filter((n) => n.dir === 'out').every((n) => !n.headers['x-api-key']));
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    check('nothing of the key is kept in the browser\'s storage', !stored.includes(API_KEY) && !/sk-ant-/.test(stored));
    const files = [];
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        if (fs.statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    for (const d of ['dist', 'dist-teamtest', 'dist-teamtest-live']) walk(path.join(ROOT, d));
    const leaky = files.filter((f) => /sk-ant-[A-Za-z0-9_-]{8,}|LIVE-TEST-ONLY|LIVE-CANARY|service_role["':\s]+ey/.test(fs.readFileSync(f, 'latin1')));
    check('no built file holds an AI key or a service-role key', files.length > 10 && leaky.length === 0, leaky);
    const atAnthropic = JSON.stringify(anthropic.received.map((r) => ({ url: r.url, headers: r.headers, raw: r.raw }))) + JSON.stringify(anthropic.modelChecks);
    check('the person\'s Supabase tokens never reach Anthropic', tokens.length >= 4 && tokens.every((t) => !atAnthropic.includes(t)) && !atAnthropic.includes(PUBLISHABLE), tokens.length);
    check('Anthropic never sees a sign-in header of any kind', anthropic.received.every((r) => !r.headers.authorization && !r.headers.apikey && !r.headers.cookie));
    check('the relay never used the service-role key', db.calls.every((c) => c.token !== SERVICE_ROLE && c.apikey !== SERVICE_ROLE));
  });

  // ── 12. How the joined result looks ──
  await scenario('screenshots', async () => {
    // A fresh page, so the panel checks the setup again (it does so at most every two minutes otherwise).
    await page.goto(`${BASE}/#/p/p_library`);
    await page.reload();
    await page.waitForTimeout(600);
    await newChat(page);
    anthropic.queue.push({ blocks: [{ type: 'text', text: 'Let me check.' }, use('toolu_live_s1', 'search_items', { project: 'p_library', tool: 'rfis', state: 'open' })], stop_reason: 'tool_use' });
    anthropic.queue.push(say('There are **two open RFIs** on the Northside library job:\n\n| RFI | Waiting on |\n| --- | --- |\n| RFI-002 | Architect |\n| RFI-003 | Structural engineer |\n\nThe older one is due this week.'));
    await ask(page, 'Which RFIs are open on the library job?');
    await until(async () => /older one is due/.test((await answers(page).allInnerTexts()).join(' ')), 15000);
    await idle(page);
    for (const [scheme, w, h] of [['light', 1360, 900], ['dark', 1360, 900], ['light', 390, 844], ['dark', 390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(250);
      await openPanel(page);
      await shot(page, `live-chat-${w > 500 ? 'desktop' : 'phone'}-${scheme}`);
    }
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await closePanel(page);
    await page.goto(`${BASE}/#/team`);
    await page.waitForTimeout(400);
    await page.locator('#assistant').getByRole('button', { name: 'Check connection' }).click();
    await until(async () => (await page.locator('#assistant [data-assistant-state]').getAttribute('data-assistant-state')) === 'working', 15000);
    for (const [scheme, w, h] of [['light', 1360, 900], ['dark', 1360, 900], ['light', 390, 844], ['dark', 390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: scheme });
      await page.locator('#assistant').scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await shot(page, `live-team-${w > 500 ? 'desktop' : 'phone'}-${scheme}`);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('the Team page does not scroll sideways on a phone', overflow <= 0, overflow);
  });

  check('no unexpected errors in the browser console', errors.length === 0, errors.join(' | '));
  await browser.close();
  await stopRelay();
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.log(`FAIL the test itself broke :: ${e && e.stack ? e.stack : e}`);
  await stopRelay().catch(() => {});
  process.exit(1);
});
