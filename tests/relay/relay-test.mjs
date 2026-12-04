// Tests the assistant relay (supabase/functions/assistant/index.ts) for real.
//
//   node tests/relay/relay-test.mjs [relay base URL, default http://localhost:5354]
//   RELAY_TEST_PORTS=5317,5318,5306 node tests/relay/relay-test.mjs http://localhost:5316   (other ports)
//
// It starts three things itself and stops them when it finishes:
//   port 5314  a stand-in for Anthropic that answers in the API's real wire format
//   port 5315  a stand-in for the team database's REST address
//   port 5354  the relay, running under Node through tests/relay/serve-node.mjs
// then drives the relay with the real Anthropic SDK and with plain requests.
// It also runs the relay against the real database functions (when a local
// Postgres is available on localhost:54333) and from a real browser on another
// origin (port 5304, when Playwright is available).
//
// Prints one PASS or FAIL line per check and exits non-zero on any failure.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import { startMockAnthropic, startMockDatabase, startPgDatabase, pgAvailable, runSql, token, sleep, USAGE } from './mocks.mjs';

const BASE = (process.argv[2] ?? 'http://localhost:5354').replace(/\/+$/, '');
const RELAY = `${BASE}/functions/v1/assistant`;
const RELAY_PORT = new URL(BASE).port || '80';
// The other ports can be moved with RELAY_TEST_PORTS="anthropic,database,page" (for running beside other tests).
const [ANTHROPIC_PORT, DB_PORT, PAGE_PORT] = (process.env.RELAY_TEST_PORTS ?? '5314,5315,5304').split(',').map(Number);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// Made-up values. Each is distinctive so a test can prove where it did and did not travel.
const API_KEY = 'test-only-ai-key-RELAY-0001';
const PUBLISHABLE = 'sb_publishable_test-only-0001';
const SERVICE_ROLE = 'test-only-service-role-CANARY';
const ADMIN = token('admin@example.test');
const MEMBER = token('member@example.test');
const LIMITED = token('limit@example.test');
const STRANGER = token('stranger@example.test');
const EXPIRED = token('member@example.test', { exp: 1000 });
const QUESTION = 'How many RFIs are open on the Library job';

let passed = 0;
let failed = 0;
let skipped = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})` : ''}`);
  }
}
const skip = (name, why) => {
  skipped += 1;
  console.log(`SKIP ${name} (${why})`);
};
const section = (title) => console.log(`== ${title}`);
async function until(cond, ms = 2500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(15);
  }
  return Boolean(cond());
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ the things under test */

let anthropic = await startMockAnthropic(ANTHROPIC_PORT, { apiKey: API_KEY });
let db = await startMockDatabase(DB_PORT, { publishableKey: PUBLISHABLE });
const everythingAnthropicSaw = [anthropic.received];
const everythingTheDatabaseSaw = [db.calls];

