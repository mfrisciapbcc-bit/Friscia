import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useProjectRoute } from '../lib/hooks';
import type { FieldDef } from '../lib/tools';
import { nounLower, recordIdent } from '../lib/tools';
import { FieldInput } from '../components/FieldInput';
import { Button, PageHeader, Panel, cx } from '../components/ui';
import { NotFound } from './NotFound';

const spanClass = { 2: 'sm:col-span-2', 3: 'sm:col-span-3', 4: 'sm:col-span-4', 6: 'sm:col-span-6' } as const;

function isEmpty(v: unknown): boolean {
  return v === '' || v == null || (Array.isArray(v) && v.length === 0);
}

export function RecordFormPage({ mode }: { mode: 'new' | 'edit' }) {
  const { project, tool, record, ctx, createRecord, updateRecord } = useProjectRoute();
  const navigate = useNavigate();
  const c = project ? ctx(project) : undefined;

  const initial = useMemo(() => {
    if (!tool || !c) return {};
    if (mode === 'edit' && record) return Object.fromEntries(tool.fields.map((f) => [f.key, record[f.key] ?? '']));
    return Object.fromEntries(tool.fields.map((f) => [f.key, f.defaultValue ? f.defaultValue(c) : f.type === 'table' || f.type === 'contacts' ? [] : f.type === 'checkbox' ? false : '']));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool?.key, record?.id, mode]);

  const [values, setValues] = useState<Record<string, unknown>>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (!project || !tool || !c || (mode === 'edit' && !record)) return <NotFound />;

  const sections = new Map<string, FieldDef[]>();
  for (const f of tool.fields) {
    if (f.readOnly && mode === 'new') continue;
    const s = f.section ?? 'General';
    sections.set(s, [...(sections.get(s) ?? []), f]);
  }

  const set = (key: string, v: unknown) => {
    setValues((prev) => ({ ...prev, [key]: v }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    for (const f of tool.fields) if (f.required && isEmpty(values[f.key])) errs[f.key] = `${f.label} is required`;
    if (tool.key === 'schedule' && values.startDate && values.endDate && String(values.endDate) < String(values.startDate)) errs.endDate = 'Finish must be on or after start';
    setErrors(errs);
    if (Object.values(errs).some(Boolean)) {
      const first = tool.fields.find((f) => errs[f.key]);
      if (first) document.getElementById(`f-${first.key}`)?.focus();
      return;
    }
    // Drop blank table rows.
    const clean = { ...values };
    for (const f of tool.fields) {
      if (f.type === 'table' && Array.isArray(clean[f.key])) {
        clean[f.key] = (clean[f.key] as Record<string, unknown>[]).filter((row) => Object.values(row).some((x) => !isEmpty(x)));
      }
    }
    if (mode === 'new') {
      const r = createRecord(tool.key, project.id, clean);
      navigate(`/p/${project.id}/${tool.key}/${r.id}`, { replace: true });
    } else if (record) {
      // Save only what was changed here, so a change someone else made while this form was open
      // (an invoice added on the Budget page, say) is not overwritten with this form's older copy.
      const changed = Object.fromEntries(Object.entries(clean).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(initial[k])));
      // A new status stamps its date (Submitted, Closed...) unless the patch carries one. Keep the date
      // this form shows, even if it was not touched, rather than let today's date replace it.
      const dateKey = tool.statusField && tool.statusField in changed ? tool.statusDates?.[String(changed[tool.statusField])] : undefined;
      if (dateKey && !(dateKey in changed) && !isEmpty(clean[dateKey])) changed[dateKey] = clean[dateKey];
      updateRecord(tool.key, record.id, changed);
      navigate(`/p/${project.id}/${tool.key}/${record.id}`, { replace: true });
    }
  };

  const cancelTo = mode === 'edit' && record ? `/p/${project.id}/${tool.key}/${record.id}` : `/p/${project.id}/${tool.key}`;
  const errorCount = Object.values(errors).filter(Boolean).length;

  return (
    <form onSubmit={onSubmit} noValidate>
      <PageHeader
        eyebrow={`${project.number} · ${tool.name}`}
        title={mode === 'new' ? `New ${nounLower(tool.singular)}` : `Edit ${recordIdent(tool, record!)}`}
        meta={mode === 'new' && !tool.identField ? <span>Will be numbered automatically.</span> : undefined}
        actions={
          <>
            <Button to={cancelTo}>Cancel</Button>
            <Button type="submit" variant="primary">
              {mode === 'new' ? `Create ${nounLower(tool.singular)}` : 'Save changes'}
            </Button>
          </>
        }
      />
      {errorCount > 0 && (
        <div className="mb-4 rounded-md border border-danger/40 bg-danger-soft px-4 py-2.5 text-[14px] font-semibold text-danger" role="alert">
          Fill in the {errorCount === 1 ? 'highlighted field' : `${errorCount} highlighted fields`} to save.
        </div>
      )}
      <div className="flex flex-col gap-5">
        {[...sections.entries()].map(([section, fields]) => (
          <Panel key={section} title={section}>
            <div className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-6">
              {fields.map((f) => {
                const span = f.span ?? (f.type === 'textarea' || f.type === 'table' || f.type === 'contacts' ? 6 : 2);
                return (
                  <div key={f.key} className={cx(spanClass[span])}>
                    {f.type !== 'checkbox' && (
                      <label className="label" htmlFor={`f-${f.key}`}>
                        {f.label}
                        {f.required && <span className="text-danger"> *</span>}
                      </label>
                    )}
                    {f.type === 'checkbox' && <div className="label invisible hidden sm:block">{f.label}</div>}
                    <FieldInput field={f} value={values[f.key]} onChange={(v) => set(f.key, v)} ctx={c} projectId={project.id} id={`f-${f.key}`} invalid={!!errors[f.key]} excludeRecordId={record?.id} />
                    {errors[f.key] ? <p className="mt-1 text-[13px] font-semibold text-danger">{errors[f.key]}</p> : f.help ? <p className="mt-1 text-[13px] text-muted">{f.help}</p> : null}
                  </div>
                );
              })}
            </div>
          </Panel>
        ))}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button to={cancelTo}>Cancel</Button>
        <Button type="submit" variant="primary">
          {mode === 'new' ? `Create ${nounLower(tool.singular)}` : 'Save changes'}
        </Button>
      </div>
    </form>
  );
}
