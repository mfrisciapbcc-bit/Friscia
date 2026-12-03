import { lazy, Suspense, useMemo, useState } from 'react';
import { Download, Plus, Search } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { projectRecords } from '../lib/store';
import { inCourtOf, isClosed, isOverdue, nounLower, recordIdent, recordTitle, type Ctx, type ToolDef } from '../lib/tools';
import type { Project, ToolRecord } from '../lib/types';
import { downloadText, slug, toCSV } from '../lib/csv';
import { fmtMoney, plural, todayISO } from '../lib/format';
import { textValue } from '../components/values';
import { RecordTable } from '../components/RecordTable';
import { Button, EmptyState, LazyPage, PageHeader, Panel, cx } from '../components/ui';
import { NotFound } from './NotFound';
import { SchedulePage } from './SchedulePage';
import { BudgetPage } from './BudgetPage';

const PhotosPage = lazy(() => import('./PhotosPage'));
const DrawingsUpload = lazy(() => import('../components/drawings/DrawingsUpload'));

type Quick = 'open' | 'overdue' | 'mine' | 'closed' | 'all';

export function exportRecordsCSV(tool: ToolDef, project: Project, records: ToolRecord[], ctx: Ctx) {
  const fieldKeys = tool.fields.filter((f) => f.type !== 'table').map((f) => f.key);
  const compKeys = (tool.computed ?? []).map((c) => c.key);
  const headers = ['#', ...tool.fields.filter((f) => f.type !== 'table').map((f) => f.label), ...(tool.computed ?? []).map((c) => c.label)];
  if (tool.ballInCourt) headers.push('Ball in court');
  const rows = records.map((r) => {
    const row = [r.number, ...fieldKeys.map((k) => textValue(tool, k, r, ctx)), ...compKeys.map((k) => textValue(tool, k, r, ctx))];
    if (tool.ballInCourt) row.push(ctx.data.contacts.find((c) => c.id === tool.ballInCourt!(r))?.name ?? '');
    return row;
  });
  downloadText(`${project.number}-${slug(tool.name)}-${todayISO()}.csv`, toCSV(headers, rows));
}

export function ToolListPage() {
  const { project, tool, data, ctx } = useProjectRoute();
  if (!project || !tool) return <NotFound />;
  if (tool.key === 'schedule') return <SchedulePage />;
  if (tool.key === 'budget') return <BudgetPage />;
  if (tool.key === 'photos') {
    return (
      <LazyPage>
        <PhotosPage key={project.id} />
      </LazyPage>
    );
  }
  return <GenericList key={tool.key} tool={tool} project={project} records={projectRecords(data, tool.key, project.id)} ctx={ctx(project)} />;
}