let relay = null;
const relayLog = [];
async function stopRelay() {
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
    PORT: RELAY_PORT,
    SUPABASE_URL: `http://localhost:${DB_PORT}`,
    ANTHROPIC_BASE_URL: `http://localhost:${ANTHROPIC_PORT}`,
    ANTHROPIC_API_KEY: API_KEY,
    // Present in the environment the way it is on Supabase. The relay must never touch it.
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE,
    SHIM_DISCONNECT: 'both',
    NODE_NO_WARNINGS: '1',
    ...extra,
  };
  for (const [k, v] of Object.entries(env)) if (v === null) delete env[k];
  const child = spawn(process.execPath, [fileURLToPath(new URL('./serve-node.mjs', import.meta.url))], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let up = false;
  const take = (data) => {
    const text = data.toString('utf8');
    if (text.includes('relay listening')) up = true;
    relayLog.push(text);
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  relay = child;
  if (!(await until(() => up, 8000))) throw new Error(`The relay did not start on port ${RELAY_PORT}: ${relayLog.join('').slice(-400)}`);
}

async function shutDown() {
  await stopRelay();
  await anthropic.close().catch(() => {});
  await db.close().catch(() => {});
}

/* ------------------------------------------------------------------ helpers */

const ask = (marker = 'hello', extra = {}) => ({
  model: 'claude-opus-5-5',
  max_tokens: 1024,
  messages: [{ role: 'user', content: `${QUESTION}? [[${marker}]]` }],
  ...extra,
});

async function call(path, { method = 'POST', who = MEMBER, headers = {}, body, raw, apikey = PUBLISHABLE } = {}) {
  const h = { ...headers };
  if (who) h.authorization = `Bearer ${who}`;
  if (apikey) h.apikey = apikey;
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  if (payload !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  const res = await fetch(RELAY + path, { method, headers: h, body: payload });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, text, json };
}

/** A request with exactly the headers given, including ones a browser-style fetch would not let through. */
function rawCall(method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(RELAY + path);
    const req = http.request({ host: url.hostname, port: url.port, path: url.pathname + url.search, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          // not JSON
        }
        resolve({ status: res.statusCode, headers: new Headers(res.headers), text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const exposes = (r, name) => (r.headers.get('access-control-expose-headers') ?? '').toLowerCase().split(/,\s*/).includes(name);
const plainSentence = (s) => typeof s === 'string' && s.length > 15 && /^["A-Z]/.test(s) && /[.]$/.test(s) && !/[{}<>]|Error:|\bat \w+ \(|undefined|null|\b[45]\d\d\b/.test(s);

/** Is this one of the relay's own errors, exactly as the contract describes them? Returns '' or what is wrong. */
function relayErrorProblem(r, code, status, type) {
  if (r.status !== status) return `status ${r.status}`;
  if (r.json?.type !== 'error') return 'body is not an error';
  if (r.json.error?.type !== type) return `error type ${r.json.error?.type}`;
  if (r.json.relay !== code) return `relay code ${r.json.relay}`;
  if (!plainSentence(r.json.error?.message)) return `message "${r.json.error?.message}"`;
  if (r.headers.get('x-should-retry') !== 'false') return 'x-should-retry is not false';
  if (r.headers.get('access-control-allow-origin') !== '*') return 'no allow-origin';
  if (!exposes(r, 'x-should-retry')) return 'x-should-retry is not exposed';
  if (!(r.headers.get('content-type') ?? '').includes('application/json')) return 'not JSON';
  return '';
}
/** A passing problem (something could not be reached): Anthropic's own shape for passing trouble, no relay code, retry allowed. */
function troubleProblem(r, status = 503) {
  if (r.status !== status) return `status ${r.status}`;
  if (r.json?.type !== 'error' || r.json.error?.type !== 'api_error') return `body ${r.text.slice(0, 120)}`;
  if ('relay' in (r.json ?? {})) return `relay code ${r.json.relay}`;
  if (!plainSentence(r.json.error?.message)) return `message "${r.json.error?.message}"`;
  if (r.headers.get('x-should-retry') === 'false') return 'x-should-retry is false';
  if (r.headers.get('access-control-allow-origin') !== '*') return 'no allow-origin';
  return '';
}
function isTrouble(name, r, status) {
  const problem = troubleProblem(r, status);
  check(name, problem === '', problem);
}
function isRelayError(name, r, code, status, type) {
  const problem = relayErrorProblem(r, code, status, type);
  check(name, problem === '', problem);
}

const mark = () => ({ a: anthropic.received.length, d: db.calls.length });
const sentOn = (m) => anthropic.received.slice(m.a);
const dbCalls = (m, fn) => db.calls.slice(m.d).filter((c) => !fn || c.fn === fn);
async function finishesAfter(m, n = 1) {
  await until(() => dbCalls(m, 'ai_finish').length >= n);
  await sleep(120); // long enough for a second, unwanted, record to show up
  return dbCalls(m, 'ai_finish');
}
const finishArgs = (u) => ({ p_input_tokens: u.input_tokens, p_output_tokens: u.output_tokens, p_cache_read_tokens: u.cache_read_input_tokens, p_cache_write_tokens: u.cache_creation_input_tokens });
/** What a usage report said, once its ticket is known to be the one ai_begin gave for that same person. */
const reported = (f) => {
  if (!f?.ticketOk) return { notTheTicketItWasGiven: f?.args?.p_ticket ?? null };
  const { p_ticket: _ticket, ...rest } = f.args;
  return rest;
};
const usageOf = (scenario) => ({ ...USAGE[scenario].start, ...USAGE[scenario].end });

const sdk = (who = MEMBER, options = {}) => new Anthropic({ baseURL: RELAY, authToken: who, apiKey: null, defaultHeaders: { apikey: PUBLISHABLE }, maxRetries: 2, ...options });
async function sdkError(run) {
  try {
    await run();
    return null;
  } catch (err) {
    return err;
  }
}
const shim = async () => (await fetch(`${BASE}/__shim`)).json();

/* ------------------------------------------------------------------ the checks */

async function sourceChecks() {
  section('the file itself');
  const source = readFileSync(new URL('../../supabase/functions/assistant/index.ts', import.meta.url), 'utf8');
  const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  check('one file with no imports, so it can be pasted into the Supabase editor', !/^\s*import\s|\bfrom\s+['"]|\brequire\(|\bimport\(/m.test(code));
  check('it starts with Deno.serve', /Deno\.serve\(handle\)/.test(code));
  check('it never reads the service-role key', !/SERVICE_ROLE|service_role|SECRET_KEY/i.test(code));
  check('it only reads the three settings it documents', same([...new Set([...code.matchAll(/env\('([A-Z_]+)'\)/g)].map((m) => m[1]))].sort(), ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'SUPABASE_URL']));
  const logged = [...code.matchAll(/console\.\w+\(([^\n]*)\)/g)].map((m) => m[1]);
  check('nothing it logs includes a request, an answer, a token or a key', logged.length > 0 && logged.every((line) => !/\b(body|text|request|headers|authorization|apikey|key|who|answer)\b/.test(line.replace(/'[^']*'|`[^`$]*`/g, ''))), logged);
  const appModels = [...readFileSync(new URL('../../src/lib/aiModels.ts', import.meta.url), 'utf8').matchAll(/\bid:\s*'(claude-[a-z0-9.-]+)'/g)].map((m) => m[1]);
  const relayModels = /const ALLOWED_MODELS = \[([^\]]*)\]/.exec(source)?.[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean) ?? [];
  check('its list of allowed models matches src/lib/aiModels.ts', appModels.length >= 3 && same([...appModels].sort(), [...relayModels].sort()), { appModels, relayModels });
  const schema = readFileSync(new URL('../../supabase/schema.sql', import.meta.url), 'utf8');
  const dbModels = /function public\.ai_model[\s\S]*?p_model in \(([^)]*)\)/.exec(schema)?.[1].split(',').map((x) => x.trim().replace(/'/g, '')) ?? [];
  check('and so does the database\'s list (public.ai_model in schema.sql)', same([...dbModels].sort(), [...relayModels].sort()), { dbModels, relayModels });
  const SIX = ['bad_request', 'daily_limit', 'key_rejected', 'not_on_team', 'not_set_up', 'not_signed_in'];
  const declared = [.../const RELAY_ERRORS[^}]*\}/.exec(code)?.[0].matchAll(/^\s+(\w+):/gm) ?? []].map((x) => x[1]).sort();
  const used = [...new Set([...code.matchAll(/refuse\('(\w+)'/g)].map((x) => x[1]))].sort();
  check('it only ever answers with the six relay codes the contract lists', same(declared, SIX) && used.every((c) => SIX.includes(c)), { declared, used });
  return relayModels;
}

async function contractErrors() {
  section('errors the relay makes itself');
  let m = mark();
  isRelayError('no sign-in at all: not_signed_in', await call('/v1/messages', { who: null, body: ask() }), 'not_signed_in', 401, 'authentication_error');
  isRelayError('a sign-in but no apikey header: not_signed_in', await call('/v1/messages', { apikey: null, body: ask() }), 'not_signed_in', 401, 'authentication_error');
  isRelayError('something that is not a bearer token: not_signed_in', await call('/v1/messages', { who: null, headers: { authorization: 'Basic abc' }, body: ask() }), 'not_signed_in', 401, 'authentication_error');
  check('those three never reached the database or Anthropic', dbCalls(m).length === 0 && sentOn(m).length === 0);
  m = mark();
  isRelayError('an expired sign-in: not_signed_in', await call('/v1/messages', { who: EXPIRED, body: ask() }), 'not_signed_in', 401, 'authentication_error');
  isRelayError('someone not on the team: not_on_team', await call('/v1/messages', { who: STRANGER, body: ask() }), 'not_on_team', 403, 'permission_error');
  check('neither reached Anthropic', sentOn(m).length === 0);

  db.state.limit = 2;
  db.state.used['limit@example.test'] = 2;
  m = mark();
  const limited = await call('/v1/messages', { who: LIMITED, body: ask() });
  isRelayError('over the daily limit: daily_limit', limited, 'daily_limit', 429, 'rate_limit_error');
  check('daily_limit says the limit and how many were used', limited.json?.limit === 2 && limited.json?.used === 2, limited.json);
  check('daily_limit never reached Anthropic', sentOn(m).length === 0);
  m = mark();
  const viaSdk = await sdkError(() => sdk(LIMITED).beta.messages.create(ask()));
  check('the SDK reports daily_limit as a rate limit, with the code and numbers', viaSdk instanceof Anthropic.RateLimitError && viaSdk.error?.relay === 'daily_limit' && viaSdk.error?.limit === 2 && viaSdk.error?.used === 2, String(viaSdk));
  check('the SDK does not retry a relay error (x-should-retry: false)', dbCalls(m, 'ai_begin').length === 1, dbCalls(m, 'ai_begin').length);
  db.state.limit = 0;
  const paused = await call('/v1/messages', { who: LIMITED, body: ask() });
  isRelayError('a limit of 0 (assistant paused): daily_limit', paused, 'daily_limit', 429, 'rate_limit_error');
  check('a paused assistant says so rather than "you used all 0"', /paused/.test(paused.json?.error?.message ?? '') && paused.json?.limit === 0);
  db.state.limit = 300;
  db.state.used = {};

  db.state.missing = true;
  m = mark();
  isRelayError('database update not run: not_set_up', await call('/v1/messages', { body: ask() }), 'not_set_up', 503, 'api_error');
  check('not_set_up never reached Anthropic', sentOn(m).length === 0);
  db.state.missing = false;

  m = mark();
  const usedBeforeRejected = db.state.used['member@example.test'] ?? 0;
  const rejected = await call('/v1/messages', { body: ask('e401') });
  isRelayError('Anthropic turns the saved key away: key_rejected', rejected, 'key_rejected', 502, 'api_error');
  check('key_rejected does not look like a sign-in problem', rejected.status !== 401 && rejected.json?.error?.type !== 'authentication_error' && !/sign/i.test(rejected.json?.error?.message ?? ''));
  const rejectedSdk = await sdkError(() => sdk().beta.messages.create(ask('e401')));
  check('the SDK does not see key_rejected as its own sign-in failing', rejectedSdk instanceof Anthropic.APIError && !(rejectedSdk instanceof Anthropic.AuthenticationError) && rejectedSdk.error?.relay === 'key_rejected', String(rejectedSdk));
  check('key_rejected is not retried', sentOn(m).length === 2, sentOn(m).length);
  await until(() => dbCalls(m, 'ai_finish').length >= 2);
  check('a request the saved key could not pay for is not held against the person', (db.state.used['member@example.test'] ?? 0) === usedBeforeRejected && dbCalls(m, 'ai_finish').every((f) => f.ticketOk && f.args.p_answered === false), { before: usedBeforeRejected, after: db.state.used['member@example.test'], finishes: dbCalls(m, 'ai_finish').map((f) => f.args) });

  db.state.down = true;
  m = mark();
  const down = await call('/v1/messages', { body: ask() });
  isTrouble('the database is not answering: a passing 503, with no relay code beyond the six agreed', down, 503);
  check('nothing is sent to Anthropic when the database cannot be asked', sentOn(m).length === 0);
  m = mark();
  const downSdk = await sdkError(() => sdk(MEMBER, { maxRetries: 2 }).beta.messages.create(ask()));
  check('the SDK tries a passing problem again by itself (three tries), then reports it', downSdk instanceof Anthropic.InternalServerError && downSdk.error?.relay === undefined && dbCalls(m, 'ai_begin').length === 3, `${String(downSdk)} after ${dbCalls(m, 'ai_begin').length} tries`);
  db.state.down = false;
}

async function passThrough() {
  section('Anthropic errors pass through unchanged');
  for (const [marker, status] of [['e400', 400], ['e403', 403], ['e404', 404], ['e413', 413], ['e500', 500], ['e529', 529]]) {
    const m = mark();
    const r = await call('/v1/messages', { body: ask(marker) });
    const sent = sentOn(m)[0];
    check(`Anthropic ${status}: same status, same body, no relay code`, r.status === status && r.text === sent?.sent && r.json?.relay === undefined && r.json?.request_id?.startsWith('req_mock_'), { status: r.status, body: r.text.slice(0, 120) });
  }
  let m = mark();
  const r = await call('/v1/messages', { body: ask('e429') });
  check('Anthropic 429: same status and body', r.status === 429 && r.text === sentOn(m)[0]?.sent && r.json?.error?.type === 'rate_limit_error' && r.json?.relay === undefined);
  const wanted = { 'retry-after': '0', 'retry-after-ms': '40', 'request-id': 'req_mock_rate_limit_error', 'anthropic-ratelimit-requests-limit': '50', 'anthropic-ratelimit-requests-remaining': '0', 'anthropic-ratelimit-requests-reset': '2026-12-03T20:00:00Z', 'x-should-retry': 'true' };
  check('Anthropic 429: retry-after, request-id and anthropic-* headers come back', Object.entries(wanted).every(([k, v]) => r.headers.get(k) === v), Object.fromEntries(Object.keys(wanted).map((k) => [k, r.headers.get(k)])));
  check('Anthropic 429: every one of those headers is exposed to the browser', Object.keys(wanted).every((k) => exposes(r, k)) && r.headers.get('access-control-allow-origin') === '*', r.headers.get('access-control-expose-headers'));
  await sleep(300);
  check('Anthropic errors are not recorded as usage', dbCalls(m, 'ai_finish').length === 0);

  m = mark();
  const limited = await sdkError(() => sdk().beta.messages.create(ask('e429')));
  check('the SDK sees Anthropic\'s 429 as a rate limit with its headers', limited instanceof Anthropic.RateLimitError && limited.headers?.get('retry-after-ms') === '40' && limited.requestID === 'req_mock_rate_limit_error', String(limited));
  check('the SDK retries it as Anthropic asked (three tries reach Anthropic)', sentOn(m).length === 3, sentOn(m).length);
  m = mark();
  const overloaded = await sdkError(() => sdk().beta.messages.create(ask('e529')));
  check('the SDK sees Anthropic\'s 529 as overloaded and obeys its "do not retry"', overloaded instanceof Anthropic.APIError && overloaded.status === 529 && overloaded.error?.error?.type === 'overloaded_error' && sentOn(m).length === 1, `${String(overloaded)} after ${sentOn(m).length} tries`);
  const notFound = await sdkError(() => sdk().beta.messages.create(ask('e404')));
  check('the SDK sees Anthropic\'s own 404 as Anthropic\'s, with no relay code', notFound instanceof Anthropic.NotFoundError && notFound.error?.relay === undefined);
}

async function streaming() {
  section('streamed answers');
  let m = mark();
  const started = Date.now();
  const res = await fetch(`${RELAY}/v1/messages?beta=true`, { method: 'POST', headers: { authorization: `Bearer ${MEMBER}`, apikey: PUBLISHABLE, 'content-type': 'application/json', 'anthropic-version': '2026-10-21' }, body: JSON.stringify(ask('hello', { stream: true })) });
  const arrivals = [];
  let text = '';
  let anthropicStillTalking = null;
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    if (anthropicStillTalking === null) anthropicStillTalking = sentOn(m)[0]?.done === false;
    arrivals.push(Date.now() - started);
    text += decoder.decode(chunk, { stream: true });
  }
  const sent = sentOn(m)[0];
  check('a streamed answer arrives byte for byte as Anthropic sent it', res.status === 200 && text === sent.sent && text.includes('event: message_stop'));
  check('it is an event stream with the request id passed back', (res.headers.get('content-type') ?? '').startsWith('text/event-stream') && res.headers.get('request-id') === 'req_mock_stream' && res.headers.get('anthropic-organization-id') === 'org-mock' && exposes(res, 'request-id') && exposes(res, 'anthropic-organization-id'));
  check('it arrives progressively: first piece while Anthropic is still answering, then spread out', anthropicStillTalking === true && arrivals.length >= 5 && arrivals.at(-1) - arrivals[0] >= 350, { pieces: arrivals.length, firstMs: arrivals[0], lastMs: arrivals.at(-1) });
  let finishes = await finishesAfter(m);
  check('the exact token counts are recorded, once', finishes.length === 1 && same(reported(finishes[0]), finishArgs(usageOf('hello'))) && finishes[0].email === 'member@example.test', finishes.map((f) => f.args));
  check('the request was counted once before it was sent', dbCalls(m, 'ai_begin').length === 1 && same(dbCalls(m, 'ai_begin')[0].args, { p_model: 'claude-opus-5-5' }));
  const ticket = dbCalls(m, 'ai_begin')[0].ticket;
  check('usage is reported with the ticket the database gave for this request', finishes[0]?.args.p_ticket === ticket && finishes[0].ticketOk);
  check('the ticket is never sent back to the person asking', !text.includes(ticket) && ![...res.headers.values()].some((v) => v.includes(ticket)));

  m = mark();
  const stream = sdk().beta.messages.stream(ask('hello'));
  const textAt = [];
  let talkingAtFirstText = null;
  stream.on('text', () => {
    if (talkingAtFirstText === null) talkingAtFirstText = sentOn(m)[0]?.done === false;
    textAt.push(Date.now());
  });
  const message = await stream.finalMessage();
  const said = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  check('the SDK streams through the relay (client.beta.messages.stream)', said === 'Three RFIs are open on the Library job: RFI-004, RFI-007 and RFI-009.' && message.stop_reason === 'end_turn', said);
  check('the SDK gets the text progressively', talkingAtFirstText === true && textAt.length === 6 && textAt.at(-1) - textAt[0] >= 350, { pieces: textAt.length, spreadMs: textAt.at(-1) - textAt[0] });
  check('the SDK sees the final usage', message.usage.input_tokens === 1234 && message.usage.output_tokens === 57 && message.usage.cache_read_input_tokens === 5000 && message.usage.cache_creation_input_tokens === 200, message.usage);
  check('the SDK\'s address and version header reach Anthropic', sentOn(m)[0].url === '/v1/messages' && sentOn(m)[0].headers['anthropic-version'] === '2026-10-21' && sentOn(m)[0].body.stream === true, { url: sentOn(m)[0].url, version: sentOn(m)[0].headers['anthropic-version'] });
  finishes = await finishesAfter(m);
  check('the SDK request is recorded once with exact counts', finishes.length === 1 && same(reported(finishes[0]), finishArgs(usageOf('hello'))), finishes.map((f) => f.args));

  m = mark();
  const tool = { name: 'find_items', description: 'Find items on a project.', input_schema: { type: 'object', properties: { tool: { type: 'string' }, status: { type: 'string' }, limit: { type: 'integer' } }, required: ['tool'] } };
  const toolMessage = await sdk().beta.messages.stream(ask('tool', { tools: [tool, { ...tool, name: 'open_item', type: 'custom' }] })).finalMessage();
  const use = toolMessage.content.find((b) => b.type === 'tool_use');
  check('a tool call streams through and is put back together', toolMessage.stop_reason === 'tool_use' && use?.name === 'find_items' && same(use.input, { tool: 'rfis', status: 'open', limit: 20 }), toolMessage.content);
  check('the app\'s own tools are passed on to Anthropic', same(sentOn(m)[0].body.tools?.map((t) => t.name), ['find_items', 'open_item']));
  finishes = await finishesAfter(m);
  check('counts are right when the closing event only repeats the output count', finishes.length === 1 && same(reported(finishes[0]), finishArgs(usageOf('tool'))), finishes.map((f) => f.args));

  m = mark();
  const split = await call('/v1/messages', { body: ask('split', { stream: true }) });
  finishes = await finishesAfter(m);
  check('an answer cut into awkward fragments (mid-line, mid-character) is passed on intact', split.text === sentOn(m)[0].sent && split.text.includes('Zoë says: use ½” conduit — see détail 4/A-501. ✔'));
  check('and its counts are still read correctly', finishes.length === 1 && same(reported(finishes[0]), finishArgs(usageOf('split'))), finishes.map((f) => f.args));

  m = mark();
  await call('/v1/messages', { body: ask('noevent', { stream: true }) });
  finishes = await finishesAfter(m);
  check('counts are read even when the "event:" lines are missing', finishes.length === 1 && same(reported(finishes[0]), finishArgs(usageOf('hello'))), finishes.map((f) => f.args));

  m = mark();
  const withBetas = await sdk().beta.messages.stream(ask('hello', { betas: ['server-side-fallback-2026-07-01'], fallbacks: [{ model: 'claude-sonnet-5-5' }] })).finalMessage();
  check('the SDK\'s beta header and fallback models reach Anthropic', withBetas.stop_reason === 'end_turn' && sentOn(m)[0].headers['anthropic-beta'] === 'server-side-fallback-2026-07-01' && same(sentOn(m)[0].body.fallbacks, [{ model: 'claude-sonnet-5-5' }]) && sentOn(m)[0].body.betas === undefined, { beta: sentOn(m)[0].headers['anthropic-beta'], body: Object.keys(sentOn(m)[0].body) });
  await finishesAfter(m);

  m = mark();
  const handedOver = await sdk().beta.messages.stream(ask('fallback', { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })).finalMessage();
  check('an answer another model took over part-way streams through whole', handedOver.content.map((b) => b.type).join(',') === 'text,fallback,text' && handedOver.usage.iterations?.length === 2, handedOver.content.map((b) => b.type));
  finishes = await finishesAfter(m);
  check('its tokens are recorded for both passes (the declined one is billed too), not just the last', finishes.length === 1 && same(reported(finishes[0]), finishArgs(USAGE.fallback.total)), finishes.map((f) => f.args));

  m = mark();
  const refusal = await sdk().beta.messages.stream(ask('stop:refusal')).finalMessage();
  check('a refusal from the model comes through as Anthropic sent it', refusal.stop_reason === 'refusal' && refusal.stop_details?.category === 'cyber', refusal.stop_reason);
  const cutOff = await sdk().beta.messages.stream(ask('stop:max_tokens')).finalMessage();
  check('so does an answer that ran out of room', cutOff.stop_reason === 'max_tokens');
  await finishesAfter(m, 2);

  m = mark();
  const broke = await sdkError(() => sdk().beta.messages.stream(ask('midstream')).finalMessage());
  check('an error part-way through a streamed answer reaches the SDK as Anthropic\'s error', broke instanceof Anthropic.APIError && /overloaded/i.test(JSON.stringify(broke.error ?? broke.message)), String(broke));
  finishes = await finishesAfter(m);
  check('what it used before the error is recorded (output estimated from the text seen)', finishes.length === 1 && same(reported(finishes[0]), { ...finishArgs(usageOf('slow')), p_output_tokens: 15 }), finishes.map((f) => f.args));

  m = mark();
  const dropped = await fetch(`${RELAY}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${MEMBER}`, apikey: PUBLISHABLE, 'content-type': 'application/json' }, body: JSON.stringify(ask('drop', { stream: true })) });
  let got = '';
  let brokeOff = false;
  try {
    for await (const chunk of dropped.body) got += decoder.decode(chunk, { stream: true });
  } catch {
    brokeOff = true;
  }
  check('if Anthropic hangs up mid-answer the person gets what there was, then a broken connection', brokeOff && got.includes('piece 00') && !got.includes('message_stop'), { brokeOff, got: got.length });
  finishes = await finishesAfter(m);
  const estimate = finishes[0]?.args.p_output_tokens;
  check('and what was used up to then is recorded once', finishes.length === 1 && finishes[0].args.p_input_tokens === 4321 && finishes[0].args.p_cache_read_tokens === 22 && finishes[0].args.p_cache_write_tokens === 11 && estimate >= 5 && estimate <= 25, finishes.map((f) => f.args));
}

async function notStreamed() {
  section('answers that are not streamed');
  let m = mark();
  const r = await call('/v1/messages', { body: ask('hello') });
  check('a whole answer comes back unchanged', r.status === 200 && r.text === sentOn(m)[0].sent && r.json?.content?.[0]?.text === 'Three RFIs are open on the Library job.' && (r.headers.get('content-type') ?? '').includes('application/json'));
  let finishes = await finishesAfter(m);
  check('its exact counts are recorded, once', finishes.length === 1 && same(reported(finishes[0]), finishArgs(USAGE.whole)), finishes.map((f) => f.args));
  m = mark();
  const message = await sdk().beta.messages.create(ask('hello', { model: 'claude-haiku-5-5' }));
  check('the SDK gets a whole answer (client.beta.messages.create)', message.content[0].text === 'Three RFIs are open on the Library job.' && message.usage.output_tokens === 19 && message.model === 'claude-haiku-5-5');
  finishes = await finishesAfter(m);
  check('usage is recorded against the model that was asked for', finishes.length === 1 && finishes[0].ticketOk && finishes[0].model === 'claude-haiku-5-5' && dbCalls(m, 'ai_begin')[0].args.p_model === 'claude-haiku-5-5');
  m = mark();
  const compacted = await sdk().beta.messages.create(ask('compact'));
  finishes = await finishesAfter(m);
  check('a whole answer that summarised the conversation first records the summary pass too', compacted.usage.iterations?.length === 2 && finishes.length === 1 && same(reported(finishes[0]), finishArgs(USAGE.compact.total)), finishes.map((f) => f.args));
}

async function recordingDoesNotDelay() {
  section('recording usage never holds up the answer');
  db.state.finishDelay = 900;
  const before = await shim();
  let m = mark();
  const t0 = Date.now();
  const r = await call('/v1/messages', { body: ask('hello') });
  const whole = Date.now() - t0;
  const during = await shim();
  let finish = (await finishesAfter(m))[0];
  check('a whole answer is back before the database has recorded it', r.status === 200 && whole < 600 && finish && finish.answeredAt === 0, { whole });
  check('the recording is handed to EdgeRuntime.waitUntil so the function stays alive for it', during.started === before.started + 1 && during.settled === before.settled, { before, during });
  await until(() => finish.answeredAt > 0, 2000);
  await sleep(60);
  const after = await shim();
  check('and it finishes in the background', finish.answeredAt > 0 && after.settled === after.started, after);

  m = mark();
  const t1 = Date.now();
  const s = await call('/v1/messages', { body: ask('hello', { stream: true }) });
  const streamed = Date.now() - t1;
  finish = (await finishesAfter(m))[0];
  check('a streamed answer ends before the database has recorded it', s.text.includes('message_stop') && finish && finish.answeredAt === 0 && finish.askedAt - t1 >= streamed - 60, { streamed, askedAfter: finish ? finish.askedAt - t1 : null });
  await until(() => finish.answeredAt > 0, 2000);
  db.state.finishDelay = 0;

  // The database failing to record must not disturb the answer either.
  db.state.finishFails = true;
  m = mark();
  const again = await call('/v1/messages', { body: ask('hello', { stream: true }) });
  await finishesAfter(m);
  db.state.finishFails = false;
  check('an answer is unaffected when the database fails to record it', again.status === 200 && again.text.includes('message_stop'));
}

async function headerHygiene() {
  section('what reaches Anthropic, and what does not');
  const m = mark();
  const SECRET_COOKIE = 'sb-refresh-token=COOKIE-CANARY-9911';
  const body = ask('hello', { stream: true, system: [{ type: 'text', text: 'You are the Groundwork assistant.', cache_control: { type: 'ephemeral' } }], thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, metadata: { user_id: 'u_123' } });
  const sent = JSON.stringify(body);
  const r = await rawCall('POST', '/v1/messages?beta=true', {
    authorization: `Bearer ${MEMBER}`,
    apikey: PUBLISHABLE,
    cookie: SECRET_COOKIE,
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(sent),
    'anthropic-version': '2026-10-21',
    'anthropic-beta': 'server-side-fallback-2026-07-01,context-management-2025-06-27',
    'anthropic-dangerous-direct-browser-access': 'true',
    'x-stainless-lang': 'js',
    'x-stainless-package-version': '1.17.0',
    'x-stainless-retry-count': '0',
    'x-client-info': 'supabase-js-web/2.120.0',
    'x-forwarded-for': '203.0.113.9',
    'x-api-key': 'a-key-the-caller-made-up',
    'proxy-authorization': 'Basic CALLER-PROXY-CANARY',
    origin: 'https://groundwork.example',
    referer: 'https://groundwork.example/#/team',
    'user-agent': 'Mozilla/5.0 CALLER-AGENT-CANARY',
  }, sent);
  const got = sentOn(m)[0];
  const names = Object.keys(got.headers).sort();
  const allowed = ['accept', 'accept-encoding', 'accept-language', 'anthropic-beta', 'anthropic-version', 'connection', 'content-length', 'content-type', 'host', 'sec-fetch-mode', 'user-agent', 'x-api-key'];
  check('the answer came back', r.status === 200 && r.text.includes('message_stop'));
  check('Anthropic receives only the key, content type, version and beta headers', names.every((n) => allowed.includes(n)), names.filter((n) => !allowed.includes(n)));
  check('the key it receives is the relay\'s own, never one the caller sent', got.headers['x-api-key'] === API_KEY);
  check('the version and beta headers are passed on as sent', got.headers['anthropic-version'] === '2026-10-21' && got.headers['anthropic-beta'] === 'server-side-fallback-2026-07-01,context-management-2025-06-27');
  check('the query string is passed on', got.url === '/v1/messages?beta=true');
  check('the conversation is passed on exactly', same(got.body, body), got.text.slice(0, 200));
  const everything = `${got.rawHeaders.join('\n')}\n${got.url}\n${got.text}`;
  const signature = MEMBER.split('.')[2];
  check('the caller\'s sign-in token never reaches Anthropic', !everything.includes(MEMBER) && !everything.includes(signature) && !everything.includes(MEMBER.split('.')[1]) && !/authorization/i.test(got.rawHeaders.join('\n')));
  check('nor do the apikey, cookies or anything else the caller sent', ![PUBLISHABLE, 'COOKIE-CANARY', 'CALLER-PROXY-CANARY', 'CALLER-AGENT-CANARY', '203.0.113.9', 'groundwork.example', 'supabase-js-web', 'a-key-the-caller-made-up', 'x-stainless'].some((s) => everything.includes(s)));
  const answerHeaders = [...r.headers].map(([k, v]) => `${k}: ${v}`).join('\n');
  check('the AI key is in nothing sent back to the caller', !answerHeaders.includes(API_KEY) && !r.text.includes(API_KEY) && !r.headers.has('set-cookie') && !r.headers.has('x-api-key'));
  const begin = dbCalls(m, 'ai_begin')[0];
  check('the database is asked with the caller\'s own sign-in and apikey, nothing else', begin?.headers.authorization === `Bearer ${MEMBER}` && begin.headers.apikey === PUBLISHABLE && !begin.rawHeaders.join('\n').includes('COOKIE-CANARY') && !begin.rawHeaders.join('\n').includes(API_KEY), begin?.headers);
  await finishesAfter(m);
}

/** A conversation whose earlier part was summarised by the API, carrying the tool changes the summary reports. */
const summarised = (toolChanges) => ({
  messages: [
    { role: 'user', content: 'What is open on the Library job?' },
    { role: 'assistant', content: [{ type: 'compaction', content: 'Summary of the conversation so far.', encrypted_content: 'x', signature: 'sig', tool_changes: toolChanges }] },
    { role: 'user', content: `${QUESTION}? [[hello]]` },
  ],
});
const defined = (definition) => ({ type: 'tool_addition', tool: { type: 'tool_definition', definition } });

async function refusals() {
  section('what the relay refuses to pass on');
  const tool = { name: 'find_items', description: 'Find items.', input_schema: { type: 'object', properties: {} } };
  const refused = [
    ['a model outside the allowed list', ask('hello', { model: 'claude-opus-4-1' })],
    ['a made-up model', ask('hello', { model: 'gpt-something' })],
    ['no model at all', { max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }],
    ['Anthropic\'s web search tool', ask('hello', { tools: [tool, { type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] })],
    ['Anthropic\'s code execution tool', ask('hello', { tools: [{ type: 'code_execution_20250825', name: 'code_execution' }] })],
    ['Anthropic\'s computer-use tool', ask('hello', { tools: [{ type: 'computer_20250124', name: 'computer', display_width_px: 1024, display_height_px: 768 }] })],
    ['an MCP toolset', ask('hello', { tools: [{ type: 'mcp_toolset', mcp_server_name: 'x' }] })],
    ['MCP servers', ask('hello', { mcp_servers: [{ type: 'url', url: 'https://mcp.example.test/sse', name: 'x' }] })],
    ['a container', ask('hello', { container: 'container_011' })],
    ['a server-held thread', ask('hello', { thread: { id: 'thread_1' } })],
    ['a faster, dearer speed', ask('hello', { speed: 'fast' })],
    ['a billing override', ask('hello', { billing_policy: { type: 'x' } })],
    ['a region override', ask('hello', { inference_geo: 'us' })],
    ['a setting it has never heard of', ask('hello', { some_new_thing: true })],
    ['a built-in tool added part-way through the conversation', ask('hello', { messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'tool_addition', tool: { type: 'tool_definition', definition: { type: 'web_fetch_20250910', name: 'web_fetch' } } }] }] })],
    ['a built-in tool tucked into a summary block\'s tool changes', ask('hello', summarised([defined({ type: 'web_search_20260318', name: 'web_search', max_uses: 50 })]))],
    ['an MCP toolset tucked into a summary block\'s tool changes', ask('hello', summarised([defined({ type: 'mcp_toolset', mcp_server_name: 'x' })]))],
    ['a built-in tool hidden deeper still (inside a tool result)', ask('hello', { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'ok' }, defined({ type: 'code_execution_20250825', name: 'code_execution' })] }] }] })],
    ['a tool definition that is not even an object', ask('hello', summarised([{ type: 'tool_addition', tool: { type: 'tool_definition', definition: 'web_search' } }]))],
    ['a fallback to a model outside the list', ask('hello', { fallbacks: [{ model: 'claude-opus-4-1' }] })],
    ['a fallback with a dearer speed', ask('hello', { fallbacks: [{ model: 'claude-sonnet-5-5', speed: 'fast' }] })],
    ['tools that are not a list', ask('hello', { tools: { name: 'x' } })],
    ['messages that are not a list', ask('hello', { messages: 'hi' })],
  ];
  const m = mark();
  for (const [name, body] of refused) {
    const r = await call('/v1/messages', { body });
    const problem = relayErrorProblem(r, 'bad_request', 400, 'invalid_request_error');
    check(`refused: ${name}`, problem === '', problem || r.text.slice(0, 160));
  }
  for (const [name, raw] of [['a body that is not JSON', '{"model": "claude-opus-5-5", '], ['an empty body', ''], ['a JSON list instead of an object', '[1, 2, 3]'], ['a bare JSON string', '"hello"']]) {
    const r = await call('/v1/messages', { raw });
    const problem = relayErrorProblem(r, 'bad_request', 400, 'invalid_request_error');
    check(`refused: ${name}`, problem === '', problem || r.text.slice(0, 160));
  }
  check('nothing that was refused reached Anthropic or was counted against anyone', sentOn(m).length === 0 && dbCalls(m).length === 0, { anthropic: sentOn(m).length, database: dbCalls(m).length });
  const viaSdk = await sdkError(() => sdk().beta.messages.create(ask('hello', { tools: [{ type: 'web_search_20250305', name: 'web_search' }] })));
  check('the SDK reports a refusal as a bad request with the code and a plain reason', viaSdk instanceof Anthropic.BadRequestError && viaSdk.error?.relay === 'bad_request' && /web_search_20250305/.test(viaSdk.error?.error?.message ?? ''), String(viaSdk));

  let mm = mark();
  let r = await call('/v1/messages', { body: ask('hello', { max_tokens: 64000, fallbacks: [{ model: 'claude-sonnet-5-5', max_tokens: 128000 }, { model: 'claude-haiku-5-5', max_tokens: 500 }] }) });
  check('max_tokens above 32000 is brought down to 32000 (also on fallback models)', r.status === 200 && sentOn(mm)[0].body.max_tokens === 32000 && sentOn(mm)[0].body.fallbacks[0].max_tokens === 32000 && sentOn(mm)[0].body.fallbacks[1].max_tokens === 500, sentOn(mm)[0]?.body);
  mm = mark();
  r = await call('/v1/messages', { body: ask('hello', { max_tokens: 32000, fallbacks: 'default', speed: 'standard', mcp_servers: [], container: null }) });
  check('max_tokens of 32000 or less is left alone, and harmless defaults are allowed', r.status === 200 && sentOn(mm)[0].body.max_tokens === 32000 && sentOn(mm)[0].body.fallbacks === 'default');
  await finishesAfter(mm);
  mm = mark();
  const ownTools = summarised([defined({ name: 'find_items', description: 'Find items.', input_schema: { type: 'object', properties: {} } }), defined({ ...tool, name: 'open_item', type: 'custom' }), { type: 'tool_addition', tool: { type: 'tool_reference', name: 'find_items' } }, { type: 'tool_removal', tool: { type: 'tool_reference', name: 'open_item' } }]);
  r = await call('/v1/messages', { body: ask('hello', ownTools) });
  check('a summary block whose tool changes are only the app\'s own tools goes through unchanged', r.status === 200 && same(sentOn(mm)[0]?.body.messages, ownTools.messages), r.text.slice(0, 160));
  await finishesAfter(mm);
  mm = mark();
  // Written out by hand: a body this deep cannot even be made with JSON.stringify.
  const deep = `{"model":"claude-opus-5-5","max_tokens":100,"messages":[{"role":"user","content":${'['.repeat(20000)}${']'.repeat(20000)}}]}`;
  r = await call('/v1/messages', { raw: deep });
  check('a request nested 20,000 levels deep is refused in plain words, not a crash', relayErrorProblem(r, 'bad_request', 400, 'invalid_request_error') === '' && /nested too deeply/.test(r.json?.error?.message ?? ''), `${r.status} ${r.text.slice(0, 160)}`);
  check('and it was not counted against the person', sentOn(mm).length === 0 && dbCalls(mm).length === 0);

  mm = mark();
  const big = JSON.stringify(ask('hello', { system: 'x'.repeat(10 * 1024 * 1024 + 10) }));
  r = await call('/v1/messages', { raw: big });
  check('a request over 10 MB is refused, saying so', relayErrorProblem(r, 'bad_request', 413, 'invalid_request_error') === '' && /10 MB/.test(r.json?.error?.message ?? ''), `${r.status} ${r.text.slice(0, 160)}`);
  // The same, sent in pieces with no length announced, so only counting the bytes can catch it.
  const pieces = Math.ceil(big.length / 65536);
  let at = 0;
  const trickle = new ReadableStream({
    pull(controller) {
      if (at >= pieces) return controller.close();
      controller.enqueue(new TextEncoder().encode(big.slice(at * 65536, (at + 1) * 65536)));
      at += 1;
    },
  });
  let trickled = null;
  try {
    const res = await fetch(`${RELAY}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${MEMBER}`, apikey: PUBLISHABLE, 'content-type': 'application/json' }, body: trickle, duplex: 'half' });
    trickled = { status: res.status, headers: res.headers, text: await res.text() };
    trickled.json = JSON.parse(trickled.text);
  } catch (err) {
    trickled = { status: 0, headers: new Headers(), text: String(err) };
  }
  check('and so is one sent in pieces without announcing its size', relayErrorProblem(trickled, 'bad_request', 413, 'invalid_request_error') === '', `${trickled.status} ${trickled.text.slice(0, 160)}`);
  check('neither oversized request reached Anthropic or was counted', sentOn(mm).length === 0 && dbCalls(mm).length === 0);
  mm = mark();
  r = await call('/v1/messages', { body: ask('hello', { system: 'y'.repeat(3 * 1024 * 1024) }) });
  check('a large but allowed request (3 MB) goes through whole', r.status === 200 && sentOn(mm)[0]?.body?.system?.length === 3 * 1024 * 1024, r.status);
  await finishesAfter(mm);
}

