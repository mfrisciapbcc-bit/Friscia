/**
 * PBCC cost codes.
 *
 * A cost code is written "CODE-DIST Description", for example "7500-01 Roofing":
 * the cost code, then the distribution code that says what kind of cost it is.
 * The list below comes from the company budget form. Anything typed that is not
 * on the list is kept exactly as entered, so older or one-off codes still work.
 */

export interface DistributionCode {
  code: string;
  name: string;
}

export const DISTRIBUTION_CODES: DistributionCode[] = [
  { code: '01', name: 'Subcontractor' },
  { code: '02', name: 'Material' },
  { code: '03', name: 'Equipment' },
  { code: '04', name: 'Overhead' },
  { code: '05', name: 'Other / general conditions' },
  { code: '10', name: 'Labor' },
];

export type CostCodeGroup = 'Subcontractors' | 'General conditions' | 'Profit' | 'Other';

export interface PbccCode {
  code: string;
  name: string;
  group: Exclude<CostCodeGroup, 'Other'>;
  /** The distribution code this cost code is normally entered with. */
  dist: string;
}

const gc = (code: string, name: string, dist = '05'): PbccCode => ({ code, name, group: 'General conditions', dist });
const sub = (code: string, name: string): PbccCode => ({ code, name, group: 'Subcontractors', dist: '01' });

export const PBCC_CODES: PbccCode[] = [
  // General conditions
  gc('60', 'Bonds'),
  gc('100', 'Demolition'),
  gc('102', 'Contingency Allowance'),
  gc('103', 'General Conditions'),
  gc('105', 'Survey / Building Site'),
  gc('106', 'Permits'),
  gc('134', 'Drawings'),
  gc('142', 'Soil & Concrete Tests', '02'),
  gc('144', 'Inspection'),
  gc('151', 'Temporary Utilities'),
  gc('153', 'Barricades'),
  gc('154', 'Security'),
  gc('156', 'Dumpsters', '02'),
  gc('158', 'Project Signs', '02'),
  gc('159', 'Trailer', '03'),
  gc('170', 'Material', '02'),
  gc('171', 'Final Cleaning'),
  gc('200', 'Drywall', '10'),
  gc('300', 'Carpentry', '10'),
  gc('400', 'Millwork', '02'),
  gc('500', 'Superintendent'),
  gc('550', 'PM'),
  gc('810', 'Metal Doors & Frames', '02'),
  gc('870', 'Hardware', '02'),
  gc('1010', 'Chalkboards', '02'),
  gc('1080', 'Toilet Accessories', '02'),
  gc('1263', 'Misc. Tools', '03'),
  gc('1267', 'Mats & Rugs', '02'),
  gc('1305', 'New Phase'),
  gc('1460', 'Hoists & Cranes', '03'),
  gc('1700', 'Appliances', '02'),
  gc('1900', 'Arch & Eng Svs', '02'),
  // Subcontractors
  sub('2050', 'Demolition'),
  sub('2051', 'Asbestos Removal'),
  sub('2200', 'Excavation'),
  sub('2500', 'Paving'),
  sub('2800', 'Fence'),
  sub('2900', 'Landscaping'),
  sub('3300', 'Concrete / Cast-in-Place'),
  sub('3500', 'Concrete'),
  sub('4200', 'Masonry'),
  sub('5120', 'Structural Steel'),
  sub('5520', 'Iron Railings & Fence'),
  sub('6100', 'Carpentry'),
  sub('6130', 'Heavy Timber'),
  sub('7100', 'Waterproofing'),
  sub('7200', 'Insulation & Fireproofing'),
  sub('7400', 'Siding'),
  sub('7500', 'Roofing'),
  sub('8300', 'Overhead Doors'),
  sub('8800', 'Glazing'),
  sub('9200', 'Plastering'),
  sub('9250', 'Drywall / Taping'),
  sub('9300', 'Tile / Ceramic / Quarry / Marble'),
  sub('9400', 'Terrazzo'),
  sub('9500', 'Acoustical Ceiling'),
  sub('9550', 'Wood Flooring'),
  sub('9640', 'Floor Patching'),
  sub('9650', 'Resilient Flooring'),
  sub('9651', 'Floor Prep'),
  sub('9680', 'Carpeting'),
  sub('9900', 'Paint & Wallcover'),
  sub('10150', 'Toilet Partitions'),
  sub('10500', 'Millwork'),
  sub('10650', 'Folding Partitions'),
  sub('11130', 'Audio Visual'),
  sub('11160', 'Loading Dock'),
  sub('14200', 'Elevators'),
  sub('15300', 'Sprinkler'),
  sub('15400', 'Plumbing'),
  sub('15500', 'HVAC'),
  sub('16000', 'Electrical'),
  sub('16001', 'Alarm Work'),
  // Profit
  { code: '95000', name: 'Projected Profit', group: 'Profit', dist: '05' },
];

