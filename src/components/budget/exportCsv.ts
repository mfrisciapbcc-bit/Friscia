import type { Project } from '../../lib/types';
import { toCSV } from '../../lib/csv';
import type { BudgetFigures, BudgetRow, BudgetSummary } from './compute';

const money = (v: number) => v.toFixed(2);
const percent = (v: number | null) => (v === null ? '' : (Math.round(v * 10) / 10).toString());

const BASIS: Record<BudgetRow['percentBasis'], string> = {
  typed: 'Typed on the budget line',
  invoiced: 'Invoiced divided by revised budget',
  mixed: 'Typed on some budget lines, invoices for the rest',
  none: '',
};

const figureCells = (f: BudgetFigures, basis: string) => [
  money(f.original),
  money(f.approved),
  money(f.pending),
  money(f.revised),
  money(f.committed),
  money(f.pendingCommit),
  money(f.invoiced),
  percent(f.percentComplete),
  basis,
  money(f.remaining),
  money(f.projected),
  money(f.variance),
];

/**
 * Everything on the Budget page as one spreadsheet: the table (with the pending
 * figures in their own columns), each subtotal and the total, then the tiles,
 * then every invoice and billing behind the Invoiced column.
 */
export function budgetCsv(project: Project, summary: BudgetSummary): string {
  const { groups, totals, contract } = summary;
  const headers = [
    'Section',
    'Cost code',
    'Sub / vendor',
    'Original budget',
    'Approved change orders',
    'Pending change orders',
    'Revised budget',
    'Committed',
    'Pending commitments',
    'Invoiced',
    '% complete',
    '% complete comes from',
    'Remaining',
    'Projected cost',
    'Over / under',
    'Budget line',
    'Note',
  ];
  const rows: string[][] = [];
  for (const g of groups) {
    for (const r of g.rows) {
      const notes = [
        r.similarTo.length ? `Same code as ${r.similarTo.join(' and ')}, written differently` : '',
        r.setAgainstOpenBudget > 0 ? `${money(r.setAgainstOpenBudget)} of these commitments counted against open budget` : '',
      ].filter(Boolean);
      rows.push([g.group, r.code, r.vendor, ...figureCells(r, BASIS[r.percentBasis]), r.lineId ? 'Yes' : !r.hasCode ? '' : r.committed || r.pendingCommit || r.invoiced ? 'Unbudgeted' : 'No budget line', notes.join('. ')]);
    }
    if (groups.length > 1) rows.push([g.group, `${g.group} subtotal`, '', ...figureCells(g.totals, g.totals.percentComplete === null ? '' : 'Weighted by revised budget'), '']);
  }
  rows.push([
    '',
    'Total',
    '',
    ...figureCells(totals, totals.percentComplete === null ? '' : 'Weighted by revised budget, profit left out'),
    '',
    summary.uncoded.commitments > 0 ? `Projected cost is an estimate: ${money(summary.uncoded.commitments)} of commitments have no cost code` : '',
  ]);

  const share = (v: number) => (totals.costBudget > 0 ? `${Math.round((v / totals.costBudget) * 100)}% of revised budget` : '');
  rows.push(
    [],
    ['Summary', `${project.number} ${project.name}`],
    ['', 'Revised contract', money(contract.revised), `${money(contract.approved)} approved change orders`],
    ['', 'Pending prime change orders', money(contract.pending), 'Not yet in the contract'],
    ['', 'Revised budget', money(totals.costBudget), totals.profitBudget ? `Before ${money(totals.profitBudget)} profit` : ''],
    ['', 'Committed', money(totals.committed), share(totals.committed)],
    ['', 'Invoiced to date', money(totals.invoiced), share(totals.invoiced)],
    [
      '',
      'Projected margin',
      money(summary.projectedMargin),
      [
        contract.revised ? `${((summary.projectedMargin / contract.revised) * 100).toFixed(1)}% of revised contract` : '',
        summary.uncoded.commitments > 0 ? `Estimate: ${money(summary.uncoded.commitments)} of commitments have no cost code` : '',
      ]
        .filter(Boolean)
        .join('. '),
    ],
  );

  const detail: string[][] = [];
  for (const r of summary.rows) {
    for (const inv of r.invoices) detail.push(['', r.code, 'Invoice on the budget line', inv.date, inv.invoiceNo, r.vendor, money(inv.amount), inv.note]);
    for (const c of r.commitments) if (c.billed) detail.push(['', r.code, 'Billed to date on a commitment', '', c.number, c.company, money(c.billed), c.title]);
  }
  if (detail.length) rows.push([], ['Where Invoiced comes from', 'Cost code', 'Source', 'Date', 'Invoice or commitment number', 'Company', 'Amount', 'Note'], ...detail);

  return toCSV(headers, rows);
}
