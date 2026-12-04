#!/usr/bin/env node
/*
 * Makes the sample drawing files used by tests/e2e/drawings.cjs.
 *
 *   node tests/fixtures/make-fixtures.cjs            writes the small committed fixtures next to this file
 *   node tests/fixtures/make-fixtures.cjs DIR        writes them into DIR instead
 *   node tests/fixtures/make-fixtures.cjs DIR --big  also writes big-set.pdf into DIR: 60 sheets, about 40 MB
 *                                                    (not committed; the test builds it on demand with --stress)
 *
 * The sheets are drawn in HTML and printed to PDF by Chromium at real sheet sizes (24x36 and 36x48
 * inches), with a title block where a drafter would put one. Everything on them is made up.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const OUT = path.resolve(args.find((a) => !a.startsWith('--')) || __dirname);
const BIG = args.includes('--big');

const PROJECT = 'RIVERSIDE COMMUNITY CLINIC';
const FIRM = 'HARTWELL + OSEI ARCHITECTS';

/** The sheets of the sample set, in order. */
const SET = [
  { number: 'G-001', title: ['COVER SHEET AND', 'DRAWING INDEX'], kind: 'cover', block: 'side', label: 'SHEET NUMBER' },
  { number: 'A-101', title: ['FIRST FLOOR PLAN'], kind: 'plan', block: 'side', label: 'SHEET NUMBER' },
  { number: 'A-201', title: ['BUILDING ELEVATIONS'], kind: 'elevation', block: 'side', label: 'SHEET NUMBER' },
  { number: 'S2.1', title: ['SECOND FLOOR', 'FRAMING PLAN'], kind: 'framing', block: 'bottom', label: 'SHEET' },
  { number: 'M-301', title: ['MECHANICAL SCHEDULES'], kind: 'schedule', block: 'side', label: 'SHEET NO.' },
  { number: 'E001', title: ['ELECTRICAL LEGEND', 'AND GENERAL NOTES'], kind: 'legend', block: 'bottom', label: 'DWG NO.' },
  { number: 'FP-101', title: ['FIRE PROTECTION PLAN'], kind: 'plan', block: 'side', label: 'SHEET NUMBER' },
];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/* ---------- what is drawn on a sheet ---------- */