const BY_CODE = new Map(PBCC_CODES.map((c) => [c.code, c]));
const DIST_SET = new Set(DISTRIBUTION_CODES.map((d) => d.code));

export function pbccCode(code: string): PbccCode | undefined {
  return BY_CODE.get(code);
}

export function distributionName(dist: string): string {
  return DISTRIBUTION_CODES.find((d) => d.code === dist)?.name ?? '';
}

/** "7500", "01", "Roofing" -> "7500-01 Roofing". */
export function formatCostCode(code: string, dist: string, name: string): string {
  const head = dist ? `${code}-${dist}` : code;
  return name ? `${head} ${name}` : head;
}

export interface ParsedCostCode {
  code: string;
  /** '' when the value has no distribution code. */
  dist: string;
  name: string;
}

/**
 * Reads a PBCC-style code ("7500-01 Roofing", "550 PM", "135", "7500 - Roofing").
 * Returns null for anything else (free text, CSI division or section numbers such
 * as "02 Demolition" or "22 Plumbing", eGordian line numbers), which the app
 * treats as a custom code and leaves alone.
 */
export function parseCostCode(value: unknown): ParsedCostCode | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  const m = /^([1-9]\d{1,4})(?:-(\d{2}))?(?=\s|$)\s*(.*)$/.exec(s);
  if (!m) return null;
  const [, code, dist = '', rest] = m;
  if (dist && !DIST_SET.has(dist)) return null;
  if (!dist) {
    const known = BY_CODE.has(code);
    // "03 05 13 00-0016" style numbers are not PBCC codes: a bare code must be followed by words.
    if (/^\d/.test(rest) && (!known || code.length < 3)) return null;
    // A bare two-digit number that is not on the list is a CSI division ("22 Plumbing"), not a PBCC code.
    if (!known && code.length < 3) return null;
  }
  // "7500 - Roofing" names the same code as "7500 Roofing".
  return { code, dist, name: rest.replace(/^[-\u2013\u2014:]\s*/, '').trim() };
}

/** The standard spelling of a code, at its usual distribution code. */
export function standardCostCode(c: PbccCode, dist = c.dist): string {
  return formatCostCode(c.code, dist, c.name);
}

/** Every PBCC code at its usual distribution code, for pickers. */
export const COST_CODE_OPTIONS: string[] = PBCC_CODES.map((c) => standardCostCode(c));

/**
 * Tidies a code into the standard "CODE-DIST Description" spelling where it can:
 * fills in a missing description or distribution code from the PBCC list.
 * Text that is not a PBCC code comes back unchanged.
 */
export function normalizeCostCode(raw: unknown, distHint = ''): string {
  if (typeof raw !== 'string') return '';
  const p = parseCostCode(raw);
  if (!p) return raw.trim();
  const known = BY_CODE.get(p.code);
  const dist = p.dist || (DIST_SET.has(distHint) ? distHint : '') || known?.dist || '';
  return formatCostCode(p.code, dist, p.name || known?.name || '');
}

/** The order the company budget sheet lists its sections in. */
export const COST_CODE_GROUPS: CostCodeGroup[] = ['Subcontractors', 'General conditions', 'Profit', 'Other'];

const GC_PREFIX = /^\s*(gc|general\s+conditions?)\b\s*[-\u2013\u2014:]?\s*/i;
const SUB_PREFIX = /^\s*sub(s|contractors?)?\b\s*[-\u2013\u2014:]?\s*/i;
const PROFIT = /^(projected\s+|net\s+)?profit\b|^(overhead|oh)\s*(&|and)\s*(profit|p)\b/i;

