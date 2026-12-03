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
 * Reads a PBCC-style code ("7500-01 Roofing", "550 PM", "135"). Returns null for
 * anything else (free text, CSI section numbers, eGordian line numbers), which
 * the app treats as a custom code and leaves alone.
 */
export function parseCostCode(value: unknown): ParsedCostCode | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  const m = /^([1-9]\d{1,4})(?:-(\d{2}))?(?=\s|$)\s*(.*)$/.exec(s);
  if (!m) return null;
  const [, code, dist = '', rest] = m;
  if (dist && !DIST_SET.has(dist)) return null;
  // "03 05 13 00-0016" style numbers are not PBCC codes: a bare code must be followed by words.
  if (!dist && !BY_CODE.has(code) && /^\d/.test(rest)) return null;
  return { code, dist, name: rest.trim() };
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

export function costCodeGroup(value: unknown): CostCodeGroup {
  const p = parseCostCode(value);
  if (!p) return typeof value === 'string' && /^\s*gc\b/i.test(value) ? 'General conditions' : 'Other';
  if (p.code === '95000') return 'Profit';
  if (p.dist === '01') return 'Subcontractors';
  if (p.dist) return 'General conditions';
  return BY_CODE.get(p.code)?.group ?? (Number(p.code) >= 2000 ? 'Subcontractors' : 'General conditions');
}

/** Sorts PBCC codes by number, then distribution code; custom text goes last, A to Z. */
export function compareCostCodes(a: string, b: string): number {
  const pa = parseCostCode(a);
  const pb = parseCostCode(b);
  if (pa && pb) return Number(pa.code) - Number(pb.code) || pa.dist.localeCompare(pb.dist) || pa.name.localeCompare(pb.name);
  if (pa) return -1;
  if (pb) return 1;
  return a.localeCompare(b);
}