async function wrongAddresses() {
  section('other addresses and methods');
  const m = mark();
  const tries = [
    ['POST', '/v1/messages/batches'], ['POST', '/v1/messages/count_tokens'], ['GET', '/v1/messages/batches/msgbatch_1'], ['GET', '/v1/models'], ['POST', '/v1/files'],
    ['POST', '/v1/complete'], ['POST', '/'], ['POST', '/health'], ['GET', '/v1/messages'], ['PUT', '/v1/messages'], ['DELETE', '/v1/messages'], ['PATCH', '/health'],
    ['POST', '/v1/messages/../models'], ['GET', '/health/extra'],
  ];
  for (const [method, path] of tries) {
    const r = await call(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : ask() });
    const problem = relayErrorProblem(r, 'bad_request', 400, 'invalid_request_error');
    check(`${method} ${path}: refused as a bad request (never a 404)`, problem === '', problem || r.text.slice(0, 120));
  }
  check('none of them reached Anthropic or the database', sentOn(m).length === 0 && dbCalls(m).length === 0);
  // Supabase may or may not leave its own prefix on the address; both must work.
  for (const prefix of ['/functions/v1/assistant', '/assistant', '']) {
    const res = await fetch(`${BASE}${prefix}/health`, { headers: { authorization: `Bearer ${MEMBER}`, apikey: PUBLISHABLE } });
    const body = await res.json();
    check(`health answers at ${prefix || '(no prefix)'}/health`, res.status === 200 && body.ok === true);
  }
  const res = await fetch(`${BASE}/assistant/v1/messages?beta=true`, { method: 'POST', headers: { authorization: `Bearer ${MEMBER}`, apikey: PUBLISHABLE, 'content-type': 'application/json' }, body: JSON.stringify(ask()) });
  check('chat answers at /assistant/v1/messages too', res.status === 200 && (await res.json()).type === 'message');
  await sleep(150);
}

