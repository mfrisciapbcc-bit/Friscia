// PBCC Daily Construction Report builder (docx npm). Usage: DATA=./data.js PHOTOS=./photos OUT=./out node build_daily_report.js
const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, ShadingType,
  AlignmentType, BorderStyle, Header, Footer, PageNumber, ImageRun, LevelFormat,
  VerticalAlign, TabStopType
} = require('docx');

const NAVY = '1F3864', GRAY = 'F2F2F2', MID = 'BFBFBF', AMBER = 'FFF2CC', FONT = 'Arial';
const PH = process.env.PHOTOS || path.join(__dirname, 'photos');
const { project: P, reports } = require(path.resolve(process.env.DATA || './data.js'));

const border = { style: BorderStyle.SINGLE, size: 4, color: MID };
const borders = { top: border, bottom: border, left: border, right: border };
const noB = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const noBorders = { top: noB, bottom: noB, left: noB, right: noB };

const t = (text, o = {}) => new TextRun({ text, font: FONT, size: o.size || 19, bold: o.bold, color: o.color, italics: o.italics });
const p = (runs, o = {}) => new Paragraph({ children: Array.isArray(runs) ? runs : [t(runs, o)], spacing: { before: o.before || 0, after: o.after ?? 40 }, alignment: o.align, keepNext: o.keepNext });

function cell(content, width, o = {}) {
  const kids = (Array.isArray(content) ? content : [content]).map(c => typeof c === 'string' ? p([t(c, { bold: o.bold, color: o.color, size: o.size })], { align: o.align, after: 0 }) : c);
  return new TableCell({
    children: kids, width: { size: width, type: WidthType.DXA }, borders: o.borders || borders,
    shading: o.fill ? { fill: o.fill, type: ShadingType.CLEAR, color: 'auto' } : undefined,
    margins: { top: 35, bottom: 35, left: 100, right: 100 }, verticalAlign: o.valign || VerticalAlign.CENTER,
    columnSpan: o.span,
  });
}
const table = (widths, rows) => new Table({ width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: widths, rows });

function sectionHead(num, title, pb) {
  return new Paragraph({
    keepNext: true, pageBreakBefore: !!pb, spacing: { before: 130, after: 60 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: NAVY, space: 2 } },
    children: [t(`${num}.  ${title.toUpperCase()}`, { bold: true, color: NAVY, size: 21 })],
  });
}
const bullet = (runs) => new Paragraph({ numbering: { reference: 'b', level: 0 }, spacing: { after: 40 }, children: Array.isArray(runs) ? runs : [t(runs)] });

