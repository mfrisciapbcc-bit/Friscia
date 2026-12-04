import { AlertTriangle, LoaderCircle, RotateCw, X } from 'lucide-react';
import { plural } from '../../lib/format';
import { TEAM_MODE } from '../../lib/backend';
import { Button, ProgressBar, cx } from '../ui';
import { clearUploads, isActive, retryUploads, type UploadItem } from './uploads';

/**
 * Progress for the photos being added to this project: how many are in, what
 * is going up now, and any that failed, each with its own "Try again".
 * A failure never holds up the rest of the batch.
 */
export function UploadPanel({ items, projectId, elsewhere }: { items: UploadItem[]; projectId: string; elsewhere: number }) {
  const total = items.length;
  // A photo counts as added once it is on screen; `saving` ones are only waiting on the team database (or this browser's storage).
  const done = items.filter((i) => i.status === 'done' || i.status === 'saving').length;
  const finishing = items.some((i) => i.status === 'saving');
  const failed = items.filter((i) => i.status === 'failed');
  const retryable = failed.filter((i) => i.retryable).length;
  const going = items.filter((i) => i.status === 'preparing' || i.status === 'uploading');
  const waiting = items.filter((i) => i.status === 'waiting').length;
  const busy = items.some((i) => isActive(i.status));

  if (!total && !elsewhere) return null;

  /** Drops failed photos from the list. Once none are left and nothing is going, the batch is over: clear it quietly. */
  const leaveOut = (id?: string) => {
    clearUploads(projectId, 'failed', id);
    if (!busy && (!id || failed.length === 1)) clearUploads(projectId, 'done');
  };

  const credit = items.reduce((s, i) => s + (i.status === 'done' || i.status === 'failed' ? 1 : i.status === 'saving' ? 0.92 : i.status === 'uploading' ? 0.65 : i.status === 'preparing' ? 0.3 : 0), 0);
  const now = going[0] ? (going.length > 1 ? `${going[0].name} and ${going.length - 1} more` : going[0].name) : busy && finishing && !waiting ? (TEAM_MODE ? 'Saving to the team database' : 'Saving in this browser') : '';

  return (
    <section aria-label="Photos being added" className={cx('mb-4 rounded-lg border bg-surface px-4 py-3.5', failed.length && !busy ? 'border-danger/50' : 'border-line')}>
      {total > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {busy ? <LoaderCircle size={18} className="shrink-0 animate-spin text-brand" aria-hidden /> : <AlertTriangle size={18} className="shrink-0 text-danger" aria-hidden />}
              <div className="min-w-0" role="status" aria-live="polite">
                <div className="text-[15px] font-semibold leading-snug">
                  {busy ? `Adding ${plural(total, 'photo')}` : failed.length === 1 ? '1 photo could not be added' : `${failed.length} photos could not be added`}
                </div>
                <div className="text-[13px] leading-snug text-ink-2">
                  <span className="tnum" data-upload-count>
                    {done} of {total} added
                  </span>
                  {busy && failed.length > 0 && <span className="font-semibold text-danger"> · {failed.length} failed</span>}
                  {now && <span className="text-muted"> · {now}</span>}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {retryable > 1 && (
                <Button size="sm" icon={<RotateCw size={14} />} onClick={() => retryUploads(projectId)}>
                  Try all again
                </Button>
              )}
              {busy && waiting > 0 && (
                <Button size="sm" variant="ghost" onClick={() => clearUploads(projectId, 'waiting')}>
                  Stop the rest
                </Button>
              )}
              {!busy && failed.length > 0 && (
                <Button size="sm" variant="ghost" onClick={() => leaveOut()}>
                  Leave {failed.length === 1 ? 'it' : 'them'} out
                </Button>
              )}
            </div>
          </div>
          {busy && <ProgressBar className="mt-3" value={(credit / total) * 100} />}

          {failed.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1.5 border-t border-line pt-3">
              {failed.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md bg-danger-soft px-3 py-2">
                  <div className="min-w-0 flex-1 basis-48">
                    <div className="truncate text-[14px] font-semibold">{f.name}</div>
                    <div className="text-[13px] text-danger">{f.error}</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {f.retryable && (
                      <Button size="sm" icon={<RotateCw size={14} />} onClick={() => retryUploads(projectId, f.id)} aria-label={`Try ${f.name} again`}>
                        Try again
                      </Button>
                    )}
                    <button type="button" className="focus-ring rounded-md p-1.5 text-ink-2 hover:bg-surface hover:text-ink" onClick={() => leaveOut(f.id)} aria-label={`Leave out ${f.name}`} title="Leave this one out">
                      <X size={16} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {elsewhere > 0 && <p className={cx('text-[13px] text-ink-2', total > 0 && 'mt-3 border-t border-line pt-3')}>{plural(elsewhere, 'photo')} still uploading to another project. They will keep going while this tab stays open.</p>}
    </section>
  );
}
