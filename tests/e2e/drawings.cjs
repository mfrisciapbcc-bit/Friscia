#!/usr/bin/env node
/*
 * End-to-end checks for the drawing sheet viewer, markups and bulk upload.
 *
 *   node tests/e2e/drawings.cjs BASE_URL [SCREENSHOT_DIR] [--stress]
 *
 * BASE_URL is a running build of the app: the single-user build (npm run build, vite preview) or
 * the team-mode test build (npm run build:teamtest); the script works out which it is.
 * Prints one PASS or FAIL line per check and exits non-zero if any check fails or the browser
 * logs an unexpected error. With a SCREENSHOT_DIR it also saves desktop and phone screenshots
 * in the light and dark themes. --stress adds a 60-sheet, 40 MB set and a sheet with 300 markups.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const argv = process.argv.slice(2);
const BASE = (argv.find((a) => /^https?:/.test(a)) || '').replace(/\/?$/, '/');
const SHOTS = argv.find((a) => !a.startsWith('--') && !/^https?:/.test(a)) || '';
const STRESS = argv.includes('--stress');
if (BASE === '/') {
  console.error('Usage: node tests/e2e/drawings.cjs BASE_URL [SCREENSHOT_DIR] [--stress]');
  process.exit(2);
}
const FIX = path.join(__dirname, '..', 'fixtures');
const F = {
  single: 'A-101 First Floor Plan.pdf',
  set: 'Riverside Clinic - IFC set.pdf',
  large: 'S-501 Structural Details.pdf',
  png: 'SK-12 Canopy connection sketch.png',
  plotter: 'X-901 Plotter output.pdf',
};
const fixture = (name, as) => ({ name: as || name, mimeType: name.endsWith('.png') ? 'image/png' : 'application/pdf', buffer: fs.readFileSync(path.join(FIX, name)) });
const SHEET = { w: 36 * 72, h: 24 * 72 }; // the 24x36 fixture, in PDF points

let passed = 0;
let failed = 0;
const errors = [];
let TEAM = false;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail !== undefined ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})` : ''}`);
  }
  return !!ok;
}

async function section(name, fn) {
  try {
    await fn();
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: stopped early: ${String((e && e.message) || e).split('\n')[0]}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 8000, every = 100) {
  const t0 = Date.now();
  for (;;) {
    let v;
    try {
      v = await fn();
    } catch {
      v = false;
    }
    if (v) return v;
    if (Date.now() - t0 > timeout) return false;
    await sleep(every);
  }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

/* ---------- getting into the app ---------- */

function watch(page, who, requests) {
  page.on('pageerror', (e) => errors.push(`${who} page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${who} console error: ${m.text()}`);
  });
  if (requests) page.on('request', (r) => requests.push(r.url()));
}

async function signIn(page, email, password) {
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForSelector('#login-email', { state: 'detached', timeout: 8000 });
}

async function link(page, name) {
  await go(page, '#/settings');
  // Someone who signed up with their name is put in the directory automatically.
  if (!(await until(() => page.locator('#link-name').count(), 1500))) return;
  await page.fill('#link-name', name);
  await page.fill('#link-title', 'Project Manager');
  await page.fill('#link-newco', 'Test Builders LLC');
  await page.getByRole('button', { name: 'Link me' }).click();
  await page.getByText('In the directory as').waitFor({ timeout: 8000 });
}

/** A fresh browser profile with the app open and the demo projects in place. */
async function openApp(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true, ...opts });
  const page = await ctx.newPage();
  const requests = [];
  watch(page, opts.who || 'page', requests);
  await page.goto(BASE);
  await page.waitForSelector('#login-email, main', { timeout: 15000 });
  let userName = 'Alex Rivera';
  if (await page.locator('#login-email').count()) {
    TEAM = true;
    userName = 'Mike Test';
    await signIn(page, 'admin@example.com', 'password123');
    await link(page, userName);
    await page.getByRole('button', { name: 'Load demo projects' }).click();
  }
  await until(async () => (await readDrawings(page)).length >= 18, 15000);
  await sleep(300);
  return { ctx, page, requests, userName };
}

async function go(page, hash) {
  await page.goto(BASE + hash);
  await page.waitForSelector('main', { timeout: 10000 });
  await sleep(250);
}

/** The project's drawings as saved: from the single-user store, or from the stand-in team database. */
function readDrawings(page, projectId = 'p_library') {
  return page.evaluate((pid) => {
    const fake = localStorage.getItem('fake-supabase-db');
    if (fake) {
      return JSON.parse(fake)
        .tables.records.filter((r) => r.tool === 'drawings' && r.project_id === pid)
        .map((r) => ({ ...r.data, id: r.id }));
    }
    const d = JSON.parse(localStorage.getItem('groundwork:data:v1') || 'null');
    return d ? d.records.drawings.filter((r) => r.projectId === pid) : [];
  }, projectId);
}
const drawing = async (page, id) => (await readDrawings(page)).find((r) => r.id === id);
/** The drawing once what was just done has been saved (the single-user build saves a moment after each change). */
async function saved(page, id, test, timeout = 6000) {
  await until(async () => {
    const r = await drawing(page, id);
    return !!r && test(r);
  }, timeout);
  return (await drawing(page, id)) || {};
}
const markupsOf = async (page, id) => ((await drawing(page, id)) || {}).markups || [];
const bySheet = async (page, number, status = 'Current') => (await readDrawings(page)).find((r) => r.sheetNumber === number && (!status || r.status === status));

/** Is an uploaded file still stored? (IndexedDB in both builds.) */
function fileStored(page, id) {
  return page.evaluate(
    (id) =>
      new Promise((resolve) => {
        const fake = !!localStorage.getItem('fake-supabase-db');
        const req = indexedDB.open(fake ? 'fake-supabase-files' : 'groundwork-files', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('files');
        req.onerror = () => resolve(false);
        req.onsuccess = () => {
          const get = req.result.transaction('files', 'readonly').objectStore('files').get(id);
          get.onsuccess = () => resolve(!!get.result);
          get.onerror = () => resolve(false);
        };
      }),
    id,
  );
}

/* ---------- the sheet on screen ---------- */

const idle = (page, timeout = 30000) => page.waitForSelector('.gw-stage[data-idle="1"]', { timeout });

function geom(page) {
  return page.evaluate(() => {
    const host = document.querySelector('.gw-stage');
    const paper = host.firstElementChild;
    const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(paper.style.transform) || [0, 0, 0];
    const r = host.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      x: +m[1],
      y: +m[2],
      pw: parseFloat(paper.style.width),
      ph: parseFloat(paper.style.height),
      zoom: +host.dataset.zoom,
      fit: host.dataset.fit,
      shown: +host.dataset.markupsShown,
      detailK: +host.dataset.detailK,
      detailPixels: +host.dataset.detailPixels,
      canvases: [...host.querySelectorAll('canvas')].map((c) => c.width * c.height),
    };
  });
}
/** Where a point of the sheet (in page units) is on screen. */
async function at(page, px, py, W = SHEET.w) {
  const g = await geom(page);
  const s = g.pw / W;
  return { x: g.left + g.x + px * s, y: g.top + g.y + py * s, s };
}
async function drag(page, from, to, steps = 8) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 3, from.y + (to.y - from.y) / 3, { steps: Math.max(1, Math.floor(steps / 2)) });
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}
/** Drag between two points of the sheet given in page units. */
async function dragSheet(page, a, b, W = SHEET.w, steps = 8) {
  const p0 = await at(page, a[0], a[1], W);
  const p1 = await at(page, b[0], b[1], W);
  await drag(page, p0, p1, steps);
}
const tool = (page, name) => page.getByRole('toolbar', { name: 'Markup tools' }).getByRole('button', { name, exact: true }).click();

function inkPixel(page, pt) {
  return page.evaluate(
    ({ x, y }) =>
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const c = document.querySelector('canvas[data-layer="markups"]');
            const r = c.getBoundingClientRect();
            const k = c.width / r.width;
            resolve([...c.getContext('2d').getImageData(Math.round((x - r.left) * k), Math.round((y - r.top) * k), 1, 1).data]);
          }),
        ),
      ),
    pt,
  );
}
/** How much of the sheet picture is ink (dark pixels), and a fingerprint of it. */
function sheetInk(page) {
  return page.evaluate(() => {
    const c = document.querySelector('.gw-stage').children[1];
    if (!c.width) return { dark: 0, hash: 0, w: 0, h: 0 };
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    let hash = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 128) {
        dark++;
        hash = (hash * 31 + i) >>> 0;
      }
    }
    return { dark, hash, w: c.width, h: c.height };
  });
}

async function dropFiles(page, selector, files) {
  const data = files.map((f) => ({ name: f.name, type: f.mimeType, b64: f.buffer.toString('base64') }));
  await page.evaluate(
    ({ selector, data }) => {
      const dt = new DataTransfer();
      for (const f of data) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      const el = document.querySelector(selector) || document.body;
      for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    },
    { selector, data },
  );
}

/** Put a file on a drawing that has none, from its page. */
async function attach(page, id, file) {
  await go(page, `#/p/p_library/drawings/${id}`);
  await page.setInputFiles('input[aria-label="Sheet file"]', file);
  await idle(page);
}

const shot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name) });
};

/** A handful of markups of every kind, for screenshots and the phone checks. */
async function sampleMarkups(page) {
  await tool(page, 'Cloud');
  await dragSheet(page, [1250, 420], [1700, 800]);
  await tool(page, 'Arrow');
  await dragSheet(page, [1050, 250], [1300, 480]);
  await tool(page, 'Blue');
  await tool(page, 'Rectangle');
  await dragSheet(page, [420, 950], [800, 1250]);
  await tool(page, 'Highlighter');
  await dragSheet(page, [380, 620], [1000, 620]);
  await tool(page, 'Green');
  await tool(page, 'Pen');
  await dragSheet(page, [1800, 1150], [2050, 1350], SHEET.w, 14);
  await tool(page, 'Red');
  await tool(page, 'Text note');
  let p = await at(page, 1320, 880);
  await page.mouse.click(p.x, p.y);
  await page.fill('#sheet-note-text', 'Verify door swing clears the casework');
  await page.getByRole('button', { name: 'Add note' }).click();
  await tool(page, 'Pinned comment');
  p = await at(page, 620, 480);
  await page.mouse.click(p.x, p.y);
  await page.fill('#sheet-note-text', 'Confirm ceiling height at the soffit');
  await page.getByRole('button', { name: 'Add pin' }).click();
  p = await at(page, 1950, 700);
  await page.mouse.click(p.x, p.y);
  await page.fill('#sheet-note-text', 'Is this wall rated? Detail 3/A-501 shows 1 hour.');
  await page.getByRole('button', { name: 'Add pin' }).click();
  await tool(page, 'Move the sheet');
}

/* ---------- desktop: viewer, markups, panel, export ---------- */

