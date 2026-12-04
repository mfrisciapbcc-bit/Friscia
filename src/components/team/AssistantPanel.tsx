import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, ChevronRight, CircleAlert, CircleCheck, CircleHelp, Copy, RefreshCw, Sparkles } from 'lucide-react';
import {
  checkAssistant,
  DEFAULT_AI_SETTINGS,
  errorText,
  getAiSettings,
  getAiUsage,
  saveAiSettings,
  type AiSettings,
  type AiUsageRow,
  type AssistantState,
} from '../../lib/backend';
import { AI_MODELS, costPerQuestion, estimateCost, formatCost } from '../../lib/aiModels';
import { Badge, Button, cx, Panel } from '../ui';
import { Spinner } from '../Auth';

/** Remembers that this browser has checked before, so later visits check on their own. */
const CHECKED_KEY = 'groundwork:assistant:checked';
const USAGE_DAYS = 30;
/** States in which setting up is finished, so the set-up steps can be folded away. */
const SET_UP: AssistantState[] = ['working', 'paused'];
const MAX_DAILY_LIMIT = 10_000;

type Tone = 'ok' | 'todo' | 'problem' | 'idle';

interface StatusText {
  tone: Tone;
  title: string;
  next: ReactNode;
  /** The set-up steps this points at, so they can be marked in the list. */
  steps?: number[];
}

const Q = ({ children }: { children: ReactNode }) => <span className="font-semibold text-ink">{children}</span>;

/** One clear state each, with what to do next in plain words. */
const STATUS: Record<AssistantState, StatusText> = {
  working: {
    tone: 'ok',
    title: 'The assistant is connected and working.',
    next: 'Everyone on the team can use it. There is nothing more to do here.',
  },
  paused: {
    tone: 'todo',
    title: 'The assistant is connected, but paused.',
    next: (
      <>
        The daily limit is set to 0, so nobody can use it. To turn it back on, raise <Q>Daily limit per person</Q> below and press <Q>Save</Q>.
      </>
    ),
  },
  not_added: {
    tone: 'todo',
    title: 'The assistant function has not been added yet.',
    next: 'Follow the steps below. Step 3 adds the function. Then check again.',
    steps: [3],
  },
  no_answer: {
    tone: 'todo',
    title: 'The assistant function is not answering.',
    next: (
      <>
        Either it has not been added yet (step 3), or <Q>Verify JWT with legacy secret</Q> is still switched on for it (step 4). Finish those two steps, then check again.
      </>
    ),
    steps: [3, 4],
  },
  sign_in_check: {
    tone: 'todo',
    title: 'Supabase is turning requests away before they reach the assistant.',
    next: (
      <>
        Switch off <Q>Verify JWT with legacy secret</Q> for the assistant function (step 4), then check again.
      </>
    ),
    steps: [4],
  },
  no_database: {
    tone: 'todo',
    title: 'The database update has not been run yet.',
    next: (
      <>
        Run the latest <Q>supabase/schema.sql</Q> in the Supabase SQL Editor (step 1), then check again.
      </>
    ),
    steps: [1],
  },
  no_key: {
    tone: 'todo',
    title: 'The AI key has not been saved yet.',
    next: (
      <>
        Add it in Supabase as a secret named <Q>ANTHROPIC_API_KEY</Q> (step 5), then check again.
      </>
    ),
    steps: [5],
  },
  key_rejected: {
    tone: 'problem',
    title: 'Anthropic is not accepting the AI key.',
    next: (
      <>
        It may have been pasted with a piece missing or with a stray space or quotation mark, or it was deleted or switched off. Create a new key at console.anthropic.com (step 2) and save it over the old <Q>ANTHROPIC_API_KEY</Q> secret (step 5), then check again.
      </>
    ),
    steps: [2, 5],
  },
  key_untested: {
    tone: 'todo',
    title: 'The AI key is saved, but it could not be tested just now.',
    next: 'Anthropic did not answer the test. Wait a minute, then check again.',
  },
  out_of_date: {
    tone: 'todo',
    title: 'The assistant function needs updating.',
    next: 'Supabase has an older copy. Copy the function code below, paste it over the old code in Supabase and deploy it again (step 3), then check again.',
    steps: [3],
  },
  signed_out: {
    tone: 'problem',
    title: 'Your sign-in has expired.',
    next: 'Sign out, sign back in, then check again.',
  },
  not_admin: {
    tone: 'problem',
    title: 'Only admins can check the assistant.',
    next: 'Your account is not an admin any more. Reload the page to see what you have access to.',
  },
  unreachable: {
    tone: 'problem',
    title: 'Could not reach the assistant.',
    next: 'Check your internet connection and try again. If it keeps happening, Supabase may be having trouble: wait a few minutes before trying once more.',
  },
};

