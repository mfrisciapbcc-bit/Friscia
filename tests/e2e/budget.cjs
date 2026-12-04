/*
  Budget tool: end-to-end checks in a real browser.

    node tests/e2e/budget.cjs <base URL> [folder for screenshots]

  Works against both builds: the single-user build (starts on the demo projects) and the
  team build wired to the fake server (signs in as the admin and loads the demo projects).
  Prints one PASS or FAIL line per check and exits non-zero if any check fails or the
  browser logs an unexpected error. All cost codes typed here are made up for the test.
*/
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const base = (process.argv[2] || '').replace(/\/+$/, '');
const shotsDir = process.argv[3] || process.env.BUDGET_SHOTS || '';
if (!base) {
  console.error('Usage: node tests/e2e/budget.cjs <base URL> [folder for screenshots]');
  process.exit(2);
}

const DESKTOP = { width: 1360, height: 900 };
const PHONE = { width: 390, height: 844 };
const P1 = 'p_library';
const P2 = 'p_firehouse';
const P3 = 'p_roof';
const COLUMNS = ['Cost code', 'Sub / vendor', 'Original budget', 'Approved COs', 'Revised budget', 'Committed', 'Invoiced', '% complete', 'Remaining', 'Projected cost', 'Over / under'];
const TILES = ['Revised contract', 'Pending prime COs', 'Revised budget', 'Committed', 'Invoiced to date', 'Projected margin'];
const MONEY_COLS = ['original', 'approved', 'revised', 'committed', 'invoiced', 'remaining', 'projected', 'variance'];

let passed = 0;
let failed = 0;
const errors = [];