async function desktopFlow(browser) {
  const { ctx, page, requests, userName } = await openApp(browser, { who: 'desktop' });
  await go(page, '#/p/p_library/drawings');
  check('PDF engine is not downloaded for the drawing log', !requests.some((u) => /readSheets|pdf\.worker/.test(u)));

  const a101 = await bySheet(page, 'A-101');
  await go(page, `#/p/p_library/drawings/${a101.id}`);
  check(
    'A drawing with no PDF shows its details, a drop zone and a button to add the file',
    (await page.getByText('No PDF for this sheet yet').count()) === 1 && (await page.getByRole('button', { name: 'Choose a file' }).count()) === 1 && (await page.locator('dl').getByText('Architectural').count()) === 1 && (await page.locator('[data-drop-zone]').count()) === 1,
  );

  await page.setInputFiles('input[aria-label="Sheet file"]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a drawing') });
  check('A file that is not a PDF, PNG or JPEG is turned away with a plain message', await page.getByRole('dialog', { name: "This file can't be used" }).getByText("isn't a PDF, PNG or JPEG").isVisible());
  await page.getByRole('button', { name: 'OK' }).click();
  await page.setInputFiles('input[aria-label="Sheet file"]', { name: 'damaged.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 this is not really a pdf') });
  check('A damaged PDF is reported instead of breaking the page', await until(() => page.getByRole('dialog', { name: "This file can't be used" }).getByText('damaged').isVisible(), 10000));
  await page.getByRole('button', { name: 'OK' }).click();

  await dropFiles(page, '[data-drop-zone]', [fixture(F.single)]);
  await idle(page);
  const rec = await saved(page, a101.id, (r) => !!r.sheetFile);
  check('Dropping a PDF on the drop zone attaches it to the drawing', rec.sheetFile && rec.sheetFile.name === F.single && rec.sheetPage === 1, rec.sheetFile);

  let ink = await sheetInk(page);
  check('The sheet is drawn (not a blank page)', ink.dark > 2000, ink);
  const head = (await page.locator('[data-sheet-viewer] header').first().innerText()).replace(/\s+/g, ' ');
  check('Header shows sheet number, title, revision, status, set and issue date', /A-101/.test(head) && /Level 1 floor plan/.test(head) && /Rev\s*2/.test(head) && /Current/.test(head) && /Bulletin 2/.test(head) && /Issued /.test(head), head);

  // Toolbar buttons are named and have tooltips.
  const unnamed = await page.evaluate(() => [...document.querySelectorAll('[data-sheet-viewer] button, [data-sheet-viewer] a')].filter((b) => !(b.getAttribute('aria-label') || b.textContent.trim())).length);
  const untitled = await page.evaluate(() => [...document.querySelectorAll('[role="toolbar"] button')].filter((b) => !b.title || !b.getAttribute('aria-label')).length);
  check('Every toolbar button has an accessible name and a tooltip', unnamed === 0 && untitled === 0, { unnamed, untitled });

  /* zoom, pan, fit */
  let g0 = await geom(page);
  check('The sheet opens fitted to the space under the header', g0.fit === 'sheet' && g0.pw <= g0.width && g0.ph <= g0.height && g0.x >= 0 && g0.y >= 0 && g0.top > 100, g0);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await idle(page);
  let g = await geom(page);
  const label = await page.locator('[data-zoom-percent]').innerText();
  check('Zoom in button zooms in and the percentage follows', g.zoom > g0.zoom && label.trim() === `${g.zoom}%`, { before: g0.zoom, after: g.zoom, label });
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await idle(page);
  check('Zoom out button zooms back out', near((await geom(page)).zoom, g0.zoom, 1));

  const anchor = await at(page, 1300, 860);
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.wheel(0, -400);
  await idle(page);
  g = await geom(page);
  const after = await at(page, 1300, 860);
  check('Mouse wheel zooms about the pointer', g.zoom > g0.zoom * 1.3 && near(after.x, anchor.x, 2) && near(after.y, anchor.y, 2), { zoom: g.zoom, dx: after.x - anchor.x, dy: after.y - anchor.y });

  await page.getByRole('button', { name: 'Fit width', exact: true }).click();
  await idle(page);
  g = await geom(page);
  check('Fit width fills the width of the viewer', g.fit === 'width' && near(g.pw, g.width - 48, 3), { fit: g.fit, pw: g.pw, width: g.width });
  await page.getByRole('button', { name: 'Fit sheet', exact: true }).click();
  await idle(page);
  g = await geom(page);
  check('Fit sheet shows the whole sheet again', g.fit === 'sheet' && near(g.zoom, g0.zoom, 1));

  await tool(page, 'Move the sheet');
  await drag(page, { x: g.left + 300, y: g.top + 300 }, { x: g.left + 420, y: g.top + 360 });
  let g2 = await geom(page);
  check('Dragging in hand mode moves the sheet', near(g2.x - g.x, 120, 2) && near(g2.y - g.y, 60, 2), { dx: g2.x - g.x, dy: g2.y - g.y });

  await tool(page, 'Pen');
  await page.locator('.gw-stage').focus();
  await page.keyboard.down('Space');
  await drag(page, { x: g.left + 300, y: g.top + 300 }, { x: g.left + 240, y: g.top + 280 });
  await page.keyboard.up('Space');
  const g3 = await geom(page);
  check('Holding space and dragging moves the sheet even with a drawing tool chosen', near(g3.x - g2.x, -60, 2) && (await markupsOf(page, a101.id)).length === 0, { dx: g3.x - g2.x });
  await page.keyboard.press('0');
  await idle(page);

  /* every markup tool */
  const count = async () => (await markupsOf(page, a101.id)).length;
  const last = async () => (await markupsOf(page, a101.id)).slice(-1)[0];
  const tolerance = 8; // one screen pixel is about four page units at this zoom
  const drawn = [];
  const shapes = [
    ['Pen', 'pen', [300, 300], [700, 520]],
    ['Highlighter', 'highlight', [300, 700], [900, 700]],
    ['Line', 'line', [1000, 300], [1400, 500]],
    ['Arrow', 'arrow', [1000, 700], [1400, 900]],
    ['Rectangle', 'rect', [1600, 300], [2000, 600]],
    ['Ellipse', 'ellipse', [1600, 800], [2000, 1100]],
    ['Cloud', 'cloud', [300, 1000], [800, 1400]],
  ];
  for (const [name, kind, a, b] of shapes) {
    const before = await count();
    await tool(page, name);
    await dragSheet(page, a, b, SHEET.w, kind === 'pen' ? 40 : 8);
    await until(async () => (await count()) === before + 1, 4000);
    const m = await last();
    const ok = m && m.kind === kind && near(m.pts[0], a[0], tolerance) && near(m.pts[1], a[1], tolerance) && near(m.pts[m.pts.length - 2], b[0], tolerance) && near(m.pts[m.pts.length - 1], b[1], tolerance);
    check(`${name} tool draws a ${kind} markup where the pointer went, in page coordinates`, ok, m && { kind: m.kind, pts: m.pts.slice(0, 2).concat(m.pts.slice(-2)) });
    if (m) drawn.push(m);
  }
  const pen = drawn.find((m) => m.kind === 'pen');
  check('Freehand strokes are thinned out before saving', pen && pen.pts.length / 2 <= 240 && pen.pts.length / 2 < 30, pen && pen.pts.length / 2);
  const all = await markupsOf(page, a101.id);
  check('Coordinates are rounded to a tenth of a page unit', all.every((m) => m.pts.every((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-6)));
  check('Markups are red by default and record who made them and when', all.every((m) => m.color === 'red' && typeof m.by === 'string' && m.by.length > 0 && !isNaN(Date.parse(m.at))), all[0]);

  await tool(page, 'Text note');
  let p = await at(page, 1000, 1200);
  await page.mouse.click(p.x, p.y);
  await page.locator('#sheet-note-text').waitFor();
  await page.fill('#sheet-note-text', 'Verify door swing');
  await page.getByRole('button', { name: 'Add note' }).click();
  await until(async () => (await last()).kind === 'text');
  let m = await last();
  check('Text note tool places a note with the typed words', m.kind === 'text' && m.text === 'Verify door swing' && near(m.pts[0], 1000, tolerance) && near(m.pts[1], 1200, tolerance), m);

  await tool(page, 'Pinned comment');
  p = await at(page, 1300, 400);
  await page.mouse.click(p.x, p.y);
  await page.fill('#sheet-note-text', 'Confirm ceiling height');
  await page.keyboard.press('Control+Enter');
  await until(async () => (await last()).kind === 'pin');
  p = await at(page, 1500, 1300);
  await page.mouse.click(p.x, p.y);
  await page.fill('#sheet-note-text', 'Is this wall rated?');
  await page.getByRole('button', { name: 'Add pin' }).click();
  await until(async () => (await markupsOf(page, a101.id)).filter((x) => x.kind === 'pin').length === 2);
  const pins = (await markupsOf(page, a101.id)).filter((x) => x.kind === 'pin');
  check('Pinned comments are numbered and keep their notes', pins.length === 2 && pins[0].num === 1 && pins[1].num === 2 && pins[0].text === 'Confirm ceiling height' && pins[1].text === 'Is this wall rated?', pins);

  // Keyboard only: choose the pin tool with its letter, place it in the middle of the view with Enter.
  await page.locator('.gw-stage').focus();
  await page.keyboard.press('n');
  await page.keyboard.press('Enter');
  await page.locator('#sheet-note-text').waitFor();
  await page.keyboard.type('Placed from the keyboard');
  await page.keyboard.press('Control+Enter');
  await until(async () => (await markupsOf(page, a101.id)).filter((x) => x.kind === 'pin').length === 3);
  m = await last();
  check('A pinned comment can be placed and written with the keyboard alone', m.kind === 'pin' && m.num === 3 && m.text === 'Placed from the keyboard', m);

  /* colours and weights */
  await tool(page, 'Blue');
  await tool(page, 'Thin line');
  await tool(page, 'Line');
  await dragSheet(page, [2100, 300], [2400, 300]);
  await until(async () => (await last()).color === 'blue');
  const thin = await last();
  await tool(page, 'Thick line');
  await dragSheet(page, [2100, 400], [2400, 400]);
  await until(async () => (await last()).pts[1] > 350);
  const thick = await last();
  check('Colour and line weight choices apply to new markups', thin.color === 'blue' && thick.color === 'blue' && thick.size > thin.size * 2, { thin: thin.size, thick: thick.size });
  const colours = await page.getByRole('group', { name: 'Colour' }).getByRole('button').allTextContents();
  const colourNames = await page.getByRole('group', { name: 'Colour' }).getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  check('Five colours (red, blue, green, orange, black) and three line weights are offered', colours.length === 5 && colourNames.join() === 'Red,Blue,Green,Orange,Black' && (await page.getByRole('group', { name: 'Line weight' }).getByRole('button').count()) === 3, colourNames);
  await tool(page, 'Red');
  await tool(page, 'Medium line');

  /* the markups show on the sheet */
  const onRect = await at(page, 1800, 300);
  let px = await inkPixel(page, onRect);
  check('Markups are painted over the sheet', px[3] > 150 && px[0] > 150 && px[2] < 110, px);

  /* undo and redo */
  let n = await count();
  await page.locator('.gw-stage').focus();
  await page.keyboard.press('Control+z');
  const undone = await until(async () => (await count()) === n - 1, 3000);
  await page.keyboard.press('Control+Shift+z');
  const redone = await until(async () => (await count()) === n, 3000);
  check('Ctrl+Z undoes the last markup and Shift+Ctrl+Z brings it back', undone && redone);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  const undone2 = await until(async () => (await count()) === n - 1, 3000);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  check('Undo and redo buttons do the same', undone2 && (await until(async () => (await count()) === n, 3000)));

  /* select, move, delete */
  await tool(page, 'Select a markup');
  await page.mouse.click(onRect.x, onRect.y);
  check('Clicking a markup with the select tool selects it', await page.getByRole('group', { name: 'Selected markup' }).isVisible());
  const rectBefore = (await markupsOf(page, a101.id)).find((x) => x.kind === 'rect');
  await drag(page, onRect, { x: onRect.x + 40, y: onRect.y + 30 });
  await until(async () => (await markupsOf(page, a101.id)).find((x) => x.kind === 'rect').pts[0] !== rectBefore.pts[0]);
  const rectAfter = (await markupsOf(page, a101.id)).find((x) => x.kind === 'rect');
  check('Dragging a selected markup moves it', near(rectAfter.pts[0] - rectBefore.pts[0], 40 / onRect.s, 3) && near(rectAfter.pts[1] - rectBefore.pts[1], 30 / onRect.s, 3) && near(rectAfter.pts[2] - rectBefore.pts[2], 40 / onRect.s, 3), { dx: rectAfter.pts[0] - rectBefore.pts[0], want: 40 / onRect.s });

  await page.locator('.gw-stage').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await until(async () => (await markupsOf(page, a101.id)).find((x) => x.kind === 'rect').pts[1] !== rectAfter.pts[1]);
  const nudged = (await markupsOf(page, a101.id)).find((x) => x.kind === 'rect');
  await page.keyboard.press('Control+z');
  await until(async () => (await markupsOf(page, a101.id)).find((x) => x.kind === 'rect').pts[0] === rectAfter.pts[0]);
  const unnudged = (await markupsOf(page, a101.id)).find((x) => x.kind === 'rect');
  check('Arrow keys nudge the selected markup, and one undo takes the nudges back', near(nudged.pts[0] - rectAfter.pts[0], 16 / onRect.s, 1) && near(nudged.pts[1] - rectAfter.pts[1], 8 / onRect.s, 1) && unnudged.pts[0] === rectAfter.pts[0] && unnudged.pts[1] === rectAfter.pts[1], { nudged: nudged.pts, back: unnudged.pts });

  n = await count();
  await page.keyboard.press('Delete');
  const deleted = await until(async () => (await count()) === n - 1 && !(await markupsOf(page, a101.id)).some((x) => x.kind === 'rect'), 3000);
  await page.keyboard.press('Control+z');
  check('Delete key removes the selected markup, and undo restores it', deleted && (await until(async () => (await markupsOf(page, a101.id)).some((x) => x.kind === 'rect'), 3000)));

  const onLine = await at(page, 1200, 400);
  await page.mouse.click(onLine.x, onLine.y);
  await page.getByRole('group', { name: 'Selected markup' }).waitFor();
  n = await count();
  await page.getByRole('button', { name: 'Delete the selected markup' }).click();
  check('The delete button removes the selected markup', await until(async () => (await count()) === n - 1 && !(await markupsOf(page, a101.id)).some((x) => x.kind === 'line' && x.color === 'red'), 3000));

  /* editing a text note on the sheet */
  const note = (await markupsOf(page, a101.id)).find((x) => x.kind === 'text');
  const onNote = await at(page, note.pts[0] + 20, note.pts[1] + 12);
  await page.mouse.dblclick(onNote.x, onNote.y);
  await page.locator('#sheet-note-text').waitFor();
  const prefilled = await page.inputValue('#sheet-note-text');
  await page.fill('#sheet-note-text', 'Verify door swing clears the casework');
  await page.getByRole('button', { name: 'Save note' }).click();
  await until(async () => (await markupsOf(page, a101.id)).find((x) => x.kind === 'text').text.includes('casework'));
  const edited = (await markupsOf(page, a101.id)).find((x) => x.kind === 'text');
  check('Double-clicking a text note opens it for editing', prefilled === 'Verify door swing' && edited.text === 'Verify door swing clears the casework' && !!edited.editedAt, edited);

  /* hide and show */
  const onArrow = await at(page, 1200, 800); // the middle of the arrow
  await page.getByRole('toolbar', { name: 'Markup tools' }).getByRole('switch', { name: 'Show markups' }).click();
  await until(async () => (await geom(page)).shown === 0, 2000);
  px = await inkPixel(page, onArrow);
  const hiddenOk = (await geom(page)).shown === 0 && px[3] === 0;
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await until(async () => (await geom(page)).shown > 0, 2000);
  px = await inkPixel(page, onArrow);
  check('The switch hides every markup and shows them again', hiddenOk && px[3] > 100 && px[0] > 150 && (await geom(page)).shown === (await count()), { px, shown: (await geom(page)).shown });

  /* side panel */
  const panel = page.locator('#sheet-panel');
  const panelText = (await panel.innerText()).replace(/\s+/g, ' ');
  check('Side panel lists pinned comments with number, note, author and date', /Pinned comments \(3\)/.test(panelText) && /Confirm ceiling height/.test(panelText) && panelText.includes(userName) && /\d{4}/.test(panelText), panelText.slice(0, 300));
  check('Side panel lists the other markups by type', /Other markups/.test(panelText) && /Cloud/.test(panelText) && /Ellipse/.test(panelText) && /Highlighter/.test(panelText) && /Arrow/.test(panelText));

  await panel.getByRole('button', { name: /Pin 2:/ }).click();
  await sleep(700);
  await idle(page);
  g = await geom(page);
  const pin2 = await at(page, 1500, 1300);
  check('Choosing a pin in the panel centres it on the sheet and selects it', near(pin2.x, g.left + g.width / 2, 4) && near(pin2.y, g.top + g.height / 2, 4) && (await panel.locator('li[aria-current="true"]').count()) === 1, { x: pin2.x - g.left - g.width / 2, y: pin2.y - g.top - g.height / 2 });

  await panel.getByRole('button', { name: 'Edit the note on pin 1' }).click();
  await panel.locator('textarea').fill('Confirm ceiling height at the soffit');
  await panel.getByRole('button', { name: 'Save note' }).click();
  check("A pin's note can be edited from the panel", await until(async () => (await markupsOf(page, a101.id)).some((x) => x.kind === 'pin' && x.text === 'Confirm ceiling height at the soffit'), 3000));

  n = await count();
  await panel.getByRole('button', { name: 'Delete highlighter' }).click();
  check('Any markup can be deleted from the panel', await until(async () => (await count()) === n - 1 && !(await markupsOf(page, a101.id)).some((x) => x.kind === 'highlight'), 3000));

  await panel.getByRole('switch', { name: 'Show markups on the sheet' }).click();
  const hiddenFromPanel = await until(async () => (await geom(page)).shown === 0, 2000);
  await panel.getByRole('switch', { name: 'Show markups on the sheet' }).click();
  check('The panel has its own switch to hide and show markups', hiddenFromPanel && (await until(async () => (await geom(page)).shown > 0, 2000)));

  await panel.getByRole('tab', { name: /Comments/ }).click();
  await panel.locator('#comment-text').fill('Reviewed with the architect on site.');
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  const commented = await until(async () => ((await drawing(page, a101.id)).comments || []).some((c) => c.kind === 'comment' && c.text === 'Reviewed with the architect on site.'), 4000);
  check("The drawing's comment thread lives in the panel", commented && (await panel.getByText('Reviewed with the architect on site.').isVisible()) && (await panel.getByRole('tab', { name: 'Comments (1)' }).count()) === 1);
  await panel.getByRole('tab', { name: /Markups/ }).click();

  const wBefore = (await geom(page)).width;
  await panel.getByRole('button', { name: 'Close markups and comments' }).click();
  await sleep(200);
  const wClosed = (await geom(page)).width;
  await page.getByRole('button', { name: /Markups and comments/ }).click();
  await sleep(200);
  check('The side panel collapses and opens again', wClosed > wBefore + 300 && (await page.locator('#sheet-panel').isVisible()), { wBefore, wClosed });

  await page.keyboard.press('Escape');
  await tool(page, 'Move the sheet');
  await page.getByRole('button', { name: 'Fit sheet', exact: true }).click();
  await idle(page);
  await shot(page, 'desktop-light-viewer.png');

  /* staying sharp */
  await page.locator('[data-zoom-percent]').click();
  await idle(page);
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await idle(page);
  g = await geom(page);
  const wantK = (g.zoom / 100) * (96 / 72);
  check('Zoomed in, the visible part is redrawn at screen resolution', g.zoom >= 380 && near(g.detailK, wantK, wantK * 0.03), { zoom: g.zoom, detailK: g.detailK, wantK });
  check('No canvas grows with the zoom', Math.max(...g.canvases) <= 12_100_000 && g.canvases.reduce((a, b) => a + b, 0) < 20_000_000, g.canvases);
  await shot(page, 'desktop-light-zoomed.png');
  await page.locator('.gw-stage').focus();
  await page.keyboard.press('0');
  await idle(page);

  /* reload: everything was saved */
  n = await count();
  await page.reload();
  await idle(page);
  check('Markups are still there after reloading the page', (await geom(page)).shown === n && n >= 9, { shown: (await geom(page)).shown, n });

  /* download marked-up copy */
  const arrow = (await markupsOf(page, a101.id)).find((x) => x.kind === 'arrow');
  let [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name: 'Download marked-up copy' }).click()]);
  const pngPath = await dl.path();
  const png = fs.readFileSync(pngPath);
  const pw = png.readUInt32BE(16);
  const ph = png.readUInt32BE(20);
  check('Download marked-up copy saves a PNG at print resolution', /marked up\.png$/.test(dl.suggestedFilename()) && png.slice(1, 4).toString() === 'PNG' && pw >= 4000 && pw * ph <= 16_100_000 && near(pw / ph, SHEET.w / SHEET.h, 0.01), { name: dl.suggestedFilename(), pw, ph });
  const k = pw / SHEET.w;
  const samples = await page.evaluate(
    async ({ b64, pts }) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = document.createElement('canvas');
      c.width = 1;
      c.height = 1;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      const out = pts.map(([x, y]) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.drawImage(bmp, Math.round(x), Math.round(y), 1, 1, 0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      });
      bmp.close();
      return out;
    },
    {
      b64: png.toString('base64'),
      pts: [
        [((arrow.pts[0] + arrow.pts[2]) / 2) * k, ((arrow.pts[1] + arrow.pts[3]) / 2) * k], // the middle of the arrow
        [1500 * k, 1300 * k], // the middle of pin 2
        [40 * k, 40 * k], // blank margin of the sheet
      ],
    },
  );
  const redish = (d) => d[0] > 150 && d[1] < 110 && d[2] < 110;
  check('The marked-up copy has the markups burned in over the sheet', redish(samples[0]) && redish(samples[1]) && samples[2][0] > 240 && samples[2][1] > 240, samples);

  /* download original */
  await page.getByRole('button', { name: 'Sheet actions' }).click();
  [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download original' }).click()]);
  const original = fs.readFileSync(await dl.path());
  check('Download original gives back the uploaded file unchanged', dl.suggestedFilename() === F.single && original.equals(fs.readFileSync(path.join(FIX, F.single))));

  /* print */
  await page.evaluate(() => {
    window.__printed = 0;
    window.print = () => {
      window.__printed++;
      const img = document.querySelector('.gw-print-sheet img');
      window.__printState = { marked: document.body.classList.contains('gw-printing-sheet'), ready: !!img && img.complete, width: img ? img.naturalWidth : 0 };
    };
  });
  await page.getByRole('button', { name: 'Print', exact: true }).click();
  await page.waitForFunction(() => window.__printed === 1, null, { timeout: 60000 });
  const state = await page.evaluate(() => window.__printState);
  await page.emulateMedia({ media: 'print' });
  const paper = await page.evaluate(() => {
    const holder = document.querySelector('.gw-print-sheet');
    const img = holder.querySelector('img');
    const r = img.getBoundingClientRect();
    return { root: getComputedStyle(document.getElementById('root')).display, holder: getComputedStyle(holder).display, w: r.width, h: r.height, vw: window.innerWidth };
  });
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
  const pages = (pdf.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  const box = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/.exec(pdf);
  await page.emulateMedia({ media: null });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  const tidy = await page.evaluate(() => !document.querySelector('.gw-print-sheet') && !document.body.classList.contains('gw-printing-sheet'));
  check('Print sends only the sheet with its markups to the printer, on one landscape page', state.marked && state.ready && state.width >= 4000 && paper.root === 'none' && paper.holder !== 'none' && paper.w > 300 && pages === 1 && box && +box[1] > +box[2] && tidy, { state, paper, pages, box: box && box.slice(1), tidy });
  await page.locator('.gw-stage').focus();
  await page.keyboard.press('Control+p');
  check('Ctrl+P prints the sheet the same way', !!(await page.waitForFunction(() => window.__printed === 2, null, { timeout: 60000 }).catch(() => null)));
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));

  /* header actions and moving between sheets */
  const editHref = await page.getByRole('link', { name: 'Edit details' }).first().getAttribute('href');
  const backHref = await page.getByRole('link', { name: 'Back to the drawing log' }).getAttribute('href');
  check('Edit details and the way back to the drawing log point at the right pages', editHref.endsWith(`/p/p_library/drawings/${a101.id}/edit`) && backHref.endsWith('/p/p_library/drawings'), { editHref, backHref });

  const order = [];
  const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const everyone = await readDrawings(page);
  let guard = 0;
  // Walk back to the first sheet, then forward through all of them.
  while ((await page.getByRole('link', { name: /^Previous sheet/ }).count()) && guard++ < 40) {
    await page.getByRole('link', { name: /^Previous sheet/ }).click();
    await sleep(150);
  }
  guard = 0;
  for (;;) {
    const id = page.url().split('/').pop();
    order.push(everyone.find((r) => r.id === id));
    if (!(await page.getByRole('link', { name: /^Next sheet/ }).count()) || guard++ > 40) break;
    await page.getByRole('link', { name: /^Next sheet/ }).click();
    await sleep(150);
  }
  const sorted = order.every((r, i) => i === 0 || collate.compare(order[i - 1].sheetNumber, r.sheetNumber) <= 0);
  check('Previous and next step through every drawing of the project in sheet-number order', order.length === everyone.length && order.every(Boolean) && new Set(order.map((r) => r.id)).size === everyone.length && sorted, order.map((r) => r && r.sheetNumber).join(' '));

  /* replace with a picture */
  await go(page, `#/p/p_library/drawings/${a101.id}`);
  await idle(page);
  const oldFile = (await drawing(page, a101.id)).sheetFile.id;
  const drawnOn = await markupsOf(page, a101.id);
  check('Every markup records the size of the sheet it was drawn on', drawnOn.length === n && drawnOn.every((m) => Array.isArray(m.sheet) && m.sheet[0] === SHEET.w && m.sheet[1] === SHEET.h), drawnOn.map((m) => m.sheet));
  await page.getByRole('button', { name: 'Sheet actions' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Replace PDF' }).click()]);
  // The picture is 1200 x 800 pixels, where the PDF was 2592 x 1728 points: the same shape, a different size.
  const PNG = { w: 1200, h: 800 };
  await chooser.setFiles(fixture(F.png));
  await until(async () => (await drawing(page, a101.id)).sheetFile.name === F.png, 8000);
  await idle(page);
  await sleep(300);
  ink = await sheetInk(page);
  const replaced = await drawing(page, a101.id);
  check('Replace PDF swaps the file (a PNG works too)', replaced.sheetFile.name === F.png && ink.dark > 500 && replaced.markups.length === n && (await geom(page)).shown === n, { file: replaced.sheetFile.name, dark: ink.dark });
  check('The replaced file is removed from storage', await until(async () => !(await fileStored(page, oldFile)), 4000));
  const notice = page.locator('[data-resized-notice]');
  check('A sheet of a different size says its markups were scaled to fit', (await notice.isVisible()) && new RegExp(`${n} markups were made on a sheet of a different size`).test(await notice.innerText()), await notice.count());
  // Where the rectangle sits on screen: scaled with the sheet, so it still frames the same part of the drawing.
  const rectOld = drawnOn.find((m) => m.kind === 'rect');
  const kx = PNG.w / SHEET.w;
  const ky = PNG.h / SHEET.h;
  const corner = await at(page, rectOld.pts[2] * kx, ((rectOld.pts[1] + rectOld.pts[3]) / 2) * ky, PNG.w);
  const edge = await inkPixel(page, corner);
  check('Markups follow the sheet: a rectangle is drawn where the same part of the new sheet is', edge[3] > 150, { edge, at: [rectOld.pts[2] * kx, ((rectOld.pts[1] + rectOld.pts[3]) / 2) * ky] });
  await shot(page, 'desktop-light-image-sheet.png');
  await notice.getByRole('button', { name: 'Keep them here' }).click();
  const kept = await saved(page, a101.id, (r) => (r.markups || []).every((m) => m.sheet && m.sheet[0] === PNG.w));
  const moved = drawnOn.every((m) => {
    const k = (kept.markups || []).find((x) => x.id === m.id);
    return k && k.pts.length === m.pts.length && k.pts.every((v, i) => near(v, m.pts[i] * (i % 2 ? ky : kx), 0.11)) && k.pts.every((v, i) => v >= -20 && v <= (i % 2 ? PNG.h : PNG.w) + 20);
  });
  check('Keeping them saves every markup at its place on the new sheet, for everybody', kept.markups.length === n && moved && !(await notice.count()), kept.markups && kept.markups.map((m) => [m.kind, m.pts.slice(0, 4)]));

  /* a PDF with several pages on one drawing */
  const a201 = await bySheet(page, 'A-201');
  await go(page, `#/p/p_library/drawings/${a201.id}`);
  await page.setInputFiles('input[aria-label="Sheet file"]', fixture(F.set));
  const ask = page.getByRole('dialog', { name: 'Which page is this sheet?' });
  await ask.waitFor({ timeout: 15000 });
  const guess = await ask.locator('#sheet-page-number').inputValue();
  await sleep(600);
  await shot(page, 'desktop-light-which-page.png');
  await ask.getByRole('button', { name: /^Use page/ }).click();
  await idle(page);
  const multi = await saved(page, a201.id, (r) => !!r.sheetFile);
  const headText = (await page.locator('[data-sheet-viewer] header').first().innerText()).replace(/\s+/g, ' ');
  check('Adding a PDF with several pages asks which page, and finds the sheet by its number', guess === '3' && multi.sheetPage === 3 && headText.includes(`Page 3 of ${F.set}`), { guess, page: multi.sheetPage });

  /* delete */
  await page.getByRole('button', { name: 'Sheet actions' }).click();
  await page.getByRole('button', { name: 'Delete drawing' }).click();
  await page.getByRole('button', { name: 'Yes, delete' }).click();
  await page.waitForURL(/#\/p\/p_library\/drawings$/);
  check('Delete drawing asks first, then removes the drawing and returns to the log', await until(async () => !(await drawing(page, a201.id)), 4000));
  check('Its PDF is deleted with it when no other drawing uses the file', await until(async () => !(await fileStored(page, multi.sheetFile.id)), 4000));

  const d101 = await bySheet(page, 'D-101');
  await go(page, `#/p/p_library/drawings/${d101.id}`);
  await shot(page, 'desktop-light-nofile.png');
  await page.getByRole('button', { name: 'Delete drawing' }).click();
  await page.getByRole('button', { name: 'Yes, delete' }).click();
  await page.waitForURL(/#\/p\/p_library\/drawings$/);
  check('A drawing without a PDF can be deleted from its page too', await until(async () => !(await drawing(page, d101.id)), 4000));

  /* a missing file is explained */
  const s101 = await bySheet(page, 'S-101');
  await attach(page, s101.id, fixture(F.large));
  const lost = (await saved(page, s101.id, (r) => !!r.sheetFile)).sheetFile.id;
  g = await geom(page);
  const big = { w: 48 * 72, h: 36 * 72 };
  check('A 36x48 sheet opens fitted to the viewer', g.fit === 'sheet' && near(g.pw / g.ph, big.w / big.h, 0.01));
  await page.locator('[data-zoom-percent]').click();
  await idle(page);
  for (let i = 0; i < 7; i++) await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await idle(page);
  g = await geom(page);
  const want = 8 * (96 / 72);
  check('A 36x48 sheet at 800% is sharp without a giant canvas', g.zoom === 800 && near(g.detailK, want, want * 0.03) && Math.max(...g.canvases) <= 12_100_000, { zoom: g.zoom, detailK: g.detailK, canvases: g.canvases });
  ink = await page.evaluate(() => {
    const host = document.querySelector('.gw-stage');
    const c = [...host.querySelectorAll('canvas')].find((x, i) => i > 0 && i < 3 && x.style.display === 'block');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 128) dark++;
    return { dark, w: c.width, h: c.height };
  });
  check('The sharp picture covers what is on screen', ink.w >= g.width - 2 && ink.h >= g.height - 2, ink);
  await shot(page, 'desktop-light-large-800.png');
  // Zoom out and straight back in: stale pictures are dropped and the view settles sharp.
  await page.mouse.move(g.left + 200, g.top + 200);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, i < 3 ? 300 : -300);
  await idle(page);
  g = await geom(page);
  check('After a burst of zooming the view settles sharp again', near(g.detailK, (g.zoom / 100) * (96 / 72), g.detailK * 0.03) && Math.max(...g.canvases) <= 12_100_000, { zoom: g.zoom, detailK: g.detailK });

  await page.evaluate(
    (id) =>
      new Promise((resolve) => {
        const fake = !!localStorage.getItem('fake-supabase-db');
        const req = indexedDB.open(fake ? 'fake-supabase-files' : 'groundwork-files', 1);
        req.onsuccess = () => {
          const tx = req.result.transaction('files', 'readwrite');
          tx.objectStore('files').delete(id);
          tx.oncomplete = () => resolve();
        };
      }),
    lost,
  );
  const quiet = errors.length;
  await page.reload();
  const explained = await until(() => page.getByRole('alert').getByText("This sheet can't be shown").isVisible(), 10000);
  check('A drawing whose file has gone missing says so and offers to replace it', explained && (await page.getByRole('alert').getByRole('button', { name: 'Replace PDF' }).isVisible()));
  // The stand-in team storage answers a missing file with a logged 4xx; that is expected here.
  errors.length = quiet;

  await ctx.close();
}

/* ---------- sheets straight from a plotter, and sheet numbers written differently ---------- */

async function plotterFlow(browser) {
  const { ctx, page } = await openApp(browser, { who: 'plotter' });
  const fetched = [];
  ctx.on('response', (r) => fetched.push({ url: r.url(), status: r.status() }));
  const e101 = await bySheet(page, 'E-101');
  await attach(page, e101.id, fixture(F.plotter));
  const ink = await sheetInk(page);
  check('A sheet plotted without embedded fonts is drawn with its lettering', ink.dark > 1500, ink);
  const from = (part) => fetched.find((f) => f.url.includes(part));
  const font = from('standard_fonts/FoxitSymbol');
  const cmap = from('cmaps/UniGB-UCS2-H');
  check(
    'The standard fonts and character maps it needs come from the app’s own folder',
    font && cmap && font.status === 200 && cmap.status === 200 && font.url.startsWith(`${BASE}pdfjs/`) && cmap.url.startsWith(`${BASE}pdfjs/`),
    { font, cmap },
  );
  await shot(page, 'desktop-light-plotter-fonts.png');

  // A note typed right at the edge of the sheet is slid back so none of it is off the paper.
  await tool(page, 'Text note');
  const p = await at(page, 2570, 700);
  await page.mouse.click(p.x, p.y);
  await page.fill('#sheet-note-text', 'Coordinate conduit route with the structural engineer');
  await page.getByRole('button', { name: 'Add note' }).click();
  const note = (await saved(page, e101.id, (r) => (r.markups || []).some((m) => m.kind === 'text'))).markups.find((m) => m.kind === 'text');
  const right = await page.evaluate(() => {
    // The note's right-hand end, read from the markup layer: the last red column on the row through it.
    const c = document.querySelector('canvas[data-layer="markups"]');
    const paper = document.querySelector('.gw-stage').firstElementChild.getBoundingClientRect();
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let last = 0;
    for (let y = 0; y < c.height; y += 2)
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i + 3] > 200 && d[i] > 150 && d[i + 1] < 90) last = Math.max(last, x);
      }
    return { inkRight: r.left + last / k, paperRight: paper.right };
  });
  check('A text note placed at the edge of the sheet is kept on the sheet', note && note.pts[0] < 2570 && right.inkRight <= right.paperRight + 1, { x: note && note.pts[0], ...right });

  // The log and the files don't always write a sheet number the same way.
  const m201 = await bySheet(page, 'M-201');
  const p301 = await bySheet(page, 'P-301');
  await go(page, '#/p/p_library/drawings');
  await page.getByRole('button', { name: 'Upload drawings' }).click();
  await page.setInputFiles('input[aria-label="Drawing files"]', [fixture(F.png, 'M2.01 Level 2 HVAC.png'), fixture(F.png, 'P 301 Roof drainage.png')]);
  await readyToSave(page);
  const rows = await uploadRows(page);
  const row = (name) => rows.find((r) => r.where.includes(name)) || {};
  check('A sheet number written with a dot (M2.01) finds M-201 in the log', row('M2.01').action === `attach:${m201.id}`, row('M2.01'));
  check('A file named with a spaced sheet number (P 301) finds P-301 in the log', row('P 301').action === `attach:${p301.id}` && row('P 301').number === 'P-301', row('P 301'));
  await ctx.close();
}

