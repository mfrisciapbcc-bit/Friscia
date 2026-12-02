import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { FolderKanban, Plus } from 'lucide-react';
import { useStore, projectRecords, contactById } from '../lib/store';
import { TOOLS, getTool, inCourtOf, isClosed } from '../lib/tools';
import type { Project } from '../lib/types';
import { daysBetween, fmtDate, fmtMoney, todayISO } from '../lib/format';
import { ItemRow, type ToolItem } from '../components/ItemRow';
import { Badge, Button, EmptyState, PageHeader, Panel, ProgressBar, Stat, cx } from '../components/ui';
import { STAGE_TONE, projectOpenCounts } from './ProjectHome';
import { schedulePercent } from './SchedulePage';

const STAGES: Project['stage'][] = ['Bidding', 'Pre-Construction', 'Course of Construction', 'Closeout', 'Complete', 'On Hold'];

export function Portfolio() {
  const { data, userId } = useStore();
  const settings = data.settings;
  const navigate = useNavigate();
  const [stage, setStage] = useState<string>('active');
  const me = contactById(data, userId);
  const today = todayISO();

  const rows = useMemo(
    () =>
      [...data.projects]
        .sort((a, b) => a.number.localeCompare(b.number))
        .map((p) => {
          const rfiTool = getTool('rfis')!;
          const subTool = getTool('submittals')!;
          const counts = projectOpenCounts(data, p.id, userId);
          return {
            p,
            pct: schedulePercent(projectRecords(data, 'schedule', p.id)),
            elapsed: Math.min(100, Math.max(0, (daysBetween(p.startDate, today) / Math.max(1, daysBetween(p.startDate, p.endDate))) * 100)),
            openRfis: projectRecords(data, 'rfis', p.id).filter((r) => !isClosed(rfiTool, r)).length,
            openSubs: projectRecords(data, 'submittals', p.id).filter((r) => !isClosed(subTool, r)).length,
            ...counts,
          };
        }),
    [data, userId, today],
  );

  const visible = rows.filter(({ p }) => (stage === 'active' ? !['Complete'].includes(p.stage) : stage === 'all' ? true : p.stage === stage));

  const mine: (ToolItem & { projectLabel: string })[] = useMemo(() => {
    const out: (ToolItem & { projectLabel: string })[] = [];
    for (const p of data.projects) {
      for (const tool of TOOLS) {
        if (!tool.ballInCourt) continue;
        for (const r of projectRecords(data, tool.key, p.id)) {
          if (inCourtOf(tool, r, userId)) out.push({ tool, r, projectLabel: p.number });
        }
      }
    }
    return out.sort((a, b) => String(a.r[a.tool.dueField ?? ''] ?? '9').localeCompare(String(b.r[b.tool.dueField ?? ''] ?? '9')));
  }, [data, userId]);

  const active = data.projects.filter((p) => p.stage !== 'Complete');
  const totalValue = active.reduce((s, p) => s + (p.contractValue || 0), 0);
  const totalOverdue = rows.reduce((s, r) => s + r.overdue, 0);

  return (
    <div>
      <PageHeader
        eyebrow={settings.companyName}
        title={me ? `Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${me.name.split(' ')[0]}` : 'Projects'}
        meta={<span>{fmtDate(today)} · {active.length} active {active.length === 1 ? 'project' : 'projects'}</span>}
        actions={
          <Button variant="primary" icon={<Plus size={17} />} to="/projects/new">
            New project
          </Button>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Active projects" value={active.length} sub={`${data.projects.length} total`} />
        <Stat label="Active contract value" value={fmtMoney(totalValue)} />
        <Stat label="In your court" value={mine.length} tone={mine.length ? 'brand' : undefined} sub="Across all projects" />
        <Stat label="Overdue items" value={totalOverdue} tone={totalOverdue ? 'danger' : 'ok'} sub="RFIs, submittals, punch, more" />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Panel
          title="Projects"
          bodyClass="p-0"
          actions={
            <select className="input input-sm w-auto" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Filter by stage">
              <option value="active">Active</option>
              <option value="all">All stages</option>
              {STAGES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          }
        >
          {visible.length ? (
            <ul className="divide-y divide-line">
              {visible.map(({ p, pct, elapsed, openRfis, openSubs, overdue, mine: m }) => (
                <li key={p.id}>
                  <button type="button" onClick={() => navigate(`/p/${p.id}`)} className="focus-ring block w-full px-4 py-4 text-left hover:bg-surface-2">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-muted tnum">{p.number}</div>
                        <div className="font-display text-[19px] leading-tight font-bold">{p.name}</div>
                        <div className="text-[13.5px] text-ink-2">
                          {p.city}, {p.state} · {fmtMoney(p.contractValue)} · Completion {fmtDate(p.endDate)}
                        </div>
                      </div>
                      <Badge tone={STAGE_TONE[p.stage]}>{p.stage}</Badge>
                    </div>
                    <div className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                      <div>
                        <div className="relative">
                          <ProgressBar value={pct} />
                          <span className="absolute -top-1 h-3.5 w-0.5 bg-hivis" style={{ left: `${elapsed}%` }} aria-hidden />
                        </div>
                        <div className="mt-1 text-[12.5px] text-muted">
                          <span className="font-semibold text-ink-2 tnum">{pct}%</span> complete · {Math.round(elapsed)}% of time used
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-2 tnum">
                        <span>
                          <span className="font-semibold text-ink">{openRfis}</span> RFIs
                        </span>
                        <span>
                          <span className="font-semibold text-ink">{openSubs}</span> submittals
                        </span>
                        <span className={cx(overdue && 'font-semibold text-danger')}>
                          <span className={cx('font-semibold', overdue ? 'text-danger' : 'text-ink')}>{overdue}</span> overdue
                        </span>
                        {m > 0 && (
                          <span className="rounded-full bg-hivis px-2 font-semibold text-[#13161b]">
                            {m} for you
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={<FolderKanban size={22} />}
              title={data.projects.length ? 'No projects in this stage' : 'No projects yet'}
              action={
                <span className="flex flex-wrap justify-center gap-2">
                  <Button variant="primary" to="/projects/new">Create a project</Button>
                  {!data.projects.length && <Button to="/settings">Load demo projects or import a backup</Button>}
                </span>
              }
            />
          )}
        </Panel>

        <Panel title={<span className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-hivis" aria-hidden />In your court</span>} bodyClass="p-2">
          {mine.length ? (
            <ul>
              {mine.slice(0, 14).map((it) => (
                <ItemRow key={it.r.id} {...it} />
              ))}
            </ul>
          ) : (
            <EmptyState title="Nothing waiting on you">When an RFI, submittal or punch item is assigned to you, it shows up here.</EmptyState>
          )}
        </Panel>
      </div>
    </div>
  );
}