/** A floor plan: column grid with bubbles, walls, doors, room names, dimension strings, detail references. */
function plan(seed, w, h, fire) {
  const r = rng(seed);
  const cols = 6;
  const rows = 4;
  const x0 = 2.2;
  const y0 = 2.4;
  const cw = (w - 4.4) / cols;
  const rh = (h - 4.6) / rows;
  let s = '';
  for (let i = 0; i <= cols; i++) {
    const x = x0 + i * cw;
    s += `<line x1="${x}" y1="${y0 - 1.1}" x2="${x}" y2="${y0 + rows * rh + 0.5}" class="grid"/>`;
    s += `<circle cx="${x}" cy="${y0 - 1.4}" r="0.3" class="bubble"/><text x="${x}" y="${y0 - 1.3}" class="bub">${i + 1}</text>`;
  }
  for (let j = 0; j <= rows; j++) {
    const y = y0 + j * rh;
    s += `<line x1="${x0 - 1.1}" y1="${y}" x2="${x0 + cols * cw + 0.5}" y2="${y}" class="grid"/>`;
    s += `<circle cx="${x0 - 1.4}" cy="${y}" r="0.3" class="bubble"/><text x="${x0 - 1.4}" y="${y + 0.1}" class="bub">${'ABCDEFG'[j]}</text>`;
  }
  s += `<rect x="${x0}" y="${y0}" width="${cols * cw}" height="${rows * rh}" class="wall"/>`;
  const names = ['EXAM', 'OFFICE', 'LAB', 'STORAGE', 'WAITING', 'CORRIDOR', 'NURSE STATION', 'TOILET', 'MECH', 'STAFF', 'RECORDS', 'PHARMACY'];
  let n = 100;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = x0 + i * cw;
      const y = y0 + j * rh;
      if (i > 0 && r() > 0.25) s += `<line x1="${x}" y1="${y}" x2="${x}" y2="${y + rh}" class="wall2"/>`;
      if (j > 0 && r() > 0.2) s += `<line x1="${x}" y1="${y}" x2="${x + cw}" y2="${y}" class="wall2"/>`;
      if (r() > 0.35) s += `<path d="M ${x + 0.5} ${y + rh} v -0.75 a 0.75 0.75 0 0 1 0.75 0.75" class="door"/>`;
      n++;
      s += `<text x="${x + cw / 2}" y="${y + rh / 2}" class="room">${names[Math.floor(r() * names.length)]}</text>`;
      s += `<rect x="${x + cw / 2 - 0.34}" y="${y + rh / 2 + 0.12}" width="0.68" height="0.3" class="tag"/><text x="${x + cw / 2}" y="${y + rh / 2 + 0.34}" class="tagt">${n}</text>`;
      if (fire && r() > 0.3) s += `<circle cx="${x + cw * 0.3}" cy="${y + rh * 0.3}" r="0.09" class="head"/><circle cx="${x + cw * 0.7}" cy="${y + rh * 0.7}" r="0.09" class="head"/>`;
    }
  }
  for (let i = 0; i < cols; i++) {
    const x = x0 + i * cw;
    s += `<line x1="${x}" y1="${y0 - 0.55}" x2="${x + cw}" y2="${y0 - 0.55}" class="dim"/><text x="${x + cw / 2}" y="${y0 - 0.63}" class="dimt">${18 + Math.floor(r() * 9)}'-${Math.floor(r() * 12)}"</text>`;
  }
  // References to details on other sheets: sheet numbers that are NOT this sheet's own.
  const refs = fire ? ['2/FP-501', '4/FP-501'] : ['3/A-501', '7/A-501', '1/A-401'];
  refs.forEach((ref, i) => {
    const x = x0 + (1 + i * 1.7) * cw;
    const y = y0 + rows * rh + 1.0;
    s += `<circle cx="${x}" cy="${y}" r="0.34" class="bubble"/><text x="${x}" y="${y + 0.07}" class="ref">${ref}</text>`;
  });
  s += `<text x="${x0}" y="${h - 0.45}" class="view">${fire ? 'FIRST FLOOR SPRINKLER PLAN' : 'FLOOR PLAN - LEVEL 1'}</text><text x="${x0}" y="${h - 0.15}" class="scale">SCALE: 1/8" = 1'-0"</text>`;
  return s;
}

function elevation(seed, w, h) {
  const r = rng(seed);
  let s = '';
  ['NORTH ELEVATION', 'SOUTH ELEVATION'].forEach((name, k) => {
    const y = 1.6 + k * (h / 2 - 0.4);
    const bw = w - 5;
    const bh = h / 2 - 3.2;
    s += `<rect x="2.5" y="${y}" width="${bw}" height="${bh}" class="wall"/><line x1="1.5" y1="${y + bh}" x2="${w - 1.5}" y2="${y + bh}" class="ground"/>`;
    for (let i = 0; i < 9; i++) {
      const x = 3.2 + i * (bw / 9);
      if (r() > 0.2) s += `<rect x="${x}" y="${y + bh * 0.25}" width="${bw / 14}" height="${bh * 0.4}" class="thin"/>`;
    }
    for (let j = 0; j < 3; j++) s += `<line x1="1.8" y1="${y + j * (bh / 2)}" x2="${w - 1.8}" y2="${y + j * (bh / 2)}" class="grid"/><text x="${w - 1.7}" y="${y + j * (bh / 2) - 0.08}" class="lvl">${['T.O. PARAPET 28\'-0"', 'LEVEL 2 14\'-0"', 'LEVEL 1 0\'-0"'][j]}</text>`;
    s += `<text x="2.5" y="${y + bh + 0.7}" class="view">${name}</text><text x="2.5" y="${y + bh + 1.0}" class="scale">SCALE: 1/8" = 1'-0"</text>`;
    s += `<circle cx="${2.5 + bw * 0.6}" cy="${y + bh * 0.8}" r="0.34" class="bubble"/><text x="${2.5 + bw * 0.6}" y="${y + bh * 0.8 + 0.07}" class="ref">5/A-501</text>`;
  });
  return s;
}

