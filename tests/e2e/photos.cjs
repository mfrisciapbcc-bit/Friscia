/**
 * End-to-end test of the Photos page, in a real browser.
 *
 *   node tests/e2e/photos.cjs http://localhost:5303/ [folder-for-screenshots]
 *
 * Works against both builds: the single-user build (data in this browser) and
 * the team test build (sign-in, shared data); it tells them apart by whether a
 * sign-in screen comes up. Prints one PASS or FAIL line per check and exits
 * non-zero if any check fails or the browser logs an unexpected error.
 *
 * Every picture used is drawn by the test itself (see ../fixtures/photo-files.cjs).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright');
const { withExif, drawPicture, fakeHeic } = require('../fixtures/photo-files.cjs');

const base = (process.argv[2] || '').replace(/\/?$/, '/');
const shotsDir = process.argv[3] || '';
if (!/^https?:\/\//.test(base)) {
  console.error('Usage: node tests/e2e/photos.cjs <base URL> [folder for screenshots]');
  process.exit(2);
}
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

const PROJECT = 'p_library';
const PHOTOS = `${base}#/p/${PROJECT}/photos`;
const INPUT = 'input[aria-label="Choose photos to add"]';
const PANEL = '[aria-label="Photos being added"]';
const TILE = '[data-photo-tile]';

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  (${detail})` : ''}`);
  return !!ok;
}
function note(text) {
  console.log(`      ${text}`);
}

const errors = [];
let current = '';
function watch(page, who) {
  page.on('pageerror', (e) => errors.push(`${who} (${current}): page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${who} (${current}): console error: ${m.text()}`);
  });
}

/** Test levers, set before the app loads: slow the shrinking down, or make chosen files fail to store. */
function levers() {
  const RealWorker = window.Worker;
  let line = Promise.resolve();
  window.__workersMade = 0;
  if (RealWorker) {
    window.Worker = class extends RealWorker {
      constructor(...a) {
        super(...a);
        window.__workersMade++;
      }
      postMessage(...a) {
        const ms = window.__slowMs || 0;
        if (!ms) return super.postMessage(...a);
        line = line.then(() => new Promise((r) => setTimeout(r, ms))).then(() => super.postMessage(...a));
      }
    };
  }
  // Every object URL made and let go of, with the size of what it points at.
  window.__liveUrls = new Map();
  const make = URL.createObjectURL;
  const free = URL.revokeObjectURL;
  URL.createObjectURL = function (obj) {
    const url = make.apply(this, arguments);
    window.__liveUrls.set(url, obj && typeof obj.size === 'number' ? obj.size : 0);
    return url;
  };
  URL.revokeObjectURL = function (url) {
    window.__liveUrls.delete(url);
    return free.apply(this, arguments);
  };
  // Team build: make the (fake) team database refuse every write while photos are in it.
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    if (window.__refuseDb && k === 'fake-supabase-db' && String(v).includes('"tool":"photos"')) throw new DOMException('Test: the database refused this change', 'QuotaExceededError');
    // Single-user build: this browser's storage is too full to keep the project data with these photos in it.
    if (window.__fullLocal && k === 'groundwork:data:v1' && String(v).includes(window.__fullLocal)) throw new DOMException('Test: storage is full', 'QuotaExceededError');
    // Single-user build: a save that fails for some reason other than full storage.
    if (window.__brokenLocal && k === 'groundwork:data:v1') throw new TypeError('Test: this save failed for another reason');
    return setItem.apply(this, arguments);
  };
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    const names = window.__failNames || [];
    if (value instanceof Blob && names.some((n) => String(value.name || key).includes(n))) throw new DOMException('Test: storage refused this file', 'QuotaExceededError');
    return put.apply(this, arguments);
  };
}

/** Makes this browser behave like one with no background workers and no automatic turning of pictures. */
function oldBrowser() {
  window.Worker = undefined;
  const real = window.createImageBitmap.bind(window);
  window.__bitmapsMade = 0;
  window.createImageBitmap = async (src, ...rest) => {
    window.__bitmapsMade++;
    if (src instanceof Blob) {
      const b = new Uint8Array(await src.arrayBuffer());
      // Take the camera details (the first APP1 block) out of a JPEG, so nothing turns it automatically.
      if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[3] === 0xe1) {
        const len = (b[4] << 8) | b[5];
        src = new Blob([b.subarray(0, 2), b.subarray(4 + len)], { type: 'image/jpeg' });
      }
    }
    return real(src, ...rest);
  };
}

/** Opens the app, signing in and loading the demo projects when this is the team build. */
async function enter(page, { firstVisit = true } = {}) {
  await page.goto(base);
  await page.waitForSelector('#login-email, main', { timeout: 15000 });
  const team = (await page.locator('#login-email').count()) > 0;
  if (team) {
    await page.fill('#login-email', 'admin@example.com');
    await page.fill('#login-password', 'password123');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForSelector('main', { timeout: 15000 });
    if (firstVisit) {
      await page.goto(`${base}#/settings`);
      await page.fill('#link-name', 'Dana Tester');
      await page.fill('#link-newco', 'Test Builders LLC');
      await page.getByRole('button', { name: 'Link me' }).click();
      await page.waitForSelector('text=In the directory as');
      await page.getByRole('button', { name: 'Load demo projects' }).click();
      await page.waitForTimeout(1500);
    }
  }
  await page.goto(PHOTOS);
  await page.waitForSelector('h1:has-text("Photos")', { timeout: 15000 });
  return team;
}

const tabCount = async (page, slug) => Number((await page.locator(`#photos-tab-${slug} span`).textContent()) || 'NaN');
const tileCount = (page) => page.locator(TILE).count();
const tileIds = (page) => page.locator(TILE).evaluateAll((els) => els.map((e) => e.getAttribute('data-photo-tile')));
const headings = (page) => page.locator('#photos-panel h2').allTextContents();
const openParam = (page) => new URL(page.url().replace('#', '')).searchParams.get('open');
const toastSeen = (page, text) =>
  page
    .getByText(text, { exact: true })
    .first()
    .waitFor({ timeout: 6000 })
    .then(() => true, () => false);

async function goTab(page, slug) {
  await page.locator(`#photos-tab-${slug}`).click();
  await page.waitForFunction((s) => document.querySelector(`#photos-tab-${s}`)?.getAttribute('aria-selected') === 'true', slug);
}

/** Polls `fn` until it gives something true, or `timeout` ms pass. Returns the last answer (false on a throw). */
async function until(fn, timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => false);
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function idle(page, timeout = 60000) {
  await page.waitForFunction((sel) => !document.querySelector(sel), PANEL, { timeout });
}

/** Chooses files, fills in the dialog and starts the upload. Returns what the dialog showed. */
async function choose(page, files, { phase, area, caption, oneDate, wait = true } = {}) {
  const before = await tabCount(page, 'all');
  await page.setInputFiles(INPUT, files);
  const dlg = page.getByRole('dialog');
  await dlg.waitFor();
  const seen = {
    title: await dlg.locator('h2, [id$="title"]').first().textContent(),
    phase: await dlg.locator('input[name="photo-phase"]:checked').getAttribute('value'),
    ownDate: await dlg.locator('input[name="photo-date-mode"]').first().isChecked(),
    text: await dlg.textContent(),
  };
  if (phase) await dlg.locator(`input[name="photo-phase"][value="${phase}"]`).check();
  if (area) await dlg.locator('#batch-area').fill(area);
  if (caption) await dlg.locator('#batch-caption').fill(caption);
  if (oneDate) {
    await dlg.locator('input[name="photo-date-mode"]').nth(1).check();
    await dlg.locator('input[aria-label="Date for all photos"]').fill(oneDate);
  }
  seen.submit = (await dlg.locator('button[type="submit"], button[form="add-photos-form"]').first().textContent()).trim();
  await dlg.locator('button[type="submit"], button[form="add-photos-form"]').first().click();
  if (wait) {
    await idle(page);
    seen.added = (await tabCount(page, 'all')) - before;
  }
  return seen;
}

async function jpeg(page, name, { width = 1200, height = 900, taken, orientation, corner, hue, label, lastModified, quality } = {}) {
  let buffer = await drawPicture(page, { width, height, label: label ?? name.replace(/\..*$/, ''), hue: hue ?? (name.length * 47) % 360, corner, quality });
  if (taken || orientation) buffer = withExif(buffer, { taken, orientation });
  const file = { name, mimeType: 'image/jpeg', buffer };
  if (lastModified !== undefined) file.lastModified = lastModified;
  return file;
}

/** Waits for the viewer's big picture to be drawn, then reports its size, kind and corner colours. */
async function fullPicture(page) {
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-photo-full]');
    return img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 15000 });
  return page.evaluate(async () => {
    const img = document.querySelector('[data-photo-full]');
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const px = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3));
    const blob = await (await fetch(img.src)).blob();
    return { w, h, type: blob.type, bytes: blob.size, tl: px(12, 12), tr: px(w - 12, 12), bl: px(12, h - 12), br: px(w - 12, h - 12) };
  });
}
const isRed = (p) => p[0] > 200 && p[1] < 70 && p[2] < 70;
const isWhite = (p) => p[0] > 240 && p[1] > 240 && p[2] > 240;

async function thumbOf(page, id) {
  const sel = `[data-photo-tile="${id}"] img`;
  await page.locator(`[data-photo-tile="${id}"]`).scrollIntoViewIfNeeded();
  await page.waitForFunction((s) => {
    const img = document.querySelector(s);
    return img && img.complete && img.naturalWidth > 0;
  }, sel, { timeout: 15000 });
  return page.evaluate(async (s) => {
    const img = document.querySelector(s);
    const blob = await (await fetch(img.src)).blob();
    return { w: img.naturalWidth, h: img.naturalHeight, type: blob.type, bytes: blob.size };
  }, sel);
}

async function openTile(page, id) {
  await page.locator(`[data-photo-tile="${id}"]`).click();
  await page.getByRole('dialog').waitFor();
}
/** Waits until the viewer has drawn photo k of n. */
const showing = (page, k, n) =>
  page
    .waitForFunction(([k, n]) => (document.querySelector('[role="dialog"]')?.getAttribute('aria-label') || '').startsWith(`Photo ${k} of ${n}:`), [k, n], { timeout: 8000 })
    .then(() => true, () => false);
async function closeViewer(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
}

