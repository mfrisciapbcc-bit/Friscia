import { useMemo, useState, type FormEvent } from 'react';
import { Building2, ContactRound, Mail, Pencil, Phone, Plus, Search, UserMinus, UserPlus } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { companyById, projectContacts, useStore } from '../lib/store';
import type { Company, CompanyType, Contact } from '../lib/types';
import { uid } from '../lib/format';
import { Avatar, Badge, Button, ConfirmButton, EmptyState, Modal, PageHeader, Panel } from '../components/ui';
import { NotFound } from './NotFound';

const TYPES: CompanyType[] = ['Owner', 'Architect', 'Engineer', 'General Contractor', 'Subcontractor', 'Supplier', 'Consultant'];

function CompanyModal({ open, onClose, company }: { open: boolean; onClose: () => void; company?: Company }) {
  const { saveCompany, deleteCompany } = useStore();
  const blank: Company = { id: uid('co'), name: '', type: 'Subcontractor', trade: '', phone: '', email: '', address: '', certifications: '', notes: '' };
  const [c, setC] = useState<Company>(company ?? blank);
  const [err, setErr] = useState('');
  const set = <K extends keyof Company>(k: K, v: Company[K]) => setC((x) => ({ ...x, [k]: v }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!c.name.trim()) return setErr('Company name is required.');
    saveCompany({ ...c, name: c.name.trim() });
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={company ? 'Edit company' : 'New company'}
      footer={
        <>
          {company && (
            <span className="mr-auto">
              <ConfirmButton
                size="sm"
                label="Delete"
                prompt="Delete company and its people?"
                onConfirm={() => {
                  deleteCompany(company.id);
                  onClose();
                }}
              />
            </span>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="company-form">
            Save
          </Button>
        </>
      }
    >
      <form id="company-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="co-name">Company name *</label>
          <input id="co-name" className="input" value={c.name} aria-invalid={!!err || undefined} onChange={(e) => set('name', e.target.value)} />
          {err && <p className="mt-1 text-[13px] font-semibold text-danger">{err}</p>}
        </div>
        <div>
          <label className="label" htmlFor="co-type">Type</label>
          <select id="co-type" className="input" value={c.type} onChange={(e) => set('type', e.target.value as CompanyType)}>
            {TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="co-trade">Trade</label>
          <input id="co-trade" className="input" value={c.trade} onChange={(e) => set('trade', e.target.value)} placeholder="Electrical" />
        </div>
        <div>
          <label className="label" htmlFor="co-phone">Phone</label>
          <input id="co-phone" className="input" value={c.phone} onChange={(e) => set('phone', e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-email">Email</label>
          <input id="co-email" type="email" className="input" value={c.email} onChange={(e) => set('email', e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-address">Address</label>
          <input id="co-address" className="input" value={c.address} onChange={(e) => set('address', e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-cert">Certifications</label>
          <input id="co-cert" className="input" value={c.certifications} onChange={(e) => set('certifications', e.target.value)} placeholder="MBE, WBE, DBE" />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="co-notes">Notes</label>
          <textarea id="co-notes" className="input" rows={3} value={c.notes} onChange={(e) => set('notes', e.target.value)} />
        </div>
      </form>
    </Modal>
  );
}

function ContactModal({ open, onClose, contact, projectId }: { open: boolean; onClose: () => void; contact?: Contact; projectId?: string }) {
  const { data, saveContact, deleteContact } = useStore();
  const companies = [...data.companies].sort((a, b) => a.name.localeCompare(b.name));
  const [c, setC] = useState<Contact>(contact ?? { id: uid('ct'), companyId: companies[0]?.id ?? '', name: '', title: '', email: '', phone: '', projectIds: projectId ? [projectId] : [] });
  const [err, setErr] = useState('');
  const set = <K extends keyof Contact>(k: K, v: Contact[K]) => setC((x) => ({ ...x, [k]: v }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!c.name.trim()) return setErr('Name is required.');
    if (!c.companyId) return setErr('Choose a company (add one first if needed).');
    saveContact({ ...c, name: c.name.trim() });
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={contact ? 'Edit person' : 'New person'}
      footer={
        <>
          {contact && contact.id !== data.settings.currentUserId && (
            <span className="mr-auto">
              <ConfirmButton
                size="sm"
                label="Delete"
                prompt="Delete this person?"
                onConfirm={() => {
                  deleteContact(contact.id);
                  onClose();
                }}
              />
            </span>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="contact-form">
            Save
          </Button>
        </>
      }
    >
      <form id="contact-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        {err && <p className="text-[13px] font-semibold text-danger sm:col-span-2">{err}</p>}
        <div>
          <label className="label" htmlFor="ct-name">Name *</label>
          <input id="ct-name" className="input" value={c.name} onChange={(e) => set('name', e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="ct-title">Title / role</label>
          <input id="ct-title" className="input" value={c.title} onChange={(e) => set('title', e.target.value)} placeholder="Project Manager" />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="ct-company">Company *</label>
          <select id="ct-company" className="input" value={c.companyId} onChange={(e) => set('companyId', e.target.value)}>
            <option value="">Select…</option>
            {companies.map((co) => <option key={co.id} value={co.id}>{co.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="ct-email">Email</label>
          <input id="ct-email" type="email" className="input" value={c.email} onChange={(e) => set('email', e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="ct-phone">Phone</label>
          <input id="ct-phone" className="input" value={c.phone} onChange={(e) => set('phone', e.target.value)} />
        </div>
        <fieldset className="sm:col-span-2">
          <legend className="label">Projects</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {data.projects.map((p) => (
              <label key={p.id} className="flex cursor-pointer items-center gap-2 text-[14px]">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-brand)]"
                  checked={c.projectIds.includes(p.id)}
                  onChange={(e) => set('projectIds', e.target.checked ? [...c.projectIds, p.id] : c.projectIds.filter((x) => x !== p.id))}
                />
                <span className="truncate">{p.number} · {p.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

function PersonRow({ c, onEdit, extra }: { c: Contact; onEdit: () => void; extra?: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2.5">
      <Avatar name={c.name} size={32} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{c.name}</div>
        <div className="text-[13px] text-muted">{c.title || '—'}</div>
      </div>
      <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 text-[13.5px] text-ink-2">
        {c.email && (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Mail size={14} className="shrink-0 text-muted" />
            <span className="truncate">{c.email}</span>
          </span>
        )}
        {c.phone && (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Phone size={14} className="text-muted" />
            {c.phone}
          </span>
        )}
      </div>
      <div className="flex gap-1">
        {extra}
        <button type="button" className="focus-ring rounded p-1.5 text-muted hover:bg-surface-2 hover:text-ink" onClick={onEdit} aria-label={`Edit ${c.name}`}>
          <Pencil size={15} />
        </button>
      </div>
    </li>
  );
}

export function CompanyDirectory() {
  const { data } = useStore();
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [editCo, setEditCo] = useState<Company | 'new'>();
  const [editCt, setEditCt] = useState<Contact | 'new'>();

  const companies = useMemo(() => {
    const needle = q.toLowerCase();
    return [...data.companies]
      .filter((c) => (!type || c.type === type) && (!needle || [c.name, c.trade, c.certifications, ...data.contacts.filter((x) => x.companyId === c.id).map((x) => x.name)].join(' ').toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data, q, type]);

  return (
    <div>
      <PageHeader
        icon={<Building2 size={28} />}
        title="Company directory"
        meta={<span>{data.companies.length} companies · {data.contacts.length} people</span>}
        actions={
          <>
            <Button icon={<UserPlus size={16} />} onClick={() => setEditCt('new')}>New person</Button>
            <Button variant="primary" icon={<Plus size={17} />} onClick={() => setEditCo('new')}>New company</Button>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative w-full sm:w-72">
          <Search size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
          <input className="input input-sm pl-8" placeholder="Search companies, trades, people" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search directory" />
        </div>
        <select className="input input-sm w-auto" value={type} onChange={(e) => setType(e.target.value)} aria-label="Company type">
          <option value="">All types</option>
          {TYPES.map((t) => <option key={t}>{t}</option>)}
        </select>
      </div>
      <div className="flex flex-col gap-4">
        {companies.map((co) => {
          const people = data.contacts.filter((c) => c.companyId === co.id).sort((a, b) => a.name.localeCompare(b.name));
          return (
            <Panel
              key={co.id}
              bodyClass="p-0"
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {co.name}
                  <Badge tone={co.type === 'Subcontractor' ? 'blue' : co.type === 'Owner' ? 'amber' : co.type === 'General Contractor' ? 'green' : 'gray'}>{co.type}</Badge>
                  {co.certifications && <Badge tone="violet">{co.certifications}</Badge>}
                </span>
              }
              actions={<Button size="sm" icon={<Pencil size={14} />} onClick={() => setEditCo(co)}>Edit</Button>}
            >
              <div className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line px-4 py-2 text-[13.5px] text-ink-2">
                {co.trade && <span>{co.trade}</span>}
                {co.phone && <span>{co.phone}</span>}
                {co.email && <span>{co.email}</span>}
                {co.address && <span>{co.address}</span>}
              </div>
              {people.length ? (
                <ul className="divide-y divide-line">{people.map((c) => <PersonRow key={c.id} c={c} onEdit={() => setEditCt(c)} />)}</ul>
              ) : (
                <p className="px-4 py-3 text-[14px] text-muted">No people yet.</p>
              )}
            </Panel>
          );
        })}
        {!companies.length && (
          <Panel>
            <EmptyState icon={<Building2 size={22} />} title="No companies match" />
          </Panel>
        )}
      </div>
      {editCo && <CompanyModal open onClose={() => setEditCo(undefined)} company={editCo === 'new' ? undefined : editCo} />}
      {editCt && <ContactModal open onClose={() => setEditCt(undefined)} contact={editCt === 'new' ? undefined : editCt} />}
    </div>
  );
}

export function ProjectDirectory() {
  const { project, data, saveContact } = useProjectRoute();
  const [editCt, setEditCt] = useState<Contact | 'new'>();
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState<string[]>([]);
  if (!project) return <NotFound />;

  const people = projectContacts(data, project.id);
  const byCompany = new Map<string, Contact[]>();
  for (const c of people) byCompany.set(c.companyId, [...(byCompany.get(c.companyId) ?? []), c]);
  const groups = [...byCompany.entries()].map(([id, list]) => ({ company: companyById(data, id), list })).sort((a, b) => (a.company?.name ?? '').localeCompare(b.company?.name ?? ''));
  const others = data.contacts.filter((c) => !c.projectIds.includes(project.id)).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div>
      <PageHeader
        eyebrow={`${project.number} · ${project.name}`}
        icon={<ContactRound size={28} />}
        title="Project directory"
        meta={<span>{people.length} people from {groups.length} companies</span>}
        actions={
          <>
            <Button icon={<UserPlus size={16} />} onClick={() => { setPick([]); setAdding(true); }} disabled={!others.length}>Add from company directory</Button>
            <Button variant="primary" icon={<Plus size={17} />} onClick={() => setEditCt('new')}>New person</Button>
          </>
        }
      />
      <div className="flex flex-col gap-4">
        {groups.map(({ company, list }) => (
          <Panel
            key={company?.id ?? 'none'}
            bodyClass="p-0"
            title={
              <span className="flex flex-wrap items-center gap-2">
                {company?.name ?? 'Unknown company'}
                {company && <span className="text-[13px] font-medium text-muted">{company.type}{company.trade && company.trade !== company.type ? ` · ${company.trade}` : ''}</span>}
              </span>
            }
          >
            <ul className="divide-y divide-line">
              {list.map((c) => (
                <PersonRow
                  key={c.id}
                  c={c}
                  onEdit={() => setEditCt(c)}
                  extra={
                    <button type="button" className="focus-ring rounded p-1.5 text-muted hover:bg-danger-soft hover:text-danger" onClick={() => saveContact({ ...c, projectIds: c.projectIds.filter((x) => x !== project.id) })} aria-label={`Remove ${c.name} from project`} title="Remove from project">
                      <UserMinus size={15} />
                    </button>
                  }
                />
              ))}
            </ul>
          </Panel>
        ))}
        {!groups.length && (
          <Panel>
            <EmptyState icon={<ContactRound size={22} />} title="No one on this project yet">Add people so you can assign RFIs, submittals and punch items to them.</EmptyState>
          </Panel>
        )}
      </div>

      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title="Add people to project"
        footer={
          <>
            <Button onClick={() => setAdding(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!pick.length}
              onClick={() => {
                for (const id of pick) {
                  const c = data.contacts.find((x) => x.id === id);
                  if (c) saveContact({ ...c, projectIds: [...c.projectIds, project.id] });
                }
                setAdding(false);
              }}
            >
              Add {pick.length || ''}
            </Button>
          </>
        }
      >
        <ul className="flex flex-col gap-1">
          {others.map((c) => (
            <li key={c.id}>
              <label className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-surface-2">
                <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={pick.includes(c.id)} onChange={(e) => setPick((p) => (e.target.checked ? [...p, c.id] : p.filter((x) => x !== c.id)))} />
                <span className="min-w-0">
                  <span className="block font-medium">{c.name}</span>
                  <span className="block text-[13px] text-muted">{companyById(data, c.companyId)?.name} · {c.title}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </Modal>
      {editCt && <ContactModal open onClose={() => setEditCt(undefined)} contact={editCt === 'new' ? undefined : editCt} projectId={project.id} />}
    </div>
  );
}
