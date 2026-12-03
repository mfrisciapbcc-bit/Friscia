import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { costCodeParts } from '../../lib/costCodes';
import { plural } from '../../lib/format';
import { cx } from '../ui';
import type { BudgetFigures, BudgetRow, BudgetSummary } from './compute';
import { BudgetRowDetail, type RowActions } from './BudgetRowDetail';
import { Money, PendingNote, PercentMeter, hasCosts, isOver } from './parts';
import './budget.css';

/** The columns, in the order they appear. The first two (cost code, sub / vendor) are drawn separately. */
export const BUDGET_COLUMNS = ['Cost code', 'Sub / vendor', 'Original budget', 'Approved COs', 'Revised budget', 'Committed', 'Invoiced', '% complete', 'Remaining', 'Projected cost', 'Over / under'] as const;

const slugId = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, '-');

/** The nine figure cells shared by cost code rows, subtotals and the total. */
function FigureCells({ f, basis, hideProjected }: { f: BudgetFigures; basis?: BudgetRow['percentBasis']; hideProjected?: boolean }) {
  return (
    <>
      <td className="num" data-col="original">
        <Money v={f.original} />
      </td>
      <td className="num" data-col="approved">
        <Money v={f.approved} />
        <PendingNote v={f.pending} />
      </td>
      <td className="num font-semibold" data-col="revised">
        <Money v={f.revised} />
      </td>
      <td className="num" data-col="committed">
        <Money v={f.committed} />
        <PendingNote v={f.pendingCommit} />
      </td>
      <td className={cx('num', f.overInvoiced && 'font-semibold')} data-col="invoiced">
        <span className={cx(f.overInvoiced && 'text-danger')}>
          <Money v={f.invoiced} />
        </span>
      </td>
      <td className="num" data-col="percent">
        <PercentMeter figures={f} basis={basis} />
      </td>
      <td className="num" data-col="remaining">
        <Money v={f.remaining} />
      </td>
      <td className="num" data-col="projected">
        {hideProjected ? <span className="text-muted">—</span> : <Money v={f.projected} />}
      </td>
      <td className="num" data-col="variance">
        <Money v={f.variance} signed />
      </td>
    </>
  );
}

function CodeLabel({ code }: { code: string }) {
  const { head, name } = costCodeParts(code);
  return (
    <>
      {head && <span className="font-semibold tnum">{head}</span>}
      {head && name && ' '}
      {name && <span className="font-medium">{name}</span>}
    </>
  );
}

export function BudgetTable({ summary, projectId, expanded, onToggle, actions }: { summary: BudgetSummary; projectId: string; expanded: ReadonlySet<string>; onToggle: (code: string) => void; actions: RowActions }) {
  const scroller = useRef<HTMLDivElement>(null);
  // A row's detail is kept as wide as the visible part of the table, so on a phone it reads without scrolling sideways.
  const [viewWidth, setViewWidth] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setViewWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { groups, totals } = summary;
  const showGroups = groups.length > 1 || (groups.length === 1 && groups[0]!.group !== 'Other');
  const cols = BUDGET_COLUMNS.length;
  const stay = (children: ReactNode, className?: string) => (
    <div className={cx('stay', className)} style={{ width: viewWidth || undefined }}>
      {children}
    </div>
  );

  return (
    <div ref={scroller} className="overflow-x-auto" data-budget-scroller>
      <table className="budget-table">
        <thead>
          <tr>
            {BUDGET_COLUMNS.map((label, i) => (
              <th key={label} scope="col" className={cx(i === 0 ? 'pin' : i === 1 ? 'vendor' : 'num')}>
                {/* Non-breaking spaces keep these two short headings on one line. */}
                {label === '% complete' ? '%\u00a0complete' : label === 'Over / under' ? 'Over\u00a0/ under' : label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.group}>
              {showGroups && (
                <tr className="group-row" data-group={g.group}>
                  <td colSpan={cols}>
                    {stay(
                      <>
                        <span className="font-display text-[15px] font-bold">{g.group}</span>
                        <span className="ml-2 text-[12.5px] text-muted">{plural(g.rows.length, 'cost code')}</span>
                      </>,
                      'px-2 sm:px-3',
                    )}
                  </td>
                </tr>
              )}
              {g.rows.map((r) => {
                const open = expanded.has(r.code);
                const detailId = `budget-detail-${slugId(r.code)}`;
                return (
                  <Fragment key={r.code}>
                    <tr className={cx('code-row', open && 'is-open')} data-code={r.code} data-group={r.group} data-over={isOver(r) || undefined} data-unbudgeted={(!r.lineId && r.hasCode) || undefined} onClick={() => onToggle(r.code)}>
                      <td className="pin">
                        <button
                          type="button"
                          className="focus-ring -m-1 flex w-[calc(100%+8px)] items-start gap-1 rounded p-1 text-left"
                          aria-expanded={open}
                          aria-controls={detailId}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggle(r.code);
                          }}
                        >
                          <ChevronRight size={15} className={cx('mt-[2px] shrink-0 text-muted transition-transform', open && 'rotate-90')} aria-hidden />
                          <span className="min-w-0 break-words">
                            <CodeLabel code={r.code} />
                            {r.vendor && <span className="mt-0.5 block text-[12px] font-normal text-muted sm:hidden">{r.vendor}</span>}
                            {!r.lineId &&
                              r.hasCode &&
                              (hasCosts(r) ? (
                                <span className="mt-0.5 block text-[12px] font-semibold text-danger">Unbudgeted</span>
                              ) : (
                                <span className="mt-0.5 block text-[12px] font-normal text-muted">No budget line</span>
                              ))}
                          </span>
                        </button>
                      </td>
                      <td className="vendor">{r.vendor || <span className="text-muted">—</span>}</td>
                      <FigureCells f={r} basis={r.percentBasis} hideProjected={r.group === 'Profit' && !r.projected} />
                    </tr>
                    {open && (
                      <tr className="detail-row" id={detailId}>
                        <td colSpan={cols}>{stay(<BudgetRowDetail row={r} projectId={projectId} actions={actions} />)}</td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {showGroups && groups.length > 1 && g.rows.length > 1 && (
                <tr className="subtotal-row" data-subtotal={g.group}>
                  <td className="pin">{g.group} subtotal</td>
                  <td className="vendor" />
                  <FigureCells f={g.totals} hideProjected={g.group === 'Profit' && !g.totals.projected} />
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <tr data-total>
            <td className="pin">Total</td>
            <td className="vendor" />
            <FigureCells f={totals} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