/* ---------- bulk upload ---------- */

const uploadRows = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-upload-row]')].map((r) => {
      const action = r.querySelector('select[aria-label^="What will happen"]');
      return {
        number: r.querySelector('input[aria-label^="Sheet number"]').value,
        title: r.querySelector('input[aria-label^="Title"]').value,
        discipline: r.querySelector('select[aria-label^="Discipline"]').value,
        revision: r.querySelector('input[aria-label^="Revision"]').value,
        action: action.value,
        actionText: action.selectedOptions[0].textContent,
        where: r.querySelector('input[aria-label^="Sheet number"]').getAttribute('aria-label'),
      };
    }),
  );
/** Titles and actions in the review list whose words don't fit the box they are shown in. */
const clippedInReview = (page) =>
  page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    const out = [];
    for (const el of document.querySelectorAll('[data-upload-row] input[aria-label^="Title"], [data-upload-row] select')) {
      const cs = getComputedStyle(el);
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const text = el.tagName === 'SELECT' ? el.selectedOptions[0].textContent : el.value;
      const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (ctx.measureText(text).width > room + 0.5) out.push(text);
    }
    return out;
  });
const readyToSave = (page) => page.waitForFunction(() => /Save \d+ sheet/.test((document.querySelector('[role="dialog"]') || {}).textContent || ''), null, { timeout: 60000 });

