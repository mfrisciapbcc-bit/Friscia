import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { CalendarRange, Download, Plus } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { projectRecords, companyById } from '../lib/store';
import { getTool, isOverdue } from '../lib/tools';
import type { ToolRecord } from '../lib/types';
import { addDays, daysBetween, fmtShortDate, parseISODate, todayISO, toISODate } from '../lib/format';
import { RecordTable } from '../components/RecordTable';
import { Button, EmptyState, PageHeader, Panel, SegmentedTabs, cx } from '../components/ui';
import { exportRecordsCSV } from './ToolListPage';
import { NotFound } from './NotFound';

const num = (v: unknown) => Number(v) || 0;

/** Duration-weighted percent complete across activities (milestones excluded). */
export function schedulePercent(acts: ToolRecord[]): number {
  let w = 0;
  let done = 0;
  for (const a of acts) {
    if (a.milestone) continue;
    const dur = Math.max(1, daysBetween(String(a.startDate), String(a.endDate)) + 1);
    w += dur;
    done += (dur * Math.min(100, num(a.percentComplete))) / 100;
  }
  return w ? Math.round((done / w) * 100) : 0;
}

export function SchedulePage() {
  const { project, data, ctx } = useProjectRoute();
  const tool = getTool('schedule')!;
  const navigate = useNavigate();
  const [view, setView] = useState<'gantt' | 'lookahead' | 'list'>('gantt');

  const acts = useMemo(
    () => (project ? projectRecords(data, 'schedule', project.id).sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)) || a.number.localeCompare(b.number)) : []),
    [data, project],
  );
  if (!project) return <NotFound />;
  const c = ctx(project);
  const today = todayISO();

  const lookahead = acts.filter((a) => String(a.startDate) <= addDays(today, 21) && String(a.endDate) >= today && num(a.percentComplete) < 100);
  const shown = view === 'lookahead' ? lookahead : acts;

  const pct = schedulePercent(acts);
  const late = acts.filter((a) => isOverdue(tool, a)).length;
  const finish = acts.reduce((m, a) => (String(a.endDate) > m ? String(a.endDate) : m), '');

  return (
    <div>
      <PageHeader
        eyebrow={`${project.number} · ${project.name}`}
        icon={<CalendarRange size={28} />}
        title="Schedule"
        meta={
          <>
            <span>
              <span className="font-semibold tnum">{pct}%</span> complete
            </span>
            <span>
              Finish <span className="font-semibold">{finish ? fmtShortDate(finish) : '—'}</span>
            </span>
            {late > 0 && <span className="font-semibold text-danger">{late} late</span>}
          </>
        }
        actions={
          <>
            <Button icon={<Download size={16} />} onClick={() => exportRecordsCSV(tool, project, acts, c)} disabled={!acts.length}>
              Export CSV
            </Button>
            <Button variant="primary" icon={<Plus size={17} />} to={`/p/${project.id}/schedule/new`}>
              New activity
            </Button>
          </>
        }
      />

      <div className="mb-4">
        <SegmentedTabs
          value={view}
          onChange={setView}
          options={[
            { value: 'gantt', label: 'Gantt' },
            { value: 'lookahead', label: '3-week look-ahead' },
            { value: 'list', label: 'Table' },
          ]}
        />
      </div>

      <Panel bodyClass="p-0">
        {!shown.length ? (
          <EmptyState icon={<CalendarRange size={22} />} title={view === 'lookahead' ? 'Nothing in the next three weeks' : 'No activities yet'} action={<Button variant="primary" to={`/p/${project.id}/schedule/new`}>New activity</Button>}>
            Add activities with start and finish dates to build the schedule.
          </EmptyState>
        ) : view === 'list' ? (
          <RecordTable tool={tool} records={shown} ctx={c} projectId={project.id} />
        ) : (
          <Gantt acts={shown} today={today} onOpen={(id) => navigate(`/p/${project.id}/schedule/${id}`)} companyName={(id) => companyById(data, id)?.name ?? ''} windowDays={view === 'lookahead' ? 21 : undefined} />
        )}
      </Panel>
      <p className="mt-3 text-[13px] text-muted">Bars show planned dates; the darker fill is percent complete. Red bars are past their finish date and not complete. The yellow line is today.</p>
    </div>
  );
}