function build(r) {
  const kids = [];
  kids.push(table([6600, 4200], [new TableRow({ children: [
    cell([p([t('PAUL BORG CONSTRUCTION COMPANY', { bold: true, size: 28, color: NAVY })], { after: 0 }),
          p([t('Daily Construction Report', { size: 22, color: '404040' })], { after: 0 })], 6600, { borders: noBorders }),
    cell([p([t(`REPORT NO. ${r.no}`, { bold: true, size: 26, color: NAVY })], { align: AlignmentType.RIGHT, after: 0 }),
          p([t(r.dateLong, { size: 20 })], { align: AlignmentType.RIGHT, after: 0 })], 4200, { borders: noBorders }),
  ] })]));
  kids.push(new Paragraph({ spacing: { after: 100 }, border: { bottom: { style: BorderStyle.SINGLE, size: 18, color: NAVY, space: 1 } }, children: [] }));

  const L = 1700, V = 3700;
  const info = [
    ['Project', P.name, 'Report No. / Date', `${r.no}  ·  ${r.dateShort}`],
    ['Site Address', P.address, 'Work Order', P.workOrder],
    ['Owner / Owner Rep', P.owner, 'Contract', P.contract],
    ['Contractor', 'Paul Borg Construction Company (PBCC)', 'Superintendent', P.superintendent],
  ];
  kids.push(table([L, V, L, V], info.map(row => new TableRow({ children: [
    cell(row[0], L, { bold: true, fill: GRAY, size: 17 }), cell(row[1], V, { size: 18 }),
    cell(row[2], L, { bold: true, fill: GRAY, size: 17 }), cell(row[3], V, { size: 18 }),
  ] }))));

  kids.push(sectionHead(1, 'Weather & Site Conditions'));
  const ww = [1900, 1300, 1300, 6300];
  const wf = r.wx.flag ? AMBER : undefined;
  kids.push(table(ww, [
    new TableRow({ tableHeader: true, children: ['Conditions', 'A.M. Temp', 'P.M. Temp', 'Weather Impact'].map((h, i) => cell(h, ww[i], { bold: true, fill: NAVY, color: 'FFFFFF', size: 17 })) }),
    new TableRow({ children: [
      cell(r.wx.cond, ww[0], { fill: wf }), cell(r.wx.am, ww[1], { align: AlignmentType.CENTER, fill: wf }),
      cell(r.wx.pm, ww[2], { align: AlignmentType.CENTER, fill: wf }), cell(r.wx.impact, ww[3], { fill: wf }),
    ] }),
  ]));
  if (r.wx.note) kids.push(p([t(r.wx.note, { size: 16, italics: true, color: '595959' })], { before: 40 }));

  kids.push(sectionHead(2, 'Manpower'));
  const mw = [2500, 1500, 1000, 5800];
  const mrows = [new TableRow({ tableHeader: true, children: ['Subcontractor', 'Trade', 'Workers', 'Work Performed'].map((h, i) => cell(h, mw[i], { bold: true, fill: NAVY, color: 'FFFFFF', size: 17, align: i === 2 ? AlignmentType.CENTER : undefined })) })];
  r.crew.forEach(c => mrows.push(new TableRow({ children: [cell(c[0], mw[0], { bold: true }), cell(c[1], mw[1]), cell(String(c[2]), mw[2], { align: AlignmentType.CENTER }), cell(c[3], mw[3])] })));
  const tot = r.crew.reduce((a, c) => a + (typeof c[2] === 'number' ? c[2] : 0), 0);
  mrows.push(new TableRow({ children: [cell('Total on site', mw[0] + mw[1], { bold: true, fill: GRAY, span: 2 }), cell(String(tot), mw[2], { bold: true, fill: GRAY, align: AlignmentType.CENTER }), cell('', mw[3], { fill: GRAY })] }));
  kids.push(table(mw, mrows));

  kids.push(sectionHead(3, 'Work Performed'));
  r.work.forEach(w => kids.push(bullet(Array.isArray(w) ? [t(w[0], { bold: true }), t(w[1])] : w)));

  kids.push(sectionHead(4, 'Materials & Equipment'));
  const kw = [2500, 8300];
  kids.push(table(kw, [
    new TableRow({ children: [cell('Materials Received', kw[0], { bold: true, fill: GRAY }), cell(r.materials, kw[1])] }),
    new TableRow({ children: [cell('Equipment on Site', kw[0], { bold: true, fill: GRAY }), cell(r.equipment, kw[1])] }),
  ]));

  kids.push(sectionHead(5, 'Safety, Visitors, Instructions & Testing'));
  kids.push(table(kw, (r.photos.length ? r.safety : [...r.safety, ['Photo Documentation', r.noPhotoText]]).map(s => new TableRow({ children: [cell(s[0], kw[0], { bold: true, fill: GRAY }), cell(s[1], kw[1])] }))));

  kids.push(sectionHead(6, 'Delays, Issues & Notices'));
  kids.push(table([10800], [new TableRow({ children: [cell(r.delays.map(d => p([t(d.text, { bold: d.bold })], { after: 30 })), 10800, { fill: wf })] })]));

  kids.push(sectionHead(7, 'Next Work Day'));
  r.next.forEach(n => kids.push(bullet(Array.isArray(n) ? [t(n[0], { bold: true }), t(n[1])] : n)));

  const sig = (role, name) => cell([
    p([t(' ', { size: 36 })], { after: 60 }),
    new Paragraph({ border: { top: { style: BorderStyle.SINGLE, size: 6, color: '000000', space: 2 } }, spacing: { after: 0 }, children: [t(name, { bold: true })] }),
    p([t(role, { size: 17, color: '595959' })], { after: 0 }),
  ], 5400, { borders: noBorders });
  kids.push(table([5400, 5400], [new TableRow({ children: [sig('Prepared by — Superintendent, PBCC (signed field log on file)', P.superintendent), sig('Submitted by — Project Manager, PBCC', P.pm)] })]));

  if (r.photos.length) {
    kids.push(sectionHead(8, `Photo Log — ${r.dateShort}`, true));
    const IW = 2.75 * 96, IH = 3.667 * 96; // 480x640 portrait phone photos
    const cw = 5400, rows = [];
    for (let i = 0; i < r.photos.length; i += 2) {
      const cells = r.photos.slice(i, i + 2).map((ph, j) => cell([
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 40 }, children: [new ImageRun({ type: 'jpg', data: fs.readFileSync(path.join(PH, ph.f)), transformation: { width: IW, height: IH } })] }),
        p([t(`Photo ${i + j + 1}. `, { bold: true, size: 17, color: NAVY }), t(ph.c, { size: 17 })], { after: 0 }),
      ], cw, { borders: noBorders, valign: VerticalAlign.TOP }));
      if (cells.length === 1) cells.push(cell('', cw, { borders: noBorders }));
      rows.push(new TableRow({ cantSplit: true, children: cells }));
    }
    kids.push(table([cw, cw], rows));
  }

  const grey = { size: 15, color: '7F7F7F' };
  const doc = new Document({
    styles: { default: { document: { run: { font: FONT, size: 19 } } }, paragraphStyles: [{ id: 'Footer', name: 'footer', basedOn: 'Normal', run: { size: 15, color: '7F7F7F', font: FONT } }] },
    numbering: { config: [{ reference: 'b', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360, hanging: 240 } } } }] }] },
    sections: [{
      properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 760, bottom: 760, left: 720, right: 720, header: 400, footer: 400 } } },
      headers: { default: new Header({ children: [new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: 10800 }], children: [t(`${P.short} · ${P.name}`, grey), t(`\tDaily Construction Report No. ${r.no} · ${r.dateShort}`, grey)] })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ style: 'Footer', alignment: AlignmentType.CENTER, children: [
        t('Page ', grey), new TextRun({ font: FONT, ...grey, children: [PageNumber.CURRENT] }), t(' of ', grey), new TextRun({ font: FONT, ...grey, children: [PageNumber.TOTAL_PAGES] }), t('  |  Confidential — Paul Borg Construction Company', grey),
      ] })] }) },
      children: kids,
    }],
  });
  return Packer.toBuffer(doc);
}

(async () => {
  const OUT = process.env.OUT || path.join(__dirname, 'out'); fs.mkdirSync(OUT, { recursive: true });
  for (const r of reports) {
    const fn = path.join(OUT, `${P.filePrefix}_Daily_Construction_Report_${r.file}.docx`);
    fs.writeFileSync(fn, await build(r)); console.log('wrote', fn);
  }
})();
