/**
 * Changes the assistant can propose. Nothing in this file writes on its own: `prepareChange`
 * checks a proposal against the tool definitions and the data as they are right now and returns
 * what the approval card should say plus a function that makes the change through the store's
 * normal actions. It is called three times in a proposal's life: when the model asks (a problem
 * goes back to the model, not to the person), every time the card is drawn (so the card shows the
 * item as it is at that moment), and again when the person approves.
 */
import { textValue } from '../components/values';
import { fmtDate, fmtMoney, parseISODate, toISODate } from '../lib/format';
import type { StoreApi } from '../lib/store';
import { companyById, contactById, projectRecords } from '../lib/store';
import { costCodeLooseKey, normalizeCostCode, parseCostCode, pbccCodeForText, standardCostCode } from '../lib/costCodes';
import { COST_CODES, getTool, recordIdent, recordTitle, tableRows, type Ctx, type FieldDef, type ToolDef } from '../lib/tools';
import type { Project, ToolRecord } from '../lib/types';
import { STAGE_TONE } from '../pages/ProjectHome';
import { ToolError, brief, findCompany, findContact, findProject, findRecord, findTool, itemLink, projectLabel, projectLink, type Json, type World } from './data';

export type ChangeName = 'create_item' | 'update_item' | 'add_comment' | 'update_project';
export const CHANGE_NAMES: ChangeName[] = ['create_item', 'update_item', 'add_comment', 'update_project'];

export interface ChangeRow {
  label: string;
  /** What is there now. Left out for new items; an empty string means the field is empty. */
  from?: string;
  to: string;
}

export interface ChangePreview {
  /** Plain sentence for the top of the card, e.g. "Update RFI-003 on 1024 Library". */
  heading: string;
  /** The item's title, when there is one to show under the heading. */
  subject?: string;
  rows: ChangeRow[];
  /** Free text that will be added (a comment). */
  body?: string;
  /** Where the item (or the project) lives in the app. */
  link?: string;
}

export interface Applied {
  /** Sent back to the model. */
  result: Json;
  /** Where the changed or new item is. */
  link?: string;
}

export interface PreparedChange {
  preview: ChangePreview;
  apply: (store: StoreApi) => Applied;
}

const isEmpty = (v: unknown): boolean => v === '' || v == null || (Array.isArray(v) && v.length === 0);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The project stages, read from the app's own list so a new stage needs no change here. */
export const PROJECT_STAGES = Object.keys(STAGE_TONE) as Project['stage'][];

/** Project details a person can change on the project's settings page. */
export const PROJECT_FIELDS: FieldDef[] = [
  { key: 'name', label: 'Project name', type: 'text', required: true },
  { key: 'number', label: 'Number', type: 'text', required: true },
  { key: 'stage', label: 'Stage', type: 'select', options: PROJECT_STAGES },
  { key: 'address', label: 'Street address', type: 'text' },
  { key: 'city', label: 'City', type: 'text' },
  { key: 'state', label: 'State', type: 'text' },
  { key: 'owner', label: 'Owner', type: 'text' },
  { key: 'contractValue', label: 'Contract value', type: 'currency' },
  { key: 'startDate', label: 'Start date', type: 'date' },
  { key: 'endDate', label: 'Contract completion', type: 'date' },
  { key: 'projectManagerId', label: 'Project manager', type: 'contact' },
  { key: 'superintendentId', label: 'Superintendent', type: 'contact' },
  { key: 'description', label: 'Description / scope', type: 'textarea' },
];

function emptyValue(f: FieldDef): unknown {
  return f.type === 'table' || f.type === 'contacts' ? [] : f.type === 'checkbox' ? false : '';
}

function realDate(s: string): boolean {
  if (!DATE.test(s)) return false;
  const d = parseISODate(s);
  return !!d && toISODate(d) === s;
}

function toNumber(f: FieldDef, raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.replace(/[$,%\s]/g, '')) : NaN;
  if (!Number.isFinite(n)) throw new ToolError(`${f.label} must be a number, for example 1250 or 12.5.`);
  if (f.type === 'percent' && (n < 0 || n > 100)) throw new ToolError(`${f.label} is a percentage and must be between 0 and 100.`);
  return n;
}

