import { useEffect, useState } from 'react';
import { getFile } from '../../lib/attachments';

/**
 * Full-size pictures for the viewer. They are big (several hundred KB each,
 * held in memory once fetched), so unlike the small previews they are not kept
 * for the rest of the visit: the viewer holds the photo on show and its two
 * neighbours, and lets go of everything else as it moves on and when it closes.
 */

interface Held {
  promise: Promise<string>;
  url?: string;
  /** Let go of while it was still being fetched: give it back as soon as it arrives. */
  dropped?: boolean;
}

const held = new Map<string, Held>();

function take(id: string): Held {
  let h = held.get(id);
  if (h) return h;
  const entry: Held = {
    promise: getFile(id).then((blob) => {
      if (!blob) throw new Error('This file is no longer available.');
      const url = URL.createObjectURL(blob);
      if (entry.dropped) URL.revokeObjectURL(url);
      else entry.url = url;
      return url;
    }),
  };
  entry.promise.catch(() => {
    if (held.get(id) === entry) held.delete(id);
  });
  held.set(id, entry);
  h = entry;
  return h;
}

/** Keeps only these pictures (the one on show and its neighbours); everything else is let go. */
export function keepFullSize(ids: (string | undefined)[]): void {
  const keep = new Set(ids.filter((x): x is string => !!x));
  for (const [id, h] of held) {
    if (keep.has(id)) continue;
    held.delete(id);
    h.dropped = true;
    if (h.url) URL.revokeObjectURL(h.url);
  }
}

/**
 * Fetches a neighbour ahead of time so stepping to it is quick. (Only fetched, not drawn: a picture
 * being drawn in the background when it is let go of would be cut off half way.)
 */
export function warmFullSize(id: string | undefined): void {
  if (id) take(id).promise.catch(() => undefined);
}

export interface FullSizeState {
  url: string | undefined;
  /** The picture arrived but cannot be drawn here, or never arrived. */
  failed: boolean;
  /** True when the file itself could not be fetched. */
  missing: boolean;
  /** Call from the <img>'s onError. */
  onError: () => void;
}

/** The link for showing one photo's full-size picture in the viewer. */
export function useFullSize(id: string | undefined): FullSizeState {
  const [state, setState] = useState<{ id: string | undefined; url?: string; failed?: boolean; missing?: boolean }>(() => ({ id, url: id ? held.get(id)?.url : undefined }));
  if (state.id !== id) setState({ id, url: id ? held.get(id)?.url : undefined });
  const current = state.id === id ? state : { id };

  useEffect(() => {
    if (!id || current.url || current.failed) return;
    let alive = true;
    take(id).promise.then(
      (url) => {
        if (alive) setState({ id, url });
      },
      () => {
        if (alive) setState({ id, failed: true, missing: true });
      },
    );
    return () => {
      alive = false;
    };
  }, [id, current.url, current.failed]);

  return {
    url: current.url,
    failed: !!current.failed,
    missing: !!current.missing,
    onError: () => setState({ id, failed: true }),
  };
}