function framing(seed, w, h) {
  const r = rng(seed);
  let s = '';
  const x0 = 2.4;
  const y0 = 2.2;
  const bw = w - 4.8;
  const bh = h - 4.6;
  s += `<rect x="${x0}" y="${y0}" width="${bw}" height="${bh}" class="thin"/>`;
  for (let i = 0; i <= 6; i++) {
    const x = x0 + (i * bw) / 6;
    s += `<line x1="${x}" y1="${y0 - 0.9}" x2="${x}" y2="${y0 + bh + 0.4}" class="grid"/><circle cx="${x}" cy="${y0 - 1.2}" r="0.3" class="bubble"/><text x="${x}" y="${y0 - 1.1}" class="bub">${i + 1}</text>`;
    if (i < 6) for (let k = 1; k < 5; k++) s += `<line x1="${x + (k * bw) / 30}" y1="${y0}" x2="${x + (k * bw) / 30}" y2="${y0 + bh}" class="joist"/>`;
  }
  for (let j = 0; j <= 3; j++) {
    const y = y0 + (j * bh) / 3;
    s += `<line x1="${x0}" y1="${y}" x2="${x0 + bw}" y2="${y}" class="beam"/>`;
    for (let i = 0; i < 6; i++) s += `<text x="${x0 + ((i + 0.5) * bw) / 6}" y="${y - 0.1}" class="dimt">W${[16, 18, 21, 24][Math.floor(r() * 4)]}x${[26, 35, 44, 55][Math.floor(r() * 4)]}</text>`;
  }
  s += `<circle cx="${x0 + bw * 0.4}" cy="${y0 + bh * 0.5}" r="0.34" class="bubble"/><text x="${x0 + bw * 0.4}" y="${y0 + bh * 0.5 + 0.07}" class="ref">6/S-501</text>`;
  s += `<text x="${x0}" y="${h - 0.5}" class="view">SECOND FLOOR FRAMING PLAN</text><text x="${x0}" y="${h - 0.2}" class="scale">SCALE: 1/8" = 1'-0"</text>`;
  return s;
}

function schedule(seed, w, h) {
  const r = rng(seed);
  let s = '';
  const tables = [
    ['AIR HANDLING UNIT SCHEDULE', ['TAG', 'SERVES', 'CFM', 'ESP', 'HP', 'VOLTAGE', 'REMARKS'], 'AHU'],
    ['EXHAUST FAN SCHEDULE', ['TAG', 'SERVES', 'CFM', 'SP', 'HP', 'VOLTAGE', 'REMARKS'], 'EF'],
    ['VAV BOX SCHEDULE', ['TAG', 'ROOM', 'MAX CFM', 'MIN CFM', 'INLET', 'HEAT MBH', 'REMARKS'], 'VAV'],
  ];
  tables.forEach(([name, cols, tag], t) => {
    const x = 1.6;
    const y = 1.6 + t * ((h - 2.4) / 3);
    const cwid = (w - 3.2) / cols.length;
    const rowsN = 8;
    s += `<text x="${x}" y="${y - 0.15}" class="view">${name}</text>`;
    for (let j = 0; j <= rowsN; j++) s += `<line x1="${x}" y1="${y + j * 0.46}" x2="${x + cwid * cols.length}" y2="${y + j * 0.46}" class="thin"/>`;
    for (let i = 0; i <= cols.length; i++) s += `<line x1="${x + i * cwid}" y1="${y}" x2="${x + i * cwid}" y2="${y + rowsN * 0.46}" class="thin"/>`;
    cols.forEach((c, i) => (s += `<text x="${x + i * cwid + 0.12}" y="${y + 0.32}" class="th">${c}</text>`));
    for (let j = 1; j < rowsN; j++) {
      const cells = [`${tag}-${j}`, ['EXAM WING', 'LOBBY', 'LAB', 'OFFICES'][Math.floor(r() * 4)], String(400 + Math.floor(r() * 40) * 100), (0.5 + r()).toFixed(2), ['1/2', '1', '3', '5'][Math.floor(r() * 4)], '208/3/60', j % 3 ? '' : 'SEE NOTE 2'];
      cells.forEach((c, i) => (s += `<text x="${x + i * cwid + 0.12}" y="${y + j * 0.46 + 0.32}" class="td">${esc(c)}</text>`));
    }
  });
  return s;
}

