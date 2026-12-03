import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Check } from 'lucide-react';
import type { AppData, ToolRecord } from '../lib/types';
import { companyById, contactById } from '../lib/store';
import { computedDef, fieldDef, getTool, isOverdue, recordIdent, recordTitle, statusDef, type Ctx, type ToolDef } from '../lib/tools';
import { fmtDate, fmtMoney, fmtNumber } from '../lib/format';
import { Avatar, Badge, cx } from './ui';

export function StatusBadge({ tool, value }: { tool: ToolDef; value: unknown }) {
  if (typeof value !== 'string' || !value) return <span className="text-muted">—</span>;
  const s = statusDef(tool, value);
  return <Badge tone={s?.tone ?? 'gray'}>{value}</Badge>;
}

export function ContactName({ data, id, withCompany = false, hivisIfMe }: { data: AppData; id: unknown; withCompany?: boolean; hivisIfMe?: string }) {
  const c = contactById(data, id);
  if (!c) return <span className="text-muted">—</span>;
  const company = companyById(data, c.companyId);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar name={c.name} size={22} hivis={hivisIfMe === c.id} />
      <span className="min-w-0">
        <span className="block truncate">{c.name}</span>
        {withCompany && company && <span className="block truncate text-[12.5px] text-muted">{company.name}</span>}
      </span>
    </span>
  );
}

/** Plain-text value, used for search and CSV export. */
export function textValue(tool: ToolDef, key: string, r: ToolRecord, ctx: Ctx): string {
  if (key === 'number') return recordIdent(tool, r);
  const comp = computedDef(tool, key);
  if (comp) {
    const v = comp.value(r, ctx);
    if (comp.kind === 'currency') return fmtMoney(v);
    if (comp.kind === 'date') return fmtDate(v);
    if (comp.kind === 'percent') return `${v}%`;
    return v == null ? '' : String(v);
  }
  const f = fieldDef(tool, key);
  const v = r[key];
  if (!f) return v == null ? '' : String(v);
  switch (f.type) {
    case 'contact':
      return contactById(ctx.data, v)?.name ?? '';
    case 'contacts':
      return Array.isArray(v) ? v.map((id) => contactById(ctx.data, id)?.name ?? '').filter(Boolean).join('; ') : '';
    case 'company':
      return companyById(ctx.data, v)?.name ?? '';
    case 'date':
      return fmtDate(v);
    case 'currency':
      return v === '' || v == null ? '' : fmtMoney(v);
    case 'percent':
      return v === '' || v == null ? '' : `${v}%`;
    case 'checkbox':
      return v ? 'Yes' : 'No';
    case 'recordRef': {
      const refTool = getTool(f.refTool);
      const ref = refTool ? (ctx.data.records[refTool.key] ?? []).find((x) => x.id === v) : undefined;
      return ref && refTool ? `${recordIdent(refTool, ref)} ${recordTitle(refTool, ref)}` : '';
    }
    case 'table':
      return Array.isArray(v) ? `${v.length} rows` : '';
    default:
      return v == null ? '' : String(v);
  }
}

/** Sortable raw value for a column. */
export function sortValue(tool: ToolDef, key: string, r: ToolRecord, ctx: Ctx): string | number {
  if (key === 'number') {
    const ident = recordIdent(tool, r);
    return tool.identField ? ident : Number(/(\d+)\s*$/.exec(ident)?.[1] ?? 0);
  }
  const comp = computedDef(tool, key);
  if (comp) {
    const v = comp.value(r, ctx);
    return typeof v === 'number' ? v : String(v ?? '');
  }
  const f = fieldDef(tool, key);
  const v = r[key];
  if (f && ['number', 'currency', 'percent'].includes(f.type)) return Number(v) || 0;
  if (f?.type === 'checkbox') return v ? 1 : 0;
  if (f && ['contact', 'company', 'recordRef', 'contacts'].includes(f.type)) return textValue(tool, key, r, ctx).toLowerCase();
  if (f?.type === 'select' && f.key === tool.statusField && tool.statuses) {
    return tool.statuses.findIndex((s) => s.value === v);
  }
  return typeof v === 'string' ? v.toLowerCase() : v == null ? '' : String(v);
}

