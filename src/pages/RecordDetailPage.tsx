import { useNavigate } from 'react-router';
import { Link } from 'react-router';
import { Pencil, Printer, Trash2 } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { TOOLS, changeOrderTotal, isOverdue, nounLower, recordIdent, recordTitle, tableRows, type FieldDef } from '../lib/tools';
import { companyById, contactById } from '../lib/store';
import type { ToolRecord } from '../lib/types';
import { fmtDate, fmtDateTime, fmtMoney, fmtNumber } from '../lib/format';
import { Attachments } from '../components/Attachments';
import { ActivityFeed, Responses } from '../components/Activity';
import { CellValue, ContactName, StatusBadge, textValue } from '../components/values';
import { Badge, Button, ConfirmButton, KeyValue, PageHeader, Panel, cx } from '../components/ui';
import { NotFound } from './NotFound';

function ReadOnlyTable({ field, rows, ctxData }: { field: FieldDef; rows: Record<string, unknown>[]; ctxData: Parameters<typeof contactById>[0] }) {
  const cols = field.columns ?? [];
  const isMoney = cols.some((c) => c.type === 'currency');
  const fmt = (n: number) => (isMoney ? fmtMoney(n, true) : fmtNumber(n));
  const cell = (c: FieldDef, v: unknown) => {
    if (v === '' || v == null) return <span className="text-muted">—</span>;
    switch (c.type) {
      case 'company':
        return companyById(ctxData, v)?.name ?? '—';
      case 'contact':
        return contactById(ctxData, v)?.name ?? '—';
      case 'date':
        return fmtDate(v);
      case 'currency':
        return fmtMoney(v, true);
      case 'number':
        return fmtNumber(v);
      case 'select':
        return String(v) === 'Open' ? <Badge tone="blue">Open</Badge> : String(v) === 'Closed' ? <Badge tone="green">Closed</Badge> : String(v);
      default:
        return String(v);
    }
  };
  if (!rows.length) return <p className="text-[14px] text-muted">None recorded.</p>;
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="data-table">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} className={cx(['number', 'currency'].includes(c.type) && 'num')}>
                {c.label}
              </th>
            ))}
            {field.rowTotal && <th className="num">{field.rowTotalLabel ?? 'Total'}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c.key} className={cx(['number', 'currency'].includes(c.type) && 'num')}>
                  {cell(c, r[c.key])}
                </td>
              ))}
              {field.rowTotal && <td className={cx('num font-semibold', field.rowTotal(r) < 0 && 'text-danger')}>{fmt(field.rowTotal(r))}</td>}
            </tr>
          ))}
        </tbody>
        {(field.rowTotal || field.sumColumns) && (
          <tfoot>
            <tr>
              {cols.map((c, i) => (
                <td key={c.key} className={cx(field.sumColumns?.includes(c.key) && 'num')}>
                  {i === 0 ? 'Total' : field.sumColumns?.includes(c.key) ? (c.type === 'currency' ? (n: number) => fmtMoney(n, true) : fmtNumber)(rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)) : ''}
                </td>
              ))}
              {field.rowTotal && <td className="num">{fmt(rows.reduce((s, r) => s + field.rowTotal!(r), 0))}</td>}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export function RecordDetailPage() {
  const { project, tool, record, ctx, data, userId, updateRecord, deleteRecord, addComment, updateComment } = useProjectRoute();
  const navigate = useNavigate();
  if (!project || !tool || !record) return <NotFound />;
  const c = ctx(project);
  const r = record;

  const longFields = tool.fields.filter((f) => f.type === 'textarea' && r[f.key]);
  const tableFields = tool.fields.filter((f) => f.type === 'table');
  const detailFields = tool.fields.filter((f) => !['textarea', 'table', 'contacts'].includes(f.type) && f.key !== tool.titleField && f.key !== tool.identField);
  const bic = tool.ballInCourt?.(r);
  const overdue = isOverdue(tool, r);

  // Items in other tools that point at this one.
  const related: { toolKey: string; rec: ToolRecord; via: string }[] = [];
  for (const t of TOOLS) {
    for (const f of t.fields.filter((x) => x.type === 'recordRef' && x.refTool === tool.key)) {
      for (const other of (data.records[t.key] ?? []).filter((x) => x.projectId === project.id && x[f.key] === r.id)) {
        related.push({ toolKey: t.key, rec: other, via: f.label });
      }
    }
  }

  const attendees = Array.isArray(r.attendeeIds) ? (r.attendeeIds as string[]) : [];

  return (
    <div>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-1.5">
            <Link to={`/p/${project.id}`} className="hover:text-ink hover:underline">
              {project.number}
            </Link>
            <span>/</span>
            <Link to={`/p/${project.id}/${tool.key}`} className="hover:text-ink hover:underline">
              {tool.name}
            </Link>
            <span>/</span>
            <span className="font-semibold text-ink-2">{recordIdent(tool, r)}</span>
          </span>
        }
        title={recordTitle(tool, r)}
        meta={
          <>
            {tool.statusField && <StatusBadge tool={tool} value={r[tool.statusField]} />}
            {overdue && <Badge tone="red">Overdue</Badge>}
            {bic && (
              <span className="inline-flex items-center gap-1.5">
                <span className="text-muted">Ball in court</span>
                <ContactName data={data} id={bic} hivisIfMe={userId} />
              </span>
            )}
            {tool.amount && <span className="font-semibold tnum">{fmtMoney(tool.amount(r, c))}</span>}
          </>
        }
        actions={
          <>
            {tool.statusField && tool.statuses && (
              <select
                className="input input-sm w-auto font-semibold"
                aria-label="Change status"
                value={String(r[tool.statusField] ?? '')}
                onChange={(e) => updateRecord(tool.key, r.id, { [tool.statusField!]: e.target.value })}
              >
                {tool.statuses.map((s) => (
                  <option key={s.value}>{s.value}</option>
                ))}
              </select>
            )}
            <Button icon={<Printer size={16} />} onClick={() => window.print()}>
              Print
            </Button>
            <Button variant="primary" icon={<Pencil size={16} />} to={`/p/${project.id}/${tool.key}/${r.id}/edit`}>
              Edit
            </Button>
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-5">
          {longFields.length > 0 && (
            <Panel>
              <div className="flex flex-col gap-4">
                {longFields.map((f) => (
                  <div key={f.key}>
                    <h3 className="mb-1 text-[15px] font-bold text-ink-2">{f.label}</h3>
                    <p className="max-w-[75ch] text-[15.5px] leading-relaxed whitespace-pre-wrap">{String(r[f.key])}</p>
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {tool.responses && (
            <Responses
              data={data}
              comments={r.comments}
              onAdd={(text, official) => {
                if (official) {
                  r.comments.filter((x) => x.kind === 'official').forEach((x) => updateComment(tool.key, r.id, x.id, { kind: 'response' }));
                }
                addComment(tool.key, r.id, text, official ? 'official' : 'response');
                if (official && r.status === 'Open') updateRecord(tool.key, r.id, { status: 'Answered' });
              }}
              onMarkOfficial={(id) => {
                r.comments.filter((x) => x.kind === 'official').forEach((x) => updateComment(tool.key, r.id, x.id, { kind: 'response' }));
                updateComment(tool.key, r.id, id, { kind: 'official' });
              }}
            />
          )}

          {tableFields.map((f) => (
            <Panel key={f.key} title={f.label} actions={<Button size="sm" to={`/p/${project.id}/${tool.key}/${r.id}/edit`} icon={<Pencil size={14} />}>Edit</Button>}>
              <ReadOnlyTable field={f} rows={tableRows(r, f.key)} ctxData={data} />
              {tool.key === 'changeOrders' && f.key === 'lineItems' && (
                <dl className="mt-3 ml-auto grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-[14px] tnum">
                  <dt className="text-muted">Subtotal</dt>
                  <dd className="text-right">{fmtMoney(tableRows(r, 'lineItems').reduce((s, x) => s + (Number(x.qty) || 0) * (Number(x.unitCost) || 0), 0), true)}</dd>
                  <dt className="text-muted">Markup ({Number(r.markupPct) || 0}%)</dt>
                  <dd className="text-right">{fmtMoney(changeOrderTotal(r) - tableRows(r, 'lineItems').reduce((s, x) => s + (Number(x.qty) || 0) * (Number(x.unitCost) || 0), 0), true)}</dd>
                  <dt className="border-t border-line-strong pt-1 font-semibold">Change order total</dt>
                  <dd className={cx('border-t border-line-strong pt-1 text-right font-bold', changeOrderTotal(r) < 0 && 'text-danger')}>{fmtMoney(changeOrderTotal(r), true)}</dd>
                </dl>
              )}
            </Panel>
          ))}

          {attendees.length > 0 && (
            <Panel title={`Attendees (${attendees.length})`}>
              <ul className="grid gap-2 sm:grid-cols-2">
                {attendees.map((id) => (
                  <li key={id}>
                    <ContactName data={data} id={id} withCompany />
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <ActivityFeed data={data} comments={r.comments} onAdd={(text) => addComment(tool.key, r.id, text)} />
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Panel title="Details">
            <KeyValue
              items={[
                { label: tool.identField ? 'Sheet' : 'Number', value: <span className="font-semibold tnum">{recordIdent(tool, r)}</span> },
                ...detailFields.map((f) => ({
                  label: f.label,
                  value: textValue(tool, f.key, r, c) ? <CellValue tool={tool} fieldKey={f.key} r={r} ctx={c} projectId={project.id} /> : '',
                })),
                ...(tool.computed ?? []).map((cd) => ({ label: cd.label, value: <CellValue tool={tool} fieldKey={cd.key} r={r} ctx={c} projectId={project.id} /> })),
                { label: 'Created', value: `${fmtDateTime(r.createdAt)} by ${contactById(data, r.createdById)?.name ?? 'unknown'}` },
                { label: 'Last updated', value: fmtDateTime(r.updatedAt) },
              ]}
            />
          </Panel>

          {related.length > 0 && (
            <Panel title="Related items" bodyClass="p-2">
              <ul>
                {related.map(({ toolKey, rec, via }) => {
                  const t = TOOLS.find((x) => x.key === toolKey)!;
                  return (
                    <li key={rec.id}>
                      <Link to={`/p/${project.id}/${toolKey}/${rec.id}`} className="focus-ring flex items-start justify-between gap-3 rounded-md px-2.5 py-2 hover:bg-surface-2">
                        <span className="min-w-0">
                          <span className="block text-[13px] text-muted">
                            {t.singular} · {via}
                          </span>
                          <span className="block font-medium">
                            {recordIdent(t, rec)} · {recordTitle(t, rec)}
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          {t.statusField && <StatusBadge tool={t} value={rec[t.statusField]} />}
                          {t.amount && <span className="text-[13px] font-semibold tnum">{fmtMoney(t.amount(rec, c))}</span>}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          )}

          <div className="no-print">
            <Attachments items={r.attachments ?? []} onChange={(next) => updateRecord(tool.key, r.id, { attachments: next })} />
          </div>

          <div className="no-print flex justify-end">
            <ConfirmButton
              label={`Delete ${nounLower(tool.singular)}`}
              icon={<Trash2 size={15} />}
              size="sm"
              prompt={`Delete ${recordIdent(tool, r)}?`}
              onConfirm={() => {
                deleteRecord(tool.key, r.id);
                navigate(`/p/${project.id}/${tool.key}`, { replace: true });
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
