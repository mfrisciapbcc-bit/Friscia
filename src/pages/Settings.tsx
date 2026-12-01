import { useRef, useState } from 'react';
import { Download, RotateCcw, Settings as SettingsIcon, Trash2, Upload } from 'lucide-react';
import { companyById, useStore, validateImport } from '../lib/store';
import { downloadText } from '../lib/csv';
import { todayISO } from '../lib/format';
import { APP_NAME } from '../config';
import { Button, ConfirmButton, PageHeader, Panel, Toast } from '../components/ui';

export function Settings() {
  const { data, updateSettings, replaceAll, resetDemo, clearAll } = useStore();
  const file = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState('');
  const [importError, setImportError] = useState('');
  const people = [...data.contacts].sort((a, b) => a.name.localeCompare(b.name));
  const recordCount = Object.values(data.records).reduce((s, l) => s + l.length, 0);

  const onImport = async (f: File | undefined) => {
    if (!f) return;
    setImportError('');
    try {
      const parsed = validateImport(JSON.parse(await f.text()));
      replaceAll(parsed);
      setToast(`Restored ${parsed.projects.length} projects from ${f.name}`);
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
        <Panel title="You">
          <div className="grid gap-4 sm:grid-cols-2">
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
            <div>
              <label className="label" htmlFor="company">Your company</label>
              <input id="company" className="input" value={data.settings.companyName} onChange={(e) => updateSettings({ companyName: e.target.value })} />
            </div>
          </div>
        </Panel>

        <Panel title="Your data">
          <p className="mb-4 text-[14px] text-ink-2">
            {APP_NAME} currently saves everything in this browser: {data.projects.length} projects, {data.contacts.length} people and {recordCount} items. Export a backup regularly, and use it to move your data to another computer.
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
            <Button icon={<Upload size={16} />} onClick={() => file.current?.click()}>
              Restore from backup
            </Button>
            <input ref={file} type="file" accept="application/json,.json" className="sr-only" onChange={(e) => void onImport(e.target.files?.[0])} aria-label="Backup file" />
          </div>
          {importError && <p className="mt-2 text-[13px] font-semibold text-danger">{importError}</p>}
          <p className="mt-3 text-[13px] text-muted">Attachments stay in this browser and are not included in the backup file.</p>
        </Panel>

        <Panel title="Start over">
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">Reload the demo projects</div>
                <p className="text-[14px] text-ink-2">Replaces everything with the four sample jobs.</p>
              </div>
              <ConfirmButton
                label="Reset to demo"
                icon={<RotateCcw size={15} />}
                confirmLabel="Yes, reset"
                prompt="Replace all data?"
                onConfirm={() => {
                  resetDemo();
                  setToast('Demo data restored');
                }}
              />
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
      </div>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </div>
  );
}
