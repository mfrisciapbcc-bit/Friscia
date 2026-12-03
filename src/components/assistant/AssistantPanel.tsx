import { ArrowUp, Check, CircleAlert, Info, Search, Sparkles, Square, SquarePen, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { engine, type ChangeItem, type Item, type NoticeAction } from '../../assistant/engine';
import { useStore } from '../../lib/store';
import { getTool, nounLower, recordIdent } from '../../lib/tools';
import type { AppData } from '../../lib/types';
import { Button, cx } from '../ui';
import { Markdown } from './Markdown';

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return matches;
}

/** Questions worth asking from where the person is standing. Built from the app's own tool names. */
function starters(data: AppData, path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'p' && data.projects.some((p) => p.id === parts[1])) {
    const tool = getTool(parts[2]);
    const record = tool && parts[3] ? (data.records[tool.key] ?? []).find((r) => r.id === parts[3]) : undefined;
    if (tool && record) {
      const noun = nounLower(tool.singular);
      return [`Summarize ${recordIdent(tool, record)} for me`, tool.statusField ? `What is this ${noun} waiting on?` : `What changed on this ${noun} recently?`, `Add a comment to this ${noun}`];
    }
    if (tool) {
      const name = nounLower(tool.name);
      const out = [tool.statusField ? `Summarize the open ${name} on this project` : `Summarize the latest ${name} on this project`];
      if (tool.dueField) out.push(tool.key === 'schedule' ? 'Which activities are running late?' : `Which ${name} are overdue?`);
      if (tool.ballInCourt) out.push(`Which ${name} are waiting on me?`);
      if (out.length < 3) out.push('What needs attention on this project?');
      return out;
    }
    return ['What needs attention on this project?', 'What is coming up in the next three weeks?', 'How is the budget looking?'];
  }
  return ['What is waiting on me?', 'Which projects have overdue items?', 'What changed across my projects this week?'];
}

const ACTION_LABEL: Record<NoticeAction, string> = { retry: 'Try again', continue: 'Continue the answer', new: 'Start a new chat', team: 'Open the Team page', signout: 'Sign out' };

interface Props {
  open: boolean;
  /** `focusLauncher` is false when closing because the person followed a link to a page. */
  onClose: (focusLauncher: boolean) => void;
}