async function uploadFlow(browser) {
  const { ctx, page, requests } = await openApp(browser, { who: 'upload' });
  await go(page, '#/p/p_library/drawings');
  const before = await readDrawings(page);
  await page.getByRole('button', { name: 'Upload drawings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload drawings' });
  await dialog.waitFor();
  check('Opening the upload dialog does not download the PDF engine', !requests.some((u) => /readSheets|pdf\.worker/.test(u)));
  await shot(page, 'desktop-light-upload-empty.png');

  await page.setInputFiles('input[aria-label="Drawing files"]', [
    fixture(F.set),
    fixture(F.single, 'A101_FIRST-FLOOR-PLAN_Rev2.pdf'),
    fixture(F.single, 'S2.1 - Framing Plan.pdf'),
    fixture(F.single, 'scan0004.pdf'),
    fixture(F.png),
    { name: 'damaged.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 nothing useful') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
  ]);
  await readyToSave(page);
  check('The PDF engine is fetched once there is a file to read', requests.some((u) => /readSheets/.test(u)) && requests.some((u) => /pdf\.worker/.test(u)));
  let rows = await uploadRows(page);
  const setRows = rows.filter((r) => r.where.includes(F.set));
  check(
    'Each page of a set becomes a row, with sheet number and title read from the title block',
    setRows.length === 7 &&
      setRows.map((r) => r.number).join() === 'G-001,A-101,A-201,S2.1,M-301,E001,FP-101' &&
      setRows[3].title === 'SECOND FLOOR FRAMING PLAN' &&
      setRows[4].title === 'MECHANICAL SCHEDULES' &&
      setRows[5].title === 'ELECTRICAL LEGEND AND GENERAL NOTES' &&
      setRows[6].title === 'FIRE PROTECTION PLAN',
    setRows.map((r) => `${r.number}: ${r.title}`),
  );
  check('Discipline is guessed from the sheet number prefix', setRows.map((r) => r.discipline).join() === 'General,Architectural,Architectural,Structural,Mechanical,Electrical,Fire Protection', setRows.map((r) => r.discipline));
  check(
    'A sheet whose number is already in the log defaults to attaching its PDF to that drawing',
    setRows[0].action.startsWith('attach:') && setRows[1].action === `attach:${before.find((r) => r.sheetNumber === 'A-101' && r.status === 'Current').id}` && setRows[2].action.startsWith('attach:') && setRows[3].action === 'new' && /^Attach to G-001 rev .*which has no PDF yet$/.test(setRows[0].actionText),
    setRows.map((r) => r.actionText),
  );
  const byFile = (name) => rows.find((r) => r.where.includes(name));
  check(
    'Single-page files take their sheet number and title from the file name',
    byFile('A101_FIRST').number === 'A101' && /^first floor plan$/i.test(byFile('A101_FIRST').title) && byFile('S2.1 - Framing').number === 'S2.1' && byFile('S2.1 - Framing').title === 'Framing Plan' && byFile('S2.1 - Framing').discipline === 'Structural' && byFile(F.png).number === 'SK-12',
    [byFile('A101_FIRST'), byFile('S2.1 - Framing'), byFile(F.png)],
  );
  check('A file name that says nothing falls back to the title block', byFile('scan0004').number === 'A-101' && byFile('scan0004').title === 'FIRST FLOOR PLAN', byFile('scan0004'));
  const text = (await dialog.innerText()).replace(/\s+/g, ' ');
  check('Files that cannot be read are reported and the rest carry on', /damaged\.pdf.*damaged or isn't really a PDF/.test(text) && /notes\.txt.*Not a PDF, PNG or JPEG/.test(text) && rows.length === 11, rows.length);
  await shot(page, 'desktop-light-upload-review.png');
  const clipped = await clippedInReview(page);
  check('On a desktop screen every title, discipline and action in the review list can be read in full', clipped.length === 0, clipped);

  // Two sheets numbered A-101 / A101 would both be new: saving is held until that is sorted out.
  await dialog.getByRole('button', { name: /^Save \d+ sheets?$/ }).click();
  check('Two new sheets with the same number must be fixed before saving', await dialog.getByText(/Two sheets in this upload are numbered/).first().isVisible());
  await dialog.locator('select[aria-label^="What will happen, page 1 of scan0004.pdf"]').selectOption('skip');
  await dialog.locator('input[aria-label^="Sheet number, page 1 of A101_FIRST"]').fill('A-111');
  await dialog.locator('input[aria-label^="Sheet number, page 1 of S2.1 - Framing"]').fill('S2.2');
  await dialog.locator(`input[aria-label="Title, page 4 of ${F.set}"]`).fill('Second floor framing plan');
  await dialog.locator('#upload-set-name').fill('Bulletin 3');
  await dialog.locator('#upload-issue-date').fill('2025-03-03');
  rows = await uploadRows(page);
  check('Rows can be corrected in the review list', rows.find((r) => r.number === 'A-111').action === 'new' && rows.find((r) => r.where.includes('scan0004')).action === 'skip' && !(await dialog.getByText(/Two sheets in this upload are numbered/).count()));
  const summary = await dialog.locator('[data-upload-summary]').innerText();
  check('The review says what will happen before anything is saved', /7 new drawings/.test(summary) && /3 PDFs for drawings already in the log/.test(summary) && /1 skipped/.test(summary), summary);

  await dialog.getByRole('button', { name: 'Save 10 sheets' }).click();
  await dialog.locator('[data-upload-result]').waitFor({ timeout: 60000 });
  const result = await dialog.locator('[data-upload-result]').innerText();
  check('The upload finishes with a count of what was saved', /7 drawings added/.test(result) && /3 PDFs attached/.test(result), result);
  await shot(page, 'desktop-light-upload-done.png');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await until(async () => (await readDrawings(page)).length === before.length + 7, 8000);
  const after = await readDrawings(page);
  const fromSet = after.filter((r) => r.sheetFile && r.sheetFile.name === F.set);
  const pagesOk = fromSet.length === 7 && new Set(fromSet.map((r) => r.sheetFile.id)).size === 1 && fromSet.map((r) => r.sheetPage).sort().join() === '1,2,3,4,5,6,7';
  check('Every sheet of a set points at the same uploaded file, each at its own page', pagesOk && after.length === before.length + 7, { fromSet: fromSet.length, total: after.length - before.length });
  const g001 = after.filter((r) => r.sheetNumber === 'G-001');
  const g001Before = before.find((r) => r.sheetNumber === 'G-001');
  check('An existing drawing gets the PDF attached instead of a duplicate being made', g001.length === 1 && g001[0].id === g001Before.id && g001[0].sheetPage === 1 && g001[0].title === g001Before.title && g001[0].setName === g001Before.setName, g001[0]);
  const s21 = after.find((r) => r.sheetNumber === 'S2.1');
  const a111 = after.find((r) => r.sheetNumber === 'A-111');
  check(
    'New drawings carry the corrected title, the discipline, and the set name and issue date of the batch',
    s21 && s21.title === 'Second floor framing plan' && s21.discipline === 'Structural' && s21.setName === 'Bulletin 3' && s21.issueDate === '2025-03-03' && s21.sheetPage === 4 && s21.status === 'Current' && a111 && a111.revision === '2',
    { s21: s21 && [s21.title, s21.discipline, s21.setName, s21.issueDate, s21.sheetPage], a111: a111 && a111.revision },
  );
  check('Skipped sheets are not added', !after.some((r) => r.sheetFile && r.sheetFile.name === 'scan0004.pdf'));

  /* one failing file doesn't lose the rest */
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.__failUploads = true;
    IDBObjectStore.prototype.put = function (value, key) {
      if (window.__failUploads && ((value && /fail-me/.test(value.name || '')) || /fail-me/.test(String(key)))) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      return put.apply(this, arguments);
    };
  });
  await page.getByRole('button', { name: 'Upload drawings' }).click();
  await page.setInputFiles('input[aria-label="Drawing files"]', [
    fixture(F.single, 'C-101 Grading Plan fail-me.pdf'),
    fixture(F.single, 'C-102 Utility Plan.pdf'),
    fixture(F.single, 'L-101 Planting Plan.pdf'),
    fixture(F.single, 'P-201 Plumbing Risers.pdf'),
    fixture(F.single, 'F-101 Sprinkler Plan.pdf'),
    fixture(F.single, 'G-002 General Notes.pdf'),
  ]);
  await readyToSave(page);
  rows = await uploadRows(page);
  check('Discipline guesses cover civil, landscape, plumbing, fire protection and general sheets', rows.map((r) => r.discipline).join() === 'Civil,Civil,Landscape,Plumbing,Fire Protection,General', rows.map((r) => `${r.number} ${r.discipline}`));
  await dialog.getByRole('button', { name: 'Save 6 sheets' }).click();
  await dialog.locator('[data-upload-result]').waitFor({ timeout: 60000 });
  const failedText = (await dialog.innerText()).replace(/\s+/g, ' ');
  await until(async () => (await readDrawings(page)).length === after.length + 5, 8000);
  let now = await readDrawings(page);
  check('A file that fails to upload is reported, and the others are saved', /5 drawings added/.test(failedText) && /Not uploaded/.test(failedText) && /C-101 Grading Plan fail-me\.pdf/.test(failedText) && now.length === after.length + 5 && !now.some((r) => r.sheetNumber === 'C-101') && now.some((r) => r.sheetNumber === 'L-101'), failedText.slice(0, 200));
  await shot(page, 'desktop-light-upload-failed.png');
  await page.evaluate(() => (window.__failUploads = false));
  await dialog.getByRole('button', { name: /Try the failed file again/ }).click();
  await until(async () => (await readDrawings(page)).some((r) => r.sheetNumber === 'C-101'), 10000);
  now = await readDrawings(page);
  check('The failed file can be tried again without redoing the rest', now.length === after.length + 6 && now.filter((r) => r.sheetNumber === 'C-102').length === 1 && /6 drawings added/.test(await dialog.locator('[data-upload-result]').innerText()), now.length - after.length);
  await dialog.getByRole('button', { name: 'Done' }).click();

  /* dropping files on the log */
  await dropFiles(page, 'main', [fixture(F.large)]);
  await dialog.waitFor();
  await readyToSave(page);
  rows = await uploadRows(page);
  check('Files dropped on the drawing log open the upload with those files', rows.length === 1 && rows[0].number === 'S-501' && rows[0].action.startsWith('attach:'), rows);
  // Closing with unsaved sheets asks first.
  await page.keyboard.press('Escape');
  const asks = await dialog.getByText('Close without saving these 1 sheet?').isVisible();
  await dialog.getByRole('button', { name: 'Keep going' }).click();
  await dialog.getByRole('button', { name: 'Save 1 sheet' }).click();
  await dialog.locator('[data-upload-result]').waitFor({ timeout: 60000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  check('Closing the dialog with unsaved sheets asks before throwing them away', asks && (await until(async () => !!(await bySheet(page, 'S-501')).sheetFile, 5000)));

  /* a new revision of a sheet that already has its PDF and markups */
  const a101 = await bySheet(page, 'A-101');
  const a101File = a101.sheetFile.id;
  const a101Count = (await readDrawings(page)).filter((r) => r.sheetNumber === 'A-101').length;
  await go(page, `#/p/p_library/drawings/${a101.id}`);
  await idle(page);
  await tool(page, 'Rectangle');
  await dragSheet(page, [600, 400], [900, 700]);
  await saved(page, a101.id, (r) => (r.markups || []).length === 1);
  await go(page, '#/p/p_library/drawings');
  await page.getByRole('button', { name: 'Upload drawings' }).click();
  await page.setInputFiles('input[aria-label="Drawing files"]', [fixture(F.single, 'A-101 First Floor Plan Rev 3 (1).pdf'), fixture(F.png, 'SK-3 Roof hatch sketch (1).png')]);
  await readyToSave(page);
  rows = await uploadRows(page);
  const rev3 = rows.find((r) => r.where.includes('Rev 3')) || {};
  const sk3 = rows.find((r) => r.where.includes('SK-3')) || {};
  const choices = await dialog.locator('select[aria-label*="Rev 3"] option').allTextContents();
  const revHint = await dialog.locator('[data-upload-row]').filter({ has: page.locator('select[aria-label*="Rev 3"]') }).locator('[data-upload-hint]').innerText().catch(() => '');
  check(
    'A sheet that already has its PDF comes in as a new revision by default, never over the PDF it has',
    rev3.action === `revise:${a101.id}` && rev3.revision === '3' && rev3.title === a101.title && rev3.actionText === 'New revision of A-101 (rev 2 becomes superseded)' && choices.includes('Replace the PDF on A-101 rev 2'),
    { rev3, choices },
  );
  check('The review says the old revision stays in the log with its PDF and markups', /Rev 2 stays in the log marked Superseded, with its PDF and its 1 markup/.test(revHint), revHint);
  check("Sketches (SK) are filed under General, and a browser's copy number is left out of the title", sk3.number === 'SK-3' && sk3.discipline === 'General' && sk3.title === 'Roof hatch sketch' && sk3.action === 'new', sk3);
  const clipped2 = await clippedInReview(page);
  check('The revision and its action can be read in full', clipped2.length === 0, clipped2);
  await shot(page, 'desktop-light-upload-revision.png');
  await dialog.getByRole('button', { name: 'Save 2 sheets' }).click();
  await dialog.locator('[data-upload-result]').waitFor({ timeout: 60000 });
  const revResult = await dialog.locator('[data-upload-result]').innerText();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await until(async () => (await readDrawings(page)).filter((r) => r.sheetNumber === 'A-101').length === a101Count + 1, 8000);
  const oldRev = await drawing(page, a101.id);
  const newRev = await bySheet(page, 'A-101');
  check(
    'Saving adds the new revision as the current sheet and keeps the old one, its PDF and its markups, as Superseded',
    /1 new revision added/.test(revResult) &&
      oldRev.status === 'Superseded' &&
      oldRev.revision === a101.revision &&
      oldRev.sheetFile.id === a101File &&
      oldRev.markups.length === 1 &&
      newRev && newRev.id !== a101.id && newRev.revision === '3' && newRev.title === a101.title && newRev.sheetFile.name === 'A-101 First Floor Plan Rev 3 (1).pdf' && !(newRev.markups || []).length,
    { revResult, old: [oldRev.status, oldRev.revision, oldRev.sheetFile && oldRev.sheetFile.name], fresh: newRev && [newRev.revision, newRev.sheetFile && newRev.sheetFile.name] },
  );

  // Replacing is still there for a PDF that was wrong, and it says what it does.
  const rev3File = newRev.sheetFile.id;
  await page.getByRole('button', { name: 'Upload drawings' }).click();
  await page.setInputFiles('input[aria-label="Drawing files"]', [fixture(F.single, 'A-101 First Floor Plan Rev 4.pdf')]);
  await readyToSave(page);
  rows = await uploadRows(page);
  const defaultRev4 = rows[0] && rows[0].action;
  await dialog.locator('select[aria-label^="What will happen"]').selectOption(`attach:${newRev.id}`);
  const replaceHint = await dialog.locator('[data-upload-hint]').innerText();
  check(
    'Choosing to replace the PDF says the old one is deleted, and takes the revision from the file',
    defaultRev4 === `revise:${newRev.id}` && /The PDF now on A-101 rev 3 is swapped for this one and deleted\..*becomes rev 4/.test(replaceHint) && (await uploadRows(page))[0].revision === '4',
    { defaultRev4, replaceHint },
  );
  await dialog.getByRole('button', { name: 'Save 1 sheet' }).click();
  await dialog.locator('[data-upload-result]').waitFor({ timeout: 60000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  const replacedRev = await saved(page, newRev.id, (r) => r.revision === '4');
  check(
    'Replacing updates the revision and the file, and leaves the superseded revision alone',
    replacedRev.sheetFile.name === 'A-101 First Floor Plan Rev 4.pdf' && (await until(async () => !(await fileStored(page, rev3File)), 4000)) && (await drawing(page, a101.id)).sheetFile.id === a101File,
    replacedRev.sheetFile,
  );

  /* the right page of the set is shown */
  await go(page, `#/p/p_library/drawings/${s21.id}`);
  await idle(page);
  const head4 = (await page.locator('[data-sheet-viewer] header').first().innerText()).replace(/\s+/g, ' ');
  const ink4 = await sheetInk(page);
  const m301 = now.find((r) => r.sheetNumber === 'M-301');
  await page.getByRole('link', { name: /^Next sheet/ }).waitFor();
  await go(page, `#/p/p_library/drawings/${m301.id}`);
  await idle(page);
  const ink5 = await sheetInk(page);
  check("A drawing made from a set shows only its own page of the file", head4.includes(`Page 4 of ${F.set}`) && ink4.dark > 2000 && ink5.dark > 2000 && ink4.hash !== ink5.hash, { head4, ink4, ink5 });

  /* a shared file outlives one of its sheets */
  const shared = m301.sheetFile.id;
  await page.getByRole('button', { name: 'Sheet actions' }).click();
  await page.getByRole('button', { name: 'Delete drawing' }).click();
  await page.getByRole('button', { name: 'Yes, delete' }).click();
  await page.waitForURL(/#\/p\/p_library\/drawings$/);
  await until(async () => !(await drawing(page, m301.id)), 4000);
  await sleep(400);
  check('Deleting one sheet of a set keeps the file the other sheets still use', (await fileStored(page, shared)) && !(await drawing(page, m301.id)));
  await go(page, `#/p/p_library/drawings/${s21.id}`);
  await idle(page);
  check('The other sheets of the set still open', (await sheetInk(page)).dark > 2000);

  await ctx.close();
}

/* ---------- phone ---------- */

async function touch(cdp, type, points) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ x: Math.round(p.x), y: Math.round(p.y), id: p.id ?? i, radiusX: 4, radiusY: 4, force: 0.5 })) });
}
async function swipe(cdp, from, to, steps = 10) {
  await touch(cdp, 'touchStart', [from]);
  for (let i = 1; i <= steps; i++) await touch(cdp, 'touchMove', [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]);
  await touch(cdp, 'touchEnd', []);
}