/**
 * The cost code to store for what the model wrote, so a line lands on the same Budget page row as
 * the codes already on the job: a code already used on the project as written; a PBCC code tidied
 * the way the cost code box tidies it ("7500" -> "7500-01 Roofing"); a trade name the PBCC list
 * knows ("Drywall") as its code. Where the project already uses that PBCC code under another
 * spelling, its spelling is used. Anything else is kept as written, as the form would keep it.
 */
function costCodeFor(w: World, q: string, projectId: string): string {
  const onJob = [
    ...projectRecords(w.data, 'budget', projectId).map((r) => r.costCode),
    ...projectRecords(w.data, 'commitments', projectId).map((r) => r.costCode),
    ...projectRecords(w.data, 'changeOrders', projectId).flatMap((r) => tableRows(r, 'lineItems').map((row) => row.costCode)),
  ]
    .filter((c): c is string => typeof c === 'string' && c.trim() !== '')
    .map((c) => c.trim());
  if (onJob.includes(q)) return q;
  const parsed = parseCostCode(q);
  const named = parsed ? undefined : pbccCodeForText(q);
  const starts = COST_CODES.filter((c) => c.toLowerCase().startsWith(q.toLowerCase()));
  const tidy = parsed ? normalizeCostCode(q) : named ? standardCostCode(named) : starts.length === 1 ? starts[0] : q;
  // The same code and distribution code (so the same section of the budget), however the description is written.
  const head = (c: string) => {
    const p = parseCostCode(normalizeCostCode(c));
    return p ? `${p.code}-${p.dist}` : '';
  };
  const same = onJob.find((c) => costCodeLooseKey(c) === costCodeLooseKey(tidy)) ?? (head(tidy) ? onJob.find((c) => head(c) === head(tidy)) : undefined);
  return same ?? tidy;
}

/** Turn one proposed value into exactly what the form would store, or explain what is wrong with it. */
function normalize(w: World, f: FieldDef, raw: unknown, projectId: string, selfId?: string): unknown {
  if (raw === null || raw === undefined || raw === '') return emptyValue(f);
  switch (f.type) {
    case 'number':
    case 'currency':
    case 'percent':
      return toNumber(f, raw);
    case 'date':
      if (typeof raw !== 'string' || !realDate(raw)) throw new ToolError(`${f.label} must be a real date written as YYYY-MM-DD, for example 2026-03-14.`);
      return raw;
    case 'time':
      if (typeof raw !== 'string' || !TIME.test(raw)) throw new ToolError(`${f.label} must be a time written as HH:MM in 24-hour form, for example 07:30.`);
      return raw;
    case 'checkbox':
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true' || raw === 'yes') return true;
      if (raw === 'false' || raw === 'no') return false;
      throw new ToolError(`${f.label} is a yes/no box and must be true or false.`);
    case 'select': {
      const options = f.options ?? [];
      const match = options.find((o) => o.toLowerCase() === String(raw).trim().toLowerCase());
      if (match === undefined) throw new ToolError(`"${String(raw)}" is not one of the choices for ${f.label}. The choices are: ${options.join(', ')}.`);
      return match;
    }
    case 'contact':
      return findContact(w.data, String(raw), w.userId).id;
    case 'contacts': {
      const list = Array.isArray(raw) ? raw : [raw];
      return [...new Set(list.map((x) => findContact(w.data, String(x), w.userId).id))];
    }
    case 'company':
      return findCompany(w.data, String(raw)).id;
    case 'recordRef': {
      const refTool = getTool(f.refTool);
      if (!refTool) throw new ToolError(`${f.label} cannot be set here.`);
      const q = String(raw).trim();
      const inProject = projectRecords(w.data, refTool.key, projectId);
      const hit = inProject.find((x) => x.id === q) ?? inProject.find((x) => recordIdent(refTool, x).toLowerCase() === q.toLowerCase());
      if (!hit) throw new ToolError(`${f.label} must be one of this project's ${refTool.name}. "${q}" is not. Call search_items with tool "${refTool.key}" and this project to get the id.`);
      if (hit.id === selfId) throw new ToolError(`${f.label} cannot point at the item itself.`);
      return hit.id;
    }
    case 'costCode':
      return costCodeFor(w, String(raw).trim(), projectId);
    case 'table': {
      if (!Array.isArray(raw)) throw new ToolError(`${f.label} is a list of rows. Send an array with one object per row.`);
      const cols = f.columns ?? [];
      const rows = raw.map((row, i) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new ToolError(`Row ${i + 1} of ${f.label} must be an object with these keys: ${cols.map((c) => c.key).join(', ')}.`);
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row as Json)) {
          const col = cols.find((c) => c.key === k) ?? cols.find((c) => c.label.toLowerCase() === k.toLowerCase());
          if (!col) throw new ToolError(`"${k}" is not a column of ${f.label}. The columns are: ${cols.map((c) => `${c.key} (${c.label})`).join(', ')}.`);
          try {
            out[col.key] = normalize(w, col, v, projectId);
          } catch (e) {
            throw new ToolError(`Row ${i + 1} of ${f.label}: ${(e as Error).message}`);
          }
        }
        for (const c of cols) if (!(c.key in out)) out[c.key] = '';
        return out;
      });
      return rows.filter((row) => Object.values(row).some((x) => !isEmpty(x)));
    }
    default:
      if (typeof raw === 'object') throw new ToolError(`${f.label} must be plain text.`);
      return String(raw);
  }
}

