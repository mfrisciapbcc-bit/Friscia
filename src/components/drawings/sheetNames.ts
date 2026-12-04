/**
 * Working out a drawing's sheet number, title and discipline from what is at hand:
 * the file name, or the words in the title block of a page.
 *
 * Nothing here needs the PDF engine, so the upload dialog can use it without loading it.
 */

export interface TextRun {
  str: string;
  /** Left end of the baseline, measured from the page's top-left corner. */
  x: number;
  y: number;
  /** Length of the run and letter height. */
  w: number;
  h: number;
  flat: boolean;
}

/** A-101, A101, S2.1, M-301, E001, FP-101, A-2.01a … */
const SHEET_BODY = '[A-Za-z]{1,3}[-.]?\\d{1,4}(?:[.\\-]\\d{1,3})?[A-Za-z]?';
const SHEET_ONLY = new RegExp(`^${SHEET_BODY}$`);
const SHEET_AT_START = new RegExp(`^(${SHEET_BODY})(?=[\\s_\\-.,:)]|$)`);
const SHEET_OF_COUNT = new RegExp(`^(${SHEET_BODY})\\s+of\\s+\\d+$`, 'i');

export function looksLikeSheetNumber(s: string): boolean {
  return SHEET_ONLY.test(s.trim());
}

/** A-101 and a101 and "A 101" are the same sheet. */
export function sheetKey(s: unknown): string {
  return typeof s === 'string' ? s.toUpperCase().replace(/[\s\-_]+/g, '') : '';
}

/** Looser still: A1.01, A1-01 and "A1 01" are taken to be the same sheet when nothing matches exactly. */
export function looseSheetKey(s: unknown): string {
  return typeof s === 'string' ? s.toUpperCase().replace(/[^A-Z0-9]+/g, '') : '';
}

const PREFIX_DISCIPLINE: Record<string, string> = {
  G: 'General',
  T: 'General',
  C: 'Civil',
  L: 'Landscape',
  A: 'Architectural',
  D: 'Architectural',
  I: 'Architectural',
  S: 'Structural',
  M: 'Mechanical',
  H: 'Mechanical',
  E: 'Electrical',
  P: 'Plumbing',
  F: 'Fire Protection',
  FP: 'Fire Protection',
  FS: 'Fire Protection',
  FA: 'Electrical',
  LS: 'Landscape',
  // Sketches (SK-3) come from any discipline, so they say nothing about which one.
  SK: 'General',
};

/**
 * Discipline from the letters a sheet number starts with (A-101 is Architectural). A two-letter
 * prefix is a discipline letter and a modifier (AD demolition, MP piping, EP power), so it follows
 * its first letter unless it is listed above. Longer prefixes that aren't listed say nothing.
 * Empty when there is no telling.
 */
export function guessDiscipline(sheetNumber: string): string {
  const prefix = /^[A-Za-z]+/.exec(sheetNumber.trim())?.[0]?.toUpperCase() ?? '';
  if (!prefix) return '';
  const known = PREFIX_DISCIPLINE[prefix];
  if (known !== undefined) return known;
  return prefix.length <= 2 ? (PREFIX_DISCIPLINE[prefix[0]!] ?? '') : '';
}

export interface NameGuess {
  sheetNumber: string;
  title: string;
  /** From a trailing "Rev 2" / "_R3" in the name, otherwise empty. */
  revision: string;
  /** The file name without its extension, tidied for showing. */
  base: string;
}

const tidy = (s: string) =>
  s
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:.,]+|[\s\-–—:.,]+$/g, '');

/** "A-101 First Floor Plan.pdf", "A101_FIRST-FLOOR-PLAN_Rev2.pdf", "S2.1 - Framing Plan.pdf" … */
export function parseFileName(fileName: string): NameGuess {
  const base = fileName
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
    .replace(/[–—]/g, '-')
    .trim()
    // What a browser or a file manager adds to a second copy: "A-101 Plan (1)", "A-101 Plan - Copy (2)".
    .replace(/(?:\s*-\s*copy)?(?:\s*\(\d{1,3}\))+$|\s*-\s*copy$/i, '')
    .trim();
  let rest = base;
  let revision = '';
  const rev = /(?:^|[\s_\-.(])(?:rev(?:ision)?[\s._\-]?(\d{1,3}|[A-Za-z])|r[._\-]?(\d{1,3}))\)?$/i.exec(rest);
  if (rev && rev.index > 0) {
    revision = (rev[1] ?? rev[2])!.toUpperCase();
    rest = rest.slice(0, rev.index);
  }
  // Names written without spaces use hyphens or underscores between words.
  const spaced = /\s/.test(rest);
  const words = (s: string) => tidy(spaced ? s : s.replace(/-+/g, ' '));

  const tokens = rest.split(/[\s_]+/).filter(Boolean);
  const at = tokens.findIndex((t) => SHEET_ONLY.test(t.replace(/^[([]+|[)\],:;]+$/g, '')));
  if (at >= 0) {
    const sheetNumber = tokens[at]!.replace(/^[([]+|[)\],:;]+$/g, '');
    const after = words(tokens.slice(at + 1).join(' '));
    const before = words(tokens.slice(0, at).join(' '));
    return { sheetNumber, title: after || before, revision, base: tidy(base) };
  }
  const start = SHEET_AT_START.exec(rest);
  if (start) return { sheetNumber: start[1]!, title: words(rest.slice(start[1]!.length)), revision, base: tidy(base) };
  return { sheetNumber: '', title: tidy(rest), revision, base: tidy(base) };
}

