import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { Camera, CheckSquare, ImagePlus, Search, Trash2, Upload, X } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { useStore, whenCreated } from '../lib/store';
import { PHOTO_PHASES, type PhotoPhase } from '../lib/tools';
import type { Project } from '../lib/types';
import { fmtBytes, plural } from '../lib/format';
import { APP_NAME } from '../config';
import { Button, ConfirmButton, EmptyState, Modal, PageHeader, Panel, Toast, cx } from '../components/ui';
import { AddPhotosDialog } from '../components/photos/AddPhotosDialog';
import { Gallery } from '../components/photos/Gallery';
import { UploadPanel } from '../components/photos/UploadPanel';
import { Viewer } from '../components/photos/Viewer';
import { MoveMenu } from '../components/photos/MoveMenu';
import { downloadFile } from '../components/photos/download';
import { photoKey, sortOutRepeats, type Chosen } from '../components/photos/duplicates';
import { PHASE_INFO, comparePhotos, groupByDay, looksLikePicture, tabFromSlug, tabSlug, toPhoto, type PhaseTab, type Photo, type PhotoGroup } from '../components/photos/model';
import { addPhotos, clearUploads, isActive, setPhotoSink, useUploads, type BatchOptions } from '../components/photos/uploads';
import { NotFound } from './NotFound';

const TABS: PhaseTab[] = ['all', ...PHOTO_PHASES];

/** Project photos in three phases: pre-construction, progress and final. */
export default function PhotosPage() {
  const { project } = useProjectRoute();
  if (!project) return <NotFound />;
  return <PhotosScreen project={project} />;
}