const plainName = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/** Each PBCC name, and each part of a name like "Tile / Ceramic / Quarry / Marble", to the code it names. When two codes share a name, the section given first wins. */
const nameMap = (first: PbccCode['group']) => {
  const map = new Map<string, PbccCode>();
  for (const c of [...PBCC_CODES.filter((x) => x.group === first), ...PBCC_CODES.filter((x) => x.group !== first)]) {
    for (const n of [c.name, ...c.name.split('/')]) {
      const key = plainName(n);
      if (key && !map.has(key)) map.set(key, c);
    }
  }
  return map;
};
/** A plain trade name ("Demolition", "Carpentry") on a budget is normally the subcontract; after "GC -" it is the company's own. */
const BY_NAME_SUB = nameMap('Subcontractors');
const BY_NAME_GC = nameMap('General conditions');

/**
 * The PBCC code a free-text cost code names, for text that is not written as a
 * PBCC code: "Roofing", "Sub - Electrical", "22 Plumbing", "GC - Dumpsters".
 * Leading "GC" / "Sub" prefixes and leading section numbers are ignored, and so
 * is anything after a dash or bracket ("Roofing - tear off", "Electrical (base bid)").
 */
export function pbccCodeForText(value: unknown): PbccCode | undefined {
  if (typeof value !== 'string' || parseCostCode(value)) return undefined;
  const names = GC_PREFIX.test(value) ? BY_NAME_GC : BY_NAME_SUB;
  const text = value.replace(GC_PREFIX, '').replace(SUB_PREFIX, '').replace(/^[\d\s.-]+(?=[a-z])/i, '');
  const whole = plainName(text);
  if (!whole) return undefined;
  const head = plainName(text.split(/\s[-\u2013\u2014]\s|[(:,]/)[0] ?? '');
  return names.get(whole) ?? (head ? names.get(head) : undefined);
}

/**
 * Which section of the budget a code belongs in. PBCC codes go by their
 * distribution code, then by the list, then by number. Free text goes by its
 * "GC" / "Sub" prefix, then by the PBCC name it uses ("Roofing" is a
 * subcontractor code), then by a leading CSI division number; text starting
 * "Profit" or "Projected profit" is profit; everything else is "Other".
 */
export function costCodeGroup(value: unknown): CostCodeGroup {
  const p = parseCostCode(value);
  if (!p) {
    if (typeof value !== 'string') return 'Other';
    const bare = value.replace(GC_PREFIX, '').replace(SUB_PREFIX, '').replace(/^[\d\s.-]+(?=[a-z])/i, '').trim();
    if (PROFIT.test(bare)) return 'Profit';
    if (GC_PREFIX.test(value)) return 'General conditions';
    if (SUB_PREFIX.test(value)) return 'Subcontractors';
    const named = pbccCodeForText(value);
    if (named) return named.group;
    // A CSI MasterFormat number ("02 Abatement", "05 Metals", eGordian "03 05 13 00-0016"): division 01 is
    // general requirements, divisions 02 to 49 are the trades.
    const division = /^\s*(\d{2})(?=[\s.-]|$)/.exec(value)?.[1];
    if (division !== undefined && Number(division) <= 49) return Number(division) <= 1 ? 'General conditions' : 'Subcontractors';
    return 'Other';
  }
  if (p.code === '95000') return 'Profit';
  if (p.dist === '01') return 'Subcontractors';
  if (p.dist) return 'General conditions';
  return BY_CODE.get(p.code)?.group ?? (Number(p.code) >= 2000 ? 'Subcontractors' : 'General conditions');
}

const BOUGHT_OUT_DIST = new Set(['01', '02', '03']);

/**
 * True when the cost code is for work normally bought out on a subcontract or
 * purchase order (subcontractor, material, equipment), rather than the
 * company's own labour, overhead or general conditions such as the
 * superintendent. Free text that cannot be read is assumed to be bought out.
 */
export function costCodeIsBoughtOut(value: unknown): boolean {
  const p = parseCostCode(value);
  if (p) {
    if (p.code === '95000') return false;
    if (p.dist) return BOUGHT_OUT_DIST.has(p.dist);
    const known = BY_CODE.get(p.code);
    return known ? BOUGHT_OUT_DIST.has(known.dist) : Number(p.code) >= 2000;
  }
  const group = costCodeGroup(value);
  if (group === 'Profit') return false;
  if (group === 'Subcontractors') return true;
  const named = pbccCodeForText(value);
  if (named) return BOUGHT_OUT_DIST.has(named.dist);
  return group !== 'General conditions';
}

/** Where a code sorts: its PBCC number (or the number of the PBCC name it uses), then its distribution code. */
function sortKey(value: string): { n: number; dist: string; name: string; exact: number } | null {
  const p = parseCostCode(value);
  if (p) return { n: Number(p.code), dist: p.dist, name: p.name, exact: 0 };
  const named = pbccCodeForText(value);
  return named ? { n: Number(named.code), dist: named.dist, name: value, exact: 1 } : null;
}

/** Sorts PBCC codes by number, then distribution code; free text that names a PBCC code sorts with it; other text goes last, A to Z. */
export function compareCostCodes(a: string, b: string): number {
  const pa = sortKey(a);
  const pb = sortKey(b);
  if (pa && pb) return pa.n - pb.n || pa.exact - pb.exact || pa.dist.localeCompare(pb.dist) || pa.name.localeCompare(pb.name) || a.localeCompare(b);
  if (pa) return -1;
  if (pb) return 1;
  return a.localeCompare(b, undefined, { numeric: true });
}

/**
 * Splits a code for display: the number part ("7500-01") and the words ("Roofing").
 * Custom text comes back whole, as the name, with an empty head. Used by the picker,
 * where the standard spelling is shown.
 */
export function costCodeParts(value: string): { head: string; name: string } {
  const p = parseCostCode(value);
  if (!p) return { head: '', name: value.trim() };
  return { head: p.dist ? `${p.code}-${p.dist}` : p.code, name: p.name };
}

/**
 * Splits a code exactly as it was typed: the number part as written, then the
 * rest of the text untouched (spaces, dashes and capitals kept), so two spellings
 * of the same code never look alike. head + rest is always the trimmed value.
 */
export function costCodeTextParts(value: string): { head: string; rest: string } {
  const s = value.trim();
  if (!parseCostCode(s)) return { head: '', rest: s };
  const head = /^\d+(?:-\d{2})?/.exec(s)?.[0] ?? '';
  return { head, rest: s.slice(head.length) };
}

/** A key that is the same for spellings of one code that differ only by spacing, capitals or a missing description: "7500 - Roofing", "7500-01  roofing". */
export function costCodeLooseKey(value: string): string {
  return normalizeCostCode(value.replace(/\s+/g, ' ')).toLowerCase();
}

/** True when the value is already written the standard way (or is custom text, which has no standard). */
export function isStandardCostCode(value: string): boolean {
  return normalizeCostCode(value) === value;
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9&]+/).filter(Boolean);

