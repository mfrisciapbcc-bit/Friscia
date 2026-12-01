import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import type { Project } from '../lib/types';
import { addDays, todayISO, uid } from '../lib/format';
import { Button, ConfirmButton, PageHeader, Panel } from '../components/ui';
import { NotFound } from './NotFound';

const STAGES: Project['stage'][] = ['Bidding', 'Pre-Construction', 'Course of Construction', 'Closeout', 'Complete', 'On Hold'];

export function ProjectSettings({ mode }: { mode: 'new' | 'edit' }) {
  const { data, userId, saveProject, deleteProject, saveContact } = useStore();
  const { projectId } = useParams();
  const navigate = useNavigate();
  const existing = data.projects.find((p) => p.id === projectId);
  const nextNumber = String(Math.max(1000, ...data.projects.map((p) => Number(p.number) || 0)) + 1);

  const [p, setP] = useState<Project>(
    existing ?? {
      id: uid('p'),
      number: nextNumber,
      name: '',
      address: '',
      city: '',
      state: '',
      owner: '',
      stage: 'Pre-Construction',
      contractValue: 0,
      startDate: todayISO(),
      endDate: addDays(todayISO(), 180),
      description: '',
      projectManagerId: userId,
      superintendentId: '',
      createdAt: new Date().toISOString(),
    },
  );
  const [error, setError] = useState('');

  if (mode === 'edit' && !existing) return <NotFound />;

  const set = <K extends keyof Project>(k: K, v: Project[K]) => setP((x) => ({ ...x, [k]: v }));
  const staff = [...data.contacts].sort((a, b) => a.name.localeCompare(b.name));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!p.name.trim()) return setError('Project name is required.');
    if (!p.number.trim()) return setError('Project number is required.');
    if (p.endDate < p.startDate) return setError('Completion date must be after the start date.');
    saveProject({ ...p, name: p.name.trim() });
    if (mode === 'new') {
      // Put the PM, superintendent and current user on the new project's directory.
      for (const id of new Set([userId, p.projectManagerId, p.superintendentId].filter(Boolean) as string[])) {
        const c = data.contacts.find((x) => x.id === id);
        if (c && !c.projectIds.includes(p.id)) saveContact({ ...c, projectIds: [...c.projectIds, p.id] });
      }
    }
    navigate(`/p/${p.id}`);
  };

  const field = (label: string, el: React.ReactNode, span = 'sm:col-span-2', id?: string) => (
    <div className={span}>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {el}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate>
      <PageHeader
        eyebrow={mode === 'edit' ? `Project ${p.number}` : undefined}
        title={mode === 'new' ? 'New project' : 'Project settings'}
        actions={
          <>
            <Button to={mode === 'edit' ? `/p/${p.id}` : '/'}>Cancel</Button>
            <Button type="submit" variant="primary">
              {mode === 'new' ? 'Create project' : 'Save'}
            </Button>
          </>
        }
      />
      {error && (
        <div className="mb-4 rounded-md border border-danger/40 bg-danger-soft px-4 py-2.5 text-[14px] font-semibold text-danger" role="alert">
          {error}
        </div>
      )}
      <Panel title="General">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
          {field('Number *', <input id="p-number" className="input" value={p.number} onChange={(e) => set('number', e.target.value)} />, 'sm:col-span-2', 'p-number')}
          {field('Project name *', <input id="p-name" className="input" value={p.name} onChange={(e) => set('name', e.target.value)} placeholder="Main Street Library Renovation" />, 'sm:col-span-4', 'p-name')}
          {field('Street address', <input id="p-address" className="input" value={p.address} onChange={(e) => set('address', e.target.value)} />, 'sm:col-span-3', 'p-address')}
          {field('City', <input id="p-city" className="input" value={p.city} onChange={(e) => set('city', e.target.value)} />, 'sm:col-span-2', 'p-city')}
          {field('State', <input id="p-state" className="input" value={p.state} maxLength={2} onChange={(e) => set('state', e.target.value.toUpperCase())} />, 'sm:col-span-1', 'p-state')}
          {field('Owner', <input id="p-owner" className="input" value={p.owner} onChange={(e) => set('owner', e.target.value)} />, 'sm:col-span-3', 'p-owner')}
          {field(
            'Stage',
            <select id="p-stage" className="input" value={p.stage} onChange={(e) => set('stage', e.target.value as Project['stage'])}>
              {STAGES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>,
            'sm:col-span-3',
            'p-stage',
          )}
          {field(
            'Contract value',
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">$</span>
              <input id="p-value" type="number" className="input pl-6 tnum" value={p.contractValue || ''} onChange={(e) => set('contractValue', Number(e.target.value) || 0)} />
            </div>,
            'sm:col-span-2',
            'p-value',
          )}
          {field('Start date', <input id="p-start" type="date" className="input" value={p.startDate} onChange={(e) => set('startDate', e.target.value)} />, 'sm:col-span-2', 'p-start')}
          {field('Contract completion', <input id="p-end" type="date" className="input" value={p.endDate} onChange={(e) => set('endDate', e.target.value)} />, 'sm:col-span-2', 'p-end')}
          {field(
            'Project manager',
            <select id="p-pm" className="input" value={p.projectManagerId ?? ''} onChange={(e) => set('projectManagerId', e.target.value)}>
              <option value="">Select…</option>
              {staff.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>,
            'sm:col-span-3',
            'p-pm',
          )}
          {field(
            'Superintendent',
            <select id="p-super" className="input" value={p.superintendentId ?? ''} onChange={(e) => set('superintendentId', e.target.value)}>
              <option value="">Select…</option>
              {staff.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>,
            'sm:col-span-3',
            'p-super',
          )}
          {field('Description / scope', <textarea id="p-desc" className="input" rows={4} value={p.description} onChange={(e) => set('description', e.target.value)} />, 'sm:col-span-6', 'p-desc')}
        </div>
      </Panel>

      {mode === 'edit' && (
        <Panel title="Danger zone" className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[14px] text-ink-2">Deleting a project removes all of its RFIs, submittals, logs and other records. Export a backup first from Settings.</p>
            <ConfirmButton
              label="Delete project"
              icon={<Trash2 size={15} />}
              prompt={`Delete ${p.number} and everything in it?`}
              onConfirm={() => {
                deleteProject(p.id);
                navigate('/', { replace: true });
              }}
            />
          </div>
        </Panel>
      )}
    </form>
  );
}
