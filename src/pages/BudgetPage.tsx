import { useCallback, useMemo, useState } from 'react';
import { Download, Plus, Wallet } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { fmtMoney, todayISO } from '../lib/format';
import { downloadText } from '../lib/csv';
import type { ToolRecord } from '../lib/types';
import { tableRows } from '../lib/tools';
import { Button, EmptyState, PageHeader, Panel, Stat, Toast } from '../components/ui';
import { computeBudget, roundPercent, type BudgetInvoice, type BudgetRow } from '../components/budget/compute';
import { BudgetTable } from '../components/budget/BudgetTable';
import { CreateLineDialog, InvoiceDialog, PercentDialog, type NewInvoice, type NewLine } from '../components/budget/BudgetDialogs';
import { budgetCsv } from '../components/budget/exportCsv';
import type { RowActions } from '../components/budget/BudgetRowDetail';
import { NotFound } from './NotFound';

// The roll-up itself lives in components/budget/compute.ts; it is re-exported here because
// the project home page (and anything else that wants budget figures) imports it from this page.
export { computeBudget } from '../components/budget/compute';
export type { BudgetChange, BudgetCommitment, BudgetFigures, BudgetGroup, BudgetInvoice, BudgetRow, BudgetSummary, BudgetTotals } from '../components/budget/compute';

type Dialog = { kind: 'invoice' | 'percent' | 'create'; code: string } | null;

const NOTES: { term: string; text: string }[] = [
  { term: 'Revised budget', text: 'Original budget plus approved change orders on the prime contract. Each change-order line goes to its own cost code, with the markup.' },
  { term: 'Committed', text: 'Signed subcontracts and purchase orders under the cost code, plus their approved change orders.' },
  { term: 'Pending', text: 'The small grey figures: change orders not approved yet, and commitments out for signature or with change orders still open. They are not in the budget or the committed figure.' },
  {
    term: 'Invoiced',
    text: 'Invoices logged on the budget line plus the billed to date on commitments under the same cost code. Open a row to see each one. Record a sub’s billing in one place only, on the commitment or on the budget line, so it is not counted twice.',
  },
  {
    term: '% complete',
    text: 'The % typed on the budget line (marked with a pencil), from 0 to 100. When none is typed, invoiced divided by revised budget, never below 0%. When a cost code is on several budget lines and only some have a typed %, each of those counts its % of its own budget and the rest of the budget counts what has been invoiced. Red means over 100%, or more invoiced than budgeted. Subtotals and the total weigh every cost code by its money and leave profit out.',
  },
  { term: 'Remaining', text: 'Revised budget minus invoiced.' },
  {
    term: 'Projected cost',
    text: 'Where a cost code is bought out: committed plus pending commitments. Where it is not: the revised budget. It is never less than what has already been invoiced. Profit is not a cost, so it has none. Commitments with no cost code are counted against the open budget of subcontract, material and equipment cost codes that have nothing committed yet (never against the company’s own labour or general conditions), and only what is left over is added; while there are any, projected cost and margin are marked as an estimate. Budget lines and change-order lines with no cost code are projected at their revised budget, like any other cost code.',
  },
  { term: 'Over / under', text: 'Revised budget minus projected cost. Green with a plus is money left; red is over budget.' },
];