async function phoneFlow(browser) {
  const { ctx, page } = await openApp(browser, { who: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const cdp = await ctx.newCDPSession(page);
  const a101 = await bySheet(page, 'A-101');
  await go(page, `#/p/p_library/drawings/${a101.id}`);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('Phone: the page for a drawing with no PDF fits the screen', (await overflow()) <= 0 && (await page.getByRole('button', { name: 'Choose a file' }).isVisible()), await overflow());
  await shot(page, 'phone-light-nofile.png');
  await page.setInputFiles('input[aria-label="Sheet file"]', fixture(F.single));
  await idle(page);
  let g = await geom(page);
  check('Phone: the viewer is full width with the side panel closed', near(g.width, 390, 1) && g.left === 0 && (await page.locator('#sheet-panel').count()) === 0 && (await overflow()) <= 0, { width: g.width, left: g.left });
  const bar = await page.evaluate(() => {
    const el = document.querySelector('.gw-toolbar-scroll');
    return { scroll: el.scrollWidth, client: el.clientWidth, h: el.getBoundingClientRect().height };
  });
  check('Phone: the toolbar is one compact row that scrolls sideways', bar.scroll > bar.client + 100 && bar.h <= 56, bar);

  const count = async () => (await markupsOf(page, a101.id)).length;
  await tool(page, 'Pen');
  const z0 = g.zoom;
  await swipe(cdp, { x: 110, y: g.top + 150 }, { x: 260, y: g.top + 260 }, 14);
  await until(async () => (await count()) === 1, 4000);
  const g1 = await geom(page);
  const state = await page.evaluate(() => ({ scrollY: window.scrollY, scale: window.visualViewport.scale }));
  const stroke = (await markupsOf(page, a101.id))[0];
  check('Phone: one finger draws, and the page neither scrolls nor zooms', (await count()) === 1 && stroke.kind === 'pen' && g1.zoom === z0 && g1.x === g.x && g1.y === g.y && state.scrollY === 0 && state.scale === 1, { count: await count(), state });

  // Two fingers with the pen still chosen: the sheet zooms and moves, nothing is drawn.
  const a = { x: 150, y: g.top + 200, id: 0 };
  const b = { x: 240, y: g.top + 260, id: 1 };
  await touch(cdp, 'touchStart', [a]);
  await touch(cdp, 'touchStart', [a, b]);
  for (let i = 1; i <= 10; i++) await touch(cdp, 'touchMove', [{ ...a, x: a.x - 6 * i, y: a.y - 5 * i }, { ...b, x: b.x + 6 * i, y: b.y + 5 * i }]);
  await touch(cdp, 'touchEnd', [{ ...b, x: b.x + 60, y: b.y + 50 }]);
  await touch(cdp, 'touchEnd', []);
  await idle(page);
  const g2 = await geom(page);
  check('Phone: two fingers pinch to zoom without drawing anything', g2.zoom > z0 * 1.8 && (await count()) === 1, { before: z0, after: g2.zoom, count: await count() });
  await touch(cdp, 'touchStart', [a]);
  await touch(cdp, 'touchStart', [a, b]);
  for (let i = 1; i <= 8; i++) await touch(cdp, 'touchMove', [{ ...a, x: a.x + 10 * i }, { ...b, x: b.x + 10 * i }]);
  await touch(cdp, 'touchEnd', []);
  await idle(page);
  const g3 = await geom(page);
  check('Phone: two fingers drag to move the sheet', near(g3.x - g2.x, 80, 4) && near(g3.zoom, g2.zoom, 2) && (await count()) === 1, { dx: g3.x - g2.x });

  await tool(page, 'Move the sheet');
  await swipe(cdp, { x: 200, y: g.top + 200 }, { x: 140, y: g.top + 260 });
  const g4 = await geom(page);
  check('Phone: one finger moves the sheet in hand mode', near(g4.x - g3.x, -60, 3) && near(g4.y - g3.y, 60, 3) && (await count()) === 1);
  await page.getByRole('button', { name: 'Fit sheet', exact: true }).click();
  await idle(page);

  await tool(page, 'Pinned comment');
  const spot = await at(page, 1300, 860);
  await touch(cdp, 'touchStart', [spot]);
  await touch(cdp, 'touchEnd', []);
  await page.locator('#sheet-note-text').waitFor();
  const box = await page.locator('#sheet-note-text').boundingBox();
  g = await geom(page);
  await page.fill('#sheet-note-text', 'Check clearance at this door');
  await shot(page, 'phone-light-note.png');
  await page.getByRole('button', { name: 'Add pin' }).click();
  await until(async () => (await count()) === 2, 4000);
  const pin = (await markupsOf(page, a101.id))[1];
  check('Phone: tapping with the pin tool opens the note at the top of the sheet, clear of the keyboard', pin.kind === 'pin' && pin.text === 'Check clearance at this door' && near(pin.pts[0], 1300, 12) && box.y < g.top + 120 && box.width > 300, { box, pin: pin.pts });

  await page.getByRole('button', { name: /Markups and comments/ }).click();
  await page.locator('#sheet-panel').waitFor();
  await sleep(300);
  const sheetBox = await page.locator('[data-sheet-viewer] aside').boundingBox();
  g = await geom(page);
  check('Phone: the side panel slides up as a sheet over the lower part of the screen', near(sheetBox.width, 390, 1) && sheetBox.y > 300 && near(sheetBox.y + sheetBox.height, 844, 2) && g.height > 120 && (await overflow()) <= 0, { sheetBox, stage: g.height });
  await page.locator('#sheet-panel').getByRole('button', { name: /Pin 1:/ }).click();
  await sleep(700);
  await idle(page);
  g = await geom(page);
  const where = await at(page, pin.pts[0], pin.pts[1]);
  check('Phone: choosing a pin centres it in the part of the sheet still showing', near(where.x, g.left + g.width / 2, 4) && near(where.y, g.top + g.height / 2, 4), { dx: where.x - g.left - g.width / 2, dy: where.y - g.top - g.height / 2 });
  await shot(page, 'phone-light-panel.png');
  await page.locator('#sheet-panel').getByRole('button', { name: 'Close markups and comments' }).click();
  await page.keyboard.press('Escape');
  await tool(page, 'Move the sheet');
  await page.getByRole('button', { name: 'Fit sheet', exact: true }).click();
  await idle(page);
  await sampleMarkups(page);
  await page.getByRole('button', { name: 'Fit width', exact: true }).click();
  await idle(page);
  await shot(page, 'phone-light-viewer.png');

  await page.getByRole('button', { name: 'Sheet actions' }).click();
  const menu = await page.getByRole('menu', { name: 'Sheet actions' }).innerText();
  check('Phone: every sheet action is in the actions menu', ['Edit details', 'Replace PDF', 'Download original', 'Download marked-up copy', 'Print', 'Delete drawing'].every((t) => menu.includes(t)), menu.replace(/\s+/g, ' '));
  await shot(page, 'phone-light-menu.png');
  await page.keyboard.press('Escape');

  await go(page, '#/p/p_library/drawings');
  await page.getByRole('button', { name: 'Upload drawings' }).click();
  await page.setInputFiles('input[aria-label="Drawing files"]', [fixture(F.set), fixture(F.large)]);
  await readyToSave(page);
  const dlg = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    const body = d.querySelector('.overflow-y-auto');
    return { over: body.scrollWidth - body.clientWidth, w: d.getBoundingClientRect().width, page: document.documentElement.scrollWidth - window.innerWidth };
  });
  check('Phone: the upload review fits the screen', dlg.over <= 0 && dlg.w <= 390 && dlg.page <= 0 && (await uploadRows(page)).length === 8, dlg);
  await shot(page, 'phone-light-upload-review.png');
  await ctx.close();
}

