import { Fragment, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronRight } from 'lucide-react';
import { costCodeTextParts } from '../../lib/costCodes';
import { fmtMoney, plural } from '../../lib/format';
import { cx } from '../ui';
import type { BudgetFigures, BudgetRow, BudgetSummary } from './compute';
import { BudgetRowDetail, type RowActions } from './BudgetRowDetail';
import { Money, PendingNote, PercentMeter, hasCosts, isOver } from './parts';
import './budget.css';

/** The columns, in the order they appear. The first two (cost code, sub / vendor) are drawn separately. */
export const BUDGET_COLUMNS = ['Cost code', 'Sub / vendor', 'Original budget', 'Approved COs', 'Revised budget', 'Committed', 'Invoiced', '% complete', 'Remaining', 'Projected cost', 'Over / under'] as const;

const slugId = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, '-');

/** A column heading, with non-breaking spaces keeping the two short ones on one line. */
const headingText = (label: string) => (label === '% complete' ? '%\u00a0complete' : label === 'Over / under' ? 'Over\u00a0/ under' : label);
const headingClass = (i: number) => (i === 0 ? 'pin' : i === 1 ? 'vendor' : 'num');

interface Floating {
  top: number;
  left: number;
  width: number;
  height: number;
  scrollLeft: number;
  widths: number[];
}

/**
 * Keeps the column headings in view while a long table is scrolled. The table scrolls sideways in its own
 * box (so the cost code column can stay pinned), and a heading inside such a box cannot stick to the
 * screen; so once the real heading row has gone up under the app bar, a copy of it is drawn just below the
 * bar, at the same column widths and following the table's sideways scroll.
 */
function useFloatingHeader(scroller: RefObject<HTMLDivElement | null>, table: RefObject<HTMLTableElement | null>): Floating | null {
  const [floating, setFloating] = useState<Floating | null>(null);
  useLayoutEffect(() => {
    const box = scroller.current;
    const tbl = table.current;
    if (!box || !tbl) return;
    const appBar = [...document.querySelectorAll('header')].find((h) => ['sticky', 'fixed'].includes(getComputedStyle(h).position));
    let frame = 0;
    const update = () => {
      frame = 0;
      const head = tbl.tHead;
      if (!head) return;
      const top = Math.max(0, appBar?.getBoundingClientRect().bottom ?? 0);
      const h = head.getBoundingClientRect();
      const t = tbl.getBoundingClientRect();
      const foot = tbl.tFoot?.getBoundingClientRect().height ?? 0;
      if (h.top >= top || t.bottom - foot < top + h.height) {
        setFloating((f) => (f ? null : f));
        return;
      }
      const b = box.getBoundingClientRect();
      const next: Floating = { top, left: b.left, width: box.clientWidth, height: h.height, scrollLeft: box.scrollLeft, widths: [...head.rows[0]!.cells].map((c) => c.getBoundingClientRect().width) };
      setFloating((f) => (f && JSON.stringify(f) === JSON.stringify(next) ? f : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    box.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(tbl);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      box.removeEventListener('scroll', schedule);
      ro.disconnect();
    };
  }, [scroller, table]);
  return floating;
}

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

/** The cost code exactly as typed (spaces, dashes and capitals kept), with its number in bold. */
function CodeLabel({ code }: { code: string }) {
  const { head, rest } = costCodeTextParts(code);
  return (
    <span className="whitespace-pre-wrap">
      {head && <span className="font-semibold tnum">{head}</span>}
      {rest && <span className="font-medium">{rest}</span>}
    </span>
  );
}

export function BudgetTable({ summary, projectId, expanded, onToggle, actions }: { summary: BudgetSummary; projectId: string; expanded: ReadonlySet<string>; onToggle: (code: string) => void; actions: RowActions }) {
  const scroller = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const floating = useFloatingHeader(scroller, tableRef);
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
      {floating && (
        <div
          aria-hidden
          className="budget-float no-print"
          data-budget-floating-header
          style={{ top: floating.top, left: floating.left, width: floating.width, height: floating.height }}
        >
          <table className="budget-table" style={{ width: floating.widths.reduce((a, b) => a + b, 0), transform: `translateX(${-floating.scrollLeft}px)` }}>
            <thead>
              <tr>
                {BUDGET_COLUMNS.map((label, i) => (
                  <th
                    key={label}
                    className={headingClass(i)}
                    // The cost code heading stays put while the rest follow the table sideways, as in the table itself.
                    style={{ width: floating.widths[i], minWidth: floating.widths[i], maxWidth: floating.widths[i], height: floating.height, transform: i === 0 ? `translateX(${floating.scrollLeft}px)` : undefined }}
                  >
                    {headingText(label)}
                  </th>
                ))}
              </tr>
            </thead>
          </table>
        </div>
      )}
      <table ref={tableRef} className="budget-table">
        <thead>
          <tr>
            {BUDGET_COLUMNS.map((label, i) => (
              <th key={label} scope="col" className={headingClass(i)}>
                {headingText(label)}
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
                            {r.similarTo.length > 0 && (
                              <span className="mt-0.5 block text-[12px] font-semibold text-ink-2" data-similar>
                                Same code as another row, written differently
                              </span>
                            )}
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
            <td className="pin">
              Total
              {summary.uncoded.commitments > 0 && (
                <span className="mt-0.5 block text-[12px] font-normal text-ink-2" data-estimate>
                  Estimate: {fmtMoney(summary.uncoded.commitments)} of commitments have no cost code
                </span>
              )}
            </td>
            <td className="vendor" />
            <FigureCells f={totals} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
