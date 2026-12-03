import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router';
import { Building2, ContactRound, FolderKanban, LayoutDashboard, LoaderCircle, Menu, RefreshCw, Settings as SettingsIcon, SlidersHorizontal, UsersRound, X } from 'lucide-react';
import { APP_NAME } from '../config';
import { TEAM_MODE } from '../lib/backend';
import { contactById, projectRecords, useStore } from '../lib/store';
import { TOOL_GROUPS, TOOLS, isActive, isOverdue } from '../lib/tools';
import { Avatar, cx } from './ui';

// The AI assistant needs the shared team database, so it is only offered in team mode.
const AssistantLauncher = lazy(() => import('./assistant/AssistantLauncher'));

function Logo() {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="6" fill="#ffffff" fillOpacity="0.14" />
      <path d="M6 24h20M9 24V13l7-5 7 5v11" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M14 24v-6h4v6" fill="#f5c400" />
    </svg>
  );
}

function NavItem({ to, icon, label, end, badge, badgeTone }: { to: string; icon: React.ReactNode; label: string; end?: boolean; badge?: number; badgeTone?: 'danger' | 'muted' }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive: a }) =>
        cx(
          'focus-ring group relative flex items-center gap-2.5 rounded-md px-2.5 py-[7px] text-[14.5px] font-medium',
          a ? 'bg-brand-soft text-brand font-semibold' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
        )
      }
    >
      {({ isActive: a }) => (
        <>
          {a && <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-r bg-hivis" aria-hidden />}
          <span className="shrink-0 opacity-90">{icon}</span>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {!!badge && (
            <span className={cx('rounded-full px-1.5 text-[12px] font-semibold tnum leading-5', badgeTone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-surface-2 text-muted')}>{badge}</span>
          )}
        </>
      )}
    </NavLink>
  );
}

function Sidebar({ projectId }: { projectId?: string }) {
  const { data } = useStore();
  const project = data.projects.find((p) => p.id === projectId);
  return (
    <nav className="flex flex-col gap-5 p-3" aria-label="Main">
      {project ? (
        <>
          <div className="px-2.5 pt-1">
            <div className="text-[12.5px] font-semibold text-muted tnum">Project {project.number}</div>
            <div className="font-display text-[18px] font-bold leading-tight">{project.name}</div>
          </div>
          <div className="flex flex-col gap-0.5">
            <NavItem to={`/p/${project.id}`} end icon={<LayoutDashboard size={18} />} label="Project home" />
            <NavItem to={`/p/${project.id}/directory`} icon={<ContactRound size={18} />} label="Directory" />
          </div>
          {TOOL_GROUPS.map((g) => (
            <div key={g}>
              <div className="mb-1 px-2.5 text-[12.5px] font-semibold text-muted">{g}</div>
              <div className="flex flex-col gap-0.5">
                {TOOLS.filter((t) => t.group === g).map((t) => {
                  const recs = projectRecords(data, t.key, project.id);
                  const overdue = recs.filter((r) => isOverdue(t, r)).length;
                  const open = t.statusField && t.key !== 'drawings' ? recs.filter((r) => isActive(t, r)).length : 0;
                  const Icon = t.icon;
                  return (
                    <NavItem
                      key={t.key}
                      to={`/p/${project.id}/${t.key}`}
                      icon={<Icon size={18} />}
                      label={t.name}
                      badge={overdue || open}
                      badgeTone={overdue ? 'danger' : 'muted'}
                    />
                  );
                })}
              </div>
            </div>
          ))}
          <div className="flex flex-col gap-0.5 border-t border-line pt-3">
            <NavItem to={`/p/${project.id}/settings`} icon={<SlidersHorizontal size={18} />} label="Project settings" />
            <NavItem to="/" end icon={<FolderKanban size={18} />} label="All projects" />
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-0.5">
          <NavItem to="/" end icon={<FolderKanban size={18} />} label="Projects" />
          <NavItem to="/directory" icon={<Building2 size={18} />} label="Company directory" />
          {TEAM_MODE && <NavItem to="/team" icon={<UsersRound size={18} />} label="Team" />}
          <NavItem to="/settings" icon={<SettingsIcon size={18} />} label="Settings" />
        </div>
      )}
    </nav>
  );
}

export function Layout() {
  const { data, userId, storageOk, team, loading, syncError, dismissSyncError, refresh } = useStore();
  const match = useMatch('/p/:projectId/*');
  const projectId = match?.params.projectId;
  const navigate = useNavigate();
  const location = useLocation();
  const [drawer, setDrawer] = useState(false);
  const me = contactById(data, userId);

  useEffect(() => {
    setDrawer(false);
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const projects = [...data.projects].sort((a, b) => a.number.localeCompare(b.number));

  return (
    <div className="min-h-full">
      <header className="no-print sticky top-0 z-40 bg-chrome text-white" style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
        <div className="flex h-14 items-center gap-3 pr-[max(12px,env(safe-area-inset-right))] pl-[max(8px,env(safe-area-inset-left))]">
          <button type="button" className="focus-ring rounded-md p-2 hover:bg-white/10 lg:hidden" onClick={() => setDrawer(true)} aria-label="Open navigation">
            <Menu size={20} />
          </button>
          <Link to="/" className="focus-ring flex shrink-0 items-center gap-2 rounded-md px-1 py-1">
            <Logo />
            <span className="font-display text-[21px] font-bold tracking-tight">{APP_NAME}</span>
          </Link>
          <div className="mx-1 hidden h-6 w-px bg-white/25 sm:block" />
          <label className="sr-only" htmlFor="project-switcher">
            Project
          </label>
          <select
            id="project-switcher"
            value={projectId ?? ''}
            onChange={(e) => navigate(e.target.value ? `/p/${e.target.value}` : '/')}
            className="focus-ring hidden h-9 max-w-[360px] min-w-0 flex-1 cursor-pointer appearance-none truncate rounded-md border border-white/25 bg-white/10 px-3 text-[14px] font-semibold text-white hover:bg-white/15 sm:block"
          >
            <option value="" className="text-black">
              All projects
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id} className="text-black">
                {p.number} · {p.name}
              </option>
            ))}
          </select>
          <div className="flex-1" />
          <Link to="/settings" className="focus-ring flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-white/10" title="Settings – switch user">
            <Avatar name={me?.name ?? team?.email ?? '?'} size={30} hivis />
            <span className="hidden text-left leading-tight md:block">
              <span className="block text-[14px] font-semibold">{me?.name ?? (team ? team.email : 'Choose user')}</span>
              <span className="block text-[12px] text-white/75">{me?.title ?? (team ? 'Settings' : '')}</span>
            </span>
          </Link>
        </div>
      </header>

      {!storageOk && (
        <div className="no-print border-b border-line bg-danger-soft px-4 py-2 text-[13.5px] text-danger">
          Changes can't be saved in this browser (storage is blocked or full). Export a backup from Settings to keep your work.
        </div>
      )}

      {syncError && (
        <div className="no-print flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-danger-soft px-4 py-2 text-[13.5px] text-danger" role="alert">
          <span className="min-w-0 flex-1 font-semibold">{syncError}</span>
          <button type="button" className="focus-ring inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold hover:underline" onClick={() => { dismissSyncError(); void refresh(); }}>
            <RefreshCw size={14} /> Reload
          </button>
          <button type="button" className="focus-ring rounded px-2 py-0.5 hover:underline" onClick={dismissSyncError}>
            Dismiss
          </button>
        </div>
      )}

      {team && !loading && !me && (
        <div className="no-print border-b border-line bg-[color-mix(in_oklab,var(--color-hivis)_22%,var(--color-surface))] px-4 py-2 text-[13.5px] text-ink">
          You're signed in as <span className="font-semibold">{team.email}</span>, but nobody in the directory has that email yet, so nothing is in your court.{' '}
          <Link to="/settings" className="font-semibold text-brand underline">Link yourself</Link>
        </div>
      )}

      <div className="flex">
        <aside className="no-print sticky top-14 hidden h-[calc(100vh-56px)] w-[248px] shrink-0 overflow-y-auto border-r border-line bg-surface lg:block">
          <Sidebar projectId={projectId} />
        </aside>

        {drawer && (
          <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
            <div className="absolute inset-0 bg-black/45" onClick={() => setDrawer(false)} />
            <div className="absolute inset-y-0 left-0 flex w-[min(300px,86vw)] flex-col overflow-y-auto bg-surface shadow-2xl" style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
              <div className="flex items-center justify-between border-b border-line px-3 py-2">
                <select
                  value={projectId ?? ''}
                  onChange={(e) => navigate(e.target.value ? `/p/${e.target.value}` : '/')}
                  className="input input-sm mr-2"
                  aria-label="Project"
                >
                  <option value="">All projects</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.number} · {p.name}
                    </option>
                  ))}
                </select>
                <button type="button" className="focus-ring rounded-md p-2 text-muted hover:bg-surface-2" onClick={() => setDrawer(false)} aria-label="Close navigation">
                  <X size={20} />
                </button>
              </div>
              <Sidebar projectId={projectId} />
            </div>
          </div>
        )}

        {TEAM_MODE && !loading && (
          <Suspense fallback={null}>
            <AssistantLauncher />
          </Suspense>
        )}

        <main className="min-w-0 flex-1 px-[max(16px,env(safe-area-inset-left))] pt-6 pb-16 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-[1360px]">
            {loading ? (
              <div className="flex items-center gap-2 py-16 text-muted" role="status">
                <LoaderCircle size={18} className="animate-spin" /> Loading your projects…
              </div>
            ) : (
              <Outlet />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
