import type { AppData, Project, ToolRecord } from '../../lib/types';
import { changeOrderTotal, tableRows } from '../../lib/tools';
import { COST_CODE_GROUPS, compareCostCodes, costCodeGroup, costCodeIsBoughtOut, costCodeLooseKey, type CostCodeGroup } from '../../lib/costCodes';

/**
 * The budget roll-up. Everything the Budget page, the project home page, a budget
 * line's own page and the assistant show about money by cost code comes from
 * computeBudget(), so the figures always agree.
 *
 * Cost codes are plain text on budget lines, commitments and change-order line
 * items; they are joined exactly as typed (only spaces at the ends are ignored).
 */

const num = (v: unknown) => Number(v) || 0;
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const PENDING_CO = ['Draft', 'Pending Pricing', 'Submitted'];

/** The row that collects items with a blank cost code. */
export const NO_COST_CODE = '(no cost code)';

/**
 * How a row's % complete was arrived at: typed on the budget line, worked out from invoices,
 * both (the cost code is on several budget lines and only some have a typed %), or not at all.
 */
export type PercentBasis = 'typed' | 'invoiced' | 'mixed' | 'none';

/** One invoice logged on a budget line. */
export interface BudgetInvoice {
  lineId: string;
  /** The budget line's number, e.g. "B-012". */
  lineNumber: string;
  /** Position in that line's invoice list. */
  index: number;
  date: string;
  invoiceNo: string;
  amount: number;
  note: string;
}

/** A commitment (subcontract or purchase order) under a cost code. */
export interface BudgetCommitment {
  id: string;
  number: string;
  title: string;
  companyId: string;
  company: string;
  status: string;
  /** Counted in the row's Committed figure (executed value plus approved change orders). */
  committed: number;
  /** Counted in the row's pending commitments (out for signature, or pending change orders). */
  pending: number;
  /** "Billed to date" on the commitment; counted in the row's Invoiced figure. */
  billed: number;
}

/** A prime-contract change order with lines under a cost code. */
export interface BudgetChange {
  id: string;
  number: string;
  title: string;
  status: string;
  state: 'approved' | 'pending';
  /** The part of the change order under this cost code, markup included. */
  amount: number;
}

export interface BudgetFigures {
  original: number;
  /** Approved prime-contract change orders. */
  approved: number;
  /** Prime-contract change orders not yet approved (draft, pending pricing, submitted). */
  pending: number;
  /** Original budget plus approved change orders. */
  revised: number;
  /** Executed and complete commitments, with their approved change orders. */
  committed: number;
  /** Commitments out for signature, plus pending change orders on executed commitments. */
  pendingCommit: number;
  projected: number;
  /** Revised budget minus projected cost. Positive is money left. */
  variance: number;
  /** Invoices logged on budget lines plus "billed to date" on commitments. */
  invoiced: number;
  invoicedOnLines: number;
  invoicedOnCommitments: number;
  /** Revised budget minus invoiced. */
  remaining: number;
  /**
   * Percent complete, 0 to 100 or more. For a row: the % typed on the budget line,
   * otherwise invoiced divided by revised budget (never below 0). For a subtotal or total:
   * weighted by money across the cost codes, leaving profit out. Null when it cannot be worked out.
   */
  percentComplete: number | null;
  /** True when more has been invoiced than the revised budget allows. */
  overInvoiced: boolean;
}