const TONE_BOX: Record<Tone, string> = {
  ok: 'bg-[color-mix(in_oklab,var(--color-ok)_12%,var(--color-surface))]',
  todo: 'bg-[color-mix(in_oklab,var(--color-hivis)_20%,var(--color-surface))]',
  problem: 'bg-danger-soft',
  idle: 'bg-surface-2',
};

function ToneIcon({ tone }: { tone: Tone }) {
  if (tone === 'ok') return <CircleCheck size={22} className="text-ok" aria-hidden />;
  if (tone === 'problem') return <CircleAlert size={22} className="text-danger" aria-hidden />;
  if (tone === 'todo') return <CircleAlert size={22} className="text-ink" aria-hidden />;
  return <CircleHelp size={22} className="text-muted" aria-hidden />;
}

const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[13px] text-ink">{children}</code>;

function readChecked(): string {
  try {
    return localStorage.getItem(CHECKED_KEY) ?? '';
  } catch {
    return '';
  }
}

function remember(state: AssistantState) {
  try {
    localStorage.setItem(CHECKED_KEY, state);
  } catch {
    // storage is full or switched off: the next visit simply will not check by itself
  }
}

/** The relay's source, as text. It is a separate file that is only fetched when someone presses the copy button. */
async function loadFunctionCode(): Promise<string> {
  const mod = await import('../../../supabase/functions/assistant/index.ts?raw');
  return mod.default;
}

/** "Copy the function code": copies the relay's source so it can be pasted into the Supabase editor. */
function CopyFunctionCode() {
  const [state, setState] = useState<'idle' | 'busy' | 'copied' | 'manual' | 'failed'>('idle');
  const [code, setCode] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state === 'manual') {
      box.current?.focus();
      box.current?.select();
    }
  }, [state]);

  const copy = async () => {
    setState('busy');
    const text = loadFunctionCode();
    text.catch(() => {}); // reported below
    try {
      // Hand the clipboard a promise, so browsers that insist on copying "during the click" still allow it.
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
      } else {
        await navigator.clipboard.writeText(await text);
      }
      setState('copied');
      window.setTimeout(() => setState((s) => (s === 'copied' ? 'idle' : s)), 6000);
    } catch {
      try {
        // Copying was blocked: show the code, selected, so it can be copied by hand.
        setCode(await text);
        setState('manual');
      } catch {
        setState('failed');
      }
    }
  };

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button icon={state === 'busy' ? <Spinner /> : state === 'copied' ? <Check size={16} /> : <Copy size={16} />} disabled={state === 'busy'} onClick={() => void copy()}>
          {state === 'copied' ? 'Copied' : 'Copy the function code'}
        </Button>
        <span className="text-[13.5px] text-ink-2" role="status">
          {state === 'copied' && 'Copied. Paste it into the Supabase editor in place of everything that is there.'}
          {state === 'failed' && 'The code could not be loaded. Check your connection and try again.'}
        </span>
      </div>
      {state === 'manual' && (
        <div className="mt-2">
          <label className="label" htmlFor="assistant-function-code">
            Your browser did not allow copying. The code is selected below: copy it with Ctrl+C (Cmd+C on a Mac).
          </label>
          <textarea id="assistant-function-code" ref={box} readOnly rows={6} className="input font-mono text-[12.5px]" value={code} onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}
    </div>
  );
}

