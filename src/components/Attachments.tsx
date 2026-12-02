import { useEffect, useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Paperclip, Trash2, Upload } from 'lucide-react';
import type { AttachmentRef } from '../lib/types';
import { deleteFile, getFile, putFile } from '../lib/attachments';
import { fmtBytes, fmtDate } from '../lib/format';
import { TEAM_MODE } from '../lib/backend';
import { Panel, cx } from './ui';

function Thumb({ att }: { att: AttachmentRef }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let u: string | undefined;
    let alive = true;
    if (att.type.startsWith('image/')) {
      getFile(att.id)
        .then((b) => {
          if (b && alive) {
            u = URL.createObjectURL(b);
            setUrl(u);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [att.id, att.type]);
  if (url) return <img src={url} alt="" className="size-11 shrink-0 rounded object-cover" />;
  return (
    <span className="grid size-11 shrink-0 place-items-center rounded bg-brand-soft text-brand">
      {att.type.startsWith('image/') ? <ImageIcon size={18} /> : <FileText size={18} />}
    </span>
  );
}

export function Attachments({ items, onChange }: { items: AttachmentRef[]; onChange: (next: AttachmentRef[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState('');
  const [confirmId, setConfirmId] = useState<string>();

  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError('');
    try {
      const added: AttachmentRef[] = [];
      for (const f of Array.from(files)) {
        if (f.size > 50 * 1024 * 1024) {
          setError(`${f.name} is over 50 MB and was skipped.`);
          continue;
        }
        added.push(await putFile(f));
      }
      onChange([...items, ...added]);
    } catch {
      setError(TEAM_MODE ? 'Upload failed. Check your connection and try again.' : 'Files could not be stored in this browser.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const open = async (att: AttachmentRef) => {
    const blob = await getFile(att.id).catch(() => undefined);
    if (!blob) {
      setError(TEAM_MODE ? `${att.name} couldn't be opened. It may have been removed.` : `${att.name} is not available in this browser.`);
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    if (!att.type.startsWith('image/') && att.type !== 'application/pdf') a.download = att.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  return (
    <Panel title={`Attachments${items.length ? ` (${items.length})` : ''}`} bodyClass="p-3">
      {items.length > 0 && (
        <ul className="mb-3 flex flex-col gap-1">
          {items.map((a) => (
            <li key={a.id} className="flex items-center gap-3 rounded-md px-1.5 py-1.5 hover:bg-surface-2">
              <Thumb att={a} />
              <button type="button" className="focus-ring min-w-0 flex-1 text-left" onClick={() => void open(a)}>
                <span className="block truncate font-medium text-brand hover:underline">{a.name}</span>
                <span className="block text-[12.5px] text-muted">
                  {fmtBytes(a.size)} · {fmtDate(a.addedAt.slice(0, 10))}
                </span>
              </button>
              {confirmId === a.id ? (
                <span className="flex items-center gap-1">
                  <button
                    type="button"
                    className="focus-ring rounded px-2 py-1 text-[13px] font-semibold text-danger hover:bg-danger-soft"
                    onClick={() => {
                      void deleteFile(a.id);
                      onChange(items.filter((x) => x.id !== a.id));
                      setConfirmId(undefined);
                    }}
                  >
                    Remove
                  </button>
                  <button type="button" className="focus-ring rounded px-2 py-1 text-[13px] text-muted hover:bg-surface-2" onClick={() => setConfirmId(undefined)}>
                    Keep
                  </button>
                </span>
              ) : (
                <button type="button" className="focus-ring rounded p-1.5 text-muted hover:bg-danger-soft hover:text-danger" onClick={() => setConfirmId(a.id)} aria-label={`Remove ${a.name}`}>
                  <Trash2 size={15} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void add(e.dataTransfer.files);
        }}
        className={cx(
          'flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed px-4 py-5 text-center text-[14px]',
          drag ? 'border-brand bg-brand-soft' : 'border-line-strong hover:border-brand',
        )}
      >
        {busy ? <Paperclip size={20} className="animate-pulse text-brand" /> : <Upload size={20} className="text-brand" />}
        <span className="font-semibold">{busy ? 'Saving…' : 'Drop files or click to attach'}</span>
        <span className="text-[12.5px] text-muted">Drawings, photos, PDFs, sketches.{TEAM_MODE ? ' Shared with your team.' : ' Stored in this browser.'}</span>
        <input ref={input} type="file" multiple className="sr-only" onChange={(e) => void add(e.target.files)} />
      </label>
      {error && <p className="mt-2 text-[13px] font-semibold text-danger">{error}</p>}
    </Panel>
  );
}
