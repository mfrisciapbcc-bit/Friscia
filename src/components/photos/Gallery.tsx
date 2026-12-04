import { memo } from 'react';
import { Check, Download, FileImage, ImageOff } from 'lucide-react';
import { fmtDate, plural } from '../../lib/format';
import { cx } from '../ui';
import { dayLabel, fileExtension, type Photo, type PhotoGroup } from './model';
import { useFileUrl } from './useFileUrl';

interface TileProps {
  photo: Photo;
  selecting: boolean;
  selected: boolean;
  onOpen: (id: string) => void;
  onToggle: (id: string, range: boolean) => void;
  onDownload: (photo: Photo) => void;
}

function describe(photo: Photo): string {
  return [photo.caption || `${photo.phase} photo`, photo.area, photo.takenOn ? fmtDate(photo.takenOn) : ''].filter(Boolean).join(', ');
}

/**
 * One photo in the grid. Memoised: with hundreds on screen, adding or
 * selecting a photo must only redraw the tiles that actually changed.
 */
const PhotoTile = memo(function PhotoTile({ photo, selecting, selected, onOpen, onToggle, onDownload }: TileProps) {
  const thumb = useFileUrl(photo.thumb?.id, true);
  const noPreview = !photo.thumb || thumb.failed;
  const what = describe(photo);

  return (
    <li className="relative min-w-0">
      <button
        type="button"
        data-photo-tile={photo.id}
        aria-label={selecting ? `Select photo: ${what}` : `Open photo: ${what}`}
        aria-pressed={selecting ? selected : undefined}
        onClick={(e) => (selecting ? onToggle(photo.id, e.shiftKey) : onOpen(photo.id))}
        className="focus-ring group block w-full rounded-md text-left"
      >
        <span
          ref={thumb.ref}
          className={cx(
            'relative block aspect-square overflow-hidden rounded-md bg-surface-2',
            selected ? 'outline outline-[3px] -outline-offset-[3px] outline-brand' : 'outline outline-1 -outline-offset-1 outline-line',
          )}
        >
          {noPreview ? (
            <span className="absolute inset-0 flex flex-col justify-end p-2 leading-tight">
              {!selecting && (photo.thumb ? <ImageOff size={20} className="absolute top-2 left-2 text-muted" aria-hidden /> : <FileImage size={20} className="absolute top-2 left-2 text-muted" aria-hidden />)}
              <span className="truncate text-[12.5px] font-semibold text-ink-2">{photo.thumb ? 'Preview did not load' : `${fileExtension(photo.image?.name ?? '') || 'Picture'} file`}</span>
              <span className="truncate text-[12px] text-muted">{photo.thumb ? 'Open the photo for more' : 'No preview'}</span>
            </span>
          ) : (
            thumb.url && (
              <img
                src={thumb.url}
                alt=""
                draggable={false}
                decoding="async"
                onError={thumb.onError}
                className={cx('absolute inset-0 size-full object-cover transition-[filter,transform] duration-150 group-hover:brightness-[1.06]', selected && 'scale-[0.94] rounded-[3px]')}
              />
            )
          )}
          {selecting && (
            <span
              aria-hidden
              className={cx(
                'absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-full border-2 shadow-sm',
                selected ? 'border-white bg-brand-fill text-white' : 'border-white bg-black/25 text-transparent',
              )}
            >
              <Check size={14} strokeWidth={3} />
            </span>
          )}
        </span>
        {(photo.caption || photo.area) && (
          <span className="mt-1.5 block px-0.5 leading-tight">
            {photo.caption && <span className="block truncate text-[13.5px] font-medium text-ink">{photo.caption}</span>}
            {photo.area && <span className="block truncate text-[12.5px] text-muted">{photo.area}</span>}
          </span>
        )}
      </button>
      {!photo.thumb && !selecting && photo.image && (
        <button
          type="button"
          onClick={() => onDownload(photo)}
          aria-label={`Download ${photo.image.name}`}
          title="Download"
          className="focus-ring absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-md border border-line-strong bg-surface text-ink-2 shadow-sm hover:text-ink"
        >
          <Download size={16} />
        </button>
      )}
    </li>
  );
});

interface GalleryProps {
  groups: PhotoGroup[];
  selecting: boolean;
  selected: ReadonlySet<string>;
  onOpen: (id: string) => void;
  onToggle: (id: string, range: boolean) => void;
  onToggleDay: (group: PhotoGroup) => void;
  onDownload: (photo: Photo) => void;
}

/** The chosen phase's photos, one section per day, newest day first. */
export function Gallery({ groups, selecting, selected, onOpen, onToggle, onToggleDay, onDownload }: GalleryProps) {
  return (
    <div className="flex flex-col gap-6">
      {groups.map((g) => {
        const label = dayLabel(g.date);
        const allPicked = selecting && g.photos.every((p) => selected.has(p.id));
        return (
          <section key={g.date || 'none'} aria-label={label}>
            <div className="mb-2.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-[17px] font-bold leading-tight">{label}</h2>
              <span className="text-[13px] text-muted tnum">{plural(g.photos.length, 'photo')}</span>
              {selecting && (
                <button type="button" className="focus-ring rounded text-[13px] font-semibold text-brand hover:underline" onClick={() => onToggleDay(g)}>
                  {allPicked ? 'Clear this day' : 'Select this day'}
                </button>
              )}
            </div>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2 sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))] sm:gap-3">
              {g.photos.map((p) => (
                <PhotoTile key={p.id} photo={p} selecting={selecting} selected={selected.has(p.id)} onOpen={onOpen} onToggle={onToggle} onDownload={onDownload} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