export default function AssistantPanel({ open, onClose }: Props) {
  const store = useStore();
  const view = useSyncExternalStore(engine.subscribe, engine.getView);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const phone = useMedia('(max-width: 639px)');
  const roomy = useMedia('(min-width: 1280px)');
  const [draft, setDraft] = useState('');
  const [frame, setFrame] = useState<{ top: number; height: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // The engine lives outside React; hand it the store as it is now, every time anything changes.
  useEffect(() => {
    engine.attach(store);
  });
  // Unmounted means the person signed out: stop anything still in flight for them.
  useEffect(() => () => engine.detach(), []);

  useEffect(() => {
    if (!open) return;
    void engine.checkSetup();
    box.current?.focus();
  }, [open]);

  // On a wide screen the page makes room for the panel so nothing is hidden behind it.
  useEffect(() => {
    if (!open || !roomy) return;
    const before = document.body.style.paddingRight;
    document.body.style.paddingRight = '420px';
    return () => {
      document.body.style.paddingRight = before;
    };
  }, [open, roomy]);

  // On a phone the panel is the whole screen. Follow the visible area so the on-screen keyboard
  // never covers the text box, and keep the page behind from scrolling.
  useEffect(() => {
    if (!open || !phone) {
      setFrame(null);
      return;
    }
    const vv = window.visualViewport;
    const fit = () => setFrame(vv ? { top: vv.offsetTop, height: vv.height } : null);
    fit();
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
      document.body.style.overflow = before;
    };
  }, [open, phone]);

  // Esc closes the panel when the person is in it, unless a dialog of the app is open on top.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!panel.current?.contains(document.activeElement)) return;
      const dialogs = document.querySelectorAll('[aria-modal="true"]');
      if ([...dialogs].some((d) => d !== panel.current)) return;
      e.preventDefault();
      onClose(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Stay at the newest message unless the person has scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [view.items, view.status, open]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft, open]);

  const openLink = useCallback(
    (to: string) => {
      navigate(to);
      // On a phone the panel covers the page, so step aside to show it. The conversation is kept.
      if (window.matchMedia('(max-width: 639px)').matches) onClose(false);
    },
    [navigate, onClose],
  );

  const act = useCallback(
    (action: NoticeAction) => {
      if (action === 'retry') engine.retry();
      else if (action === 'continue') engine.send('Please carry on from where you stopped.', pathname);
      else if (action === 'new') {
        engine.newChat();
        box.current?.focus();
      } else if (action === 'team') openLink('/team');
      else if (action === 'signout') store.team?.signOut();
    },
    [openLink, pathname, store.team],
  );

  const suggestions = useMemo(() => starters(store.data, pathname), [store.data, pathname]);

  if (!open) return null;

  const working = view.status === 'working';
  const blocked = view.full || view.outdated;
  const pending = view.items.filter((it): it is ChangeItem => it.kind === 'change' && it.state === 'pending');
  const last = view.items[view.items.length - 1];
  const answering = working && last?.kind === 'assistant' && last.live;

  const submit = (text: string) => {
    if (!text.trim() || working || blocked) return;
    stick.current = true;
    engine.send(text, pathname);
    setDraft('');
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit(draft);
    }
  };
  // On a phone the panel is the whole screen, so Tab stays inside it.
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!phone || e.key !== 'Tab' || !panel.current) return;
    const stops = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter((el) => el.offsetParent !== null);
    if (!stops.length) return;
    const first = stops[0];
    const end = stops[stops.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      end.focus();
    } else if (!e.shiftKey && document.activeElement === end) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      ref={panel}
      role="dialog"
      aria-modal={phone ? true : undefined}
      aria-label="Assistant"
      onKeyDown={trapTab}
      style={phone && frame ? { top: frame.top, height: frame.height, bottom: 'auto' } : undefined}
      className="no-print fixed inset-0 z-[45] flex flex-col bg-surface text-[15px] text-ink shadow-xl sm:left-auto sm:w-[420px] sm:border-l sm:border-line-strong"
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4" style={{ marginTop: phone ? 'env(safe-area-inset-top, 0px)' : undefined }}>
        <Sparkles size={18} className="text-brand" aria-hidden />
        <h2 className="font-display mr-auto text-[18px] font-semibold tracking-wide">Assistant</h2>
        {view.items.length > 0 && (
          <Button size="sm" variant="ghost" icon={<SquarePen size={15} aria-hidden />} onClick={() => act('new')}>
            New chat
          </Button>
        )}
        <button type="button" aria-label="Close the assistant" title="Close" onClick={() => onClose(true)} className="focus-ring inline-flex size-10 items-center justify-center rounded-md text-ink-2 hover:bg-surface-2 hover:text-ink">
          <X size={20} aria-hidden />
        </button>
      </header>

      {view.banner && (
        <div className="shrink-0 border-b border-line bg-surface-2 px-4 py-3 text-[14px] text-ink-2" data-assistant="banner">
          <p>{view.banner.text}</p>
          {view.banner.actions.includes('team') && (
            <div className="mt-2">
              <Button size="sm" onClick={() => act('team')}>
                {ACTION_LABEL.team}
              </Button>
            </div>
          )}
        </div>
      )}

      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {view.items.length === 0 ? (
          <div className="flex min-h-full flex-col justify-end gap-4 pb-1">
            <div>
              <p className="text-[16px] font-semibold">Ask about your projects, or ask me to make a change for you.</p>
              <p className="mt-1.5 text-[14px] text-muted">Answers come from your team&rsquo;s Groundwork data. I can get things wrong, so check anything important.</p>
            </div>
            <ul className="flex flex-col gap-2" aria-label="Questions to try">
              {suggestions.map((q) => (
                <li key={q}>
                  <button type="button" onClick={() => submit(q)} disabled={blocked} className="focus-ring w-full rounded-lg border border-line-strong bg-surface px-3 py-2.5 text-left text-[14.5px] font-semibold text-ink-2 hover:bg-surface-2 hover:text-ink">
                    {q}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <ol className="flex flex-col gap-3">
            {view.items.map((it, i) => (
              <li key={it.id} className={it.kind === 'user' ? 'flex justify-end' : undefined}>
                <Row item={it} isLast={i === view.items.length - 1 && !working} onOpen={openLink} onAct={act} />
              </li>
            ))}
            {working && !answering && (
              <li className="flex items-center gap-2 text-[14px] text-muted" data-assistant="working">
                <span className="flex gap-1" aria-hidden>
                  <span className="size-1.5 animate-pulse rounded-full bg-muted" />
                  <span className="size-1.5 animate-pulse rounded-full bg-muted [animation-delay:200ms]" />
                  <span className="size-1.5 animate-pulse rounded-full bg-muted [animation-delay:400ms]" />
                </span>
                Working on it
              </li>
            )}
          </ol>
        )}
      </div>

      {pending.length > 1 && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-surface-2 px-4 py-2.5 text-[14px]">
          <span className="text-ink-2">{pending.length} changes are waiting for you.</span>
          <Button size="sm" variant="primary" icon={<Check size={15} aria-hidden />} onClick={() => void engine.approveAll()}>
            Approve all
          </Button>
        </div>
      )}

      <form onSubmit={onSubmit} className="shrink-0 border-t border-line px-3 pt-3" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
        {view.allowance && <p className="mb-2 px-1 text-[13px] text-muted">{view.allowance}</p>}
        {blocked ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-line-strong bg-surface-2 px-3 py-2.5 text-[14px] text-ink-2">
            <span>{view.outdated ? 'Groundwork was updated since this chat began. Start a new chat to carry on.' : 'This chat is full. Start a new chat to carry on.'}</span>
            <Button size="sm" variant="primary" onClick={() => act('new')}>
              New chat
            </Button>
          </div>
        ) : (
          <div className="flex items-end gap-2 rounded-xl border border-line-strong bg-surface p-1.5 focus-within:border-brand focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-brand)_22%,transparent)]">
            <textarea
              ref={box}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              aria-label="Message to the assistant"
              placeholder={pending.length ? 'Approve above, or say what to do instead' : 'Ask about your projects'}
              enterKeyHint="send"
              className="max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[16px] leading-snug text-ink outline-none placeholder:text-muted sm:text-[15px]"
            />
            {working ? (
              <button type="button" onClick={() => engine.stop()} aria-label="Stop" title="Stop" className="focus-ring inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink hover:bg-surface-2">
                <Square size={14} fill="currentColor" aria-hidden />
              </button>
            ) : (
              <button type="submit" disabled={!draft.trim()} aria-label="Send" title="Send" className="focus-ring inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-fill text-white hover:bg-brand-fill-hover disabled:opacity-40">
                <ArrowUp size={18} aria-hidden />
              </button>
            )}
          </div>
        )}
      </form>

      <div className="sr-only" aria-live="polite" role="status">
        {view.announce || (working ? 'The assistant is working on it.' : '')}
      </div>
    </div>
  );
}