function cellText(w: World, c: FieldDef, v: unknown): string {
  if (isEmpty(v)) return '';
  if (c.type === 'currency') return fmtMoney(v, true);
  if (c.type === 'percent') return `${String(v)}%`;
  if (c.type === 'date') return fmtDate(v);
  if (c.type === 'checkbox') return v ? 'Yes' : 'No';
  if (c.type === 'contact') return contactById(w.data, v)?.name ?? '';
  if (c.type === 'company') return companyById(w.data, v)?.name ?? '';
  return String(v);
}

/** A value in the words the app itself would use for it. */
function show(w: World, tool: ToolDef, f: FieldDef, values: Record<string, unknown>, ctx: Ctx): string {
  const v = values[f.key];
  if (f.type === 'table') {
    const rows = Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
    return rows
      .map((row, i) => {
        const cells = (f.columns ?? []).map((c) => (isEmpty(row[c.key]) ? '' : `${c.label}: ${cellText(w, c, row[c.key])}`)).filter(Boolean);
        return `${i + 1}. ${cells.join(', ')}`;
      })
      .join('\n');
  }
  if (f.type === 'checkbox') return v ? 'Yes' : 'No';
  if (isEmpty(v)) return '';
  if (f.type === 'currency') return fmtMoney(v, true);
  return textValue(tool, f.key, values as ToolRecord, ctx);
}

function fieldFor(tool: ToolDef, key: string): FieldDef {
  const f = tool.fields.find((x) => x.key === key) ?? tool.fields.find((x) => x.label.toLowerCase() === key.trim().toLowerCase());
  if (!f) throw new ToolError(`"${key}" is not a field of ${tool.name}. The fields are: ${tool.fields.filter((x) => !x.readOnly).map((x) => x.key).join(', ')}.`);
  if (f.readOnly) throw new ToolError(`${f.label} is filled in by the app itself and cannot be set directly.`);
  return f;
}

function readFields(input: Json): Json {
  const fields = input.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) {
    throw new ToolError('"fields" must be an object with at least one field key and its new value.');
  }
  return fields as Json;
}

/** Collect every problem at once so the model can fix them in one go. */
function normalizeAll(w: World, tool: ToolDef, fields: Json, projectId: string, selfId?: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const [key, raw] of Object.entries(fields)) {
    try {
      const f = fieldFor(tool, key);
      out[f.key] = normalize(w, f, raw, projectId, selfId);
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      problems.push(e.message);
    }
  }
  if (problems.length) throw new ToolError(problems.join(' '));
  return out;
}

