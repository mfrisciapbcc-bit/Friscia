import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Upload } from 'lucide-react';
import { PHOTO_PHASES, type PhotoPhase } from '../../lib/tools';
import { fmtBytes, plural, todayISO } from '../../lib/format';
import { Button, Modal, cx } from '../ui';
import { PHASE_INFO } from './model';
import type { BatchOptions } from './uploads';

interface Props {
  files: File[];
  /** Files left out because they are not pictures. */
  skipped: number;
  projectId: string;
  defaultPhase: PhotoPhase;
  /** Areas already used on this project, offered as suggestions. */
  areas: string[];
  onCancel: () => void;
  onConfirm: (options: BatchOptions) => void;
}

/** The one question asked before a batch goes up: which phase, and optionally where and what. */
export function AddPhotosDialog({ files, skipped, projectId, defaultPhase, areas, onCancel, onConfirm }: Props) {
  const [phase, setPhase] = useState<PhotoPhase>(defaultPhase);
  const [area, setArea] = useState('');
  const [caption, setCaption] = useState('');
  const [dateMode, setDateMode] = useState<'each' | 'one'>('each');
  const [date, setDate] = useState(todayISO());
  const form = useRef<HTMLFormElement>(null);

  // Start on the phase choice, not on the close button.
  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>('input[name="photo-phase"]:checked')?.focus();
  }, []);

  const n = files.length;
  const bytes = files.reduce((s, f) => s + f.size, 0);
  const oneDateMissing = dateMode === 'one' && !date;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (oneDateMissing) return;
    onConfirm({ projectId, phase, area: area.trim(), caption: caption.trim(), date: dateMode === 'one' ? date : null });
  };

  return (
    <Modal
      open
      onClose={onCancel}
      title={`Add ${plural(n, 'photo')}`}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" form="add-photos-form" variant="primary" icon={<Upload size={16} />} disabled={oneDateMissing}>
            Add {plural(n, 'photo')}
          </Button>
        </>
      }
    >
      <form id="add-photos-form" ref={form} onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <p className="text-[14px] text-ink-2">
          {plural(n, 'photo')} chosen ({fmtBytes(bytes)}). They are shrunk before they are stored, so they take far less room than this.
          {skipped > 0 && <span className="font-semibold text-ink"> {skipped === 1 ? '1 file was left out because it is not a picture.' : `${skipped} files were left out because they are not pictures.`}</span>}
        </p>

        <fieldset>
          <legend className="label">Phase</legend>
          <div className="flex flex-col gap-1.5">
            {PHOTO_PHASES.map((p) => (
              <label
                key={p}
                className={cx(
                  'flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand',
                  phase === p ? 'border-brand bg-brand-soft' : 'border-line-strong hover:bg-surface-2',
                )}
              >
                <input type="radio" name="photo-phase" value={p} checked={phase === p} onChange={() => setPhase(p)} className="mt-[3px] size-4 shrink-0 accent-[var(--color-brand)]" />
                <span className="min-w-0">
                  <span className="block text-[14.5px] font-semibold leading-snug">{p}</span>
                  <span className="block text-[13px] leading-snug text-ink-2">{PHASE_INFO[p].what}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="batch-area">
              Location / area
            </label>
            <input id="batch-area" className="input" value={area} onChange={(e) => setArea(e.target.value)} placeholder="Roof, Room 104" list="batch-area-options" autoComplete="off" />
            <datalist id="batch-area-options">
              {areas.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="label" htmlFor="batch-caption">
              Caption
            </label>
            <input id="batch-caption" className="input" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Underslab plumbing" autoComplete="off" />
          </div>
          <p className="-mt-1.5 text-[12.5px] text-muted sm:col-span-2">Optional. {n === 1 ? 'You can also add these later.' : `Both go on all ${n} photos; you can change any photo afterwards.`}</p>
        </div>

        <fieldset>
          <legend className="label">Date taken</legend>
          <div className="flex flex-col gap-2 text-[14.5px]">
            <label className="flex cursor-pointer items-start gap-2.5">
              <input type="radio" name="photo-date-mode" checked={dateMode === 'each'} onChange={() => setDateMode('each')} className="mt-[3px] size-4 shrink-0 accent-[var(--color-brand)]" />
              <span>
                <span className="block font-medium">{n === 1 ? "Use the photo's own date" : "Use each photo's own date"}</span>
                <span className="block text-[13px] text-ink-2">The day the camera recorded. Pictures with no date inside use the day the file was saved.</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input type="radio" name="photo-date-mode" checked={dateMode === 'one'} onChange={() => setDateMode('one')} className="mt-[3px] size-4 shrink-0 accent-[var(--color-brand)]" />
              <span className="font-medium">{n === 1 ? 'Set the date myself' : 'Use one date for all of them'}</span>
            </label>
            {dateMode === 'one' && (
              <div className="pl-[26px]">
                <input type="date" className="input sm:w-56" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date for all photos" aria-invalid={oneDateMissing} />
                {oneDateMissing && <p className="mt-1 text-[13px] font-semibold text-danger">Choose a date, or use each photo's own date.</p>}
              </div>
            )}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
