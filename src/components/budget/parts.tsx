import { Pencil } from 'lucide-react';
import { fmtMoney } from '../../lib/format';
import { ProgressBar, cx } from '../ui';
import { roundPercent, type BudgetFigures, type PercentBasis } from './compute';

/** A dollar figure for the budget table: a dash for nothing, red when negative, and with a sign for over / under. */
export function Money({ v, signed, cents }: { v: number; signed?: boolean; cents?: boolean }) {
  if (!v || Math.abs(v) < 0.005) return <span className="text-muted">—</span>;
  return (
    <span className={cx(v < 0 && 'text-danger', signed && v > 0 && 'text-ok')}>
      {signed && v > 0 ? '+' : ''}
      {fmtMoney(v, cents)}
    </span>
  );
}

/** "+$8,400 pending" under a figure, for amounts that are not approved or signed yet. */
export function PendingNote({ v }: { v: number }) {
  if (!v || Math.abs(v) < 0.005) return null;
  return (
    <div className="text-[11.5px] font-normal text-muted" data-pending>
      {v > 0 ? '+' : ''}
      {fmtMoney(v)} pending
    </div>
  );
}

/** True when the figures should be flagged: more invoiced than budgeted, or a % over 100. */
export function isOver(f: Pick<BudgetFigures, 'percentComplete' | 'overInvoiced'>): boolean {
  return f.overInvoiced || (f.percentComplete !== null && f.percentComplete > 100);
}

/** True when money has been committed or invoiced under the row: with no budget line, that makes it "Unbudgeted". */
export function hasCosts(f: Pick<BudgetFigures, 'committed' | 'pendingCommit' | 'invoiced'>): boolean {
  return f.committed !== 0 || f.pendingCommit !== 0 || f.invoiced !== 0;
}

/** % complete as a number with a small bar. Red when over 100% or when more has been invoiced than budgeted. */
export function PercentMeter({ figures, basis, size = 'sm' }: { figures: Pick<BudgetFigures, 'percentComplete' | 'overInvoiced'>; basis?: PercentBasis; size?: 'sm' | 'lg' }) {
  const pct = figures.percentComplete;
  if (pct === null) return <span className="text-muted">—</span>;
  const over = isOver(figures);
  const shown = roundPercent(pct);
  return (
    <span className={cx('inline-flex flex-col gap-1', size === 'sm' ? 'items-end' : 'items-start')} data-percent={shown} data-over={over || undefined}>
      <span className={cx('inline-flex items-center gap-1 tnum', size === 'lg' ? 'font-display text-[26px] font-bold leading-none' : 'font-medium', over && 'text-danger')}>
        {basis === 'typed' && size === 'sm' && <Pencil size={11} className="text-muted" aria-label="Typed" />}
        {shown}%
      </span>
      <ProgressBar value={pct} tone={over ? 'danger' : pct >= 100 ? 'ok' : 'brand'} className={size === 'lg' ? 'w-40!' : 'w-14!'} />
    </span>
  );
}
