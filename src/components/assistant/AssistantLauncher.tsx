import { RefreshCw, Sparkles, X } from 'lucide-react';
import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { META_EVENT, forgetChats, readMeta, writeMeta } from '../../assistant/meta';
import { assistantAuth } from '../../lib/backend';
import { useStore } from '../../lib/store';
import { Button } from '../ui';

type PanelModule = typeof import('./AssistantPanel');
let panelLoading: Promise<PanelModule> | null = null;

/**
 * The chat itself (and the code that talks to the AI service) is only fetched the first time the
 * panel is opened, so this button costs every page next to nothing. A fetch that failed (no signal,
 * or a new version of the app was published and the old file is gone) is forgotten, so "Try again"
 * really fetches again.
 */
function loadPanel(): Promise<PanelModule> {
  panelLoading ??= import('./AssistantPanel').catch((e: unknown) => {
    panelLoading = null;
    throw e;
  });
  return panelLoading;
}

interface ShellProps {
  onClose: () => void;
  children: ReactNode;
}

/** The panel's frame, for while it loads or when it could not be opened. Same place and size as the panel. */
function Shell({ onClose, children }: ShellProps) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !root.current?.contains(document.activeElement)) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div ref={root} role="dialog" aria-label="Assistant" className="no-print fixed inset-0 z-[45] flex flex-col bg-surface text-[15px] text-ink shadow-xl md:left-auto md:w-[360px] md:border-l md:border-line-strong lg:w-[380px] xl:w-[420px]">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4" style={{ marginTop: 'env(safe-area-inset-top, 0px)' }}>
        <Sparkles size={18} className="text-brand" aria-hidden />
        <h2 className="font-display mr-auto text-[18px] font-semibold tracking-wide">Assistant</h2>
        <button type="button" aria-label="Close the assistant" title="Close" onClick={onClose} className="focus-ring inline-flex size-10 items-center justify-center rounded-md text-ink-2 hover:bg-surface-2 hover:text-ink">
          <X size={20} aria-hidden />
        </button>
      </header>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">{children}</div>
    </div>
  );
}

/** Was this a failure to fetch the chat's code, rather than a fault in the chat itself? */
function isLoadFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /dynamically imported module|importing a module script failed|failed to fetch|error loading|preload|chunk/i.test(message);
}

function Failed({ error, onClose, onRetry }: { error: unknown; onClose: () => void; onRetry: () => void }) {
  const actions = useRef<HTMLDivElement>(null);
  // The person pressed the button that opened this; put them on the way forward.
  useEffect(() => actions.current?.querySelector('button')?.focus(), []);
  const load = isLoadFailure(error);
  return (
    <Shell onClose={onClose}>
      <div role="alert" data-assistant="load-failed" className="max-w-[320px]">
        <p className="text-[16px] font-semibold text-ink">{load ? 'The assistant could not be opened.' : 'The assistant ran into a problem and had to stop.'}</p>
        <p className="mt-1.5 text-[14px] text-ink-2">
          {load ? 'Check your connection and try again. If it keeps happening, reload the page.' : 'Your chat is kept. Try again, and if it keeps happening, reload the page.'}
        </p>
      </div>
      <div ref={actions}>
        <Button variant="primary" icon={<RefreshCw size={15} aria-hidden />} onClick={onRetry}>
          Try again
        </Button>
      </div>
    </Shell>
  );
}

interface BoundaryProps {
  open: boolean;
  onClose: () => void;
  onRetry: () => void;
  onFailed: () => void;
  children: ReactNode;
}

/**
 * Keeps a failure inside the assistant. Without it, a chat file that cannot be fetched, or a fault
 * in the chat, would take the whole page down with it, and anything being typed in a form with it.
 */
