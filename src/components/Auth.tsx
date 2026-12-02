import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { LoaderCircle, LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import { APP_NAME } from '../config';
import { checkMembership, errorText, supabase, TEAM_MODE } from '../lib/backend';
import type { TeamInfo } from '../lib/store';
import { Button, cx } from './ui';

type Phase = 'starting' | 'signedOut' | 'checking' | 'notMember' | 'setupNeeded' | 'error' | 'ready';

function Mark() {
  return (
    <svg width="34" height="34" viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="6" fill="#1f45c8" />
      <path d="M6 24h20M9 24V13l7-5 7 5v11" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M14 24v-6h4v6" fill="#f5c400" />
    </svg>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col">
      <div className="h-2 bg-chrome" aria-hidden />
      <main className="flex flex-1 items-start justify-center px-4 pt-[12vh] pb-16">
        <div className="w-full max-w-[420px]">
          <div className="mb-6 flex items-center gap-2.5">
            <Mark />
            <span className="font-display text-[26px] font-bold">{APP_NAME}</span>
          </div>
          <div className="rounded-xl border border-line bg-surface p-6 shadow-sm">{children}</div>
        </div>
      </main>
    </div>
  );
}

function SignIn() {
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (!email.trim() || !password) return setError('Enter your email and password.');
    if (mode === 'up') {
      if (password.length < 8) return setError('Use at least 8 characters for your password.');
      if (password !== confirm) return setError("The two passwords don't match.");
    }
    setBusy(true);
    try {
      if (mode === 'in') {
        const { error: err } = await supabase!.auth.signInWithPassword({ email: email.trim(), password });
        if (err) setError(/invalid login/i.test(err.message) ? 'That email and password don’t match an account.' : /not confirmed/i.test(err.message) ? 'This account hasn’t been confirmed yet. Ask your admin to confirm it in Supabase.' : err.message);
      } else {
        const { data, error: err } = await supabase!.auth.signUp({ email: email.trim(), password });
        if (err) setError(/already registered/i.test(err.message) ? 'An account with this email already exists. Sign in instead.' : err.message);
        else if (!data.session) setNotice('Account created. Before you can sign in it has to be confirmed: check your email, or ask your admin to confirm it in Supabase.');
      }
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <h1 className="text-[26px] leading-tight font-bold">{mode === 'in' ? 'Sign in' : 'Create your account'}</h1>
      <p className="mt-1 mb-5 text-[14px] text-ink-2">
        {mode === 'in' ? 'Use the email your admin added to the team.' : 'Your email must already be on the team list. Ask your admin to add it first.'}
      </p>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div>
          <label className="label" htmlFor="login-email">Email</label>
          <input id="login-email" type="email" autoComplete="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="login-password">Password</label>
          <input id="login-password" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} className="input" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {mode === 'up' && (
          <div>
            <label className="label" htmlFor="login-confirm">Confirm password</label>
            <input id="login-confirm" type="password" autoComplete="new-password" className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
        )}
        {error && <p className="rounded-md bg-danger-soft px-3 py-2 text-[14px] font-semibold text-danger" role="alert">{error}</p>}
        {notice && <p className="rounded-md bg-brand-soft px-3 py-2 text-[14px] text-ink" role="status">{notice}</p>}
        <Button type="submit" variant="primary" disabled={busy} className="w-full">
          {busy && <LoaderCircle size={16} className="animate-spin" />}
          {mode === 'in' ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <div className="mt-5 border-t border-line pt-4 text-[14px] text-ink-2">
        {mode === 'in' ? (
          <>
            New to the team?{' '}
            <button type="button" className="focus-ring rounded font-semibold text-brand hover:underline" onClick={() => { setMode('up'); setError(''); setNotice(''); }}>
              Create an account
            </button>
            <p className="mt-2 text-[13px] text-muted">Forgot your password? Ask an admin to reset your login. Your work is kept.</p>
          </>
        ) : (
          <>
            Already have an account?{' '}
            <button type="button" className="focus-ring rounded font-semibold text-brand hover:underline" onClick={() => { setMode('in'); setError(''); setNotice(''); }}>
              Sign in
            </button>
          </>
        )}
      </div>
    </Screen>
  );
}

/**
 * In team mode, nothing renders until the person is signed in and their
 * email is on the team list. In single-user mode it renders straight through.
 */
export function AuthGate({ children }: { children: (team: TeamInfo | undefined) => ReactNode }) {
  const [phase, setPhase] = useState<Phase>(TEAM_MODE ? 'starting' : 'ready');
  const [session, setSession] = useState<Session | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState('');

  const check = useCallback(async (s: Session | null) => {
    setSession(s);
    if (!s) return setPhase('signedOut');
    setPhase((p) => (p === 'ready' ? p : 'checking'));
    try {
      const m = await checkMembership();
      setIsAdmin(m.admin);
      setPhase(m.member ? 'ready' : 'notMember');
    } catch (e) {
      const msg = errorText(e);
      setError(msg);
      setPhase(/could not find the function|PGRST202|does not exist/i.test(msg) ? 'setupNeeded' : 'error');
    }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    void supabase.auth.getSession().then(({ data }) => alive && void check(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (!alive) return;
      // Token refreshes keep the same person; only re-check on real changes.
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') void check(s);
      else setSession(s);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [check]);

  const signOut = useCallback(() => {
    void supabase?.auth.signOut();
  }, []);

  if (!TEAM_MODE) return <>{children(undefined)}</>;

  const email = session?.user.email?.toLowerCase() ?? '';

  if (phase === 'starting' || phase === 'checking') {
    return (
      <div className="grid min-h-full place-items-center text-muted" role="status">
        <span className="inline-flex items-center gap-2 text-[15px]">
          <LoaderCircle size={18} className="animate-spin" /> Loading…
        </span>
      </div>
    );
  }
  if (phase === 'signedOut') return <SignIn />;
  if (phase !== 'ready') {
    return (
      <Screen>
        <div className="mb-3 grid size-11 place-items-center rounded-full bg-danger-soft text-danger">
          <ShieldAlert size={22} />
        </div>
        {phase === 'notMember' && (
          <>
            <h1 className="text-[24px] leading-tight font-bold">You're not on the team yet</h1>
            <p className="mt-2 text-[15px] text-ink-2">
              You're signed in as <span className="font-semibold text-ink">{email}</span>, but that email isn't on the team list. Ask an admin to add it on the Team page, then check again.
            </p>
          </>
        )}
        {phase === 'setupNeeded' && (
          <>
            <h1 className="text-[24px] leading-tight font-bold">The database isn't set up yet</h1>
            <p className="mt-2 text-[15px] text-ink-2">
              Run <span className="font-semibold">supabase/schema.sql</span> in the Supabase SQL Editor (see DEPLOY.md), then check again.
            </p>
          </>
        )}
        {phase === 'error' && (
          <>
            <h1 className="text-[24px] leading-tight font-bold">Couldn't reach the database</h1>
            <p className="mt-2 text-[15px] break-words text-ink-2">{error}</p>
          </>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="primary" icon={<RefreshCw size={16} />} onClick={() => void check(session)}>
            Check again
          </Button>
          <Button icon={<LogOut size={16} />} onClick={signOut}>
            Sign out
          </Button>
        </div>
      </Screen>
    );
  }
  return <>{children({ email, isAdmin, signOut })}</>;
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle size={18} className={cx('animate-spin', className)} />;
}