function Row({ item, isLast, onOpen, onAct }: { item: Item; isLast: boolean; onOpen: (to: string) => void; onAct: (a: NoticeAction) => void }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-brand-soft px-3.5 py-2 break-words whitespace-pre-wrap" data-assistant="user">
          <span className="sr-only">You said: </span>
          {item.text}
        </div>
      );
    case 'assistant':
      return (
        <div data-assistant="answer" className="text-ink-2">
          <span className="sr-only">Assistant: </span>
          <Markdown text={item.text} onOpen={onOpen} />
          {item.stopped && <p className="mt-1.5 text-[13px] text-muted">Stopped here.</p>}
        </div>
      );
    case 'activity':
      return (
        <p className="flex items-start gap-1.5 text-[13px] text-muted" data-assistant="activity">
          <Search size={13} className="mt-[3px] shrink-0" aria-hidden />
          <span>{item.ok ? item.text : `${item.text}, but found nothing`}</span>
        </p>
      );
    case 'change':
      return <ChangeCard item={item} onOpen={onOpen} />;
    case 'notice': {
      const error = item.tone === 'error';
      return (
        <div role={error ? 'alert' : undefined} data-assistant={error ? 'error' : 'notice'} className={cx('rounded-lg border px-3 py-2.5 text-[14px]', error ? 'border-danger/30 bg-danger-soft text-ink' : 'border-line bg-surface-2 text-ink-2')}>
          <p className="flex items-start gap-2">
            {error ? <CircleAlert size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden /> : <Info size={16} className="mt-0.5 shrink-0 text-muted" aria-hidden />}
            <span>{item.text}</span>
          </p>
          {isLast && item.actions.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2 pl-6">
              {item.actions.map((a, i) => (
                <Button key={a} size="sm" variant={i === 0 ? 'primary' : 'secondary'} onClick={() => onAct(a)}>
                  {ACTION_LABEL[a]}
                </Button>
              ))}
            </div>
          )}
        </div>
      );
    }
  }
}