function legend(seed, w, h) {
  let s = `<text x="1.6" y="1.7" class="view">ELECTRICAL SYMBOL LEGEND</text>`;
  const items = ['DUPLEX RECEPTACLE, 20A', 'GFCI RECEPTACLE', 'SINGLE POLE SWITCH', 'THREE-WAY SWITCH', 'JUNCTION BOX', 'PANELBOARD, SURFACE MOUNTED', '2x4 LED TROFFER', 'EXIT SIGN, CEILING MOUNTED', 'FIRE ALARM PULL STATION', 'DATA OUTLET', 'DISCONNECT SWITCH', 'MOTOR CONNECTION'];
  items.forEach((it, i) => {
    const y = 2.4 + i * 0.62;
    s += `<circle cx="2.0" cy="${y - 0.1}" r="0.16" class="thin"/><line x1="1.84" y1="${y - 0.1}" x2="2.16" y2="${y - 0.1}" class="thin"/><text x="2.6" y="${y}" class="td">${it}</text>`;
  });
  s += `<text x="${w / 2}" y="1.7" class="view">GENERAL NOTES</text>`;
  const notes = [
    'ALL WORK SHALL COMPLY WITH THE NATIONAL ELECTRICAL CODE AND LOCAL AMENDMENTS.',
    'COORDINATE DEVICE LOCATIONS WITH ARCHITECTURAL ELEVATIONS. SEE A-201.',
    'PROVIDE TYPED PANEL DIRECTORIES AT COMPLETION OF WORK.',
    'ALL RECEPTACLES WITHIN 6 FEET OF A SINK SHALL BE GFCI PROTECTED.',
    'FIELD VERIFY EXISTING CONDITIONS BEFORE ROUGH-IN. REFER TO E-101 FOR POWER PLANS.',
    'SEAL ALL PENETRATIONS THROUGH RATED ASSEMBLIES. SEE DETAIL 4/E-501.',
  ];
  notes.forEach((nt, i) => (s += `<text x="${w / 2}" y="${2.4 + i * 0.62}" class="td">${i + 1}. ${nt}</text>`));
  return s;
}

function cover(seed, w, h) {
  let s = `<text x="${w * 0.36}" y="5.2" class="big">${PROJECT}</text><text x="${w * 0.36}" y="6.3" class="mid">1450 RIVERSIDE DRIVE, FAIRMONT</text><text x="${w * 0.36}" y="7.6" class="mid">ISSUED FOR CONSTRUCTION</text>`;
  s += `<text x="2" y="${h - 9.6}" class="view">DRAWING INDEX</text>`;
  // The cover lists every sheet in the set: the reader must not mistake one of these for the cover's own number.
  const index = [...SET, { number: 'A-401', title: ['WALL SECTIONS'] }, { number: 'A-501', title: ['DETAILS'] }, { number: 'S-501', title: ['STRUCTURAL DETAILS'] }, { number: 'E-101', title: ['POWER PLAN'] }];
  index.forEach((sh, i) => {
    const y = h - 9.0 + i * 0.52;
    s += `<text x="2" y="${y}" class="td">${sh.number}</text><text x="4.2" y="${y}" class="td">${sh.title.join(' ')}</text><line x1="2" y1="${y + 0.14}" x2="13" y2="${y + 0.14}" class="hair"/>`;
  });
  return s;
}

/** A sheet of structural details, for the 36x48 fixture. */
function details(seed, w, h) {
  const r = rng(seed);
  let s = '';
  const cols = 5;
  const rows = 5;
  const cw = (w - 3) / cols;
  const rh = (h - 3) / rows;
  let n = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      n++;
      const x = 1.5 + i * cw;
      const y = 1.5 + j * rh;
      s += `<rect x="${x}" y="${y}" width="${cw}" height="${rh}" class="thin"/>`;
      s += `<rect x="${x + cw * 0.3}" y="${y + rh * 0.2}" width="${cw * 0.12}" height="${rh * 0.5}" class="wall2"/><line x1="${x + cw * 0.1}" y1="${y + rh * 0.45}" x2="${x + cw * 0.9}" y2="${y + rh * 0.45}" class="beam"/>`;
      for (let k = 0; k < 6; k++) s += `<circle cx="${x + cw * (0.2 + r() * 0.6)}" cy="${y + rh * (0.25 + r() * 0.4)}" r="0.05" class="head"/>`;
      s += `<text x="${x + cw * 0.5}" y="${y + rh * 0.3}" class="dimt">3/4" DIA. A325 BOLTS</text><text x="${x + cw * 0.55}" y="${y + rh * 0.62}" class="dimt">W${[12, 16, 18][n % 3]}x${[26, 31, 40][n % 3]}</text>`;
      s += `<circle cx="${x + 0.5}" cy="${y + rh - 0.5}" r="0.32" class="bubble"/><text x="${x + 0.5}" y="${y + rh - 0.42}" class="bub">${n}</text>`;
      s += `<text x="${x + 1.0}" y="${y + rh - 0.5}" class="th">${['BEAM TO COLUMN CONNECTION', 'BASE PLATE DETAIL', 'MOMENT CONNECTION', 'BRACE GUSSET', 'SLAB EDGE DETAIL'][n % 5]}</text><text x="${x + 1.0}" y="${y + rh - 0.25}" class="scale">SCALE: 1 1/2" = 1'-0"</text>`;
    }
  }
  return s;
}

