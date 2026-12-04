// Drives the admin-only "Assistant" panel on the Team page in a real browser.
//
//   npm run build:teamtest
//   npx vite preview --mode teamtest --port 5304 --strictPort &
//   node tests/e2e/assistant-admin.cjs http://localhost:5304 [folder for screenshots]
//
// The teamtest build talks to tests/fake-supabase.ts instead of a real database.
// The assistant's connection check (GET .../functions/v1/assistant/health) is
// answered here, one state at a time, so every state the panel can end in is
// seen. Prints one PASS or FAIL line per check and exits non-zero on any
// failure or unexpected console error.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const BASE = (process.argv[2] || 'http://localhost:5304').replace(/\/+$/, '') + '/';
const SHOTS = process.argv[3] || '';
const HEALTH = 'https://fake.supabase.test/functions/v1/assistant/health';
// The person's own sign-in token, as the fake Supabase hands it out (shaped like a real one).
const SIGNED_IN = /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/;
const RELAY_SOURCE = fs.readFileSync(path.join(__dirname, '../../supabase/functions/assistant/index.ts'), 'utf8');
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail === undefined ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
  }
}
const section = (title) => console.log(`== ${title}`);
const healthy = (over = {}) => ({ ok: true, member: true, admin: true, hasKey: true, keyWorks: true, database: true, models: MODELS, limit: 300, usedToday: 0, ...over });
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-expose-headers': 'x-should-retry' };

/**
 * A browser tab with the connection check under this test's control. Tabs in the same
 * context share one (fake) database but each has its own sign-in, like two people's browsers.
 */
async function openTab(browser, options = {}, shared = null) {
  const context = shared || (await browser.newContext({ viewport: { width: 1360, height: 900 }, ...options }));
  const page = await context.newPage();
  const tab = { context, page, answer: { status: 200, body: healthy() }, healthCalls: [], errors: [], scripts: [] };
  page.on('pageerror', (e) => tab.errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // The browser itself logs a line for every failed or refused request. The ones this test causes on purpose are expected.
    if ((m.location().url || '').startsWith(HEALTH) || m.text().includes(HEALTH)) return;
    tab.errors.push(`console: ${m.text()}`);
  });
  page.on('response', async (res) => {
    if (!/\.js(\?|$)/.test(res.url())) return;
    try {
      tab.scripts.push({ url: res.url(), hasRelay: (await res.text()).includes('Groundwork assistant: the relay') });
    } catch {
      // the page moved on before the file could be read
    }
  });
  await page.route(`${HEALTH}*`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    tab.healthCalls.push({ url: req.url(), headers: req.headers() });
    if (tab.answer.delay) await new Promise((r) => setTimeout(r, tab.answer.delay));
    if (tab.answer.abort) return route.abort('failed');
    return route.fulfill({ status: tab.answer.status, headers: { 'content-type': 'application/json', ...CORS }, body: JSON.stringify(tab.answer.body) });
  });
  return tab;
}

