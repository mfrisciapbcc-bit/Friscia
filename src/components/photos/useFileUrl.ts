import { useCallback, useEffect, useRef, useState } from 'react';
import { fileUrl } from '../../lib/attachments';

/**
 * fileUrl() keeps each fetched file's link while the page is open and hands
 * back the very same promise each time. Remembering what each promise turned
 * into lets a tile that comes back on screen (after switching tabs, say) show
 * its picture at once instead of blinking through an empty frame. If the link
 * was let go in the meantime to save memory, fileUrl() returns a new promise,
 * so a stale link is never used.
 */
const settled = new WeakMap<Promise<string>, string>();
/** Files asked for at least once this visit. */
const asked = new Set<string>();

function ask(id: string): Promise<string> {
  asked.add(id);
  const p = fileUrl(id);
  if (!settled.has(p)) p.then((url) => settled.set(p, url)).catch(() => undefined);
  return p;
}

/** The link for a file if it is in hand right now. Never starts a fetch for a file that has not been asked for before. */
function inHand(id: string | undefined): string | undefined {
  return id && asked.has(id) ? settled.get(ask(id)) : undefined;
}

/* One shared watcher tells every tile when it is getting close to the screen. */
const callbacks = new WeakMap<Element, () => void>();
let watcher: IntersectionObserver | undefined;

function whenNearScreen(el: Element, cb: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    cb();
    return () => undefined;
  }
  watcher ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const run = callbacks.get(e.target);
        callbacks.delete(e.target);
        watcher!.unobserve(e.target);
        run?.();
      }
    },
    { rootMargin: '600px 0px' },
  );
  callbacks.set(el, cb);
  watcher.observe(el);
  return () => {
    callbacks.delete(el);
    watcher!.unobserve(el);
  };
}

export interface FileUrlState {
  /** Put this on the element that marks where the picture sits (only needed with `lazy`). */
  ref: (el: Element | null) => void;
  url: string | undefined;
  failed: boolean;
  /** True when the file itself could not be fetched (rather than fetched but not drawable). */
  missing: boolean;
  /** Call from the <img>'s onError. */
  onError: () => void;
}

/**
 * A link for showing a stored file. With `lazy`, nothing is fetched until the
 * element is near the screen, which is what keeps a gallery of hundreds quick.
 */
export function useFileUrl(id: string | undefined, lazy = false): FileUrlState {
  const [el, setEl] = useState<Element | null>(null);
  const [state, setState] = useState<{ id: string | undefined; url?: string; failed?: boolean; missing?: boolean }>(() => ({ id, url: inHand(id) }));
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);

  // A different file: start over (during render, so the old picture never shows under the new id).
  if (state.id !== id) {
    retried.current = false;
    setState({ id, url: inHand(id) });
  }
  const current = state.id === id ? state : { id };

  useEffect(() => {
    if (!id || current.url || current.failed) return;
    if (lazy && !el) return;
    let alive = true;
    const load = () => {
      ask(id).then(
        (url) => {
          if (alive) setState({ id, url });
        },
        () => {
          if (alive) setState({ id, failed: true, missing: true });
        },
      );
    };
    const stop = lazy && el ? whenNearScreen(el, load) : (load(), undefined);
    return () => {
      alive = false;
      stop?.();
    };
  }, [id, el, lazy, current.url, current.failed, attempt]);

  const onError = useCallback(() => {
    if (!id) return;
    // The link may have been let go between being handed out and being drawn: ask once more, then give up.
    if (retried.current) {
      setState({ id, failed: true });
      return;
    }
    retried.current = true;
    const fresh = inHand(id);
    setState((s) => (fresh && s.id === id && s.url === fresh ? { id, failed: true } : { id }));
    setAttempt((n) => n + 1);
  }, [id]);

  return { ref: setEl, url: current.url, failed: !!current.failed, missing: !!current.missing, onError };
}

/** Fetch a file ahead of time (the next photo in the viewer) so it is ready when asked for. */
export function warmFileUrl(id: string | undefined): void {
  if (!id || inHand(id)) return;
  ask(id).then(
    (url) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
    },
    () => undefined,
  );
}