const DRAW = { plan, elevation, framing, schedule, legend, cover, details };

/* ---------- the sheet and its title block ---------- */

function titleBlock(sh, index, count) {
  const title = sh.title.map((t) => `<div>${esc(t)}</div>`).join('');
  const cells = [
    `<div class="cell firm">${FIRM}<div class="small">220 MARKET STREET, SUITE 400</div></div>`,
    `<div class="cell"><div class="lbl">PROJECT</div><div class="proj">${PROJECT}</div><div class="small">1450 RIVERSIDE DRIVE, FAIRMONT</div></div>`,
    `<div class="cell grow"><div class="lbl">REVISIONS</div><div class="small">1 &nbsp; 02/14/2025 &nbsp; ADDENDUM 1</div><div class="small">2 &nbsp; 03/03/2025 &nbsp; ISSUED FOR CONSTRUCTION</div></div>`,
    `<div class="cell row"><div><div class="lbl">DRAWN BY</div><div class="small">KM</div></div><div><div class="lbl">CHECKED BY</div><div class="small">RO</div></div><div><div class="lbl">DATE</div><div class="small">03/03/2025</div></div><div><div class="lbl">PROJECT NO.</div><div class="small">2417</div></div></div>`,
    `<div class="cell"><div class="lbl">SHEET TITLE</div><div class="title">${title}</div></div>`,
    `<div class="cell last"><div class="lbl">${sh.label}</div><div class="num">${esc(sh.number)}</div><div class="small of">${index} OF ${count}</div></div>`,
  ];
  return `<div class="tb">${cells.join('')}</div>`;
}

function sheetHtml(sh, index, count, w, h) {
  const side = sh.block === 'side';
  const dw = side ? w - 1 - 4.4 : w - 1;
  const dh = side ? h - 1 : h - 1 - 2.7;
  const art = DRAW[sh.kind](index * 7919 + 17, dw, dh, sh.number.startsWith('FP'));
  return `<section class="sheet ${sh.block}" style="width:${w}in;height:${h}in"><div class="frame"><div class="drawing"><svg viewBox="0 0 ${dw} ${dh}" width="${dw}in" height="${dh}in">${art}${sh.extra || ''}</svg></div>${titleBlock(sh, index, count)}</div></section>`;
}

