import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Download, LogOut, RotateCcw, Settings as SettingsIcon, Trash2, Upload, UserPlus } from 'lucide-react';
import { companyById, contactById, useStore, validateImport } from '../lib/store';
import { supabase, errorText } from '../lib/backend';
import { downloadText } from '../lib/csv';
import { plural, todayISO, uid } from '../lib/format';
import { APP_NAME } from '../config';
import { Button, ConfirmButton, PageHeader, Panel, Toast } from '../components/ui';
import { Spinner } from '../components/Auth';

function LinkYourself() {
  const { data, team, saveContact, saveCompany } = useStore();
  const [mode, setMode] = useState<'existing' | 'new'>('new');
  const unlinked = [...data.contacts].filter((c) => !c.email || c.email.trim().toLowerCase() !== team!.email).sort((a, b) => a.name.localeCompare(b.name));
  const [pick, setPick] = useState('');
  const [name, setName] = useState('');
  const [title, setTitle] = useState('Project Manager');
  const [companyId, setCompanyId] = useState(data.companies.find((c) => c.type === 'General Contractor')?.id ?? '');
  const [newCompany, setNewCompany] = useState(data.settings.companyName);
  const [allProjects, setAllProjects] = useState(true);
  const [error, setError] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (mode === 'existing') {
      const c = data.contacts.find((x) => x.id === pick);
      if (!c) return setError('Choose your name from the list.');
      saveContact({ ...c, email: team!.email });
      return;
    }
    if (!name.trim()) return setError('Enter your name.');
    let coId = companyId;
    if (!coId) {
      if (!newCompany.trim()) return setError('Choose your company or type its name.');
      coId = uid('co');
      saveCompany({ id: coId, name: newCompany.trim(), type: 'General Contractor', trade: 'General Contractor', phone: '', email: '', address: '', certifications: '', notes: '' });
    }
    saveContact({ id: uid('ct'), companyId: coId, name: name.trim(), title: title.trim(), email: team!.email, phone: '', projectIds: allProjects ? data.projects.map((p) => p.id) : [] });
  };

  return (
    <form onSubmit={submit} className="mt-4 rounded-md border border-line-strong p-4" noValidate>
      <div className="mb-3 font-semibold">Link your sign-in to a person in the directory</div>
      <div className="mb-3 flex flex-wrap gap-4 text-[14px]">
        <label className="inline-flex items-center gap-2">
          <input type="radio" name="link-mode" checked={mode === 'new'} onChange={() => setMode('new')} className="accent-[var(--color-brand)]" /> Add me as a new person
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="radio" name="link-mode" checked={mode === 'existing'} onChange={() => setMode('existing')} className="accent-[var(--color-brand)]" disabled={!unlinked.length} /> I'm already in the directory
        </label>
      </div>
      {mode === 'existing' ? (
        <div>
          <label className="label" htmlFor="link-pick">Which one is you?</label>
          <select id="link-pick" className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Select…</option>
            {unlinked.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} – {companyById(data, c.companyId)?.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="link-name">Your name</label>
            <input id="link-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="link-title">Title</label>
            <input id="link-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="link-company">Company</label>
            <select id="link-company" className="input" value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
              <option value="">A new company…</option>
              {[...data.companies].sort((a, b) => a.name.localeCompare(b.name)).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          {!companyId && (
            <div className="sm:col-span-2">
              <label className="label" htmlFor="link-newco">New company name</label>
              <input id="link-newco" className="input" value={newCompany} onChange={(e) => setNewCompany(e.target.value)} />
            </div>
          )}
          {data.projects.length > 0 && (
            <label className="inline-flex items-center gap-2 text-[14px] sm:col-span-2">
              <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={allProjects} onChange={(e) => setAllProjects(e.target.checked)} />
              Add me to all {data.projects.length} projects' directories
            </label>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-[13px] font-semibold text-danger">{error}</p>}
      <div className="mt-3">
        <Button type="submit" variant="primary" icon={<UserPlus size={16} />}>
          Link me
        </Button>
      </div>
    </form>
  );
}

function ChangePassword() {
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pw.length < 8) return setMsg({ ok: false, text: 'Use at least 8 characters.' });
    setBusy(true);
    const { error } = await supabase!.auth.updateUser({ password: pw });
    setBusy(false);
    setPw('');
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Password changed.' });
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2" noValidate>
      <div className="min-w-[220px] flex-1">
        <label className="label" htmlFor="new-password">New password</label>
        <input id="new-password" type="password" autoComplete="new-password" className="input" value={pw} onChange={(e) => setPw(e.target.value)} />
      </div>
      <Button type="submit" disabled={busy || !pw} icon={busy ? <Spinner /> : undefined}>
        Change password
      </Button>
      {msg && <p className={`w-full text-[13px] font-semibold ${msg.ok ? 'text-ok' : 'text-danger'}`}>{msg.text}</p>}
    </form>
  );
}

export function Settings() {
  const { data, userId, team, updateSettings, replaceAll, resetDemo, removeDemo, clearAll } = useStore();
  const file = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState('');
  const [importError, setImportError] = useState('');
  const [busy, setBusy] = useState('');
  const people = [...data.contacts].sort((a, b) => a.name.localeCompare(b.name));
  const recordCount = Object.values(data.records).reduce((s, l) => s + l.length, 0);
  const me = contactById(data, userId);

  const run = async (label: string, fn: () => Promise<void>, done: string) => {
    setBusy(label);
    try {
      await fn();
      setToast(done);
    } catch (e) {
      setImportError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const onImport = async (f: File | undefined) => {
    if (!f) return;
    setImportError('');
    try {
      const parsed = validateImport(JSON.parse(await f.text()));
      await run('import', () => replaceAll(parsed), team ? `Imported ${plural(parsed.projects.length, 'project')} from ${f.name}` : `Restored ${plural(parsed.projects.length, 'project')} from ${f.name}`);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : 'Could not read that file.');
    } finally {
      if (file.current) file.current.value = '';
    }
  };

  return (
    <div className="max-w-3xl">
      <PageHeader icon={<SettingsIcon size={28} />} title="Settings" />

      <div className="flex flex-col gap-5">
        <Panel title="You" actions={team ? <Button size="sm" icon={<LogOut size={15} />} onClick={team.signOut}>Sign out</Button> : undefined}>
          {team ? (
            <div>
              <p className="text-[15px]">
                Signed in as <span className="font-semibold">{team.email}</span>
                {team.isAdmin && <span className="text-muted"> · admin</span>}
              </p>
              {me ? (
                <p className="mt-1 text-[14px] text-ink-2">
                  In the directory as <span className="font-semibold text-ink">{me.name}</span>, {me.title} at {companyById(data, me.companyId)?.name}.{' '}
                  <Link to="/directory" className="font-semibold text-brand hover:underline">Edit</Link>
                </p>
              ) : (
                <LinkYourself />
              )}
              <div className="mt-5 border-t border-line pt-4">
                <ChangePassword />
              </div>
            </div>
          ) : (
            <div>
              <label className="label" htmlFor="me">Signed in as</label>
              <select id="me" className="input" value={data.settings.currentUserId} onChange={(e) => updateSettings({ currentUserId: e.target.value })}>
                {people.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} – {companyById(data, c.companyId)?.name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[13px] text-muted">Switch to see the app the way a sub or architect would: their ball-in-court items change.</p>
            </div>
          )}
        </Panel>

        <Panel title="Company">
          <label className="label" htmlFor="company">Your company name</label>
          <input id="company" className="input" value={data.settings.companyName} onChange={(e) => updateSettings({ companyName: e.target.value })} />
          {team && <p className="mt-1 text-[13px] text-muted">Shared with everyone on the team.</p>}
        </Panel>

        <Panel title="Your data">
          <p className="mb-4 text-[14px] text-ink-2">
            {team
              ? `Your team's data is saved in your shared database: ${data.projects.length} projects, ${data.contacts.length} people and ${recordCount} items. Exporting a backup now and then gives you a copy you control.`
              : `${APP_NAME} currently saves everything in this browser: ${data.projects.length} projects, ${data.contacts.length} people and ${recordCount} items. Export a backup regularly, and use it to move your data to another computer.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              icon={<Download size={16} />}
              onClick={() => {
                downloadText(`${APP_NAME.toLowerCase()}-backup-${todayISO()}.json`, JSON.stringify(data, null, 2), 'application/json');
                setToast('Backup downloaded');
              }}
            >
              Export backup
            </Button>
            <Button icon={busy === 'import' ? <Spinner /> : <Upload size={16} />} disabled={!!busy} onClick={() => file.current?.click()}>
              {team ? 'Import from a backup file' : 'Restore from backup'}
            </Button>
            <input ref={file} type="file" accept="application/json,.json" className="sr-only" onChange={(e) => void onImport(e.target.files?.[0])} aria-label="Backup file" />
          </div>
          {team && <p className="mt-3 text-[13px] text-muted">Importing adds or updates everything in the file. Nothing already in the database is deleted. Use it to bring in work you did in the single-user version.</p>}
          {importError && <p className="mt-2 text-[13px] font-semibold text-danger">{importError}</p>}
          <p className="mt-3 text-[13px] text-muted">Attachments are not included in the backup file.</p>
        </Panel>

        {team ? (
          team.isAdmin && (
            <Panel title="Demo projects">
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">Load the four sample jobs</div>
                    <p className="text-[14px] text-ink-2">Lets your team practice before entering real work. Everyone will see them.</p>
                  </div>
                  <Button icon={busy === 'demo' ? <Spinner /> : <RotateCcw size={15} />} disabled={!!busy} onClick={() => void run('demo', resetDemo, 'Demo projects loaded')}>
                    Load demo projects
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">Remove the sample jobs</div>
                    <p className="text-[14px] text-ink-2">Deletes the four demo projects and their sample people. Your real projects aren't touched.</p>
                  </div>
                  <ConfirmButton label="Remove demo projects" icon={<Trash2 size={15} />} confirmLabel="Yes, remove" prompt="Remove the demo jobs?" onConfirm={() => void run('demo', removeDemo, 'Demo projects removed')} />
                </div>
              </div>
            </Panel>
          )
        ) : (
          <Panel title="Start over">
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">Reload the demo projects</div>
                  <p className="text-[14px] text-ink-2">Replaces everything with the four sample jobs.</p>
                </div>
                <ConfirmButton label="Reset to demo" icon={<RotateCcw size={15} />} confirmLabel="Yes, reset" prompt="Replace all data?" onConfirm={() => void run('demo', resetDemo, 'Demo data restored')} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">Clear everything</div>
                  <p className="text-[14px] text-ink-2">Start with a blank slate for your real projects. Keeps you and your company.</p>
                </div>
                <ConfirmButton
                  label="Clear all data"
                  icon={<Trash2 size={15} />}
                  confirmLabel="Yes, clear"
                  prompt="Delete all projects?"
                  onConfirm={() => {
                    clearAll();
                    setToast('All projects cleared');
                  }}
                />
              </div>
            </div>
          </Panel>
        )}
      </div>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </div>
  );
}