function same(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

function checkRules(tool: ToolDef, values: Record<string, unknown>): void {
  const missing = tool.fields.filter((f) => f.required && isEmpty(values[f.key]));
  if (missing.length) throw new ToolError(`${missing.map((f) => `${f.label} (${f.key})`).join(' and ')} ${missing.length === 1 ? 'is' : 'are'} required. Ask the person if you do not know ${missing.length === 1 ? 'it' : 'them'}.`);
  // The same rule the schedule form applies.
  if (tool.key === 'schedule' && values.startDate && values.endDate && String(values.endDate) < String(values.startDate)) {
    throw new ToolError('The finish date must be on or after the start date.');
  }
}

function prepareCreate(w: World, input: Json): PreparedChange {
  const project = findProject(w.data, String(input.project ?? ''));
  const tool = findTool(String(input.tool ?? ''));
  if (tool.key === 'photos' || tool.key === 'drawings') {
    throw new ToolError(`${tool.name} start from an uploaded file, which you cannot do. Tell the person to add them on the ${tool.name} page of the project (${`/p/${project.id}/${tool.key}`}).`);
  }
  const ctx = w.ctx(project);
  const given = normalizeAll(w, tool, readFields(input), project.id);
  // Start from what a blank form would hold, exactly as the "New" page does.
  const values: Record<string, unknown> = Object.fromEntries(tool.fields.map((f) => [f.key, f.defaultValue ? f.defaultValue(ctx) : emptyValue(f)]));
  Object.assign(values, given);
  checkRules(tool, values);
  const rows: ChangeRow[] = tool.fields.filter((f) => (f.type === 'checkbox' ? values[f.key] === true : !isEmpty(values[f.key]))).map((f) => ({ label: f.label, to: show(w, tool, f, values, ctx) }));
  return {
    preview: { heading: `Create a new ${tool.singular} on ${projectLabel(project)}`, rows, link: `/p/${project.id}/${tool.key}` },
    apply: (store) => {
      const r = store.createRecord(tool.key, project.id, values);
      return { result: { ok: true, created: brief({ ...w, data: { ...w.data, records: { ...w.data.records, [tool.key]: [...(w.data.records[tool.key] ?? []), r] } } }, tool, r) }, link: itemLink(tool, r) };
    },
  };
}

function prepareUpdate(w: World, input: Json): PreparedChange {
  const tool = findTool(String(input.tool ?? ''));
  const r = findRecord(w.data, tool, String(input.id ?? ''));
  const project = w.data.projects.find((p) => p.id === r.projectId);
  const ctx = w.ctx(project);
  const given = normalizeAll(w, tool, readFields(input), r.projectId, r.id);
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) if (!same(r[key], value)) patch[key] = value;
  if (!Object.keys(patch).length) throw new ToolError(`Nothing to change: ${recordIdent(tool, r)} already has ${Object.keys(given).length === 1 ? 'that value' : 'those values'}. Tell the person it is already set.`);
  const next: Record<string, unknown> = { ...r, ...patch };
  checkRules(tool, next);
  const rows: ChangeRow[] = tool.fields.filter((f) => f.key in patch).map((f) => ({ label: f.label, from: show(w, tool, f, r, ctx), to: show(w, tool, f, next, ctx) || 'Empty' }));
  // The app stamps a date when an item reaches certain statuses. Say so, since it is part of what will happen.
  const sf = tool.statusField;
  if (sf && sf in patch) {
    const dateKey = tool.statusDates?.[String(patch[sf])];
    const dateField = dateKey ? tool.fields.find((f) => f.key === dateKey) : undefined;
    if (dateKey && dateField && !patch[dateKey]) rows.push({ label: dateField.label, from: show(w, tool, dateField, r, ctx), to: `${fmtDate(w.today)} (set automatically)` });
  }
  return {
    preview: { heading: `Update ${recordIdent(tool, r)}${project ? ` on ${projectLabel(project)}` : ''}`, subject: recordTitle(tool, r), rows, link: itemLink(tool, r) },
    apply: (store) => {
      store.updateRecord(tool.key, r.id, patch);
      return { result: { ok: true, updated: { id: r.id, tool: tool.key, number: recordIdent(tool, r), changed: rows.map((x) => x.label), link: itemLink(tool, r) } }, link: itemLink(tool, r) };
    },
  };
}

