/* eslint-disable */
// End-to-end test of the assistant: the chat panel, the conversation engine, its tools and approvals.
//
//   npm run build:teamtest
//   npx vite preview --mode teamtest --outDir dist-teamtest --port 5305 --strictPort --host 127.0.0.1 &
//   node tests/e2e/assistant.cjs http://127.0.0.1:5305 [folder for screenshots]
//
// No AI key is involved. The app's requests to the relay are answered here with scripted replies in
// the Claude API's real streaming format, and the request bodies and headers the app sent are
// checked. A small local server on port 5355 really streams with pauses, for the checks that depend
// on timing (text arriving gradually, Stop, a dropped connection); ASSISTANT_SLOW_PORT moves it.
//
// Prints one PASS or FAIL line per check and exits non-zero on any failure or unexpected browser error.
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const BASE = (process.argv[2] || 'http://127.0.0.1:5305').replace(/\/$/, '');
const SHOTS = process.argv[3] || '';
const RELAY = 'https://fake.supabase.test/functions/v1/assistant';
const SLOW_PORT = Number(process.env.ASSISTANT_SLOW_PORT || 5355);
const SLOW = `http://127.0.0.1:${SLOW_PORT}`;
// The person's own sign-in token, as the fake Supabase hands it out (shaped like a real one).
const SIGNED_IN = /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/;

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ` :: ${String(detail).slice(0, 400)}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 12000, step = 50) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}
const today = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

// ── The API's streaming format ──────────────────────────────────────────────

const pieces = (s, n) => (s.length ? s.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) : []);
let messageNo = 0;
function events(spec) {
  const usage = { input_tokens: 1200, cache_creation_input_tokens: 0, cache_read_input_tokens: 9000, output_tokens: 40, ...(spec.usage || {}) };
  const out = [
    {
      type: 'message_start',
      message: { id: `msg_test_${++messageNo}`, type: 'message', role: 'assistant', model: spec.model || 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } },
    },
  ];
  (spec.blocks || []).forEach((b, index) => {
    if (b.type === 'text') {
      out.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const p of pieces(b.text, b.size || 28)) out.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: p } });
    } else if (b.type === 'thinking') {
      out.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      if (b.thinking) out.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } });
      if (b.signature) out.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } });
    } else if (b.type === 'fallback') {
      // A server-side fallback part-way through: an ordinary block with no deltas (see BetaFallbackBlock).
      out.push({ type: 'content_block_start', index, content_block: { type: 'fallback', from: b.from, to: b.to, trigger: b.trigger } });
    } else if (b.type === 'tool_use') {
      out.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      const json = b.rawJson !== undefined ? b.rawJson : JSON.stringify(b.input);
      for (const p of pieces(json, 17)) out.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } });
    }
    out.push({ type: 'content_block_stop', index });
  });
  out.push({ type: 'message_delta', delta: { stop_reason: spec.stop_reason || 'end_turn', stop_sequence: null, ...(spec.stop_details ? { stop_details: spec.stop_details } : {}) }, usage: { output_tokens: usage.output_tokens } });
  out.push({ type: 'message_stop' });
  return out;
}
const frame = (e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
const toSse = (list) => list.map(frame).join('');
const text = (t, extra = {}) => ({ blocks: [{ type: 'text', text: t }], ...extra });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const fallback = () => ({ type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' }, trigger: { type: 'refusal', category: 'cyber' } });
const relayError = (status, type, message, relay, extra = {}) => ({ error: { status, body: { type: 'error', error: { type, message }, relay, ...extra }, headers: { 'x-should-retry': 'false' } } });

// ── The relay, as page.route sees it ────────────────────────────────────────

const HEALTH = { ok: true, member: true, admin: true, hasKey: true, keyWorks: null, database: true, models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], limit: 300, usedToday: 12 };
const mock = { queue: [], requests: [], health: HEALTH, healthStatus: 200, healthCalls: [], unscripted: 0 };
const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-should-retry, retry-after, request-id' };

async function relay(route) {
  const req = route.request();
  const url = new URL(req.url());
  const headers = await req.allHeaders();
  if (url.pathname.endsWith('/health')) {
    mock.healthCalls.push({ headers, method: req.method() });
    return route.fulfill({ status: mock.healthStatus, headers: { ...CORS, 'content-type': 'application/json', 'x-should-retry': 'false' }, body: JSON.stringify(mock.health) });
  }
  if (req.method() !== 'POST' || !url.pathname.endsWith('/v1/messages')) return route.fulfill({ status: 404, headers: CORS, body: 'not found' });
  mock.requests.push({ url: req.url(), headers, body: JSON.parse(req.postData() || '{}') });
  const next = mock.queue.shift();
  if (!next) {
    mock.unscripted++;
    return route.fulfill({ status: 500, headers: { ...CORS, 'content-type': 'application/json', 'x-should-retry': 'false' }, body: JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'The test had no reply scripted for this request.' } }) });
  }
  if (next.abort) return route.abort('connectionfailed');
  if (next.error) {
    const body = typeof next.error.body === 'string' ? next.error.body : JSON.stringify(next.error.body);
    return route.fulfill({ status: next.error.status, headers: { ...CORS, 'content-type': 'application/json', ...(next.error.headers || {}) }, body });
  }
  return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream', 'request-id': 'req_test' }, body: next.sse !== undefined ? next.sse : toSse(events(next)) });
}

// ── A server that really streams, for the timing checks ─────────────────────

const slow = { queue: [], requests: [] };
function startSlow() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': req.headers['access-control-request-headers'] || '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-expose-headers': 'x-should-retry, retry-after, request-id',
        'access-control-max-age': '600',
      };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        return res.end();
      }
      if (req.url.startsWith('/health')) {
        res.writeHead(200, { ...cors, 'content-type': 'application/json' });
        return res.end(JSON.stringify(HEALTH));
      }
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', async () => {
        slow.requests.push({ headers: req.headers, body: JSON.parse(raw || '{}') });
        const next = slow.queue.shift() || text('(the test had no reply scripted)');
        let closed = false;
        res.on('close', () => (closed = true));
        res.writeHead(200, { ...cors, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        const list = events(next);
        for (let i = 0; i < list.length; i++) {
          if (closed) return;
          if (next.dropAt !== undefined && i === next.dropAt) return res.destroy();
          if (next.endAt !== undefined && i === next.endAt) return res.end();
          res.write(frame(list[i]));
          await sleep(next.delay === undefined ? 50 : next.delay);
        }
        res.end();
      });
    });
    server.on('error', reject);
    server.listen(SLOW_PORT, '127.0.0.1', () => resolve(server));
  });
}

// ── Driving the page ────────────────────────────────────────────────────────

const panel = (page) => page.getByRole('dialog', { name: 'Assistant' });
const launcher = (page) => page.getByRole('button', { name: /^Open the assistant/ });
const box = (page) => panel(page).getByRole('textbox', { name: 'Message to the assistant' });
const answers = (page) => panel(page).locator('[data-assistant="answer"]');
const cards = (page) => panel(page).locator('[data-assistant="change"]');
const problems = (page) => panel(page).locator('[data-assistant="error"]');
const notices = (page) => panel(page).locator('[data-assistant="notice"]');
const lastUser = (req) => req.body.messages[req.body.messages.length - 1];
const results = (req) => (Array.isArray(lastUser(req).content) ? lastUser(req).content.filter((b) => b.type === 'tool_result') : []);

async function openPanel(page) {
  if (!(await panel(page).isVisible().catch(() => false))) await launcher(page).click();
  await panel(page).waitFor();
}
async function ask(page, words) {
  await box(page).fill(words);
  await box(page).press('Enter');
}
/** Wait until `n` requests have been made in total and the assistant has stopped working. */
async function settled(page, n, list = mock.requests) {
  await until(() => list.length >= n);
  await panel(page).getByRole('button', { name: 'Stop' }).waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
  await sleep(120);
}
async function newChat(page) {
  await openPanel(page);
  const b = panel(page).getByRole('button', { name: 'New chat' }).first();
  if (await b.count()) await b.click();
  await sleep(80);
}
async function signIn(page, email, password) {
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForTimeout(500);
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
let leftovers = 0;
let cleanup = null;
async function scenario(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(`${name} ran to the end`, false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e);
  }
  // Whatever happened, the next scenario starts clean, so one failure cannot cause others.
  leftovers += mock.queue.length + slow.queue.length;
  mock.queue.length = 0;
  slow.queue.length = 0;
  if (cleanup) await cleanup().catch(() => {});
}

(async () => {
  const slowServer = await startSlow();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route(`${RELAY}/**`, relay);
  const errors = [];
  let expectingFailures = false;
  const watch = (p) => {
    p.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() !== 'error') return;
      // A reply scripted to fail is logged by the browser as a failed request. That one line is expected; anything else is not.
      if (expectingFailures && /Failed to load resource|net::ERR_/.test(m.text())) return;
      errors.push(`console error: ${m.text()}`);
    });
  };
  const page = await context.newPage();
  watch(page);
  cleanup = async () => {
    expectingFailures = false;
    await context.setOffline(false);
    await page.evaluate(() => {
      localStorage.removeItem('groundwork:test:ai-settings');
      localStorage.removeItem('groundwork:test:assistant-endpoint');
      localStorage.removeItem('fake-supabase-offline');
    });
  };
  const chunks = [];
  page.on('request', (r) => chunks.push(r.url()));

  // ── Set up: sign in as the admin, link to the directory, add a teammate, load the demo projects ──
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

  let rfiId = '';
  let firstSystem = '';
  let firstTools = '';

  // ── 1. The button and the panel ──
  await scenario('launcher', async () => {
    await launcher(page).waitFor();
    check('the launcher button is on the page', await launcher(page).isVisible());
    const scripts = () => [...new Set(chunks.filter((u) => /\.js(\?|$)/.test(u)))];
    const holds = async (urls, needle) => {
      for (const u of urls) if ((await (await fetch(u)).text()).includes(needle)) return true;
      return false;
    };
    const before = scripts();
    check('the chat code is not loaded with the button', !chunks.some((u) => /AssistantPanel/.test(u)));
    check('neither the AI SDK nor zod is loaded with the button', !(await holds(before, 'anthropic-version')) && !(await holds(before, 'toJSONSchema')), before.join(' '));
    const b = await launcher(page).boundingBox();
    check('the launcher sits in the bottom right corner', b && b.x + b.width > 1360 - 40 && b.y + b.height > 900 - 40, JSON.stringify(b));
    check('the launcher shows its name on a desktop', await launcher(page).getByText('Assistant').isVisible());
    await launcher(page).click();
    await panel(page).waitFor();
    check('opening it loads the chat code', await until(() => chunks.some((u) => /AssistantPanel/.test(u))));
    await until(() => mock.healthCalls.length > 0);
    const added = scripts().filter((u) => !before.includes(u));
    check('the AI SDK and zod arrive when the panel is first opened', (await holds(added, 'anthropic-version')) && (await holds(added, 'toJSONSchema')), added.join(' '));
    check('the text box has the focus when the panel opens', await until(() => box(page).evaluate((el) => el === document.activeElement)));
    const size = await panel(page).boundingBox();
    check('the desktop panel is a drawer on the right, about 420px wide', size && Math.abs(size.width - 420) < 4 && size.x + size.width >= 1359 && size.height >= 899, JSON.stringify(size));
    check('the panel is not modal on a desktop', (await panel(page).getAttribute('aria-modal')) === null);
    check('the empty state says what it can do', await panel(page).getByText('Ask about your projects, or ask me to make a change for you.').isVisible());
    check('the empty state says where answers come from', await panel(page).getByText(/Answers come from your team.s Groundwork data\. I can get things wrong, so check anything important\./).isVisible());
    check('starter questions fit a project page', await panel(page).getByRole('button', { name: 'What needs attention on this project?' }).isVisible());
    await until(() => mock.healthCalls.length > 0);
    const h = mock.healthCalls[0];
    check('the setup check goes to the relay with the sign-in token and the publishable key', h && h.method === 'GET' && SIGNED_IN.test(h.headers.authorization) && h.headers.apikey === 'fake-anon-key', JSON.stringify(h && h.headers));
    await shot(page, 'desktop-light-empty');
    await page.goto(`${BASE}/#/p/p_library/rfis`);
    await page.waitForTimeout(250);
    check('the panel stays open when the page behind it changes', await panel(page).isVisible());
    check('starter questions follow the page', await panel(page).getByRole('button', { name: 'Which RFIs are overdue?' }).isVisible());
    check('the page behind makes room for the panel on a wide screen', (await page.evaluate(() => document.body.style.paddingRight)) === '420px');
  });

  // ── 2. A question answered after two rounds of look-ups, the second with two look-ups at once ──
  await scenario('look-ups', async () => {
    mock.requests.length = 0;
    mock.queue.push({ blocks: [{ type: 'thinking', thinking: '', signature: 'SIG_ROUND_ONE_abc123' }, { type: 'text', text: 'Let me check.' }, use('toolu_a1', 'list_projects', {})], stop_reason: 'tool_use' });
    mock.queue.push({
      blocks: [{ type: 'thinking', thinking: '', signature: 'SIG_ROUND_TWO_def456' }, use('toolu_b1', 'search_items', { project: 'p_library', tool: 'rfis', state: 'open' }), use('toolu_b2', 'get_project', { project: 'p_library' })],
      stop_reason: 'tool_use',
    });
    mock.queue.push(
      text(
        'There are **open RFIs** on the [library job](/p/p_library).\n\n| RFI | Waiting on |\n| --- | --- |\n| RFI-001 | Architect |\n| RFI-002 | *Engineer* |\n\n- First point\n- Second point with `code`\n\n1. Step one\n2. Step two\n\nSee [the docs](https://example.com/help) or [bad](javascript:alert(1)) <img src=x onerror=alert(1)> <script>alert(2)</script>',
      ),
    );
    await ask(page, 'Which RFIs are open on this job?');
    await settled(page, 3);
    const [r1, r2, r3] = mock.requests;
    check('three requests were made for two rounds of look-ups and the answer', mock.requests.length === 3, mock.requests.length);

    // Request shape
    check('requests go to the relay address the SDK builds', /\/functions\/v1\/assistant\/v1\/messages(\?beta=true)?$/.test(r1.url), r1.url);
    check('the request carries the sign-in token', SIGNED_IN.test(r1.headers.authorization), r1.headers.authorization);
    check('the request carries the publishable key', r1.headers.apikey === 'fake-anon-key', r1.headers.apikey);
    check('no AI key is sent from the browser', !('x-api-key' in r1.headers));
    check('the model is the default, Opus 5.5', r1.body.model === 'claude-opus-5-5', r1.body.model);
    check('max_tokens is 32000', r1.body.max_tokens === 32000, r1.body.max_tokens);
    check('the request streams', r1.body.stream === true);
    check('effort is sent in output_config', r1.body.output_config && r1.body.output_config.effort === 'medium', JSON.stringify(r1.body.output_config));
    check('no thinking or sampling settings are sent', !['thinking', 'temperature', 'top_p', 'top_k', 'tool_choice'].some((k) => k in r1.body), Object.keys(r1.body).join(','));
    check('Opus asks for the server-side fallback', r1.body.fallbacks === 'default' && /server-side-fallback-2026-07-01/.test(r1.headers['anthropic-beta'] || ''), `${JSON.stringify(r1.body.fallbacks)} ${r1.headers['anthropic-beta']}`);
    check('the beta list travels as a header, not in the body', !('betas' in r1.body));
    check('the instructions are one cached block', Array.isArray(r1.body.system) && r1.body.system.length === 1 && r1.body.system[0].cache_control && r1.body.system[0].cache_control.type === 'ephemeral');
    check('the conversation uses automatic caching', r1.body.cache_control && r1.body.cache_control.type === 'ephemeral', JSON.stringify(r1.body.cache_control));
    check('no other cache markers are placed', JSON.stringify(r1.body.messages).indexOf('cache_control') === -1 && JSON.stringify(r1.body.tools).indexOf('cache_control') === -1);
    check('every tool streams its input eagerly', r1.body.tools.length === 11 && r1.body.tools.every((t) => t.eager_input_streaming === true && t.input_schema && t.input_schema.type === 'object'), r1.body.tools.length);
    const sys = r1.body.system[0].text;
    check('the instructions hold no date, name or page', !sys.includes(today) && !sys.includes('Dana Admin') && !sys.includes('admin@example.com') && !sys.includes('p_library'));
    check('the instructions include a data dictionary built from the tools', sys.includes('## rfis: RFIs (one: RFI)') && sys.includes('- assigneeId | Assigned to |') && sys.includes('## Project details'));
    firstSystem = JSON.stringify(r1.body.system);
    firstTools = JSON.stringify(r1.body.tools);

    // What travels with the person's message
    const first = r1.body.messages[0];
    check('the first message is the person\'s, as a context note and their words', r1.body.messages.length === 1 && first.role === 'user' && first.content.length === 2 && first.content[1].text === 'Which RFIs are open on this job?', JSON.stringify(first).slice(0, 300));
    const ctx = first.content[0].text;
    check('the context note carries today\'s date', ctx.startsWith('<context>') && ctx.includes(`(${today})`), ctx);
    check('the context note says who is asking', ctx.includes('Asking: Dana Admin, Senior PM at Test Builders LLC') && ctx.includes('a team admin'), ctx);
    check('the context note says what is on screen', /On screen: project .*\(id p_library\), RFIs \(tool rfis\), the list/.test(ctx), ctx);

    // Round 1 -> 2
    check('the reply goes back exactly as it came, thinking block first and untouched', JSON.stringify(r2.body.messages[1].content[0]) === JSON.stringify({ type: 'thinking', thinking: '', signature: 'SIG_ROUND_ONE_abc123' }), JSON.stringify(r2.body.messages[1].content[0]));
    check('the tool call goes back as it came', r2.body.messages[1].content[2].type === 'tool_use' && r2.body.messages[1].content[2].id === 'toolu_a1' && r2.body.messages[1].content[1].text === 'Let me check.');
    check('the look-up result follows in a user message', r2.body.messages.length === 3 && results(r2).length === 1 && results(r2)[0].tool_use_id === 'toolu_a1');
    const projects = JSON.parse(results(r2)[0].content);
    check('list_projects returns every project with headline counts', projects.total >= 4 && projects.projects.every((p) => p.id && p.name && 'open_items' in p && 'overdue_items' in p && 'in_my_court' in p && p.link === `/p/${p.id}`), results(r2)[0].content.slice(0, 300));

    // Round 2 -> 3: two look-ups in one turn
    check('two look-ups in one turn go back together in a single user message', r3.body.messages.length === 5 && lastUser(r3).role === 'user' && results(r3).length === 2 && lastUser(r3).content.length === 2 && results(r3)[0].tool_use_id === 'toolu_b1' && results(r3)[1].tool_use_id === 'toolu_b2');
    check('the second thinking block also goes back untouched', JSON.stringify(r3.body.messages[3].content[0]) === JSON.stringify({ type: 'thinking', thinking: '', signature: 'SIG_ROUND_TWO_def456' }));
    const found = JSON.parse(results(r3)[0].content);
    check('search_items returns compact, paged entries with totals and links', typeof found.total === 'number' && found.total > 0 && found.items.length === found.returned && found.items.every((x) => x.id && x.number && x.title && x.status && x.link.startsWith('/p/p_library/rfis/')) && 'more' in found && found.total_by_status, results(r3)[0].content.slice(0, 400));
    check('open means not in a finished status', found.items.every((x) => x.status !== 'Closed'));
    const overview = JSON.parse(results(r3)[1].content);
    check('get_project returns details, counts by tool, overdue items, team and activity', overview.project.id === 'p_library' && Array.isArray(overview.tools) && overview.tools.some((t) => t.tool === 'rfis' && t.by_status) && overview.overdue && overview.team && Array.isArray(overview.recent_activity), results(r3)[1].content.slice(0, 300));
    check('the conversation only grows between requests', JSON.stringify(r3.body.messages.slice(0, 3)) === JSON.stringify(r2.body.messages) && JSON.stringify(r2.body.messages.slice(0, 1)) === JSON.stringify(r1.body.messages));
    check('instructions and tools are byte-identical on every request of the turn', [r2, r3].every((r) => JSON.stringify(r.body.system) === firstSystem && JSON.stringify(r.body.tools) === firstTools));

    // What the person sees
    const lines = await panel(page).locator('[data-assistant="activity"]').allTextContents();
    check('each look-up shows as a quiet line in plain words', lines.length === 3 && lines[0] === 'Looked at the list of projects' && /^Looked up open RFIs on \S+/.test(lines[1]) && /^Looked up project \S+/.test(lines[2]), lines.join(' | '));
    const a = answers(page).last();
    check('the answer is shown', (await a.textContent()).includes('open RFIs'));
    check('bold, italics, lists, a table and inline code are drawn', (await a.locator('strong').count()) === 1 && (await a.locator('em').count()) === 1 && (await a.locator('table tbody tr').count()) === 2 && (await a.locator('ul > li').count()) === 2 && (await a.locator('ol > li').count()) === 2 && (await a.locator('code').count()) === 1);
    const ext = a.locator('a[href="https://example.com/help"]');
    check('a web link opens in a new tab without handing over the page', (await ext.getAttribute('target')) === '_blank' && (await ext.getAttribute('rel')) === 'noopener noreferrer');
    check('a link that is not a web or app address is not clickable', (await a.locator('a').count()) === 2 && (await a.textContent()).includes('bad'));
    check('markup in an answer is shown as text, never run', (await a.locator('img, script').count()) === 0 && (await a.textContent()).includes('<img src=x onerror=alert(1)>'));
    await shot(page, 'desktop-light-answer');
    await a.locator('a[href="#/p/p_library"]').click();
    await page.waitForTimeout(250);
    check('a link to a page of the app moves the page behind the panel', page.url().endsWith('#/p/p_library') && (await panel(page).isVisible()) && (await answers(page).count()) === 2);
    const said = await panel(page).locator('[aria-live="polite"]').textContent();
    check('the finished answer is announced once, politely', said.startsWith('Assistant: There are open RFIs'), said.slice(0, 80));
  });

  // ── 3. A change approved, then really there ──
  await scenario('approve', async () => {
    mock.requests.length = 0;
    mock.queue.push({ blocks: [{ type: 'text', text: 'Here is the RFI for you to approve.' }, use('toolu_c1', 'create_item', { project: 'p_library', tool: 'rfis', fields: { subject: 'Assistant test RFI at grid C4', question: 'Is the beam pocket dimension correct?', assigneeId: 'ct_arch', priority: 'high', dueDate: '2027-01-15' } })], stop_reason: 'tool_use' });
    mock.queue.push(text('Done. The RFI is created.'));
    await ask(page, 'Create an RFI about the beam pocket at C4 for the architect, high priority, due January 15 2027');
    await cards(page).first().waitFor();
    await sleep(200);
    const card = cards(page).last();
    check('the loop pauses for approval: no result is sent yet', mock.requests.length === 1);
    check('the card says exactly what will be created', (await card.getAttribute('aria-label')).startsWith('Create a new RFI on ') && (await card.getAttribute('data-state')) === 'pending');
    const body = await card.textContent();
    check('the card lists every field that will be set, including the defaults', ['Subject', 'Assistant test RFI at grid C4', 'Question', 'Priority', 'High', 'Due date', 'Jan 15, 2027', 'Assigned to', 'Status', 'Open', 'RFI manager', 'Dana Admin', 'Date initiated'].every((s) => body.includes(s)), body);
    check('the card says nothing happens until approved', body.includes('Nothing is created until you approve.'));
    check('nothing is written before approval', !(await page.evaluate(() => localStorage.getItem('fake-supabase-db') || '')).includes('Assistant test RFI at grid C4'));
    check('the launcher data marks that a change is waiting', (await page.evaluate(() => JSON.parse(sessionStorage.getItem('groundwork:assistant:meta')).attention)) === true);
    await shot(page, 'desktop-light-approval');
    await card.getByRole('button', { name: 'Approve', exact: true }).click();
    await settled(page, 2);
    const r2 = mock.requests[1];
    const res = results(r2)[0];
    const payload = JSON.parse(res.content);
    check('approval is reported to the model with the new item', res.tool_use_id === 'toolu_c1' && !res.is_error && payload.approved === true && payload.created.title === 'Assistant test RFI at grid C4' && /^RFI-\d+/.test(payload.created.number), res.content);
    check('the card stays as a record of what was approved', (await card.getAttribute('data-state')) === 'approved' && (await card.textContent()).includes('Approved and done'));
    check('the change is saved under the person\'s own name through the normal store', await until(async () => (await page.evaluate(() => localStorage.getItem('fake-supabase-db') || '')).includes('Assistant test RFI at grid C4')));
    await card.getByRole('link', { name: 'Open it' }).click();
    await page.waitForTimeout(300);
    rfiId = page.url().split('/').pop();
    check('the card links to the new item', /#\/p\/p_library\/rfis\/r/.test(page.url()) && (await page.locator('main h1').textContent()).includes('Assistant test RFI at grid C4'), page.url());
    check('the item shows who created it', (await page.locator('main').textContent()).includes('Dana Admin'));
    await page.goto(`${BASE}/#/p/p_library/rfis`);
    await page.waitForTimeout(300);
    check('the new RFI is in the list on the RFIs page', await page.locator('main').getByText('Assistant test RFI at grid C4').first().isVisible());
    check('the conversation is still there after moving between pages', (await answers(page).last().textContent()).includes('Done. The RFI is created.'));
  });

  // ── 4. A change declined ──
  await scenario('decline', async () => {
    mock.requests.length = 0;
    await page.goto(`${BASE}/#/p/p_library/rfis/${rfiId}`);
    await page.waitForTimeout(250);
    mock.queue.push({ blocks: [use('toolu_d1', 'get_item', { tool: 'rfis', id: rfiId })], stop_reason: 'tool_use' });
    mock.queue.push({ blocks: [use('toolu_d2', 'update_item', { tool: 'rfis', id: rfiId, fields: { dueDate: '2027-02-01', status: 'Closed' } })], stop_reason: 'tool_use' });
    mock.queue.push(text('Understood, I left it as it was.'));
    await ask(page, 'Close this RFI and push the due date to Feb 1');
    await until(() => mock.requests.length >= 2);
    await cards(page).nth(1).waitFor();
    const r1 = mock.requests[0];
    check('the context note names the item on screen', r1.body.messages[r1.body.messages.length - 1].content[0].text.includes(`(id ${rfiId})`) );
    const item = JSON.parse(results(mock.requests[1])[0].content);
    check('get_item returns fields with labels, comments and history', item.id === rfiId && item.fields.some((f) => f.key === 'assigneeId' && f.label === 'Assigned to' && f.id === 'ct_arch') && item.comments_total >= 1 && Array.isArray(item.empty_fields), results(mock.requests[1])[0].content.slice(0, 400));
    const card = cards(page).last();
    const body = (await card.textContent()).replace(/\s+/g, ' ');
    check('an update card shows each field with its value now and its new value', /Due date\s*Now\s*Jan 15, 2027\s*New\s*Feb 1, 2027/.test(body) && /Status\s*Now\s*Open\s*New\s*Closed/.test(body), body);
    check('the card says what the app will set by itself', /Date closed\s*Now\s*Empty\s*New.*set automatically/.test(body), body);
    await card.getByRole('button', { name: /^Don.t do it$/ }).click();
    await settled(page, 3);
    const res = results(mock.requests[2])[0];
    check('a declined change is reported to the model as declined', res.tool_use_id === 'toolu_d2' && /NOT made/.test(res.content) && !res.is_error, res.content);
    check('the declined card stays as a record', (await card.getAttribute('data-state')) === 'declined' && (await card.textContent()).includes('You declined this.'));
    check('a declined change is not made', (await page.locator('main').textContent()).includes('Jan 15, 2027') && (await page.locator('select[aria-label="Change status"]').inputValue()) === 'Open');
  });

  // ── 5. Several changes at once, "Approve all" ──
  await scenario('approve all', async () => {
    mock.requests.length = 0;
    mock.queue.push({
      blocks: [
        use('toolu_e0', 'find_people', { text: 'architect', kind: 'people' }),
        use('toolu_e1', 'update_item', { tool: 'rfis', id: rfiId, fields: { dueDate: '2027-03-05', priority: 'Low' } }),
        use('toolu_e2', 'add_comment', { tool: 'rfis', id: rfiId, text: 'Pushed out at the owner meeting.' }),
        use('toolu_e3', 'update_project', { project: 'p_library', fields: { owner: 'City of Test Owner', endDate: '2027-11-30' } }),
      ],
      stop_reason: 'tool_use',
    });
    mock.queue.push(text('All three changes are made.'));
    await ask(page, 'Move the due date to March 5, drop priority to low, note why, and update the owner and completion date');
    await cards(page).nth(4).waitFor();
    await sleep(150);
    check('one card per proposed change', (await panel(page).locator('[data-assistant="change"][data-state="pending"]').count()) === 3 && mock.requests.length === 1);
    const texts = await panel(page).locator('[data-assistant="change"][data-state="pending"]').allTextContents();
    check('a comment card shows the exact words', texts[1].includes('Add a comment to RFI-') && texts[1].includes('Pushed out at the owner meeting.'), texts[1]);
    check('a project card shows each detail now and new', texts[2].includes('Update the details of') && texts[2].includes('Owner') && texts[2].includes('City of Test Owner') && texts[2].includes('Contract completion') && texts[2].includes('Nov 30, 2027'), texts[2]);
    await shot(page, 'desktop-light-approve-all');
    await panel(page).getByRole('button', { name: 'Approve all' }).click();
    await settled(page, 2);
    const res = results(mock.requests[1]);
    check('all four results of the turn go back together in one user message', res.length === 4 && lastUser(mock.requests[1]).content.length === 4 && res.map((r) => r.tool_use_id).join() === 'toolu_e0,toolu_e1,toolu_e2,toolu_e3', res.map((r) => r.tool_use_id).join());
    check('every change is reported as approved', res.slice(1).every((r) => JSON.parse(r.content).approved === true && !r.is_error));
    const people = JSON.parse(res[0].content);
    check('find_people returns people with ids and companies', people.people && people.people.total >= 1 && people.people.items.every((p) => p.id && p.name), res[0].content.slice(0, 300));
    await page.waitForTimeout(300);
    const main = await page.locator('main').textContent();
    check('the approved field changes are on the item', main.includes('Mar 5, 2027') && main.includes('Low'));
    check('the approved comment is on the item under the person\'s name', main.includes('Pushed out at the owner meeting.'));
    await page.goto(`${BASE}/#/p/p_library/settings`);
    await page.waitForTimeout(300);
    check('the approved project details are saved', (await page.locator('main input').evaluateAll((els) => els.map((e) => e.value))).includes('City of Test Owner'));
    check('all three cards are records now', (await panel(page).locator('[data-assistant="change"][data-state="approved"]').count()) === 4);
  });

  // ── 5b. A waiting card follows the item as it changes underneath it ──
  await scenario('live card', async () => {
    await newChat(page);
    mock.requests.length = 0;
    await page.goto(`${BASE}/#/p/p_library/rfis/${rfiId}`);
    await page.waitForTimeout(250);
    mock.queue.push({ blocks: [use('toolu_l1', 'update_item', { tool: 'rfis', id: rfiId, fields: { status: 'Closed' } })], stop_reason: 'tool_use' });
    await ask(page, 'Close this RFI');
    await cards(page).first().waitFor();
    const card = cards(page).first();
    const read = async () => (await card.textContent()).replace(/\s+/g, ' ');
    check('the card starts from the item as it is', /Status\s*Now\s*Open\s*New\s*Closed/.test(await read()), await read());
    await page.locator('select[aria-label="Change status"]').selectOption('Answered');
    check('the waiting card shows the item as it is at this moment, not as it was', await until(async () => /Status\s*Now\s*Answered\s*New\s*Closed/.test(await read())), await read());
    // Let the app finish saving that change before the next one, as a person would.
    await sleep(400);
    await page.locator('select[aria-label="Change status"]').selectOption('Closed');
    check('a change that is no longer possible says so and cannot be approved', (await until(async () => /can no longer be done as written/.test(await read()))) && (await card.getByRole('button', { name: 'Approve', exact: true }).count()) === 0, `${await read()} | page shows ${await page.locator('select[aria-label="Change status"]').inputValue()}`);
    mock.queue.push(text('It is already closed.'));
    await card.getByRole('button', { name: 'OK' }).click();
    await settled(page, 2);
    const res = results(mock.requests[1])[0];
    check('the model is told the change could not be made, and why', res.is_error === true && /could NOT be made/.test(res.content) && /Nothing to change/.test(res.content), res.content);
    check('the card records that it was not done', (await card.getAttribute('data-state')) === 'failed' && /Not done\./.test(await read()), await read());
    await page.locator('select[aria-label="Change status"]').selectOption('Open');
    await page.waitForTimeout(200);
  });

  // ── 5c. A teammate in another tab changes, then deletes, the item a card is waiting on ──
  await scenario('teammate edits', async () => {
    await newChat(page);
    mock.requests.length = 0;
    await page.goto(`${BASE}/#/p/p_library/rfis`);
    await page.waitForTimeout(250);
    mock.queue.push({ blocks: [use('toolu_t1', 'create_item', { project: 'p_library', tool: 'rfis', fields: { subject: 'Teammate test RFI', question: 'Which hinge?', assigneeId: 'ct_arch' } })], stop_reason: 'tool_use' });
    mock.queue.push(text('Created.'));
    await ask(page, 'Create an RFI about hinges');
    await cards(page).first().waitFor();
    await cards(page).first().getByRole('button', { name: 'Approve', exact: true }).click();
    await settled(page, 2);
    const tid = JSON.parse(results(mock.requests[1])[0].content).created.id;
    mock.queue.push({ blocks: [use('toolu_t2', 'update_item', { tool: 'rfis', id: tid, fields: { status: 'Closed' } })], stop_reason: 'tool_use' });
    await ask(page, 'Close the hinge RFI');
    await until(async () => (await cards(page).count()) === 2);
    const card = cards(page).last();
    const read = async () => (await card.textContent()).replace(/\s+/g, ' ');
    check('the card starts from the item as it is', /Status\s*Now\s*Open\s*New\s*Closed/.test(await read()), await read());

    // The teammate: another tab, signed in on its own, editing through the app's normal screens.
    const other = await context.newPage();
    watch(other);
    await other.goto(BASE);
    await other.waitForTimeout(300);
    await signIn(other, 'admin@example.com', 'password123');
    await other.goto(`${BASE}/#/p/p_library/rfis/${tid}`);
    await other.locator('select[aria-label="Change status"]').waitFor();
    await other.locator('select[aria-label="Change status"]').selectOption('Answered');
    check("a teammate's change reaches this tab's page", await until(async () => (await page.locator('main').textContent()).includes('Teammate test RFI') && /Answered/.test(await page.locator('main tr', { hasText: 'Teammate test RFI' }).first().textContent())));
    check("the waiting card shows a teammate's change as soon as it arrives", await until(async () => /Status\s*Now\s*Answered\s*New\s*Closed/.test(await read()), 4000), await read());
    await other.getByRole('button', { name: /^Delete / }).click();
    await other.getByRole('button', { name: 'Yes, delete' }).click();
    check("the item is gone from this tab's page", await until(async () => !(await page.locator('main').textContent()).includes('Teammate test RFI')));
    check('once the item is deleted the card says so and cannot be approved', (await until(async () => /has been deleted since this was proposed/.test(await read()), 4000)) && (await card.getByRole('button', { name: 'Approve', exact: true }).count()) === 0 && !/Now/.test(await read()), await read());
    await shot(page, 'desktop-light-card-deleted');
    await other.close();
    mock.queue.push(text('That RFI was deleted.'));
    await card.getByRole('button', { name: 'OK' }).click();
    await settled(page, 4);
    const res = results(mock.requests[3])[0];
    check('the model is told a deleted item could not be changed', res.tool_use_id === 'toolu_t2' && res.is_error === true && /could NOT be made/.test(res.content), res.content);
  });

  // ── 6. Input the tools must refuse ──
  await scenario('invalid input', async () => {
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push({
      blocks: [
        use('toolu_f1', 'search_items', { tool: 'rfis', limit: 'ten', colour: 'red' }),
        use('toolu_f2', 'update_item', { tool: 'rfis', id: rfiId, fields: { status: 'Bogus', dueDate: '2027-02-31', nosuchfield: 1, dateClosed: '2027-01-01', assigneeId: 'Nobody Atall' } }),
        use('toolu_f3', 'delete_item', { tool: 'rfis', id: rfiId }),
        use('toolu_f4', 'create_item', { project: 'p_library', tool: 'rfis', fields: { subject: 'No question given' } }),
        use('toolu_f5', 'create_item', { project: 'p_library', tool: 'photos', fields: { caption: 'x' } }),
        use('toolu_f6', 'get_item', { tool: 'rfis', id: 'r_does_not_exist' }),
        use('toolu_f7', 'update_item', { tool: 'rfis', id: rfiId, fields: { priority: 'Low' } }),
        use('toolu_f8', 'update_item', { tool: 'schedule', id: 'x', fields: {} }),
      ],
      stop_reason: 'tool_use',
    });
    mock.queue.push(text('I could not do that as asked.'));
    await ask(page, 'Do some impossible things');
    await settled(page, 2);
    const res = results(mock.requests[1]);
    check('every bad call gets an error result, all in one message', res.length === 8 && res.every((r) => r.is_error === true), res.map((r) => `${r.tool_use_id}:${r.is_error}`).join());
    check('input of the wrong shape is refused with the reason', /not valid/.test(res[0].content) && /limit/.test(res[0].content) && /colour/.test(res[0].content), res[0].content);
    check('a change is checked against the tool definition: choice, real date, field exists, read-only, person exists', /not one of the choices for Status.*Draft, Open, Answered, Closed/.test(res[1].content) && /real date/.test(res[1].content) && /"nosuchfield" is not a field/.test(res[1].content) && /Date closed is filled in by the app/.test(res[1].content) && /Nobody in the directory matches/.test(res[1].content), res[1].content);
    check('a tool that does not exist is refused', /no tool called "delete_item"/.test(res[2].content), res[2].content);
    check('a new item missing required fields is refused', /Question \(question\) and Assigned to \(assigneeId\) are required/.test(res[3].content), res[3].content);
    check('items that need an uploaded file cannot be created', /uploaded file/.test(res[4].content), res[4].content);
    check('an item that does not exist is reported', /There is no RFI with id/.test(res[5].content), res[5].content);
    check('a change that changes nothing is reported instead of shown', /Nothing to change/.test(res[6].content), res[6].content);
    check('an invalid proposal never becomes a card', (await cards(page).count()) === 0);
    const lines = await panel(page).locator('[data-assistant="activity"]').allTextContents();
    check('a failed look-up is shown quietly and says it could not, not that nothing was found', lines.includes('Could not find that RFI') && !lines.some((t) => /found nothing|r_does_not_exist/.test(t)), lines.join(' | '));

    // Activity lines: a name that matches two projects, one that matches none, and a search that finds nothing
    mock.requests.length = 0;
    mock.queue.push({
      blocks: [
        use('toolu_f9', 'get_project', { project: 're' }),
        use('toolu_f10', 'get_project', { project: 'p_no_such_project' }),
        use('toolu_f11', 'search_items', { project: 'p_library', tool: 'rfis', text: 'zebra crossing unicorn' }),
        use('toolu_f12', 'search_items', { project: 'p_no_such_project', tool: 'rfis' }),
      ],
      stop_reason: 'tool_use',
    });
    mock.queue.push(text('Which project do you mean?'));
    await ask(page, 'How is re doing?');
    await settled(page, 2);
    const more = (await panel(page).locator('[data-assistant="activity"]').allTextContents()).slice(-4);
    const res2 = results(mock.requests[1]);
    check('the model is told when a name matches more than one project', res2[0].is_error === true && /More than one project matches/.test(res2[0].content), res2[0].content);
    check('a name that matches two projects says so in the activity line', more[0] === 'Could not look up that project: more than one matched', more[0]);
    check('a project that cannot be found is never printed as typed', more[1] === 'Could not look up that project' && !more.join(' ').includes('p_no_such_project'), more.join(' | '));
    check('a search that matches nothing says it found none', /^Looked up RFIs mentioning "zebra crossing unicorn" on \S+ and found none$/.test(more[2]), more[2]);
    check('a search on a project that cannot be found does not claim to search everywhere', more[3] === 'Could not look up RFIs on that project', more[3]);
    await shot(page, 'desktop-light-activity');
  });

  // ── 6b. The budget: each row once, a limit that bounds it, the company cost codes, long invoice lists ──
  await scenario('budget', async () => {
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push({
      blocks: [
        use('toolu_g1', 'get_budget', { project: 'p_library' }),
        use('toolu_g2', 'get_budget', { project: 'p_library', limit: 2 }),
        use('toolu_g2b', 'get_budget', { project: 'p_library', limit: 2, offset: 2 }),
        use('toolu_g3', 'create_item', { project: 'p_library', tool: 'budget', fields: { costCode: 'Drywall', originalBudget: 1000 } }),
      ],
      stop_reason: 'tool_use',
    });
    mock.queue.push(text('Left as it is.'));
    await ask(page, 'How is the budget, and add 1000 for drywall');
    await cards(page).first().waitFor();
    const card = cards(page).first();
    const cardText = (await card.textContent()).replace(/\s+/g, ' ');
    check('a trade name becomes the company cost code already on the budget', cardText.includes('9250-01 Drywall / Taping'), cardText);
    await card.getByRole('button', { name: /^Don.t do it$/ }).click();
    await settled(page, 2);
    const res = results(mock.requests[1]);
    const all = JSON.parse(res[0].content);
    const two = JSON.parse(res[1].content);
    const next = JSON.parse(res[2].content);
    const codesInGroups = all.groups.flatMap((g) => g.codes);
    check('get_budget sends each cost-code row once: sections list their codes, not the rows again', all.rows.length === all.rows_total && all.groups.every((g) => !g.rows && g.totals) && codesInGroups.length === all.rows_total && new Set(all.rows.map((r) => r.code)).size === all.rows.length, res[0].content.slice(0, 300));
    check('get_budget limit and offset bound what is sent', two.rows.length === 2 && two.rows_more === true && two.rows[0].code === all.rows[0].code && next.rows[0].code === all.rows[2].code && res[1].content.length < res[0].content.length / 3, `${res[1].content.length} vs ${res[0].content.length}`);

    // A budget line with more invoices than one look-up shows
    mock.requests.length = 0;
    const lineId = all.rows.find((r) => r.code === '9250-01 Drywall / Taping').lineIds[0];
    const many = Array.from({ length: 120 }, (_, i) => ({ date: '2026-11-01', invoiceNo: `E2E-${i + 1}`, amount: 10 }));
    mock.queue.push({ blocks: [use('toolu_g4', 'update_item', { tool: 'budget', id: lineId, fields: { invoices: many } })], stop_reason: 'tool_use' });
    mock.queue.push({
      blocks: [use('toolu_g5', 'get_item', { tool: 'budget', id: lineId }), use('toolu_g6', 'get_item', { tool: 'budget', id: lineId, table_offset: 100 }), use('toolu_g7', 'get_budget', { project: 'p_library' })],
      stop_reason: 'tool_use',
    });
    mock.queue.push(text('There are 120 invoices.'));
    await ask(page, 'Log these 120 invoices on drywall');
    await cards(page).nth(1).waitFor();
    await cards(page).nth(1).getByRole('button', { name: 'Approve', exact: true }).click();
    await settled(page, 3);
    const res2 = results(mock.requests[2]);
    const invoices = (r) => JSON.parse(r.content).fields.find((f) => f.key === 'invoices');
    const first = invoices(res2[0]);
    const rest = invoices(res2[1]);
    check('get_item says when a list is longer than it shows, and where the rest starts', first.row_count === 120 && first.rows.length === 100 && first.next_table_offset === 100 && /replaces every row/.test(first.note), JSON.stringify({ ...first, rows: first.rows.length }));
    check('get_item with table_offset reads the rest of the list', rest.rows.length === 20 && rest.rows[0].invoiceNo === 'E2E-101' && rest.rows[19].invoiceNo === 'E2E-120' && rest.next_table_offset === undefined, JSON.stringify({ ...rest, rows: rest.rows.length }));
    const row = JSON.parse(res2[2].content).rows.find((r) => r.code === '9250-01 Drywall / Taping');
    check('a budget row in get_budget lists its latest invoices and says how many there are', row.invoices.length === 10 && row.invoices_total === 120 && row.invoices[9].invoiceNo === 'E2E-120', JSON.stringify({ n: row.invoices.length, total: row.invoices_total }));
  });

  // ── 7. Typing while a card waits counts as declining it ──
  await scenario('typed instead', async () => {
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push({ blocks: [use('toolu_g1', 'add_comment', { tool: 'rfis', id: rfiId, text: 'This comment should never be posted.' })], stop_reason: 'tool_use' });
    mock.queue.push(text('No problem, I did not post it.'));
    await ask(page, 'Add a comment');
    await cards(page).first().waitFor();
    await ask(page, 'Actually, never mind');
    await settled(page, 2);
    const content = lastUser(mock.requests[1]).content;
    check('the waiting change is reported as declined, together with the new message, in one user message', mock.requests[1].body.messages.length === 3 && content.length === 3 && content[0].type === 'tool_result' && content[0].tool_use_id === 'toolu_g1' && /NOT made/.test(content[0].content) && content[1].text.startsWith('<context>') && content[2].text === 'Actually, never mind', JSON.stringify(content).slice(0, 300));
    check('the card is marked declined', (await cards(page).first().getAttribute('data-state')) === 'declined');
    check('the comment was not posted', !(await page.evaluate(() => localStorage.getItem('fake-supabase-db') || '')).includes('This comment should never be posted.'));
  });

  // ── 8. Every way an answer can end ──
  await scenario('stop reasons', async () => {
    await newChat(page);
    mock.requests.length = 0;
    // max_tokens in the middle of text
    mock.queue.push(text('This is a long answer that gets cut', { stop_reason: 'max_tokens' }));
    await ask(page, 'Tell me everything');
    await settled(page, 1);
    check('a cut-off answer keeps what was said and says it was cut short', (await answers(page).last().textContent()).includes('This is a long answer that gets cut') && (await notices(page).last().textContent()).includes('cut short'));
    mock.queue.push(text(' short, and now it is finished.'));
    await panel(page).getByRole('button', { name: 'Continue the answer' }).click();
    await settled(page, 2);
    let m = mock.requests[1].body.messages;
    check('continuing sends the cut-off reply back as it came, then asks to carry on', m.length === 3 && m[1].role === 'assistant' && m[1].content[0].text === 'This is a long answer that gets cut' && m[2].content[m[2].content.length - 1].text === 'Please carry on from where you stopped.', JSON.stringify(m).slice(0, 300));

    // max_tokens in the middle of a tool call
    mock.requests.length = 0;
    mock.queue.push({ blocks: [{ type: 'text', text: 'Posting that now.' }, { type: 'tool_use', id: 'toolu_h1', name: 'add_comment', rawJson: `{"tool":"rfis","id":"${rfiId}","text":"Cut off mid` }], stop_reason: 'max_tokens' });
    await ask(page, 'Post a long comment');
    await settled(page, 1);
    check('a tool call from a cut-off reply is never run or shown for approval', (await cards(page).count()) === 0 && (await notices(page).last().textContent()).includes('cut short'));
    mock.queue.push(text('Sorry about that.'));
    await ask(page, 'What happened?');
    await settled(page, 2);
    m = mock.requests[1].body.messages;
    const cut = m[m.length - 1].content;
    check('the cut-off call is answered with an error so the conversation stays valid', m[m.length - 2].role === 'assistant' && m[m.length - 2].content[1].type === 'tool_use' && cut[0].type === 'tool_result' && cut[0].tool_use_id === 'toolu_h1' && cut[0].is_error === true && /cut off/.test(cut[0].content) && cut[cut.length - 1].text === 'What happened?', JSON.stringify(cut).slice(0, 300));

    // refusal
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push(text('Fine so far.'));
    await ask(page, 'First question');
    await settled(page, 1);
    mock.queue.push({ blocks: [{ type: 'text', text: 'Partial words that must be dropped' }], stop_reason: 'refusal', stop_details: { type: 'refusal', category: null, explanation: null } });
    await ask(page, 'A question that gets refused');
    await settled(page, 2);
    const note = await notices(page).last().textContent();
    check('a refusal says so in plain words and offers a way on', note.includes("I can't help with that request.") && note.includes('ask something else') && (await panel(page).getByRole('button', { name: 'Start a new chat' }).isVisible()), note);
    check('words streamed before a refusal are discarded', !(await panel(page).textContent()).includes('Partial words that must be dropped'));
    mock.queue.push(text('Here you go.'));
    await ask(page, 'A different question');
    await settled(page, 3);
    m = mock.requests[2].body.messages;
    check('the refused request is left out of the conversation that follows', m.length === 3 && m[0].content[1].text === 'First question' && m[1].content[0].text === 'Fine so far.' && m[2].content[m[2].content.length - 1].text === 'A different question' && !JSON.stringify(m).includes('gets refused'), JSON.stringify(m).slice(0, 400));

    // pause_turn
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push({ blocks: [{ type: 'text', text: 'Still working on it.' }], stop_reason: 'pause_turn' });
    mock.queue.push(text('And here is the rest.'));
    await ask(page, 'A long job');
    await settled(page, 2);
    m = mock.requests[1].body.messages;
    check('a paused turn is sent back as it is so the model can carry on', m.length === 2 && m[1].role === 'assistant' && m[1].content[0].text === 'Still working on it.' && (await answers(page).last().textContent()).includes('And here is the rest.'));

    // A server-side fallback part-way through a reply that had begun a change: the declined
    // model's thinking and tool call are not run and not sent back; the fallback block stays put.
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push({
      blocks: [
        { type: 'thinking', thinking: '', signature: 'SIG_PRE' },
        { type: 'text', text: 'Let me ' },
        use('t_pre', 'update_item', { tool: 'rfis', id: rfiId, fields: { priority: 'Low' } }),
        fallback(),
        { type: 'thinking', thinking: '', signature: 'SIG_POST' },
        { type: 'text', text: 'I can tell you about that RFI instead.' },
      ],
      stop_reason: 'end_turn',
    });
    await ask(page, 'Lower the priority on this RFI');
    await settled(page, 1);
    check('a tool call from before a fallback is never shown for approval', (await cards(page).count()) === 0 && mock.requests.length === 1, `${await cards(page).count()} cards, ${mock.requests.length} requests`);
    check('the answer from after the fallback is shown', (await answers(page).last().textContent()).includes('I can tell you about that RFI instead.'));
    mock.queue.push(text('Sure.'));
    await ask(page, 'Thanks');
    await settled(page, 2);
    m = mock.requests[1].body.messages;
    check('a reply with a fallback goes back without the declined model\'s thinking and tool call, with the fallback block where it was', m.length === 3 && JSON.stringify(m[1].content.map((b) => b.type)) === JSON.stringify(['text', 'fallback', 'thinking', 'text']) && m[1].content[2].signature === 'SIG_POST' && m[1].content[1].to.model === 'claude-opus-5' && m[2].content.every((b) => b.type !== 'tool_result'), JSON.stringify(m.slice(1)).slice(0, 400));

    // The same, when the reply after the fallback asks for a look-up of its own
    mock.requests.length = 0;
    mock.queue.push({
      blocks: [{ type: 'thinking', thinking: '', signature: 'SIG_PRE2' }, use('t_pre2', 'list_projects', {}), fallback(), { type: 'thinking', thinking: '', signature: 'SIG_POST2' }, use('t_post2', 'find_people', { text: 'architect' })],
      stop_reason: 'tool_use',
    });
    mock.queue.push(text('Found them.'));
    await ask(page, 'Who is the architect?');
    await settled(page, 2);
    m = mock.requests[1].body.messages;
    const lines = (await panel(page).locator('[data-assistant="activity"]').allTextContents());
    check('only the look-up from after the fallback runs, and only it gets a result', results(mock.requests[1]).length === 1 && results(mock.requests[1])[0].tool_use_id === 't_post2' && !lines.includes('Looked at the list of projects') && JSON.stringify(m[m.length - 2].content.map((b) => b.type)) === JSON.stringify(['fallback', 'thinking', 'tool_use']), JSON.stringify(m.slice(-2)).slice(0, 400));

    // A reply that ends with a tool call but does not stop to wait for it: not run, answered as not run
    mock.requests.length = 0;
    mock.queue.push({ blocks: [{ type: 'text', text: 'Here is a summary.' }, use('t_odd', 'list_projects', {})], stop_reason: 'end_turn' });
    await ask(page, 'Summarize');
    await settled(page, 1);
    mock.queue.push(text('Anything else?'));
    await ask(page, 'Good');
    await settled(page, 2);
    m = mock.requests[1].body.messages;
    const tail = m[m.length - 1].content;
    check('a tool call in a finished reply is not run, and is answered so the conversation stays valid', mock.requests.length === 2 && tail[0].type === 'tool_result' && tail[0].tool_use_id === 't_odd' && tail[0].is_error === true && /not run/.test(tail[0].content) && tail[tail.length - 1].text === 'Good', JSON.stringify(tail).slice(0, 300));

    // a long conversation: warned first, from the API's own token counts
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push(text('Short answer.', { usage: { input_tokens: 2000, cache_read_input_tokens: 230000, cache_creation_input_tokens: 4000, output_tokens: 50 } }));
    await ask(page, 'Question in a long chat');
    await settled(page, 1);
    check('a long conversation gets a warning before it is a problem', (await notices(page).last().textContent()).includes('getting long') && (await box(page).isVisible()));
    mock.queue.push(text('Another.', { usage: { input_tokens: 2000, cache_read_input_tokens: 910000, cache_creation_input_tokens: 0, output_tokens: 50 } }));
    await ask(page, 'One more');
    await settled(page, 2);
    check('a very long conversation offers a new chat instead of failing', (await notices(page).last().textContent()).includes('Start a new chat') && (await panel(page).getByText('This chat is full. Start a new chat to carry on.').isVisible()) && (await box(page).count()) === 0);

    // the model's own limit
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push(text('I ran out of room', { stop_reason: 'model_context_window_exceeded' }));
    await ask(page, 'Too much');
    await settled(page, 1);
    check('running out of room is explained and a new chat offered', (await notices(page).last().textContent()).includes('too long for me to keep track of') && (await box(page).count()) === 0);
    await panel(page).getByRole('button', { name: 'Start a new chat' }).click();
    await sleep(100);
    check('"New chat" clears the conversation', (await answers(page).count()) === 0 && (await box(page).isVisible()) && (await page.evaluate(() => sessionStorage.getItem('groundwork:assistant:chat:admin@example.com'))) === null);

    // an empty reply
    mock.requests.length = 0;
    mock.queue.push({ blocks: [], stop_reason: 'end_turn' });
    await ask(page, 'Say nothing');
    await settled(page, 1);
    check('an empty reply is reported with a way to try again', (await problems(page).last().textContent()).includes('No answer came back') && (await panel(page).getByRole('button', { name: 'Try again' }).isVisible()));
  });

  // ── 9. Every error the relay or the AI service can send ──
  await scenario('errors (admin)', async () => {
    expectingFailures = true;
    const cases = [
      ['not signed in', relayError(401, 'authentication_error', 'Sign in to use the assistant.', 'not_signed_in'), /sign-in has expired.*Sign out and back in/, ['Try again', 'Sign out']],
      ['not on the team', relayError(403, 'permission_error', 'You are not on this team.', 'not_on_team'), /not on this team yet.*Ask a team admin to add you/, []],
      ['daily limit', relayError(429, 'rate_limit_error', 'You have used your requests for today.', 'daily_limit', { limit: 300, used: 300 }), /^You have used all 300 of your assistant requests for today\. Each look-up the assistant makes counts as one\. It resets tomorrow\. You can raise each person's daily limit on the Team page\.$/, ['Open the Team page']],
      ['not set up', relayError(503, 'api_error', 'The assistant is not set up.', 'not_set_up'), /not set up yet.*setup steps are on the Team page/, ['Open the Team page']],
      ['function not deployed (plain 404)', { error: { status: 404, body: { code: 'NOT_FOUND', message: 'Requested function was not found' } } }, /not set up yet.*setup steps are on the Team page/, ['Open the Team page']],
      ['AI key rejected', relayError(502, 'api_error', 'The AI key was not accepted.', 'key_rejected'), /did not accept the team's AI key.*Check the key on the Team page/, ['Open the Team page', 'Try again']],
      ['bad request', relayError(400, 'invalid_request_error', 'That model is not allowed.', 'bad_request'), /could not send that\. That model is not allowed\./, ['Try again']],
      ['too large', relayError(413, 'invalid_request_error', 'The request is too large.', 'bad_request'), /grown too long.*Start a new chat/, ['Start a new chat']],
      ['out of credit', { error: { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } }, headers: { 'x-should-retry': 'false' } } }, /out of credit.*Add credit/, ['Try again']],
      ['rate limited', { error: { status: 429, body: { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited.' } }, headers: { 'x-should-retry': 'false' } } }, /handling a lot of requests.*Wait a minute/, ['Try again']],
      ['overloaded', { error: { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, headers: { 'x-should-retry': 'false' } } }, /busy right now.*Try again in a moment/, ['Try again']],
      ['overloaded part-way through an answer', { sse: toSse(events(text('Half an answer that')).slice(0, 3)) + `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}\n\n` }, /busy right now.*Try again in a moment/, ['Try again']],
    ];
    for (const [name, reply, expected, buttons] of cases) {
      await newChat(page);
      mock.requests.length = 0;
      mock.queue.push(reply);
      await ask(page, `Question for: ${name}`);
      await settled(page, 1);
      await problems(page).last().waitFor({ timeout: 8000 }).catch(() => {});
      const said = (await problems(page).count()) ? (await problems(page).last().locator('p').first().textContent()).trim() : '';
      check(`error "${name}" is explained in plain words with a next step`, expected.test(said), said);
      check(`error "${name}" shows no code, status or raw error`, said.length > 0 && !/\b(4\d\d|5\d\d)\b|Error:|\{|\}|undefined|null|relay|invalid_request/.test(said), said);
      const shown = await problems(page).last().getByRole('button').allTextContents().catch(() => []);
      check(`error "${name}" offers the right next step`, buttons.every((b) => shown.includes(b)) && shown.length === buttons.length + (name === 'bad request' ? 1 : 0), shown.join(','));
      check(`error "${name}" is not retried behind the person's back`, mock.requests.length === 1, mock.requests.length);
    }
    check('half an answer that failed is taken off the screen', !(await panel(page).textContent()).includes('Half an answer'));
    await shot(page, 'desktop-light-error');

    // offline: the connection itself fails (the SDK tries three times, then gives up), and Supabase does not answer either
    await newChat(page);
    mock.requests.length = 0;
    await page.evaluate(() => localStorage.setItem('fake-supabase-offline', '1'));
    mock.queue.push({ abort: true }, { abort: true }, { abort: true });
    await ask(page, 'Question with no connection');
    await until(() => mock.requests.length >= 3, 20000);
    await problems(page).last().waitFor({ timeout: 15000 });
    check('a failed connection is explained with a next step', /could not be reached\. Check your connection and try again\./.test(await problems(page).last().textContent()), await problems(page).last().textContent());
    await context.setOffline(true);
    mock.queue.push({ abort: true }, { abort: true }, { abort: true });
    await panel(page).getByRole('button', { name: 'Try again' }).click();
    await sleep(300);
    await until(async () => /offline/.test((await problems(page).last().textContent().catch(() => '')) || ''), 20000);
    check('being offline is named as such', /You are offline.*Check your connection and try again/.test(await problems(page).last().textContent()), await problems(page).last().textContent());
    await context.setOffline(false);
    await page.evaluate(() => localStorage.removeItem('fake-supabase-offline'));

    // The relay gives the browser nothing while Supabase answers: the function is missing or closed off, not the connection.
    mock.requests.length = 0;
    mock.queue.push({ abort: true }, { abort: true }, { abort: true });
    await panel(page).getByRole('button', { name: 'Try again' }).click();
    await until(async () => /not answering/.test((await problems(page).last().textContent().catch(() => '')) || ''), 20000);
    check('a function that gives nothing back while Supabase answers is called a setup problem, not the connection', /^The assistant is not answering\. It may not be set up yet\. Press Check connection on the Team page to see what to do\./.test(await problems(page).last().textContent()), await problems(page).last().textContent());

    // Retry after an error, with one click
    mock.requests.length = 0;
    mock.queue.push(text('Back online, here is your answer.'));
    await panel(page).getByRole('button', { name: 'Try again' }).click();
    await settled(page, 1);
    const m = mock.requests[0].body.messages;
    check('one click retries the same question', m.length === 1 && m[0].content[m[0].content.length - 1].text === 'Question with no connection' && (await answers(page).last().textContent()).includes('Back online'));
    check('the error goes away once the retry works', (await problems(page).count()) === 0);
    check('a setup notice from an earlier failure goes away once an answer arrives', (await panel(page).locator('[data-assistant="banner"]').count()) === 0);
    check('the question is not duplicated by a retry', (await panel(page).locator('[data-assistant="user"]').count()) === 1);
    expectingFailures = false;
  });

  // ── 10. Timing, against a server that really streams ──
  await scenario('timing', async () => {
    await newChat(page);
    await page.evaluate((url) => localStorage.setItem('groundwork:test:assistant-endpoint', url), SLOW);
    slow.requests.length = 0;
    const long = 'The quick brown fox jumps over the lazy dog. '.repeat(12).trim();
    slow.queue.push({ blocks: [{ type: 'text', text: long, size: 12 }], delay: 40 });
    await ask(page, 'Stream me something slowly');
    const seen = [];
    let stopOffered = false;
    let live = '';
    for (let i = 0; i < 40; i++) {
      await sleep(50);
      seen.push(((await answers(page).last().textContent().catch(() => '')) || '').length);
      if (i === 6) {
        stopOffered = await panel(page).getByRole('button', { name: 'Stop' }).isVisible();
        live = await panel(page).locator('[aria-live="polite"]').textContent();
      }
    }
    const distinct = new Set(seen.filter((n) => n > 0 && n < long.length)).size;
    check('text is shown as it arrives, a little at a time', distinct >= 5, seen.join(','));
    check('a Stop button is offered while the answer arrives', stopOffered);
    check('the answer is not read out word by word while it arrives', !live.includes('quick brown fox'), live);
    await settled(page, 1, slow.requests);
    check('the whole answer is there at the end', (await answers(page).last().textContent()).replace('Assistant: ', '') === long);

    // Stop mid-answer, then another question
    slow.queue.push({ blocks: [{ type: 'text', text: long, size: 10 }], delay: 60 });
    await ask(page, 'Stream again');
    await until(async () => ((await answers(page).nth(1).textContent().catch(() => '')) || '').length > 60);
    await panel(page).getByRole('button', { name: 'Stop' }).click();
    await panel(page).getByRole('button', { name: 'Send' }).waitFor();
    const kept = (await answers(page).nth(1).textContent()).replace('Assistant: ', '').replace('Stopped here.', '');
    check('Stop keeps what had been said', kept.length > 30 && kept.length < long.length && long.startsWith(kept.trim()) && (await answers(page).nth(1).textContent()).includes('Stopped here.'), kept);
    await sleep(700);
    const after = (await answers(page).nth(1).textContent()).replace('Assistant: ', '').replace('Stopped here.', '');
    check('nothing more arrives after Stop', after === kept);
    slow.queue.push({ blocks: [{ type: 'text', text: 'A fresh answer after stopping.' }], delay: 5 });
    await ask(page, 'A question after stopping');
    await settled(page, 3, slow.requests);
    let m = slow.requests[2].body.messages;
    check('after Stop the conversation is still valid: the kept words are the assistant turn, with no half-made call', m.length === 5 && m[3].role === 'assistant' && m[3].content.length === 1 && m[3].content[0].type === 'text' && m[3].content[0].text === kept.trimEnd(), JSON.stringify(m[3]).slice(0, 200));
    check('the next question tells the model its last reply was stopped', m[4].content[0].text.includes('pressed Stop') && m[4].content[1].text === 'A question after stopping', m[4].content[0].text);
    check('the answer after Stop arrives normally', (await answers(page).last().textContent()).includes('A fresh answer after stopping.'));

    // Stop before any words have arrived
    slow.queue.push({ blocks: [{ type: 'thinking', thinking: '', signature: 'SIG_SLOW' }, { type: 'text', text: 'Never seen.' }], delay: 900 });
    await ask(page, 'Stop me before I answer');
    await until(() => slow.requests.length >= 4);
    await sleep(200);
    await panel(page).getByRole('button', { name: 'Stop' }).click();
    await panel(page).getByRole('button', { name: 'Send' }).waitFor();
    check('Stop before any answer says so', (await notices(page).last().textContent()).includes('Stopped before an answer arrived.'));
    slow.queue.push({ blocks: [{ type: 'text', text: 'Now answered.' }], delay: 5 });
    await ask(page, 'Second try');
    await settled(page, 5, slow.requests);
    m = slow.requests[4].body.messages;
    check('a question stopped before its answer joins the next one in a single user message', m.length === 7 && m[6].role === 'user' && m[5].role === 'assistant' && m[6].content.filter((b) => b.type === 'text').map((b) => b.text).includes('Stop me before I answer') && m[6].content[m[6].content.length - 1].text === 'Second try', JSON.stringify(m[6]).slice(0, 300));

    // "New chat" while an answer is still arriving
    slow.queue.push({ blocks: [{ type: 'text', text: long, size: 10 }], delay: 60 });
    await ask(page, 'Start an answer, then abandon it');
    await until(async () => ((await answers(page).last().textContent().catch(() => '')) || '').includes('quick brown fox jumps over the lazy dog. The'));
    await panel(page).getByRole('button', { name: 'New chat' }).click();
    await sleep(700);
    check('"New chat" while an answer is arriving leaves a clean, empty chat', (await answers(page).count()) === 0 && (await notices(page).count()) === 0 && (await problems(page).count()) === 0 && (await panel(page).getByText('Ask about your projects, or ask me to make a change for you.').isVisible()) && (await panel(page).getByRole('button', { name: 'Send' }).isVisible()));

    // A dropped connection: asked for again, without running finished look-ups twice
    expectingFailures = true;
    await newChat(page);
    slow.requests.length = 0;
    slow.queue.push({ blocks: [use('toolu_s1', 'list_projects', {})], stop_reason: 'tool_use', delay: 5 });
    slow.queue.push({ blocks: [{ type: 'text', text: 'This reply is lost when the line drops.', size: 8 }], delay: 30, dropAt: 5 });
    slow.queue.push({ blocks: [{ type: 'text', text: 'This one ends early.', size: 6 }], delay: 30, endAt: 4 });
    slow.queue.push({ blocks: [{ type: 'text', text: 'Third time lucky: you have four projects.' }], delay: 5 });
    await ask(page, 'How many projects do I have?');
    await settled(page, 4, slow.requests);
    check('a reply lost to a dropped connection is asked for again, up to twice', slow.requests.length === 4 && (await answers(page).last().textContent()).includes('Third time lucky'), slow.requests.length);
    check('the look-up that had finished is not run again', (await panel(page).locator('[data-assistant="activity"]').count()) === 1 && [1, 2, 3].every((i) => JSON.stringify(slow.requests[i].body.messages) === JSON.stringify(slow.requests[1].body.messages)) && slow.requests[1].body.messages.length === 3);
    check('the lost half-answers are not left on screen', !(await panel(page).textContent()).includes('lost when the line drops') && !(await panel(page).textContent()).includes('ends early'));

    // Dropped three times in a row: stop trying and say so
    await newChat(page);
    slow.requests.length = 0;
    for (let i = 0; i < 3; i++) slow.queue.push({ blocks: [{ type: 'text', text: 'Lost again and again.', size: 5 }], delay: 20, dropAt: 3 });
    await ask(page, 'Keep dropping');
    await settled(page, 3, slow.requests);
    await problems(page).last().waitFor({ timeout: 8000 });
    check('after two re-tries the failure is explained with a way to try again', slow.requests.length === 3 && /interrupted and could not be finished.*try again/i.test(await problems(page).last().textContent()), `${slow.requests.length} ${await problems(page).last().textContent().catch(() => '')}`);

    // A garbled tool call is also asked for again
    slow.requests.length = 0;
    slow.queue.push({ blocks: [{ type: 'tool_use', id: 'toolu_bad', name: 'list_projects', rawJson: '{"oops": }} not json' }], stop_reason: 'tool_use', delay: 5 });
    slow.queue.push({ blocks: [{ type: 'text', text: 'Recovered from the garbled call.' }], delay: 5 });
    await panel(page).getByRole('button', { name: 'Try again' }).click();
    await settled(page, 2, slow.requests);
    check('a tool call that arrives garbled is asked for again rather than run', slow.requests.length === 2 && JSON.stringify(slow.requests[1].body.messages) === JSON.stringify(slow.requests[0].body.messages) && (await answers(page).last().textContent()).includes('Recovered from the garbled call.') && (await panel(page).locator('[data-assistant="activity"]').count()) === 0, slow.requests.length);
    expectingFailures = false;

    // Haiku has no server-side fallback: the fields must be absent
    await newChat(page);
    slow.requests.length = 0;
    await page.evaluate(() => localStorage.setItem('groundwork:test:ai-settings', JSON.stringify({ model: 'claude-haiku-5-5' })));
    slow.queue.push({ blocks: [{ type: 'text', text: 'Haiku here.' }], delay: 5, model: 'claude-haiku-5-5' });
    await ask(page, 'Hello Haiku');
    await settled(page, 1, slow.requests);
    const h = slow.requests[0];
    check('Haiku is sent without the fallback fields', h.body.model === 'claude-haiku-5-5' && !('fallbacks' in h.body) && !('betas' in h.body) && !/server-side-fallback/.test(h.headers['anthropic-beta'] || ''), `${JSON.stringify(h.body.fallbacks)} ${h.headers['anthropic-beta']}`);
    check('Haiku still gets effort, caching and no thinking or sampling settings', h.body.output_config.effort === 'medium' && h.body.cache_control.type === 'ephemeral' && !['thinking', 'temperature', 'top_p', 'top_k', 'tool_choice'].some((k) => k in h.body));
    await page.evaluate(() => localStorage.setItem('groundwork:test:ai-settings', JSON.stringify({ model: 'claude-sonnet-5-5' })));
    slow.queue.push({ blocks: [{ type: 'text', text: 'Sonnet here.' }], delay: 5, model: 'claude-sonnet-5-5' });
    await ask(page, 'Hello Sonnet');
    await settled(page, 2, slow.requests);
    check('a model change on the Team page takes effect on the next question, with its fallback', slow.requests[1].body.model === 'claude-sonnet-5-5' && slow.requests[1].body.fallbacks === 'default' && /server-side-fallback-2026-07-01/.test(slow.requests[1].headers['anthropic-beta'] || ''));
    check('instructions and tools are byte-identical across conversations and models', slow.requests.every((r) => JSON.stringify(r.body.system) === firstSystem && JSON.stringify(r.body.tools) === firstTools) && firstSystem.length > 2000);
    check('the real server saw the sign-in token and publishable key', SIGNED_IN.test(h.headers.authorization) && h.headers.apikey === 'fake-anon-key');
    await page.evaluate(() => {
      localStorage.removeItem('groundwork:test:ai-settings');
      localStorage.removeItem('groundwork:test:assistant-endpoint');
    });
  });

  // ── 11. Reload keeps the conversation, including a change waiting for approval ──
  await scenario('reload', async () => {
    await newChat(page);
    mock.requests.length = 0;
    await page.goto(`${BASE}/#/p/p_library/rfis/${rfiId}`);
    mock.queue.push(text('An answer to remember.'));
    await ask(page, 'Remember this');
    await settled(page, 1);
    mock.queue.push({ blocks: [{ type: 'thinking', thinking: '', signature: 'SIG_BEFORE_RELOAD' }, use('toolu_r1', 'add_comment', { tool: 'rfis', id: rfiId, text: 'Approved after a reload.' })], stop_reason: 'tool_use' });
    await ask(page, 'Add a comment saying approved after a reload');
    await cards(page).first().waitFor();
    await sleep(600);
    await page.reload();
    await panel(page).waitFor({ timeout: 10000 });
    check('the panel reopens after a reload if it was open', await panel(page).isVisible());
    check('the conversation is still there after a reload', (await answers(page).first().textContent()).includes('An answer to remember.') && (await panel(page).locator('[data-assistant="user"]').count()) === 2);
    check('a change waiting for approval is still waiting after a reload', (await cards(page).first().getAttribute('data-state')) === 'pending' && mock.requests.length === 2);
    mock.queue.push(text('Posted.'));
    await cards(page).first().getByRole('button', { name: 'Approve', exact: true }).click();
    await settled(page, 3);
    const m = mock.requests[2].body.messages;
    check('approving after a reload carries on with the whole conversation intact', m.length === 5 && JSON.stringify(m[3].content[0]) === JSON.stringify({ type: 'thinking', thinking: '', signature: 'SIG_BEFORE_RELOAD' }) && m[4].content[0].tool_use_id === 'toolu_r1' && JSON.parse(m[4].content[0].content).approved === true && JSON.stringify(m.slice(0, 4)) === JSON.stringify(mock.requests[1].body.messages.concat([m[3]])), JSON.stringify(m[4]).slice(0, 200));
    check('the change approved after the reload is really made', await until(async () => (await page.locator('main').textContent()).includes('Approved after a reload.')));
    check('instructions and tools are unchanged after a reload', JSON.stringify(mock.requests[2].body.system) === firstSystem && JSON.stringify(mock.requests[2].body.tools) === firstTools);

    // Closing and reopening keeps it too, and the launcher shows there is a chat
    await panel(page).getByRole('button', { name: 'Close the assistant' }).click();
    check('closing the panel brings the launcher back with the focus on it', await until(() => page.evaluate(() => (document.activeElement && document.activeElement.getAttribute('aria-label')) || '').then((l) => l.startsWith('Open the assistant'))));
    check('the launcher says the chat is still there', (await launcher(page).getAttribute('aria-label')).includes('Your chat is still here'));
    check('the page gets its full width back when the panel closes', (await page.evaluate(() => document.body.style.paddingRight)) === '');
    await launcher(page).click();
    check('reopening shows the same conversation', (await answers(page).last().textContent()).includes('Posted.'));

    // An answer that keeps going while the panel is closed
    await page.evaluate((url) => localStorage.setItem('groundwork:test:assistant-endpoint', url), SLOW);
    slow.requests.length = 0;
    slow.queue.push({ blocks: [{ type: 'text', text: 'Finished while the panel was closed.', size: 4 }], delay: 60 });
    await ask(page, 'Answer while I look elsewhere');
    await until(() => slow.requests.length >= 1);
    await panel(page).getByRole('button', { name: 'Close the assistant' }).click();
    await sleep(1200);
    await launcher(page).click();
    check('an answer carries on while the panel is closed', await until(async () => ((await answers(page).last().textContent().catch(() => '')) || '').includes('Finished while the panel was closed.')));

    // A reload in the middle of an answer
    slow.requests.length = 0;
    slow.queue.push({ blocks: [{ type: 'text', text: 'Words that were arriving when the page was reloaded, and then a good many more words after that to keep it going.', size: 5 }], delay: 90 });
    await ask(page, 'Reload in the middle of this');
    await until(async () => ((await answers(page).last().textContent().catch(() => '')) || '').includes('Words that were arriving'));
    await sleep(700);
    await page.reload();
    await panel(page).waitFor({ timeout: 10000 });
    await sleep(300);
    const partial = await answers(page).last().textContent();
    check('an answer interrupted by a reload keeps what had arrived and is marked as stopped', partial.includes('Words that were') && !partial.includes('keep it going') && partial.includes('Stopped here.') && (await box(page).isVisible()), partial);
    slow.queue.push({ blocks: [{ type: 'text', text: 'Carrying on after the reload.' }], delay: 5 });
    await ask(page, 'Carry on');
    await settled(page, 2, slow.requests);
    const mm = slow.requests[1].body.messages;
    check('the conversation is still valid after an interrupted answer', mm[mm.length - 2].role === 'assistant' && mm[mm.length - 2].content.length === 1 && mm[mm.length - 2].content[0].type === 'text' && mm[mm.length - 1].content[0].text.includes('reloaded') && (await answers(page).last().textContent()).includes('Carrying on after the reload.'), JSON.stringify(mm.slice(-2)).slice(0, 300));
    await page.evaluate(() => localStorage.removeItem('groundwork:test:assistant-endpoint'));

    // Storage that refuses to save must not break the chat
    await page.evaluate(() => {
      const real = Storage.prototype.setItem;
      window.__realSetItem = real;
      Storage.prototype.setItem = function (k, v) {
        if (this === sessionStorage && String(k).startsWith('groundwork:assistant')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return real.call(this, k, v);
      };
    });
    mock.requests.length = 0;
    mock.queue.push(text('Still working without storage.'));
    await ask(page, 'Does chat work when storage is full?');
    await settled(page, 1);
    check('the chat still works when the browser will not save it', (await answers(page).last().textContent()).includes('Still working without storage.'));
    await page.evaluate(() => {
      Storage.prototype.setItem = window.__realSetItem;
    });
  });

  // ── 11b. A reload part-way through "Approve all" ──
  await scenario('reload during approve all', async () => {
    await newChat(page);
    mock.requests.length = 0;
    const titles = [1, 2, 3, 4].map((n) => `Race check item ${n}`);
    const inDb = () =>
      page.evaluate((list) => {
        const db = JSON.parse(localStorage.getItem('fake-supabase-db') || '{}');
        const rows = (db.tables && db.tables.records) || [];
        return list.map((t) => rows.filter((r) => JSON.stringify(r).includes(`"${t}"`)).length);
      }, titles);
    mock.queue.push({ blocks: titles.map((t, i) => use(`toolu_race${i}`, 'create_item', { project: 'p_library', tool: 'rfis', fields: { subject: t, question: 'Race?', assigneeId: 'ct_arch' } })), stop_reason: 'tool_use' });
    await ask(page, 'Create four RFIs');
    await until(async () => (await cards(page).count()) === 4);
    await panel(page).getByRole('button', { name: 'Approve all' }).click();
    await sleep(120);
    await page.reload();
    await panel(page).waitFor({ timeout: 10000 });
    await cards(page).first().waitFor();
    await sleep(400);
    const states = await cards(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-state')));
    const made = await inDb();
    check('after a reload part-way through "Approve all", the cards show what was really done', states.length === 4 && states.some((x) => x === 'approved') && states.some((x) => x === 'pending') && states.every((x, i) => (x === 'approved') === (made[i] === 1)), `cards ${states.join(',')} made ${made.join(',')}`);
    mock.queue.push(text('All four are created.'));
    const left = states.filter((x) => x === 'pending').length;
    if (left > 1) await panel(page).getByRole('button', { name: 'Approve all' }).click();
    else await cards(page).last().getByRole('button', { name: 'Approve', exact: true }).click();
    await settled(page, 2);
    check('approving the rest makes each item exactly once', JSON.stringify(await until(async () => ((await inDb()).every((n) => n >= 1) ? inDb() : null))) === JSON.stringify([1, 1, 1, 1]), JSON.stringify(await inDb()));
    const res = results(mock.requests[1]);
    check('all four results still go back together, each approved', res.length === 4 && res.every((r) => JSON.parse(r.content).approved === true), res.map((r) => r.content.slice(0, 40)).join(' | '));
  });

  // ── 12. Keyboard only ──
  await scenario('keyboard', async () => {
    await newChat(page);
    await page.keyboard.press('Escape');
    check('Esc closes the panel and returns the focus to the launcher', await until(async () => !(await panel(page).isVisible().catch(() => false)) && (await page.evaluate(() => (document.activeElement && document.activeElement.getAttribute('aria-label')) || '')).startsWith('Open the assistant')));
    await page.keyboard.press('Enter');
    await panel(page).waitFor();
    check('Enter on the launcher opens the panel with the text box focused', await until(() => box(page).evaluate((el) => el === document.activeElement)));
    mock.requests.length = 0;
    mock.queue.push({ blocks: [use('toolu_k1', 'add_comment', { tool: 'rfis', id: rfiId, text: 'Approved from the keyboard.' })], stop_reason: 'tool_use' });
    mock.queue.push(text('Posted from the keyboard.'));
    await page.keyboard.type('Line one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('line two');
    check('Shift+Enter makes a new line instead of sending', (await box(page).inputValue()) === 'Line one\nline two' && mock.requests.length === 0);
    const tall = (await box(page).boundingBox()).height;
    await page.keyboard.press('Enter');
    await cards(page).first().waitFor();
    check('Enter sends', mock.requests.length === 1 && lastUser(mock.requests[0]).content[1].text === 'Line one\nline two');
    check('the text box grows with its text and shrinks back', tall > (await box(page).boundingBox()).height + 10);
    // Walk backwards from the text box to the Approve button with the keyboard alone.
    let reached = false;
    for (let i = 0; i < 12 && !reached; i++) {
      await page.keyboard.press('Shift+Tab');
      reached = await page.evaluate(() => document.activeElement && document.activeElement.textContent.trim() === 'Approve');
    }
    check('the Approve button can be reached with the keyboard', reached);
    await page.keyboard.press('Enter');
    await settled(page, 2);
    check('a change can be approved with the keyboard', JSON.parse(results(mock.requests[1])[0].content).approved === true && (await cards(page).first().getAttribute('data-state')) === 'approved');
    const focused = await page.evaluate(() => (document.activeElement && document.activeElement.hasAttribute('data-outcome-for') ? document.activeElement.textContent.trim() : document.activeElement && document.activeElement.tagName));
    check('after approving from the keyboard the focus moves to the outcome on the card, not to the page', focused === 'Approved and done', focused);
    await page.keyboard.press('Escape');
    check('Esc closes the panel after approving from the keyboard', await until(async () => !(await panel(page).isVisible().catch(() => false))));
    await launcher(page).click();
    await panel(page).waitFor();
    await box(page).focus();
    await page.keyboard.press('Shift+Tab');
    const ring = await page.evaluate(() => {
      const el = document.activeElement;
      return { inPanel: !!el.closest('[role="dialog"]'), outline: getComputedStyle(el).outlineStyle, width: parseFloat(getComputedStyle(el).outlineWidth) };
    });
    check('a control reached with the keyboard shows a visible outline', ring.inPanel && ring.outline !== 'none' && ring.width >= 2, JSON.stringify(ring));

    // A notice's button goes away once pressed: the focus carries on in the text box, and Esc still closes.
    expectingFailures = true;
    mock.requests.length = 0;
    mock.queue.push({ error: { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, headers: { 'x-should-retry': 'false' } } });
    await ask(page, 'Are you busy?');
    await settled(page, 1);
    await problems(page).last().waitFor();
    mock.queue.push(text('Not busy now.'));
    await problems(page).last().getByRole('button', { name: 'Try again' }).focus();
    await page.keyboard.press('Enter');
    await settled(page, 2);
    check('after "Try again" from the keyboard the focus is in the text box', await box(page).evaluate((el) => el === document.activeElement));
    expectingFailures = false;
    await page.keyboard.press('Escape');
    check('Esc still closes the panel after a button was used and went away', await until(async () => !(await panel(page).isVisible().catch(() => false)) && (await page.evaluate(() => (document.activeElement && document.activeElement.getAttribute('aria-label')) || '')).startsWith('Open the assistant')));
  });

  // ── 13. Phone layout, then dark theme ──
  await scenario('phone and dark', async () => {
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/#/p/p_library/rfis`);
    await page.waitForTimeout(300);
    if (await panel(page).isVisible().catch(() => false)) await panel(page).getByRole('button', { name: 'Close the assistant' }).click();
    await launcher(page).waitFor();
    const b = await launcher(page).boundingBox();
    check('on a phone the launcher is an icon only, in the corner', b && b.width <= 52 && b.x + b.width <= 390 && b.x + b.width >= 390 - 20 && !(await launcher(page).getByText('Assistant').isVisible()), JSON.stringify(b));
    await shot(page, 'phone-light-launcher');
    await launcher(page).click();
    await panel(page).waitFor();
    const size = await panel(page).boundingBox();
    check('on a phone the panel is a full-screen sheet', size && size.x === 0 && size.y === 0 && size.width === 390 && size.height === 844, JSON.stringify(size));
    check('on a phone the sheet is modal and the page behind does not scroll', (await panel(page).getAttribute('aria-modal')) === 'true' && (await page.evaluate(() => document.body.style.overflow)) === 'hidden');
    const tb = await box(page).boundingBox();
    check('the text box is on screen and large enough not to make the phone zoom', tb && tb.y + tb.height <= 844 && (await box(page).evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16, JSON.stringify(tb));
    check('nothing in the sheet is wider than the phone', (await panel(page).evaluate((el) => el.scrollWidth)) <= 390);
    await shot(page, 'phone-light-conversation');
    await newChat(page);
    await shot(page, 'phone-light-empty');
    mock.requests.length = 0;
    mock.queue.push({ blocks: [{ type: 'text', text: 'I can change that for you.' }, use('toolu_p1', 'update_item', { tool: 'rfis', id: rfiId, fields: { priority: 'High', suggestedAnswer: 'Use the detail on S-501 and confirm the pocket depth with the steel fabricator before the pour.' } })], stop_reason: 'tool_use' });
    mock.queue.push(text('Done. See [the RFI](/p/p_library/rfis/' + rfiId + ').\n\n| Field | Value |\n| --- | --- |\n| Priority | High |\n| Due | March 5 |'));
    await ask(page, 'Make it high priority and suggest using S-501');
    await cards(page).first().waitFor();
    await sleep(200);
    check('an approval card fits a phone', (await panel(page).evaluate((el) => el.scrollWidth)) <= 390 && (await cards(page).first().boundingBox()).width <= 390);
    await shot(page, 'phone-light-approval');
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(150);
    await shot(page, 'phone-dark-approval');
    const bg = await panel(page).evaluate((el) => getComputedStyle(el).backgroundColor);
    const fg = await panel(page).evaluate((el) => getComputedStyle(el).color);
    const lum = (c) => {
      const m = c.match(/[\d.]+/g).map(Number);
      return c.startsWith('rgb') ? (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255 : m[0];
    };
    check('the dark theme uses dark surfaces and light text', lum(bg) < 0.25 && lum(fg) > 0.7, `${bg} ${fg}`);
    await cards(page).first().getByRole('button', { name: 'Approve', exact: true }).click();
    await settled(page, 2);
    await shot(page, 'phone-dark-answer');
    await answers(page).last().locator('a').first().click();
    await page.waitForTimeout(300);
    check('on a phone a link to a page steps the sheet aside and shows the page', !(await panel(page).isVisible().catch(() => false)) && page.url().endsWith(`/rfis/${rfiId}`) && (await page.locator('main').textContent()).includes('High'));
    await launcher(page).click();
    check('the conversation is still there when the sheet is opened again', (await answers(page).last().textContent()).includes('Done.'));
    await panel(page).getByRole('button', { name: 'Close the assistant' }).click();
    await page.setViewportSize({ width: 1360, height: 900 });
    await launcher(page).click();
    await sleep(200);
    await shot(page, 'desktop-dark-answer');
    await newChat(page);
    await shot(page, 'desktop-dark-empty');
    await page.emulateMedia({ colorScheme: 'light' });
  });

  // ── 13b. Between a phone and a wide screen ──
  await scenario('drawer widths', async () => {
    await page.goto(`${BASE}/#/p/p_library/rfis`);
    for (const [w, want] of [[1024, 380], [820, 360]]) {
      await page.setViewportSize({ width: w, height: 800 });
      await openPanel(page);
      await sleep(250);
      const size = await panel(page).boundingBox();
      const pad = await page.evaluate(() => document.body.style.paddingRight);
      const account = await page.locator('header a[href="#/settings"]').boundingBox();
      check(`at ${w}px wide the drawer is ${want}px and the page makes room for it`, size && Math.abs(size.width - want) < 2 && size.x + size.width >= w - 1 && pad === `${want}px` && (await panel(page).getAttribute('aria-modal')) === null, `${JSON.stringify(size)} ${pad}`);
      check(`at ${w}px wide the account menu is not hidden behind the drawer`, account && account.x + account.width <= w - want, JSON.stringify(account));
      check(`at ${w}px wide the page does not scroll sideways`, (await page.evaluate(() => document.documentElement.scrollWidth)) <= w);
      await shot(page, `desktop-${w}-open`);
    }
    await page.setViewportSize({ width: 700, height: 800 });
    await sleep(250);
    const size = await panel(page).boundingBox();
    check('below a tablet width the panel is a full-screen sheet', size && size.x === 0 && size.width === 700 && (await panel(page).getAttribute('aria-modal')) === 'true' && (await page.evaluate(() => document.body.style.paddingRight)) === '', JSON.stringify(size));
    await page.setViewportSize({ width: 1360, height: 900 });
    await sleep(150);
  });

  // ── 14. Someone else signs in on the same tab ──
  await scenario('another person', async () => {
    mock.health = { ...HEALTH, usedToday: 290 };
    // "New chat" looks at the setup again (with the allowance); make sure there is a chat to start anew from.
    await openPanel(page);
    mock.queue.push(text('Warming up.'));
    const before = mock.requests.length;
    await ask(page, 'Warm up');
    await settled(page, before + 1);
    await newChat(page);
    mock.requests.length = 0;
    mock.queue.push(text('This belongs to the admin only.'));
    await ask(page, 'A private admin question');
    await settled(page, 1);
    const live = () => panel(page).locator('[aria-live="polite"]').textContent();
    check('the finished answer is in the screen-reader announcement', (await live()).includes('This belongs to the admin only.'));
    check("the allowance line counts this person's own requests", await panel(page).getByText('You have 10 of your 300 assistant requests left for today. Each look-up counts as one.').isVisible());
    mock.health = HEALTH;
    await panel(page).getByRole('button', { name: 'Close the assistant' }).click();
    await page.goto(`${BASE}/#/settings`);
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Sign out' }).first().click();
    await page.waitForTimeout(500);
    check('the assistant is not offered when nobody is signed in', (await launcher(page).count()) === 0);
    check("signing out removes the person's conversation from the tab at once", await until(() => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('groundwork:assistant')).join() === ''), 3000), await page.evaluate(() => Object.keys(sessionStorage).join()));
    await page.getByRole('button', { name: 'Create an account' }).click();
    await page.fill('#login-name', 'Pam Member');
    await page.fill('#login-email', 'pm@example.com');
    await page.fill('#login-password', 'secret123');
    await page.fill('#login-confirm', 'secret123');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForTimeout(900);
    await launcher(page).waitFor({ timeout: 10000 });
    check('for the next person the launcher shows no chat in progress', (await launcher(page).getAttribute('aria-label')) === 'Open the assistant');
    await launcher(page).click();
    await panel(page).waitFor();
    await sleep(300);
    check('a different person on the same tab does not see the earlier conversation', (await answers(page).count()) === 0 && !(await panel(page).textContent()).includes('private admin question') && (await panel(page).getByText('Ask about your projects, or ask me to make a change for you.').isVisible()));
    check("a screen reader is not read the earlier person's answer", !(await live()).includes('admin only'), await live());
    check("the earlier person's allowance line does not carry over", !(await panel(page).textContent()).includes('of your 300'));
    check('the earlier person\'s conversation is removed from the tab', (await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('groundwork:assistant:chat:')).join())) === '');

    // The same errors, worded for someone who is not an admin
    expectingFailures = true;
    mock.health = { ...HEALTH, admin: false };
    const cases = [
      ['not set up', relayError(503, 'api_error', 'The assistant is not set up.', 'not_set_up'), /not set up yet\. Ask a team admin to finish setting it up\./],
      ['function not deployed (plain 404)', { error: { status: 404, body: 'Not Found' } }, /not set up yet\. Ask a team admin to finish setting it up\./],
      ['AI key rejected', relayError(502, 'api_error', 'The AI key was not accepted.', 'key_rejected'), /did not accept the team's AI key.*Ask a team admin to check the key on the Team page/],
      ['daily limit', relayError(429, 'rate_limit_error', 'Limit reached.', 'daily_limit', { limit: 50, used: 50 }), /^You have used all 50 of your assistant requests for today\. Each look-up the assistant makes counts as one\. It resets tomorrow\.$/],
      ['out of credit', { error: { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }, headers: { 'x-should-retry': 'false' } } }, /out of credit.*Ask a team admin to top it up/],
    ];
    for (const [name, reply, expected] of cases) {
      await newChat(page);
      mock.requests.length = 0;
      mock.queue.push(reply);
      await ask(page, `Member question for: ${name}`);
      await settled(page, 1);
      await problems(page).last().waitFor({ timeout: 8000 }).catch(() => {});
      const said = (await problems(page).count()) ? (await problems(page).last().locator('p').first().textContent()).trim() : '';
      check(`for someone who is not an admin, "${name}" says to ask an admin`, expected.test(said) && !(await problems(page).last().getByRole('button', { name: 'Open the Team page' }).count()), said);
    }
    expectingFailures = false;
    const ctx = await (async () => {
      await newChat(page);
      mock.requests.length = 0;
      mock.queue.push(text('Hello Pam.'));
      await ask(page, 'Who am I?');
      await settled(page, 1);
      return mock.requests[0].body.messages[0].content[0].text;
    })();
    check('the context note follows the person who is signed in', ctx.includes('Asking: Pam Member') && !ctx.includes('a team admin') && !ctx.includes('Dana'), ctx);
    check('instructions and tools are byte-identical for a different person', JSON.stringify(mock.requests[0].body.system) === firstSystem && JSON.stringify(mock.requests[0].body.tools) === firstTools);

    // The setup check, before any question is asked
    expectingFailures = true;
    await panel(page).getByRole('button', { name: 'Close the assistant' }).click();
    mock.health = { ...HEALTH, admin: false, hasKey: false };
    await page.reload();
    await launcher(page).waitFor({ timeout: 10000 });
    await launcher(page).click();
    await panel(page).locator('[data-assistant="banner"]').waitFor({ timeout: 8000 });
    check('a setup problem is shown as soon as the panel opens', /not set up yet\. Ask a team admin to finish setting it up\./.test(await panel(page).locator('[data-assistant="banner"]').textContent()));
    await shot(page, 'desktop-light-not-set-up');
    mock.health = HEALTH;
    expectingFailures = false;
  });

  // ── 15. The chat's code cannot be fetched (no signal, or a new version of the app was published) ──
  await scenario('chat code cannot load', async () => {
    const c = await context.newPage();
    const seen = [];
    c.on('pageerror', (e) => seen.push(`page error: ${e.message}`));
    c.on('console', (m) => m.type() === 'error' && seen.push(`console error: ${m.text()}`));
    let block = true;
    await c.route(/\/assets\/AssistantPanel-[^/]*\.js$/, (route) => (block ? route.abort('internetdisconnected') : route.continue()));
    await c.goto(BASE);
    await c.waitForTimeout(300);
    await signIn(c, 'admin@example.com', 'password123');
    await c.goto(`${BASE}/#/p/p_library/rfis/new`);
    const field = c.locator('main input[type="text"], main input:not([type])').first();
    await field.waitFor();
    await field.fill('Typed before the chat failed');
    await launcher(c).click();
    const failed = c.locator('[data-assistant="load-failed"]');
    await failed.waitFor({ timeout: 8000 });
    const said = (await failed.textContent()).replace(/\s+/g, ' ');
    check('when the chat cannot be fetched it says so plainly, with a next step', said.includes('The assistant could not be opened.') && said.includes('Check your connection and try again.'), said);
    check('the page behind stays, with what was being typed', (await field.inputValue()) === 'Typed before the chat failed' && (await c.locator('main').textContent()).length > 100);
    check('"Try again" has the focus', await c.evaluate(() => (document.activeElement && document.activeElement.textContent.trim()) === 'Try again'));
    await shot(c, 'desktop-light-load-failed');
    check('a chat that failed to load is not remembered as open', await c.evaluate(() => !(JSON.parse(sessionStorage.getItem('groundwork:assistant:meta') || '{}').open)));
    await c.keyboard.press('Escape');
    check('Esc closes the message and the launcher comes back', await until(async () => (await launcher(c).isVisible().catch(() => false)) && !(await failed.isVisible().catch(() => false))));
    await c.reload();
    await launcher(c).waitFor({ timeout: 10000 });
    await c.waitForTimeout(400);
    check('after a reload it does not open again by itself', (await c.getByRole('dialog', { name: 'Assistant' }).count()) === 0);
    await launcher(c).click();
    await failed.waitFor({ timeout: 8000 });
    block = false;
    await c.getByRole('button', { name: 'Try again' }).click();
    check('"Try again" fetches the chat again once it can', await until(() => panel(c).getByRole('textbox', { name: 'Message to the assistant' }).isVisible().catch(() => false), 8000));
    check('once it has loaded it is remembered as open', await until(() => c.evaluate(() => JSON.parse(sessionStorage.getItem('groundwork:assistant:meta') || '{}').open === true)));
    const unexpected = seen.filter((e) => !/AssistantPanel|Failed to load resource|dynamically imported module|ERR_INTERNET_DISCONNECTED/.test(e));
    check('no errors other than the failed fetch itself', unexpected.length === 0, unexpected.join(' || '));
    await c.close();
  });

  check('every scripted reply was used and no request went unanswered', leftovers === 0 && mock.unscripted === 0, `left over ${leftovers}, unscripted ${mock.unscripted}`);
  check('no unexpected errors in the browser console', errors.length === 0, errors.join(' || '));

  await browser.close();
  await new Promise((r) => slowServer.close(r));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.log(`FAIL the test run itself crashed :: ${e && e.stack ? e.stack : e}`);
  process.exit(1);
});