async function signIn(page, email) {
  await page.goto(BASE);
  await page.fill('#login-email', email);
  await page.fill('#login-password', 'password123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForSelector('#login-email', { state: 'detached' });
  // Let the app finish arriving on its first page before going anywhere else.
  await page.locator('h1').first().waitFor();
}
/** Changes the fake database directly, the way running SQL would. */
const editDb = (page, fn, arg) =>
  page.evaluate(
    ([source, a]) => {
      const db = JSON.parse(localStorage.getItem('fake-supabase-db'));
      // eslint-disable-next-line no-new-func
      new Function('db', 'arg', `(${source})(db, arg)`)(db, a);
      localStorage.setItem('fake-supabase-db', JSON.stringify(db));
    },
    [fn.toString(), arg],
  );
const readDb = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('fake-supabase-db')));
/** Opens the Team page with a full reload, so the app reads the (fake) database afresh. */
async function openTeam(page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.goto(`${BASE}#/team`);
    await page.reload();
    try {
      await page.getByRole('heading', { name: 'Team', level: 1 }).waitFor({ timeout: 6000 });
      return;
    } catch {
      // The app was still settling after sign-in and went back to its first page: go again.
    }
  }
  throw new Error('The Team page did not open');
}
const panel = (page) => page.locator('#assistant');
const statusBox = (page) => panel(page).locator('[data-assistant-state]');
const everyStatusSeen = [];
async function runCheck(tab, answer, expected) {
  tab.answer = answer;
  await panel(tab.page).getByRole('button', { name: 'Check connection' }).click();
  await panel(tab.page).locator(`[data-assistant-state="${expected}"]`).waitFor({ timeout: 8000 });
  const text = (await statusBox(tab.page).innerText()).replace(/\s+/g, ' ').trim();
  everyStatusSeen.push(text);
  return text;
}
/** A month of use by three people, including a row on the last day that counts and one that is too old. */
const seedUsage = (page) =>
  editDb(page, (dbx) => {
    const day = (ago) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - ago * 86400000));
    const row = (ago, email, model, requests, i, o, r, w) => ({ day: day(ago), email, model, requests, finished: requests, input_tokens: i, output_tokens: o, cache_read_tokens: r, cache_write_tokens: w });
    dbx.tables.contacts.push({ id: 'ct_test_member', data: { id: 'ct_test_member', name: 'Morgan Reyes', email: 'member@example.com' } });
    dbx.ai_usage = [
      row(0, 'admin@example.com', 'claude-opus-5-5', 12, 36000, 14400, 288000, 60000), // $0.7896
      row(5, 'member@example.com', 'claude-haiku-5-5', 40, 100000, 20000, 1000000, 80000), // $0.04
      row(0, 'member@example.com', 'claude-sonnet-5-5', 3, 10000, 5000, 0, 0), // $0.07
      row(0, 'zoe.longname-superintendent@a-very-long-company-name.example.com', 'claude-haiku-5-5', 1, 100, 20, 0, 0), // a fraction of a cent
      row(29, 'admin@example.com', 'claude-opus-5-5', 1200, 3600000, 1440000, 28800000, 6000000), // $78.96, on the last day that still counts
      row(30, 'admin@example.com', 'claude-opus-5-5', 5000, 9000000, 9000000, 9000000, 9000000), // too old: must not be counted
    ];
  });
const markedSteps = (page) =>
  panel(page).locator('ol > li').evaluateAll((items) => items.map((li, i) => (li.getAttribute('aria-current') === 'step' ? i + 1 : 0)).filter(Boolean));
const guideOpen = (page) => panel(page).locator('details').evaluate((d) => d.open);
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  await panel(page).screenshot({ path: path.join(SHOTS, `${name}-panel.png`) });
}