function PhotosScreen({ project }: { project: Project }) {
  const { data, createRecord, updateRecord, deleteRecord, whenSaved, refresh } = useStore();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const uploads = useUploads();

  const [q, setQ] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  /** Files chosen and waiting for the "Add photos" dialog. `keys` is filled in once each file has been looked at. */
  const [pending, setPending] = useState<{ files: File[]; skipped: number; keys: string[] | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [viewIds, setViewIds] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLSpanElement>(null);
  const clearToast = useCallback(() => setToast(''), []);

  /* ---------- the photos ---------- */

  const records = data.records.photos;
  const photos = useMemo(() => (records ?? []).filter((r) => r.projectId === project.id).map(toPhoto).sort(comparePhotos), [records, project.id]);
  const byId = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos]);
  const counts = useMemo(() => {
    const c: Record<PhaseTab, number> = { all: photos.length, 'Pre-construction': 0, Progress: 0, Final: 0 };
    for (const p of photos) c[p.phase]++;
    return c;
  }, [photos]);
  const areas = useMemo(() => [...new Set(photos.map((p) => p.area).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [photos]);
  const storedBytes = useMemo(() => photos.reduce((s, p) => s + p.bytes, 0), [photos]);
  /** Every stored picture in use by a photo, across projects: an upload whose entry was saved after all is spotted by it. */
  const imagesInUse = useMemo(() => new Set((records ?? []).map((r) => toPhoto(r).image?.id).filter((x): x is string => !!x)), [records]);

  const tab = tabFromSlug(params.get('phase'));
  const needle = useDeferredValue(q).trim().toLowerCase();
  const visible = useMemo(() => photos.filter((p) => (tab === 'all' || p.phase === tab) && (!needle || p.haystack.includes(needle))), [photos, tab, needle]);
  const groups = useMemo(() => groupByDay(visible), [visible]);
  const picked = useMemo(() => visible.filter((p) => selected.has(p.id)), [visible, selected]);

  // The tiles are memoised, so what they call must not change from one draw to the next.
  const latest = useRef({ visible, params, location, createRecord, deleteRecord, refresh, imagesInUse });
  latest.current = { visible, params, location, createRecord, deleteRecord, refresh, imagesInUse };

  const search = (change: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(latest.current.params);
    change(next);
    const s = next.toString();
    return s ? `?${s}` : '';
  };

  const setTab = (t: PhaseTab) => {
    setSelected(new Set());
    navigate({ search: search((n) => (tabSlug(t) ? n.set('phase', tabSlug(t)) : n.delete('phase'))) }, { replace: true, state: location.state });
  };

  /* ---------- adding ---------- */

  useEffect(() => {
    // Several refused photos share one reload.
    let reloading: Promise<void> | null = null;
    setPhotoSink({
      create: (projectId, values) => {
        const record = latest.current.createRecord('photos', projectId, values);
        return { record, saved: whenCreated(record) };
      },
      has: (imageId) => latest.current.imagesInUse.has(imageId),
      reload: () =>
        (reloading ??= latest.current.refresh().finally(() => {
          reloading = null;
        })),
    });
  }, []);

  const mine = useMemo(() => uploads.filter((u) => u.projectId === project.id), [uploads, project.id]);
  const elsewhere = uploads.filter((u) => u.projectId !== project.id && isActive(u.status)).length;
  const busy = uploads.some((u) => isActive(u.status));

  // A batch that went in cleanly leaves a short confirmation behind and nothing else.
  useEffect(() => {
    if (!mine.length || !mine.every((u) => u.status === 'done')) return;
    setToast(mine.length === 1 ? 'Photo added' : `${mine.length} photos added`);
    clearUploads(project.id, 'done');
  }, [mine, project.id]);

  /** Files chosen or dropped. With the dialog already open, they join the ones in it. */
  const offer = useCallback((list: File[]) => {
    const files = list.filter(looksLikePicture);
    if (!files.length) {
      if (list.length) setToast(list.length === 1 ? 'That file is not a picture' : 'Those files are not pictures');
      return;
    }
    setPending((cur) => (cur ? { files: [...cur.files, ...files], skipped: cur.skipped + list.length - files.length, keys: null } : { files, skipped: list.length - files.length, keys: null }));
  }, []);

  // Look at each chosen file to spot the ones already on this project.
  useEffect(() => {
    if (!pending || pending.keys) return;
    const files = pending.files;
    let alive = true;
    void Promise.all(files.map(photoKey)).then((keys) => {
      if (alive) setPending((cur) => (cur && cur.files === files ? { ...cur, keys } : cur));
    });
    return () => {
      alive = false;
    };
  }, [pending]);

  const batch = useMemo(() => {
    if (!pending?.keys) return null;
    const already = new Set<string>();
    for (const p of photos) if (p.sourceKey) already.add(p.sourceKey);
    // (A photo that failed is not counted: choosing it again is a fair way to try again, and it replaces the failed one.)
    for (const u of mine) if (u.key && u.status !== 'failed') already.add(u.key);
    return sortOutRepeats(pending.files, pending.keys, already);
  }, [pending, photos, mine]);

  const confirmAdd = (options: BatchOptions, chosen: Chosen[]) => {
    if (!pending || !chosen.length) return;
    addPhotos(chosen, options);
    setPending(null);
    // Show them arriving: move to the phase they are going into unless "All" is showing.
    if (tab !== 'all' && tab !== options.phase) setTab(options.phase);
    window.scrollTo({ top: 0 });
  };

  // Files dragged over the window are always caught, so a stray drop never swaps the app for the picture.
  // Over the gallery they are offered for adding; with the add dialog open they join it; over the viewer
  // or another question they are turned away.
  const dropMode: 'add' | 'join' | 'none' = params.get('open') || leaveTo !== null ? 'none' : pending ? 'join' : 'add';
  const dropModeRef = useRef(dropMode);
  dropModeRef.current = dropMode;
  useEffect(() => {
    if (dropMode !== 'add') setDragging(false);
  }, [dropMode]);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      if (dropModeRef.current === 'add') setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = dropModeRef.current === 'none' ? 'none' : 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (dropModeRef.current !== 'none') offer(Array.from(e.dataTransfer?.files ?? []));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      setDragging(false);
    };
  }, [offer]);

  // Photos keep uploading if you go to another page, but say so before leaving this one.
  // (Closing or reloading the tab is covered by the browser's own "leave site?" question.)
  useEffect(() => {
    if (!busy) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      const to = a.getAttribute('href')!.includes('#') ? url.hash.slice(1) : url.pathname + url.search;
      if (!to.startsWith('/') || to.split('?')[0] === latest.current.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      setLeaveTo(to);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [busy]);

  /* ---------- the viewer ---------- */

  const openId = params.get('open');
  const openPhoto = openId ? byId.get(openId) : undefined;

  // The set being stepped through is fixed when the viewer opens, so editing a photo's phase
  // (or a new upload landing) doesn't reshuffle it under the reader. A link opened cold gets one here.
  if (openPhoto && !viewIds.includes(openPhoto.id)) {
    setViewIds((visible.some((p) => p.id === openPhoto.id) ? visible : photos).map((p) => p.id));
  }
  const sequence = useMemo(() => viewIds.map((id) => byId.get(id)).filter((p): p is Photo => !!p), [viewIds, byId]);
  const at = openPhoto ? sequence.findIndex((p) => p.id === openPhoto.id) : -1;

  const open = useCallback(
    (id: string) => {
      setViewIds(latest.current.visible.map((p) => p.id));
      navigate({ search: search((n) => n.set('open', id)) }, { state: { photosViewer: true } });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigate],
  );
  const go = (id: string) => navigate({ search: search((n) => n.set('open', id)) }, { replace: true, state: location.state });
  const close = () => {
    // Opened from a tile: step back, so the browser's Back button and the Close button do the same thing.
    if ((location.state as { photosViewer?: boolean } | null)?.photosViewer) navigate(-1);
    else navigate({ search: search((n) => n.delete('open')) }, { replace: true });
  };

  // A link to a photo that has since been deleted (or belongs to another project).
  useEffect(() => {
    if (!openId || openPhoto) return;
    setToast('That photo is no longer on this project');
    navigate({ search: search((n) => n.delete('open')) }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, openPhoto]);

  // When the viewer closes, put the keyboard back on the tile of the photo that was showing.
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    if (openId) {
      lastOpen.current = openId;
      return;
    }
    const id = lastOpen.current;
    lastOpen.current = null;
    if (!id) return;
    setViewIds([]);
    const frame = requestAnimationFrame(() => {
      const tile = document.querySelector<HTMLElement>(`[data-photo-tile="${CSS.escape(id)}"]`);
      (tile ?? addButton.current?.querySelector<HTMLElement>('button'))?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [openId]);

  const download = useCallback(async (photo: Photo) => {
    if (!photo.image || !(await downloadFile(photo.image))) setToast('That picture could not be downloaded');
  }, []);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setToast('Link copied');
    } catch {
      setToast('Copy the link from the address bar');
    }
  };

  // Deleting the photo on show: step off it first, then delete it once the address has moved on.
  // (The other way round, the viewer would be left pointing at a photo that is gone.)
  const doomed = useRef<string | null>(null);
  const removeOpen = (photo: Photo) => {
    const target = sequence[at + 1] ?? sequence[at - 1];
    doomed.current = photo.id;
    setToast('Photo deleted');
    if (target) go(target.id);
    else close();
  };
  useEffect(() => {
    const id = doomed.current;
    if (!id || openId === id) return;
    doomed.current = null;
    deleteRecord('photos', id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);
  useEffect(
    () => () => {
      if (doomed.current) latest.current.deleteRecord('photos', doomed.current);
    },
    [],
  );

  /* ---------- selecting several ---------- */

  const anchor = useRef<string | null>(null);
  const toggle = useCallback((id: string, range: boolean) => {
    const from = anchor.current;
    anchor.current = id;
    setSelected((cur) => {
      const next = new Set(cur);
      const list = latest.current.visible;
      const a = range && from ? list.findIndex((p) => p.id === from) : -1;
      const b = a >= 0 ? list.findIndex((p) => p.id === id) : -1;
      if (a >= 0 && b >= 0 && a !== b) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(list[i]!.id);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const toggleDay = useCallback((g: PhotoGroup) => {
    setSelected((cur) => {
      const next = new Set(cur);
      const all = g.photos.every((p) => next.has(p.id));
      for (const p of g.photos) {
        if (all) next.delete(p.id);
        else next.add(p.id);
      }
      return next;
    });
  }, []);
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
    anchor.current = null;
  };
  const moveSelected = (phase: PhotoPhase) => {
    const moving = picked.filter((p) => p.phase !== phase);
    if (!moving.length) {
      setToast(picked.length === 1 ? `That photo is already in ${phase}` : `Those photos are already in ${phase}`);
      return;
    }
    for (const p of moving) updateRecord('photos', p.id, { phase });
    const stayed = picked.length - moving.length;
    setToast(`${plural(moving.length, 'photo')} moved to ${phase}${stayed ? ` (${stayed} ${stayed === 1 ? 'was' : 'were'} already there)` : ''}`);
    stopSelecting();
  };
  const deleteSelected = () => {
    for (const p of picked) deleteRecord('photos', p.id);
    setToast(`${plural(picked.length, 'photo')} deleted`);
    stopSelecting();
  };

  // Esc leaves select mode (unless a dialog is open, which takes the key itself).
  const dialogOpen = !!pending || leaveTo !== null;
  useEffect(() => {
    if (!selecting || dialogOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.target instanceof HTMLInputElement) return;
      setSelecting(false);
      setSelected(new Set());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting, dialogOpen]);

  /* ---------- drawing ---------- */

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : step ? (TABS.indexOf(tab) + step + TABS.length) % TABS.length : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(TABS[to]!);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };

  const choose = () => fileInput.current?.click();
  const addAction = (
    <Button variant="primary" icon={<ImagePlus size={17} />} onClick={choose}>
      Add photos
    </Button>
  );

  return (
    <div>
      <PageHeader
        eyebrow={`${project.number} · ${project.name}`}
        icon={<Camera size={28} />}
        title="Photos"
        meta={
          photos.length > 0 ? (
            <>
              <span>
                <span className="font-semibold tnum">{photos.length}</span> {photos.length === 1 ? 'photo' : 'photos'}
              </span>
              <span className="tnum">{fmtBytes(storedBytes)} stored</span>
            </>
          ) : (
            <span>Pre-construction, progress and final photos of the job.</span>
          )
        }
        actions={
          <>
            {photos.length > 0 && (
              <Button icon={<CheckSquare size={16} />} onClick={() => (selecting ? stopSelecting() : setSelecting(true))} aria-pressed={selecting} className={cx(selecting && '!border-brand !bg-brand-soft !text-brand')}>
                Select
              </Button>
            )}
            <span ref={addButton} className="contents">
              {addAction}
            </span>
          </>
        }
      />
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose photos to add"
        onChange={(e) => {
          offer(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />

      <UploadPanel items={mine} projectId={project.id} elsewhere={elsewhere} />

      <Panel bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 border-b border-line px-3 py-3 sm:px-4">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Photo phase" onKeyDown={onTabKey}>
            {TABS.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                id={`photos-tab-${tabSlug(t) || 'all'}`}
                aria-selected={tab === t}
                aria-controls="photos-panel"
                tabIndex={tab === t ? 0 : -1}
                onClick={() => setTab(t)}
                className={cx(
                  'focus-ring inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13.5px] font-semibold whitespace-nowrap',
                  tab === t ? 'border-brand-fill bg-brand-fill text-white' : 'border-line-strong text-ink-2 hover:text-ink',
                )}
              >
                {t === 'all' ? 'All' : t}
                <span className={cx('tnum', tab === t ? 'text-white/80' : 'text-muted')}>{counts[t]}</span>
              </button>
            ))}
          </div>
          {photos.length > 0 && (
            <div className="relative ml-auto w-full sm:w-72">
              <Search size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
              <input type="search" className="input input-sm pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden" placeholder="Search caption, area or notes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search photos" />
              {q && (
                <button type="button" className="focus-ring absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-muted hover:text-ink" onClick={() => setQ('')} aria-label="Clear search">
                  <X size={15} />
                </button>
              )}
            </div>
          )}
        </div>

        {selecting && (
          <div className="sticky top-[calc(56px+env(safe-area-inset-top,0px))] z-20 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-brand-soft px-3 py-2.5 sm:px-4" role="toolbar" aria-label="Selected photos">
            <span className="text-[14.5px] font-semibold tnum" role="status">
              {picked.length} selected
            </span>
            <button
              type="button"
              className="focus-ring rounded text-[13.5px] font-semibold text-brand hover:underline"
              onClick={() => setSelected(picked.length === visible.length ? new Set() : new Set(visible.map((p) => p.id)))}
            >
              {picked.length === visible.length && visible.length > 0 ? 'Clear' : `Select all ${visible.length}`}
            </button>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <MoveMenu disabled={!picked.length} already={(phase) => picked.every((p) => p.phase === phase)} onMove={moveSelected} />
              {picked.length ? (
                <ConfirmButton size="sm" label="Delete" icon={<Trash2 size={15} />} prompt={`Delete ${plural(picked.length, 'photo')}?`} onConfirm={deleteSelected} />
              ) : (
                <Button size="sm" variant="danger" icon={<Trash2 size={15} />} disabled>
                  Delete
                </Button>
              )}
              <Button size="sm" onClick={stopSelecting}>
                Done
              </Button>
            </div>
          </div>
        )}

        <div id="photos-panel" role="tabpanel" aria-labelledby={`photos-tab-${tabSlug(tab) || 'all'}`}>
          {visible.length > 0 ? (
            <div className="p-3 sm:p-4">
              <Gallery groups={groups} selecting={selecting} selected={selected} onOpen={open} onToggle={toggle} onToggleDay={toggleDay} onDownload={download} />
            </div>
          ) : needle && counts[tab] > 0 ? (
            <EmptyState icon={<Search size={22} />} title="No photos match that search" action={<Button onClick={() => setQ('')}>Clear search</Button>}>
              Nothing in {tab === 'all' ? 'this project' : `${tab.toLowerCase()} photos`} has “{q.trim()}” in its caption, area or notes.
            </EmptyState>
          ) : tab === 'all' ? (
            <EmptyState icon={<Camera size={22} />} title="No photos yet" action={addAction}>
              Add photos from your phone or computer, or drag them onto this page. Each one goes into one of three phases:
              <ul className="mt-3 flex flex-col gap-1.5 text-left">
                {PHOTO_PHASES.map((p) => (
                  <li key={p}>
                    <span className="font-semibold text-ink">{p}.</span> {PHASE_INFO[p].what}.
                  </li>
                ))}
              </ul>
            </EmptyState>
          ) : (
            <EmptyState icon={<Camera size={22} />} title={PHASE_INFO[tab].emptyTitle} action={addAction}>
              {PHASE_INFO[tab].empty}
            </EmptyState>
          )}
        </div>
      </Panel>

      {pending && (
        <AddPhotosDialog
          files={pending.files}
          batch={batch}
          skipped={pending.skipped}
          projectId={project.id}
          defaultPhase={tab === 'all' ? 'Progress' : tab}
          areas={areas}
          onCancel={() => setPending(null)}
          onConfirm={confirmAdd}
        />
      )}

      {openPhoto && at >= 0 && (
        <Viewer
          photo={openPhoto}
          position={at + 1}
          total={sequence.length}
          prev={sequence[at - 1]}
          next={sequence[at + 1]}
          data={data}
          areas={areas}
          onGo={go}
          onClose={close}
          onSave={(id, patch) => {
            updateRecord('photos', id, patch);
            return whenSaved();
          }}
          onDelete={removeOpen}
          onDownload={download}
          onCopyLink={copyLink}
        />
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[45] grid place-items-center bg-brand/15 p-4 backdrop-blur-[1px]" aria-hidden>
          <div className="flex max-w-sm flex-col items-center gap-2 rounded-xl border-2 border-dashed border-brand bg-surface px-8 py-7 text-center shadow-2xl">
            <span className="grid size-12 place-items-center rounded-full bg-brand-soft text-brand">
              <Upload size={22} />
            </span>
            <div className="font-display text-[20px] font-bold">Drop photos to add them</div>
            <div className="text-[14px] text-ink-2">They go to {project.name}. You choose the phase next.</div>
          </div>
        </div>
      )}

      <Modal
        open={leaveTo !== null}
        onClose={() => setLeaveTo(null)}
        title="Photos are still uploading"
        footer={
          <>
            <Button
              onClick={() => {
                const to = leaveTo;
                setLeaveTo(null);
                if (to) navigate(to);
              }}
            >
              Leave this page
            </Button>
            <Button variant="primary" onClick={() => setLeaveTo(null)}>
              Stay on Photos
            </Button>
          </>
        }
      >
        <p className="text-[15px] text-ink-2">
          {uploads.filter((u) => u.status === 'done' || u.status === 'saving').length} of {uploads.length} photos are in so far. If you leave this page, the rest keep uploading as long as {APP_NAME} stays open in this tab, but you will not see it here if one fails.
        </p>
        <p className="mt-2 text-[15px] text-ink-2">Closing or reloading the tab stops them.</p>
      </Modal>

      {toast && <Toast message={toast} onDone={clearToast} />}
    </div>
  );
}