/** How many files are stored in this browser, across every local database. */
const storedFiles = (page) =>
  page.evaluate(async () => {
    let n = 0;
    for (const d of await indexedDB.databases()) {
      const db = await new Promise((res, rej) => {
        const q = indexedDB.open(d.name);
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
      for (const s of Array.from(db.objectStoreNames)) {
        n += await new Promise((res) => {
          const q = db.transaction(s).objectStore(s).count();
          q.onsuccess = () => res(q.result);
          q.onerror = () => res(0);
        });
      }
      db.close();
    }
    return n;
  });

/** How many full-size pictures the page is holding in memory (object URLs alive for a stored full-size image). */
const fullSizeHeld = (page) =>
  page.evaluate(() => {
    const raw = localStorage.getItem('groundwork:data:v1') || localStorage.getItem('fake-supabase-db') || '{}';
    const db = JSON.parse(raw);
    const photos = db.records && !Array.isArray(db.records) ? db.records.photos || [] : ((db.tables && db.tables.records) || []).filter((r) => r.tool === 'photos').map((r) => r.data);
    const thumbs = new Set(photos.map((p) => p.thumb && p.thumb.size));
    const images = new Set(photos.map((p) => p.image && p.image.size).filter((n) => n && !thumbs.has(n)));
    let n = 0;
    for (const size of window.__liveUrls.values()) if (images.has(size)) n++;
    return n;
  });

/** Opens the select toolbar's "Move to" list and picks a phase. */
async function moveTo(page, phase) {
  const bar = page.getByRole('toolbar', { name: 'Selected photos' });
  await bar.getByRole('button', { name: 'Move to' }).click();
  await bar.getByRole('menuitem', { name: phase }).click();
}

async function shots(page, device, name) {
  if (!shotsDir) return;
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotsDir, `${device}-${scheme}-${name}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function section(name, fn) {
  current = name;
  try {
    await fn();
  } catch (e) {
    check(`${name}: ran to the end`, false, String(e && e.message ? e.message : e).split('\n')[0]);
  }
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript(levers);
  const page = await ctx.newPage();
  watch(page, 'desktop');
  let team = false;

  /* ------------------------------------------------------------------ */
  await section('Empty page', async () => {
    team = await enter(page);
    note(`Testing ${base} as the ${team ? 'team build (signed in, shared data)' : 'single-user build (data in this browser)'}`);
    check('Photos page opens for the project', (await page.locator('h1').first().textContent()).includes('Photos'));
    const names = await page.getByRole('tab').allTextContents();
    check('Tabs are All, Pre-construction, Progress and Final, each with a count', names.join('|') === 'All0|Pre-construction0|Progress0|Final0', names.join('|'));
    check('With no photos, the page explains the three phases', /No photos yet/.test(await page.locator('#photos-panel').textContent()) && /Pre-construction\./.test(await page.locator('#photos-panel').textContent()));
    await shots(page, 'desktop', '01-empty');
    const texts = {};
    for (const [slug, title, why] of [
      ['pre-construction', 'No pre-construction photos yet', /existing conditions before work starts/],
      ['progress', 'No progress photos yet', /covered up/],
      ['final', 'No final photos yet', /turnover/],
    ]) {
      await goTab(page, slug);
      texts[slug] = await page.locator('#photos-panel').textContent();
      check(`Empty ${slug} tab says what belongs there and why`, texts[slug].includes(title) && why.test(texts[slug]) && (await page.locator('#photos-panel').getByRole('button', { name: 'Add photos' }).count()) === 1, texts[slug]);
    }
    check('Each empty tab is remembered in the address', page.url().includes('phase=final'), page.url());
    await shots(page, 'desktop', '02-empty-final');
    await goTab(page, 'all');
    check('The file chooser takes pictures only, several at a time', (await page.getAttribute(INPUT, 'accept')) === 'image/*' && (await page.getAttribute(INPUT, 'multiple')) !== null);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add photos' }).first().click()]);
    check('"Add photos" opens the file chooser', chooser.isMultiple());
  });

  /* ------------------------------------------------------------------ */
  let first = {};
  await section('First batch', async () => {
    const heicBytes = fakeHeic({ taken: '2025:03:03 08:05:00' });
    const png = await drawPicture(page, { width: 600, height: 400, label: 'logo', type: 'image/png', transparent: true });
    const files = [
      await jpeg(page, 'IMG_2001.jpg', { width: 4000, height: 3000, taken: '2025:03:04 09:15:00', hue: 205 }),
      await jpeg(page, 'IMG_2002.jpg', { width: 1200, height: 800, taken: '2025:03:04 14:40:10', orientation: 6, corner: true, hue: 30 }),
      { name: 'sketch.png', mimeType: 'image/png', buffer: png },
      { name: 'IMG_4471.HEIC', mimeType: 'image/heic', buffer: heicBytes },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') },
    ];
    await page.evaluate(() => {
      window.__gap = 0;
      let last = performance.now();
      window.__gapTimer = setInterval(() => {
        const now = performance.now();
        window.__gap = Math.max(window.__gap, now - last);
        last = now;
      }, 20);
    });
    await page.setInputFiles(INPUT, files);
    await page.getByRole('dialog').waitFor();
    await shots(page, 'desktop', '03-add-dialog');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    check('Cancelling the dialog adds nothing', (await tabCount(page, 'all')) === 0 && (await page.locator(PANEL).count()) === 0);

    const seen = await choose(page, files, { area: 'Level 2 corridor', caption: 'Rough-in before cover' });
    const gap = await page.evaluate(() => {
      clearInterval(window.__gapTimer);
      return Math.round(window.__gap);
    });
    check('The dialog counts the pictures and leaves out the file that is not one', /Add 4 photos/.test(seen.title) && /1 file was left out because it is not a picture/.test(seen.text) && seen.submit === 'Add 4 photos', `${seen.title} / ${seen.submit}`);
    check('On the All tab the phase starts on Progress', seen.phase === 'Progress', seen.phase);
    check("Each photo's own date is the default", seen.ownDate === true);
    check('All four were added, the unreadable one included', seen.added === 4 && (await tileCount(page)) === 4, `added ${seen.added}`);
    check('A short confirmation appears when the batch is in', await toastSeen(page, '4 photos added'));
    check('The page stayed responsive while a 12 megapixel photo was shrunk', gap < 400, `longest stall ${gap} ms`);
    note(`Longest stall of the page while shrinking: ${gap} ms`);
    check('The shrinking ran in a background worker', (await page.evaluate(() => window.__workersMade)) >= 1 && page.workers().length >= 1, `workers made: ${await page.evaluate(() => window.__workersMade)}`);
    check('Tab counts follow', (await tabCount(page, 'progress')) === 4 && (await tabCount(page, 'final')) === 0);

    const heads = await headings(page);
    check('Photos are grouped by the day they were taken, newest day first', heads.length === 3 && heads[0].startsWith('Today, ') && heads[1] === 'Tuesday, March 4, 2025' && heads[2] === 'Monday, March 3, 2025', heads.join(' | '));
    const ids = await tileIds(page);
    first = { png: ids[0], turned: ids[1], big: ids[2], heic: ids[3] };
    const label = await page.locator(`[data-photo-tile="${first.big}"]`).textContent();
    check('Caption and area show under each photo', label.includes('Rough-in before cover') && label.includes('Level 2 corridor'), label);

    const bigThumb = await thumbOf(page, first.big);
    check('Thumbnail is a JPEG about 480 px on its long edge', bigThumb.w === 480 && bigThumb.h === 360 && bigThumb.type === 'image/jpeg', JSON.stringify(bigThumb));
    note(`Thumbnail of the 4000 x 3000 photo: ${bigThumb.w} x ${bigThumb.h}, ${Math.round(bigThumb.bytes / 1024)} KB`);

    await openTile(page, first.big);
    const big = await fullPicture(page);
    check('A 4000 x 3000 photo is stored as a JPEG 2400 px on its long edge', big.w === 2400 && big.h === 1800 && big.type === 'image/jpeg', JSON.stringify(big));
    note(`Stored full-size picture: ${big.w} x ${big.h}, ${Math.round(big.bytes / 1024)} KB (the original was ${Math.round(files[0].buffer.length / 1024)} KB)`);
    check('Date taken comes from the camera (EXIF) date', (await page.inputValue('#photo-date')) === '2025-03-04');
    await closeViewer(page);

    await openTile(page, first.turned);
    const turned = await fullPicture(page);
    check('A photo the camera marked as turned is stored upright', turned.w === 800 && turned.h === 1200 && isRed(turned.tr) && !isRed(turned.tl) && !isRed(turned.br) && !isRed(turned.bl), JSON.stringify(turned));
    await closeViewer(page);
    const turnedThumb = await thumbOf(page, first.turned);
    check('Its thumbnail is upright too', turnedThumb.w === 320 && turnedThumb.h === 480, JSON.stringify(turnedThumb));
    check('Photos of the same day are in time order, latest first', ids.indexOf(first.turned) + 1 === ids.indexOf(first.big));

    await openTile(page, first.png);
    const flat = await fullPicture(page);
    check('A see-through PNG becomes a JPEG on white', flat.w === 600 && flat.h === 400 && flat.type === 'image/jpeg' && isWhite(flat.tl) && isWhite(flat.br), JSON.stringify(flat));
    await closeViewer(page);

    const heicTile = page.locator(`li:has([data-photo-tile="${first.heic}"])`);
    const heicText = await heicTile.textContent();
    check('A file the browser cannot open gets a "no preview" tile', /HEIC file/.test(heicText) && /No preview/.test(heicText) && (await heicTile.locator('img').count()) === 0, heicText);
    const [dl] = await Promise.all([page.waitForEvent('download'), heicTile.getByRole('button', { name: 'Download IMG_4471.HEIC' }).click()]);
    const saved = await dl.path();
    check('It can still be downloaded from its tile, untouched', dl.suggestedFilename() === 'IMG_4471.HEIC' && fs.readFileSync(saved).equals(heicBytes), dl.suggestedFilename());
    await openTile(page, first.heic);
    await page.getByText("This picture can't be shown here").waitFor();
    check('Its date is still read from the file', (await page.inputValue('#photo-date')) === '2025-03-03', await page.inputValue('#photo-date'));
    const [dl2] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Download' }).first().click()]);
    check('The viewer offers the download as well', dl2.suggestedFilename() === 'IMG_4471.HEIC');
    await shots(page, 'desktop', '08-viewer-no-preview');
    await closeViewer(page);
  });

  /* ------------------------------------------------------------------ */
  await section('Progress, failure and leaving', async () => {
    await goTab(page, 'progress');
    const filesBefore = await storedFiles(page);
    const files = [];
    for (let i = 1; i <= 10; i++) {
      const name = i === 2 ? 'FAILME.jpg' : i === 5 ? 'HALF.jpg' : `IMG_30${String(i).padStart(2, '0')}.jpg`;
      files.push(await jpeg(page, name, { width: 1000, height: 750, taken: `2025:03:1${i % 3} 10:${10 + i}:00`, hue: i * 33 }));
    }
    await page.evaluate(() => {
      window.__slowMs = 700;
      window.__failNames = ['FAILME', 'HALF-thumb'];
    });
    const seen = await choose(page, files, { area: 'Mechanical room', caption: 'Equipment pads', wait: false });
    check('On a phase tab the phase starts on that tab', seen.phase === 'Progress', seen.phase);
    await page.locator(PANEL).waitFor();
    await page.waitForFunction(() => /^[1-9] of 10 added/.test(document.querySelector('[data-upload-count]')?.textContent || ''), null, { timeout: 20000 });
    const mid = await page.locator(PANEL).textContent();
    check('Progress is shown while photos go in', /Adding 10 photos/.test(mid) && /[1-9] of 10 added/.test(mid) && (await page.locator(`${PANEL} [role="progressbar"]`).count()) === 1, mid);
    check('Photos already in show up while the rest are still going', (await tileCount(page)) > 4 && (await tileCount(page)) < 14, String(await tileCount(page)));
    await shots(page, 'desktop', '04-uploading');

    // Leaving while photos are still uploading
    const synthetic = await page.evaluate(() => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    });
    let asked = '';
    const onDialog = (d) => {
      asked = d.type();
      d.dismiss().catch(() => undefined);
    };
    page.on('dialog', onDialog);
    await page.evaluate(() => setTimeout(() => window.location.reload(), 0));
    for (let i = 0; i < 30 && !asked; i++) await page.waitForTimeout(100);
    page.off('dialog', onDialog);
    check('Reloading or closing the tab mid-upload asks first', synthetic && asked === 'beforeunload', `listener stops it: ${synthetic}; browser asked: ${asked || 'no'}`);

    const href = await page.evaluate(() => {
      const a = Array.from(document.querySelectorAll('a[href^="#/p/"]')).find((x) => !x.getAttribute('href').includes('/photos') && x.offsetParent !== null);
      return a ? a.getAttribute('href') : '';
    });
    await page.locator(`a[href="${href}"]:visible`).first().click();
    const leave = page.getByRole('dialog');
    await leave.waitFor({ timeout: 5000 });
    check('Going to another page mid-upload warns first', /Photos are still uploading/.test(await leave.textContent()) && page.url().includes('/photos'), await leave.textContent());
    await shots(page, 'desktop', '05-leave-warning');
    await leave.getByRole('button', { name: 'Stay on Photos' }).click();
    check('"Stay on Photos" stays', page.url().includes('/photos') && (await page.getByRole('dialog').count()) === 0);
    await page.locator(`a[href="${href}"]:visible`).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Leave this page' }).click();
    await page.waitForFunction(() => !window.location.hash.includes('/photos'));
    check('"Leave this page" goes where you were heading', page.url().endsWith(href), page.url());
    await page.waitForTimeout(1200);
    await page.goBack();
    await page.waitForSelector('h1:has-text("Photos")');
    await page.evaluate(() => {
      window.__slowMs = 0;
    });
    await page.waitForFunction(() => /could not be added/.test(document.querySelector('[aria-label="Photos being added"]')?.textContent || ''), null, { timeout: 30000 });
    const after = await page.locator(PANEL).textContent();
    check('Uploads kept going while another page was open', (await tabCount(page, 'all')) === 12, `count ${await tabCount(page, 'all')}`);
    check('Two failed photos did not stop the other eight', /2 photos could not be added/.test(after) && /8 of 10 added/.test(after) && after.includes('FAILME.jpg') && after.includes('HALF.jpg'), after);
    check('Each failure says why in plain words', team ? /Could not upload\. Check your connection and try again\./.test(after) : /Could not be saved in this browser/.test(after), after);
    await shots(page, 'desktop', '06-failed');
    await page.waitForTimeout(300);
    const filesMid = await storedFiles(page);
    check('A half-stored photo leaves no stray file behind', filesMid - filesBefore === 16, `${filesMid - filesBefore} files stored for 8 photos`);

    const noAsk = await page.evaluate(() => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    });
    check('Once nothing is uploading, leaving no longer asks', noAsk === false);

    await page.evaluate(() => {
      window.__failNames = ['FAILME'];
    });
    await page.getByRole('button', { name: 'Try HALF.jpg again' }).click();
    await page.waitForFunction(() => /1 photo could not be added/.test(document.querySelector('[aria-label="Photos being added"]')?.textContent || ''), null, { timeout: 20000 });
    check('"Try again" on one photo adds that photo', (await tabCount(page, 'all')) === 13);
    await page.getByRole('button', { name: 'Try FAILME.jpg again' }).click();
    await page.waitForFunction(() => /1 photo could not be added/.test(document.querySelector('[aria-label="Photos being added"]')?.textContent || '') && !document.querySelector('[aria-label="Photos being added"] .animate-spin'), null, { timeout: 20000 });
    check('A photo that fails again stays listed for another try', (await tabCount(page, 'all')) === 13 && (await page.locator(PANEL).textContent()).includes('FAILME.jpg'));
    await page.evaluate(() => {
      window.__failNames = [];
    });
    await page.getByRole('button', { name: 'Try FAILME.jpg again' }).click();
    await idle(page, 20000);
    check('When the last retry works the list clears', (await tabCount(page, 'all')) === 14 && (await tabCount(page, 'progress')) === 14);

    // Stopping the rest of a batch
    await page.evaluate(() => {
      window.__slowMs = 600;
    });
    const more = [];
    for (let i = 1; i <= 8; i++) more.push(await jpeg(page, `IMG_31${i}.jpg`, { width: 640, height: 480, taken: '2025:03:13 09:00:00' }));
    await choose(page, more, { wait: false });
    await page.getByRole('button', { name: 'Stop the rest' }).click();
    await page.evaluate(() => {
      window.__slowMs = 0;
    });
    await idle(page, 30000);
    const kept = (await tabCount(page, 'all')) - 14;
    check('"Stop the rest" drops the photos still waiting and finishes the ones under way', kept >= 1 && kept <= 3, `${kept} of 8 went in`);
    first.afterStress = await tabCount(page, 'all');
  });

  /* ------------------------------------------------------------------ */
  await section('Drag and drop, and dates', async () => {
    await goTab(page, 'final');
    const drag = (type) =>
      page.evaluate(async (type) => {
        if (!window.__dropFiles) {
          const make = async (name, lastModified, hue) => {
            const c = document.createElement('canvas');
            c.width = 900;
            c.height = 600;
            const g = c.getContext('2d');
            g.fillStyle = `hsl(${hue} 50% 60%)`;
            g.fillRect(0, 0, 900, 600);
            g.fillStyle = '#fff';
            g.font = 'bold 60px sans-serif';
            g.fillText(name, 40, 320);
            const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
            return new File([blob], name, { type: 'image/jpeg', lastModified });
          };
          const saved = new Date(2024, 10, 5, 10, 0, 0).getTime();
          window.__dropFiles = [await make('lobby-1.jpg', saved, 120), await make('lobby-2.jpg', saved + 60000, 160), await make('lobby-3.jpg', 0, 280), new File(['x'], 'punch-list.pdf', { type: 'application/pdf' })];
        }
        const dt = new DataTransfer();
        for (const f of window.__dropFiles) dt.items.add(f);
        const target = document.querySelector('main') || document.body;
        target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, type);
    await drag('dragenter');
    await drag('dragover');
    check('Dragging files over the page shows where they will go', await page.getByText('Drop photos to add them').isVisible());
    await shots(page, 'desktop', '07-drop');
    await drag('drop');
    const dlg = page.getByRole('dialog');
    await dlg.waitFor();
    check('Dropping files anywhere on the page starts an upload', /Add 3 photos/.test(await dlg.textContent()) && !(await page.getByText('Drop photos to add them').count()));
    check('On the Final tab the phase starts on Final', (await dlg.locator('input[name="photo-phase"]:checked').getAttribute('value')) === 'Final');
    await dlg.locator('#batch-area').fill('Main lobby');
    await dlg.locator('button[form="add-photos-form"], button[type="submit"]').first().click();
    await idle(page);
    const heads = await headings(page);
    check('With no camera date the file date is used, and with neither, today', heads.length === 2 && heads[0].startsWith('Today, ') && heads[1] === 'Tuesday, November 5, 2024' && (await tabCount(page, 'final')) === 3, heads.join(' | '));

    await goTab(page, 'pre-construction');
    const files = [
      await jpeg(page, 'ext-1.jpg', { taken: '2023:08:01 08:00:00', hue: 10 }),
      await jpeg(page, 'ext-2.jpg', { taken: '2023:08:02 08:00:00', hue: 50 }),
      await jpeg(page, 'ext-3.jpg', { hue: 90 }),
    ];
    const seen = await choose(page, files, { area: 'East elevation', caption: 'Existing masonry before demo', oneDate: '2023-09-12' });
    const pre = await headings(page);
    check('On the Pre-construction tab the phase starts on Pre-construction', seen.phase === 'Pre-construction', seen.phase);
    check('"One date for all" puts the whole batch on that day', pre.join('|') === 'Tuesday, September 12, 2023' && (await tileCount(page)) === 3, pre.join('|'));
    await goTab(page, 'all');
    check('The All tab adds the phases up', (await tabCount(page, 'all')) === first.afterStress + 6 && (await tabCount(page, 'pre-construction')) === 3 && (await tabCount(page, 'final')) === 3);
    await page.waitForTimeout(600);
    await shots(page, 'desktop', '09-gallery');
  });

  /* ------------------------------------------------------------------ */
  await section('Repeats, damaged files and stray drops', async () => {
    await goTab(page, 'pre-construction');
    const pre = await tabCount(page, 'pre-construction');
    const a = await jpeg(page, 'DUP_1.jpg', { taken: '2022:04:01 08:00:00', hue: 200 });
    const b = await jpeg(page, 'DUP_2.jpg', { taken: '2022:04:01 08:05:00', hue: 240 });
    await choose(page, [a], { area: 'North yard' });
    check('A photo goes in once', (await tabCount(page, 'pre-construction')) === pre + 1);

    const dlg = page.getByRole('dialog');
    const submit = dlg.locator('button[form="add-photos-form"]');
    await page.setInputFiles(INPUT, [a]);
    await dlg.getByText('already on this project').first().waitFor({ timeout: 5000 });
    check(
      'Choosing a photo that is already on the project says so, and adds nothing by default',
      /This photo is already on this project/.test(await dlg.textContent()) && /DUP_1\.jpg/.test(await dlg.textContent()) && (await submit.isDisabled()) && (await submit.textContent()).trim() === 'Nothing new to add',
      (await submit.textContent()).trim(),
    );
    await shots(page, 'desktop', '03b-already-added');
    await dlg.getByLabel('Add it again anyway').check();
    check('It can still be added again on purpose', !(await submit.isDisabled()) && (await submit.textContent()).trim() === 'Add 1 photo');
    await dlg.getByRole('button', { name: 'Cancel' }).click();

    await page.setInputFiles(INPUT, [a, b]);
    await dlg.getByText('already on this project').first().waitFor({ timeout: 5000 });
    check('In a mixed batch the repeat is counted and only the new photo goes in', /1 of these is already on this project, so it is left out/.test(await dlg.textContent()) && (await submit.textContent()).trim() === 'Add 1 photo', (await submit.textContent()).trim());
    await submit.click();
    await idle(page);
    check('Only the new one was added', (await tabCount(page, 'pre-construction')) === pre + 2 && (await toastSeen(page, 'Photo added')));

    // Files dropped while the add dialog is open join it
    await page.setInputFiles(INPUT, [await jpeg(page, 'JOIN_1.jpg', { taken: '2022:04:03 08:00:00' })]);
    await dlg.waitFor();
    await submit.filter({ hasText: 'Add 1 photo' }).waitFor();
    const dropOn = (type) =>
      page.evaluate(async (type) => {
        if (!window.__strayFile) {
          const c = document.createElement('canvas');
          c.width = 300;
          c.height = 200;
          c.getContext('2d').fillRect(0, 0, 300, 200);
          window.__strayFile = new File([await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8))], 'stray.jpg', { type: 'image/jpeg' });
        }
        const dt = new DataTransfer();
        dt.items.add(window.__strayFile);
        const e = new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true });
        document.body.dispatchEvent(e);
        return e.defaultPrevented;
      }, type);
    const joinOver = await dropOn('dragover');
    const joinDrop = await dropOn('drop');
    await submit.filter({ hasText: 'Add 2 photos' }).waitFor({ timeout: 5000 }).catch(() => undefined);
    check('Files dropped while the add dialog is open join the ones in it', joinOver && joinDrop && (await submit.textContent()).trim() === 'Add 2 photos' && (await dlg.count()) === 1, (await submit.textContent()).trim());
    await dlg.getByRole('button', { name: 'Cancel' }).click();

    // ...and are turned away, not opened by the browser, while a photo is open
    const someId = (await tileIds(page))[0];
    await openTile(page, someId);
    const over = await dropOn('dragover');
    const dropped = await dropOn('drop');
    await page.waitForTimeout(300);
    check('With a photo open, a dropped file is caught and ignored rather than opened by the browser', over && dropped && openParam(page) === someId && (await page.getByRole('dialog').count()) === 1 && !(await page.getByText('Drop photos to add them').count()));
    await closeViewer(page);

    // Damaged files
    const filesBefore = await storedFiles(page);
    const broken = { name: 'BROKEN.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50000, 0x33)]) };
    const garbage = { name: 'GARBAGE.png', mimeType: 'image/png', buffer: Buffer.alloc(3000, 0x41) };
    const good = await jpeg(page, 'GOOD_1.jpg', { taken: '2022:04:02 08:00:00' });
    const beforeDamaged = await tabCount(page, 'pre-construction');
    await choose(page, [broken, garbage, good], { wait: false });
    await page.waitForFunction(() => /2 photos could not be added/.test(document.querySelector('[aria-label="Photos being added"]')?.textContent || ''), null, { timeout: 30000 });
    const panel = await page.locator(PANEL).textContent();
    check('A damaged JPEG or PNG is reported as damaged instead of being stored', (panel.match(/appears to be damaged/g) || []).length === 2 && panel.includes('BROKEN.jpg') && panel.includes('GARBAGE.png'), panel);
    check('The good photo in the same batch still goes in', (await tabCount(page, 'pre-construction')) === beforeDamaged + 1);
    check('A damaged file offers no pointless "Try again"', (await page.getByRole('button', { name: 'Try BROKEN.jpg again' }).count()) === 0 && (await page.getByRole('button', { name: 'Try all again' }).count()) === 0);
    await page.waitForTimeout(300);
    check('Nothing of the damaged files is stored', (await storedFiles(page)) - filesBefore === 2, `${(await storedFiles(page)) - filesBefore} files stored`);
    await shots(page, 'desktop', '06b-damaged');
    await page.getByRole('button', { name: 'Leave them out' }).click();
    await idle(page, 5000);
    check('"Leave them out" clears the list', (await page.locator(PANEL).count()) === 0);
  });

  /* ------------------------------------------------------------------ */
  await section('Team: a photo the database refuses', async () => {
    if (!team) {
      note('Single-user build: the refused-entry checks run only against the team build.');
      return;
    }
    await page.goto(PHOTOS);
    await goTab(page, 'pre-construction');
    const before = await tabCount(page, 'all');
    const files0 = await storedFiles(page);
    // Let any message from before go away first.
    await page.waitForFunction(() => !document.querySelector('.fixed[role="status"]'), null, { timeout: 6000 });
    await page.evaluate(() => {
      window.__statusSeen = [];
      new MutationObserver(() => document.querySelectorAll('[role="status"]').forEach((e) => window.__statusSeen.push(e.textContent))).observe(document.body, { subtree: true, childList: true, characterData: true });
      window.__refuseDb = true;
    });
    const r1 = await jpeg(page, 'REFUSED_1.jpg', { taken: '2022:05:01 08:00:00', hue: 10 });
    const r2 = await jpeg(page, 'REFUSED_2.jpg', { taken: '2022:05:01 08:10:00', hue: 60 });
    await choose(page, [r1, r2], { wait: false });
    await page.waitForFunction(() => /2 photos could not be added/.test(document.querySelector('[aria-label="Photos being added"]')?.textContent || ''), null, { timeout: 30000 });
    await page.waitForTimeout(800);
    const text = await page.locator(PANEL).textContent();
    const seen = await page.evaluate(() => window.__statusSeen.join(' | '));
    check('Team: photos whose entry the database refuses are shown as failed, each with "Try again"', /could not be saved to the project/.test(text) && (await page.getByRole('button', { name: 'Try REFUSED_1.jpg again' }).count()) === 1, text);
    check('Team: no "added" message is shown for them', !/photos added|Photo added/.test(seen), seen.slice(0, 300));
    check('Team: they do not stay on screen as if saved', (await tabCount(page, 'all')) === before, `${await tabCount(page, 'all')} vs ${before}`);
    check('Team: their pictures are kept for the retry', (await storedFiles(page)) - files0 === 4, `${(await storedFiles(page)) - files0} files`);
    await shots(page, 'desktop', '06c-refused');
    await page.evaluate(() => {
      window.__refuseDb = false;
    });
    await page.getByRole('button', { name: 'Try all again' }).click();
    await idle(page, 20000);
    await page.waitForTimeout(500);
    check('Team: "Try all again" saves them without uploading the pictures again', (await tabCount(page, 'all')) === before + 2 && (await storedFiles(page)) - files0 === 4, `count ${await tabCount(page, 'all')}, files ${(await storedFiles(page)) - files0}`);

    await page.evaluate(() => {
      window.__refuseDb = true;
    });
    await choose(page, [await jpeg(page, 'REFUSED_3.jpg', { taken: '2022:05:02 08:00:00' })], { wait: false });
    await page.waitForFunction(() => /1 photo could not be added/.test(document.querySelector('[aria-label="Photos being added"]')?.textContent || ''), null, { timeout: 30000 });
    await page.evaluate(() => {
      window.__refuseDb = false;
    });
    await page.getByRole('button', { name: 'Leave it out' }).click();
    await idle(page, 5000);
    await page.waitForTimeout(500);
    check('Team: leaving a refused photo out deletes its stored pictures', (await storedFiles(page)) - files0 === 4 && (await tabCount(page, 'all')) === before + 2, `files ${(await storedFiles(page)) - files0}`);
    await page.reload();
    await page.waitForSelector('h1:has-text("Photos")');
    await page.waitForFunction((n) => Number(document.querySelector('#photos-tab-all span')?.textContent) === n, before + 2, { timeout: 10000 }).catch(() => undefined);
    check('Team: after reloading, exactly the retried photos are there', (await tabCount(page, 'all')) === before + 2);
  });

  /* ------------------------------------------------------------------ */
  await section('Single-user: storage full', async () => {
    if (team) {
      note('Team build: the full-storage checks run only against the single-user build.');
      return;
    }
    await page.goto(PHOTOS);
    await goTab(page, 'pre-construction');
    const before = await tabCount(page, 'all');
    const files0 = await storedFiles(page);
    await page.evaluate(() => {
      window.__fullLocal = 'FULL_';
    });
    const f1 = await jpeg(page, 'FULL_1.jpg', { taken: '2022:06:01 08:00:00', hue: 20 });
    const f2 = await jpeg(page, 'FULL_2.jpg', { taken: '2022:06:01 08:10:00', hue: 90 });
    await choose(page, [f1, f2], { wait: false });
    const reported = await page.waitForFunction(() => /2 photos could not be added/.test(document.querySelector('[aria-label="Photos being added"]')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false);
    await page.waitForTimeout(800);
    const text = (await page.locator(PANEL).textContent().catch(() => '')) || '';
    check('Single-user: photos the full storage cannot keep are shown as failed, each with "Try again"', reported && /storage is full/.test(text) && (await page.getByRole('button', { name: 'Try FULL_1.jpg again' }).count()) === 1, text);
    check('Single-user: they do not stay on screen as if saved', (await tabCount(page, 'all')) === before, `${await tabCount(page, 'all')} vs ${before}`);
    check('Single-user: the rest of the project data is saved again without them', !(await page.evaluate(() => localStorage.getItem('groundwork:data:v1').includes('FULL_'))) && (await page.getByText("Changes can't be saved in this browser").count()) === 0);
    check('Single-user: their pictures are kept for the retry', (await storedFiles(page)) - files0 === 4, `${(await storedFiles(page)) - files0} files`);
    await page.getByRole('button', { name: 'Leave out FULL_2.jpg' }).click();
    await page.waitForTimeout(500);
    check('Single-user: leaving one out deletes its stored pictures', (await storedFiles(page)) - files0 === 2, `${(await storedFiles(page)) - files0} files`);
    await page.evaluate(() => {
      window.__fullLocal = '';
    });
    await page.getByRole('button', { name: 'Try FULL_1.jpg again' }).click();
    await idle(page, 20000);
    await page.waitForTimeout(600);
    await page.reload();
    await page.waitForSelector('h1:has-text("Photos")');
    check('Single-user: with room again, "Try again" keeps the other one, after reloading too', (await tabCount(page, 'all')) === before + 1 && (await storedFiles(page)) - files0 === 2, `count ${await tabCount(page, 'all')} vs ${before + 1}, files ${(await storedFiles(page)) - files0}`);
  });

  /* ------------------------------------------------------------------ */
  await section('Single-user: a failed save keeps what is on screen', async () => {
    if (team) {
      note('Team build: the failed-save checks run only against the single-user build.');
      return;
    }
    await page.goto(`${base}#/p/p_roof/photos`);
    await page.waitForSelector('h1:has-text("Photos")');
    const before = await tabCount(page, 'all');
    const banner = () => page.getByText("Changes can't be saved in this browser").count();
    const panel = async () => (await page.locator(PANEL).textContent().catch(() => '')) || '';
    // A save that fails for another reason than full storage: nothing is taken off the screen or blamed on the photo.
    await page.evaluate(() => {
      window.__brokenLocal = true;
    });
    await choose(page, [await jpeg(page, 'KEEP_1.jpg', { taken: '2023:03:01 08:00:00', hue: 40 })], { wait: false });
    await until(async () => (await banner()) > 0, 15000);
    await page.waitForTimeout(800);
    check(
      'Single-user: when a save fails for another reason than full storage, the new photo stays on screen and is not reported as "storage is full"',
      (await tabCount(page, 'all')) === before + 1 && !/storage is full|could not be added/.test(await panel()) && (await banner()) > 0,
      `count ${await tabCount(page, 'all')} vs ${before + 1}; panel "${await panel()}"`,
    );
    // Storage stays full even without the new photos: taking them out would not help, so they stay.
    await page.evaluate(() => {
      window.__brokenLocal = false;
      window.__fullLocal = '"projects"';
    });
    await choose(page, [await jpeg(page, 'KEEP_2.jpg', { taken: '2023:03:01 08:10:00', hue: 140 })], { wait: false });
    await page.waitForFunction((n) => document.querySelectorAll('[data-photo-tile]').length >= n, 2);
    await page.waitForTimeout(1200);
    check(
      'Single-user: when the save fails because of something else, new photos are not taken out or blamed',
      (await tabCount(page, 'all')) === before + 2 && !/storage is full|could not be added/.test(await panel()) && (await banner()) > 0,
      `count ${await tabCount(page, 'all')} vs ${before + 2}; panel "${await panel()}"`,
    );
    // A caption typed on a new photo that has not been saved yet: the photo is kept with it, even when it is what does not fit.
    await page.evaluate(() => document.querySelector('[data-photo-tile]').click());
    await page.getByRole('dialog').waitFor();
    await page.evaluate(() => {
      window.__fullLocal = 'TYPED_CAPTION';
    });
    await page.locator('#photo-caption').fill('TYPED_CAPTION');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    check(
      'Single-user: a photo edited before its first save is not taken out when the save fails, and its caption stays',
      (await tabCount(page, 'all')) === before + 2 && (await page.getByText('TYPED_CAPTION').count()) > 0 && !/storage is full|could not be added/.test(await panel()) && (await banner()) > 0,
      `count ${await tabCount(page, 'all')} vs ${before + 2}; panel "${await panel()}"`,
    );
    // With room again, the next change saves everything.
    await page.evaluate(() => {
      window.__fullLocal = '';
    });
    await page.evaluate(() => document.querySelector('[data-photo-tile]').click());
    await page.getByRole('dialog').waitFor();
    await page.locator('#photo-caption').fill('TYPED_CAPTION kept');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await idle(page, 20000);
    await page.waitForTimeout(600);
    await page.reload();
    await page.waitForSelector('h1:has-text("Photos")');
    check(
      'Single-user: with room again, both photos and the typed caption are saved, after reloading too',
      (await tabCount(page, 'all')) === before + 2 && (await page.evaluate(() => localStorage.getItem('groundwork:data:v1').includes('TYPED_CAPTION kept'))) && (await banner()) === 0,
      `count ${await tabCount(page, 'all')} vs ${before + 2}`,
    );
  });

  /* ------------------------------------------------------------------ */
  let total = 0;
  await section('Search and select', async () => {
    await page.goto(PHOTOS);
    await goTab(page, 'all');
    total = await tabCount(page, 'all');
    const box = page.locator('input[aria-label="Search photos"]');
    await box.fill('CORRIDOR');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-tile]').length === 4);
    check('Search finds photos by area, whatever the capitals', (await tileCount(page)) === 4);
    await box.fill('masonry');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-tile]').length === 3);
    check('Search finds photos by caption', (await tileCount(page)) === 3);
    await box.fill('no such thing');
    await page.getByText('No photos match that search').waitFor();
    check('A search with no match says so and offers to clear it', (await tileCount(page)) === 0);
    await page.locator('#photos-panel').getByRole('button', { name: 'Clear search' }).click();
    await page.waitForFunction((n) => document.querySelectorAll('[data-photo-tile]').length === n, total);
    check('Clearing the search brings everything back', (await box.inputValue()) === '');

    // Select mode
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    const ids = await tileIds(page);
    await page.locator(`[data-photo-tile="${first.big}"]`).click();
    await page.locator(`[data-photo-tile="${first.turned}"]`).click();
    const bar = page.getByRole('toolbar', { name: 'Selected photos' });
    check('In select mode, clicking photos picks them instead of opening them', /2 selected/.test(await bar.textContent()) && openParam(page) === null && (await page.locator(`[data-photo-tile="${first.big}"]`).getAttribute('aria-pressed')) === 'true');
    await shots(page, 'desktop', '10-select');
    const finalBefore = await tabCount(page, 'final');
    // Looking through the phases with the keyboard must not move anything.
    await bar.getByRole('button', { name: 'Move to' }).focus();
    await page.keyboard.press('ArrowDown');
    const menu = bar.getByRole('menu');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    const focusedItem = await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('role'));
    check('"Move to" opens a list of phases, and arrowing through it moves nothing', focusedItem === 'menuitem' && (await tabCount(page, 'final')) === finalBefore && /2 selected/.test(await bar.textContent()), `focus on ${focusedItem}`);
    await shots(page, 'desktop', '10b-move-menu');
    await page.keyboard.press('Escape');
    check('Esc closes the list and keeps the selection', (await menu.count()) === 0 && /2 selected/.test(await bar.textContent()) && (await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-haspopup'))) === 'menu');
    await moveTo(page, 'Final');
    check('Selected photos move to another phase together', (await toastSeen(page, '2 photos moved to Final')) && (await tabCount(page, 'final')) === finalBefore + 2 && (await tabCount(page, 'all')) === total);
    check('Select mode ends after the move', (await page.getByRole('toolbar', { name: 'Selected photos' }).count()) === 0);

    // Moving to the phase the photos are already in
    await goTab(page, 'final');
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.locator(`[data-photo-tile="${first.big}"]`).click();
    const fbar = page.getByRole('toolbar', { name: 'Selected photos' });
    await fbar.getByRole('button', { name: 'Move to' }).click();
    const finalItem = fbar.getByRole('menuitem', { name: /^Final/ });
    check('On a phase tab, that phase is marked as where they already are and cannot be chosen', (await finalItem.getAttribute('aria-disabled')) === 'true' && /Already there/.test(await finalItem.textContent()));
    await finalItem.click({ force: true });
    check('Choosing it does nothing', (await fbar.count()) === 1 && (await tabCount(page, 'final')) === finalBefore + 2);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await goTab(page, 'all');
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.locator(`[data-photo-tile="${first.big}"]`).click();
    await page.locator(`[data-photo-tile="${first.png}"]`).click();
    await moveTo(page, 'Final');
    check('With a mixed selection, only the photos that actually moved are counted', (await toastSeen(page, '1 photo moved to Final (1 was already there)')) && (await tabCount(page, 'final')) === finalBefore + 3, `final ${await tabCount(page, 'final')}`);
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.locator(`[data-photo-tile="${first.png}"]`).click();
    await moveTo(page, 'Progress');
    check('Photos can be moved back', (await toastSeen(page, '1 photo moved to Progress')) && (await tabCount(page, 'final')) === finalBefore + 2);

    const victims = ids.filter((id) => !Object.values(first).includes(id)).slice(0, 3);
    const filesBefore = await storedFiles(page);
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.locator(`[data-photo-tile="${victims[0]}"]`).click();
    await page.locator(`[data-photo-tile="${victims[2]}"]`).click({ modifiers: ['Shift'] });
    const bar2 = page.getByRole('toolbar', { name: 'Selected photos' });
    check('Shift-click picks the run of photos in between', /3 selected/.test(await bar2.textContent()), await bar2.textContent());
    await page.locator(`[data-photo-tile="${victims[1]}"]`).click();
    await bar2.getByRole('button', { name: 'Delete' }).click();
    check('Deleting selected photos asks first', /Delete 2 photos\?/.test(await bar2.textContent()) && (await tabCount(page, 'all')) === total);
    await shots(page, 'desktop', '11-select-delete');
    await bar2.getByRole('button', { name: 'Cancel' }).click();
    check('Cancel keeps them', (await tabCount(page, 'all')) === total && /2 selected/.test(await bar2.textContent()));
    await bar2.getByRole('button', { name: 'Delete' }).click();
    await bar2.getByRole('button', { name: 'Yes, delete' }).click();
    check('Confirming deletes them', (await toastSeen(page, '2 photos deleted')) && (await tabCount(page, 'all')) === total - 2 && (await page.locator(`[data-photo-tile="${victims[0]}"]`).count()) === 0);
    await page.waitForTimeout(400);
    const filesAfter = await storedFiles(page);
    check('Their stored pictures are deleted with them', filesBefore - filesAfter === 4, `${filesBefore - filesAfter} files removed`);
    total -= 2;

    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: `Select all ${total}` }).click();
    check('"Select all" picks every photo showing', new RegExp(`${total} selected`).test(await page.getByRole('toolbar', { name: 'Selected photos' }).textContent()));
    await page.keyboard.press('Escape');
    check('Esc leaves select mode', (await page.getByRole('toolbar', { name: 'Selected photos' }).count()) === 0);
  });

  /* ------------------------------------------------------------------ */
  await section('Viewer', async () => {
    await page.goto(PHOTOS);
    await goTab(page, 'progress');
    const ids = await tileIds(page);
    const n = ids.length;
    await page.locator(`[data-photo-tile="${ids[1]}"]`).focus();
    await page.keyboard.press('Enter');
    const viewer = page.getByRole('dialog');
    await viewer.waitFor();
    const pic = await fullPicture(page);
    check('A tile opens its photo large (keyboard: Enter)', pic.w > 0 && (await showing(page, 2, n)), await viewer.getAttribute('aria-label'));
    check('The address carries the open photo', openParam(page) === ids[1] && page.url().includes('phase=progress'), page.url());
    const stage = await page.locator('[data-photo-full]').boundingBox();
    check('The picture fills most of the screen', stage.width > 700 && stage.height > 500, JSON.stringify(stage));
    await page.waitForTimeout(400);
    await shots(page, 'desktop', '12-viewer');

    await viewer.getByRole('button', { name: 'Next photo' }).click();
    check('The Next button shows the next photo', (await showing(page, 3, n)) && openParam(page) === ids[2], page.url());
    await viewer.getByRole('button', { name: 'Previous photo' }).click();
    const stepped = await showing(page, 2, n);
    await page.keyboard.press('ArrowLeft');
    check('Previous button and left arrow key step back', stepped && (await showing(page, 1, n)) && openParam(page) === ids[0] && (await viewer.getByRole('button', { name: 'Previous photo' }).count()) === 0, page.url());
    await page.keyboard.press('ArrowRight');
    await showing(page, 2, n);
    await page.keyboard.press('ArrowRight');
    check('Right arrow key steps forward', (await showing(page, 3, n)) && openParam(page) === ids[2], page.url());
    check('Stepping through does not pile up Back steps', (await page.evaluate(() => window.history.state && window.history.state.usr && window.history.state.usr.photosViewer)) === true);

    for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
    check('Tab stays inside the viewer', await page.evaluate(() => !!document.activeElement && !!document.activeElement.closest('[role="dialog"]')));
    await viewer.getByRole('button', { name: 'Close' }).focus();

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await page.waitForTimeout(150);
    check('Esc closes the viewer and the address is clean again', openParam(page) === null && page.url().includes('phase=progress'), page.url());
    check('Focus returns to the tile of the photo that was showing', (await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-photo-tile'))) === ids[2]);

    await openTile(page, ids[0]);
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    check("The browser's Back button closes the viewer too", page.url().includes('/photos') && openParam(page) === null, page.url());

    // Details, edited in place (on one of the "Equipment pads" photos)
    const pad = await page.locator(`${TILE}[aria-label*="Equipment pads"]`).first().getAttribute('data-photo-tile');
    await openTile(page, pad);
    const details = await viewer.textContent();
    const by = (await viewer.locator('dt:has-text("Added by") + dd').textContent()).trim();
    check('Caption, phase, date, area and notes are shown', (await page.inputValue('#photo-caption')) === 'Equipment pads' && (await page.inputValue('#photo-phase')) === 'Progress' && /^2025-03-1\d$/.test(await page.inputValue('#photo-date')) && (await page.inputValue('#photo-area')) === 'Mechanical room' && (await page.inputValue('#photo-notes')) === '');
    check('It says who added the photo and when', team ? by === 'Dana Tester' : by.length > 1 && by !== 'Not recorded', `Added by: ${by}`);
    note(`Added by: ${by}`);
    check('It shows the picture size', /1000 × 750|1000 x 750|1,000/.test(details), details.slice(-160));
    await page.fill('#photo-caption', 'Chiller pad rebar before pour');
    await page.keyboard.press('Enter');
    await page.fill('#photo-area', 'Roof');
    await page.keyboard.press('Tab');
    await page.fill('#photo-notes', 'Hairline crack at the north lintel.\nShow the engineer.');
    await page.locator('#photo-date').focus();
    await page.fill('#photo-date', '2025-03-20');
    await page.locator('#photo-notes').focus();
    await viewer.getByText('Saved').first().waitFor({ timeout: 4000 }).catch(() => undefined);
    check('Edits save as you go and say so', (await viewer.getByText('Saved').count()) >= 1);
    await page.selectOption('#photo-phase', 'Final');
    check('Changing the phase keeps the photo open', (await viewer.count()) === 1 && openParam(page) === pad);
    await page.fill('#photo-caption', 'typed by mistake');
    await page.keyboard.press('Escape');
    check('Esc in a field takes back what was typed without closing', (await page.inputValue('#photo-caption')) === 'Chiller pad rebar before pour' && (await viewer.count()) === 1);
    const link = page.url();
    await page.waitForTimeout(1000);
    const fields = async () => [await page.inputValue('#photo-caption'), await page.inputValue('#photo-area'), await page.inputValue('#photo-date'), await page.inputValue('#photo-phase'), (await page.inputValue('#photo-notes')).split('\n')[0]].join(' / ');
    const want = 'Chiller pad rebar before pour / Roof / 2025-03-20 / Final / Hairline crack at the north lintel.';
    check('A quick run of edits all stick, and no field jumps back to an older value', (await fields()) === want, await fields());
    await viewer.getByRole('button', { name: 'Copy link' }).click();
    check('"Copy link" copies the address of this photo', (await toastSeen(page, 'Link copied')) && (await page.evaluate(() => navigator.clipboard.readText())) === link);
    const [dl] = await Promise.all([page.waitForEvent('download'), viewer.getByRole('button', { name: 'Download' }).click()]);
    check('Download saves the stored picture', /\.jpg$/.test(dl.suggestedFilename()) && fs.statSync(await dl.path()).size > 2000, dl.suggestedFilename());
    await page.locator('#photo-caption').focus();
    await closeViewer(page);
    check('Esc in a field with nothing typed closes the viewer', (await page.getByRole('dialog').count()) === 0);
    check('The edited photo moved to the Final tab', (await tabCount(page, 'progress')) === n - 1 && (await page.locator(`[data-photo-tile="${pad}"]`).count()) === 0);

    // A link to the photo, opened cold
    await page.goto('about:blank');
    await page.goto(link);
    await page.getByRole('dialog').waitFor({ timeout: 15000 });
    await fullPicture(page);
    check('A link with ?open= opens that photo, with the edits kept', (await page.inputValue('#photo-caption')) === 'Chiller pad rebar before pour' && (await page.inputValue('#photo-area')) === 'Roof' && (await page.inputValue('#photo-date')) === '2025-03-20' && (await page.inputValue('#photo-phase')) === 'Final' && (await page.inputValue('#photo-notes')).startsWith('Hairline crack'), [await page.inputValue('#photo-caption'), await page.inputValue('#photo-area'), await page.inputValue('#photo-date'), await page.inputValue('#photo-phase'), await page.inputValue('#photo-notes')].join(' / '));
    check('Opened from a link, the photo can still be stepped through', (await page.getByRole('dialog').getByRole('button', { name: /Next photo|Previous photo/ }).count()) >= 1);
    await closeViewer(page);
    check('Closing a photo opened from a link leaves the Photos page', page.url().includes(`/p/${PROJECT}/photos`) && openParam(page) === null && (await tileCount(page)) > 0, page.url());
    await page.goto(`${base}#/p/${PROJECT}/photos/${pad}`);
    await page.getByRole('dialog').waitFor({ timeout: 15000 });
    check('The record-style address /photos/ID opens the photo as well', openParam(page) === pad, page.url());
    await closeViewer(page);

    await goTab(page, 'all');
    const box = page.locator('input[aria-label="Search photos"]');
    await box.fill('lintel');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-tile]').length === 1);
    check('Search finds photos by their notes', (await tileIds(page))[0] === pad);
    await box.fill('');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-tile]').length === Number(document.querySelector('#photos-tab-all span')?.textContent));
    check('The edited date regroups the photo', (await headings(page)).includes('Thursday, March 20, 2025'));

    // Delete from the viewer
    const before = await tabCount(page, 'all');
    await openTile(page, pad);
    // (Read the order with the photo open: the set being stepped through is fixed at that moment. A
    // background refresh from the team database just before could otherwise reorder the tiles.)
    const all = await tileIds(page);
    const at = all.indexOf(pad);
    await viewer.getByRole('button', { name: 'Delete' }).click();
    check('Delete in the viewer asks first', /Delete this photo\?/.test(await viewer.textContent()) && (await tabCount(page, 'all')) === before);
    await viewer.getByRole('button', { name: 'Yes, delete' }).click();
    await page.waitForFunction((id) => !window.location.hash.includes(id), pad);
    const delToast = await toastSeen(page, 'Photo deleted');
    await page.waitForFunction((n) => Number(document.querySelector('#photos-tab-all span')?.textContent) === n, before - 1, { timeout: 5000 }).catch(() => undefined);
    check('Confirming deletes the photo and moves to the next one', delToast && (await tabCount(page, 'all')) === before - 1 && openParam(page) === all[at + 1], `toast ${delToast}, count ${await tabCount(page, 'all')} of ${before}, open=${openParam(page)} want ${all[at + 1]} (at ${at}: ${all.slice(Math.max(0, at - 1), at + 3).join(',')})`);
    await closeViewer(page);
    await page.goto(`${PHOTOS}?open=${pad}`);
    check('A link to a deleted photo says so instead of breaking', (await toastSeen(page, 'That photo is no longer on this project')) && openParam(page) === null && (await page.getByRole('dialog').count()) === 0);
    total = before - 1;
  });

  /* ------------------------------------------------------------------ */
  if (process.env.PHOTOS_DEBUG) process.exit(0);
  await section('Team: a second person', async () => {
    if (!team) {
      note('Single-user build: the second-person checks run only against the team build.');
      return;
    }
    await page.goto(PHOTOS);
    await goTab(page, 'all');
    total = await tabCount(page, 'all');
    const other = await ctx.newPage();
    watch(other, 'second tab');
    await enter(other, { firstVisit: false });
    await other.waitForFunction(() => document.querySelectorAll('[data-photo-tile]').length > 0, null, { timeout: 15000 });
    check('Team: someone else signing in sees the same photos', (await tabCount(other, 'all')) === total, `${await tabCount(other, 'all')} vs ${total}`);
    const id = (await tileIds(other))[0];
    const t = await thumbOf(other, id);
    check('Team: their thumbnails load from shared storage', t.w > 0 && t.type === 'image/jpeg');
    await openTile(other, id);
    const pic = await fullPicture(other);
    check('Team: full-size pictures load for them', pic.w > 0);
    await closeViewer(other);
    await choose(page, [await jpeg(page, 'IMG_5001.jpg', { taken: '2025:05:02 10:00:00' })], { caption: 'Shared just now' });
    total += 1;
    const arrived = await other.waitForFunction((n) => Number(document.querySelector('#photos-tab-all span')?.textContent) === n, total, { timeout: 15000 }).then(() => true, () => false);
    check('Team: a photo added by one person appears for the other without reloading', arrived);
    await other.close();
  });

  /* ------------------------------------------------------------------ */
  await section('300 photos', async () => {
    await page.goto(PHOTOS);
    await goTab(page, 'all');
    const before = await tabCount(page, 'all');
    const files = [];
    for (let i = 0; i < 300; i++) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      const month = i < 150 ? '04' : '05';
      files.push(await jpeg(page, `DSC_${String(1000 + i)}.jpg`, { width: 640, height: 480, taken: `2025:${month}:${day} ${String(7 + (i % 10)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00`, hue: (i * 13) % 360, label: String(i + 1), quality: 0.6 }));
    }
    await page.evaluate(() => {
      window.__gap = 0;
      let last = performance.now();
      window.__gapTimer = setInterval(() => {
        const now = performance.now();
        window.__gap = Math.max(window.__gap, now - last);
        last = now;
      }, 20);
    });
    const t0 = Date.now();
    await choose(page, files, { phase: 'Progress', area: 'Bay 7', caption: 'Slab pour sequence', wait: false });
    await idle(page, 240000);
    const took = Date.now() - t0;
    const gap = await page.evaluate(() => {
      clearInterval(window.__gapTimer);
      return Math.round(window.__gap);
    });
    const now = await tabCount(page, 'all');
    check('300 photos chosen at once all go in', now === before + 300, `${now - before} added`);
    check('The page keeps responding while 300 photos upload', gap < 500, `longest stall ${gap} ms`);
    note(`300 photos took ${(took / 1000).toFixed(1)} s to shrink and store; longest stall of the page ${gap} ms`);

    await page.goto('about:blank');
    const t1 = Date.now();
    await page.goto(PHOTOS);
    await page.waitForSelector(`${TILE} img`, { timeout: 20000 });
    const shown = Date.now() - t1;
    await page.waitForTimeout(800);
    const counts = await page.evaluate(() => ({ tiles: document.querySelectorAll('[data-photo-tile]').length, pictures: document.querySelectorAll('[data-photo-tile] img').length }));
    check('Leaving the page the moment an upload ends loses nothing', counts.tiles === now, `${counts.tiles} of ${now} photos after coming back`);
    check('The gallery with 300+ photos opens quickly', shown < 4000, `${shown} ms`);
    check('Thumbnails load only as they come near the screen', counts.pictures > 0 && counts.pictures < counts.tiles / 2, `${counts.pictures} of ${counts.tiles} loaded`);
    note(`Opened in ${shown} ms; ${counts.pictures} of ${counts.tiles} thumbnails loaded before scrolling`);
    await shots(page, 'desktop', '13-gallery-300');

    const lastId = (await tileIds(page)).pop();
    await page.locator(`[data-photo-tile="${lastId}"]`).scrollIntoViewIfNeeded();
    const bottom = await page.waitForFunction((id) => {
      const img = document.querySelector(`[data-photo-tile="${id}"] img`);
      return img && img.complete && img.naturalWidth > 0;
    }, lastId, { timeout: 10000 }).then(() => true, () => false);
    check('Scrolling down loads the thumbnails further on', bottom);

    const timed = (fn, arg) =>
      page.evaluate(
        async ([body, arg]) => {
          const run = new Function('arg', `return (${body})(arg)`);
          const t = performance.now();
          await run(arg);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return Math.round(performance.now() - t);
        },
        [fn.toString(), arg],
      );
    const tabMs = await timed(() => document.querySelector('#photos-tab-progress').click());
    await page.waitForFunction(() => document.querySelector('#photos-tab-progress').getAttribute('aria-selected') === 'true');
    const backMs = await timed(() => document.querySelector('#photos-tab-all').click());
    check('Switching tabs with 300+ photos is quick', tabMs < 700 && backMs < 700, `${tabMs} ms and ${backMs} ms`);

    const box = page.locator('input[aria-label="Search photos"]');
    const t2 = Date.now();
    await box.fill('bay 7');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-tile]').length === 300, null, { timeout: 10000 });
    const searchMs = Date.now() - t2;
    const t3 = Date.now();
    await box.fill('corridor');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-tile]').length <= 4, null, { timeout: 10000 });
    const narrowMs = Date.now() - t3;
    check('Search stays quick with 300+ photos', searchMs < 1000 && narrowMs < 1000, `${searchMs} ms and ${narrowMs} ms`);
    await box.fill('');
    await page.waitForFunction((n) => document.querySelectorAll('[data-photo-tile]').length === n, now);

    await page.getByRole('button', { name: 'Select', exact: true }).click();
    const selMs = await timed(() => Array.from(document.querySelectorAll('button')).find((b) => /^Select all \d+$/.test(b.textContent.trim())).click());
    check('Selecting all 300+ is quick', selMs < 700 && new RegExp(`${now} selected`).test(await page.getByRole('toolbar', { name: 'Selected photos' }).textContent()), `${selMs} ms`);
    await page.getByRole('button', { name: 'Done' }).click();
    note(`Tab switch ${tabMs}/${backMs} ms, search ${searchMs}/${narrowMs} ms, select all ${selMs} ms`);

    // The page behind the viewer must not scroll
    await page.evaluate(() => window.scrollTo(0, 1200));
    await page.waitForTimeout(200);
    const y0 = await page.evaluate(() => window.scrollY);
    const visibleId = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll('[data-photo-tile]')).find((e) => {
        const r = e.getBoundingClientRect();
        return r.top > 200 && r.bottom < window.innerHeight - 100;
      });
      return el.getAttribute('data-photo-tile');
    });
    const t4 = Date.now();
    await openTile(page, visibleId);
    await fullPicture(page);
    const openMs = Date.now() - t4;
    await page.mouse.move(500, 450);
    await page.mouse.wheel(0, 900);
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(250);
    const y1 = await page.evaluate(() => window.scrollY);
    check('The page behind the viewer does not scroll', y0 > 600 && y1 === y0, `before ${y0}, with the viewer open ${y1}`);
    check('A photo opens quickly from a 300+ gallery', openMs < 2500, `${openMs} ms`);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await fullPicture(page);
    const stepId = openParam(page);
    await closeViewer(page);
    await page.waitForTimeout(200);
    const y2 = await page.evaluate(() => window.scrollY);
    check('After closing, the page is where it was and focus is on the last photo shown', Math.abs(y2 - y0) < 400 && (await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-photo-tile'))) === stepId, `scroll ${y0} -> ${y2}`);

    // Stepping through many photos must not pile full-size pictures up in memory.
    await openTile(page, visibleId);
    await fullPicture(page);
    let most = 0;
    for (let i = 0; i < 40; i++) {
      const at = openParam(page);
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction((id) => new URL(window.location.href.replace('#', '')).searchParams.get('open') !== id, at, { timeout: 5000 });
      await fullPicture(page);
      most = Math.max(most, await fullSizeHeld(page));
    }
    check('Stepping through 40 photos holds no more than the photo on show and its neighbours in memory', most > 0 && most <= 3, `at most ${most} full-size pictures held`);
    note(`Full-size pictures held while stepping through 40 photos: at most ${most}`);
    await closeViewer(page);
    await page.waitForTimeout(200);
    check('Closing the viewer lets go of the full-size pictures', (await fullSizeHeld(page)) === 0, `${await fullSizeHeld(page)} still held`);
    total = now;
  });

  /* ------------------------------------------------------------------ */
  await section('Phone', async () => {
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, acceptDownloads: true });
    await phoneCtx.addInitScript(levers);
    const phone = await phoneCtx.newPage();
    watch(phone, 'phone');
    await enter(phone);
    const noSideways = () => phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check('Phone: the empty page fits a 390 px screen', await noSideways());
    await shots(phone, 'phone', '01-empty');
    const files = [];
    const days = ['2025:03:04 09:15:00', '2025:03:04 11:00:00', '2025:03:04 14:40:10', '2025:03:03 08:05:00', '2025:03:03 16:20:00', '2025:02:27 10:00:00', '2025:02:27 13:30:00'];
    for (let i = 0; i < 7; i++) files.push(await jpeg(phone, `IMG_70${i}.jpg`, { width: i % 3 === 2 ? 900 : 1600, height: i % 3 === 2 ? 1600 : 1200, taken: days[i], hue: i * 51, label: `Photo ${i + 1}` }));
    files.push({ name: 'IMG_7100.HEIC', mimeType: 'image/heic', buffer: fakeHeic({ taken: '2025:02:27 09:00:00' }) });
    await phone.setInputFiles(INPUT, files);
    await phone.getByRole('dialog').waitFor();
    await phone.waitForTimeout(300);
    check('Phone: the add dialog fits the screen', await noSideways());
    await shots(phone, 'phone', '02-add-dialog');
    await phone.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    const seen = await choose(phone, files, { area: 'Level 2 corridor', caption: 'Above-ceiling rough-in before cover' });
    check('Phone: photos upload the same way', seen.added === 8, `added ${seen.added}`);
    await phone.waitForTimeout(700);
    check('Phone: the gallery fits the screen with at least three photos across', (await noSideways()) && (await phone.evaluate(() => {
      const tiles = Array.from(document.querySelectorAll('[data-photo-tile]')).slice(0, 3).map((e) => Math.round(e.getBoundingClientRect().top));
      return tiles[0] === tiles[1] && tiles[1] === tiles[2];
    })));
    await shots(phone, 'phone', '03-gallery');
    await phone.getByRole('button', { name: 'Select', exact: true }).tap();
    const ids = await tileIds(phone);
    await phone.locator(`[data-photo-tile="${ids[0]}"]`).tap();
    await phone.locator(`[data-photo-tile="${ids[2]}"]`).tap();
    check('Phone: select mode works by touch', /2 selected/.test(await phone.getByRole('toolbar', { name: 'Selected photos' }).textContent()) && (await noSideways()));
    await shots(phone, 'phone', '04-select');
    await phone.getByRole('toolbar', { name: 'Selected photos' }).getByRole('button', { name: 'Move to' }).tap();
    const menuBox = await phone.getByRole('menu').boundingBox();
    check('Phone: the "Move to" list opens fully on screen', menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 390 && (await noSideways()), JSON.stringify(menuBox));
    await shots(phone, 'phone', '04b-move-menu');
    await phone.getByRole('toolbar', { name: 'Selected photos' }).getByRole('button', { name: 'Move to' }).tap();
    await phone.getByRole('button', { name: 'Done' }).tap();

    await phone.locator(`[data-photo-tile="${ids[0]}"]`).tap();
    await phone.getByRole('dialog').waitFor();
    await fullPicture(phone);
    await phone.waitForTimeout(300);
    await shots(phone, 'phone', '05-viewer');
    const cdp = await phoneCtx.newCDPSession(phone);
    const swipe = async (from, to) => {
      const y = 260;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] });
      for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * i) / 6, y: y + i }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await swipe(320, 70);
    check('Phone: swiping left shows the next photo', (await showing(phone, 2, ids.length)) && openParam(phone) === ids[1], phone.url());
    await swipe(320, 70);
    check('Phone: and the one after', (await showing(phone, 3, ids.length)) && openParam(phone) === ids[2], phone.url());
    await swipe(70, 320);
    await showing(phone, 2, ids.length);
    await swipe(70, 320);
    check('Phone: swiping right goes back', (await showing(phone, 1, ids.length)) && openParam(phone) === ids[0], phone.url());
    await swipe(70, 320);
    await phone.waitForTimeout(300);
    check('Phone: swiping past the first photo stays put, and the next tap still works', openParam(phone) === ids[0]);
    const box = await phone.locator('#photo-caption').boundingBox();
    check('Phone: the details sit under the picture and fit the screen', (await noSideways()) && box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
    await phone.locator('#photo-notes').scrollIntoViewIfNeeded();
    await phone.locator('#photo-notes').fill('Checked on the phone');
    await phone.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await phone.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await phone.locator(`[data-photo-tile="${ids[0]}"]`).tap();
    await phone.getByRole('dialog').waitFor();
    check('Phone: a note typed just before closing is kept', (await phone.inputValue('#photo-notes')) === 'Checked on the phone');
    await phone.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await phone.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    const heicId = ids[ids.length - 1];
    await phone.locator(`[data-photo-tile="${heicId}"]`).scrollIntoViewIfNeeded();
    await phone.locator(`[data-photo-tile="${heicId}"]`).tap();
    await phone.getByText("This picture can't be shown here").waitFor();
    await shots(phone, 'phone', '06-viewer-no-preview');
    await phoneCtx.close();
  });

  /* ------------------------------------------------------------------ */
  await section('Older browser', async () => {
    const oldCtx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    await oldCtx.addInitScript(oldBrowser);
    const old = await oldCtx.newPage();
    watch(old, 'older browser');
    await enter(old);
    const files = [
      await jpeg(old, 'IMG_8001.jpg', { width: 3000, height: 2000, taken: '2025:01:15 10:00:00', orientation: 6, corner: true, hue: 300 }),
      await jpeg(old, 'IMG_8002.jpg', { width: 1200, height: 800, taken: '2025:01:15 09:00:00', orientation: 3, corner: true, hue: 200 }),
      { name: 'IMG_8003.HEIC', mimeType: 'image/heic', buffer: fakeHeic({}) },
    ];
    const seen = await choose(old, files, {});
    check('Without background workers, photos are still shrunk and added', seen.added === 3 && (await old.evaluate(() => window.Worker === undefined && window.__bitmapsMade > 0)), `added ${seen.added}`);
    const ids = await tileIds(old);
    const sideways = ids[ids.length - 2];
    const upsideDown = ids[ids.length - 1];
    await openTile(old, sideways);
    const a = await fullPicture(old);
    check('Where the browser does not turn pictures itself, a sideways photo is turned upright', a.w === 1600 && a.h === 2400 && isRed(a.tr) && !isRed(a.tl) && !isRed(a.bl) && !isRed(a.br), JSON.stringify(a));
    await closeViewer(old);
    await openTile(old, upsideDown);
    const b = await fullPicture(old);
    check('And an upside-down photo is turned over', b.w === 1200 && b.h === 800 && isRed(b.br) && !isRed(b.tl), JSON.stringify(b));
    await closeViewer(old);
    check('A file it cannot open is kept, dated today', (await headings(old))[0].startsWith('Today, '), (await headings(old)).join('|'));
    await oldCtx.close();
  });

  /* ------------------------------------------------------------------ */
  await section('Photos from a backup file', async () => {
    // Backups carry the details of each photo but not the picture files. Bring one in and check it is handled.
    await page.goto(`${base}#/settings`);
    const [exported] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
    const backup = JSON.parse(fs.readFileSync(await exported.path(), 'utf8'));
    const photosIn = (backup.records.photos || []).filter((r) => r.projectId === PROJECT).length;
    check('A backup includes the photo details', photosIn === total, `${photosIn} in the backup, ${total} on the page`);
    const now = new Date().toISOString();
    const ref = (id, name, size) => ({ id, name, size, type: 'image/jpeg', addedAt: now });
    const image = ref('f_not_in_this_browser_1', 'old-office.jpg', 812345);
    const thumb = ref('f_not_in_this_browser_2', 'old-office-thumb.jpg', 23456);
    const stray = {
      id: 'r_photo_from_backup',
      projectId: PROJECT,
      number: 'PH-9001',
      createdAt: now,
      updatedAt: now,
      createdById: backup.settings.currentUserId || '',
      comments: [],
      attachments: [image, thumb],
      caption: 'Existing storefront from the old backup',
      phase: 'Pre-construction',
      takenOn: '2022-05-02',
      area: 'Storefront',
      notes: '',
      image,
      thumb,
      width: 2400,
      height: 1800,
    };
    backup.records.photos = [...(backup.records.photos || []), stray];
    const file = path.join(require('os').tmpdir(), `photos-e2e-backup-${process.pid}.json`);
    fs.writeFileSync(file, JSON.stringify(backup));
    await page.setInputFiles('input[aria-label="Backup file"]', file);
    await page.getByText(/^(Restored|Imported) \d+ project/).first().waitFor({ timeout: 30000 });
    fs.unlinkSync(file);
    await page.goto(PHOTOS);
    await page.waitForFunction((n) => Number(document.querySelector('#photos-tab-all span')?.textContent) === n, total + 1, { timeout: 15000 });
    total += 1;
    const tile = page.locator(`li:has([data-photo-tile="${stray.id}"])`);
    await tile.scrollIntoViewIfNeeded();
    await page.waitForFunction((id) => /Preview did not load/.test(document.querySelector(`[data-photo-tile="${id}"]`)?.textContent || ''), stray.id, { timeout: 10000 });
    check('A photo whose picture is not here gets a plain placeholder tile', (await tile.locator('img').count()) === 0 && (await tile.getByRole('button', { name: /^Download/ }).count()) === 0);
    await openTile(page, stray.id);
    await page.getByText('This picture could not be loaded').waitFor({ timeout: 10000 });
    check('Opened, it says the picture could not be loaded and why, and its details are still there', /backup file/.test(await page.getByRole('dialog').textContent()) && (await page.inputValue('#photo-caption')) === stray.caption);
    await shots(page, 'desktop', '14-viewer-missing-file');
    await closeViewer(page);
  });

  /* ------------------------------------------------------------------ */
  await section('Leaving quietly', async () => {
    let asked = false;
    const onDialog = (d) => {
      asked = true;
      d.accept().catch(() => undefined);
    };
    page.on('dialog', onDialog);
    await page.reload();
    await page.waitForSelector('h1:has-text("Photos")', { timeout: 15000 });
    page.off('dialog', onDialog);
    check('With nothing uploading, reloading asks nothing and the photos are still there', !asked && (await tabCount(page, 'all')) === total, `count ${await tabCount(page, 'all')} vs ${total}`);
  });

  /* ------------------------------------------------------------------ */
  await section('Deleting a project', async () => {
    const other = 'p_firehouse';
    await page.goto(`${base}#/p/${other}/photos`);
    await page.waitForSelector('h1:has-text("Photos")');
    const files0 = await storedFiles(page);
    const pics = [];
    for (let i = 0; i < 3; i++) pics.push(await jpeg(page, `GONE_${i}.jpg`, { taken: `2024:02:0${i + 1} 09:00:00`, hue: i * 90 }));
    await choose(page, pics, { caption: 'Deleted with the project' });
    await page.waitForTimeout(600);
    const added = (await storedFiles(page)) - files0;
    const shown = await tabCount(page, 'all');
    // As the Danger zone says: export a backup first. It holds the photos' entries, not their pictures.
    await page.goto(`${base}#/settings`);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
    const backup = path.join(os.tmpdir(), `groundwork-photos-backup-${process.pid}.json`);
    await download.saveAs(backup);
    await page.goto(`${base}#/p/${other}/settings`);
    await page.getByRole('button', { name: 'Delete project' }).click();
    await page.getByRole('button', { name: 'Yes, delete' }).click();
    await page.waitForFunction(() => !location.hash.includes('/p/'), null, { timeout: 10000 });
    await page.waitForTimeout(1500);
    const left = await storedFiles(page);
    check('Deleting a project keeps its stored pictures, so the backup taken first can bring it back whole', added === 6 && left - files0 === 6, `added ${added}, ${left - files0} kept`);
    await page.goto(`${base}#/settings`);
    await page.locator('input[aria-label="Backup file"]').setInputFiles(backup);
    await until(() => page.getByText(/(Restored|Imported) \d+ projects? from/).first().isVisible(), 15000);
    fs.rmSync(backup, { force: true });
    await page.goto(`${base}#/p/${other}/photos`);
    await page.waitForSelector('h1:has-text("Photos")');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-tile] img').length > 0, null, { timeout: 15000 }).catch(() => {});
    const pictures = await until(
      () => page.locator('[data-photo-tile] img').evaluateAll((imgs) => imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0)),
      15000,
    );
    check('After restoring that backup, the project is back with its photos, and their pictures show', (await tabCount(page, 'all')) === shown && pictures, `count ${await tabCount(page, 'all')} vs ${shown}, pictures ${pictures}`);
    await page.goto(PHOTOS);
    await page.waitForSelector('h1:has-text("Photos")');
    check('The other projects keep their photos', (await tabCount(page, 'all')) === total, `${await tabCount(page, 'all')} vs ${total}`);
  });

  /* ------------------------------------------------------------------ */
  // Optional: PHOTOS_IMPORT=/path/to/backup.json runs the page against a real backup (real project shapes and
  // volumes). The file is only read at run time; nothing from it is kept.
  if (process.env.PHOTOS_IMPORT) {
    await section('Real backup', async () => {
      const realCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
      await realCtx.addInitScript(levers);
      const real = await realCtx.newPage();
      watch(real, 'real backup');
      await enter(real);
      await real.goto(`${base}#/settings`);
      await real.setInputFiles('input[aria-label="Backup file"]', process.env.PHOTOS_IMPORT);
      await real.getByText(/^(Restored|Imported) \d+ project/).first().waitFor({ timeout: 120000 });
      const ids = JSON.parse(fs.readFileSync(process.env.PHOTOS_IMPORT, 'utf8')).projects.map((p) => p.id);
      let opened = 0;
      for (const id of ids) {
        await real.goto(`${base}#/p/${id}/photos`);
        const ok = await real.waitForSelector('h1:has-text("Photos")', { timeout: 15000 }).then(() => true, () => false);
        if (ok && (await real.locator('#photos-tab-all').count()) === 1) opened++;
      }
      check(`Real backup: the Photos page opens for all ${ids.length} projects`, opened === ids.length, `${opened} opened`);
      await real.goto(`${base}#/p/${ids[0]}/photos`);
      await real.waitForSelector('h1:has-text("Photos")');
      const files = [];
      for (let i = 0; i < 4; i++) files.push(await jpeg(real, `IMG_90${i}.jpg`, { taken: `2025:06:0${i + 1} 10:00:00`, hue: i * 70 }));
      const seen = await choose(real, files, { area: 'Site', caption: 'Real project check' });
      check('Real backup: photos can be added to a real project', seen.added === 4 && (await tileCount(real)) >= 4, `added ${seen.added}`);
      await shots(real, 'desktop', '15-real-project');
      await realCtx.close();
    });
  }

  await browser.close();
  check('No unexpected errors in the browser console', errors.length === 0, errors.slice(0, 5).join(' || '));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.log(`FAIL  The test run itself broke  (${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : e})`);
  process.exit(1);
});
