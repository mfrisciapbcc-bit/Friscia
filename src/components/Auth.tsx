import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { LoaderCircle, LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import { APP_NAME } from '../config';
import { captureInviteFromUrl, checkMembership, clearPendingInvite, errorText, isInviteHash, joinTeam, pendingInvite, supabase, TEAM_MODE } from '../lib/backend';
import type { TeamInfo } from '../lib/store';
import { Button, cx } from './ui';

type Phase = 'starting' | 'signedOut' | 'checking' | 'notMember' | 'setupNeeded' | 'error' | 'ready';
/** What happened to the invite link this person arrived with, if any. */
type InviteProblem = '' | 'invalid' | 'unavailable';

// Opened from an invite link? Remember the code before anything else touches the URL.
if (TEAM_MODE) captureInviteFromUrl();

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

function SignIn({ invited }: { invited: boolean }) {
  const [mode, setMode] = useState<'in' | 'up'>(invited ? 'up' : 'in');
  const [name, setName] = useState('');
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
    if (mode === 'up' && !name.trim()) return setError('Enter your name.');
    if (!email.trim() || !password) return setError('Enter your email and password.');
    if (mode === 'up') {
      if (password.length < 8) return setError('Use at least 8 characters for your password.');
      if (password !== confirm) return setError("The two passwords don't match.");
    }
    // The invite is only remembered for an hour. If this page sat open longer, say so now
    // rather than creating an account that then isn't on the team.
    if (invited && !pendingInvite()) return setError('This invite page has been open for more than an hour. Open the invite link again, then create your account.');
    setBusy(true);
    try {
      if (mode === 'in') {
        const { error: err } = await supabase!.auth.signInWithPassword({ email: email.trim(), password });
        if (err) setError(/invalid login/i.test(err.message) ? 'That email and password don’t match an account.' : /not confirmed/i.test(err.message) ? 'This account hasn’t been confirmed yet. Ask your admin to confirm it in Supabase.' : err.message);
      } else {
        const { data, error: err } = await supabase!.auth.signUp({ email: email.trim(), password, options: { data: { full_name: name.trim() } } });
        if (err) setError(/already registered/i.test(err.message) ? 'An account with this email already exists. Sign in instead.' : err.message);
        else if (!data.session) setNotice('Account created. Before you can sign in it has to be confirmed: check your email, or ask your admin to confirm it in Supabase.');
      }
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  };

  const switchTo = (m: 'in' | 'up') => {
    setMode(m);
    setError('');
    setNotice('');
  };

  return (
    <Screen>
      <h1 className="text-[26px] leading-tight font-bold">{mode === 'in' ? 'Sign in' : invited ? 'Join your team' : 'Create your account'}</h1>
      <p className="mt-1 mb-5 text-[14px] text-ink-2">
        {invited
          ? mode === 'up'
            ? 'You’ve been invited. Create your account with any email and you’re in.'
            : 'Sign in and you’ll be added to the team.'
          : mode === 'in'
            ? 'Use the email and password you signed up with.'
            : 'You need an invite link from your admin, or your email already added to the team.'}
      </p>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {mode === 'up' && (
          <div>
            <label className="label" htmlFor="login-name">Your name</label>
            <input id="login-name" autoComplete="name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="First and last name" />
          </div>
        )}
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
          {mode === 'in' ? 'Sign in' : invited ? 'Create account and join' : 'Create account'}
        </Button>
      </form>
      <div className="mt-5 border-t border-line pt-4 text-[14px] text-ink-2">
        {mode === 'in' ? (
          <>
            New to the team?{' '}
            <button type="button" className="focus-ring rounded font-semibold text-brand hover:underline" onClick={() => switchTo('up')}>
              Create an account
            </button>
            <p className="mt-2 text-[13px] text-muted">Forgot your password? Ask an admin to reset your login. Your work is kept.</p>
          </>
        ) : (
          <>
            Already have an account?{' '}
            <button type="button" className="focus-ring rounded font-semibold text-brand hover:underline" onClick={() => switchTo('in')}>
              Sign in
            </button>
          </>
        )}
      </div>
    </Screen>
  );
}

/**
 * In team mode, nothing renders until the person is signed in and on the
 * team: either an admin added their email, or they arrived with the team's
 * invite link. In single-user mode it renders straight through.
 */
export function AuthGate({ children }: { children: (team: TeamInfo | undefined) => ReactNode }) {
  const [phase, setPhase] = useState<Phase>(TEAM_MODE ? 'starting' : 'ready');
  const [session, setSession] = useState<Session | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState('');
  const [inviteProblem, setInviteProblem] = useState<InviteProblem>('');
  const [, setInviteTick] = useState(0);

  const check = useCallback(async (s: Session | null) => {
    setSession(s);
    if (!s) return setPhase('signedOut');
    setPhase((p) => (p === 'ready' ? p : 'checking'));
    try {
      let { member, admin } = await checkMembership();
      const code = pendingInvite();
      let problem: InviteProblem = '';
      if (!member && code) {
        try {
          member = await joinTeam(code);
          if (member) admin = false;
          else problem = 'invalid';
        } catch {
          problem = 'unavailable'; // older database without invite links, or a network hiccup: keep the code to retry
        }
      }
      // The code has done its job (or is dead): don't leave it in this browser.
      if (member || problem === 'invalid') clearPendingInvite();
      // A later re-check with no code in hand must not wipe an earlier "that link no longer works".
      if (member || code) setInviteProblem(problem);
      setIsAdmin(admin);
      setPhase(member ? 'ready' : 'notMember');
    } catch (e) {
      const msg = errorText(e);
      setError(msg);
      const next: Phase = /could not find the function|PGRST202|does not exist/i.test(msg) ? 'setupNeeded' : 'error';
      // Already in the app: a failed background re-check (tab refocus, network blip) must not
      // tear the app down and lose what the person was typing. Only a definite "not a member" does.
      setPhase((p) => (p === 'ready' ? p : next));
    }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    void supabase.auth.getSession().then(({ data }) => alive && void check(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (!alive) return;
      // Token refreshes keep the same person; only re-check on real changes.
      // Deferred so no database call runs while the auth client is mid-update.
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') window.setTimeout(() => alive && void check(s), 0);
      else setSession(s);
    });
    // An invite link pasted into a tab that already has the app open only changes the "#" part,
    // so the page doesn't reload: pick the code up here and go again from the home page.
    const onHashChange = () => {
      if (!isInviteHash(window.location.hash)) return;
      const captured = captureInviteFromUrl();
      window.location.hash = '/';
      setInviteTick((n) => n + 1); // redraw: a signed-out tab switches to the "Join your team" form
      if (captured) void supabase!.auth.getSession().then(({ data }) => alive && void check(data.session));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [check]);

  const signOut = useCallback(() => {
    void supabase?.auth.signOut();
  }, []);

  if (!TEAM_MODE) return <>{children(undefined)}</>;

  const email = session?.user.email?.toLowerCase() ?? '';
  const meta = (session?.user.user_metadata ?? {}) as { full_name?: unknown; name?: unknown };
  const name = typeof meta.full_name === 'string' ? meta.full_name : typeof meta.name === 'string' ? meta.name : '';

  if (phase === 'starting' || phase === 'checking') {
    return (
      <div className="grid min-h-full place-items-center text-muted" role="status">
        <span className="inline-flex items-center gap-2 text-[15px]">
          <LoaderCircle size={18} className="animate-spin" /> Loading…
        </span>
      </div>
    );
  }
  if (phase === 'signedOut') {
    const invited = !!pendingInvite();
    return <SignIn key={invited ? 'invited' : 'plain'} invited={invited} />;
  }
  if (phase !== 'ready') {
    return (
      <Screen>
        <div className="mb-3 grid size-11 place-items-center rounded-full bg-danger-soft text-danger">
          <ShieldAlert size={22} />
        </div>
        {phase === 'notMember' && inviteProblem === 'invalid' && (
          <>
            <h1 className="text-[24px] leading-tight font-bold">That invite link no longer works</h1>
            <p className="mt-2 text-[15px] text-ink-2">
              You're signed in as <span className="font-semibold text-ink">{email}</span>, but the invite link you used has been reset or turned off. Ask an admin for the current link and open it. Your account is ready, so you won't need to sign up again.
            </p>
          </>
        )}
        {phase === 'notMember' && inviteProblem === 'unavailable' && (
          <>
            <h1 className="text-[24px] leading-tight font-bold">Couldn't use the invite link</h1>
            <p className="mt-2 text-[15px] text-ink-2">
              You're signed in as <span className="font-semibold text-ink">{email}</span>, but the invite couldn't be checked just now. Try again in a moment. If it keeps happening, tell your admin.
            </p>
          </>
        )}
        {phase === 'notMember' && !inviteProblem && (
          <>
            <h1 className="text-[24px] leading-tight font-bold">You're not on the team yet</h1>
            <p className="mt-2 text-[15px] text-ink-2">
              You're signed in as <span className="font-semibold text-ink">{email}</span>, but that email isn't on the team. Ask an admin for the invite link and open it, or ask them to add your email on the Team page.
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
            {inviteProblem === 'unavailable' ? 'Try again' : 'Check again'}
          </Button>
          <Button icon={<LogOut size={16} />} onClick={signOut}>
            Sign out
          </Button>
        </div>
      </Screen>
    );
  }
  return <>{children({ email, accountId: session?.user.id, name, isAdmin, signOut })}</>;
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle size={18} className={cx('animate-spin', className)} />;
}
