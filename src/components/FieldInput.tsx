import { Plus, Trash2 } from 'lucide-react';
import type { AppData, ToolRecord } from '../lib/types';
import { companyById, projectContacts, projectRecords } from '../lib/store';
import { getTool, recordIdent, recordTitle, type Ctx, type FieldDef } from '../lib/tools';
import { fmtMoney, fmtNumber } from '../lib/format';
import { Button, cx } from './ui';
import { CostCodeInput } from './CostCodeInput';

function contactOptions(data: AppData, projectId: string | undefined, current: unknown) {
  const list = projectContacts(data, projectId);
  if (typeof current === 'string' && current && !list.some((c) => c.id === current)) {
    const extra = data.contacts.find((c) => c.id === current);
    if (extra) list.push(extra);
  }
  const groups = new Map<string, typeof list>();
  for (const c of list) {
    const name = companyById(data, c.companyId)?.name ?? 'Other';
    groups.set(name, [...(groups.get(name) ?? []), c]);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

const toNum = (s: string) => (s === '' ? '' : Number(s));

/**
 * Keeps a typed number within the field's limits. While typing, only limits that a number on its way to
 * a good value can never cross are applied (the highest value, and a lowest value of 0 or less), so the
 * keyboard is never fought; the rest is applied when the person leaves the box.
 */
const clampTo = (field: FieldDef, v: unknown, typing = false): unknown => {
  if (v === '' || v == null || !isFinite(Number(v))) return v;
  let n = Number(v);
  if (field.min !== undefined && (!typing || field.min <= 0)) n = Math.max(field.min, n);
  if (field.max !== undefined && (!typing || field.max >= 0)) n = Math.min(field.max, n);
  return n === Number(v) ? v : n;
};

/**
 * The least width of each kind of column in a table field. Set as an inline style because the app's
 * global `* { min-width: 0 }` rule outranks Tailwind's min-width utilities, so they never applied and
 * a phone squeezed every box (the cost code picker to a sliver).
 */
const columnMinWidth = (c: FieldDef) => (c.type === 'costCode' ? 250 : c.type === 'text' ? 180 : c.type === 'number' ? 84 : 130);

interface Props {
  field: FieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  ctx: Ctx;
  projectId?: string;
  id: string;
  invalid?: boolean;
  compact?: boolean;
  excludeRecordId?: string;
}

export function FieldInput({ field, value, onChange, ctx, projectId, id, invalid, compact, excludeRecordId }: Props) {
  const cls = cx('input', compact && 'input-sm');
  const common = { id, 'aria-invalid': invalid || undefined } as const;
  const v = value ?? '';

  switch (field.type) {
    case 'textarea':
      return <textarea {...common} className={cls} rows={compact ? 2 : 4} value={String(v)} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} />;
    case 'number':
      return (
        <input
          {...common}
          type="number"
          inputMode="decimal"
          min={field.min}
          max={field.max}
          className={cx(cls, 'tnum')}
          value={v === '' ? '' : String(v)}
          onChange={(e) => onChange(clampTo(field, toNum(e.target.value), true))}
          onBlur={() => clampTo(field, v) !== v && onChange(clampTo(field, v))}
          placeholder={field.placeholder}
        />
      );
    case 'currency':
      return (
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">$</span>
          <input {...common} type="number" inputMode="decimal" step="0.01" className={cx(cls, 'pl-6 tnum')} value={v === '' ? '' : String(v)} onChange={(e) => onChange(toNum(e.target.value))} />
        </div>
      );
    case 'percent':
      return (
        <div className="relative">
          <input
            {...common}
            type="number"
            inputMode="decimal"
            step="0.1"
            min={field.min}
            max={field.max}
            className={cx(cls, 'pr-7 tnum')}
            value={v === '' ? '' : String(v)}
            onChange={(e) => onChange(clampTo(field, toNum(e.target.value), true))}
            onBlur={() => clampTo(field, v) !== v && onChange(clampTo(field, v))}
          />
          <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted">%</span>
        </div>
      );
    case 'date':
      return <input {...common} type="date" className={cls} value={String(v)} onChange={(e) => onChange(e.target.value)} />;
    case 'time':
      return <input {...common} type="time" className={cls} value={String(v)} onChange={(e) => onChange(e.target.value)} />;
    case 'select':
      return (
        <select {...common} className={cls} value={String(v)} onChange={(e) => onChange(e.target.value)}>
          {(!field.required || !v) && <option value="">{compact ? '—' : 'Select…'}</option>}
          {field.options?.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    case 'checkbox':
      return (
        <label className="inline-flex h-10 cursor-pointer items-center gap-2.5 text-[15px]">
          <input id={id} type="checkbox" className="size-[18px] accent-[var(--color-brand)]" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
          {!compact && <span>{field.label}</span>}
        </label>
      );
    case 'contact':
      return (
        <select {...common} className={cls} value={String(v)} onChange={(e) => onChange(e.target.value)}>
          <option value="">{compact ? '—' : 'Select person…'}</option>
          {contactOptions(ctx.data, projectId, value).map(([company, list]) => (
            <optgroup key={company} label={company}>
              {list.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.title ? ` – ${c.title}` : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      );
    case 'contacts': {
      const selected = new Set(Array.isArray(value) ? (value as string[]) : []);
      const groups = contactOptions(ctx.data, projectId, undefined);
      return (
        <div id={id} className="grid max-h-64 gap-x-6 gap-y-1 overflow-y-auto rounded-md border border-line-strong p-3 sm:grid-cols-2">
          {groups.map(([company, list]) => (
            <div key={company} className="mb-1">
              <div className="mb-0.5 text-[12.5px] font-semibold text-muted">{company}</div>
              {list.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-center gap-2 py-0.5 text-[14px]">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--color-brand)]"
                    checked={selected.has(c.id)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(c.id);
                      else next.delete(c.id);
                      onChange([...next]);
                    }}
                  />
                  {c.name}
                </label>
              ))}
            </div>
          ))}
          {!groups.length && <span className="text-[14px] text-muted">Add people to the project directory first.</span>}
        </div>
      );
    }
    case 'company': {
      const list = [...ctx.data.companies].sort((a, b) => a.name.localeCompare(b.name));
      return (
        <select {...common} className={cls} value={String(v)} onChange={(e) => onChange(e.target.value)}>
          <option value="">{compact ? '—' : 'Select company…'}</option>
          {list.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      );
    }
    case 'costCode': {
      // Codes already on this project's budget are offered first, so the item lands on the right budget row.
      const budgetCodes = projectId ? projectRecords(ctx.data, 'budget', projectId).map((b) => (typeof b.costCode === 'string' ? b.costCode : '')) : [];
      return <CostCodeInput id={id} value={typeof v === 'string' ? v : String(v)} onChange={onChange} budgetCodes={budgetCodes} compact={compact} invalid={invalid} />;
    }
    case 'recordRef': {
      const refTool = getTool(field.refTool);
      const list: ToolRecord[] = refTool && projectId ? projectRecords(ctx.data, refTool.key, projectId).filter((r) => r.id !== excludeRecordId) : [];
      return (
        <select {...common} className={cls} value={String(v)} onChange={(e) => onChange(e.target.value)}>
          <option value="">None</option>
          {refTool &&
            list.map((r) => (
              <option key={r.id} value={r.id}>
                {recordIdent(refTool, r)} · {recordTitle(refTool, r)}
              </option>
            ))}
        </select>
      );
    }
    case 'table':
      return <TableEditor field={field} value={value} onChange={onChange} ctx={ctx} projectId={projectId} id={id} />;
    default:
      return <input {...common} className={cls} value={String(v)} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} />;
  }
}

function TableEditor({ field, value, onChange, ctx, projectId, id }: { field: FieldDef; value: unknown; onChange: (v: unknown) => void; ctx: Ctx; projectId?: string; id: string }) {
  const rows = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  const cols = field.columns ?? [];
  const set = (i: number, key: string, v: unknown) => onChange(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  const total = field.rowTotal ? rows.reduce((s, r) => s + field.rowTotal!(r), 0) : null;
  const isMoney = cols.some((c) => c.type === 'currency');
  const fmtTotal = (n: number) => (isMoney ? fmtMoney(n, true) : fmtNumber(n));
  /** The total under a summed column: dollars for a money column, a plain number otherwise. */
  const columnTotal = (c: FieldDef) => {
    const sum = rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0);
    return c.type === 'currency' ? fmtMoney(sum, true) : fmtNumber(sum);
  };

  return (
    <div id={id} className="rounded-md border border-line-strong">
      <div className="overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} className={cx(['number', 'currency'].includes(c.type) && 'num')}>
                  {c.label}
                </th>
              ))}
              {field.rowTotal && <th className="num">{field.rowTotalLabel ?? 'Total'}</th>}
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c.key} className={cx('p-1.5!', c.type === 'number' && 'w-24')} style={{ minWidth: columnMinWidth(c) }}>
                    <FieldInput field={c} value={row[c.key]} onChange={(v) => set(i, c.key, v)} ctx={ctx} projectId={projectId} id={`${id}-${i}-${c.key}`} compact />
                  </td>
                ))}
                {field.rowTotal && <td className="num align-middle! font-semibold">{fmtTotal(field.rowTotal(row))}</td>}
                <td className="w-10 p-1.5! align-middle!">
                  <button type="button" className="focus-ring rounded p-1.5 text-muted hover:bg-danger-soft hover:text-danger" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove row ${i + 1}`}>
                    <Trash2 size={15} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
          {(total !== null || field.sumColumns) && rows.length > 0 && (
            <tfoot>
              <tr>
                {cols.map((c, i) => (
                  <td key={c.key} className={cx(field.sumColumns?.includes(c.key) && 'num')}>
                    {i === 0 ? 'Total' : field.sumColumns?.includes(c.key) ? columnTotal(c) : ''}
                  </td>
                ))}
                {total !== null && <td className="num">{fmtTotal(total)}</td>}
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="border-t border-line p-2">
        <Button size="sm" variant="ghost" icon={<Plus size={15} />} onClick={() => onChange([...rows, Object.fromEntries(cols.map((c) => [c.key, '']))])}>
          Add row
        </Button>
      </div>
    </div>
  );
}
