import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, Link2, RefreshCw, ShieldCheck, Trash2, UserPlus, UsersRound } from 'lucide-react';
import {
  addMember,
  errorText,
  getInvite,
  inviteUrl,
  JOINED_BY_INVITE,
  listMembers,
  newInviteCode,
  removeMember,
  setInvite,
  setMemberRole,
  TEAM_MODE,
  type Invite,
  type Member,
} from '../lib/backend';
import { useStore } from '../lib/store';
import { daysBetween, fmtDate, todayISO } from '../lib/format';
import { Badge, Button, ConfirmButton, EmptyState, PageHeader, Panel } from '../components/ui';
import { Spinner } from '../components/Auth';
import { AssistantPanel } from '../components/team/AssistantPanel';

/** Admin-only: the one link anyone can use to join the team with any email. */
function InviteLinkPanel({ invite, unavailable, onChange }: { invite: Invite | null | undefined; unavailable: boolean; onChange: (code: string | null) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const code = invite?.code ?? '';
  const link = code ? inviteUrl(code) : '';
  const ageDays = invite ? daysBetween(invite.set_at.slice(0, 10), todayISO()) : 0;

  const run = async (next: string | null) => {
    setBusy(true);
    setCopied(false);
    try {
      await onChange(next);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard blocked: select the text so it can be copied by hand.
      input.current?.select();
    }
  };

  return (
    <Panel title={<span className="flex items-center gap-2"><Link2 size={18} className="text-brand" />Invite link</span>}>
      {unavailable ? (
        <p className="text-[14px] text-ink-2">
          Invite links need a database update. Run the latest <span className="font-semibold">supabase/schema.sql</span> in the Supabase SQL Editor (paste it as it is; it keeps your data and your admins), then reload this page.
        </p>
      ) : invite === undefined ? (
        <div className="flex items-center gap-2 text-muted">
          <Spinner /> Loading…
        </div>
      ) : invite && code ? (
        <>
          <p className="mb-3 text-[14px] text-ink-2">
            Send this link to anyone who should join. They create an account with <span className="font-semibold text-ink">any email</span> and they're in right away, with nothing for you to approve.
          </p>
          <div className="flex flex-wrap gap-2">
            <label className="sr-only" htmlFor="invite-link">Invite link</label>
            <input id="invite-link" ref={input} readOnly className="input min-w-[220px] flex-1 font-mono text-[13px]" value={link} onFocus={(e) => e.currentTarget.select()} />
            <Button variant="primary" icon={copied ? <Check size={16} /> : <Copy size={16} />} onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
          <p className="mt-3 rounded-md bg-[color-mix(in_oklab,var(--color-hivis)_20%,var(--color-surface))] px-3 py-2 text-[13.5px] text-ink">
            Anyone who has this link can get in and see every project, so share it only with your own people. When someone leaves, <span className="font-semibold">remove them</span> in the list below: that takes away their access and resets this link. Resetting the link by itself only stops new people joining with the old one.
          </p>
          {ageDays >= 30 && (
            <p className="mt-2 text-[13.5px] text-ink-2">
              This link has been live for {ageDays} days. If everyone has joined, turn it off, or reset it so old copies stop working.
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <ConfirmButton size="sm" tone="plain" label="Reset link" icon={<RefreshCw size={14} />} prompt="The current link stops working. People already on the team stay." confirmLabel="Reset" onConfirm={() => void run(newInviteCode())} />
            <ConfirmButton size="sm" tone="plain" label="Turn off" prompt="Nobody new can join until you turn it back on." confirmLabel="Turn off" onConfirm={() => void run(null)} />
            {busy && <Spinner />}
            <span className="text-[13px] text-muted">
              Last changed {fmtDate(invite.set_at.slice(0, 10))}
              {invite.set_by ? ` by ${invite.set_by}` : ''}
            </span>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 text-[14px] text-ink-2">
            Turn on an invite link to let people join on their own. Anyone who opens it creates an account with any email and gets in right away.
          </p>
          <Button variant="primary" icon={busy ? <Spinner /> : <Link2 size={16} />} disabled={busy} onClick={() => void run(newInviteCode())}>
            Turn on invite link
          </Button>
        </div>
      )}
    </Panel>
  );
}

/** Plain words for the database's refusals. */
function friendly(e: unknown): string {
  const msg = errorText(e);
  if (/has to create their account/i.test(msg)) return 'They need to create their account first. Once they have signed in, come back and make them an admin.';
  if (/at least one admin/i.test(msg)) return 'The team needs at least one admin. Make someone else an admin first.';
  return msg;
}

export function Team() {
  const { team, data } = useStore();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invite, setInviteState] = useState<Invite | null | undefined>(undefined);
  const [inviteUnavailable, setInviteUnavailable] = useState(false);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const isAdmin = !!team?.isAdmin;

  const load = useCallback(async () => {
    try {
      setMembers(await listMembers());
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  /** Returns the invite as it now stands in the database (null when off or unavailable). */
  const loadInvite = useCallback(async (): Promise<Invite | null> => {
    try {
      const inv = await getInvite();
      setInviteState(inv);
      setInviteUnavailable(false);
      return inv;
    } catch (e) {
      // The database hasn't been updated with invite links yet (function missing).
      if (/could not find the function|PGRST202|does not exist/i.test(errorText(e))) setInviteUnavailable(true);
      else setError(errorText(e));
      setInviteState(null);
      return null;
    }
  }, []);

  useEffect(() => {
    if (!TEAM_MODE || !isAdmin) return;
    void load();
    void loadInvite();
  }, [load, loadInvite, isAdmin]);

  if (!team) {
    return (
      <div className="max-w-3xl">
        <PageHeader icon={<UsersRound size={28} />} title="Team" />
        <Panel>
          <EmptyState icon={<UsersRound size={22} />} title="Team access isn't turned on">
            This copy of the app saves data in this browser only. Connect it to a shared database to give your team logins: see DEPLOY.md in the project.
          </EmptyState>
        </Panel>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="max-w-3xl">
        <PageHeader icon={<UsersRound size={28} />} title="Team" />
        <Panel>
          <p className="text-[15px]">
            You're on the team as <span className="font-semibold">{team.email}</span>.
          </p>
          <p className="mt-1 text-[14px] text-ink-2">Only admins can invite or remove people. Ask an admin if someone needs access.</p>
        </Panel>
      </div>
    );
  }

  const changeInvite = async (code: string | null) => {
    setError('');
    setNotice('');
    try {
      await setInvite(code);
      await loadInvite();
    } catch (x) {
      setError(friendly(x));
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return setError('Enter a valid email address.');
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const already = members?.some((m) => m.email === clean);
      await addMember(clean, team.email);
      setEmail('');
      setNotice(already ? `${clean} is already on the team.` : `Added ${clean}. They open the site, choose "Create an account", and sign up with this email.`);
      await load();
    } catch (x) {
      setError(friendly(x));
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (m: Member, role: Member['role']) => {
    setError('');
    setNotice('');
    try {
      await setMemberRole(m.email, role);
      setNotice(role === 'admin' ? `${m.email} is now an admin.` : `${m.email} is no longer an admin.`);
      await load();
    } catch (x) {
      setError(friendly(x));
    }
  };

  const remove = async (m: Member) => {
    setError('');
    setNotice('');
    const before = invite?.code ?? '';
    try {
      await removeMember(m.email);
      // The database resets the invite link in the same step as the removal. Fetch the new one.
      let now = await loadInvite();
      if (now?.code && before && now.code === before) {
        // An older database that doesn't reset the link by itself: do it from here.
        await setInvite(newInviteCode());
        now = await loadInvite();
      }
      setNotice(
        now?.code && now.code !== before
          ? `Removed ${m.email}. The invite link was reset so the old one can't be used to get back in. Copy the new link above for anyone who still needs to join.`
          : `Removed ${m.email}.`,
      );
      await load();
    } catch (x) {
      setError(friendly(x));
      void load();
    }
  };

  const admins = members?.filter((m) => m.role === 'admin').length ?? 0;
  const directoryName = (em: string) => data.contacts.find((c) => c.email?.trim().toLowerCase() === em)?.name;

  return (
    <div className="max-w-3xl">
      <PageHeader icon={<UsersRound size={28} />} title="Team" meta={<span>People who can sign in and see every project.</span>} />

      <div className="flex flex-col gap-5">
        <InviteLinkPanel invite={invite} unavailable={inviteUnavailable} onChange={changeInvite} />

        <Panel title="Or add one person by email">
          <form onSubmit={add} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end" noValidate>
            <div>
              <label className="label" htmlFor="new-member">Email</label>
              <input id="new-member" type="email" className="input" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <Button type="submit" icon={busy ? <Spinner /> : <UserPlus size={16} />} disabled={busy}>
              Add to team
            </Button>
          </form>
          <p className="mt-3 text-[13.5px] text-ink-2">
            For when you'd rather not hand out the invite link. They open the site, choose <span className="font-semibold">Create an account</span>, and sign up with this same email. Ask them to do it soon: until they do, the spot belongs to whoever signs up with that email first.
          </p>
        </Panel>

        {error && <p className="rounded-md bg-danger-soft px-3 py-2 text-[14px] font-semibold text-danger" role="alert">{error}</p>}
        {notice && <p className="rounded-md bg-brand-soft px-3 py-2 text-[14px] text-ink" role="status">{notice}</p>}

        <Panel title={`Members${members ? ` (${members.length})` : ''}`} bodyClass="p-0">
          {!members ? (
            <div className="flex items-center gap-2 px-4 py-6 text-muted">
              <Spinner /> Loading…
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {members.map((m) => {
                const isMe = m.email === team.email;
                const name = directoryName(m.email);
                const lastAdmin = m.role === 'admin' && admins <= 1;
                return (
                  <li key={m.email} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium break-all">{m.email}</span>
                        {m.role === 'admin' && (
                          <Badge tone="blue">
                            <ShieldCheck size={12} /> Admin
                          </Badge>
                        )}
                        {isMe && <Badge tone="gray">You</Badge>}
                      </div>
                      <div className="text-[13px] text-muted">
                        {name ? `${name} in the directory` : 'Not in the directory yet'} · {m.added_by === JOINED_BY_INVITE ? 'joined with the invite link' : 'added'} {fmtDate(m.added_at.slice(0, 10))}
                      </div>
                    </div>
                    {!isMe && (
                      <div className="flex flex-wrap items-center gap-2">
                        {m.role === 'admin' ? (
                          !lastAdmin && (
                            <Button size="sm" onClick={() => void changeRole(m, 'member')}>
                              Remove admin
                            </Button>
                          )
                        ) : (
                          <ConfirmButton
                            size="sm"
                            tone="plain"
                            label="Make admin"
                            icon={<ShieldCheck size={14} />}
                            prompt="Admins can invite and remove anyone. Sure this account is theirs?"
                            confirmLabel="Make admin"
                            onConfirm={() => void changeRole(m, 'admin')}
                          />
                        )}
                        {!lastAdmin && <ConfirmButton size="sm" label="Remove" icon={<Trash2 size={14} />} prompt="Remove access?" confirmLabel="Remove" onConfirm={() => void remove(m)} />}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
        <p className="text-[13px] text-muted">
          Members can use every tool on every project. Admins can also invite and remove people. Someone has to create their account before you can make them an admin.
        </p>

        <AssistantPanel nameOf={directoryName} />
      </div>
    </div>
  );
}
