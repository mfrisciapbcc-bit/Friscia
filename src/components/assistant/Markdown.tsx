import { memo, type ReactNode } from 'react';
import { parseBlocks, type Block, type Inline } from '../../assistant/markdown';

/**
 * Draws an answer. Every piece becomes an ordinary React element, so nothing the model writes can
 * run as HTML. Links to pages of the app go through `onOpen` (the router); web links open in a new
 * tab; anything else was already reduced to plain words by the reader.
 */
function inline(nodes: Inline[], onOpen: (to: string) => void, key = ''): ReactNode[] {
  return nodes.map((n, i) => {
    const k = `${key}${i}`;
    switch (n.t) {
      case 'text':
        return n.text;
      case 'bold':
        return (
          <strong key={k} className="font-semibold text-ink">
            {inline(n.kids, onOpen, `${k}-`)}
          </strong>
        );
      case 'em':
        return <em key={k}>{inline(n.kids, onOpen, `${k}-`)}</em>;
      case 'code':
        return (
          <code key={k} className="rounded bg-surface-2 px-1 py-0.5 text-[0.92em]">
            {n.text}
          </code>
        );
      case 'link':
        if (n.to !== undefined) {
          const to = n.to;
          return (
            <a
              key={k}
              href={`#${to}`}
              className="focus-ring rounded-sm font-semibold text-brand underline decoration-1 underline-offset-2 hover:text-brand-strong"
              onClick={(e) => {
                // Let people open a link in a new tab the usual way; otherwise move the page behind the panel.
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                onOpen(to);
              }}
            >
              {inline(n.kids, onOpen, `${k}-`)}
            </a>
          );
        }
        return (
          <a key={k} href={n.href} target="_blank" rel="noopener noreferrer" className="focus-ring rounded-sm text-brand underline decoration-1 underline-offset-2 hover:text-brand-strong">
            {inline(n.kids, onOpen, `${k}-`)}
          </a>
        );
    }
  });
}

function block(b: Block, onOpen: (to: string) => void, key: string): ReactNode {
  switch (b.t) {
    case 'p':
      return (
        <p key={key} className="whitespace-pre-line">
          {inline(b.kids, onOpen)}
        </p>
      );
    case 'heading':
      return (
        <p key={key} className="font-semibold text-ink">
          {inline(b.kids, onOpen)}
        </p>
      );
    case 'pre':
      return (
        <pre key={key} className="overflow-x-auto rounded-md bg-surface-2 px-2.5 py-2 text-[13px] whitespace-pre-wrap">
          {b.text}
        </pre>
      );
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i} className="whitespace-pre-line">
          {inline(it.kids, onOpen)}
          {it.sub ? <div className="mt-1">{block(it.sub, onOpen, 'sub')}</div> : null}
        </li>
      ));
      return b.ordered ? (
        <ol key={key} start={b.start} className="list-decimal space-y-1 pl-5 marker:text-muted">
          {items}
        </ol>
      ) : (
        <ul key={key} className="list-disc space-y-1 pl-5 marker:text-muted">
          {items}
        </ul>
      );
    }
    case 'table':
      return (
        <div key={key} className="overflow-x-auto rounded-md border border-line" tabIndex={0} role="group" aria-label="Table">
          <table className="w-full border-collapse text-left text-[13.5px]">
            <thead>
              <tr className="bg-surface-2">
                {b.head.map((c, i) => (
                  <th key={i} scope="col" className="border-b border-line px-2.5 py-1.5 font-semibold text-ink-2">
                    {inline(c, onOpen)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, r) => (
                <tr key={r} className="border-b border-line last:border-0">
                  {row.map((c, i) => (
                    <td key={i} className="px-2.5 py-1.5 align-top">
                      {inline(c, onOpen)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

export const Markdown = memo(function Markdown({ text, onOpen }: { text: string; onOpen: (to: string) => void }) {
  return <div className="space-y-2.5 break-words">{parseBlocks(text).map((b, i) => block(b, onOpen, String(i)))}</div>;
});
