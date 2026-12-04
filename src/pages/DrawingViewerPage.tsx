import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ChevronLeft, ChevronRight, FileUp, LoaderCircle, Pencil, Trash2, Upload } from 'lucide-react';
import type { Project, ToolRecord } from '../lib/types';
import { useProjectRoute } from '../lib/hooks';
import { useStore } from '../lib/store';
import { getTool } from '../lib/tools';
import { fmtDate } from '../lib/format';
import { ActivityFeed } from '../components/Activity';
import { StatusBadge } from '../components/values';
import { Button, ConfirmButton, KeyValue, PageHeader, Panel, cx } from '../components/ui';
import SheetViewer from '../components/drawings/SheetViewer';
import { drawingsInOrder, sheetFileOf, sheetPageOf } from '../components/drawings/sheetFile';
import { useSheetPicker } from '../components/drawings/useSheetPicker';
import { NotFound } from './NotFound';

/** A drawing: the sheet viewer when it has a PDF, otherwise its details and a place to add one. */
export default function DrawingViewerPage() {
  const { project, record } = useProjectRoute();
  if (!project || !record) return <NotFound />;
  const file = sheetFileOf(record);
  if (!file) return <NoSheet project={project} record={record} />;
  return <SheetViewer project={project} record={record} file={file} pageNumber={sheetPageOf(record)} />;
}

const stepButton = 'focus-ring inline-grid size-10 place-items-center rounded-md border border-line-strong bg-surface text-ink hover:bg-surface-2';

function NoSheet({ project, record }: { project: Project; record: ToolRecord }) {
  const { data, addComment, deleteRecord } = useStore();
  const navigate = useNavigate();
  const drawings = getTool('drawings')!;
  const picker = useSheetPicker(record);
  const { take } = picker;
  const [over, setOver] = useState(false);

  // A file dropped anywhere on the page counts, so a near miss doesn't open the PDF in place of the app.
  useEffect(() => {
    let depth = 0;
    const withFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth++;
      setOver(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const onOver = (e: DragEvent) => {
      if (!withFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!withFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      if (!document.querySelector('[aria-modal="true"]')) take(e.dataTransfer?.files);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [take]);

  const order = drawingsInOrder(data, project.id);
  const index = order.findIndex((r) => r.id === record.id);
  const prev = index > 0 ? order[index - 1] : undefined;
  const next = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const name = (r: ToolRecord) => `${String(r.sheetNumber ?? '')} ${String(r.title ?? '')}`.trim();
  const sheetNumber = String(record.sheetNumber ?? '');
  const text = (v: unknown) => (v === '' || v == null ? '' : String(v));

  return (
    <div>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-1.5">
            <Link to={`/p/${project.id}`} className="hover:text-ink hover:underline">
              {project.number}
            </Link>
            <span>/</span>
            <Link to={`/p/${project.id}/drawings`} className="hover:text-ink hover:underline">
              Drawings
            </Link>
            <span>/</span>
            <span className="font-semibold text-ink-2">{sheetNumber}</span>
          </span>
        }
        title={
          <>
            <span className="tnum">{sheetNumber}</span>
            {String(record.title ?? '').trim().toLowerCase() !== sheetNumber.trim().toLowerCase() && <span className="text-ink-2"> {String(record.title ?? '')}</span>}
          </>
        }
        meta={
          <>
            <StatusBadge tool={drawings} value={record.status} />
            <span>Rev {text(record.revision) || '—'}</span>
            {!!record.setName && <span>{String(record.setName)}</span>}
            {!!record.issueDate && <span>Issued {fmtDate(record.issueDate)}</span>}
          </>
        }
        actions={
          <>
            <span className="inline-flex items-center gap-1" role="group" aria-label="Sheets in this project">
              {prev ? (
                <Link to={`/p/${project.id}/drawings/${prev.id}`} className={stepButton} aria-label={`Previous sheet: ${name(prev)}`} title={`Previous sheet: ${name(prev)}`}>
                  <ChevronLeft size={19} />
                </Link>
              ) : (
                <span className={cx(stepButton, 'pointer-events-none opacity-40')} aria-hidden>
                  <ChevronLeft size={19} />
                </span>
              )}
              {next ? (
                <Link to={`/p/${project.id}/drawings/${next.id}`} className={stepButton} aria-label={`Next sheet: ${name(next)}`} title={`Next sheet: ${name(next)}`}>
                  <ChevronRight size={19} />
                </Link>
              ) : (
                <span className={cx(stepButton, 'pointer-events-none opacity-40')} aria-hidden>
                  <ChevronRight size={19} />
                </span>
              )}
            </span>
            <ConfirmButton
              label="Delete drawing"
              icon={<Trash2 size={16} />}
              prompt="Delete this drawing?"
              onConfirm={() => {
                navigate(`/p/${project.id}/drawings`, { replace: true });
                deleteRecord('drawings', record.id);
              }}
            />
            <Button variant="primary" icon={<Pencil size={16} />} to={`/p/${project.id}/drawings/${record.id}/edit`}>
              Edit details
            </Button>
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Panel>
            <div
              className={cx('flex flex-col items-center rounded-lg border-2 border-dashed px-5 py-10 text-center transition-colors sm:py-14', over ? 'border-brand bg-brand-soft' : 'border-line-strong bg-surface-2')}
              data-drop-zone
            >
              <div className="mb-3 grid size-14 place-items-center rounded-full bg-brand-soft text-brand">
                <FileUp size={26} />
              </div>
              <div className="font-display text-[22px] font-bold">{over ? 'Drop the file to add it' : 'No PDF for this sheet yet'}</div>
              <p className="mt-1 max-w-md text-[14.5px] text-ink-2">Drop the sheet's PDF here, or choose it from your computer. A PNG or JPEG picture of the sheet works too. A file can be 50 MB at most.</p>
              <div className="mt-4">
                <Button variant="primary" icon={<Upload size={16} />} onClick={picker.choose} disabled={!!picker.busy}>
                  Choose a file
                </Button>
              </div>
              {picker.busy && (
                <p className="mt-3 flex items-center gap-2 text-[14px] font-semibold text-ink-2" role="status">
                  <LoaderCircle size={16} className="animate-spin" /> {picker.busy}
                </p>
              )}
              <p className="mt-5 max-w-md text-[13.5px] text-muted">
                Have the whole set in one PDF?{' '}
                <Link to={`/p/${project.id}/drawings`} className="font-semibold text-brand hover:underline">
                  Go to the drawing log
                </Link>{' '}
                and choose Upload drawings to add every sheet at once.
              </p>
            </div>
          </Panel>
          <ActivityFeed data={data} comments={record.comments} onAdd={(t) => addComment('drawings', record.id, t)} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Panel title="Details">
            <KeyValue
              items={[
                { label: 'Sheet number', value: sheetNumber },
                { label: 'Sheet title', value: text(record.title) },
                { label: 'Discipline', value: text(record.discipline) },
                { label: 'Revision', value: text(record.revision) },
                { label: 'Status', value: <StatusBadge tool={drawings} value={record.status} /> },
                { label: 'Drawing set', value: text(record.setName) },
                { label: 'Issue date', value: record.issueDate ? fmtDate(record.issueDate) : '' },
                { label: 'Notes', value: record.notes ? <span className="whitespace-pre-wrap">{String(record.notes)}</span> : '' },
              ]}
            />
          </Panel>
        </div>
      </div>
      {picker.ui}
    </div>
  );
}