export interface BudgetRow extends BudgetFigures {
  /** The cost code exactly as typed, or "(no cost code)" for items without one. */
  code: string;
  /** False for the row that collects items with a blank cost code. */
  hasCode: boolean;
  group: CostCodeGroup;
  /** The budget line for this code, if there is one. Rows without one are "unbudgeted". */
  lineId?: string;
  /** Every budget line under this code (normally one). */
  lineIds: string[];
  /** The sub or vendor chosen on the budget line. */
  companyId?: string;
  /** Name to show: the budget line's sub / vendor, else whoever holds the commitments. */
  vendor: string;
  /** The % typed on the budget line (0 to 100), if any. On several lines: their typed %, weighted by budget. */
  percentTyped: number | null;
  /** What invoiced divided by revised budget works out to, whether or not a % is typed. */
  percentFromInvoices: number | null;
  percentBasis: PercentBasis;
  invoices: BudgetInvoice[];
  commitments: BudgetCommitment[];
  changeOrders: BudgetChange[];
  /**
   * Only on the "(no cost code)" row: how much of its commitments is counted against the open
   * budget of subcontract, material and equipment cost codes that have nothing committed yet,
   * instead of being added to projected cost again.
   */
  setAgainstOpenBudget: number;
  /** Other rows whose cost code is the same code written another way ("7500 - Roofing" and "7500-01 Roofing"). */
  similarTo: string[];
}

export interface BudgetTotals extends BudgetFigures {
  /** Revised budget of the profit lines. */
  profitBudget: number;
  /** Revised budget without the profit lines: what the job is expected to cost. */
  costBudget: number;
}

export interface BudgetGroup {
  group: CostCodeGroup;
  rows: BudgetRow[];
  totals: BudgetTotals;
}

export interface BudgetSummary {
  /** One row per cost code: grouped, then in PBCC order. */
  rows: BudgetRow[];
  /** The same rows by section (Subcontractors, General conditions, Profit, Other), each with a subtotal. */
  groups: BudgetGroup[];
  totals: BudgetTotals;
  contract: { original: number; approved: number; pending: number; revised: number };
  /** Revised contract minus projected cost. */
  projectedMargin: number;
  /**
   * Commitments with no cost code. When there are any, projected cost and margin are an estimate:
   * the page cannot tell which budget they belong to.
   */
  uncoded: { commitments: number; count: number; setAgainstOpenBudget: number };
}

/** The invoices logged on one budget line. Rows left completely blank are skipped. */
export function lineInvoices(line: ToolRecord): BudgetInvoice[] {
  const out: BudgetInvoice[] = [];
  tableRows(line, 'invoices').forEach((row, index) => {
    const inv = { lineId: line.id, lineNumber: line.number, index, date: str(row.date), invoiceNo: str(row.invoiceNo).trim(), amount: num(row.amount), note: str(row.note).trim() };
    if (inv.amount || inv.invoiceNo || inv.note || inv.date) out.push(inv);
  });
  return out;
}

/** The % complete typed on a budget line (kept within 0 to 100), or null when it was left blank. */
export function typedPercent(line: ToolRecord): number | null {
  const v = line.percentComplete;
  if (v === '' || v == null) return null;
  const n = Number(v);
  return isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
}

/** Whole-number percent for display. Just over 100 still reads as over, and almost done never reads as done. */
export function roundPercent(p: number): number {
  if (p > 100) return Math.ceil(p - 1e-9);
  if (p > 99 && p < 100) return 99;
  return Math.round(p);
}

const blankFigures = (): BudgetFigures => ({
  original: 0,
  approved: 0,
  pending: 0,
  revised: 0,
  committed: 0,
  pendingCommit: 0,
  projected: 0,
  variance: 0,
  invoiced: 0,
  invoicedOnLines: 0,
  invoicedOnCommitments: 0,
  remaining: 0,
  percentComplete: null,
  overInvoiced: false,
});

interface Working extends BudgetRow {
  /** Each budget line under the code: its budget, typed % (or null) and the invoices logged on it. */
  lines: { budget: number; pct: number | null; invoiced: number }[];
}

/** Money earned on a row, for weighting: its % complete of its revised budget, or what has been invoiced when there is no %. */
function earned(r: BudgetRow): number {
  return r.percentComplete !== null ? (r.revised * r.percentComplete) / 100 : r.invoiced;
}

