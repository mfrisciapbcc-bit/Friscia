import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck, Trash2, UserPlus, UsersRound } from 'lucide-react';
import { addMember, errorText, listMembers, removeMember, TEAM_MODE, type Member } from '../lib/backend';
import { useStore } from '../lib/store';
import { fmtDate } from '../lib/format';
import { Badge, Button, ConfirmButton, EmptyState, PageHeader, Panel } from '../components/ui';
import { Spinner } from '../components/Auth';

export function Team() {
  const { team, data } = useStore();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Member['role']>('member');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setMembers(await listMembers());
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    if (TEAM_MODE) void load();
  }, [load]);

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

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return setError('Enter a valid email address.');
    setBusy(true);
    setError('');
    try {
      await addMember(clean, role, team.email);
      setEmail('');
      setRole('member');
      await load();
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (m: Member) => {
    setError('');
    try {
      await removeMember(m.email);
      await load();
    } catch (x) {
      setError(errorText(x));
    }
  };

  const admins = members?.filter((m) => m.role === 'admin').length ?? 0;
  const directoryName = (em: string) => data.contacts.find((c) => c.email?.trim().toLowerCase() === em)?.name;

  return (
    <div className="max-w-3xl">
      <PageHeader icon={<UsersRound size={28} />} title="Team" meta={<span>People who can sign in and see every project.</span>} />

      <div className="flex flex-col gap-5">
        {team.isAdmin ? (
          <Panel title="Add someone">
            <form onSubmit={add} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px_auto] sm:items-end" noValidate>
              <div>
                <label className="label" htmlFor="new-member">Email</label>
                <input id="new-member" type="email" className="input" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="new-role">Access</label>
                <select id="new-role" className="input" value={role} onChange={(e) => setRole(e.target.value as Member['role'])}>
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <Button type="submit" variant="primary" icon={busy ? <Spinner /> : <UserPlus size={16} />} disabled={busy}>
                Add to team
              </Button>
            </form>
            <p className="mt-3 text-[13.5px] text-ink-2">
              Then send them the site link. They choose <span className="font-semibold">Create an account</span> and sign up with this same email. Members can use every tool; admins can also add and remove people.
            </p>
          </Panel>
        ) : (
          <Panel>
            <p className="text-[14px] text-ink-2">Only admins can add or remove people. Ask an admin if someone needs access.</p>
          </Panel>
        )}

        {error && <p className="rounded-md bg-danger-soft px-3 py-2 text-[14px] font-semibold text-danger" role="alert">{error}</p>}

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
                        {name ? `${name} in the directory` : 'Not in the directory yet'} · added {fmtDate(m.added_at.slice(0, 10))}
                      </div>
                    </div>
                    {team.isAdmin && !isMe && !(m.role === 'admin' && admins <= 1) && (
                      <ConfirmButton size="sm" label="Remove" icon={<Trash2 size={14} />} prompt="Remove access?" confirmLabel="Remove" onConfirm={() => void remove(m)} />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