export function BudgetPage() {
  const { project, data, createRecord, updateRecord, addComment } = useProjectRoute();
  const summary = useMemo(() => (project ? computeBudget(data, project) : null), [data, project]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [toast, setToast] = useState('');
  const closeDialog = useCallback(() => setDialog(null), []);
  const clearToast = useCallback(() => setToast(''), []);
  const toggle = useCallback((code: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(code)) next.add(code);
      return next;
    });
  }, []);

  if (!project || !summary) return <NotFound />;
  const { rows, totals, contract } = summary;
  const margin = summary.projectedMargin;
  const share = (v: number) => (totals.costBudget > 0 ? `${Math.round((v / totals.costBudget) * 100)}% of revised budget` : undefined);
  const line = (id: string | undefined): ToolRecord | undefined => (data.records.budget ?? []).find((b) => b.id === id);
  const dialogRow = (kind: NonNullable<Dialog>['kind']) => (dialog?.kind === kind ? (rows.find((r) => r.code === dialog.code) ?? null) : null);

  const saveInvoice = (row: BudgetRow, inv: NewInvoice) => {
    const target = line(row.lineId);
    if (!target) return;
    updateRecord('budget', target.id, { invoices: [...tableRows(target, 'invoices'), inv] });
    addComment('budget', target.id, `Logged invoice${inv.invoiceNo ? ` ${inv.invoiceNo}` : ''} for ${fmtMoney(inv.amount, true)}`, 'event');
    setExpanded((prev) => new Set(prev).add(row.code));
    setDialog(null);
    setToast(`Invoice added to ${row.code}`);
  };

  const removeInvoice = (row: BudgetRow, inv: BudgetInvoice) => {
    const target = line(inv.lineId);
    if (!target) return;
    updateRecord('budget', target.id, { invoices: tableRows(target, 'invoices').filter((_, i) => i !== inv.index) });
    addComment('budget', target.id, `Removed invoice${inv.invoiceNo ? ` ${inv.invoiceNo}` : ''} for ${fmtMoney(inv.amount, true)}`, 'event');
    setToast(`Invoice removed from ${row.code}`);
  };

  const savePercent = (row: BudgetRow, pct: number | null) => {
    // A cost code is normally one budget line; if it is on several, they all carry the same typed %.
    for (const id of row.lineIds) updateRecord('budget', id, { percentComplete: pct ?? '' });
    if (row.lineId && (pct !== null || row.percentTyped !== null)) {
      addComment('budget', row.lineId, pct === null ? 'Cleared the typed % complete' : `Set % complete to ${roundPercent(pct)}%`, 'event');
    }
    setDialog(null);
    setToast(pct === null ? `${row.code} now uses invoices for % complete` : `${row.code} set to ${roundPercent(pct)}% complete`);
  };

  const createLine = (row: BudgetRow, values: NewLine) => {
    createRecord('budget', project.id, { costCode: row.code, companyId: values.companyId, originalBudget: values.originalBudget, percentComplete: '', invoices: [], notes: '' });
    setDialog(null);
    setToast(`Budget line created for ${row.code}`);
  };

  const actions: RowActions = {
    addInvoice: (row) => setDialog({ kind: 'invoice', code: row.code }),
    removeInvoice,
    setPercent: (row) => setDialog({ kind: 'percent', code: row.code }),
    clearPercent: (row) => savePercent(row, null),
    createLine: (row) => setDialog({ kind: 'create', code: row.code }),
  };

  const invoiceRow = dialogRow('invoice');
  const percentRow = dialogRow('percent');
  const createRow = dialogRow('create');
  const companies = [...data.companies].sort((a, b) => a.name.localeCompare(b.name));
  const allOpen = rows.length > 0 && rows.every((r) => expanded.has(r.code));

  return (
    <div data-budget-project={project.id}>
      <PageHeader
        eyebrow={`${project.number} · ${project.name}`}
        icon={<Wallet size={28} />}
        title="Budget"
        meta={<span>Budget by cost code against change orders, commitments, invoices and projected cost.</span>}
        actions={
          <>
            <Button icon={<Download size={16} />} onClick={() => downloadText(`${project.number}-budget-${todayISO()}.csv`, budgetCsv(project, summary))} disabled={!rows.length}>
              Export CSV
            </Button>
            <Button variant="primary" icon={<Plus size={17} />} to={`/p/${project.id}/budget/new`}>
              New budget line
            </Button>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6" data-budget-tiles>
        <Stat label="Revised contract" value={fmtMoney(contract.revised)} sub={<>{fmtMoney(contract.approved)} approved COs</>} />
        <Stat label="Pending prime COs" value={fmtMoney(contract.pending)} sub="Not yet in contract" to={`/p/${project.id}/changeOrders`} />
        <Stat
          label="Revised budget"
          value={fmtMoney(totals.costBudget)}
          sub={totals.profitBudget ? <>Before {fmtMoney(totals.profitBudget)} profit</> : <>{fmtMoney(totals.original)} original</>}
        />
        <Stat label="Committed" value={fmtMoney(totals.committed)} sub={share(totals.committed)} to={`/p/${project.id}/commitments`} />
        <Stat label="Invoiced to date" value={fmtMoney(totals.invoiced)} sub={share(totals.invoiced)} tone={totals.costBudget > 0 && totals.invoiced > totals.costBudget ? 'danger' : undefined} />
        <Stat
          label="Projected margin"
          value={fmtMoney(margin)}
          tone={margin < 0 ? 'danger' : 'ok'}
          sub={
            summary.uncoded.commitments > 0 ? (
              <>
                {contract.revised ? `${((margin / contract.revised) * 100).toFixed(1)}% of revised contract. ` : ''}
                <span className="font-semibold text-ink" data-estimate>
                  Estimate: {fmtMoney(summary.uncoded.commitments)} of commitments have no cost code
                </span>
              </>
            ) : contract.revised ? (
              `${((margin / contract.revised) * 100).toFixed(1)}% of revised contract`
            ) : undefined
          }
        />
      </div>

      <Panel
        bodyClass="p-0"
        title="Cost codes"
        actions={
          rows.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setExpanded(allOpen ? new Set() : new Set(rows.map((r) => r.code)))}>
              {allOpen ? 'Close all rows' : 'Open all rows'}
            </Button>
          )
        }
      >
        {rows.length ? (
          <>
            <p className="border-b border-line px-4 py-2 text-[13px] text-muted">Open a row to see where its figures come from, add an invoice or set its % complete.</p>
            <BudgetTable summary={summary} projectId={project.id} expanded={expanded} onToggle={toggle} actions={actions} />
          </>
        ) : (
          <EmptyState icon={<Wallet size={22} />} title="No budget yet" action={<Button variant="primary" to={`/p/${project.id}/budget/new`}>Add the first cost code</Button>}>
            Enter the original budget by cost code. Change orders, commitments and invoices roll up here automatically.
          </EmptyState>
        )}
      </Panel>

      <section className="mt-4" aria-label="How these figures are worked out" data-budget-notes>
        <h2 className="mb-2 text-[15px] font-bold text-ink-2">How these figures are worked out</h2>
        <dl className="max-w-[1100px] text-[13px] leading-snug text-muted md:columns-2 md:gap-x-8">
          {NOTES.map((n) => (
            <div key={n.term} className="mb-2 break-inside-avoid">
              <dt className="inline font-semibold text-ink-2">{n.term}. </dt>
              <dd className="inline">{n.text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <InvoiceDialog row={invoiceRow} onClose={closeDialog} onSave={(inv) => invoiceRow && saveInvoice(invoiceRow, inv)} />
      <PercentDialog row={percentRow} onClose={closeDialog} onSave={(pct) => percentRow && savePercent(percentRow, pct)} />
      <CreateLineDialog row={createRow} companies={companies} onClose={closeDialog} onSave={(values) => createRow && createLine(createRow, values)} />
      {toast && <Toast message={toast} onDone={clearToast} />}
    </div>
  );
}