/* ---------- title blocks ---------- */

export interface Line {
  str: string;
  x: number;
  /** Baseline. */
  y: number;
  w: number;
  h: number;
}

/** Joins the runs that sit side by side on one baseline into lines of text. */
export function toLines(runs: TextRun[]): Line[] {
  const sorted = runs.filter((r) => r.flat && r.str.trim() && r.h > 0).sort((a, b) => a.y - b.y || a.x - b.x);
  // Gather the runs that share a baseline, then read each row left to right.
  const rows: TextRun[][] = [];
  for (const r of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0]!.y - r.y) <= 0.3 * Math.min(row[0]!.h, r.h)) row.push(r);
    else rows.push([r]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let cur: Line | null = null;
    for (const r of row) {
      const str = r.str.replace(/\s+/g, ' ');
      const gap = cur ? r.x - (cur.x + cur.w) : 0;
      const ratio = cur ? cur.h / r.h : 1;
      if (cur && ratio > 0.8 && ratio < 1.25 && gap > -0.5 * r.h && gap < 1.1 * r.h) {
        cur.str += (gap > 0.18 * r.h && !cur.str.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
        cur.w = r.x + r.w - cur.x;
      } else {
        cur = { str, x: r.x, y: r.y, w: r.w, h: r.h };
        lines.push(cur);
      }
    }
  }
  return lines.map((l) => ({ ...l, str: l.str.trim() })).filter((l) => l.str);
}