function ChangeCard({ item, onOpen }: { item: ChangeItem; onOpen: (to: string) => void }) {
  // While the card waits it is redrawn from the item as it is right now, not as it was when proposed.
  const live = engine.preview(item);
  const p = live.preview;
  const pending = item.state === 'pending';
  const isNew = item.name === 'create_item';
  const link = item.link ?? p.link;
  return (
    <section aria-label={p.heading} data-assistant="change" data-state={item.state} className={cx('overflow-hidden rounded-lg border bg-surface', pending ? 'border-brand shadow-sm' : 'border-line-strong')}>
      <div className="px-3.5 pt-3 pb-2.5">
        <p className={cx('text-[12px] font-semibold tracking-wide uppercase', pending ? 'text-brand' : 'text-muted')}>{pending ? 'Needs your approval' : 'Proposed change'}</p>
        <h3 className="mt-0.5 text-[15px] font-semibold text-ink">{p.heading}</h3>
        {p.subject && <p className="text-[14px] text-ink-2">{p.subject}</p>}
      </div>
      {p.rows.length > 0 && (
        <dl className="border-t border-line text-[14px]">
          {p.rows.map((row) => (
            <div key={row.label} className="border-b border-line px-3.5 py-2 last:border-b-0">
              <dt className="text-[12.5px] font-semibold text-muted">{row.label}</dt>
              {row.from === undefined ? (
                <dd className="break-words whitespace-pre-line text-ink">{row.to}</dd>
              ) : (
                <dd className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5">
                  <span className="text-muted">Now</span>
                  <span className={cx('break-words whitespace-pre-line', row.from ? 'text-ink-2' : 'text-muted')}>{row.from || 'Empty'}</span>
                  <span className="text-muted">{pending ? 'New' : 'Proposed'}</span>
                  <span className="font-semibold break-words whitespace-pre-line text-ink">{row.to}</span>
                </dd>
              )}
            </div>
          ))}
        </dl>
      )}
      {p.body && <blockquote className="border-t border-line px-3.5 py-2.5 text-[14px] break-words whitespace-pre-wrap text-ink">{p.body}</blockquote>}
      <div className="border-t border-line bg-surface-2 px-3.5 py-2.5 text-[14px]">
        {pending && live.stale ? (
          <>
            <p className="mb-2 text-ink-2">Things have changed since this was proposed, so it can no longer be done as written. Nothing was changed.</p>
            <Button size="sm" onClick={() => engine.decide(item.id, true)}>
              OK
            </Button>
          </>
        ) : pending ? (
          <>
            <p className="mb-2 text-[13px] text-muted">{isNew ? 'Nothing is created until you approve.' : 'Nothing is changed until you approve.'}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" icon={<Check size={15} aria-hidden />} onClick={() => engine.decide(item.id, true)}>
                Approve
              </Button>
              <Button size="sm" onClick={() => engine.decide(item.id, false)}>
                Don&rsquo;t do it
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {item.state === 'approved' && (
              <p className="flex items-center gap-1.5 font-semibold text-ok">
                <Check size={16} aria-hidden /> Approved and done
              </p>
            )}
            {item.state === 'declined' && <p className="font-semibold text-ink-2">Not done. You declined this.</p>}
            {item.state === 'failed' && <p className="text-danger">{item.reason === 'save' ? 'Not done. Groundwork could not save this change.' : 'Not done. Things had changed, so this could not be made as written.'}</p>}
            {link && (
              <a
                href={`#${link}`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  onOpen(link);
                }}
                className="focus-ring rounded-sm font-semibold text-brand underline decoration-1 underline-offset-2 hover:text-brand-strong"
              >
                {item.state === 'approved' ? 'Open it' : isNew ? 'Open the list' : 'Open the item'}
              </a>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