function GenericList({ tool, project, records, ctx }: { tool: ToolDef; project: Project; records: ToolRecord[]; ctx: Ctx }) {
  const [quick, setQuick] = useState<Quick>(tool.statusField ? 'open' : 'all');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const Icon = tool.icon;

  const counts = useMemo(
    () => ({
      open: records.filter((r) => !isClosed(tool, r)).length,
      overdue: records.filter((r) => isOverdue(tool, r)).length,
      mine: records.filter((r) => inCourtOf(tool, r, ctx.userId)).length,
      closed: records.filter((r) => isClosed(tool, r)).length,
      all: records.length,
    }),
    [records, tool, ctx.userId],
  );

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return records.filter((r) => {
      if (quick === 'open' && isClosed(tool, r)) return false;
      if (quick === 'closed' && !isClosed(tool, r)) return false;
      if (quick === 'overdue' && !isOverdue(tool, r)) return false;
      if (quick === 'mine' && !inCourtOf(tool, r, ctx.userId)) return false;
      if (status && tool.statusField && r[tool.statusField] !== status) return false;
      if (needle) {
        const hay = [recordIdent(tool, r), recordTitle(tool, r), ...tool.listColumns.map((k) => textValue(tool, k, r, ctx)), ...tool.fields.filter((f) => f.type === 'textarea' || f.type === 'text').map((f) => String(r[f.key] ?? ''))]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [records, quick, status, q, tool, ctx]);

  const total = tool.amount ? filtered.reduce((s, r) => s + tool.amount!(r, ctx), 0) : null;

  const quickOptions: { key: Quick; label: string; show: boolean; danger?: boolean }[] = [
    { key: 'open', label: tool.key === 'drawings' ? 'Current' : 'Open', show: !!tool.statusField },
    { key: 'overdue', label: 'Overdue', show: !!tool.dueField, danger: true },
    { key: 'mine', label: 'In my court', show: !!tool.ballInCourt },
    { key: 'closed', label: tool.key === 'drawings' ? 'Superseded' : 'Closed', show: !!tool.statusField },
    { key: 'all', label: 'All', show: true },
  ];

  return (
    <div>
      <PageHeader
        eyebrow={`${project.number} · ${project.name}`}
        icon={<Icon size={28} />}
        title={tool.name}
        meta={<span>{tool.description}</span>}
        actions={
          <>
            <Button icon={<Download size={16} />} onClick={() => exportRecordsCSV(tool, project, filtered, ctx)} disabled={!filtered.length}>
              Export CSV
            </Button>
            {tool.key === 'drawings' && (
              <Suspense fallback={null}>
                <DrawingsUpload project={project} />
              </Suspense>
            )}
            <Button variant="primary" icon={<Plus size={17} />} to={`/p/${project.id}/${tool.key}/new`}>
              New {nounLower(tool.singular)}
            </Button>
          </>
        }
      />

      <Panel bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick filters">
            {quickOptions
              .filter((o) => o.show)
              .map((o) => (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => setQuick(o.key)}
                  aria-pressed={quick === o.key}
                  className={cx(
                    'focus-ring inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13.5px] font-semibold',
                    quick === o.key ? 'border-brand-fill bg-brand-fill text-white' : 'border-line-strong text-ink-2 hover:text-ink',
                  )}
                >
                  {o.label}
                  <span className={cx('tnum', quick === o.key ? 'text-white/80' : o.danger && counts[o.key] ? 'text-danger' : 'text-muted')}>{counts[o.key]}</span>
                </button>
              ))}
          </div>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            {tool.statuses && (
              <select className="input input-sm w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
                <option value="">Any status</option>
                {tool.statuses.map((s) => (
                  <option key={s.value}>{s.value}</option>
                ))}
              </select>
            )}
            <div className="relative w-full sm:w-64">
              <Search size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
              <input className="input input-sm pl-8" placeholder={`Search ${nounLower(tool.name)}`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
            </div>
          </div>
        </div>

        {filtered.length ? (
          <RecordTable tool={tool} records={filtered} ctx={ctx} projectId={project.id} />
        ) : (
          <EmptyState
            icon={<Icon size={22} />}
            title={records.length ? 'Nothing matches these filters' : `No ${nounLower(tool.name)} yet`}
            action={
              records.length ? (
                <Button
                  onClick={() => {
                    setQuick('all');
                    setStatus('');
                    setQ('');
                  }}
                >
                  Clear filters
                </Button>
              ) : (
                <Button variant="primary" icon={<Plus size={17} />} to={`/p/${project.id}/${tool.key}/new`}>
                  New {nounLower(tool.singular)}
                </Button>
              )
            }
          >
            {records.length ? `${plural(records.length, nounLower(tool.singular))} on this project ${records.length === 1 ? 'is' : 'are'} hidden by the current filters.` : tool.description}
          </EmptyState>
        )}

        {filtered.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-[13.5px] text-muted">
            <span>
              Showing {filtered.length} of {records.length}
            </span>
            {total !== null && (
              <span>
                Total <span className={cx('font-semibold tnum', total < 0 ? 'text-danger' : 'text-ink')}>{fmtMoney(total)}</span>
              </span>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
