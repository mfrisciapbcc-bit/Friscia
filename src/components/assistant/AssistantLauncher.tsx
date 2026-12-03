import { Sparkles } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { META_EVENT, readMeta, writeMeta } from '../../assistant/meta';
import { useStore } from '../../lib/store';

// The chat itself (and the code that talks to the AI service) is only fetched the first time the
// panel is opened, so this button costs every page next to nothing.
const AssistantPanel = lazy(() => import('./AssistantPanel'));

/** The AI assistant button and chat panel, shown on every page in team mode. */
export default function AssistantLauncher() {
  const { team } = useStore();
  const owner = team?.email ?? '';
  const [meta, setMeta] = useState(() => readMeta(owner));
  const [open, setOpen] = useState(() => readMeta(owner).open);
  // Once opened, the panel stays loaded while closed so an answer in progress carries on.
  const [loaded, setLoaded] = useState(open);
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    const sync = () => setMeta(readMeta(owner));
    sync();
    window.addEventListener(META_EVENT, sync);
    return () => window.removeEventListener(META_EVENT, sync);
  }, [owner]);

  useEffect(() => {
    if (owner) writeMeta(owner, { open });
    if (!open && returnFocus.current) {
      returnFocus.current = false;
      button.current?.focus();
    }
  }, [open, owner]);

  const close = useCallback((focusLauncher: boolean) => {
    returnFocus.current = focusLauncher;
    setOpen(false);
  }, []);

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
          className="no-print focus-ring fixed right-[max(16px,env(safe-area-inset-right))] bottom-[max(16px,env(safe-area-inset-bottom))] z-30 inline-flex h-12 min-w-12 items-center justify-center gap-2 rounded-full border border-transparent bg-brand-fill px-3.5 text-white shadow-lg transition-colors hover:bg-brand-fill-hover sm:h-11 sm:px-4"
        >
          <Sparkles size={20} aria-hidden />
          <span className="hidden text-[14px] font-semibold sm:inline">Assistant</span>
          {(meta.attention || meta.active) && (
            <span aria-hidden className={`absolute -top-0.5 -right-0.5 size-3.5 rounded-full border-2 border-surface ${meta.attention ? 'bg-hivis' : 'bg-ok'}`} />
          )}
        </button>
      )}
      {loaded && (
        <Suspense
          fallback={
            open ? (
              <div role="status" className="no-print fixed inset-0 z-[45] flex items-center justify-center border-line bg-surface text-[14px] text-muted shadow-xl sm:left-auto sm:w-[420px] sm:border-l">
                Opening the assistant…
              </div>
            ) : null
          }
        >
          <AssistantPanel open={open} onClose={close} />
        </Suspense>
      )}
    </>
  );
}