/* ---------- team mode: two people on one sheet ---------- */

async function teamFlow(browser) {
  const { ctx, page: A } = await openApp(browser, { who: 'admin' });
  await go(A, '#/team');
  await A.fill('#new-member', 'pm@example.com');
  await A.getByRole('button', { name: 'Add to team' }).click();
  await sleep(500);
  const a101 = await bySheet(A, 'A-101');
  await attach(A, a101.id, fixture(F.single));
  const url = A.url();

  const B = await ctx.newPage();
  watch(B, 'teammate');
  await B.goto(BASE);
  await B.getByRole('button', { name: 'Create an account' }).click();
  await B.fill('#login-name', 'Pam Member');
  await B.fill('#login-email', 'pm@example.com');
  await B.fill('#login-password', 'secret123');
  await B.fill('#login-confirm', 'secret123');
  await B.getByRole('button', { name: 'Create account' }).click();
  await B.waitForSelector('#login-email', { state: 'detached', timeout: 8000 });
  await link(B, 'Pam Member');
  await B.goto(url);
  await idle(B);
  check('Team: a teammate opens the same sheet from the shared file', (await sheetInk(B)).dark > 2000);

  const shown = async (p) => (await geom(p)).shown;
  await tool(B, 'Line');
  await dragSheet(B, [400, 400], [900, 400]);
  check("Team: a teammate's markup appears on my screen without reloading", await until(async () => (await shown(A)) === 1, 5000));
  const panelText = (await A.locator('#sheet-panel').innerText()).replace(/\s+/g, ' ');
  check('Team: the panel shows who made each markup', panelText.includes('Pam Member'), panelText.slice(0, 200));

  // I am half way through a pen stroke when my teammate adds a rectangle.
  await tool(A, 'Pen');
  const from = await at(A, 1200, 600);
  const mid = await at(A, 1500, 800);
  const to = await at(A, 1800, 600);
  await A.mouse.move(from.x, from.y);
  await A.mouse.down();
  await A.mouse.move(mid.x, mid.y, { steps: 12 });
  await tool(B, 'Rectangle');
  await dragSheet(B, [400, 900], [800, 1200]);
  const liveWhileDrawing = await until(async () => (await shown(A)) === 2, 5000);
  await A.mouse.move(to.x, to.y, { steps: 12 });
  await A.mouse.up();
  await until(async () => (await markupsOf(A, a101.id)).length === 3, 5000);
  const mine = (await markupsOf(A, a101.id)).find((m) => m.kind === 'pen');
  const lowest = mine ? Math.max(...mine.pts.filter((_, i) => i % 2 === 1)) : 0;
  check(
    "Team: a teammate's markup arrives while I am drawing, and my stroke is not disturbed",
    liveWhileDrawing && mine && near(mine.pts[0], 1200, 8) && near(mine.pts[1], 600, 8) && near(mine.pts[mine.pts.length - 2], 1800, 8) && near(lowest, 800, 8) && (await until(async () => (await shown(A)) === 3 && (await shown(B)) === 3, 5000)),
    { liveWhileDrawing, pts: mine && mine.pts },
  );

  // Several markups in quick succession: none blink off the sheet while the shared copy catches up.
  await tool(A, 'Line');
  let low = 99;
  let sampling = true;
  const sampler = (async () => {
    let seen = 0;
    while (sampling) {
      const n = await shown(A);
      if (n > seen) seen = n;
      if (n < seen) low = Math.min(low, n - seen);
      await sleep(25);
    }
  })();
  for (let i = 0; i < 5; i++) await dragSheet(A, [1000 + i * 120, 1100], [1080 + i * 120, 1300], SHEET.w, 2);
  await until(async () => (await markupsOf(A, a101.id)).length === 8, 8000);
  await sleep(1200);
  sampling = false;
  await sampler;
  check('Team: markups made quickly one after another all stay on screen and are all saved', low === 99 && (await shown(A)) === 8 && (await markupsOf(A, a101.id)).length === 8 && (await until(async () => (await shown(B)) === 8, 5000)), { low, shown: await shown(A) });

  await tool(B, 'Select a markup');
  const onLine = await at(B, 650, 400);
  await B.mouse.click(onLine.x, onLine.y);
  await B.locator('.gw-stage').focus();
  await B.keyboard.press('Delete');
  check("Team: a teammate's delete takes the markup off my screen too", await until(async () => (await shown(A)) === 7, 5000));

  await A.locator('#sheet-panel').getByRole('tab', { name: /Comments/ }).click();
  await A.locator('#comment-text').fill('Structural to confirm the opening size.');
  await A.locator('#sheet-panel').getByRole('button', { name: 'Comment', exact: true }).click();
  await B.getByRole('button', { name: /Markups and comments/ }).first().click().catch(() => undefined);
  if (!(await B.locator('#sheet-panel').count())) await B.getByRole('button', { name: /Markups and comments/ }).first().click();
  await B.locator('#sheet-panel').getByRole('tab', { name: /Comments/ }).click();
  check('Team: comments on the drawing reach the teammate live', await until(() => B.locator('#sheet-panel').getByText('Structural to confirm the opening size.').isVisible(), 5000));
  await shot(A, 'team-desktop-viewer.png');
  await B.close();

  /* the assistant beside the sheet */
  await ctx.route('**/functions/v1/assistant/**', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify({ ok: true, member: true, admin: true, hasKey: true, keyWorks: null, database: true, models: ['test-model'], limit: 300, usedToday: 0 }),
    }),
  );
  const launcher = A.getByRole('button', { name: /^Open the assistant/ });
  const box = await launcher.boundingBox();
  const onTop = await A.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') || '', { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  check('Team: the Assistant button shows over the sheet viewer', /^Open the assistant/.test(onTop), onTop);
  await launcher.click();
  const assistant = A.getByRole('dialog', { name: 'Assistant' });
  await assistant.waitFor();
  await sleep(400);
  const side = await assistant.boundingBox();
  const viewerBox = await A.locator('[data-sheet-viewer]').boundingBox();
  const panelBox = await A.locator('#sheet-panel').boundingBox();
  check(
    'Team: with the assistant open, the viewer and its markup panel make room for it',
    viewerBox.x + viewerBox.width <= side.x + 1 && panelBox.x + panelBox.width <= side.x + 1 && (await A.getByRole('button', { name: 'Print' }).boundingBox()).x + 10 < side.x,
    { viewer: viewerBox, panel: panelBox, assistant: side },
  );
  await A.locator('.gw-stage').focus();
  const z0 = (await geom(A)).zoom;
  await A.keyboard.press('+');
  const zoomed = await until(async () => (await geom(A)).zoom > z0, 3000);
  await A.keyboard.press('r');
  const rect = await until(() => A.getByRole('toolbar', { name: 'Markup tools' }).getByRole('button', { name: 'Rectangle', exact: true }).getAttribute('aria-pressed').then((v) => v === 'true'), 2000);
  const ask = assistant.getByRole('textbox', { name: 'Message to the assistant' });
  await ask.click();
  await ask.pressSequentially('p+');
  await sleep(200);
  const pen = await A.getByRole('toolbar', { name: 'Markup tools' }).getByRole('button', { name: 'Pen', exact: true }).getAttribute('aria-pressed');
  check('Team: with the assistant open, the sheet keyboard shortcuts still work, and typing in the assistant does not use them', zoomed && rect && pen !== 'true' && (await ask.inputValue()) === 'p+', { zoomed, rect, pen });
  await A.keyboard.press('Escape');
  await go(A, '#/p/p_library/drawings');
  if (!(await assistant.isVisible())) await launcher.click();
  await assistant.waitFor();
  await dropFiles(A, 'main', [fixture(F.single, 'A-102 Second Floor Plan.pdf')]);
  const upload = A.getByRole('dialog', { name: /Upload drawings/ });
  check('Team: files dropped on the drawing log with the assistant open still open the upload', await until(() => upload.isVisible(), 5000));
  if (await upload.isVisible()) {
    await A.keyboard.press('Escape');
    const discard = upload.getByRole('button', { name: /Close without saving|Discard|Yes/ });
    if (await until(() => discard.isVisible(), 1500)) await discard.click();
  }
  await ctx.close();
}

