import { useMemo } from 'react';
import { Link } from 'react-router';
import { CalendarClock, CheckCircle2, MapPin, SlidersHorizontal } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { companyById, contactById, projectRecords } from '../lib/store';
import { TOOLS, getTool, inCourtOf, isClosed, isOverdue, recordIdent, recordTitle } from '../lib/tools';
import type { Comment, Project, ToolRecord } from '../lib/types';
import { addDays, daysBetween, fmtDate, fmtDateTime, fmtMoney, fmtShortDate, todayISO } from '../lib/format';
import { ItemRow, type ToolItem } from '../components/ItemRow';
import { Badge, Button, EmptyState, KeyValue, PageHeader, Panel, ProgressBar, Stat } from '../components/ui';
import { ContactName } from '../components/values';
import { schedulePercent } from './SchedulePage';
import { computeBudget } from './BudgetPage';
import { NotFound } from './NotFound';

export const STAGE_TONE: Record<Project['stage'], 'gray' | 'blue' | 'amber' | 'green' | 'violet' | 'red'> = {
  Bidding: 'violet',
  'Pre-Construction': 'amber',
  'Course of Construction': 'blue',
  Closeout: 'green',
  Complete: 'gray',
  'On Hold': 'red',
};

export function ProjectHome() {
  const { project, data, ctx, userId } = useProjectRoute();
  const today = todayISO();

  const stats = useMemo(() => {
    if (!project) return null;
    const recs = (k: string) => projectRecords(data, k, project.id);
    const all: ToolItem[] = TOOLS.flatMap((tool) => recs(tool.key).map((r) => ({ tool, r })));
    const mine = all.filter(({ tool, r }) => inCourtOf(tool, r, userId))
      .sort((a, b) => String(a.r[a.tool.dueField ?? ''] ?? '9').localeCompare(String(b.r[b.tool.dueField ?? ''] ?? '9')));
    const overdue = all.filter(({ tool, r }) => isOverdue(tool, r) && tool.key !== 'schedule');
    const rfis = recs('rfis');
    const subs = recs('submittals');
    const rfiTool = getTool('rfis')!;
    const subTool = getTool('submittals')!;
    const punchTool = getTool('punch')!;
    const obsTool = getTool('observations')!;
    const cos = recs('changeOrders').filter((c) => c.contract !== 'Commitment' && ['Draft', 'Pending Pricing', 'Submitted'].includes(String(c.status)));
    const coTool = getTool('changeOrders')!;
    const acts = recs('schedule');
    const schedTool = getTool('schedule')!;
    const in14 = addDays(today, 14);
    const upcoming: { date: string; item: ToolItem; note: string }[] = [
      ...acts.filter((a) => Number(a.percentComplete) < 100 && String(a.startDate) >= today && String(a.startDate) <= in14).map((a) => ({ date: String(a.startDate), item: { tool: schedTool, r: a }, note: `Starts ${fmtShortDate(a.startDate)}` })),
      ...acts.filter((a) => Number(a.percentComplete) < 100 && String(a.endDate) >= today && String(a.endDate) <= in14 && a.startDate !== a.endDate).map((a) => ({ date: String(a.endDate), item: { tool: schedTool, r: a }, note: `Finishes ${fmtShortDate(a.endDate)} · ${Number(a.percentComplete) || 0}% done` })),
      ...recs('meetings').filter((m) => String(m.meetingDate) >= today && String(m.meetingDate) <= in14).map((m) => ({ date: String(m.meetingDate), item: { tool: getTool('meetings')!, r: m }, note: `${fmtShortDate(m.meetingDate)}${m.startTime ? ` at ${String(m.startTime)}` : ''}` })),
      ...subs
        .filter((s) => !isClosed(subTool, s) && s.requiredOnSite && Number(s.leadTimeDays))
        .map((s) => ({ s, orderBy: addDays(String(s.requiredOnSite), -Number(s.leadTimeDays)) }))
        .filter(({ orderBy }) => orderBy <= addDays(today, 21))
        .map(({ s, orderBy }) => ({ date: orderBy, item: { tool: subTool, r: s }, note: orderBy < today ? `Order-by date passed ${fmtShortDate(orderBy)} – not yet approved` : `Must be approved and ordered by ${fmtShortDate(orderBy)}` })),
    ].sort((a, b) => a.date.localeCompare(b.date));

    const activity: { c: Comment; item: ToolItem }[] = all
      .filter((item) => !item.tool.quiet)
      .flatMap((item) => item.r.comments.map((c) => ({ c, item })))
      .sort((a, b) => b.c.date.localeCompare(a.c.date))
      .slice(0, 8);

    return {
      mine,
      overdue,
      upcoming,
      activity,
      openRfis: rfis.filter((r) => !isClosed(rfiTool, r)).length,
      overdueRfis: rfis.filter((r) => isOverdue(rfiTool, r)).length,
      openSubs: subs.filter((r) => !isClosed(subTool, r)).length,
      overdueSubs: subs.filter((r) => isOverdue(subTool, r)).length,
      pendingCoValue: cos.reduce((s, c) => s + coTool.amount!(c, ctx(project)), 0),
      pendingCoCount: cos.length,
      openPunch: recs('punch').filter((r) => !isClosed(punchTool, r)).length,
      openObs: recs('observations').filter((r) => !isClosed(obsTool, r)).length,
      pct: schedulePercent(acts),
      budget: computeBudget(data, project),
    };
  }, [data, project, userId, today, ctx]);

  if (!project || !stats) return <NotFound />;

  const totalDays = Math.max(1, daysBetween(project.startDate, project.endDate));
  const elapsed = Math.min(100, Math.max(0, (daysBetween(project.startDate, today) / totalDays) * 100));
  const daysLeft = daysBetween(today, project.endDate);
  const behind = stats.pct + 10 < elapsed && project.stage === 'Course of Construction';
  const pm = contactById(data, project.projectManagerId);
  const super_ = contactById(data, project.superintendentId);
  const ownerReps = data.contacts.filter((c) => c.projectIds.includes(project.id) && companyById(data, c.companyId)?.type === 'Owner');

  return (
    <div>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold tnum">Project {project.number}</span>
            <Badge tone={STAGE_TONE[project.stage]}>{project.stage}</Badge>
          </span>
        }
        title={project.name}
        meta={
          <>
            <span className="inline-flex items-center gap-1">
              <MapPin size={15} className="text-muted" />
              {project.address}, {project.city}, {project.state}
            </span>
            <span>Owner: {project.owner}</span>
          </>
        }
        actions={<Button icon={<SlidersHorizontal size={16} />} to={`/p/${project.id}/settings`}>Project settings</Button>}
      />

      <Panel className="mb-5">
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
          <div>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-[14px]">
              <span>
                <span className="font-display text-[22px] font-bold tnum">{stats.pct}%</span> <span className="text-ink-2">work complete</span>
                <span className="mx-2 text-line-strong">|</span>
                <span className="font-semibold tnum">{Math.round(elapsed)}%</span> <span className="text-ink-2">of contract time used</span>
              </span>
              {behind && <Badge tone="red">Progress trailing time</Badge>}
            </div>
            <div className="relative">
              <ProgressBar value={stats.pct} className="h-3!" tone={behind ? 'danger' : 'brand'} />
              <span className="absolute -top-1 h-5 w-0.5 bg-hivis" style={{ left: `${elapsed}%` }} title="Today" aria-hidden />
            </div>
            <div className="mt-1.5 flex justify-between text-[12.5px] text-muted">
              <span>Start {fmtDate(project.startDate)}</span>
              <span>Completion {fmtDate(project.endDate)}</span>
            </div>
          </div>
          <div className="flex gap-6 md:border-l md:border-line md:pl-6">
            <div>
              <div className="text-[13px] font-semibold text-muted">{daysLeft >= 0 ? 'Days remaining' : 'Days past completion'}</div>
              <div className={`font-display text-[28px] font-bold tnum ${daysLeft < 0 ? 'text-danger' : ''}`}>{Math.abs(daysLeft)}</div>
            </div>
            <div>
              <div className="text-[13px] font-semibold text-muted">Revised contract</div>
              <div className="font-display text-[28px] font-bold tnum">{fmtMoney(stats.budget.contract.revised)}</div>
            </div>
          </div>
        </div>
      </Panel>

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Open RFIs" value={stats.openRfis} sub={stats.overdueRfis ? <span className="font-semibold text-danger">{stats.overdueRfis} overdue</span> : 'None overdue'} to={`/p/${project.id}/rfis`} />
        <Stat label="Open submittals" value={stats.openSubs} sub={stats.overdueSubs ? <span className="font-semibold text-danger">{stats.overdueSubs} overdue</span> : 'None overdue'} to={`/p/${project.id}/submittals`} />
        <Stat label="Pending change orders" value={fmtMoney(stats.pendingCoValue)} sub={`${stats.pendingCoCount} on the prime contract`} to={`/p/${project.id}/changeOrders`} />
        <Stat label="Open punch & observations" value={stats.openPunch + stats.openObs} sub={`${stats.openPunch} punch · ${stats.openObs} observations`} to={`/p/${project.id}/punch`} />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Panel title={<span className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-hivis" aria-hidden />In your court ({stats.mine.length})</span>} bodyClass="p-2">
          {stats.mine.length ? (
            <ul>{stats.mine.map((it) => <ItemRow key={it.r.id} {...it} />)}</ul>
          ) : (
            <EmptyState icon={<CheckCircle2 size={22} />} title="Nothing waiting on you">Items appear here when the ball is in your court.</EmptyState>
          )}
        </Panel>

        <Panel title={`Overdue (${stats.overdue.length})`} bodyClass="p-2">
          {stats.overdue.length ? (
            <ul>{stats.overdue.map((it) => <ItemRow key={it.r.id} {...it} />)}</ul>
          ) : (
            <EmptyState icon={<CheckCircle2 size={22} />} title="Nothing overdue" />
          )}
        </Panel>

        <Panel title={<span className="flex items-center gap-2"><CalendarClock size={18} className="text-brand" />Coming up</span>} bodyClass="p-2" actions={<Button size="sm" to={`/p/${project.id}/schedule`}>Schedule</Button>}>
          {stats.upcoming.length ? (
            <ul>{stats.upcoming.slice(0, 10).map((u, i) => <ItemRow key={`${u.item.r.id}-${i}`} {...u.item} note={u.note} />)}</ul>
          ) : (
            <EmptyState title="Nothing in the next two weeks" />
          )}
        </Panel>

        <Panel title="Recent activity" bodyClass="p-2">
          <ul>
            {stats.activity.map(({ c, item }) => (
              <li key={c.id}>
                <Link to={`/p/${project.id}/${item.tool.key}/${item.r.id}`} className="focus-ring block rounded-md px-2.5 py-2 hover:bg-surface-2">
                  <span className="block text-[12.5px] text-muted">
                    {item.tool.singular} {recordIdent(item.tool, item.r)} · {fmtDateTime(c.date)}
                  </span>
                  <span className="block truncate text-[14px]">
                    <span className="font-semibold">{contactById(data, c.authorId)?.name ?? 'Someone'}</span>{' '}
                    {c.kind === 'event' ? (
                      <>
                        {c.text.charAt(0).toLowerCase() + c.text.slice(1)} <span className="text-ink-2">– {recordTitle(item.tool, item.r)}</span>
                      </>
                    ) : c.kind === 'official' ? (
                      <>
                        posted the official response <span className="text-ink-2">– {recordTitle(item.tool, item.r)}</span>
                      </>
                    ) : (
                      <>
                        {c.kind === 'response' ? 'responded' : 'commented'}: <span className="text-ink-2">“{c.text}”</span>
                      </>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <Panel title="Project information" className="mt-5">
        <div className="grid gap-6 md:grid-cols-2">
          <p className="max-w-[70ch] text-[15px] text-ink-2">{project.description || 'No description yet.'}</p>
          <KeyValue
            items={[
              { label: 'Project manager', value: pm ? <ContactName data={data} id={pm.id} /> : '' },
              { label: 'Superintendent', value: super_ ? <ContactName data={data} id={super_.id} /> : '' },
              { label: 'Owner contacts', value: ownerReps.length ? ownerReps.map((c) => c.name).join(', ') : '' },
              { label: 'Contract value', value: <span className="tnum">{fmtMoney(project.contractValue)}</span> },
              { label: 'Contract dates', value: `${fmtDate(project.startDate)} – ${fmtDate(project.endDate)}` },
            ]}
          />
        </div>
      </Panel>
    </div>
  );
}

export function projectOpenCounts(data: Parameters<typeof projectRecords>[0], projectId: string, userId: string) {
  let overdue = 0;
  let mine = 0;
  for (const tool of TOOLS) {
    for (const r of projectRecords(data, tool.key, projectId) as ToolRecord[]) {
      if (tool.key !== 'schedule' && isOverdue(tool, r)) overdue++;
      if (inCourtOf(tool, r, userId)) mine++;
    }
  }
  return { overdue, mine };
}