async function preflightChecks() {
  section('browser preflight');
  const m = mark();
  const asked = 'anthropic-beta,anthropic-dangerous-direct-browser-access,anthropic-version,apikey,authorization,content-type,x-stainless-arch,x-stainless-lang,x-stainless-os,x-stainless-package-version,x-stainless-retry-count,x-stainless-runtime,x-stainless-runtime-version,x-stainless-timeout';
  const r = await rawCall('OPTIONS', '/v1/messages?beta=true', { origin: 'https://groundwork.example', 'access-control-request-method': 'POST', 'access-control-request-headers': asked });
  const methods = (r.headers.get('access-control-allow-methods') ?? '').split(/,\s*/);
  check('preflight for a chat request is allowed', (r.status === 204 || r.status === 200) && r.headers.get('access-control-allow-origin') === '*' && r.text === '', r.status);
  check('it allows POST, GET and OPTIONS', ['POST', 'GET', 'OPTIONS'].every((x) => methods.includes(x)), methods);
  check('it allows every header the browser asked to send', r.headers.get('access-control-allow-headers') === asked, r.headers.get('access-control-allow-headers'));
  const h = await rawCall('OPTIONS', '/health?deep=1', { origin: 'https://groundwork.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'apikey,authorization' });
  check('preflight for the connection check is allowed', (h.status === 204 || h.status === 200) && h.headers.get('access-control-allow-headers') === 'apikey,authorization');
  const odd = await rawCall('OPTIONS', '/v1/messages', { origin: 'https://groundwork.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-badé(header)' });
  check('a malformed header list gets the standard list back instead of being echoed', !/bad/.test(odd.headers.get('access-control-allow-headers') ?? '') && /authorization/.test(odd.headers.get('access-control-allow-headers') ?? ''));
  check('preflight needs no sign-in and touches nothing', dbCalls(m).length === 0 && sentOn(m).length === 0);
}

async function healthChecks(models) {
  section('connection check (GET /health)');
  const get = (who, query = '') => call(`/health${query}`, { method: 'GET', who });
  isRelayError('health without a sign-in: not_signed_in', await call('/health', { method: 'GET', who: null }), 'not_signed_in', 401, 'authentication_error');
  isRelayError('health with an expired sign-in: not_signed_in', await get(EXPIRED), 'not_signed_in', 401, 'authentication_error');

  db.state.used['member@example.test'] = 7;
  db.state.limit = 120;
  let m = mark();
  let r = await get(MEMBER, '?deep=1');
  check('a member: connected, with their limit and use today', r.status === 200 && same(r.json, { ok: true, member: true, admin: false, hasKey: true, keyWorks: null, database: true, models, limit: 120, usedToday: 7 }), r.json);
  check('a member cannot trigger the key test, and checking counts nothing', sentOn(m).length === 0 && dbCalls(m, 'ai_begin').length === 0 && db.state.used['member@example.test'] === 7);
  check('the answer is readable from another origin and never cached', r.headers.get('access-control-allow-origin') === '*' && r.headers.get('cache-control') === 'no-store');
  r = await get(STRANGER, '?deep=1');
  check('someone not on the team: told so, nothing more', r.status === 200 && r.json?.member === false && r.json?.admin === false && r.json?.keyWorks === null && r.json?.limit === 0, r.json);

  m = mark();
  r = await get(ADMIN);
  check('an admin, quick check: the key is not tested', r.json?.admin === true && r.json?.hasKey === true && r.json?.keyWorks === null && sentOn(m).length === 0, r.json);
  r = await get(ADMIN, '?deep=1');
  const probe = sentOn(m)[0];
  check('an admin, full check: the key is tested and works', r.json?.keyWorks === true && probe?.method === 'GET' && probe.url === '/v1/models?limit=1' && probe.headers['x-api-key'] === API_KEY, r.json);
  check('the key test sends Anthropic nothing of the caller\'s', !probe.rawHeaders.join('\n').includes(ADMIN.split('.')[2]) && !probe.rawHeaders.join('\n').includes(PUBLISHABLE) && !/authorization/i.test(probe.rawHeaders.join('\n')));
  check('the full answer has every field the contract lists', same(Object.keys(r.json ?? {}).sort(), ['admin', 'database', 'hasKey', 'keyWorks', 'limit', 'member', 'models', 'ok', 'usedToday']), Object.keys(r.json ?? {}));
  anthropic.state.rejectKey = true;
  r = await get(ADMIN, '?deep=1');
  check('an admin, full check: a key Anthropic turns away shows as not working', r.status === 200 && r.json?.hasKey === true && r.json?.keyWorks === false, r.json);
  anthropic.state.rejectKey = false;
  anthropic.state.modelsDown = true;
  r = await get(ADMIN, '?deep=1');
  check('if Anthropic cannot say either way, the key shows as not tested', r.status === 200 && r.json?.keyWorks === null, r.json);
  anthropic.state.modelsDown = false;

  db.state.missing = true;
  r = await get(ADMIN, '?deep=1');
  check('database update not run: says so, and still knows who is asking', r.status === 200 && r.json?.database === false && r.json?.member === true && r.json?.admin === true && r.json?.keyWorks === true && r.json?.limit === 0, r.json);
  r = await get(MEMBER);
  check('database update not run, as a member', r.json?.database === false && r.json?.member === true && r.json?.admin === false, r.json);
  r = await get(STRANGER);
  check('database update not run, as a stranger', r.json?.database === false && r.json?.member === false && r.json?.admin === false, r.json);
  db.state.missing = false;

  db.state.down = true;
  isTrouble('health when the database is not answering: a passing 503, no relay code', await get(ADMIN, '?deep=1'), 503);
  db.state.down = false;
  db.state.used = {};
  db.state.limit = 300;
}

async function hangUps() {
  section('the person stops or leaves mid-answer');
  for (const mode of ['signal', 'cancel', 'both']) {
    await startRelay({ SHIM_DISCONNECT: mode });
    const how = mode === 'signal' ? 'reported by the request\'s abort signal' : mode === 'cancel' ? 'reported by the answer being cancelled' : 'reported both ways';
    const m = mark();
    const stop = new AbortController();
    const res = await fetch(`${RELAY}/v1/messages?beta=true`, { method: 'POST', headers: { authorization: `Bearer ${MEMBER}`, apikey: PUBLISHABLE, 'content-type': 'application/json' }, body: JSON.stringify(ask('slow', { stream: true })), signal: stop.signal });
    let text = '';
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        text += decoder.decode(chunk, { stream: true });
        if (text.includes('piece 03')) stop.abort();
      }
    } catch {
      // aborted, as intended
    }
    const upstream = sentOn(m)[0];
    await until(() => upstream.closedEarly, 2000);
    const piecesSent = (upstream.sent.match(/piece \d\d/g) ?? []).length;
    check(`hang-up ${how}: Anthropic is told to stop straight away`, upstream.closedEarly && !upstream.done && piecesSent < 12, { closedEarly: upstream.closedEarly, piecesSent });
    const finishes = await finishesAfter(m);
    const out = finishes[0]?.args.p_output_tokens;
    check(`hang-up ${how}: what was used so far is recorded, once`, finishes.length === 1 && finishes[0].args.p_input_tokens === 4321 && finishes[0].args.p_cache_read_tokens === 22 && finishes[0].args.p_cache_write_tokens === 11 && out >= 15 && out <= piecesSent * 5, finishes.map((f) => f.args));
    const state = await shim();
    check(`hang-up ${how}: the background record completes`, state.started === 1 && state.settled === 1, state);
  }

  const m = mark();
  const stream = sdk().beta.messages.stream(ask('slow'));
  let heard = 0;
  stream.on('text', () => {
    heard += 1;
    if (heard === 4) stream.abort();
  });
  const ended = await sdkError(() => stream.done());
  const upstream = sentOn(m)[0];
  await until(() => upstream.closedEarly, 2000);
  check('the SDK\'s stop (stream.abort) ends the request to Anthropic', ended instanceof Anthropic.APIUserAbortError && upstream.closedEarly && !upstream.done, String(ended));
  const finishes = await finishesAfter(m);
  check('and what was used so far is recorded, once', finishes.length === 1 && finishes[0].args.p_input_tokens === 4321 && finishes[0].args.p_output_tokens >= 15 && finishes[0].args.p_output_tokens <= 60, finishes.map((f) => f.args));
  const after = mark();
  const fine = await call('/v1/messages', { body: ask('hello') });
  check('the relay carries on normally afterwards', fine.status === 200);
  await finishesAfter(after);
}