/* ---------- scale ---------- */

async function stressFlow(browser) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-drawings-'));
  execFileSync(process.execPath, [path.join(FIX, 'make-fixtures.cjs'), dir, '--big'], { stdio: 'ignore' });
  const bigPath = path.join(dir, 'big-set.pdf');
  const size = fs.statSync(bigPath).size;
  const { ctx, page } = await openApp(browser, { who: 'stress' });
  await go(page, '#/p/p_library/drawings');
  const before = (await readDrawings(page)).length;
  await page.getByRole('button', { name: 'Upload drawings' }).click();
  let t0 = Date.now();
  await page.setInputFiles('input[aria-label="Drawing files"]', bigPath);
  await readyToSave(page);
  const readMs = Date.now() - t0;
  const rows = await uploadRows(page);
  check(`Stress: a ${(size / 1048576).toFixed(0)} MB set of 60 sheets is read into 60 rows (${(readMs / 1000).toFixed(1)} s)`, size > 38 * 1048576 && rows.length === 60 && rows[0].number === 'A-101' && rows[59].number === 'P-112', { size, rows: rows.length });
  t0 = Date.now();
  await page.getByRole('button', { name: /^Save \d+ sheets$/ }).click();
  await page.locator('[data-upload-result]').waitFor({ timeout: 180000 });
  await page.getByRole('button', { name: 'Done' }).click();
  // In team mode each new drawing is sent to the server in turn: wait for the last one to land.
  await until(async () => (await readDrawings(page)).filter((r) => r.sheetFile && r.sheetFile.name === 'big-set.pdf').length >= 60, 60000);
  const all = await readDrawings(page);
  const creates = rows.filter((r) => r.action === 'new').length;
  check(`Stress: the upload adds ${creates} new drawings and attaches the other ${60 - creates} sheets to drawings already in the log`, creates > 0 && creates < 60 && all.length === before + creates, { added: all.length - before, creates });
  const big = all.filter((r) => r.sheetFile && r.sheetFile.name === 'big-set.pdf');
  check(`Stress: all 60 sheets are saved against one uploaded file (${((Date.now() - t0) / 1000).toFixed(1)} s)`, big.length === 60 && new Set(big.map((r) => r.sheetFile.id)).size === 1, big.length);

  const sheet = big.find((r) => r.sheetPage === 37);
  t0 = Date.now();
  await go(page, `#/p/p_library/drawings/${sheet.id}`);
  await idle(page, 90000);
  const openMs = Date.now() - t0;
  t0 = Date.now();
  await page.getByRole('link', { name: /^Next sheet/ }).click();
  await sleep(100);
  await idle(page, 60000);
  const nextMs = Date.now() - t0;
  check(`Stress: page 37 of the 40 MB set opens (${(openMs / 1000).toFixed(1)} s) and the next sheet reuses the opened file (${(nextMs / 1000).toFixed(1)} s)`, nextMs < openMs && (await sheetInk(page)).dark > 2000, { openMs, nextMs });

  await page.getByRole('link', { name: /^Previous sheet/ }).click();
  await sleep(100);
  await idle(page, 60000);
  await tool(page, 'Line');
  t0 = Date.now();
  for (let i = 0; i < 300; i++) {
    const x = 250 + (i % 30) * 62;
    const y = 250 + Math.floor(i / 30) * 120;
    const p0 = await at(page, x, y);
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    await page.mouse.move(p0.x + 9, p0.y + 22, { steps: 2 });
    await page.mouse.up();
  }
  await until(async () => (await markupsOf(page, sheet.id)).length === 300, 20000);
  const drawMs = Date.now() - t0;
  const n = (await markupsOf(page, sheet.id)).length;
  t0 = Date.now();
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, i % 2 ? 240 : -240);
  await idle(page, 30000);
  const zoomMs = Date.now() - t0;
  const frame = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const host = document.querySelector('.gw-stage');
        const r = host.getBoundingClientRect();
        let frames = 0;
        const t = performance.now();
        const step = () => {
          host.dispatchEvent(new WheelEvent('wheel', { deltaY: frames % 2 ? 40 : -40, clientX: r.left + 300, clientY: r.top + 300, bubbles: true, cancelable: true }));
          if (++frames < 40) requestAnimationFrame(step);
          else resolve((performance.now() - t) / frames);
        };
        requestAnimationFrame(step);
      }),
  );
  check(`Stress: 300 markups on a sheet (drawn in ${(drawMs / 1000).toFixed(1)} s); zooming stays smooth at ${frame.toFixed(1)} ms a frame, settles in ${(zoomMs / 1000).toFixed(1)} s`, n === 300 && (await geom(page)).shown === 300 && frame < 40, { n, frame });
  const bytes = JSON.stringify(await markupsOf(page, sheet.id)).length;
  check(`Stress: 300 markups take ${(bytes / 1024).toFixed(0)} KB in the saved drawing`, bytes < 120 * 1024, bytes);
  await shot(page, 'stress-300-markups.png');
  await ctx.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- screenshots in both themes ---------- */

