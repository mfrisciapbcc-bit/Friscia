import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { Download, Plus, Wallet } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { projectRecords } from '../lib/store';
import { changeOrderTotal, tableRows } from '../lib/tools';
import type { AppData, Project } from '../lib/types';
import { fmtMoney, todayISO } from '../lib/format';
import { downloadText, toCSV } from '../lib/csv';
import { Button, EmptyState, PageHeader, Panel, Stat, cx } from '../components/ui';
import { NotFound } from './NotFound';

const num = (v: unknown) => Number(v) || 0;
const PENDING_CO = ['Draft', 'Pending Pricing', 'Submitted'];

export interface BudgetRow {
  code: string;
  lineId?: string;
  original: number;
  approved: number;
  pending: number;
  revised: number;
  committed: number;
  pendingCommit: number;
  projected: number;
  variance: number;
}

export interface BudgetSummary {
  rows: BudgetRow[];
  totals: Omit<BudgetRow, 'code' | 'lineId'>;
  contract: { original: number; approved: number; pending: number; revised: number };
}

export function computeBudget(data: AppData, project: Project): BudgetSummary {
  const map = new Map<string, BudgetRow>();
  const row = (code: string) => {
    const key = code || '(no cost code)';
    let r = map.get(key);
    if (!r) {
      r = { code: key, original: 0, approved: 0, pending: 0, revised: 0, committed: 0, pendingCommit: 0, projected: 0, variance: 0 };
      map.set(key, r);
    }
    return r;
  };

  for (const b of projectRecords(data, 'budget', project.id)) {
    const r = row(String(b.costCode ?? ''));
    r.original += num(b.originalBudget);
    r.lineId = b.id;
  }

  const cos = projectRecords(data, 'changeOrders', project.id);
  const contract = { original: project.contractValue || 0, approved: 0, pending: 0, revised: 0 };
  for (const co of cos.filter((x) => x.contract !== 'Commitment')) {
    const markup = 1 + num(co.markupPct) / 100;
    const approved = co.status === 'Approved';
    const pending = PENDING_CO.includes(String(co.status));
    if (approved) contract.approved += changeOrderTotal(co);
    if (pending) contract.pending += changeOrderTotal(co);
    for (const line of tableRows(co, 'lineItems')) {
      const amt = num(line.qty) * num(line.unitCost) * markup;
      if (approved) row(String(line.costCode ?? '')).approved += amt;
      if (pending) row(String(line.costCode ?? '')).pending += amt;
    }
  }
  contract.revised = contract.original + contract.approved;

  for (const sc of projectRecords(data, 'commitments', project.id)) {
    const r = row(String(sc.costCode ?? ''));
    const scCos = cos.filter((co) => co.contract === 'Commitment' && co.commitmentId === sc.id);
    const approvedCos = scCos.filter((co) => co.status === 'Approved').reduce((s, co) => s + changeOrderTotal(co), 0);
    const pendingCos = scCos.filter((co) => PENDING_CO.includes(String(co.status))).reduce((s, co) => s + changeOrderTotal(co), 0);
    if (sc.status === 'Executed' || sc.status === 'Complete') {
      r.committed += num(sc.originalValue) + approvedCos;
      r.pendingCommit += pendingCos;
    } else if (sc.status === 'Out for Signature') {
      r.pendingCommit += num(sc.originalValue);
    }
  }

  const rows = [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
  for (const r of rows) {
    r.revised = r.original + r.approved;
    const exposure = r.committed + r.pendingCommit;
    // Codes with buyout use committed + pending commitments; unbought codes are assumed to land on budget.
    r.projected = exposure > 0 ? Math.max(exposure, r.committed) : r.revised;
    r.variance = r.revised - r.projected;
  }
  const totals = rows.reduce(
    (t, r) => {
      t.original += r.original;
      t.approved += r.approved;
      t.pending += r.pending;
      t.revised += r.revised;
      t.committed += r.committed;
      t.pendingCommit += r.pendingCommit;
      t.projected += r.projected;
      t.variance += r.variance;
      return t;
    },
    { original: 0, approved: 0, pending: 0, revised: 0, committed: 0, pendingCommit: 0, projected: 0, variance: 0 },
  );
  return { rows, totals, contract };
}

const COLS: { key: keyof Omit<BudgetRow, 'code' | 'lineId'>; label: string }[] = [
  { key: 'original', label: 'Original budget' },
  { key: 'approved', label: 'Approved COs' },
  { key: 'revised', label: 'Revised budget' },
  { key: 'pending', label: 'Pending COs' },
  { key: 'committed', label: 'Committed' },
  { key: 'pendingCommit', label: 'Pending commit.' },
  { key: 'projected', label: 'Projected cost' },
  { key: 'variance', label: 'Over / under' },
];

function Money({ v, signed }: { v: number; signed?: boolean }) {
  if (!v) return <span className="text-muted">—</span>;
  return <span className={cx(v < 0 && 'text-danger', signed && v > 0 && 'text-ok')}>{signed && v > 0 ? '+' : ''}{fmtMoney(v)}</span>;
}

export function BudgetPage() {
  const { project, data } = useProjectRoute();
  const navigate = useNavigate();
  const summary = useMemo(() => (project ? computeBudget(data, project) : null), [data, project]);
  if (!project || !summary) return <NotFound />;
  const { rows, totals, contract } = summary;
  const margin = contract.revised - totals.projected;

  const exportCsv = () => {
    downloadText(
      `${project.number}-budget-${todayISO()}.csv`,
      toCSV(
        ['Cost code', ...COLS.map((c) => c.label)],
        [...rows.map((r) => [r.code, ...COLS.map((c) => r[c.key].toFixed(2))]), ['Total', ...COLS.map((c) => totals[c.key].toFixed(2))]],
      ),
    );
  };

  return (
    <div>
      <PageHeader
        eyebrow={`${project.number} · ${project.name}`}
        icon={<Wallet size={28} />}
        title="Budget"
        meta={<span>Original budget by cost code against approved change orders, commitments and projected cost.</span>}
        actions={
          <>
            <Button icon={<Download size={16} />} onClick={exportCsv} disabled={!rows.length}>
              Export CSV
            </Button>
            <Button variant="primary" icon={<Plus size={17} />} to={`/p/${project.id}/budget/new`}>
              New budget line
            </Button>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="Revised contract" value={fmtMoney(contract.revised)} sub={<>{fmtMoney(contract.approved)} approved COs</>} />
        <Stat label="Pending prime COs" value={fmtMoney(contract.pending)} sub="Not yet in contract" to={`/p/${project.id}/changeOrders`} />
        <Stat label="Revised budget" value={fmtMoney(totals.revised)} sub={<>{fmtMoney(totals.original)} original</>} />
        <Stat label="Committed" value={fmtMoney(totals.committed)} sub={totals.revised ? `${Math.round((totals.committed / totals.revised) * 100)}% of revised budget` : undefined} to={`/p/${project.id}/commitments`} />
        <Stat label="Projected margin" value={fmtMoney(margin)} tone={margin < 0 ? 'danger' : 'ok'} sub={contract.revised ? `${((margin / contract.revised) * 100).toFixed(1)}% of revised contract` : undefined} />
      </div>

      <Panel bodyClass="p-0" title="Cost codes">
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Cost code</th>
                  {COLS.map((c) => (
                    <th key={c.key} className="num">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.code} className={cx(r.lineId && 'clickable')} onClick={() => r.lineId && navigate(`/p/${project.id}/budget/${r.lineId}`)}>
                    <td className="min-w-[220px] font-medium">
                      {r.code}
                      {!r.lineId && <span className="ml-2 text-[12.5px] font-semibold text-danger">Unbudgeted</span>}
                    </td>
                    {COLS.map((c) => (
                      <td key={c.key} className={cx('num', c.key === 'revised' && 'font-semibold')}>
                        <Money v={r[c.key]} signed={c.key === 'variance'} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  {COLS.map((c) => (
                    <td key={c.key} className="num">
                      <Money v={totals[c.key]} signed={c.key === 'variance'} />
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <EmptyState icon={<Wallet size={22} />} title="No budget yet" action={<Button variant="primary" to={`/p/${project.id}/budget/new`}>Add the first cost code</Button>}>
            Enter the original budget by cost code. Change orders and commitments roll up here automatically.
          </EmptyState>
        )}
      </Panel>
      <p className="mt-3 max-w-[80ch] text-[13px] text-muted">
        Projected cost is committed cost plus pending commitments and pending subcontract change orders where a code has been bought out; codes without a commitment are assumed to land on their revised budget. Positive over/under is savings.
      </p>
    </div>
  );
}