async function withoutKey() {
  section('before the AI key is saved');
  await startRelay({ ANTHROPIC_API_KEY: '' });
  let m = mark();
  isRelayError('chat without a key: not_set_up', await call('/v1/messages', { body: ask() }), 'not_set_up', 503, 'api_error');
  isRelayError('chat without a key, not on the team: not_on_team (nothing about set-up is given away)', await call('/v1/messages', { who: STRANGER, body: ask() }), 'not_on_team', 403, 'permission_error');
  isRelayError('chat without a key, expired sign-in: not_signed_in', await call('/v1/messages', { who: EXPIRED, body: ask() }), 'not_signed_in', 401, 'authentication_error');
  check('nothing is counted or sent while there is no key', dbCalls(m, 'ai_begin').length === 0 && sentOn(m).length === 0);
  const viaSdk = await sdkError(() => sdk().beta.messages.stream(ask()).finalMessage());
  check('the SDK reports not_set_up once, without retrying', viaSdk instanceof Anthropic.APIError && viaSdk.status === 503 && viaSdk.error?.relay === 'not_set_up' && dbCalls(m, 'ai_status').length === 4, `${String(viaSdk)} / ${dbCalls(m, 'ai_status').length}`);
  m = mark();
  const r = await call('/health?deep=1', { method: 'GET', who: ADMIN });
  check('health without a key: hasKey false, nothing to test', r.status === 200 && r.json?.hasKey === false && r.json?.keyWorks === null && r.json?.admin === true && r.json?.database === true && sentOn(m).length === 0, r.json);
  await startRelay({ ANTHROPIC_API_KEY: '   ' });
  const blank = await call('/health', { method: 'GET', who: ADMIN });
  check('a key that is only spaces counts as no key', blank.json?.hasKey === false);

  section('a key saved with a stray character in it');
  for (const [how, bad] of [['a line break in the middle', `${API_KEY.slice(0, 10)}\n${API_KEY.slice(10)}`], ['curly quotes around it', `“${API_KEY}”`], ['an invisible character', `${API_KEY}\u200b`], ['a space in the middle', `${API_KEY.slice(0, 10)} ${API_KEY.slice(10)}`]]) {
    await startRelay({ ANTHROPIC_API_KEY: bad });
    m = mark();
    const h = await call('/health?deep=1', { method: 'GET', who: ADMIN });
    check(`${how}: the full check says the key does not work (not "try later")`, h.status === 200 && h.json?.hasKey === true && h.json?.keyWorks === false, h.json);
    const quick = await call('/health', { method: 'GET', who: MEMBER });
    check(`${how}: a member's quick check still does not test the key`, quick.json?.keyWorks === null, quick.json);
    const r = await call('/v1/messages', { body: ask() });
    isRelayError(`${how}: chat says key_rejected`, r, 'key_rejected', 502, 'api_error');
    isRelayError(`${how}: someone not on the team is still only told that`, await call('/v1/messages', { who: STRANGER, body: ask() }), 'not_on_team', 403, 'permission_error');
    check(`${how}: nothing is counted against anyone, nothing reaches Anthropic`, dbCalls(m, 'ai_begin').length === 0 && sentOn(m).length === 0, { begin: dbCalls(m, 'ai_begin').length, anthropic: sentOn(m).length });
  }
  const viaSdk2 = await sdkError(() => sdk().beta.messages.stream(ask()).finalMessage());
  check('the SDK reports the unusable key as key_rejected, once', viaSdk2 instanceof Anthropic.APIError && viaSdk2.status === 502 && viaSdk2.error?.relay === 'key_rejected', String(viaSdk2));
}