async function themeShots(browser) {
  for (const scheme of ['dark', 'light']) {
    for (const device of ['desktop', 'phone']) {
      if (scheme === 'light' && device === 'phone') continue; // taken during the phone checks
      const phone = device === 'phone';
      const { ctx, page } = await openApp(browser, { who: `${device}-${scheme}`, colorScheme: scheme, ...(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      const a101 = await bySheet(page, 'A-101');
      const d101 = await bySheet(page, 'D-101');
      await go(page, `#/p/p_library/drawings/${d101.id}`);
      await shot(page, `${device}-${scheme}-nofile.png`);
      await attach(page, a101.id, fixture(F.single));
      await sampleMarkups(page);
      if (phone) {
        await page.getByRole('button', { name: 'Fit width', exact: true }).click();
        await idle(page);
        await shot(page, `${device}-${scheme}-viewer.png`);
        await page.getByRole('button', { name: /Markups and comments/ }).click();
        await sleep(400);
        await shot(page, `${device}-${scheme}-panel.png`);
      } else {
        await tool(page, 'Select a markup');
        const p = await at(page, 1250, 600);
        await page.mouse.click(p.x, p.y);
        await sleep(300);
        await shot(page, `${device}-${scheme}-viewer.png`);
        await page.getByRole('button', { name: 'Sheet actions' }).click();
        await shot(page, `${device}-${scheme}-menu.png`);
        await page.keyboard.press('Escape');
      }
      await go(page, '#/p/p_library/drawings');
      await page.getByRole('button', { name: 'Upload drawings' }).click();
      await page.setInputFiles('input[aria-label="Drawing files"]', [fixture(F.set), fixture(F.single, 'A101_FIRST-FLOOR-PLAN_Rev2.pdf'), { name: 'damaged.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 nothing') }]);
      await readyToSave(page);
      await shot(page, `${device}-${scheme}-upload-review.png`);
      await ctx.close();
    }
  }
  check('Screenshots saved for desktop and phone in light and dark themes', fs.readdirSync(SHOTS).filter((f) => f.endsWith('.png')).length >= 12, fs.readdirSync(SHOTS).length);
}

(async () => {
  const browser = await chromium.launch();
  const t0 = Date.now();
  try {
    await section('Desktop viewer', () => desktopFlow(browser));
    await section('Plotter sheets and sheet numbers', () => plotterFlow(browser));
    await section('Upload drawings', () => uploadFlow(browser));
    await section('Phone', () => phoneFlow(browser));
    if (TEAM) await section('Team mode', () => teamFlow(browser));
    if (STRESS) await section('Stress', () => stressFlow(browser));
    if (SHOTS) await section('Screenshots', () => themeShots(browser));
  } finally {
    await browser.close();
  }
  if (errors.length) {
    failed++;
    console.log(`FAIL No unexpected errors in the browser console (${errors.length}):`);
    for (const e of [...new Set(errors)].slice(0, 20)) console.log(`     ${e}`);
  } else {
    passed++;
    console.log('PASS No unexpected errors in the browser console');
  }
  console.log(`\n${TEAM ? 'Team mode' : 'Single-user mode'}: ${passed} passed, ${failed} failed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  process.exit(failed ? 1 : 0);
})();
