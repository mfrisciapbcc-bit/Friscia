import { Link } from 'react-router';
import type { ToolRecord } from '../lib/types';
import { isOverdue, recordIdent, recordTitle, type ToolDef } from '../lib/tools';
import { fmtShortDate } from '../lib/format';
import { StatusBadge } from './values';
import { cx } from './ui';

export interface ToolItem {
  tool: ToolDef;
  r: ToolRecord;
}

export function ItemRow({ tool, r, projectLabel, note }: ToolItem & { projectLabel?: string; note?: string }) {
  const Icon = tool.icon;
  const due = tool.dueField ? r[tool.dueField] : undefined;
  const overdue = isOverdue(tool, r);
  return (
    <li>
      <Link to={`/p/${r.projectId}/${tool.key}/${r.id}`} className="focus-ring flex items-start gap-3 rounded-md px-2.5 py-2 hover:bg-surface-2">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
          <Icon size={15} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] text-muted">
            {projectLabel && <>{projectLabel} · </>}
            {tool.singular} {recordIdent(tool, r)}
          </span>
          <span className="block truncate font-medium leading-snug">{recordTitle(tool, r)}</span>
          {note && <span className="block text-[13px] text-ink-2">{note}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          {tool.statusField && <StatusBadge tool={tool} value={r[tool.statusField]} />}
          {typeof due === 'string' && due && <span className={cx('text-[12.5px] whitespace-nowrap tnum', overdue ? 'font-semibold text-danger' : 'text-muted')}>{overdue ? 'Overdue · ' : 'Due '}{fmtShortDate(due)}</span>}
        </span>
      </Link>
    </li>
  );
}