async function unreachable() {
  section('when a service cannot be reached at all');
  await startRelay();
  await anthropic.close();
  let m = mark();
  const usedBefore = db.state.used['member@example.test'] ?? 0;
  const r = await call('/v1/messages', { body: ask() });
  isTrouble('Anthropic cannot be reached: a passing 503, no relay code', r, 503);
  await until(() => dbCalls(m, 'ai_finish').length >= 1);
  check('the request is taken back, so it does not use up the person\'s allowance', (db.state.used['member@example.test'] ?? 0) === usedBefore && dbCalls(m, 'ai_finish').length === 1 && dbCalls(m, 'ai_finish')[0].ticketOk && dbCalls(m, 'ai_finish')[0].args.p_answered === false, { before: usedBefore, after: db.state.used['member@example.test'], finishes: dbCalls(m, 'ai_finish').map((f) => f.args) });
  m = mark();
  const gone = await sdkError(() => sdk(MEMBER, { maxRetries: 2 }).beta.messages.stream(ask()).finalMessage());
  await until(() => dbCalls(m, 'ai_finish').length >= 3);
  check('the SDK tries again by itself (three tries), and none of the tries is held against the person', gone instanceof Anthropic.InternalServerError && dbCalls(m, 'ai_begin').length === 3 && (db.state.used['member@example.test'] ?? 0) === usedBefore, `${String(gone)}, ${dbCalls(m, 'ai_begin').length} tries, used ${db.state.used['member@example.test']}`);
  const h = await call('/health?deep=1', { method: 'GET', who: ADMIN });
  check('health when Anthropic cannot be reached: key shows as not tested', h.status === 200 && h.json?.hasKey === true && h.json?.keyWorks === null, h.json);
  anthropic = await startMockAnthropic(ANTHROPIC_PORT, { apiKey: API_KEY });
  everythingAnthropicSaw.push(anthropic.received);

  await db.close();
  m = mark();
  isTrouble('the database cannot be reached: a passing 503, no relay code', await call('/v1/messages', { body: ask() }), 503);
  isTrouble('health when the database cannot be reached: a passing 503, no relay code', await call('/health', { method: 'GET', who: ADMIN }), 503);
  check('nothing was sent to Anthropic meanwhile', sentOn(m).length === 0);
  db = await startMockDatabase(DB_PORT, { publishableKey: PUBLISHABLE });
  everythingTheDatabaseSaw.push(db.calls);
  const back = mark();
  const fine = await call('/v1/messages', { body: ask() });
  check('everything works again once both are back', fine.status === 200);
  await finishesAfter(back);
}