class Boundary extends Component<BoundaryProps, { error: unknown; failed: boolean }> {
  state = { error: null as unknown, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  componentDidCatch() {
    this.props.onFailed();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.open ? <Failed error={this.state.error} onClose={this.props.onClose} onRetry={this.props.onRetry} /> : null;
  }
}

/** The AI assistant button and chat panel, shown on every page in team mode. */
export default function AssistantLauncher() {
  const { team } = useStore();
  const owner = team?.email ?? '';
  const [meta, setMeta] = useState(() => readMeta(owner));
  const [open, setOpen] = useState(() => readMeta(owner).open);
  // Once opened, the panel stays loaded while closed so an answer in progress carries on.
  const [loaded, setLoaded] = useState(open);
  // Goes up with each "Try again", which starts a fresh fetch of the chat's code.
  const [attempt, setAttempt] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  const AssistantPanel = useMemo(() => lazy(loadPanel), [attempt]);

  useEffect(() => {
    const sync = () => setMeta(readMeta(owner));
    sync();
    window.addEventListener(META_EVENT, sync);
    return () => window.removeEventListener(META_EVENT, sync);
  }, [owner]);

  // A conversation belongs to one person: whatever an earlier person left in this tab goes as soon as
  // someone else is signed in, and when this person signs out, theirs goes too.
  useEffect(() => {
    if (!owner) return;
    forgetChats(owner);
    return () => {
      void assistantAuth()
        .catch(() => null)
        .then((auth) => {
          if (!auth) forgetChats();
        });
    };
  }, [owner]);

  useEffect(() => {
    if (!owner) return;
    if (!open) {
      writeMeta(owner, { open: false });
      if (returnFocus.current) {
        returnFocus.current = false;
        button.current?.focus();
      }
      return;
    }
    // Remembered as open (to reopen after a reload) only once the chat has really loaded, so a
    // chat that cannot be fetched is not opened again and again on every reload.
    let alive = true;
    loadPanel().then(
      () => alive && writeMeta(owner, { open: true }),
      () => alive && writeMeta(owner, { open: false }),
    );
    return () => {
      alive = false;
    };
  }, [open, owner, attempt]);

  const close = useCallback((focusLauncher: boolean) => {
    returnFocus.current = focusLauncher;
    setOpen(false);
  }, []);
  const closeToLauncher = useCallback(() => close(true), [close]);
  const failed = useCallback(() => {
    if (owner) writeMeta(owner, { open: false });
  }, [owner]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (!owner) return null;

  const label = meta.attention ? 'Open the assistant. A change is waiting for your approval.' : meta.active ? 'Open the assistant. Your chat is still here.' : 'Open the assistant';

  return (
    <>
      {!open && (
        <button
          ref={button}
          type="button"
          aria-label={label}
          title="Assistant"
          onClick={() => {
            setLoaded(true);
            setOpen(true);
          }}
          className="no-print focus-ring fixed right-[max(16px,env(safe-area-inset-right))] bottom-[max(16px,env(safe-area-inset-bottom))] z-[35] inline-flex h-12 min-w-12 items-center justify-center gap-2 rounded-full border border-transparent bg-brand-fill px-3.5 text-white shadow-lg transition-colors hover:bg-brand-fill-hover sm:h-11 sm:px-4"
        >
          <Sparkles size={20} aria-hidden />
          <span className="hidden text-[14px] font-semibold sm:inline">Assistant</span>
          {(meta.attention || meta.active) && (
            <span aria-hidden className={`absolute -top-0.5 -right-0.5 size-3.5 rounded-full border-2 border-surface ${meta.attention ? 'bg-hivis' : 'bg-ok'}`} />
          )}
        </button>
      )}
      {loaded && (
        <Boundary key={attempt} open={open} onClose={closeToLauncher} onRetry={retry} onFailed={failed}>
          <Suspense
            fallback={
              open ? (
                <Shell onClose={closeToLauncher}>
                  <p role="status" className="text-[14px] text-muted">
                    Opening the assistant…
                  </p>
                </Shell>
              ) : null
            }
          >
            <AssistantPanel open={open} onClose={close} />
          </Suspense>
        </Boundary>
      )}
    </>
  );
}
