import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ToolRecord } from '../lib/types';
import { columnLabel, isOverdue, recordIdent, recordTitle, type Ctx, type ToolDef } from '../lib/tools';
import { fmtDate } from '../lib/format';
import { CellValue, ContactName, isNumericColumn, sortValue, StatusBadge } from './values';
import { cx } from './ui';

export const BIC = '__bic';

export function RecordTable({ tool, records, ctx, projectId, columns, footer }: { tool: ToolDef; records: ToolRecord[]; ctx: Ctx; projectId: string; columns?: string[]; footer?: React.ReactNode }) {
  const navigate = useNavigate();
  const [sort, setSort] = useState(tool.defaultSort);

  const cols = useMemo(() => {
    const base = columns ?? tool.listColumns;
    if (!tool.ballInCourt || base.includes(BIC)) return base;
    const i = base.indexOf(tool.statusField ?? '');
    const out = [...base];
    out.splice(i >= 0 ? i + 1 : out.length, 0, BIC);
    // Ball in court replaces the assignee column when both would show.
    return out.filter((c) => c !== 'assigneeId');
  }, [columns, tool]);

  const sorted = useMemo(() => {
    const val = (r: ToolRecord) => (sort.key === BIC ? (ctx.data.contacts.find((c) => c.id === tool.ballInCourt?.(r))?.name ?? '~') : sortValue(tool, sort.key, r, ctx));
    const list = [...records].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
      return sort.dir === 'asc' ? c : -c;
    });
    return list;
  }, [records, sort, tool, ctx]);

  const go = (r: ToolRecord) => navigate(`/p/${projectId}/${tool.key}/${r.id}`);
  const label = (k: string) => (k === BIC ? 'Ball in court' : columnLabel(tool, k));

  return (
    <>
      {/* Desktop / tablet table */}
      <div className="hidden overflow-x-auto sm:block">
        <table className="data-table">
          <thead>
            <tr>
              {cols.map((k) => {
                const active = sort.key === k;
                const numeric = k !== BIC && isNumericColumn(tool, k);
                return (
                  <th key={k} className={cx(numeric && 'num')} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                    <button
                      type="button"
                      className={cx('focus-ring inline-flex items-center gap-1 rounded hover:text-ink', active && 'text-ink')}
                      onClick={() => setSort((s) => ({ key: k, dir: s.key === k && s.dir === 'asc' ? 'desc' : 'asc' }))}
                    >
                      {label(k)}
                      {active && (sort.dir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => go(r)} onKeyDown={(e) => e.key === 'Enter' && go(r)} tabIndex={0}>
                {cols.map((k) => (
                  <td key={k} className={cx(k !== BIC && isNumericColumn(tool, k) && 'num', k === tool.titleField && 'min-w-[220px]')}>
                    {k === BIC ? (
                      tool.ballInCourt?.(r) ? <ContactName data={ctx.data} id={tool.ballInCourt(r)} hivisIfMe={ctx.userId} /> : <span className="text-muted">—</span>
                    ) : (
                      <CellValue tool={tool} fieldKey={k} r={r} ctx={ctx} projectId={projectId} />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {footer}
        </table>
      </div>

      {/* Phone cards */}
      <ul className="divide-y divide-line sm:hidden">
        {sorted.map((r) => {
          const bic = tool.ballInCourt?.(r);
          const due = tool.dueField ? r[tool.dueField] : undefined;
          const overdue = isOverdue(tool, r);
          return (
            <li key={r.id}>
              <button type="button" onClick={() => go(r)} className="focus-ring block w-full px-4 py-3 text-left hover:bg-surface-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-muted tnum">{recordIdent(tool, r)}</span>
                  {tool.statusField && <StatusBadge tool={tool} value={r[tool.statusField]} />}
                </div>
                <div className="mt-0.5 font-medium leading-snug">{recordTitle(tool, r)}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-2">
                  {bic && <ContactName data={ctx.data} id={bic} hivisIfMe={ctx.userId} />}
                  {typeof due === 'string' && due && <span className={cx(overdue && 'font-semibold text-danger')}>Due {fmtDate(due)}{overdue && ' · overdue'}</span>}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