/** The relay against the real database functions in supabase/schema.sql. */
async function realDatabase() {
  section('against the real database functions (local Postgres)');
  if (!(await pgAvailable())) return skip('relay with the real database functions', 'no local Postgres on localhost:54333');
  const stubs = readFileSync(new URL('./db/supabase-stubs.sql', import.meta.url), 'utf8');
  const schema = readFileSync(new URL('../../supabase/schema.sql', import.meta.url), 'utf8').replaceAll('you@yourcompany.com', 'admin@example.test');
  let older = '';
  try {
    older = execFileSync('git', ['-C', ROOT, 'show', '58bbcbb:supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).replaceAll('you@yourcompany.com', 'admin@example.test');
  } catch {
    // no history available: the "update not run" check below is skipped
  }
  await db.close();
  const setUp = async (name, sql) => {
    const made = await runSql('postgres', `drop database if exists ${name};\ncreate database ${name};`);
    if (!made.ok) return made;
    const stubbed = await runSql(name, stubs);
    if (!stubbed.ok) return stubbed;
    return runSql(name, sql);
  };
  let pg = await startPgDatabase(DB_PORT, 'assistant_relay_e2e', { publishableKey: PUBLISHABLE });
  const made = await setUp('assistant_relay_e2e', `${schema}\ninsert into public.members (email, role, added_by) values ('member@example.test', 'member', 'test'), ('limit@example.test', 'member', 'test') on conflict do nothing;`);
  check('the schema installs on a fresh database', made.ok, made.err?.slice(0, 300));
  const one = async (sql) => (await runSql('assistant_relay_e2e', sql)).out;

  let r = await call('/health?deep=1', { method: 'GET', who: ADMIN });
  check('health, real database: installed, admin, limit 300, nothing used', same(r.json, { ok: true, member: true, admin: true, hasKey: true, keyWorks: true, database: true, models: r.json?.models, limit: 300, usedToday: 0 }), r.json);
  const message = await sdk().beta.messages.stream(ask('hello')).finalMessage();
  await sleep(600);
  check('a member\'s question goes through', message.stop_reason === 'end_turn');
  check('real database: one request counted and its exact tokens recorded', (await one(`select requests || '/' || finished || '/' || input_tokens || '/' || output_tokens || '/' || cache_read_tokens || '/' || cache_write_tokens || '/' || model from public.ai_usage where email = 'member@example.test' and day = public.ai_day();`)) === '1/1/1234/57/5000/200/claude-opus-5-5', await one(`select row_to_json(u) from public.ai_usage u;`));
  await call('/v1/messages', { body: ask('hello', { model: 'claude-haiku-5-5' }) });
  await sleep(600);
  check('real database: a second model gets its own row', (await one(`select string_agg(model || ':' || requests || ':' || finished || ':' || output_tokens, ',' order by model) from public.ai_usage where email = 'member@example.test';`)) === 'claude-haiku-5-5:1:1:19,claude-opus-5-5:1:1:57', await one(`select string_agg(model || ':' || requests || ':' || finished || ':' || output_tokens, ',' order by model) from public.ai_usage;`));
  r = await call('/health', { method: 'GET', who: MEMBER });
  check('health, real database: a member sees their own count', r.json?.usedToday === 2 && r.json?.limit === 300 && r.json?.admin === false, r.json);

  await one(`update public.ai_settings set daily_limit = 3;`);
  r = await call('/v1/messages', { body: ask('hello') });
  const over = await call('/v1/messages', { body: ask('hello') });
  isRelayError('real database: the request after the limit is refused', over, 'daily_limit', 429, 'rate_limit_error');
  check('real database: it reports limit 3, used 3', r.status === 200 && over.json?.limit === 3 && over.json?.used === 3, over.json);
  const other = await call('/v1/messages', { who: LIMITED, body: ask('hello') });
  check('real database: another person still has their own allowance', other.status === 200);
  isRelayError('real database: a stranger is turned away', await call('/v1/messages', { who: STRANGER, body: ask('hello') }), 'not_on_team', 403, 'permission_error');
  isRelayError('real database: an expired sign-in is turned away', await call('/v1/messages', { who: EXPIRED, body: ask('hello') }), 'not_signed_in', 401, 'authentication_error');
  await sleep(600);
  check('real database: refused requests were not counted', (await one(`select coalesce(sum(requests), 0) || '/' || coalesce(sum(finished), 0) from public.ai_usage;`)) === '4/4', await one(`select coalesce(sum(requests), 0) || '/' || coalesce(sum(finished), 0) from public.ai_usage;`));

  // A fallback-served answer: both passes are recorded, against the model asked for.
  await one(`update public.ai_settings set daily_limit = 300; delete from public.ai_usage;`);
  const handed = await call('/v1/messages', { who: LIMITED, body: ask('fallback', { stream: true }) });
  await sleep(600);
  const row = `select requests || '/' || finished || '/' || input_tokens || '/' || output_tokens || '/' || cache_read_tokens || '/' || cache_write_tokens || '/' || model from public.ai_usage where email = 'limit@example.test'`;
  check('real database: an answer another model took over records both passes', handed.status === 200 && (await one(row)) === '1/1/1800/2800/40000/40000/claude-opus-5-5', await one(row));
  // A member calling ai_finish directly, with a ticket they made up, changes nothing.
  const direct = async (args) => (await fetch(`http://localhost:${DB_PORT}/rest/v1/rpc/ai_finish`, { method: 'POST', headers: { authorization: `Bearer ${LIMITED}`, apikey: PUBLISHABLE, 'content-type': 'application/json' }, body: JSON.stringify(args) })).status;
  const statuses = [
    await direct({ p_ticket: '6f1c2a8e-3b7d-4c55-9a10-2e4f6b8d0c11', p_input_tokens: 999999, p_output_tokens: 99999, p_cache_read_tokens: 0, p_cache_write_tokens: 0 }),
    await direct({ p_ticket: '6f1c2a8e-3b7d-4c55-9a10-2e4f6b8d0c12', p_answered: false }),
  ];
  check('real database: a member reporting with a made-up ticket changes nothing', statuses.every((st) => st === 204) && (await one(row)) === '1/1/1800/2800/40000/40000/claude-opus-5-5', { statuses, row: await one(row) });
  check('real database: no tickets are left waiting once answers are done', (await one(`select count(*) from public.ai_tickets;`)) === '0');

  // Fifty at once through the relay, against a limit of 20 for one person.
  await one(`update public.ai_settings set daily_limit = 20; delete from public.ai_usage;`);
  const m = { a: anthropic.received.length };
  const burst = await Promise.all(Array.from({ length: 50 }, () => call('/v1/messages', { who: LIMITED, body: ask('hello') })));
  const okCount = burst.filter((b) => b.status === 200).length;
  const limitCount = burst.filter((b) => b.status === 429 && b.json?.relay === 'daily_limit').length;
  await sleep(1500);
  check('real database: fifty at once against a limit of 20 lets exactly 20 through', okCount === 20 && limitCount === 30 && anthropic.received.length - m.a === 20, { okCount, limitCount, reachedAnthropic: anthropic.received.length - m.a });
  check('real database: and all 20 are recorded', (await one(`select sum(requests) || '/' || sum(finished) || '/' || sum(output_tokens) from public.ai_usage where email = 'limit@example.test';`)) === `20/20/${20 * 19}`, await one(`select sum(requests) || '/' || sum(finished) || '/' || sum(output_tokens) from public.ai_usage;`));
  await pg.close();

  if (older) {
    pg = await startPgDatabase(DB_PORT, 'assistant_relay_old', { publishableKey: PUBLISHABLE });
    const madeOld = await setUp('assistant_relay_old', older);
    check('an older database (before the assistant section) installs', madeOld.ok, madeOld.err?.slice(0, 300));
    isRelayError('older database: chat says not_set_up', await call('/v1/messages', { body: ask() }), 'not_set_up', 503, 'api_error');
    r = await call('/health?deep=1', { method: 'GET', who: ADMIN });
    check('older database: health says the database part is missing and still knows the admin', r.status === 200 && r.json?.database === false && r.json?.admin === true && r.json?.member === true && r.json?.keyWorks === true, r.json);
    await pg.close();
  } else {
    skip('older database without the assistant section', 'git history is not available');
  }
  await runSql('postgres', 'drop database if exists assistant_relay_e2e;');
  await runSql('postgres', 'drop database if exists assistant_relay_old;');
  db = await startMockDatabase(DB_PORT, { publishableKey: PUBLISHABLE });
  everythingTheDatabaseSaw.push(db.calls);
}

/** A real browser on another origin: is everything the app needs allowed and readable across origins? */
async function fromABrowser() {
  section('from a real browser on another origin');
  let chromium;
  try {
    ({ chromium } = createRequire(import.meta.url)('playwright'));
  } catch {
    return skip('browser checks', 'Playwright is not installed');
  }
  const pageServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>Relay test page</title><p>Relay test page</p>');
  });
  await new Promise((resolve) => pageServer.listen(PAGE_PORT, resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (msg) => msg.type() === 'error' && problems.push(`console: ${msg.text()}`));
    page.on('requestfailed', (req) => problems.push(`failed: ${req.method()} ${req.url()}`));
    await page.goto(`http://localhost:${PAGE_PORT}/`);
    db.state.used = {};
    db.state.limit = 2;
    db.state.used['limit@example.test'] = 2;
    const out = await page.evaluate(async ({ relay, member, limited, admin, apikey }) => {
      const headers = (who) => ({
        authorization: `Bearer ${who}`, apikey, 'content-type': 'application/json', 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01',
        'anthropic-dangerous-direct-browser-access': 'true', 'x-stainless-lang': 'js', 'x-stainless-retry-count': '0', 'x-stainless-timeout': '600', 'x-stainless-package-version': '1.17.0',
      });
      const body = (marker, extra) => JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 512, messages: [{ role: 'user', content: `Hello [[${marker}]]` }], ...extra });
      const result = {};
      const t0 = performance.now();
      const res = await fetch(`${relay}/v1/messages?beta=true`, { method: 'POST', headers: headers(member), body: body('hello', { stream: true }) });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const times = [];
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        times.push(performance.now() - t0);
        text += decoder.decode(value, { stream: true });
      }
      result.stream = { status: res.status, pieces: times.length, spread: times[times.length - 1] - times[0], finished: text.includes('message_stop'), requestId: res.headers.get('request-id') };
      const busy = await fetch(`${relay}/v1/messages?beta=true`, { method: 'POST', headers: headers(member), body: body('e429') });
      result.busy = { status: busy.status, retryAfter: busy.headers.get('retry-after'), retryAfterMs: busy.headers.get('retry-after-ms'), requestId: busy.headers.get('request-id'), remaining: busy.headers.get('anthropic-ratelimit-requests-remaining'), shouldRetry: busy.headers.get('x-should-retry'), type: (await busy.json()).error.type };
      const over = await fetch(`${relay}/v1/messages?beta=true`, { method: 'POST', headers: headers(limited), body: body('hello') });
      const overBody = await over.json();
      result.over = { status: over.status, shouldRetry: over.headers.get('x-should-retry'), relay: overBody.relay, limit: overBody.limit, used: overBody.used };
      const health = await fetch(`${relay}/health?deep=1`, { headers: { authorization: `Bearer ${admin}`, apikey } });
      result.health = await health.json();
      return result;
    }, { relay: RELAY, member: MEMBER, limited: LIMITED, admin: ADMIN, apikey: PUBLISHABLE });
    check('browser: a streamed chat request passes preflight and arrives progressively', out.stream.status === 200 && out.stream.finished && out.stream.pieces >= 4 && out.stream.spread >= 300 && out.stream.requestId === 'req_mock_stream', out.stream);
    check('browser: Anthropic\'s retry headers and request id are readable by the page', same(out.busy, { status: 429, retryAfter: '0', retryAfterMs: '40', requestId: 'req_mock_rate_limit_error', remaining: '0', shouldRetry: 'true', type: 'rate_limit_error' }), out.busy);
    check('browser: a relay error and its "do not retry" header are readable by the page', same(out.over, { status: 429, shouldRetry: 'false', relay: 'daily_limit', limit: 2, used: 2 }), out.over);
    check('browser: the connection check is readable by the page', out.health.ok === true && out.health.admin === true && out.health.keyWorks === true, out.health);
    // The two 429 answers above are expected; a browser logs any failed status to its console.
    const unexpected = problems.filter((p) => !/429/.test(p));
    check('browser: no blocked requests or unexpected console errors', unexpected.length === 0, unexpected);
  } finally {
    db.state.limit = 300;
    db.state.used = {};
    await browser.close();
    await new Promise((resolve) => pageServer.close(resolve));
  }
}