/**
 * Finds PBCC codes by number ("75", "7500-01") or by words in the name
 * ("roof", "soil test"). Best matches first; an empty search returns the whole list.
 */
export function searchPbccCodes(query: string): PbccCode[] {
  // A distribution code typed after the number ("7500-01") is not part of the search.
  const tokens = words(query.trim().replace(/^(\d+)\s*-\s*\d{0,2}(?=\s|$)/, '$1'));
  if (!tokens.length) return PBCC_CODES;
  const scored: { c: PbccCode; score: number; i: number }[] = [];
  PBCC_CODES.forEach((c, i) => {
    const nameWords = words(c.name);
    let score = 0;
    for (const t of tokens) {
      if (/^\d+$/.test(t) && c.code === t) score += 0;
      else if (/^\d+$/.test(t) && c.code.startsWith(t)) score += 1;
      else if (nameWords.some((w) => w.startsWith(t))) score += 2;
      else if (c.name.toLowerCase().includes(t)) score += 3;
      else return;
    }
    scored.push({ c, score, i });
  });
  return scored.sort((a, b) => a.score - b.score || a.i - b.i).map((x) => x.c);
}

/**
 * How well a cost code written on a budget matches a search, for the picker: lower is better, null
 * is no match. A number matches the start of the code; a word matches the start of a word in the
 * text ("roof" finds "Roofing" first) or, less well, anywhere in it ("Fireproofing").
 */
export function costCodeTextScore(text: string, query: string): number | null {
  const tokens = words(query.trim().replace(/^(\d+)\s*-\s*\d{0,2}(?=\s|$)/, '$1'));
  const lead = /^\s*(\d+)/.exec(text)?.[1] ?? '';
  const textWords = words(text);
  const hay = text.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (/^\d+$/.test(t) && lead === t) score += 0;
    else if (/^\d+$/.test(t) && lead.startsWith(t)) score += 1;
    else if (textWords.some((w) => w.startsWith(t))) score += 2;
    else if (hay.includes(t)) score += 3;
    else return null;
  }
  return score;
}

/** True when every word of the search appears in the text. Used to filter codes typed on a budget. */
export function costCodeTextMatches(text: string, query: string): boolean {
  return costCodeTextScore(text, query) !== null;
}