function Gantt({ acts, today, onOpen, companyName, windowDays }: { acts: ToolRecord[]; today: string; onOpen: (id: string) => void; companyName: (id: unknown) => string; windowDays?: number }) {
  const tool = getTool('schedule')!;
  let start = acts.reduce((m, a) => (String(a.startDate) < m ? String(a.startDate) : m), String(acts[0]!.startDate));
  let end = acts.reduce((m, a) => (String(a.endDate) > m ? String(a.endDate) : m), String(acts[0]!.endDate));
  if (windowDays) {
    start = addDays(today, -7);
    end = addDays(today, windowDays);
  }
  // Pad to whole weeks starting Monday.
  const s = parseISODate(start)!;
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
  start = toISODate(s);
  end = addDays(end, 7);
  const total = Math.max(1, daysBetween(start, end));
  const pos = (iso: string) => (Math.min(Math.max(daysBetween(start, iso), 0), total) / total) * 100;

  const monthly = total > 120;
  const ticks: { iso: string; label: string }[] = [];
  const cur = parseISODate(start)!;
  if (monthly) cur.setDate(1);
  while (toISODate(cur) <= end) {
    const iso = toISODate(cur);
    if (iso >= start) {
      const withYear = !ticks.length || cur.getMonth() === 0;
      ticks.push({ iso, label: monthly ? cur.toLocaleDateString('en-US', withYear ? { month: 'short', year: 'numeric' } : { month: 'short' }) : fmtShortDate(iso) });
    }
    if (monthly) cur.setMonth(cur.getMonth() + 1);
    else cur.setDate(cur.getDate() + (total > 63 ? 14 : 7));
  }

  const todayPct = today >= start && today <= end ? pos(today) : null;

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[880px]">
        <div className="grid grid-cols-[minmax(250px,32%)_1fr] border-b border-line-strong bg-surface-2 text-[12.5px] font-semibold text-muted">
          <div className="px-4 py-2">Activity</div>
          <div className="relative h-full">
            {ticks
              .filter((t) => pos(t.iso) < 93)
              .map((t) => (
                <span key={t.iso} className="absolute top-2 pl-1.5 whitespace-nowrap" style={{ left: `${pos(t.iso)}%` }}>
                  {t.label}
                </span>
              ))}
          </div>
        </div>
        <div className="relative">
          {acts.map((a) => {
            const st = String(a.startDate);
            const en = String(a.endDate);
            const left = pos(st);
            const width = Math.max(pos(addDays(en, 1)) - left, 0.6);
            const pct = Math.min(100, num(a.percentComplete));
            const late = isOverdue(tool, a);
            const clippedOut = en < start || st > end;
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => onOpen(a.id)}
                className="focus-ring grid w-full grid-cols-[minmax(250px,32%)_1fr] border-b border-line text-left hover:bg-surface-2"
              >
                <div className="min-w-0 px-4 py-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[12.5px] font-semibold text-muted tnum">{a.number}</span>
                    <span className="truncate text-[14px] font-medium">{String(a.name)}</span>
                  </div>
                  <div className="truncate text-[12.5px] text-muted">
                    {fmtShortDate(st)}
                    {st !== en && ` – ${fmtShortDate(en)}`}
                    {companyName(a.responsibleCompanyId) && ` · ${companyName(a.responsibleCompanyId)}`}
                  </div>
                </div>
                <div className="relative">
                  {!clippedOut &&
                    (a.milestone ? (
                      <span
                        className={cx('absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px]', pct >= 100 ? 'bg-ok' : late ? 'bg-danger' : 'bg-ink')}
                        style={{ left: `${left}%` }}
                        title={`${String(a.name)} – ${fmtShortDate(st)}`}
                      />
                    ) : (
                      <span
                        className={cx('absolute top-1/2 h-[18px] -translate-y-1/2 overflow-hidden rounded-[4px] border', late ? 'border-danger bg-danger-soft' : pct >= 100 ? 'border-ok/50 bg-[color-mix(in_oklab,var(--color-ok)_18%,var(--color-surface))]' : 'border-brand/50 bg-brand-soft')}
                        style={{ left: `${left}%`, width: `${width}%` }}
                        title={`${String(a.name)}: ${pct}% complete`}
                      >
                        <span className={cx('block h-full', late ? 'bg-danger' : pct >= 100 ? 'bg-ok' : 'bg-brand')} style={{ width: `${pct}%` }} />
                      </span>
                    ))}
                </div>
              </button>
            );
          })}
          <div className="pointer-events-none absolute inset-y-0 right-0 left-[max(250px,32%)]" aria-hidden>
            {ticks.map((t) => (
              <div key={t.iso} className="absolute inset-y-0 w-px bg-line" style={{ left: `${pos(t.iso)}%` }} />
            ))}
            {todayPct !== null && <div className="absolute inset-y-0 w-0.5 bg-hivis" style={{ left: `${todayPct}%` }} />}
          </div>
        </div>
      </div>
    </div>
  );
}