function totalsOf(rows: BudgetRow[]): BudgetTotals {
  const t: BudgetTotals = { ...blankFigures(), profitBudget: 0, costBudget: 0 };
  let earnedSum = 0;
  for (const r of rows) {
    t.original += r.original;
    t.approved += r.approved;
    t.pending += r.pending;
    t.revised += r.revised;
    t.committed += r.committed;
    t.pendingCommit += r.pendingCommit;
    t.projected += r.projected;
    t.variance += r.variance;
    t.invoiced += r.invoiced;
    t.invoicedOnLines += r.invoicedOnLines;
    t.invoicedOnCommitments += r.invoicedOnCommitments;
    t.remaining += r.remaining;
    if (r.group === 'Profit') {
      t.profitBudget += r.revised;
    } else {
      t.costBudget += r.revised;
      earnedSum += earned(r);
    }
  }
  t.percentComplete = t.costBudget > 0 ? (earnedSum / t.costBudget) * 100 : null;
  t.overInvoiced = t.invoiced > t.revised + 0.005 && t.invoiced > 0;
  return t;
}

export function computeBudget(data: AppData, project: Project): BudgetSummary {
  const recs = (tool: string) => (data.records[tool] ?? []).filter((r) => r.projectId === project.id);
  const companyName = (id: unknown) => (typeof id === 'string' && id ? (data.companies.find((c) => c.id === id)?.name ?? '') : '');

  const map = new Map<string, Working>();
  const row = (rawCode: unknown): Working => {
    const code = str(rawCode).trim();
    const key = code || NO_COST_CODE;
    let r = map.get(key);
    if (!r) {
      r = {
        ...blankFigures(),
        code: key,
        hasCode: !!code,
        group: code ? costCodeGroup(code) : 'Other',
        lineIds: [],
        vendor: '',
        percentTyped: null,
        percentFromInvoices: null,
        percentBasis: 'none',
        invoices: [],
        commitments: [],
        changeOrders: [],
        setAgainstOpenBudget: 0,
        similarTo: [],
        lines: [],
      };
      map.set(key, r);
    }
    return r;
  };

  for (const b of recs('budget')) {
    const r = row(b.costCode);
    r.original += num(b.originalBudget);
    r.lineId = b.id;
    r.lineIds.push(b.id);
    if (!r.companyId && typeof b.companyId === 'string' && b.companyId) r.companyId = b.companyId;
    const invoices = lineInvoices(b);
    r.invoices.push(...invoices);
    const onLine = invoices.reduce((s, i) => s + i.amount, 0);
    r.invoicedOnLines += onLine;
    r.lines.push({ budget: num(b.originalBudget), pct: typedPercent(b), invoiced: onLine });
  }

  const cos = recs('changeOrders');
  const contract = { original: project.contractValue || 0, approved: 0, pending: 0, revised: 0 };
  for (const co of cos.filter((x) => x.contract !== 'Commitment')) {
    const markup = 1 + num(co.markupPct) / 100;
    const approved = co.status === 'Approved';
    const pending = PENDING_CO.includes(String(co.status));
    if (approved) contract.approved += changeOrderTotal(co);
    if (pending) contract.pending += changeOrderTotal(co);
    if (!approved && !pending) continue;
    const perCode = new Map<Working, number>();
    for (const line of tableRows(co, 'lineItems')) {
      const amt = num(line.qty) * num(line.unitCost) * markup;
      const r = row(line.costCode);
      if (approved) r.approved += amt;
      else r.pending += amt;
      perCode.set(r, (perCode.get(r) ?? 0) + amt);
    }
    for (const [r, amount] of perCode) r.changeOrders.push({ id: co.id, number: co.number, title: str(co.title), status: str(co.status), state: approved ? 'approved' : 'pending', amount });
  }
  contract.revised = contract.original + contract.approved;

  for (const sc of recs('commitments')) {
    const r = row(sc.costCode);
    const scCos = cos.filter((co) => co.contract === 'Commitment' && co.commitmentId === sc.id);
    const approvedCos = scCos.filter((co) => co.status === 'Approved').reduce((s, co) => s + changeOrderTotal(co), 0);
    const pendingCos = scCos.filter((co) => PENDING_CO.includes(String(co.status))).reduce((s, co) => s + changeOrderTotal(co), 0);
    let committed = 0;
    let pending = 0;
    if (sc.status === 'Executed' || sc.status === 'Complete') {
      committed = num(sc.originalValue) + approvedCos;
      pending = pendingCos;
    } else if (sc.status === 'Out for Signature') {
      pending = num(sc.originalValue);
    }
    const billed = num(sc.billedToDate);
    r.committed += committed;
    r.pendingCommit += pending;
    r.invoicedOnCommitments += billed;
    r.commitments.push({ id: sc.id, number: sc.number, title: str(sc.title), companyId: str(sc.companyId), company: companyName(sc.companyId), status: str(sc.status), committed, pending, billed });
  }

  const rows: BudgetRow[] = [...map.values()]
    .sort((a, b) => COST_CODE_GROUPS.indexOf(a.group) - COST_CODE_GROUPS.indexOf(b.group) || Number(b.hasCode) - Number(a.hasCode) || compareCostCodes(a.code, b.code))
    .map(({ lines, ...r }) => {
      r.revised = r.original + r.approved;
      r.invoiced = r.invoicedOnLines + r.invoicedOnCommitments;
      r.remaining = r.revised - r.invoiced;
      r.overInvoiced = r.invoiced > r.revised + 0.005 && r.invoiced > 0;

      // Bought-out codes are projected at what is committed plus what is pending; codes with no
      // commitment are assumed to land on their revised budget. Profit is not a cost. Whatever
      // the projection, a code cannot end up costing less than has already been invoiced. (A code
      // that only carries a credit, such as a deduct change order, is projected at that credit.)
      const exposure = r.committed + r.pendingCommit;
      const base = exposure > 0 ? Math.max(exposure, r.committed) : r.group === 'Profit' ? 0 : r.revised;
      r.projected = r.invoiced > 0 ? Math.max(base, r.invoiced) : base;
      r.variance = r.revised - r.projected;

      // A credit can take invoiced below zero; % complete never goes below 0%.
      r.percentFromInvoices = r.revised > 0 ? Math.max(0, (r.invoiced / r.revised) * 100) : null;
      const typed = lines.filter((l): l is { budget: number; pct: number; invoiced: number } => l.pct !== null);
      if (typed.length) {
        const weight = typed.reduce((s, l) => s + Math.abs(l.budget), 0);
        r.percentTyped = weight ? typed.reduce((s, l) => s + l.pct * Math.abs(l.budget), 0) / weight : typed.reduce((s, l) => s + l.pct, 0) / typed.length;
      }
      if (typed.length && typed.length === lines.length) {
        r.percentComplete = r.percentTyped;
        r.percentBasis = 'typed';
      } else if (typed.length && r.revised > 0) {
        // The code is on several budget lines and only some have a typed %: each typed line counts
        // its % of its own budget, and the rest of the budget counts what has been invoiced on the
        // other lines and on the commitments.
        const earnedTyped = typed.reduce((s, l) => s + (l.budget * l.pct) / 100, 0);
        const invoicedElsewhere = lines.filter((l) => l.pct === null).reduce((s, l) => s + l.invoiced, 0) + r.invoicedOnCommitments;
        r.percentComplete = Math.max(0, ((earnedTyped + invoicedElsewhere) / r.revised) * 100);
        r.percentBasis = 'mixed';
      } else if (r.percentFromInvoices !== null && r.group !== 'Profit') {
        r.percentComplete = r.percentFromInvoices;
        r.percentBasis = 'invoiced';
      }

      const holders = [...new Set(r.commitments.map((c) => c.company).filter(Boolean))];
      r.vendor = companyName(r.companyId) || (holders.length > 2 ? `${holders.length} companies` : holders.join(', '));
      r.invoices.sort((a, b) => a.date.localeCompare(b.date));
      return r;
    });

  // Commitments with no cost code cannot be matched to a budget row. They are almost always for
  // work that is in the budget, so they are counted against the budget still open on subcontract,
  // material and equipment cost codes that have nothing committed yet (never against the company's
  // own labour or general conditions, which are not bought out); only what is left over adds to
  // projected cost. Without this a job whose commitments were never coded would show its cost twice.
  // The rest of the row (budget lines with no cost code, change-order lines with none) is projected
  // like any other row with nothing bought: at its revised budget.
  const uncoded = rows.find((r) => !r.hasCode);
  const uncodedSummary = { commitments: 0, count: 0, setAgainstOpenBudget: 0 };
  if (uncoded) {
    const exposure = uncoded.committed + uncoded.pendingCommit;
    const commitBase = exposure > 0 ? Math.max(exposure, uncoded.committed) : 0;
    const commitProjected = uncoded.invoicedOnCommitments > 0 ? Math.max(commitBase, uncoded.invoicedOnCommitments) : commitBase;
    const ownProjected = uncoded.invoicedOnLines > 0 ? Math.max(uncoded.revised, uncoded.invoicedOnLines) : uncoded.revised;
    let absorbed = 0;
    if (commitProjected > 0) {
      const open =
        rows
          .filter((r) => r.hasCode && r.group !== 'Profit' && r.committed + r.pendingCommit === 0 && costCodeIsBoughtOut(r.code))
          .reduce((s, r) => s + Math.max(0, r.projected - r.invoiced), 0) + Math.max(0, ownProjected - uncoded.invoicedOnLines);
      absorbed = Math.min(open, Math.max(0, commitProjected - uncoded.invoicedOnCommitments));
    }
    uncoded.setAgainstOpenBudget = absorbed;
    uncoded.projected = ownProjected + commitProjected - absorbed;
    uncoded.variance = uncoded.revised - uncoded.projected;
    uncodedSummary.commitments = commitProjected;
    uncodedSummary.count = uncoded.commitments.filter((c) => c.committed || c.pending || c.billed).length;
    uncodedSummary.setAgainstOpenBudget = absorbed;
  }

  // The same code written two ways ("7500 - Roofing", "7500-01 Roofing") is two rows, because codes
  // are joined exactly as typed. Point each one at the other so nobody wonders why.
  const byLooseKey = new Map<string, BudgetRow[]>();
  for (const r of rows) if (r.hasCode) byLooseKey.set(costCodeLooseKey(r.code), [...(byLooseKey.get(costCodeLooseKey(r.code)) ?? []), r]);
  for (const same of byLooseKey.values()) if (same.length > 1) for (const r of same) r.similarTo = same.filter((x) => x !== r).map((x) => x.code);

  const groups: BudgetGroup[] = COST_CODE_GROUPS.map((group) => {
    const list = rows.filter((r) => r.group === group);
    return { group, rows: list, totals: totalsOf(list) };
  }).filter((g) => g.rows.length > 0);

  const totals = totalsOf(rows);
  return { rows, groups, totals, contract, projectedMargin: contract.revised - totals.projected, uncoded: uncodedSummary };
}

const cache = new WeakMap<AppData, Map<string, BudgetSummary>>();

/** computeBudget, remembered for as long as the data has not changed. */
export function budgetSummary(data: AppData, project: Project): BudgetSummary {
  let byProject = cache.get(data);
  if (!byProject) cache.set(data, (byProject = new Map()));
  let s = byProject.get(project.id);
  if (!s) byProject.set(project.id, (s = computeBudget(data, project)));
  return s;
}

/** The Budget page row a budget line belongs to, for showing the roll-up on the line's own page. */
export function budgetRowForLine(data: AppData, line: ToolRecord, project?: Project): BudgetRow | undefined {
  const p = project ?? data.projects.find((x) => x.id === line.projectId);
  return p ? budgetSummary(data, p).rows.find((r) => r.lineIds.includes(line.id)) : undefined;
}