const SHEET_LABEL = /^(?:sheet|dwg|drawing)\s*(?:no|num|number|#)?\.?:?\s*/i;
const NUMBER_LABEL = /^(?:sheet|dwg|drawing)(?:\s*(?:no|num|number|#)\.?)?:?$/i;
const TITLE_LABEL = /^(?:sheet|drawing|dwg)?\s*title:?$/i;
const FIELD_LABEL =
  /^(?:sheet|drawing|dwg|project|proj|job|date|scale|drawn|checked|chk|designed|approved|reviewed|revision|revisions|rev|no|number|title|issue|issued|issued for|description|seal|stamp|key plan|north|client|owner|architect|engineer|consultant|contractor|phase|file|plot|copyright|of|by)(?:\s*(?:no|num|number|name|title|date|by|#)\.?)?[.:]?$/i;
const NOT_A_TITLE = /^(?:\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|as noted|n\.?t\.?s\.?|not to scale|not for construction|issued for .*|for construction|preliminary|\d+\s*of\s*\d+|.*\d\s*["']\s*=\s*\d.*|.*@.*|.*www\..*|.*\(\d{3}\)\s*\d{3}.*|©.*|copyright.*)$/i;

const norm = (s: string) => s.toUpperCase().replace(/\s+/g, ' ').trim();

export interface BlockGuess {
  sheetNumber: string;
  title: string;
}

interface Candidate {
  num: string;
  line: Line;
  score: number;
}

function findNumber(lines: Line[], W: number, H: number): Candidate | null {
  const tallest = lines.reduce((m, l) => Math.max(m, l.h), 0) || 1;
  const labels = lines.filter((l) => NUMBER_LABEL.test(l.str));
  let best: Candidate | null = null;
  for (const line of lines) {
    const bare = line.str.replace(SHEET_LABEL, '').trim();
    let num = '';
    let alone = false;
    if (SHEET_ONLY.test(bare)) {
      num = bare;
      alone = true;
    } else {
      // "A-101 OF 24"
      const m = SHEET_OF_COUNT.exec(bare);
      if (m) {
        num = m[1]!;
        alone = true;
      }
    }
    if (!num || !/\d/.test(num)) continue;
    const cx = line.x + line.w / 2;
    const cy = line.y - line.h / 2;
    // Title blocks sit at the bottom right: nearness to that corner counts most, then letter size.
    const corner = 1 - Math.hypot((W - cx) / W, (H - cy) / H) / Math.SQRT2;
    const size = Math.min(1, line.h / tallest);
    const labelled =
      line.str !== bare ||
      labels.some((lb) => {
        const dx = cx - (lb.x + lb.w / 2);
        const dy = cy - (lb.y - lb.h / 2);
        return Math.abs(dx) < Math.max(8 * lb.h, line.w) + lb.w && dy > -2 * lb.h && dy < 6 * Math.max(lb.h, line.h);
      });
    const inBlock = cx > 0.6 * W || cy > 0.72 * H;
    if (!inBlock && !labelled) continue;
    const score = 1.3 * corner + 0.9 * size + (alone ? 0.3 : 0) + (labelled ? 0.5 : 0);
    if (!best || score > best.score) best = { num, line, score };
  }
  return best;
}

function isTitleMaterial(l: Line, boilerplate?: Set<string>): boolean {
  const s = l.str;
  if (s.length < 3 || s.length > 64) return false;
  if ((s.match(/[A-Za-z]/g) ?? []).length < 3) return false;
  if (FIELD_LABEL.test(s) || TITLE_LABEL.test(s) || NUMBER_LABEL.test(s) || NOT_A_TITLE.test(s)) return false;
  if (/:\s*\S/.test(s) && FIELD_LABEL.test(s.split(':')[0]!.trim())) return false;
  if (SHEET_ONLY.test(s)) return false;
  if (boilerplate?.has(norm(s))) return false;
  return true;
}

function findTitle(lines: Line[], num: Candidate, W: number, H: number, boilerplate?: Set<string>): string {
  const diag = Math.hypot(W, H);
  const nx = num.line.x + num.line.w / 2;
  const ny = num.line.y - num.line.h / 2;
  const pool = lines.filter((l) => l !== num.line && isTitleMaterial(l, boilerplate));
  if (!pool.length) return '';
  const label = lines
    .filter((l) => TITLE_LABEL.test(l.str) && /title/i.test(l.str))
    .sort((a, b) => Math.hypot(a.x - nx, a.y - ny) - Math.hypot(b.x - nx, b.y - ny))[0];
  const tallest = pool.reduce((m, l) => Math.max(m, l.h), 0) || 1;
  let best: Line | null = null;
  let bestScore = -Infinity;
  for (const l of pool) {
    const cx = l.x + l.w / 2;
    const cy = l.y - l.h / 2;
    const d = Math.hypot(cx - nx, cy - ny) / diag;
    if (d > 0.36) continue;
    let score = 0.9 * Math.min(1, l.h / tallest) + 1.1 * (1 - d / 0.36);
    if (label) {
      // Directly under, or just to the right of, a "SHEET TITLE" label.
      const below = l.y - label.y;
      const under = below > 0 && below < 7 * Math.max(label.h, l.h) && l.x > label.x - 2 * label.h && l.x < label.x + Math.max(label.w, 12 * label.h);
      const beside = Math.abs(below) < 0.6 * Math.max(label.h, l.h) && l.x > label.x + label.w && l.x - (label.x + label.w) < 14 * label.h;
      if (under || beside) score += 1.2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = l;
    }
  }
  if (!best) return '';
  // Titles often run over two or three lines of the same lettering.
  const picked = [best];
  const grow = (dir: 1 | -1) => {
    for (;;) {
      const edge = dir === 1 ? picked[picked.length - 1]! : picked[0]!;
      const next = pool.find(
        (l) =>
          !picked.includes(l) &&
          Math.abs(l.h - edge.h) < 0.12 * edge.h &&
          (dir === 1 ? l.y > edge.y : l.y < edge.y) &&
          Math.abs(l.y - edge.y) < 1.75 * edge.h &&
          (Math.abs(l.x - edge.x) < edge.h || Math.abs(l.x + l.w / 2 - (edge.x + edge.w / 2)) < 1.5 * edge.h),
      );
      if (!next || picked.length >= 3) return;
      if (dir === 1) picked.push(next);
      else picked.unshift(next);
    }
  };
  grow(1);
  grow(-1);
  return picked.map((l) => l.str).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Reads the sheet number and title from the words on a page. `boilerplate` holds lines that
 * repeat on most sheets of a set (project name, firm, address) and so cannot be the sheet title.
 */
export function readTitleBlock(lines: Line[], W: number, H: number, boilerplate?: Set<string>): BlockGuess {
  const num = findNumber(lines, W, H);
  if (!num) return { sheetNumber: '', title: '' };
  return { sheetNumber: num.num.toUpperCase(), title: findTitle(lines, num, W, H, boilerplate) };
}

/** Lines that show up on most pages of a set: the parts of the title block that are the same on every sheet. */
export function repeatedLines(pages: Line[][]): Set<string> {
  const out = new Set<string>();
  if (pages.length < 3) return out;
  const counts = new Map<string, number>();
  for (const lines of pages) {
    for (const s of new Set(lines.map((l) => norm(l.str)))) counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const need = Math.max(3, Math.ceil(pages.length * 0.6));
  for (const [s, n] of counts) if (n >= need) out.add(s);
  return out;
}
