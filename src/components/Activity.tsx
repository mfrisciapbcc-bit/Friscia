import { useState, type FormEvent } from 'react';
import { BadgeCheck, MessageSquare } from 'lucide-react';
import type { AppData, Comment } from '../lib/types';
import { contactById } from '../lib/store';
import { fmtDateTime } from '../lib/format';
import { Avatar, Button, Panel, cx } from './ui';

function Author({ data, id }: { data: AppData; id: string }) {
  const c = contactById(data, id);
  return <span className="font-semibold">{c?.name ?? 'Unknown user'}</span>;
}

export function Responses({ data, comments, onAdd, onMarkOfficial }: { data: AppData; comments: Comment[]; onAdd: (text: string, official: boolean) => void; onMarkOfficial: (id: string) => void }) {
  const [text, setText] = useState('');
  const [official, setOfficial] = useState(false);
  const responses = comments.filter((c) => c.kind === 'response' || c.kind === 'official');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    onAdd(text.trim(), official);
    setText('');
    setOfficial(false);
  };
  return (
    <Panel title={`Responses${responses.length ? ` (${responses.length})` : ''}`}>
      {responses.length === 0 && <p className="mb-3 text-[14px] text-muted">No responses yet.</p>}
      <ol className="flex flex-col gap-3">
        {responses.map((c) => {
          const author = contactById(data, c.authorId);
          return (
            <li key={c.id} className={cx('rounded-md border px-3.5 py-3', c.kind === 'official' ? 'border-ok/50 bg-[color-mix(in_oklab,var(--color-ok)_7%,var(--color-surface))]' : 'border-line')}>
              <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px]">
                <Avatar name={author?.name ?? '?'} size={24} />
                <Author data={data} id={c.authorId} />
                <span className="text-muted">{fmtDateTime(c.date)}</span>
                {c.kind === 'official' ? (
                  <span className="ml-auto inline-flex items-center gap-1 text-[13px] font-semibold text-ok">
                    <BadgeCheck size={16} /> Official response
                  </span>
                ) : (
                  <button type="button" className="focus-ring ml-auto rounded px-1.5 text-[13px] font-semibold text-brand hover:underline" onClick={() => onMarkOfficial(c.id)}>
                    Mark official
                  </button>
                )}
              </div>
              <p className="text-[15px] whitespace-pre-wrap">{c.text}</p>
            </li>
          );
        })}
      </ol>
      <form onSubmit={submit} className="no-print mt-4">
        <label className="label" htmlFor="response-text">
          Add a response
        </label>
        <textarea id="response-text" className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type the answer or a follow-up…" />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[14px]">
            <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={official} onChange={(e) => setOfficial(e.target.checked)} />
            Official response (moves an open RFI to Answered)
          </label>
          <Button type="submit" variant="primary" size="sm" disabled={!text.trim()}>
            Post response
          </Button>
        </div>
      </form>
    </Panel>
  );
}

export function ActivityFeed({ data, comments, onAdd }: { data: AppData; comments: Comment[]; onAdd: (text: string) => void }) {
  const [text, setText] = useState('');
  const items = [...comments.filter((c) => c.kind === 'comment' || c.kind === 'event')].sort((a, b) => b.date.localeCompare(a.date));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    onAdd(text.trim());
    setText('');
  };
  return (
    <Panel title="Comments & activity">
      <form onSubmit={submit} className="no-print mb-4 flex flex-col gap-2 sm:flex-row sm:items-start">
        <label className="sr-only" htmlFor="comment-text">
          Comment
        </label>
        <textarea id="comment-text" className="input min-h-[44px]!" rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a comment…" />
        <Button type="submit" icon={<MessageSquare size={15} />} disabled={!text.trim()}>
          Comment
        </Button>
      </form>
      <ol className="relative flex flex-col gap-3.5 border-l border-line pl-4">
        {items.map((c) => (
          <li key={c.id} className="relative">
            <span className={cx('absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-surface', c.kind === 'event' ? 'bg-line-strong' : 'bg-brand')} aria-hidden />
            {c.kind === 'event' ? (
              <p className="text-[13.5px] text-ink-2">
                <Author data={data} id={c.authorId} /> · {c.text.charAt(0).toLowerCase() + c.text.slice(1)} <span className="text-muted">· {fmtDateTime(c.date)}</span>
              </p>
            ) : (
              <div>
                <p className="text-[13.5px]">
                  <Author data={data} id={c.authorId} /> <span className="text-muted">· {fmtDateTime(c.date)}</span>
                </p>
                <p className="mt-0.5 text-[15px] whitespace-pre-wrap">{c.text}</p>
              </div>
            )}
          </li>
        ))}
      </ol>
    </Panel>
  );
}