async function nothingLeaked() {
  section('logs and secrets');
  await sleep(200);
  const log = relayLog.join('');
  const tokens = [ADMIN, MEMBER, LIMITED, STRANGER, EXPIRED].flatMap((t) => [t.split('.')[1], t.split('.')[2]]);
  check('the relay\'s logs hold no sign-in tokens or keys', ![API_KEY, PUBLISHABLE, SERVICE_ROLE, ...tokens].some((s) => log.includes(s)));
  check('the relay\'s logs hold nothing from any question or answer', ![QUESTION, 'Three RFIs', 'piece 0', 'Groundwork assistant', 'RFI-004'].some((s) => log.includes(s)), log.slice(0, 300));
  check('what it does log is short and plain', log.split('\n').filter(Boolean).every((line) => line.length < 160 && (line.startsWith('assistant: ') || line.startsWith('relay listening'))), log.split('\n').filter(Boolean).filter((line) => !(line.startsWith('assistant: ') || line.startsWith('relay listening'))).slice(0, 5));
  const toAnthropic = everythingAnthropicSaw.flat().map((e) => `${e.rawHeaders.join('\n')}\n${e.url}\n${e.text}`).join('\n');
  const toDatabase = everythingTheDatabaseSaw.flat().map((c) => `${(c.rawHeaders ?? []).join('\n')}\n${c.url}\n${JSON.stringify(c.args)}`).join('\n');
  check('the service-role key was never sent anywhere', !toAnthropic.includes(SERVICE_ROLE) && !toDatabase.includes(SERVICE_ROLE));
  check('no sign-in token or apikey ever reached Anthropic, in any test', ![PUBLISHABLE, ...tokens].some((s) => toAnthropic.includes(s)));
  check('the AI key never reached the database, in any test', !toDatabase.includes(API_KEY));
  check('the database was only ever asked the five questions it should be', [...new Set(everythingTheDatabaseSaw.flat().map((c) => c.fn))].every((fn) => ['ai_begin', 'ai_finish', 'ai_status', 'is_member', 'is_admin'].includes(fn)), [...new Set(everythingTheDatabaseSaw.flat().map((c) => c.fn))]);
}

/* ------------------------------------------------------------------ run */

let crashed = null;
try {
  await startRelay();
  const models = await sourceChecks();
  await contractErrors();
  await passThrough();
  await streaming();
  await notStreamed();
  await recordingDoesNotDelay();
  await headerHygiene();
  await refusals();
  await wrongAddresses();
  await preflightChecks();
  await healthChecks(models);
  await hangUps();
  await withoutKey();
  await unreachable();
  await realDatabase();
  await fromABrowser();
  await nothingLeaked();
} catch (err) {
  crashed = err;
} finally {
  await shutDown();
}
if (crashed) {
  failed += 1;
  console.log(`FAIL the test run stopped early (${crashed?.stack ?? crashed})`);
}
console.log(`\nRELAY TESTS: ${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`);
process.exit(failed ? 1 : 0);