function report(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

/** Runs one check. The function returns true, or a string saying what was wrong; throwing also fails it. */
async function check(name, fn) {
  try {
    const result = await fn();
    report(name, result === true || result === undefined, typeof result === 'string' ? result : result === false ? 'not as expected' : '');
  } catch (e) {
    report(name, false, String(e && e.message ? e.message : e).split('\n')[0]);
  }
}

const near = (a, b, tolerance = 1) => Math.abs(a - b) <= tolerance;
const money = (s) => {
  const t = String(s || '').replace(/[^0-9.\-]/g, '');
  return t === '' || t === '-' ? 0 : Number(t);
};
const leading = (code) => Number((/^\s*(\d+)/.exec(code) || [])[1] ?? NaN);

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: DESKTOP, colorScheme: 'light', acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console error: ${m.text()}`);
  });

  if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });
  let mode = 'single';
  const shot = async (name, opts = {}) => {
    if (!shotsDir) return;
    if (opts.top !== false) await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(shotsDir, `${mode}-${name}.png`), fullPage: !!opts.fullPage });
  };
  const theme = (colorScheme) => page.emulateMedia({ colorScheme });

  /* ---------- helpers ---------- */

  /** Opens a project's budget and waits for that project's own table, never the one the page showed before. */
  const openBudget = async (project) => {
    await page.goto(`${base}/#/p/${project}/budget`);
    await page.locator(`[data-budget-project="${project}"] tr.code-row`).first().waitFor();
  };
  const rowSel = (code) => `tr.code-row[data-code="${code.replace(/"/g, '\\"')}"]`;
  const detailSel = (code) => `[data-detail="${code.replace(/"/g, '\\"')}"]`;
  const openRow = async (code) => {
    const toggle = page.locator(`${rowSel(code)} button[aria-expanded]`);
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await page.locator(detailSel(code)).waitFor();
    return page.locator(detailSel(code));
  };
  /** Gives the app time to save (this browser's storage is written a moment after a change; the team server is asynchronous). */
  const settle = () => page.waitForTimeout(900);
  const toast = (text) => page.locator('[role="status"]', { hasText: text }).waitFor();

  /** Everything in the budget table, as numbers. */
  const readTable = () =>
    page.evaluate(() => {
      const num = (s) => {
        const t = String(s || '').replace(/[^0-9.\-]/g, '');
        return t === '' || t === '-' ? 0 : Number(t);
      };
      const cell = (tr, col) => {
        const td = tr.querySelector(`td[data-col="${col}"]`);
        if (!td) return 0;
        const first = td.firstElementChild;
        return num(first ? first.textContent : td.textContent);
      };
      const pending = (tr, col) => {
        const el = tr.querySelector(`td[data-col="${col}"] [data-pending]`);
        return el ? num(el.textContent) : 0;
      };
      const figures = (tr) => {
        const p = tr.querySelector('td[data-col="percent"] [data-percent]');
        return {
          original: cell(tr, 'original'),
          approved: cell(tr, 'approved'),
          pendingCO: pending(tr, 'approved'),
          revised: cell(tr, 'revised'),
          committed: cell(tr, 'committed'),
          pendingCommit: pending(tr, 'committed'),
          invoiced: cell(tr, 'invoiced'),
          percent: p ? Number(p.getAttribute('data-percent')) : null,
          percentOver: !!(p && p.hasAttribute('data-over')),
          percentRed: !!(p && p.querySelector('.text-danger')),
          remaining: cell(tr, 'remaining'),
          projected: cell(tr, 'projected'),
          variance: cell(tr, 'variance'),
        };
      };
      const out = {
        headers: [...document.querySelectorAll('.budget-table thead th')].map((th) => th.textContent.replace(/ /g, ' ').trim()),
        order: [],
        rows: [],
        subtotals: {},
        total: null,
      };
      for (const tr of document.querySelectorAll('.budget-table tbody > tr, .budget-table tfoot > tr')) {
        if (tr.classList.contains('group-row')) out.order.push(tr.getAttribute('data-group'));
        else if (tr.classList.contains('code-row')) {
          out.rows.push({
            code: tr.getAttribute('data-code'),
            group: tr.getAttribute('data-group'),
            over: tr.hasAttribute('data-over'),
            unbudgeted: tr.hasAttribute('data-unbudgeted'),
            typed: !!tr.querySelector('td[data-col="percent"] [aria-label="Typed"]'),
            vendor: (tr.querySelector('td.vendor') || { textContent: '' }).textContent.trim(),
            ...figures(tr),
          });
        } else if (tr.hasAttribute('data-subtotal')) out.subtotals[tr.getAttribute('data-subtotal')] = figures(tr);
        else if (tr.hasAttribute('data-total')) out.total = figures(tr);
      }
      return out;
    });
  const readRow = async (code) => (await readTable()).rows.find((r) => r.code === code);
  /** Where the floating heading row sits, and whether its headings line up with the columns below. */
  const floatingHeadings = () =>
    page.evaluate(() => {
      const float = document.querySelector('[data-budget-floating-header]');
      if (!float) return null;
      const bar = document.querySelector('header').getBoundingClientRect().bottom;
      const heads = [...float.querySelectorAll('th')];
      const row = [...document.querySelectorAll('.budget-table tbody tr.code-row')].find((tr) => tr.getBoundingClientRect().top > bar + 80);
      const x = (el) => Math.round(el.getBoundingClientRect().left);
      const at = (label) => heads.find((h) => h.textContent.replace(/\u00a0/g, ' ') === label);
      return {
        top: Math.round(float.getBoundingClientRect().top),
        bar: Math.round(bar),
        pin: [x(at('Cost code')), x(row.querySelector('td.pin'))],
        invoiced: [x(at('Invoiced')), x(row.querySelector('td[data-col="invoiced"]'))],
        variance: [x(at('Over / under')), x(row.querySelector('td[data-col="variance"]'))],
      };
    });
  const readTiles = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-budget-tiles] > *')].map((t) => {
        const parts = [...t.children].map((c) => c.textContent.trim());
        return { label: parts[0] || '', value: parts[1] || '', sub: parts[2] || '' };
      }),
    );
  /** The money-weighted % complete the page should show for a set of rows: earned over revised budget, profit left out. */
  const weighted = (rows) => {
    let earned = 0;
    let revised = 0;
    for (const r of rows) {
      if (r.group === 'Profit' || r.revised <= 0) continue;
      revised += r.revised;
      earned += r.typed ? (r.revised * r.percent) / 100 : r.invoiced;
    }
    return revised > 0 ? (earned / revised) * 100 : null;
  };
  /** Creates a budget line through the ordinary form, typing the cost code exactly as given. */
  const createLine = async (project, code, budget) => {
    await page.goto(`${base}/#/p/${project}/budget/new`);
    await page.locator('#f-costCode').waitFor();
    await page.locator('#f-costCode').fill(code);
    await page.locator('#f-originalBudget').fill(String(budget));
    await page.getByRole('button', { name: 'Create budget line' }).first().click();
    await page.waitForURL(/\/budget\/(?!new)[^/]+$/);
    await page.locator('h1', { hasText: code }).waitFor();
  };

  /* ---------- start: fresh data, sign in when it is the team build ---------- */

  await page.goto(`${base}/#/settings`);
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('#login-email') || /Reset to demo|Load demo projects/.test(document.body.innerText), null, { timeout: 20000 });
  if (await page.locator('#login-email').count()) {
    mode = 'team';
    await page.fill('#login-email', 'admin@example.com');
    await page.fill('#login-password', 'password123');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Load demo projects' }).click();
    await toast('Demo projects loaded');
  }
  console.log(`# ${mode === 'team' ? 'Team build (fake server), signed in as the admin' : 'Single-user build'} at ${base}`);

  /* ---------- 1. the budget page ---------- */

  await openBudget(P1);
  const t0 = await readTable();
  const tiles0 = await readTiles();
  const tile = (tiles, label) => tiles.find((t) => t.label === label) || { value: '', sub: '' };

  await check('Budget page shows the eleven columns in order', () => JSON.stringify(t0.headers) === JSON.stringify(COLUMNS) || `got ${t0.headers.join(' | ')}`);
  await check('Rows are grouped Subcontractors, General conditions, Profit', () => JSON.stringify(t0.order) === JSON.stringify(['Subcontractors', 'General conditions', 'Profit']) || `got ${t0.order.join(', ')}`);
  await check('Every row sits under its own group and the groups are not interleaved', () => {
    const seen = [];
    for (const r of t0.rows) if (seen[seen.length - 1] !== r.group) seen.push(r.group);
    return JSON.stringify(seen) === JSON.stringify(t0.order) || `row groups run ${seen.join(', ')}`;
  });
  await check('Cost codes are in company (PBCC) order inside each group', () => {
    for (const g of t0.order) {
      const nums = t0.rows.filter((r) => r.group === g).map((r) => leading(r.code));
      for (let i = 1; i < nums.length; i++) if (!(nums[i] > nums[i - 1])) return `${g}: ${nums.join(', ')}`;
    }
    return true;
  });
  await check('Demo budget uses company cost codes written "CODE-DIST Description"', () => {
    const bad = t0.rows.filter((r) => !/^\d{2,5}-(01|02|03|04|05|10) \S/.test(r.code)).map((r) => r.code);
    return bad.length === 0 || `not standard: ${bad.join(', ')}`;
  });
  await check('Subcontractor rows name their sub / vendor', () => t0.rows.some((r) => r.code === '15500-01 HVAC' && r.vendor === 'Midwest Mechanical Inc.') || 'HVAC row has no vendor');
  await check('Revised budget = original budget + approved change orders on every row', () => {
    const bad = t0.rows.filter((r) => !near(r.revised, r.original + r.approved));
    return bad.length === 0 || bad.map((r) => r.code).join(', ');
  });
  await check('Remaining = revised budget - invoiced on every row', () => {
    const bad = t0.rows.filter((r) => !near(r.remaining, r.revised - r.invoiced));
    return bad.length === 0 || bad.map((r) => r.code).join(', ');
  });
  await check('Over / under = revised budget - projected cost on every row', () => {
    const bad = t0.rows.filter((r) => !near(r.variance, r.revised - r.projected));
    return bad.length === 0 || bad.map((r) => r.code).join(', ');
  });
  await check('Each group subtotal adds up its rows', () => {
    const groups = Object.keys(t0.subtotals);
    if (groups.length < 2) return `only ${groups.length} subtotal rows`;
    for (const g of groups) {
      const rows = t0.rows.filter((r) => r.group === g);
      for (const col of [...MONEY_COLS, 'pendingCO', 'pendingCommit']) {
        const sum = rows.reduce((s, r) => s + r[col], 0);
        if (!near(t0.subtotals[g][col], sum, rows.length)) return `${g} ${col}: shows ${t0.subtotals[g][col]}, rows add to ${sum}`;
      }
    }
    return true;
  });
  await check('Grand total adds up every row', () => {
    if (!t0.total) return 'no total row';
    for (const col of [...MONEY_COLS, 'pendingCO', 'pendingCommit']) {
      const sum = t0.rows.reduce((s, r) => s + r[col], 0);
      if (!near(t0.total[col], sum, t0.rows.length)) return `${col}: shows ${t0.total[col]}, rows add to ${sum}`;
    }
    return true;
  });
  await check('% complete is typed where one was typed (pencil), and worked out from invoices elsewhere', () => {
    const byCode = Object.fromEntries(t0.rows.map((r) => [r.code, r]));
    const drywall = byCode['9250-01 Drywall / Taping'];
    const bonds = byCode['60-05 Bonds'];
    const hvac = byCode['15500-01 HVAC'];
    if (!drywall || !drywall.typed || drywall.percent !== 30) return `drywall: ${JSON.stringify(drywall && { typed: drywall.typed, percent: drywall.percent })}`;
    if (!bonds || !bonds.typed || bonds.percent !== 100) return 'bonds should be a typed 100%';
    if (!hvac || hvac.typed || hvac.percent !== Math.round((hvac.invoiced / hvac.revised) * 100)) return `HVAC shows ${hvac && hvac.percent}%`;
    return true;
  });
  await check('A row invoiced past its budget is flagged in red, over 100%', () => {
    const r = t0.rows.find((x) => x.code === '156-02 Dumpsters');
    if (!r) return 'no dumpsters row';
    return (r.over && r.percentOver && r.percentRed && r.percent === 113 && r.invoiced === 15700 && r.remaining === -1700) || JSON.stringify(r);
  });
  await check('Rows within budget are not flagged', () => {
    const r = t0.rows.find((x) => x.code === '15400-01 Plumbing');
    return (r && !r.over && !r.percentOver) || 'plumbing row is flagged';
  });
  await check('Subtotal and total % complete are weighted by money, profit left out', () => {
    const expectTotal = weighted(t0.rows);
    if (expectTotal === null || !near(t0.total.percent, expectTotal, 1)) return `total shows ${t0.total.percent}%, money-weighted is ${expectTotal}`;
    for (const g of Object.keys(t0.subtotals)) {
      const want = weighted(t0.rows.filter((r) => r.group === g));
      if (want !== null && !near(t0.subtotals[g].percent, want, 1)) return `${g} shows ${t0.subtotals[g].percent}%, money-weighted is ${want}`;
    }
    const plain = t0.rows.filter((r) => r.percent !== null);
    const average = plain.reduce((s, r) => s + r.percent, 0) / plain.length;
    return !near(average, expectTotal, 1) || 'demo data cannot tell a weighted figure from a plain average';
  });
  await check('Pending change orders and pending commitments stay on the page as small notes', async () => {
    const hvac = t0.rows.find((r) => r.code === '15500-01 HVAC');
    if (!hvac || !(hvac.pendingCO > 0) || !(hvac.pendingCommit > 0)) return `HVAC pending: ${hvac && hvac.pendingCO} / ${hvac && hvac.pendingCommit}`;
    const text = await page.locator(`${rowSel('15500-01 HVAC')} td[data-col="approved"] [data-pending]`).innerText();
    return /pending/.test(text) || `note reads "${text}"`;
  });
  await check('Six tiles, with Invoiced to date and its % of the revised budget', () => {
    if (JSON.stringify(tiles0.map((t) => t.label)) !== JSON.stringify(TILES)) return `tiles: ${tiles0.map((t) => t.label).join(' | ')}`;
    const inv = tile(tiles0, 'Invoiced to date');
    const budget = money(tile(tiles0, 'Revised budget').value);
    const m = /^(\d+)% of revised budget$/.exec(inv.sub);
    if (!m) return `sub reads "${inv.sub}"`;
    if (!near(money(inv.value), t0.total.invoiced, 1)) return `tile ${inv.value} vs total ${t0.total.invoiced}`;
    return Number(m[1]) === Math.round((money(inv.value) / budget) * 100) || `${m[1]}% is not ${money(inv.value)} / ${budget}`;
  });
  await check('Tiles agree with the table (contract, pending change orders, committed, budget before profit)', () => {
    const profit = t0.rows.filter((r) => r.group === 'Profit').reduce((s, r) => s + r.revised, 0);
    if (!near(money(tile(tiles0, 'Revised budget').value), t0.total.revised - profit, 2)) return 'revised budget tile';
    if (!near(money(tile(tiles0, 'Committed').value), t0.total.committed, 2)) return 'committed tile';
    if (!near(money(tile(tiles0, 'Pending prime COs').value), t0.total.pendingCO, 2)) return 'pending tile';
    const contract = money(tile(tiles0, 'Revised contract').value);
    const margin = money(tile(tiles0, 'Projected margin').value);
    return near(margin, contract - t0.total.projected, 2) || `margin ${margin} is not ${contract} - ${t0.total.projected}`;
  });
  await check('The explanation under the table says how each figure is worked out', async () => {
    const text = (await page.locator('[data-budget-notes]').innerText()).replace(/\s+/g, ' ');
    for (const term of ['Revised budget.', 'Committed.', 'Pending.', 'Invoiced.', '% complete.', 'Remaining.', 'Projected cost.', 'Over / under.']) if (!text.includes(term)) return `missing "${term}"`;
    if (!text.includes('Invoices logged on the budget line plus the billed to date on commitments under the same cost code')) return 'does not say where Invoiced comes from';
    if (!text.includes('invoiced divided by revised budget')) return 'does not say how % complete is worked out';
    return text.includes('Revised budget minus invoiced') || 'does not say how Remaining is worked out';
  });
  // Column widths depend on the app's own font (Barlow, a web font). Where it cannot be downloaded the
  // browser falls back to a wider font and the table scrolls sideways instead, which is not a fault.
  const appFont = await page.evaluate(async () => {
    await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 4000))]);
    return document.fonts.check('13px Barlow') && [...document.fonts].some((f) => f.family.replace(/"/g, '') === 'Barlow' && f.status === 'loaded');
  });
  await check(`All eleven columns fit on a desktop screen without sideways scrolling${appFont ? '' : ' (app font not available here, so only checked that the table scrolls)'}`, async () => {
    const [client, scroll, overflow] = await page.locator('[data-budget-scroller]').evaluate((el) => [el.clientWidth, el.scrollWidth, getComputedStyle(el).overflowX]);
    if (!appFont) return overflow === 'auto' || `overflow-x is ${overflow}`;
    return scroll <= client + 1 || `table is ${scroll}px in a ${client}px panel`;
  });
  await shot('01-budget-desktop-light', { fullPage: true });
  await check('Desktop: the column headings stay in view under the app bar on a long table', async () => {
    await page.locator(rowSel('500-05 Superintendent')).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(200);
    const f = await floatingHeadings();
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, `${mode}-01a-budget-desktop-scrolled.png`) });
    await page.evaluate(() => window.scrollTo(0, 0));
    if (!f) return 'no headings in view after scrolling down';
    return (near(f.top, f.bar, 1) && near(f.invoiced[0], f.invoiced[1], 1) && near(f.variance[0], f.variance[1], 1)) || JSON.stringify(f);
  });
  await theme('dark');
  await shot('02-budget-desktop-dark', { fullPage: true });
  await theme('light');

  await check('Project home still reads its contract figure from the same roll-up', async () => {
    await page.goto(`${base}/#/p/${P1}`);
    await page.locator('h1').first().waitFor();
    const want = tile(tiles0, 'Revised contract').value;
    await page.getByText(want, { exact: true }).first().waitFor();
    return true;
  });

  /* ---------- 2. where a row's Invoiced figure comes from ---------- */

  await openBudget(P1);
  await check('Opening a row shows the commitment billing behind its Invoiced figure', async () => {
    const detail = await openRow('15500-01 HVAC');
    const billed = await detail.locator('[data-billed]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-amount'))));
    const invoices = await detail.locator('[data-invoice]').count();
    const row = await readRow('15500-01 HVAC');
    if (!billed.length || invoices !== 0) return `billed ${billed.length}, invoices ${invoices}`;
    if (!(await detail.locator('[data-billed] a').first().getAttribute('href')).includes('/commitments/')) return 'commitment is not linked';
    return near(billed.reduce((s, v) => s + v, 0), row.invoiced) || `billed adds to ${billed.reduce((s, v) => s + v, 0)}, row shows ${row.invoiced}`;
  });
  await check('Opening a row shows the invoices logged on the budget line behind its Invoiced figure', async () => {
    const detail = await openRow('156-02 Dumpsters');
    const amounts = await detail.locator('[data-invoice]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-amount'))));
    const text = await detail.innerText();
    if (amounts.length !== 8) return `${amounts.length} invoices listed`;
    if (!text.includes('D-48811') || !text.includes('30 yd pull, demolition')) return 'invoice number or note missing';
    return near(amounts.reduce((s, v) => s + v, 0), 15700) || `adds to ${amounts.reduce((s, v) => s + v, 0)}`;
  });
  await check('The opened row says how its % complete was worked out', async () => {
    const typed = await (await openRow('9250-01 Drywall / Taping')).locator('[data-percent-basis]').innerText();
    const worked = await page.locator(`${detailSel('156-02 Dumpsters')} [data-percent-basis]`).innerText();
    if (!/Typed on the budget line/.test(typed) || !/Invoices alone work out to 23%/.test(typed)) return `typed row reads "${typed}"`;
    return (/Worked out from invoices/.test(worked) && /More has been invoiced than the revised budget/.test(worked)) || `invoiced row reads "${worked}"`;
  });
  await shot('03-rows-open-desktop-light', { fullPage: true });
  await theme('dark');
  await page.locator(detailSel('156-02 Dumpsters')).scrollIntoViewIfNeeded();
  await shot('04-row-open-desktop-dark', { top: false });
  await theme('light');
  await check('A row with both kinds of billing adds them together', async () => {
    await openBudget(P2);
    const detail = await openRow('3300-01 Concrete / Cast-in-Place');
    const onLine = await detail.locator('[data-invoice]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-amount'))));
    const onCommitments = await detail.locator('[data-billed]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-amount'))));
    const row = await readRow('3300-01 Concrete / Cast-in-Place');
    if (!onLine.length || !onCommitments.length) return `line invoices ${onLine.length}, commitments billed ${onCommitments.length}`;
    const sum = [...onLine, ...onCommitments].reduce((s, v) => s + v, 0);
    return near(sum, row.invoiced) || `sources add to ${sum}, row shows ${row.invoiced}`;
  });

  /* ---------- 3. add an invoice, set and clear % complete, without leaving the page ---------- */

  const GC = '103-05 General Conditions';
  await openBudget(P1);
  const gc0 = await readRow(GC);
  const invoicedTile0 = money(tile(await readTiles(), 'Invoiced to date').value);
  await check('Add invoice opens a dialog with the date set to today', async () => {
    const detail = await openRow(GC);
    await detail.getByRole('button', { name: 'Add invoice' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add invoice' });
    await dialog.waitFor();
    const today = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    const value = await page.locator('#inv-date').inputValue();
    if (value !== today) return `date is ${value}, today is ${today}`;
    return (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'inv-number' || 'the invoice number box is not focused';
  });
  await shot('05-add-invoice-dialog-desktop', { top: false });
  await check('An invoice with no amount is not accepted', async () => {
    const dialog = page.getByRole('dialog', { name: 'Add invoice' });
    await dialog.getByRole('button', { name: 'Add invoice' }).click();
    await dialog.getByRole('alert').waitFor();
    return /Enter the invoice amount/.test(await dialog.getByRole('alert').innerText());
  });
  await check('Saving the invoice updates the row, the totals and the tile straight away', async () => {
    await page.fill('#inv-number', 'E2E-1001');
    await page.fill('#inv-amount', '1250');
    await page.fill('#inv-note', 'Test invoice');
    await page.keyboard.press('Enter');
    await toast(`Invoice added to ${GC}`);
    if (await page.getByRole('dialog').count()) return 'dialog still open';
    const row = await readRow(GC);
    const tileNow = money(tile(await readTiles(), 'Invoiced to date').value);
    if (!near(row.invoiced, gc0.invoiced + 1250)) return `row invoiced ${row.invoiced}`;
    if (!near(row.remaining, gc0.remaining - 1250)) return `row remaining ${row.remaining}`;
    if (!near(tileNow, invoicedTile0 + 1250)) return `tile ${tileNow}`;
    const listed = await page.locator(`${detailSel(GC)} [data-invoice]`, { hasText: 'E2E-1001' }).innerText();
    return (/Test invoice/.test(listed) && /\$1,250\.00/.test(listed)) || `listed as "${listed}"`;
  });
  await check('The invoice is still there after reloading the page', async () => {
    await settle();
    await page.reload();
    await page.locator('tr.code-row').first().waitFor();
    const row = await readRow(GC);
    if (!near(row.invoiced, gc0.invoiced + 1250)) return `row invoiced ${row.invoiced} after reload`;
    const detail = await openRow(GC);
    return (await detail.locator('[data-invoice]', { hasText: 'E2E-1001' }).count()) === 1 || 'invoice not listed after reload';
  });
  await check('% complete rejects a number over 100', async () => {
    await page.locator(detailSel(GC)).getByRole('button', { name: 'Set % complete' }).click();
    const dialog = page.getByRole('dialog', { name: 'Set % complete' });
    await dialog.waitFor();
    await page.fill('#pct-value', '150');
    await dialog.getByRole('button', { name: 'Save' }).click();
    return /from 0 to 100/.test(await dialog.getByRole('alert').innerText());
  });
  await check('Typing a % complete shows it on the row with a pencil', async () => {
    await page.fill('#pct-value', '60');
    await page.keyboard.press('Enter');
    await toast(`${GC} set to 60% complete`);
    const row = await readRow(GC);
    const basis = await page.locator(`${detailSel(GC)} [data-percent-basis]`).getAttribute('data-percent-basis');
    return (row.percent === 60 && row.typed && basis === 'typed') || `row shows ${row.percent}%, typed ${row.typed}, basis ${basis}`;
  });
  await check('Clearing the typed % goes back to invoiced / revised budget', async () => {
    await page.locator(detailSel(GC)).getByRole('button', { name: 'Clear typed %' }).click();
    await toast(`${GC} now uses invoices for % complete`);
    // In the team build the server's echo of the earlier "60%" save can land just after the clear and show
    // 60% for a moment, until the echo of the clear arrives (the shared store does this for every tool).
    // So give the row a few seconds to settle before reading it.
    let row = await readRow(GC);
    for (let i = 0; i < 20 && (row.typed || row.percent !== Math.round((row.invoiced / row.revised) * 100)); i++) {
      await page.waitForTimeout(200);
      row = await readRow(GC);
    }
    const want = Math.round((row.invoiced / row.revised) * 100);
    return (row.percent === want && !row.typed) || `row shows ${row.percent}%, expected ${want}`;
  });
  await check('The typed % can also be cleared from the dialog, and stays cleared after a reload', async () => {
    const detail = page.locator(detailSel(GC));
    await detail.getByRole('button', { name: 'Set % complete' }).click();
    await page.fill('#pct-value', '75');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await toast(`${GC} set to 75% complete`);
    await detail.getByRole('button', { name: 'Change %' }).click();
    if ((await page.locator('#pct-value').inputValue()) !== '75') return 'dialog does not start from the typed value';
    await page.getByRole('dialog').getByRole('button', { name: 'Clear and use invoices' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await settle();
    await page.reload();
    await page.locator('tr.code-row').first().waitFor();
    const row = await readRow(GC);
    return (!row.typed && row.percent === Math.round((row.invoiced / row.revised) * 100)) || `after reload: ${row.percent}%, typed ${row.typed}`;
  });
  await check('An invoice can be removed again, after asking first', async () => {
    const detail = await openRow(GC);
    const line = detail.locator('[data-invoice]', { hasText: 'E2E-1001' });
    await line.getByRole('button', { name: /^Remove invoice/ }).click();
    if (!near((await readRow(GC)).invoiced, gc0.invoiced + 1250)) return 'removed without asking';
    await line.getByRole('button', { name: 'Yes, remove' }).click();
    await toast(`Invoice removed from ${GC}`);
    const row = await readRow(GC);
    return near(row.invoiced, gc0.invoiced) || `row invoiced ${row.invoiced}`;
  });

  if (mode === 'team') {
    await check('Saving a budget line form that was open while someone added an invoice keeps that invoice', async () => {
      const href = await (await openRow(GC)).getByRole('link', { name: 'Open the budget line' }).getAttribute('href');
      const other = await context.newPage();
      other.on('pageerror', (e) => errors.push(`page error (second tab): ${e.message}`));
      other.on('console', (m) => {
        if (m.type() === 'error') errors.push(`console error (second tab): ${m.text()}`);
      });
      try {
        await other.goto(`${base}/${href}/edit`);
        // Each tab signs in on its own.
        await other.waitForFunction(() => !!document.querySelector('#login-email, #f-notes'), null, { timeout: 20000 });
        if (await other.locator('#login-email').count()) {
          await other.fill('#login-email', 'admin@example.com');
          await other.fill('#login-password', 'password123');
          await other.getByRole('button', { name: 'Sign in', exact: true }).click();
          await other.locator('#login-email').waitFor({ state: 'detached' });
          await other.goto(`${base}/${href}/edit`);
        }
        await other.locator('#f-notes').waitFor();
        // Meanwhile, on the Budget page:
        await page.locator(detailSel(GC)).getByRole('button', { name: 'Add invoice' }).click();
        await page.fill('#inv-number', 'E2E-TAB-2');
        await page.fill('#inv-amount', '777');
        await page.keyboard.press('Enter');
        await toast(`Invoice added to ${GC}`);
        await settle();
        // The form in the other tab still holds the old invoice list; change only the notes and save.
        await other.locator('#f-notes').fill('Edited in another tab while an invoice was added');
        await other.getByRole('button', { name: 'Save changes' }).first().click();
        await other.waitForURL(/\/budget\/[^/]+$/);
        await settle();
        await page.reload();
        await page.locator(`[data-budget-project="${P1}"] tr.code-row`).first().waitFor();
        const row = await readRow(GC);
        const detail = await openRow(GC);
        const kept = (await detail.locator('[data-invoice]', { hasText: 'E2E-TAB-2' }).count()) === 1;
        const notes = (await other.locator('main').innerText()).includes('Edited in another tab');
        if (kept) {
          const line = detail.locator('[data-invoice]', { hasText: 'E2E-TAB-2' });
          await line.getByRole('button', { name: /^Remove invoice/ }).click();
          await line.getByRole('button', { name: 'Yes, remove' }).click();
          await toast(`Invoice removed from ${GC}`);
          await settle();
        }
        if (!notes) return 'the notes change was not saved';
        return (kept && near(row.invoiced, gc0.invoiced + 777)) || `invoice ${kept ? 'kept' : 'lost'}, row invoiced ${row.invoiced}`;
      } finally {
        await other.close();
      }
    });
  }

  /* ---------- 4. costs with no budget line ---------- */

  const UNB = '153-05 Barricades';
  await check('A cost code with costs but no budget line is marked Unbudgeted', async () => {
    const row = await readRow(UNB);
    if (!row || !row.unbudgeted) return 'row is not marked';
    const label = await page.locator(`${rowSel(UNB)} td.pin`).innerText();
    return (/Unbudgeted/.test(label) && row.original === 0 && row.committed > 0 && row.invoiced > 0) || JSON.stringify(row);
  });
  await check('The Unbudgeted row offers to create the budget line, and creating it keeps the same cost code', async () => {
    const detail = await openRow(UNB);
    if (await detail.getByRole('button', { name: 'Add invoice' }).count()) return 'offers Add invoice before there is a line';
    await detail.getByRole('button', { name: 'Create budget line' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create budget line' });
    await dialog.waitFor();
    await shot('06-create-line-dialog-desktop', { top: false });
    await page.fill('#new-line-budget', '7500');
    await dialog.getByRole('button', { name: 'Create budget line' }).click();
    await toast(`Budget line created for ${UNB}`);
    await page.locator(`${rowSel(UNB)}:not([data-unbudgeted])`).waitFor();
    const row = await readRow(UNB);
    if (row.unbudgeted || row.original !== 7500 || row.revised !== 7500) return JSON.stringify(row);
    if (row.percent !== Math.round((row.invoiced / 7500) * 100)) return `% complete ${row.percent}`;
    return (await page.locator(detailSel(UNB)).getByRole('button', { name: 'Add invoice' }).count()) === 1 || 'no Add invoice on the new line';
  });
  await check('The new budget line is still there after reloading', async () => {
    await settle();
    await page.reload();
    await page.locator('tr.code-row').first().waitFor();
    const rows = (await readTable()).rows.filter((r) => r.code === UNB);
    return (rows.length === 1 && !rows[0].unbudgeted && rows[0].original === 7500) || JSON.stringify(rows);
  });

  /* ---------- 5. CSV export ---------- */

  await check('Export CSV has every column, row, subtotal, total, tile and invoice on screen', async () => {
    const table = await readTable();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
    const file = await download.path();
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    if (!/^1024-budget-\d{4}-\d{2}-\d{2}\.csv$/.test(download.suggestedFilename())) return `file is called ${download.suggestedFilename()}`;
    for (const col of ['Cost code', 'Sub / vendor', 'Original budget', 'Approved change orders', 'Pending change orders', 'Revised budget', 'Committed', 'Pending commitments', 'Invoiced', '% complete', 'Remaining', 'Projected cost', 'Over / under'])
      if (!lines[0].includes(col)) return `header has no "${col}"`;
    for (const r of table.rows) if (!lines.some((l) => l.includes(r.code))) return `no line for ${r.code}`;
    const dumpsters = lines.find((l) => l.includes('156-02 Dumpsters') && l.includes('General conditions'));
    if (!dumpsters || !dumpsters.includes('14000.00') || !dumpsters.includes('15700.00') || !dumpsters.includes('-1700.00') || !dumpsters.includes('112.1')) return `dumpsters line: ${dumpsters}`;
    for (const want of ['Subcontractors subtotal', 'General conditions subtotal', 'Total', 'Invoiced to date', 'Projected margin', 'Where Invoiced comes from', 'D-48811', 'Billed to date on a commitment'])
      if (!text.includes(want)) return `no "${want}"`;
    const total = lines.find((l) => /^,?"?Total"?,/.test(l.replace(/^"",/, ',')));
    return (total && total.includes(table.total.invoiced.toFixed(2))) || `total line: ${total}`;
  });

  /* ---------- 6. the cost code picker ---------- */

  await page.goto(`${base}/#/p/${P3}/budget/new`);
  const box = page.locator('#f-costCode');
  const list = page.getByRole('listbox', { name: 'Cost codes' });
  const dist = page.getByLabel('Distribution code');
  await box.waitFor();
  await check('Picker opens with the codes already on this project budget first', async () => {
    await box.click();
    await list.waitFor();
    const first = await list.getByRole('option').first().innerText();
    const heading = (await list.innerText()).split('\n')[0];
    if (heading !== "On this project's budget") return `first heading is "${heading}"`;
    if (!/60-05\s+Bonds\s+On budget/.test(first.replace(/\s+/g, ' '))) return `first option is "${first}"`;
    return (await list.getByRole('option').count()) > 60 || 'the full company list is not offered';
  });
  await check('Searching by name finds the code and gives the standard spelling', async () => {
    await box.pressSequentially('elev', { delay: 15 });
    const options = await list.getByRole('option').allInnerTexts();
    if (options.length !== 1 || !/14200-01\s+Elevators/.test(options[0].replace(/\s+/g, ' '))) return `options: ${options.join(' / ')}`;
    await box.press('ArrowDown');
    await box.press('Enter');
    if ((await box.inputValue()) !== '14200-01 Elevators') return `value is "${await box.inputValue()}"`;
    if (await list.count()) return 'list stayed open';
    return (await dist.inputValue()) === '01' || `distribution code is ${await dist.inputValue()}`;
  });
  await shot('07-picker-chosen-desktop');
  await check('Searching by number works, and the distribution code can be changed', async () => {
    await box.fill('');
    await box.pressSequentially('142', { delay: 15 });
    const first = (await list.getByRole('option').first().innerText()).replace(/\s+/g, ' ');
    if (!/^142-02 Soil & Concrete Tests/.test(first)) return `first option is "${first}"`;
    await list.getByRole('option').first().click();
    if ((await box.inputValue()) !== '142-02 Soil & Concrete Tests') return `value is "${await box.inputValue()}"`;
    await dist.selectOption('05');
    return (await box.inputValue()) === '142-05 Soil & Concrete Tests' || `after changing: "${await box.inputValue()}"`;
  });
  await check('Typing a search and pressing Enter takes the highlighted match and does not save the form', async () => {
    await box.fill('');
    await box.pressSequentially('roof', { delay: 15 });
    await list.waitFor();
    const selected = await list.locator('[role="option"][aria-selected="true"]').allInnerTexts();
    if (selected.length !== 1 || !/7500-01\s+Roofing/.test(selected[0])) return `highlighted: ${selected.join(' / ') || 'nothing'}`;
    await box.press('Enter');
    if (!page.url().endsWith('/budget/new')) return 'Enter saved the form';
    if (await list.count()) return 'list stayed open';
    return (await box.inputValue()) === '7500-01 Roofing' || `value is "${await box.inputValue()}"`;
  });
  await check('Text left in the box that only looks like a company code says it is kept as typed, and offers the company code', async () => {
    await box.fill('');
    await box.pressSequentially('plumb', { delay: 15 });
    await box.press('Tab');
    if ((await box.inputValue()) !== 'plumb') return `Tab changed the value to "${await box.inputValue()}"`;
    const note = page.locator('[data-cost-code-note]');
    const text = (await note.innerText()).replace(/\s+/g, ' ');
    if (!/Not a company cost code, so it is kept as typed\. Use 15400-01 Plumbing/.test(text)) return `note reads "${text}"`;
    if (shotsDir) await shot('08a-picker-kept-note-desktop');
    await note.getByRole('button', { name: 'Use 15400-01 Plumbing' }).click();
    if ((await box.inputValue()) !== '15400-01 Plumbing') return `value is "${await box.inputValue()}"`;
    return (await note.count()) === 0 || 'note still shown for a company code';
  });
  await check('Escape closes the list and nothing else', async () => {
    await box.fill('');
    await box.pressSequentially('roof', { delay: 15 });
    await list.waitFor();
    if (shotsDir) await shot('08-picker-search-desktop');
    await box.press('Escape');
    if (await list.count()) return 'list still open';
    return ((await box.inputValue()) === 'roof' && page.url().endsWith('/budget/new')) || 'Escape changed the value or left the form';
  });
  await check('Text that is not a company cost code is allowed, with a note that it is kept as typed', async () => {
    await box.fill('GC - Bond (1%)');
    const note = (await list.innerText()).replace(/\s+/g, ' ');
    if (!/Not one of the company cost codes\. GC - Bond \(1%\) will be kept exactly as typed\./.test(note)) return `list reads "${note}"`;
    return (await dist.isDisabled()) || 'distribution code is offered for free text';
  });
  await check('A code typed the old way is offered its standard spelling, but only if chosen', async () => {
    await box.fill('7500 - Roofing');
    const first = (await list.getByRole('option').first().innerText()).replace(/\s+/g, ' ');
    const heading = (await list.innerText()).split('\n')[0];
    if (heading !== 'Standard spelling' || !/^7500-01 Roofing/.test(first)) return `heading "${heading}", option "${first}"`;
    await box.press('Escape');
    await page.locator('#f-originalBudget').click();
    return (await box.inputValue()) === '7500 - Roofing' || `value became "${await box.inputValue()}"`;
  });

  // Old and one-off spellings (made up for this test), saved through the ordinary form.
  const messy = [
    ['GC - Bond (1%)', 'General conditions'],
    ['142 Soil & Concrete Tests', 'General conditions'],
    ['170', 'General conditions'],
    ['8305 Auto Doors', 'Subcontractors'],
    ['02 Demolition', 'Subcontractors'],
    ['01 Temporary fencing', 'General conditions'],
    ['03 05 13 00-0016', 'Subcontractors'],
    ['Roofing', 'Subcontractors'],
    ['Non-profit discount', 'Other'],
    ['7500 - Roofing', 'Subcontractors'],
  ];
  await check('Budget lines can be saved with old and one-off cost codes', async () => {
    for (const [code] of messy) await createLine(P3, code, 1000);
    const title = await page.locator('h1').first().innerText();
    const last = messy[messy.length - 1][0];
    return title.trim() === last || `detail page is titled "${title}", expected "${last}"`;
  });
  await check('Those codes show on the budget exactly as typed, each in a sensible group', async () => {
    await openBudget(P3);
    const table = await readTable();
    for (const [code, group] of messy) {
      const row = table.rows.find((r) => r.code === code);
      if (!row) return `"${code}" is not on the page as typed`;
      if (row.group !== group) return `"${code}" is under ${row.group}, expected ${group}`;
      if (row.original !== 1000) return `"${code}" budget ${row.original}`;
    }
    if (JSON.stringify(table.order) !== JSON.stringify(['Subcontractors', 'General conditions', 'Profit', 'Other'])) return `groups: ${table.order.join(', ')}`;
    // Company codes in number order; custom text (here "01 Temporary fencing") follows them.
    const gcCodes = table.rows.filter((r) => r.group === 'General conditions' && /^[1-9]\d{1,4}\b/.test(r.code)).map((r) => leading(r.code));
    for (let i = 1; i < gcCodes.length; i++) if (gcCodes[i] < gcCodes[i - 1]) return `general conditions order: ${gcCodes.join(', ')}`;
    // A plain trade name sorts with the company code it names.
    const subs = table.rows.filter((r) => r.group === 'Subcontractors').map((r) => r.code);
    const at = subs.indexOf('Roofing');
    return (at > 0 && /^7500/.test(subs[at - 1])) || `subcontractors run ${subs.join(' | ')}`;
  });
  await check('Two spellings of one code are shown exactly as typed and point at each other', async () => {
    const odd = await page.locator(`${rowSel('7500 - Roofing')} td.pin`).innerText();
    const std = await page.locator(`${rowSel('7500-01 Roofing')} td.pin`).innerText();
    if (!/^7500 - Roofing/.test(odd)) return `row reads "${odd}"`;
    if (!/Same code as another row, written differently/.test(odd) || !/Same code as another row/.test(std)) return 'rows do not point at each other';
    const note = (await (await openRow('7500 - Roofing')).locator('[data-similar-note]').innerText()).replace(/\s+/g, ' ');
    return /Written differently from “7500-01 Roofing”/.test(note) || `detail reads "${note}"`;
  });
  await shot('09-old-codes-desktop', { fullPage: true });
  await check('Opening and saving an item does not rewrite its cost code', async () => {
    for (const code of ['142 Soil & Concrete Tests', '03 05 13 00-0016']) {
      await openBudget(P3);
      const detail = await openRow(code);
      await detail.getByRole('link', { name: 'Open the budget line' }).click();
      await page.getByRole('link', { name: 'Edit', exact: true }).first().click();
      await box.waitFor();
      if ((await box.inputValue()) !== code) return `form opened with "${await box.inputValue()}" for "${code}"`;
      // Look at the list and leave it, then change something else and save.
      await box.click();
      await list.waitFor();
      await box.press('Escape');
      await page.locator('#f-notes').fill('Checked by the budget test');
      await page.getByRole('button', { name: 'Save changes' }).first().click();
      await page.waitForURL(/\/budget\/[^/]+$/);
      await page.locator('h1:not(:has-text("Edit "))').first().waitFor();
      const title = (await page.locator('h1').first().innerText()).trim();
      if (title !== code) return `saved as "${title}" instead of "${code}"`;
    }
    await openBudget(P3);
    const codes = (await readTable()).rows.map((r) => r.code);
    return (codes.includes('142 Soil & Concrete Tests') && codes.includes('03 05 13 00-0016') && !codes.includes('142-02 Soil & Concrete Tests')) || codes.join(' | ');
  });

  await check('An approved change order line with no cost code is projected at its own amount, so the margin does not move', async () => {
    await openBudget(P3);
    const tilesBefore = await readTiles();
    await page.goto(`${base}/#/p/${P3}/changeOrders/new`);
    await page.locator('#f-title').fill('Budget test uncoded change');
    await page.locator('#f-status').selectOption('Approved');
    await page.locator('#f-markupPct').fill('0');
    await page.locator('#f-lineItems').getByRole('button', { name: 'Add row' }).click();
    await page.locator('#f-lineItems-0-description').fill('Extra work, code to follow');
    await page.locator('#f-lineItems-0-qty').fill('1');
    await page.locator('#f-lineItems-0-unitCost').fill('20000');
    await page.getByRole('button', { name: /^Create / }).first().click();
    await page.waitForURL(/\/changeOrders\/(?!new)[^/]+$/);
    await settle();
    await openBudget(P3);
    const tilesAfter = await readTiles();
    const row = await readRow('(no cost code)');
    if (!row || row.approved !== 20000 || row.revised !== 20000 || row.projected !== 20000 || row.variance !== 0) return `row: ${JSON.stringify(row)}`;
    if (!near(money(tile(tilesAfter, 'Revised contract').value), money(tile(tilesBefore, 'Revised contract').value) + 20000)) return 'contract did not grow';
    if (await page.locator('[data-estimate]').count()) return 'marked as an estimate with no uncoded commitments';
    return money(tile(tilesAfter, 'Projected margin').value) === money(tile(tilesBefore, 'Projected margin').value) || `margin went from ${tile(tilesBefore, 'Projected margin').value} to ${tile(tilesAfter, 'Projected margin').value}`;
  });
  await check('A commitment with no cost code gets its own row and is not added to projected cost a second time', async () => {
    await openBudget(P3);
    const before = (await readTable()).total;
    await page.goto(`${base}/#/p/${P3}/commitments/new`);
    await page.locator('#f-title').fill('Budget test commitment');
    await page.locator('#f-companyId').selectOption('co_roof');
    await page.locator('#f-status').selectOption('Executed');
    await page.locator('#f-originalValue').fill('500000');
    await page.getByRole('button', { name: /^Create / }).first().click();
    await page.waitForURL(/\/commitments\/(?!new)[^/]+$/);
    await settle();
    await openBudget(P3);
    const table = await readTable();
    const row = table.rows.find((r) => r.code === '(no cost code)');
    if (!row || row.group !== 'Other' || row.committed !== 500000) return `row: ${JSON.stringify(row)}`;
    if (row.unbudgeted) return 'the no cost code row is offered a budget line';
    if (row.projected !== 20000 || !near(table.total.projected, before.projected, 2)) return `projected cost went from ${before.projected} to ${table.total.projected} (row ${row.projected})`;
    if (!near(table.total.committed, before.committed + 500000, 2)) return `committed total ${table.total.committed}`;
    const note = (await (await openRow('(no cost code)')).innerText()).replace(/\s+/g, ' ');
    return (
      /These items have no cost code.*\$500,000 of the commitments is counted against the open budget of subcontract, material and equipment cost codes that have nothing committed yet/.test(note) || `detail reads "${note.slice(0, 260)}"`
    );
  });
  await check('While commitments have no cost code, the margin tile and the total row say the figure is an estimate', async () => {
    const margin = tile(await readTiles(), 'Projected margin');
    if (!/Estimate: \$500,000 of commitments have no cost code/.test(margin.sub)) return `tile reads "${margin.sub}"`;
    const total = await page.locator('tr[data-total] td.pin').innerText();
    return /Estimate: \$500,000 of commitments have no cost code/.test(total) || `total row reads "${total}"`;
  });
  await shot('09a-estimate-desktop', { fullPage: true });
  await check('Commitments with no cost code are never set against the company’s own labour or general conditions', async () => {
    // Push the uncoded commitments past all the open subcontract, material and equipment budget: the rest must
    // show in projected cost, not disappear into the superintendent, PM, permits and general conditions lines.
    const before = await readTable();
    const OWN = ['60-05 Bonds', '103-05 General Conditions', '106-05 Permits', '500-05 Superintendent', '550-05 PM', 'GC - Bond (1%)', '01 Temporary fencing'];
    const open = (r) => (r.committed || r.pendingCommit || r.group === 'Profit' || r.code === '(no cost code)' ? 0 : Math.max(0, r.projected - r.invoiced));
    const ownOpen = before.rows.filter((r) => OWN.includes(r.code)).reduce((sum, r) => sum + open(r), 0);
    const boughtOpen = before.rows.filter((r) => !OWN.includes(r.code)).reduce((sum, r) => sum + open(r), 0) + 20000; // + the uncoded change order line
    if (!(ownOpen > 0)) return 'the roof job has no open general conditions budget to test with';
    await page.goto(`${base}/#/p/${P3}/commitments/new`);
    await page.locator('#f-title').fill('Budget test second commitment');
    await page.locator('#f-companyId').selectOption('co_roof');
    await page.locator('#f-status').selectOption('Executed');
    await page.locator('#f-originalValue').fill('300000');
    await page.getByRole('button', { name: /^Create / }).first().click();
    await page.waitForURL(/\/commitments\/(?!new)[^/]+$/);
    await settle();
    await openBudget(P3);
    const table = await readTable();
    const row = table.rows.find((r) => r.code === '(no cost code)');
    const want = 20000 + 800000 - Math.min(800000, boughtOpen);
    if (!near(row.projected, want, 2)) return `row projected ${row.projected}, expected ${want} (open bought-out budget ${boughtOpen}, own ${ownOpen})`;
    return near(table.total.projected, before.total.projected + 800000 - 500000 - (Math.min(800000, boughtOpen) - 500000), 2) || `total projected ${table.total.projected}`;
  });
  await check('A cost code that only a change order uses is listed with no budget line, without the red Unbudgeted flag', async () => {
    await page.goto(`${base}/#/p/${P3}/changeOrders/new`);
    await page.locator('#f-title').fill('Budget test steel');
    await page.locator('#f-lineItems').getByRole('button', { name: 'Add row' }).click();
    await page.locator('#f-lineItems input[role="combobox"]').first().fill('5120-01 Structural Steel');
    await page.locator('#f-lineItems-0-description').fill('Added lintel');
    await page.locator('#f-lineItems-0-qty').fill('1');
    await page.locator('#f-lineItems-0-unitCost').fill('2000');
    await page.getByRole('button', { name: /^Create / }).first().click();
    await page.waitForURL(/\/changeOrders\/(?!new)[^/]+$/);
    await settle();
    await openBudget(P3);
    const row = await readRow('5120-01 Structural Steel');
    if (!row || row.group !== 'Subcontractors' || row.pendingCO !== 2200 || !row.unbudgeted) return `row: ${JSON.stringify(row)}`;
    const label = await page.locator(`${rowSel('5120-01 Structural Steel')} td.pin`).innerText();
    if (!/No budget line/.test(label) || /Unbudgeted/.test(label)) return `label reads "${label}"`;
    return (await (await openRow('5120-01 Structural Steel')).getByRole('button', { name: 'Create budget line' }).count()) === 1 || 'no offer to create the line';
  });

  await check('The smaller picker inside table rows searches, picks and changes the distribution code', async () => {
    await page.goto(`${base}/#/p/${P1}/changeOrders/new`);
    await page.locator('#f-title').waitFor();
    await page.locator('#f-lineItems').getByRole('button', { name: 'Add row' }).click();
    const cell = page.locator('#f-lineItems input[role="combobox"]').first();
    await cell.click();
    await list.waitFor();
    const heading = (await list.innerText()).split('\n')[0];
    if (heading !== "On this project's budget") return `first heading is "${heading}"`;
    await cell.pressSequentially('1550', { delay: 15 });
    const first = (await list.getByRole('option').first().innerText()).replace(/\s+/g, ' ');
    if (!/^15500-01 HVAC On budget/.test(first)) return `first option is "${first}"`;
    await shot('10-picker-in-table-desktop', { top: false });
    await cell.press('ArrowDown');
    await cell.press('Enter');
    if ((await cell.inputValue()) !== '15500-01 HVAC') return `value is "${await cell.inputValue()}"`;
    await page.locator('#f-lineItems').getByLabel('Distribution code').first().selectOption('02');
    return (await cell.inputValue()) === '15500-02 HVAC' || `after changing: "${await cell.inputValue()}"`;
  });
  await check('A change order saved with a picked cost code lands on that budget row as pending', async () => {
    const cell = page.locator('#f-lineItems input[role="combobox"]').first();
    await page.locator('#f-lineItems').getByLabel('Distribution code').first().selectOption('01');
    if ((await cell.inputValue()) !== '15500-01 HVAC') return `value is "${await cell.inputValue()}"`;
    await page.locator('#f-title').fill('Budget test change order');
    await page.locator('#f-lineItems-0-description').fill('Added diffuser');
    await page.locator('#f-lineItems-0-qty').fill('1');
    await page.locator('#f-lineItems-0-unitCost').fill('1000');
    await page.getByRole('button', { name: /^Create / }).first().click();
    await page.waitForURL(/\/changeOrders\/(?!new)[^/]+$/);
    await page.waitForTimeout(mode === 'team' ? 600 : 100);
    await openBudget(P1);
    const before = t0.rows.find((r) => r.code === '15500-01 HVAC');
    const row = await readRow('15500-01 HVAC');
    return row.pendingCO > before.pendingCO || `pending change orders ${row.pendingCO}, was ${before.pendingCO}`;
  });

  /* ---------- 7. a budget line's own page ---------- */

  await check('A budget line page reads sensibly: title, invoices with a total, and the worked-out figures', async () => {
    await openBudget(P1);
    await (await openRow('156-02 Dumpsters')).getByRole('link', { name: 'Open the budget line' }).click();
    await page.locator('h1', { hasText: '156-02 Dumpsters' }).waitFor();
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    for (const want of ['Sub / vendor North Branch Site Rentals', 'Original budget $14,000', 'Invoices on this line $15,700', 'Invoiced to date $15,700', '% complete 113%', 'Remaining -$1,700', 'D-48811', 'Invoice no.', 'Total $15,700.00'])
      if (!text.includes(want)) return `page does not show "${want}"`;
    return true;
  });
  await shot('11-budget-line-page-desktop', { fullPage: true });
  await check('A profit line page shows no % complete, the same as the Budget page', async () => {
    await openBudget(P1);
    await (await openRow('95000-05 Projected Profit')).getByRole('link', { name: 'Open the budget line' }).click();
    await page.locator('h1', { hasText: '95000-05 Projected Profit' }).waitFor();
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    return (text.includes('% complete —') && !text.includes('% complete 0%')) || 'page shows a % complete for profit';
  });
  await check('The typed % complete on the budget line form stays within 0 to 100', async () => {
    const id = page.url().split('/').pop();
    await page.goto(`${base}/#/p/${P1}/budget/${id}/edit`);
    const pct = page.locator('#f-percentComplete');
    await pct.fill('150');
    if ((await pct.inputValue()) !== '100') return `150 became "${await pct.inputValue()}"`;
    await pct.fill('-5');
    await page.locator('#f-notes').click();
    const low = await pct.inputValue();
    await page.getByRole('link', { name: 'Cancel' }).first().click();
    await page.waitForURL((u) => !String(u).endsWith('/edit'));
    await page.locator('h1:not(:has-text("Edit "))').first().waitFor();
    return low === '0' || `-5 became "${low}"`;
  });
  await check('A credit never shows a negative % complete', async () => {
    await openBudget(P1);
    const detail = await openRow('4200-01 Masonry');
    await detail.getByRole('button', { name: 'Add invoice' }).click();
    await page.fill('#inv-amount', '-500.55');
    await page.fill('#inv-note', 'Test credit');
    await page.keyboard.press('Enter');
    await toast('Invoice added to 4200-01 Masonry');
    const row = await readRow('4200-01 Masonry');
    const ok = row.invoiced < 0 && row.percent === 0;
    const line = detail.locator('[data-invoice]', { hasText: 'Test credit' });
    await line.getByRole('button', { name: /^Remove invoice/ }).click();
    await line.getByRole('button', { name: 'Yes, remove' }).click();
    await toast('Invoice removed from 4200-01 Masonry');
    return ok || `row shows ${row.invoiced} invoiced and ${row.percent}%`;
  });
  await check('Changing only the status on the edit form keeps the date already on the item, and stamps today only when it is empty', async () => {
    // The edit form saves only the fields changed on it; a new status stamps its date unless one is sent.
    await page.goto(`${base}/#/p/${P3}/changeOrders/new`);
    await page.locator('#f-title').fill('Budget test status date');
    await page.locator('#f-status').selectOption('Pending Pricing');
    await page.locator('#f-dateSubmitted').fill('2026-09-15');
    await page.locator('#f-markupPct').fill('0');
    await page.getByRole('button', { name: /^Create / }).first().click();
    await page.waitForURL(/\/changeOrders\/(?!new)[^/]+$/);
    const href = page.url();
    const editStatus = async (status) => {
      await page.goto(`${href}/edit`);
      await page.locator('#f-status').selectOption(status);
      await page.getByRole('button', { name: 'Save changes' }).first().click();
      await page.waitForURL((u) => !String(u).endsWith('/edit'));
      await settle();
      await page.reload();
      await page.goto(`${href}/edit`);
      await page.locator('#f-status').waitFor();
      return { submitted: await page.locator('#f-dateSubmitted').inputValue(), approved: await page.locator('#f-dateApproved').inputValue() };
    };
    const submitted = await editStatus('Submitted');
    if (submitted.submitted !== '2026-09-15') return `Submitted date became ${submitted.submitted}`;
    const d = new Date();
    const todayIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const approved = await editStatus('Approved');
    await page.getByRole('link', { name: 'Cancel' }).first().click();
    await page.waitForURL((u) => !String(u).endsWith('/edit'));
    return (approved.submitted === '2026-09-15' && approved.approved === todayIso) || `after approving: submitted ${approved.submitted}, approved ${approved.approved}`;
  });

  /* ---------- 8. phone ---------- */

  await page.setViewportSize(PHONE);
  await openBudget(P1);
  await check('Phone: the page itself does not scroll sideways', async () => {
    const [doc, win] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    return doc <= win || `page is ${doc}px wide on a ${win}px screen`;
  });
  await check('Phone: the table scrolls sideways and the cost code column stays in view', async () => {
    const scroller = page.locator('[data-budget-scroller]');
    const [client, scroll] = await scroller.evaluate((el) => [el.clientWidth, el.scrollWidth]);
    if (!(scroll > client)) return 'table does not need to scroll';
    const pin = page.locator(`${rowSel('15500-01 HVAC')} td.pin`);
    const before = await pin.boundingBox();
    await scroller.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await page.waitForTimeout(150);
    const after = await pin.boundingBox();
    const variance = await page.locator(`${rowSel('15500-01 HVAC')} td[data-col="variance"]`).boundingBox();
    if (!near(before.x, after.x, 1)) return `cost code column moved from ${before.x} to ${after.x}`;
    if (!(variance.x + variance.width <= PHONE.width + 1 && variance.x >= after.x + after.width - 1)) return 'last column is not visible beside the cost code';
    const label = await pin.innerText();
    return /Midwest Mechanical/.test(label) || 'sub / vendor is not shown under the cost code';
  });
  await shot('12-budget-phone-scrolled-light', { top: false });
  await check('Phone: the column headings stay in view under the app bar, lined up with the columns, when the table is scrolled', async () => {
    const scroller = page.locator('[data-budget-scroller]');
    if (await page.locator('[data-budget-floating-header]').count()) return 'headings copied before the table is scrolled';
    await page.locator(rowSel('9650-01 Resilient Flooring')).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(200);
    const down = await floatingHeadings();
    if (!down) return 'no headings in view after scrolling down';
    if (!near(down.top, down.bar, 1)) return `headings at ${down.top}, app bar ends at ${down.bar}`;
    if (!near(down.pin[0], down.pin[1], 1) || !near(down.invoiced[0], down.invoiced[1], 1)) return `not lined up: ${JSON.stringify(down)}`;
    await scroller.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await page.waitForTimeout(200);
    const side = await floatingHeadings();
    await shot('12a-budget-phone-scrolled-headings-light', { top: false });
    if (!near(side.pin[0], side.pin[1], 1) || !near(side.variance[0], side.variance[1], 1)) return `not lined up after scrolling sideways: ${JSON.stringify(side)}`;
    await scroller.evaluate((el) => el.scrollTo({ left: 0 }));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    return (await page.locator('[data-budget-floating-header]').count()) === 0 || 'headings copy stays after scrolling back up';
  });
  await check('Phone: the remove invoice button is a comfortable size to tap', async () => {
    const detail = await openRow('156-02 Dumpsters');
    const b = await detail.locator('[data-invoice] button').first().boundingBox();
    await page.locator(`${rowSel('156-02 Dumpsters')} button[aria-expanded]`).click();
    return (b.width >= 38 && b.height >= 38) || `button is ${b.width}x${b.height}`;
  });
  await check('Phone: an opened row fits the screen with its actions', async () => {
    await page.locator('[data-budget-scroller]').evaluate((el) => el.scrollTo({ left: 0 }));
    const detail = await openRow(GC);
    const boxNow = await detail.boundingBox();
    if (boxNow.x < -1 || boxNow.x + boxNow.width > PHONE.width + 1) return `detail spans ${boxNow.x} to ${boxNow.x + boxNow.width}`;
    const button = await detail.getByRole('button', { name: 'Add invoice' }).boundingBox();
    return (button.x >= 0 && button.x + button.width <= PHONE.width) || 'Add invoice is off screen';
  });
  await check('Phone: the invoice dialog fits and saves by touch-sized buttons', async () => {
    await page.locator(detailSel(GC)).getByRole('button', { name: 'Add invoice' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add invoice' });
    await dialog.waitFor();
    const b = await dialog.boundingBox();
    if (b.x < 0 || b.x + b.width > PHONE.width + 1) return `dialog spans ${b.x} to ${b.x + b.width}`;
    await shot('13-add-invoice-phone-light', { top: false });
    await theme('dark');
    await shot('14-add-invoice-phone-dark', { top: false });
    await theme('light');
    const save = await dialog.getByRole('button', { name: 'Add invoice' }).boundingBox();
    if (save.height < 36) return `save button is only ${save.height}px tall`;
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });
    return true;
  });
  await shot('15-row-open-phone-light', { fullPage: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot('16-budget-phone-light', { fullPage: true });
  await theme('dark');
  await shot('17-budget-phone-dark', { fullPage: true });
  await check('Dark theme is applied from the system setting', async () => {
    const [r, g, b] = await page.evaluate(() => (getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g) || []).slice(0, 3).map(Number));
    return r + g + b < 200 || `background is rgb(${r}, ${g}, ${b})`;
  });
  await check('Phone: the cost code box inside a change order line is wide enough to read', async () => {
    await page.goto(`${base}/#/p/${P1}/changeOrders/new`);
    await page.locator('#f-title').waitFor();
    await page.locator('#f-lineItems').getByRole('button', { name: 'Add row' }).click();
    const cell = page.locator('#f-lineItems input[role="combobox"]').first();
    await cell.click();
    await cell.pressSequentially('masonry', { delay: 15 });
    await cell.press('Enter');
    const [width, client, scroll] = await cell.evaluate((el) => [el.getBoundingClientRect().width, el.clientWidth, el.scrollWidth]);
    if ((await cell.inputValue()) !== '4200-01 Masonry') return `value is "${await cell.inputValue()}"`;
    await cell.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'start' }));
    await shot('17a-picker-in-table-phone-dark', { top: false });
    return (width >= 170 && scroll <= client + 1) || `box is ${width}px wide, text needs ${scroll}px`;
  });
  await check('Phone: the picker list stays on screen', async () => {
    await page.goto(`${base}/#/p/${P1}/budget/new`);
    await box.waitFor();
    await box.click();
    await box.pressSequentially('paint', { delay: 15 });
    await list.waitFor();
    const b = await list.boundingBox();
    await shot('18-picker-phone-dark', { top: false });
    if (b.x < 0 || b.x + b.width > PHONE.width + 1) return `list spans ${b.x} to ${b.x + b.width}`;
    const first = (await list.getByRole('option').first().innerText()).replace(/\s+/g, ' ');
    return /^9900-01 Paint & Wallcover/.test(first) || `first option is "${first}"`;
  });
  await theme('light');
  await page.setViewportSize(DESKTOP);

  /* ---------- done ---------- */

  await check('No errors in the browser console', () => errors.length === 0 || errors.join(' ; '));
  await browser.close();
  console.log(`\n${passed} passed, ${failed} failed (${mode === 'team' ? 'team build' : 'single-user build'})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.log(`FAIL The test run stopped early -- ${String(e && e.message ? e.message : e).split('\n')[0]}`);
  console.log(`\n${passed} passed, ${failed + 1} failed`);
  process.exit(1);
});