(async () => {
  const browser = await chromium.launch();
  const tabs = [];
  try {
    /* ---------------------------------------------------------------- set-up */
    const admin = await openTab(browser);
    tabs.push(admin);
    await admin.page.goto(BASE);
    await admin.page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await admin.page.reload();
    await signIn(admin.page, 'admin@example.com');
    await editDb(admin.page, (db) => {
      db.users['member@example.com'] = 'password123';
      db.members.push({ email: 'member@example.com', role: 'member', added_at: new Date().toISOString(), added_by: 'admin@example.com' });
    });

    section('who sees the panel');
    const member = await openTab(browser, {}, admin.context);
    tabs.push(member);
    await signIn(member.page, 'member@example.com');
    await openTeam(member.page);
    await member.page.getByText('Only admins can invite or remove people').waitFor();
    check('a team member who is not an admin does not see the Assistant panel', (await panel(member.page).count()) === 0 && (await member.page.getByText('Check connection').count()) === 0 && (await member.page.getByText('ANTHROPIC_API_KEY').count()) === 0);
    check('and nothing is asked of the assistant function on their behalf', member.healthCalls.length === 0);

    await openTeam(admin.page);
    await panel(admin.page).waitFor();
    check('an admin sees the Assistant panel on the Team page', (await panel(admin.page).getByRole('heading', { name: 'Assistant', level: 2 }).count()) === 1);
    check('it starts unchecked, saying what to press', /Not checked yet\..*Check connection/.test((await statusBox(admin.page).innerText()).replace(/\s+/g, ' ')));
    check('nothing is checked until asked, on a first visit', admin.healthCalls.length === 0);
    check('the set-up steps are open before the assistant works', (await guideOpen(admin.page)) && (await panel(admin.page).locator('ol > li').count()) === 6);
    check('the privacy sentence is there', (await panel(admin.page).getByText('the question and the project information needed to answer it are sent to Anthropic, the company that makes Claude.').count()) === 1);
    await shot(admin.page, 'desktop-light-1-not-checked');

    /* ---------------------------------------------------------------- every state */
    section('check connection: every state it can end in');
    let text = await runCheck(admin, { status: 404, body: { code: 'NOT_FOUND', message: 'Requested function was not found' } }, 'not_added');
    check('function not added yet (404): says so and points at step 3', /has not been added yet/.test(text) && /Step 3/i.test(text) && JSON.stringify(await markedSteps(admin.page)) === '[3]', text);
    const call = admin.healthCalls.at(-1);
    check('the check asks the right address with the person\'s own sign-in', call.url === `${HEALTH}?deep=1` && SIGNED_IN.test(call.headers.authorization) && call.headers.apikey === 'fake-anon-key', call);
    check('the result shows when it was checked', /Checked at \d/.test(text), text);

    text = await runCheck(admin, { abort: true }, 'no_answer');
    check('function gives the browser nothing while the database answers: not added, or the JWT setting', /is not answering/.test(text) && /Verify JWT with legacy secret/.test(text) && JSON.stringify(await markedSteps(admin.page)) === '[3,4]', text);

    text = await runCheck(admin, { status: 401, body: { code: 401, message: 'Invalid JWT' } }, 'sign_in_check');
    check('Supabase turns the request away itself (401): switch off the JWT setting, step 4', /turning requests away/.test(text) && /Verify JWT with legacy secret/.test(text) && JSON.stringify(await markedSteps(admin.page)) === '[4]', text);

    await editDb(admin.page, (db) => {
      db.ai_missing = true;
    });
    text = await runCheck(admin, { status: 200, body: healthy({ database: false, hasKey: false, keyWorks: null, limit: 0 }) }, 'no_database');
    check('database update not run: says so and points at step 1', /database update has not been run/.test(text) && /schema\.sql/.test(text) && JSON.stringify(await markedSteps(admin.page)) === '[1]', text);
    check('and usage and settings say they are waiting for it', (await panel(admin.page).getByText('Usage will show here once the database update has been run').count()) === 1 && (await panel(admin.page).getByText('These can be changed once the database update has been run').count()) === 1 && (await panel(admin.page).getByRole('button', { name: 'Save' }).isDisabled()));
    await shot(admin.page, 'desktop-light-2-database-update-not-run');
    await editDb(admin.page, (db) => {
      delete db.ai_missing;
    });

    text = await runCheck(admin, { status: 200, body: healthy({ hasKey: false, keyWorks: null }) }, 'no_key');
    check('AI key not saved: says so and points at step 5', /AI key has not been saved/.test(text) && /ANTHROPIC_API_KEY/.test(text) && JSON.stringify(await markedSteps(admin.page)) === '[5]', text);
    check('settings and usage come back once the database is there', (await panel(admin.page).getByText('Usage will show here').count()) === 0 && (await panel(admin.page).getByText('Nobody has used the assistant in the last 30 days.').count()) === 1);

    text = await runCheck(admin, { status: 200, body: healthy({ keyWorks: false }) }, 'key_rejected');
    check('AI key rejected: says so and points at steps 2 and 5', /not accepting the AI key/.test(text) && /new key/.test(text) && JSON.stringify(await markedSteps(admin.page)) === '[2,5]', text);
    await shot(admin.page, 'desktop-light-3-key-rejected');

    text = await runCheck(admin, { status: 200, body: healthy({ keyWorks: null }) }, 'key_untested');
    check('key saved but Anthropic could not be asked: says to try again shortly', /could not be tested just now/.test(text) && /check again/.test(text), text);

    text = await runCheck(admin, { status: 200, body: healthy({ limit: 0 }) }, 'paused');
    check('connected but the daily limit is 0: says it is paused, and how to turn it back on', /connected, but paused/.test(text) && /daily limit is set to 0/.test(text) && /Daily limit per person/.test(text) && !/nothing more to do/.test(text), text);
    check('the set-up steps fold away while paused (setting up is done)', !(await guideOpen(admin.page)) && (await markedSteps(admin.page)).length === 0);
    await shot(admin.page, 'desktop-light-5-paused');

    text = await runCheck(admin, { status: 200, body: healthy({ models: ['claude-opus-4-1'] }) }, 'out_of_date');
    check('an older copy of the function: says to paste the code again', /needs updating/.test(text) && /deploy it again/.test(text) && JSON.stringify(await markedSteps(admin.page)) === '[3]', text);

    text = await runCheck(admin, { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'Your sign-in has expired. Sign in again to use the assistant.' }, relay: 'not_signed_in' } }, 'signed_out');
    check('expired sign-in: says to sign in again', /sign-in has expired/.test(text) && /sign back in/.test(text), text);

    text = await runCheck(admin, { status: 200, body: healthy({ admin: false, keyWorks: null }) }, 'not_admin');
    check('no longer an admin: says so', /Only admins can check/.test(text), text);

    text = await runCheck(admin, { status: 503, body: { type: 'error', error: { type: 'api_error', message: 'The assistant could not reach the team database. Try again in a minute.' } } }, 'unreachable');
    check('the function answers but cannot do its job (503): could not reach it', /Could not reach the assistant/.test(text), text);

    await admin.page.evaluate(() => localStorage.setItem('fake-supabase-offline', '1'));
    text = await runCheck(admin, { abort: true }, 'unreachable');
    check('nothing answers at all: could not reach it, check the connection', /Could not reach the assistant/.test(text) && /internet connection/.test(text) && (await markedSteps(admin.page)).length === 0, text);
    await admin.page.evaluate(() => localStorage.removeItem('fake-supabase-offline'));
    check('the steps stay open while it is not working', await guideOpen(admin.page));
    const codeSpeak = everyStatusSeen.filter((t) => /\b(40[134]|50[023])\b|undefined|\bnull\b|\bError\b|TypeError|fetch|JSON|relay|CORS/i.test(t));
    check('no state shows a raw error, a status code or code-speak', everyStatusSeen.length === 13 && codeSpeak.length === 0, codeSpeak);
    check('every state ends with what to do next, as a sentence', everyStatusSeen.every((t) => /\. [A-Z].*\. Checked at/.test(t)), everyStatusSeen.filter((t) => !/\. [A-Z].*\. Checked at/.test(t)));

    admin.answer = { status: 200, body: healthy(), delay: 500 };
    await panel(admin.page).getByRole('button', { name: 'Check connection' }).click();
    await panel(admin.page).locator('[data-assistant-state="checking"]').waitFor();
    check('while checking it says so and the button cannot be pressed twice', /Checking the connection/.test(await statusBox(admin.page).innerText()) && (await panel(admin.page).getByRole('button', { name: 'Check connection' }).isDisabled()));
    await panel(admin.page).locator('[data-assistant-state="working"]').waitFor();
    text = (await statusBox(admin.page).innerText()).replace(/\s+/g, ' ');
    check('working: says so plainly', /connected and working/.test(text) && /nothing more to do/.test(text), text);
    check('the set-up steps fold away once it works', !(await guideOpen(admin.page)) && !(await panel(admin.page).getByText('Update the database.').isVisible()));
    check('the result is announced to screen readers', (await statusBox(admin.page).getAttribute('role')) === 'status' && (await statusBox(admin.page).getAttribute('aria-live')) === 'polite');

    /* ---------------------------------------------------------------- settings */
    section('model and daily limit');
    const p = panel(admin.page);
    const radio = (label) => p.getByRole('radio', { name: new RegExp(label) });
    const limit = p.getByLabel('Daily limit per person');
    const save = p.getByRole('button', { name: 'Save' });
    check('it starts on the default model with 300 a day, nothing to save', (await radio('Claude Opus 5.5').isChecked()) && (await limit.inputValue()) === '300' && (await save.isDisabled()));
    const cards = (await p.locator('fieldset label:has(input[type=radio])').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    check('each model shows what it is for and a rough cost per question', cards.length === 3 && /Opus 5\.5.*About 7¢ a question.*Most capable/.test(cards[0]) && /Sonnet 5\.5.*About 3¢ a question.*half the cost/.test(cards[1]) && /Haiku 5\.5.*Less than 1¢ a question.*cheapest/.test(cards[2]), cards);
    check('a "request" is explained: one question usually takes two to six', (await p.getByText(/One question usually takes two to six of them/).count()) === 1 && (await p.getByText(/Set it to 0 to pause the assistant for everyone/).count()) === 1);

    await radio('Claude Opus 5.5').focus();
    await admin.page.keyboard.press('ArrowDown');
    await admin.page.keyboard.press('ArrowDown');
    check('the model can be chosen with the keyboard', await radio('Claude Haiku 5.5').isChecked());
    await limit.fill('120');
    check('Save wakes up once something has changed', await save.isEnabled());
    await limit.press('Enter');
    await p.getByText('Saved. It applies to the next question anyone asks.').waitFor();
    let db = await readDb(admin.page);
    check('saving stores the model and the limit', db.ai_settings && db.ai_settings.model === 'claude-haiku-5-5' && db.ai_settings.daily_limit === 120, db.ai_settings);
    check('after saving there is nothing left to save', await save.isDisabled());

    for (const bad of ['abc', '10001', '-5', '12.5', '']) {
      await limit.fill(bad);
      const complains = (await p.getByText('Enter a whole number from 0 to 10,000.').count()) === 1;
      check(`a limit of "${bad}" is refused in plain words and cannot be saved`, complains && (await save.isDisabled()) && (await limit.getAttribute('aria-invalid')) === 'true');
    }
    await limit.fill('0');
    await radio('Claude Sonnet 5.5').check();
    await save.click();
    await p.getByText('Saved. It applies to the next question anyone asks.').waitFor();
    db = await readDb(admin.page);
    check('a limit of 0 (paused) can be saved', db.ai_settings.model === 'claude-sonnet-5-5' && db.ai_settings.daily_limit === 0, db.ai_settings);
    await panel(admin.page).locator('[data-assistant-state="paused"]').waitFor({ timeout: 3000 });
    check('the status says it is paused straight away, without checking again', /connected, but paused/.test(await statusBox(admin.page).innerText()));

    await editDb(admin.page, (dbx) => {
      dbx.ai_missing = true;
    });
    await limit.fill('250');
    await save.click();
    await p.getByText(/cannot be saved until the database update has been run/).waitFor();
    check('if saving fails, the reason is given in plain words', (await p.getByRole('alert').count()) === 1 && !/PGRST|relation|does not exist/.test(await p.innerText()));
    await editDb(admin.page, (dbx) => {
      delete dbx.ai_missing;
    });
    await save.click();
    await p.getByText('Saved. It applies to the next question anyone asks.').waitFor();
    await panel(admin.page).locator('[data-assistant-state="working"]').waitFor({ timeout: 3000 });
    check('and working again as soon as the limit is raised', /connected and working/.test(await statusBox(admin.page).innerText()));

    /* ---------------------------------------------------------------- usage */
    section('usage');
    await seedUsage(admin.page);
    const checksSoFar = admin.healthCalls.length;
    await openTeam(admin.page);
    await panel(admin.page).locator('[data-assistant-state="working"]').waitFor();
    check('on a later visit the check runs by itself', admin.healthCalls.length > checksSoFar && /connected and working/.test(await statusBox(admin.page).innerText()), { before: checksSoFar, now: admin.healthCalls.length });
    check('and the set-up steps stay folded away', !(await guideOpen(admin.page)));
    check('the saved settings are shown again after a reload', (await radio('Claude Sonnet 5.5').isChecked()) && (await limit.inputValue()) === '250');
    await p.locator('table').waitFor();
    const rows = (await p.locator('table tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    const foot = (await p.locator('table tfoot tr').innerText()).replace(/\s+/g, ' ').trim();
    check('usage lists each person with requests, today and an estimated cost, dearest first', rows.length === 3 && /^admin@example\.com 1,212 12 \$79\.75$/.test(rows[0]) && /^member@example\.com Morgan Reyes 43 3 \$0\.11$/.test(rows[1]) && /^zoe\.longname.* 1 1 under \$0\.01$/.test(rows[2]), rows);
    check('usage totals the whole team, and leaves out anything older than 30 days', /^Whole team 1,256 16 \$79\.86$/.test(foot), foot);
    check('the cost is clearly marked as an estimate, with where the real bill is', (await p.getByText(/The cost is an estimate/).count()) === 1 && (await p.getByText(/The real bill is in the Anthropic console at console\.anthropic\.com/).count()) === 1 && (await p.getByRole('columnheader', { name: 'Est. cost' }).count()) === 1);
    await shot(admin.page, 'desktop-light-4-working-with-usage');

    /* ---------------------------------------------------------------- the function code */
    section('copy the function code');
    check('the function code is not downloaded until asked for', admin.scripts.length > 0 && admin.scripts.every((s) => !s.hasRelay), admin.scripts.map((s) => s.url));
    const summary = p.locator('summary');
    await summary.focus();
    await admin.page.keyboard.press('Enter');
    check('the set-up steps open again from the keyboard', (await guideOpen(admin.page)) && (await p.getByText('Update the database.').isVisible()));
    const stepsText = (await p.locator('ol').innerText()).replace(/\s+/g, ' ');
    check('the steps name the screens and the exact names to type', ['SQL Editor', 'supabase/schema.sql', 'console.anthropic.com', 'monthly spending limit', 'Edge Functions', 'exactly assistant', 'Verify JWT with legacy secret', 'Secrets', 'ANTHROPIC_API_KEY', 'Check connection'].every((s) => stepsText.includes(s)), stepsText);
    await admin.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    await p.getByRole('button', { name: 'Copy the function code' }).click();
    await p.getByRole('button', { name: 'Copied' }).waitFor();
    const copied = await admin.page.evaluate(() => navigator.clipboard.readText());
    check('"Copy the function code" puts the whole relay file on the clipboard, unchanged', copied === RELAY_SOURCE, `${copied.length} characters copied, ${RELAY_SOURCE.length} expected`);
    check('it says what to do with it', (await p.getByText('Copied. Paste it into the Supabase editor in place of everything that is there.').count()) === 1);
    check('the code was fetched only then', admin.scripts.some((s) => s.hasRelay));

    await admin.page.evaluate(() => {
      const refuse = () => Promise.reject(new DOMException('blocked', 'NotAllowedError'));
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: refuse, writeText: refuse } });
    });
    await p.getByRole('button', { name: /Copy the function code|Copied/ }).click();
    const box = p.locator('#assistant-function-code');
    await box.waitFor();
    const manual = await box.evaluate((el) => ({ value: el.value, focused: document.activeElement === el, selected: el.selectionStart === 0 && el.selectionEnd === el.value.length }));
    check('if the browser blocks copying, the code is shown selected so it can be copied by hand', manual.value === RELAY_SOURCE && manual.focused && manual.selected, { focused: manual.focused, selected: manual.selected, length: manual.value.length });

    /* ---------------------------------------------------------------- phone */
    section('on a phone');
    const phone = await openTab(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    tabs.push(phone);
    await signIn(phone.page, 'admin@example.com');
    await seedUsage(phone.page);
    await openTeam(phone.page);
    await panel(phone.page).waitFor();
    phone.answer = { status: 200, body: healthy({ hasKey: false, keyWorks: null }) };
    await panel(phone.page).getByRole('button', { name: 'Check connection' }).tap();
    await panel(phone.page).locator('[data-assistant-state="no_key"]').waitFor();
    check('the check works by touch', /AI key has not been saved/.test(await statusBox(phone.page).innerText()));
    await panel(phone.page).locator('table').waitFor();
    const fits = await phone.page.evaluate(() => {
      const el = document.querySelector('#assistant');
      const box = el.getBoundingClientRect();
      const tooWide = [...el.querySelectorAll('*')].filter((n) => !n.closest('.overflow-x-auto') && n.getBoundingClientRect().right > window.innerWidth + 1).length;
      const table = el.querySelector('table').getBoundingClientRect();
      const wrap = el.querySelector('.overflow-x-auto');
      return { page: document.documentElement.scrollWidth <= window.innerWidth, panel: box.left >= 0 && box.right <= window.innerWidth, tooWide, tableFits: table.right <= window.innerWidth && wrap.scrollWidth <= wrap.clientWidth + 1 };
    });
    check('at 390 pixels wide nothing runs off the side of the screen', fits.page && fits.panel && fits.tooWide === 0 && fits.tableFits, fits);
    const targets = await panel(phone.page).evaluate((el) => [...el.querySelectorAll('button, summary, fieldset label:has(input[type=radio]), input.input')].map((n) => ({ what: (n.textContent || n.id || n.tagName).trim().slice(0, 30), h: Math.round(n.getBoundingClientRect().height) })).filter((t) => t.h > 0 && t.h < 40));
    check('everything that can be tapped is at least 40 pixels tall', targets.length === 0, targets);
    await panel(phone.page).getByRole('radio', { name: /Claude Opus 5\.5/ }).tap();
    check('a model can be chosen by touch', await panel(phone.page).getByRole('radio', { name: /Claude Opus 5\.5/ }).isChecked());
    await shot(phone.page, 'phone-light-1-key-not-saved');
    phone.answer = { status: 200, body: healthy() };
    await panel(phone.page).getByRole('button', { name: 'Check connection' }).tap();
    await panel(phone.page).locator('[data-assistant-state="working"]').waitFor();
    await shot(phone.page, 'phone-light-2-working-with-usage');

    /* ---------------------------------------------------------------- dark screenshots */
    if (SHOTS) {
      for (const [name, options] of [['desktop-dark', { colorScheme: 'dark' }], ['phone-dark', { colorScheme: 'dark', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }]]) {
        const dark = await openTab(browser, options);
        tabs.push(dark);
        await signIn(dark.page, 'admin@example.com');
        await seedUsage(dark.page);
        await openTeam(dark.page);
        await panel(dark.page).waitFor();
        await shot(dark.page, `${name}-1-not-checked`);
        await runCheck(dark, { status: 200, body: healthy({ keyWorks: false }) }, 'key_rejected');
        await shot(dark.page, `${name}-2-key-rejected`);
        await runCheck(dark, { status: 200, body: healthy({ limit: 0 }) }, 'paused');
        await shot(dark.page, `${name}-2b-paused`);
        await runCheck(dark, { status: 200, body: healthy() }, 'working');
        await shot(dark.page, `${name}-3-working-with-usage`);
      }
    }

    section('console');
    const errors = tabs.flatMap((t) => t.errors);
    check('no unexpected console errors in any tab', errors.length === 0, errors);
  } catch (err) {
    failed += 1;
    console.log(`FAIL the test run stopped early (${err && err.stack ? err.stack.split('\n').slice(0, 4).join(' | ') : err})`);
    for (const t of tabs) {
      const where = await t.page.evaluate(() => `${location.hash || '(no hash)'}: ${(document.querySelector('h1, [role=alert]') || document.body).innerText.replace(/\s+/g, ' ').slice(0, 160)}`).catch(() => 'closed');
      console.log(`     a tab was showing ${where}`);
    }
  } finally {
    await browser.close();
  }
  console.log(`\nASSISTANT PANEL TESTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