function prepareComment(w: World, input: Json): PreparedChange {
  const tool = findTool(String(input.tool ?? ''));
  const r = findRecord(w.data, tool, String(input.id ?? ''));
  const project = w.data.projects.find((p) => p.id === r.projectId);
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) throw new ToolError('The comment has no text.');
  if (text.length > 4000) throw new ToolError('The comment is too long. Keep it under 4,000 characters.');
  return {
    preview: { heading: `Add a comment to ${recordIdent(tool, r)}${project ? ` on ${projectLabel(project)}` : ''}`, subject: recordTitle(tool, r), rows: [], body: text, link: itemLink(tool, r) },
    apply: (store) => {
      store.addComment(tool.key, r.id, text, 'comment');
      return { result: { ok: true, commented_on: { id: r.id, tool: tool.key, number: recordIdent(tool, r), link: itemLink(tool, r) } }, link: itemLink(tool, r) };
    },
  };
}

function prepareProject(w: World, input: Json): PreparedChange {
  const project = findProject(w.data, String(input.project ?? ''));
  const fields = readFields(input);
  const patch: Record<string, unknown> = {};
  const problems: string[] = [];
  const current = project as unknown as Record<string, unknown>;
  for (const [key, raw] of Object.entries(fields)) {
    const f = PROJECT_FIELDS.find((x) => x.key === key) ?? PROJECT_FIELDS.find((x) => x.label.toLowerCase() === key.trim().toLowerCase());
    if (!f) {
      problems.push(`"${key}" is not a project detail. The details are: ${PROJECT_FIELDS.map((x) => x.key).join(', ')}.`);
      continue;
    }
    try {
      let value = normalize(w, f, raw, project.id);
      if (f.type === 'currency' && value === '') value = 0;
      if (f.type === 'contact' && value === '') value = undefined;
      if (!same(current[f.key], value)) patch[f.key] = value;
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      problems.push(e.message);
    }
  }
  if (problems.length) throw new ToolError(problems.join(' '));
  if (!Object.keys(patch).length) throw new ToolError('Nothing to change: the project already has those details. Tell the person it is already set.');
  const next = { ...current, ...patch };
  for (const f of PROJECT_FIELDS) if (f.required && isEmpty(next[f.key])) throw new ToolError(`${f.label} is required and cannot be emptied.`);
  if (next.startDate && next.endDate && String(next.endDate) < String(next.startDate)) throw new ToolError('The completion date must be on or after the start date.');
  const showProject = (f: FieldDef, v: unknown): string => {
    if (isEmpty(v)) return '';
    if (f.type === 'currency') return fmtMoney(v);
    if (f.type === 'date') return fmtDate(v);
    if (f.type === 'contact') return contactById(w.data, v)?.name ?? '';
    return String(v);
  };
  const rows: ChangeRow[] = PROJECT_FIELDS.filter((f) => f.key in patch).map((f) => ({ label: f.label, from: showProject(f, current[f.key]), to: showProject(f, next[f.key]) || 'Empty' }));
  return {
    preview: { heading: `Update the details of ${projectLabel(project)}`, rows, link: projectLink(project) },
    apply: (store) => {
      // Save on top of the project as it is now, so a teammate's edit to another detail is kept.
      const latest = store.data.projects.find((p) => p.id === project.id) ?? project;
      store.saveProject({ ...latest, ...(patch as Partial<Project>) });
      return { result: { ok: true, updated_project: { id: project.id, changed: rows.map((x) => x.label), link: projectLink(project) } }, link: projectLink(project) };
    },
  };
}

/** Check a proposed change and describe it. Throws `ToolError` with words for the model when it cannot be made. */
export function prepareChange(w: World, name: ChangeName, input: Json): PreparedChange {
  if (name === 'create_item') return prepareCreate(w, input);
  if (name === 'update_item') return prepareUpdate(w, input);
  if (name === 'add_comment') return prepareComment(w, input);
  return prepareProject(w, input);
}