function page(sheets, w, h) {
  const css = `
  @page { size: ${w}in ${h}in; margin: 0; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, "Liberation Sans", sans-serif; color: #111; -webkit-print-color-adjust: exact; }
  .sheet { box-sizing: border-box; padding: 0.5in; page-break-after: always; break-after: page; overflow: hidden; background: #fff; }
  .sheet:last-child { page-break-after: auto; break-after: auto; }
  .frame { box-sizing: border-box; width: 100%; height: 100%; border: 0.045in solid #111; display: flex; }
  .drawing { flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
  .side .frame { flex-direction: row; }
  .side .tb { width: 4.4in; border-left: 0.03in solid #111; display: flex; flex-direction: column; }
  .bottom .frame { flex-direction: column; }
  .bottom .tb { height: 2.7in; border-top: 0.03in solid #111; display: flex; flex-direction: row; }
  .cell { box-sizing: border-box; padding: 0.14in 0.18in; border-bottom: 0.015in solid #111; }
  .bottom .cell { border-bottom: 0; border-right: 0.015in solid #111; flex: 1; }
  .bottom .cell.last { flex: 0 0 4.6in; border-right: 0; }
  .side .cell.grow { flex: 1; }
  .side .cell.last { border-bottom: 0; }
  .cell.row { display: flex; gap: 0.3in; flex-wrap: wrap; }
  .lbl { font-size: 0.115in; letter-spacing: 0.02in; color: #333; margin-bottom: 0.05in; }
  .small { font-size: 0.15in; margin-top: 0.03in; }
  .firm { font-size: 0.3in; font-weight: 700; }
  .proj { font-size: 0.25in; font-weight: 700; }
  .title { font-size: 0.32in; font-weight: 700; line-height: 1.15; }
  .num { font-size: 1in; font-weight: 700; line-height: 1.05; }
  .of { text-align: right; }
  svg { display: block; }
  svg text { font-family: Arial, Helvetica, "Liberation Sans", sans-serif; fill: #111; }
  .grid { stroke: #777; stroke-width: 0.012; stroke-dasharray: 0.3 0.08 0.06 0.08; }
  .bubble { fill: #fff; stroke: #111; stroke-width: 0.02; }
  .bub { font-size: 0.26px; text-anchor: middle; font-weight: 700; }
  .ref { font-size: 0.15px; text-anchor: middle; }
  .wall { fill: none; stroke: #111; stroke-width: 0.11; }
  .wall2 { fill: none; stroke: #111; stroke-width: 0.07; }
  .thin { fill: none; stroke: #111; stroke-width: 0.02; }
  .hair { stroke: #999; stroke-width: 0.008; }
  .door { fill: none; stroke: #333; stroke-width: 0.018; }
  .head { fill: #111; }
  .joist { stroke: #666; stroke-width: 0.012; }
  .beam { stroke: #111; stroke-width: 0.05; }
  .ground { stroke: #111; stroke-width: 0.09; }
  .dim { stroke: #333; stroke-width: 0.012; }
  .dimt { font-size: 0.16px; text-anchor: middle; }
  .room { font-size: 0.2px; text-anchor: middle; font-weight: 700; }
  .tag { fill: #fff; stroke: #111; stroke-width: 0.015; }
  .tagt { font-size: 0.16px; text-anchor: middle; }
  .view { font-size: 0.3px; font-weight: 700; }
  .scale { font-size: 0.16px; }
  .lvl { font-size: 0.15px; text-anchor: end; }
  .th { font-size: 0.17px; font-weight: 700; }
  .td { font-size: 0.17px; }
  .big { font-size: 1px; font-weight: 700; }
  .mid { font-size: 0.42px; }
  `;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${sheets.join('')}</body></html>`;
}

/**
 * A sheet written the way many CAD plotters write PDFs: nothing embedded. Its lettering is in
 * Helvetica and Symbol (two of the PDF standard fonts) and in a CID font that relies on a
 * predefined character map, so the viewer has to fetch the standard font data and a cMap.
 */
function plotterPdf() {
  const W = 36 * 72;
  const H = 24 * 72;
  const content = [
    '0 0 0 RG 6 w 36 36 2520 1656 re S 2140 36 m 2140 1692 l S 2140 300 m 2556 300 l S',
    'BT /F1 40 Tf 120 1560 Td (GENERAL NOTES - PLOTTED WITHOUT EMBEDDED FONTS) Tj ET',
    'BT /F1 22 Tf 120 1500 Td (1. ALL ANCHOR BOLTS 3/4" ) Tj /F2 22 Tf (\\306) Tj /F1 22 Tf ( ASTM F1554 GRADE 36 U.N.O.) Tj ET',
    'BT /F1 22 Tf 120 1460 Td (2. TOLERANCE ) Tj /F2 22 Tf (\\261) Tj /F1 22 Tf ( 1/8" IN 10 FT) Tj ET',
    'BT /F3 40 Tf 120 1380 Td <4E2D65875B57> Tj ET',
    'BT /F1 24 Tf 2170 260 Td (SHEET NUMBER) Tj ET',
    'BT /F1 110 Tf 2170 120 Td (X-901) Tj ET',
    'BT /F1 24 Tf 2170 360 Td (PLOTTER OUTPUT TEST) Tj ET',
  ].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [8 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 9 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>',
  ];
  let s = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}

async function pdf(browser, html, w, h, file) {
  const p = await browser.newPage();
  await p.setContent(html, { waitUntil: 'load' });
  await p.pdf({ path: file, width: `${w}in`, height: `${h}in`, printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 }, preferCSSPageSize: true });
  await p.close();
  return fs.statSync(file).size;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const made = [];

  // One 24x36 sheet in a file of its own, named the way people name them.
  const single = { number: 'A-101', title: ['FIRST FLOOR PLAN'], kind: 'plan', block: 'side', label: 'SHEET NUMBER' };
  made.push(['A-101 First Floor Plan.pdf', await pdf(browser, page([sheetHtml(single, 1, 1, 36, 24)], 36, 24), 36, 24, path.join(OUT, 'A-101 First Floor Plan.pdf'))]);

  // A seven-sheet set in one PDF.
  const set = SET.map((sh, i) => sheetHtml(sh, i + 1, SET.length, 36, 24));
  made.push(['Riverside Clinic - IFC set.pdf', await pdf(browser, page(set, 36, 24), 36, 24, path.join(OUT, 'Riverside Clinic - IFC set.pdf'))]);

  // A 36x48 sheet of details: the largest size the viewer has to keep sharp.
  const large = { number: 'S-501', title: ['STRUCTURAL DETAILS'], kind: 'details', block: 'side', label: 'SHEET NUMBER' };
  made.push(['S-501 Structural Details.pdf', await pdf(browser, page([sheetHtml(large, 1, 1, 48, 36)], 48, 36), 48, 36, path.join(OUT, 'S-501 Structural Details.pdf'))]);

  // A sheet straight from a plotter, with no fonts embedded.
  {
    const file = path.join(OUT, 'X-901 Plotter output.pdf');
    fs.writeFileSync(file, plotterPdf());
    made.push(['X-901 Plotter output.pdf', fs.statSync(file).size]);
  }

  // A picture of a detail, for sheets that only exist as an image.
  {
    const p = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
    const art = details(4242, 12, 8).replace(/class="/g, 'class="');
    await p.setContent(page([`<section class="sheet" style="width:1200px;height:800px;padding:0"><svg viewBox="0 0 12 8" width="1200" height="800">${art}</svg></section>`], 12.5, 8.34));
    const file = path.join(OUT, 'SK-12 Canopy connection sketch.png');
    await p.screenshot({ path: file, type: 'png' });
    await p.close();
    made.push(['SK-12 Canopy connection sketch.png', fs.statSync(file).size]);
  }

  if (BIG) {
    // Sixty sheets, each with a scanned-looking background so the file weighs about 40 MB.
    const p = await browser.newPage();
    const count = 60;
    const sheets = [];
    for (let i = 0; i < count; i++) {
      const prefix = ['A', 'S', 'M', 'E', 'P'][Math.floor(i / 12)];
      const sh = { number: `${prefix}-${101 + (i % 12)}`, title: [`${['ARCHITECTURAL', 'STRUCTURAL', 'MECHANICAL', 'ELECTRICAL', 'PLUMBING'][Math.floor(i / 12)]} PLAN ${1 + (i % 12)}`], kind: i % 3 === 2 ? 'framing' : 'plan', block: 'side', label: 'SHEET NUMBER' };
      sheets.push(sheetHtml({ ...sh, extra: `<image class="scan" data-i="${i}" x="1" y="1" width="6" height="4" preserveAspectRatio="none"/>` }, i + 1, count, 36, 24));
    }
    await p.setContent(page(sheets, 36, 24), { waitUntil: 'load' });
    // Noise doesn't compress, so each picture adds its full weight to the file.
    await p.evaluate(() => {
      for (const img of document.querySelectorAll('image.scan')) {
        const c = document.createElement('canvas');
        c.width = 1140;
        c.height = 760;
        const ctx = c.getContext('2d');
        const d = ctx.createImageData(c.width, c.height);
        for (let k = 0; k < d.data.length; k += 4) {
          const v = 200 + Math.floor(Math.random() * 55);
          d.data[k] = v;
          d.data[k + 1] = v - Math.floor(Math.random() * 30);
          d.data[k + 2] = v - Math.floor(Math.random() * 30);
          d.data[k + 3] = 255;
        }
        ctx.putImageData(d, 0, 0);
        img.setAttribute('href', c.toDataURL('image/jpeg', 0.97));
      }
    });
    const file = path.join(OUT, 'big-set.pdf');
    await p.pdf({ path: file, width: '36in', height: '24in', printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 }, preferCSSPageSize: true });
    await p.close();
    made.push(['big-set.pdf', fs.statSync(file).size]);
  }

  await browser.close();
  for (const [name, size] of made) console.log(`${(size / 1024).toFixed(0).padStart(7)} KB  ${name}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