function SetupSteps({ marked }: { marked: number[] }) {
  const steps: ReactNode[] = [
    <>
      <Q>Update the database.</Q> In Supabase, open <Q>SQL Editor</Q>, paste in the whole of <Code>supabase/schema.sql</Code> exactly as it is, and press <Q>Run</Q>. It keeps your data and your admins.
    </>,
    <>
      <Q>Get an AI key.</Q> Sign in at <Code>console.anthropic.com</Code>, create an API key and copy it. While you are there, set a monthly spending limit so the bill can never surprise you.
    </>,
    <>
      <Q>Add the function.</Q> In Supabase, open <Q>Edge Functions</Q> and create a function in the editor. Name it exactly <Code>assistant</Code>, paste this code in place of the sample, and deploy it.
      <CopyFunctionCode />
    </>,
    <>
      <Q>Switch off one setting.</Q> In that function's settings, turn off <Q>Verify JWT with legacy secret</Q> and save. The function checks who is signed in by asking your database instead.
    </>,
    <>
      <Q>Save the key.</Q> Still in Edge Functions, open <Q>Secrets</Q> and add one named <Code>ANTHROPIC_API_KEY</Code> with the key from step 2 as its value.
    </>,
    <>
      <Q>Check it.</Q> Come back here and press <Q>Check connection</Q>.
    </>,
  ];
  return (
    <ol className="mt-3 flex flex-col gap-3">
      {steps.map((step, i) => {
        const here = marked.includes(i + 1);
        return (
          <li key={i} className="flex gap-3" aria-current={here ? 'step' : undefined}>
            <span className={cx('tnum mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[13px] font-bold', here ? 'bg-hivis text-[#13161b]' : 'bg-surface-2 text-ink-2')} aria-hidden>
              {i + 1}
            </span>
            <div className="min-w-0 flex-1 text-[14px] text-ink-2">
              <span className="sr-only">Step {i + 1}. </span>
              {/* Before the words, so it stays beside them even when the step ends in a button. */}
              {here && (
                <Badge tone="amber" className="mr-2 align-middle">
                  Do this next
                </Badge>
              )}
              {step}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Plain words for why saving did not work. Never the raw error. */
function saveProblem(e: unknown): string {
  const msg = errorText(e);
  if (/does not exist|schema cache|PGRST20[25]|could not find/i.test(msg)) return 'These settings cannot be saved until the database update has been run (step 1 under "How to set it up").';
  if (/row-level security|permission denied|42501/i.test(msg)) return 'Only admins can change these settings.';
  if (/check constraint/i.test(msg)) return 'That limit or model was not accepted. Choose a model from the list and a limit from 0 to 10,000.';
  return 'The settings could not be saved. Check your connection and try again.';
}

function SettingsForm({ blocked, onSaved }: { blocked: boolean; onSaved: (next: AiSettings) => void }) {
  const [saved, setSaved] = useState<AiSettings | null>(null);
  const [model, setModel] = useState(DEFAULT_AI_SETTINGS.model);
  const [limit, setLimit] = useState(String(DEFAULT_AI_SETTINGS.dailyLimit));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const group = useId();

  useEffect(() => {
    let live = true;
    void getAiSettings().then((s) => {
      if (!live) return;
      setSaved(s);
      setModel(AI_MODELS.some((m) => m.id === s.model) ? s.model : DEFAULT_AI_SETTINGS.model);
      setLimit(String(s.dailyLimit));
    });
    return () => {
      live = false;
    };
  }, []);

  const limitNumber = /^\d{1,5}$/.test(limit.trim()) ? Number(limit.trim()) : NaN;
  const limitOk = Number.isInteger(limitNumber) && limitNumber >= 0 && limitNumber <= MAX_DAILY_LIMIT;
  const changed = saved !== null && (model !== saved.model || limitNumber !== saved.dailyLimit);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!limitOk || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const next = { model, dailyLimit: limitNumber };
      await saveAiSettings(next);
      setSaved(next);
      onSaved(next);
      setNote({ ok: true, text: 'Saved. It applies to the next question anyone asks.' });
    } catch (x) {
      setNote({ ok: false, text: saveProblem(x) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} noValidate>
      <fieldset disabled={blocked || saved === null} className="disabled:opacity-60">
        <legend className="label">AI model</legend>
        <div className="flex flex-col gap-2">
          {AI_MODELS.map((m) => (
            <label
              key={m.id}
              className="flex cursor-pointer items-start gap-3 rounded-md border border-line-strong bg-surface px-3 py-2.5 has-[:checked]:border-brand has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand"
            >
              <input
                type="radio"
                name={`${group}-model`}
                value={m.id}
                checked={model === m.id}
                onChange={() => {
                  setModel(m.id);
                  setNote(null);
                }}
                className="mt-1 size-4 shrink-0 accent-[var(--color-brand)] outline-none"
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="font-semibold text-ink">{m.label}</span>
                  <span className="tnum text-[13px] text-ink-2">{costPerQuestion(m.id)}</span>
                </span>
                <span className="block text-[13.5px] text-ink-2">{m.blurb}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="mt-2 text-[13px] text-muted">The cost shown is a rough figure for an ordinary question at Anthropic's list prices. Long conversations and large projects cost more.</p>

        <div className="mt-4">
          <label className="label" htmlFor={`${group}-limit`}>
            Daily limit per person
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id={`${group}-limit`}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              className="input tnum w-28"
              value={limit}
              aria-invalid={!limitOk}
              aria-describedby={`${group}-limit-help`}
              onChange={(e) => {
                setLimit(e.target.value);
                setNote(null);
              }}
            />
            <span className="text-[14px] text-ink-2">requests a day</span>
          </div>
          {!limitOk && (
            <p className="mt-1.5 text-[13.5px] font-semibold text-danger" role="alert">
              Enter a whole number from 0 to 10,000.
            </p>
          )}
          <p id={`${group}-limit-help`} className="mt-2 text-[13.5px] text-ink-2">
            A request is one trip to the AI and back. One question usually takes two to six of them, because the assistant looks things up in your projects before it answers. So 300 a day is roughly 50 to 150 questions for each person. The count starts again at midnight, Chicago time. Set it to 0 to pause the assistant for everyone.
          </p>
        </div>
      </fieldset>

      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" variant="primary" icon={busy ? <Spinner /> : undefined} disabled={busy || blocked || !changed || !limitOk}>
          Save
        </Button>
        {blocked && <span className="text-[13.5px] text-ink-2">These can be changed once the database update has been run (step 1 above).</span>}
        {note && (
          <span className={cx('text-[13.5px]', note.ok ? 'text-ink-2' : 'font-semibold text-danger')} role={note.ok ? 'status' : 'alert'}>
            {note.text}
          </span>
        )}
      </div>
    </form>
  );
}

interface PersonUsage {
  email: string;
  requests: number;
  today: number;
  cost: number;
}

function UsageTable({ rows, nameOf }: { rows: AiUsageRow[]; nameOf: (email: string) => string | undefined }) {
  const people = useMemo(() => {
    const byEmail = new Map<string, PersonUsage>();
    for (const r of rows) {
      const p = byEmail.get(r.email) ?? { email: r.email, requests: 0, today: 0, cost: 0 };
      p.requests += r.requests;
      p.today += r.requestsToday;
      p.cost += estimateCost(r.model, r);
      byEmail.set(r.email, p);
    }
    return [...byEmail.values()].sort((a, b) => b.cost - a.cost || b.requests - a.requests || a.email.localeCompare(b.email));
  }, [rows]);
  const total = people.reduce((t, p) => ({ requests: t.requests + p.requests, today: t.today + p.today, cost: t.cost + p.cost }), { requests: 0, today: 0, cost: 0 });
  const n = (v: number) => v.toLocaleString('en-US');

  if (people.length === 0) return <p className="text-[14px] text-ink-2">Nobody has used the assistant in the last {USAGE_DAYS} days.</p>;
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="data-table max-sm:[&_td]:px-2! max-sm:[&_th]:px-2!">
        <caption className="sr-only">Assistant use by person, last {USAGE_DAYS} days</caption>
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col" className="num">
              Requests
            </th>
            <th scope="col" className="num hidden sm:table-cell">
              Today
            </th>
            <th scope="col" className="num">
              Est. cost
            </th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => {
            const name = nameOf(p.email);
            return (
              <tr key={p.email}>
                <td>
                  <span className="block font-medium [overflow-wrap:anywhere]">{p.email}</span>
                  {name && <span className="block text-[13px] text-muted">{name}</span>}
                  <span className="block text-[13px] text-muted sm:hidden">{n(p.today)} today</span>
                </td>
                <td className="num">{n(p.requests)}</td>
                <td className="num hidden sm:table-cell">{n(p.today)}</td>
                <td className="num">{formatCost(p.cost)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td>
              Whole team
              <span className="block text-[13px] font-normal text-muted sm:hidden">{n(total.today)} today</span>
            </td>
            <td className="num">{n(total.requests)}</td>
            <td className="num hidden sm:table-cell">{n(total.today)}</td>
            <td className="num">{formatCost(total.cost)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const SubHead = ({ children }: { children: ReactNode }) => <h3 className="mb-2 text-[16px] font-bold leading-tight">{children}</h3>;

/** Admin-only: is the assistant connected, how to set it up, which model it uses, and what it is costing. */
export function AssistantPanel({ nameOf }: { nameOf: (email: string) => string | undefined }) {
  const [state, setState] = useState<AssistantState | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState('');
  const [guideOpen, setGuideOpen] = useState(() => !SET_UP.includes(readChecked() as AssistantState));
  const [usage, setUsage] = useState<AiUsageRow[] | null>(null);
  const [usageProblem, setUsageProblem] = useState<'' | 'no_database' | 'failed'>('');
  const running = useRef(false);

  const loadUsage = useCallback(async () => {
    try {
      setUsage(await getAiUsage(USAGE_DAYS));
      setUsageProblem('');
    } catch (e) {
      // The assistant's part of the database is not there yet (function missing), or the request failed.
      setUsageProblem(/could not find the function|PGRST202|does not exist|schema cache/i.test(errorText(e)) ? 'no_database' : 'failed');
      setUsage(null);
    }
  }, []);

  const check = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setChecking(true);
    try {
      const result = await checkAssistant().catch(() => ({ state: 'unreachable' as const, health: null }));
      setState(result.state);
      setCheckedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
      setGuideOpen(!SET_UP.includes(result.state));
      remember(result.state);
      await loadUsage();
    } finally {
      running.current = false;
      setChecking(false);
    }
  }, [loadUsage]);

  // Pausing (a limit of 0) or un-pausing shows in the status straight away, without checking again.
  const settingsSaved = useCallback(
    (next: AiSettings) => {
      if (state !== 'working' && state !== 'paused') return;
      const now: AssistantState = next.dailyLimit === 0 ? 'paused' : 'working';
      setState(now);
      remember(now);
    },
    [state],
  );

  useEffect(() => {
    // Once someone has checked from this browser, later visits check by themselves.
    if (readChecked()) void check();
    else void loadUsage();
  }, [check, loadUsage]);

  const status: StatusText = state
    ? STATUS[state]
    : { tone: 'idle', title: 'Not checked yet.', next: 'Press Check connection to see whether the assistant is ready to use.' };
  const databaseMissing = state === 'no_database' || usageProblem === 'no_database';

  return (
    <Panel
      id="assistant"
      title={
        <span className="flex items-center gap-2">
          <Sparkles size={18} className="text-brand" />
          Assistant
        </span>
      }
    >
      <p className="mb-3 text-[14px] text-ink-2">
        The assistant answers questions about your projects and can make changes when asked. It runs on Claude, an AI service your company pays for by use.
      </p>

      <div className={cx('flex flex-wrap items-start gap-x-4 gap-y-3 rounded-md px-3 py-3', TONE_BOX[checking && !state ? 'idle' : status.tone])}>
        <div className="flex min-w-0 flex-1 basis-64 gap-2.5" role="status" aria-live="polite" data-assistant-state={checking ? 'checking' : (state ?? 'unchecked')}>
          <span className="mt-0.5 shrink-0">{checking ? <Spinner className="text-muted" /> : <ToneIcon tone={status.tone} />}</span>
          <div className="min-w-0">
            {checking ? (
              <p className="font-semibold text-ink">Checking the connection…</p>
            ) : (
              <>
                <p className="font-semibold text-ink">{status.title}</p>
                <p className="mt-0.5 text-[14px] text-ink-2">{status.next}</p>
                {checkedAt && <p className="mt-1 text-[13px] text-muted">Checked at {checkedAt}.</p>}
              </>
            )}
          </div>
        </div>
        <Button icon={<RefreshCw size={16} />} disabled={checking} onClick={() => void check()}>
          Check connection
        </Button>
      </div>

      <details className="group mt-4 rounded-md border border-line" open={guideOpen} onToggle={(e) => setGuideOpen(e.currentTarget.open)}>
        <summary className="focus-ring flex cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2.5 font-semibold [&::-webkit-details-marker]:hidden">
          <ChevronRight size={16} className="shrink-0 text-muted transition-transform group-open:rotate-90" aria-hidden />
          How to set it up
        </summary>
        <div className="border-t border-line px-3 pb-3.5 pt-1">
          <SetupSteps marked={checking ? [] : (status.steps ?? [])} />
          <p className="mt-3 text-[13.5px] text-ink-2">
            The same steps, with every screen and button named, are in <Code>DEPLOY.md</Code> under “Turn on the assistant”. To turn the assistant off later, delete the <Code>ANTHROPIC_API_KEY</Code> secret or the function.
          </p>
        </div>
      </details>

      <section className="mt-5 border-t border-line pt-4" aria-label="Assistant settings">
        <SubHead>Model and daily limit</SubHead>
        <SettingsForm blocked={databaseMissing} onSaved={settingsSaved} />
      </section>

      <section className="mt-5 border-t border-line pt-4" aria-label="Assistant usage">
        <SubHead>Usage, last {USAGE_DAYS} days</SubHead>
        {usageProblem === 'no_database' ? (
          <p className="text-[14px] text-ink-2">Usage will show here once the database update has been run (step 1 above).</p>
        ) : usageProblem === 'failed' ? (
          <p className="text-[14px] text-ink-2">Usage could not be loaded. Press Check connection to try again.</p>
        ) : usage === null ? (
          <div className="flex items-center gap-2 text-muted">
            <Spinner /> Loading…
          </div>
        ) : (
          <UsageTable rows={usage} nameOf={nameOf} />
        )}
        <p className="mt-2 text-[13px] text-muted">
          The cost is an estimate, worked out from Anthropic's list prices and how much text went back and forth. The real bill is in the Anthropic console at console.anthropic.com.
        </p>
      </section>

      <p className="mt-5 border-t border-line pt-4 text-[13.5px] text-ink-2">
        When someone asks the assistant a question, the question and the project information needed to answer it are sent to Anthropic, the company that makes Claude.
      </p>
    </Panel>
  );
}