export function isNumericColumn(tool: ToolDef, key: string): boolean {
  const comp = computedDef(tool, key);
  if (comp) return comp.kind === 'currency' || comp.kind === 'number' || comp.kind === 'percent';
  const f = fieldDef(tool, key);
  return !!f && ['number', 'currency', 'percent'].includes(f.type);
}

/** Rich cell rendering for list tables and detail panels. */
export function CellValue({ tool, fieldKey, r, ctx, projectId }: { tool: ToolDef; fieldKey: string; r: ToolRecord; ctx: Ctx; projectId: string }): ReactNode {
  if (fieldKey === 'number') return <span className="font-semibold tnum whitespace-nowrap">{recordIdent(tool, r)}</span>;
  const comp = computedDef(tool, fieldKey);
  if (comp) {
    const v = comp.value(r, ctx);
    if (comp.kind === 'currency') return <span className={cx('tnum', Number(v) < 0 && 'text-danger')}>{fmtMoney(v)}</span>;
    if (comp.kind === 'date') {
      const late = typeof v === 'string' && v && v < new Date().toISOString().slice(0, 10) && !['Approved', 'Approved as Noted'].includes(String(r.status));
      return v ? <span className={cx('whitespace-nowrap', late && 'font-semibold text-danger')}>{fmtDate(v)}</span> : <span className="text-muted">—</span>;
    }
    if (comp.kind === 'percent') return <span className="tnum">{String(v)}%</span>;
    if (v === '' || v == null) return <span className="text-muted">—</span>;
    if (comp.kind === 'text') return String(v);
    return <span className="tnum">{fmtNumber(v)}</span>;
  }
  const f = fieldDef(tool, fieldKey);
  const v = r[fieldKey];
  if (!f) return String(v ?? '');
  if (fieldKey === tool.statusField) return <StatusBadge tool={tool} value={v} />;
  if (fieldKey === tool.titleField) return <span className="font-medium text-ink">{recordTitle(tool, r)}</span>;
  if (v === '' || v == null || (Array.isArray(v) && v.length === 0)) return <span className="text-muted">—</span>;
  switch (f.type) {
    case 'contact':
      return <ContactName data={ctx.data} id={v} hivisIfMe={tool.ballInCourt?.(r) === ctx.userId ? ctx.userId : undefined} />;
    case 'company':
      return <span>{companyById(ctx.data, v)?.name ?? '—'}</span>;
    case 'date': {
      const overdue = fieldKey === tool.dueField && isOverdue(tool, r);
      return <span className={cx('whitespace-nowrap', overdue && 'font-semibold text-danger')}>{fmtDate(v)}{overdue && ' · overdue'}</span>;
    }
    case 'currency':
      return <span className={cx('tnum', Number(v) < 0 && 'text-danger')}>{fmtMoney(v)}</span>;
    case 'percent':
      return <span className="tnum">{String(v)}%</span>;
    case 'number':
      return <span className="tnum">{fmtNumber(v)}</span>;
    case 'checkbox':
      return v ? <Check size={16} className="text-ok" aria-label="Yes" /> : <span className="text-muted">—</span>;
    case 'select':
      if (['costImpact', 'scheduleImpact'].includes(fieldKey)) {
        return <Badge tone={v === 'Yes' ? 'red' : v === 'No' ? 'gray' : 'amber'}>{String(v)}</Badge>;
      }
      return <span>{String(v)}</span>;
    case 'recordRef': {
      const refTool = getTool(f.refTool);
      const ref = refTool ? (ctx.data.records[refTool.key] ?? []).find((x) => x.id === v) : undefined;
      if (!ref || !refTool) return <span className="text-muted">—</span>;
      return (
        <Link to={`/p/${projectId}/${refTool.key}/${ref.id}`} className="text-brand hover:underline" onClick={(e) => e.stopPropagation()}>
          {recordIdent(refTool, ref)} · {recordTitle(refTool, ref)}
        </Link>
      );
    }
    default:
      return <span>{textValue(tool, fieldKey, r, ctx)}</span>;
  }
}
