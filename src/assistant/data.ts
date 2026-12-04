/**
 * Look-ups the assistant can run on its own. Everything here reads the same store the pages read
 * and uses the app's own rules (`isOverdue`, `isClosed`, `ballInCourt`, `computeBudget`), so an
 * answer matches what the person sees on screen. Field lists are never written out here: they come
 * from `TOOLS` at run time, so a tool that gains or loses a field needs no change in this file.
 */
import { textValue } from '../components/values';
import { addDays, daysBetween } from '../lib/format';
import { companyById, contactById, projectRecords } from '../lib/store';
import { TOOLS, getTool, isClosed, isOverdue, recordIdent, recordTitle, type Ctx, type FieldDef, type ToolDef } from '../lib/tools';
import type { AppData, Company, Contact, Project, ToolRecord } from '../lib/types';
import { computeBudget } from '../pages/BudgetPage';
import { schedulePercent } from '../pages/SchedulePage';

/**
 * A problem the model can fix by calling again differently. The message goes back to it as an
 * error result. `ambiguous` marks a name that matched more than one thing, so the activity line in
 * the chat can say that rather than "could not".
 */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly ambiguous = false,
  ) {
    super(message);
  }
}

/** What a tool call can see: the team's data as it is right now, and who is asking. */
export interface World {
  data: AppData;
  userId: string;
  today: string;
  ctx: (project?: Project) => Ctx;
}

export type Json = Record<string, unknown>;

const round = (n: unknown): number => Math.round((Number(n) || 0) * 100) / 100;
const lower = (s: unknown): string => String(s ?? '').toLowerCase();
const has = (v: unknown): boolean => !(v === '' || v == null || (Array.isArray(v) && v.length === 0));

export function projectLabel(p: Project): string {
  return [p.number, p.name].filter(Boolean).join(' ');
}

export function projectLink(p: Project): string {
  return `/p/${p.id}`;
}

export function itemLink(tool: ToolDef, r: ToolRecord): string {
  return `/p/${r.projectId}/${tool.key}/${r.id}`;
}

export function findProject(data: AppData, ref: string): Project {
  const q = ref.trim();
  const lq = q.toLowerCase();
  const exact = data.projects.find((p) => p.id === q) ?? data.projects.find((p) => lower(p.number) === lq) ?? data.projects.find((p) => lower(p.name) === lq);
  if (exact) return exact;
  const partial = lq ? data.projects.filter((p) => lower(p.name).includes(lq) || lower(projectLabel(p)) === lq) : [];
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new ToolError(`More than one project matches "${ref}": ${partial.map((p) => `${projectLabel(p)} (id ${p.id})`).join('; ')}. Call again with the project id.`, true);
  }
  throw new ToolError(`No project matches "${ref}". Call list_projects to see every project and its id.`);
}

export function findTool(ref: string): ToolDef {
  const direct = getTool(ref);
  if (direct) return direct;
  const lq = ref.trim().toLowerCase();
  const byName = TOOLS.find((t) => lower(t.key) === lq || lower(t.name) === lq || lower(t.singular) === lq);
  if (byName) return byName;
  throw new ToolError(`"${ref}" is not one of the tools. Use one of: ${TOOLS.map((t) => t.key).join(', ')}.`);
}

export function findRecord(data: AppData, tool: ToolDef, id: string): ToolRecord {
  const list = data.records[tool.key] ?? [];
  const r = list.find((x) => x.id === id);
  if (r) return r;
  const lq = id.trim().toLowerCase();
  const byNumber = list.filter((x) => lower(recordIdent(tool, x)) === lq);
  if (byNumber.length === 1) return byNumber[0];
  if (byNumber.length > 1) {
    throw new ToolError(`${byNumber.length} ${tool.name} are numbered ${id}, one per project. Call search_items with the project to get the id of the one you mean.`, true);
  }
  throw new ToolError(`There is no ${tool.singular} with id "${id}". It may have been deleted. Call search_items to find it and get its id.`);
}

export function findContact(data: AppData, ref: string, me: string): Contact {
  const q = ref.trim();
  if (lower(q) === 'me') {
    const mine = contactById(data, me);
    if (mine) return mine;
    throw new ToolError('The person asking is not linked to a contact in the directory yet, so "me" cannot be used. They can link themselves on the Settings page.');
  }
  const byId = contactById(data, q);
  if (byId) return byId;
  const lq = q.toLowerCase();
  const exact = data.contacts.filter((c) => lower(c.name) === lq);
  const found = exact.length ? exact : lq ? data.contacts.filter((c) => lower(c.name).includes(lq)) : [];
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    throw new ToolError(`More than one person matches "${ref}": ${found.slice(0, 8).map((c) => `${c.name} at ${companyById(data, c.companyId)?.name ?? 'no company'} (id ${c.id})`).join('; ')}. Use the id.`, true);
  }
  throw new ToolError(`Nobody in the directory matches "${ref}". Call find_people to search the directory.`);
}

export function findCompany(data: AppData, ref: string): Company {
  const q = ref.trim();
  const byId = companyById(data, q);
  if (byId) return byId;
  const lq = q.toLowerCase();
  const exact = data.companies.filter((c) => lower(c.name) === lq);
  const found = exact.length ? exact : lq ? data.companies.filter((c) => lower(c.name).includes(lq)) : [];
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    throw new ToolError(`More than one company matches "${ref}": ${found.slice(0, 8).map((c) => `${c.name} (id ${c.id})`).join('; ')}. Use the id.`, true);
  }
  throw new ToolError(`No company in the directory matches "${ref}". Call find_people with kind "companies" to search.`);
}

function ballInCourt(w: World, tool: ToolDef, r: ToolRecord): Contact | undefined {
  if (!tool.ballInCourt || isClosed(tool, r)) return undefined;
  return contactById(w.data, tool.ballInCourt(r));
}

/** The short form of an item used in every list: enough to talk about it and to link to it. */
export function brief(w: World, tool: ToolDef, r: ToolRecord, withProject = true): Json {
  const project = w.data.projects.find((p) => p.id === r.projectId);
  const out: Json = { id: r.id, tool: tool.key, number: recordIdent(tool, r), title: recordTitle(tool, r) };
  if (withProject && project) out.project = projectLabel(project);
  if (tool.statusField && has(r[tool.statusField])) out.status = r[tool.statusField];
  if (tool.dueField && has(r[tool.dueField])) out.due = r[tool.dueField];
  if (isOverdue(tool, r, w.today)) {
    out.overdue = true;
    out.days_overdue = daysBetween(String(r[tool.dueField!]), w.today);
  }
  const holder = ballInCourt(w, tool, r);
  if (holder) out.ball_in_court = holder.name;
  if (tool.amount) out.amount = round(tool.amount(r, w.ctx(project)));
  // A few more of the columns the tool's own list shows, so a list answer rarely needs a second call.
  const shown = new Set(['number', tool.titleField, tool.statusField, tool.dueField]);
  const more: Json = {};
  for (const key of tool.listColumns) {
    if (shown.has(key) || Object.keys(more).length >= 4) continue;
    const label = tool.fields.find((f) => f.key === key)?.label ?? tool.computed?.find((c) => c.key === key)?.label;
    const text = label ? textValue(tool, key, r, w.ctx(project)) : '';
    if (label && text && text !== holder?.name) more[label] = text;
  }
  if (Object.keys(more).length) out.more = more;
  out.link = itemLink(tool, r);
  return out;
}

function page<T>(all: T[], limit: number | undefined, offset: number | undefined, fallback = 25) {
  const size = Math.min(Math.max(limit ?? fallback, 1), 50);
  const start = Math.max(offset ?? 0, 0);
  const items = all.slice(start, start + size);
  return { total: all.length, offset: start, returned: items.length, more: start + items.length < all.length, items };
}

function counts(w: World, project: Project) {
  let open = 0;
  let overdue = 0;
  let mine = 0;
  const tools: Json[] = [];
  for (const tool of TOOLS) {
    const list = projectRecords(w.data, tool.key, project.id);
    if (!list.length) continue;
    const row: Json = { tool: tool.key, name: tool.name, total: list.length };
    if (tool.statusField) {
      const byStatus: Record<string, number> = {};
      let toolOpen = 0;
      for (const r of list) {
        const s = String(r[tool.statusField] ?? '') || '(none)';
        byStatus[s] = (byStatus[s] ?? 0) + 1;
        if (!isClosed(tool, r)) toolOpen++;
      }
      row.open = toolOpen;
      row.by_status = byStatus;
      open += toolOpen;
    }
    const late = list.filter((r) => isOverdue(tool, r, w.today)).length;
    if (late) row.overdue = late;
    // The project home page leaves late schedule activities out of its overdue count; so do we.
    if (tool.key !== 'schedule') overdue += late;
    if (tool.ballInCourt) mine += list.filter((r) => !isClosed(tool, r) && tool.ballInCourt!(r) === w.userId).length;
    tools.push(row);
  }
  return { open, overdue, mine, tools };
}

export function listProjects(w: World): Json {
  const projects = w.data.projects.map((p) => {
    const c = counts(w, p);
    const out: Json = { id: p.id, number: p.number, name: p.name, stage: p.stage };
    const place = [p.city, p.state].filter(Boolean).join(', ');
    if (place) out.place = place;
    if (p.owner) out.owner = p.owner;
    const pm = contactById(w.data, p.projectManagerId);
    if (pm) out.project_manager = pm.name;
    const sup = contactById(w.data, p.superintendentId);
    if (sup) out.superintendent = sup.name;
    if (p.contractValue) out.contract_value = round(p.contractValue);
    if (p.startDate) out.start = p.startDate;
    if (p.endDate) out.end = p.endDate;
    out.open_items = c.open;
    out.overdue_items = c.overdue;
    out.in_my_court = c.mine;
    out.link = projectLink(p);
    return out;
  });
  return { total: projects.length, projects };
}

interface ActivityEntry {
  when: string;
  who: string;
  what: string;
  item: string;
  link: string;
}

function recentActivity(w: World, project: Project, max: number): ActivityEntry[] {
  const all: ActivityEntry[] = [];
  for (const tool of TOOLS) {
    if (tool.quiet) continue;
    for (const r of projectRecords(w.data, tool.key, project.id)) {
      for (const c of r.comments ?? []) {
        all.push({
          when: c.date,
          who: contactById(w.data, c.authorId)?.name ?? 'Someone',
          what: c.kind === 'event' ? c.text : `${c.kind === 'comment' ? 'Commented' : 'Responded'}: ${clip(c.text, 140)}`,
          item: `${recordIdent(tool, r)} ${recordTitle(tool, r)}`,
          link: itemLink(tool, r),
        });
      }
    }
  }
  return all.sort((a, b) => (a.when < b.when ? 1 : -1)).slice(0, max);
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function projectOverview(w: World, input: { project: string }): Json {
  const p = findProject(w.data, input.project);
  const c = counts(w, p);
  const details: Json = { id: p.id, number: p.number, name: p.name, stage: p.stage };
  const address = [p.address, p.city, p.state].filter(Boolean).join(', ');
  if (address) details.address = address;
  if (p.owner) details.owner = p.owner;
  if (p.contractValue) details.contract_value = round(p.contractValue);
  if (p.startDate) details.start = p.startDate;
  if (p.endDate) details.end = p.endDate;
  if (p.description) details.description = clip(p.description, 600);
  const pm = contactById(w.data, p.projectManagerId);
  if (pm) details.project_manager = { id: pm.id, name: pm.name };
  const sup = contactById(w.data, p.superintendentId);
  if (sup) details.superintendent = { id: sup.id, name: sup.name };
  details.link = projectLink(p);

  const overdue: Json[] = [];
  for (const tool of TOOLS) {
    if (tool.key === 'schedule') continue;
    for (const r of projectRecords(w.data, tool.key, p.id)) if (isOverdue(tool, r, w.today)) overdue.push(brief(w, tool, r, false));
  }
  overdue.sort((a, b) => (String(a.due) < String(b.due) ? -1 : 1));

  const people = w.data.contacts.filter((x) => x.projectIds.includes(p.id));
  const schedule = projectRecords(w.data, 'schedule', p.id);
  const out: Json = {
    project: details,
    open_items: c.open,
    overdue_items: c.overdue,
    in_my_court: c.mine,
    tools: c.tools,
    overdue: { total: overdue.length, soonest_due_first: overdue.slice(0, 10) },
    team: {
      total: people.length,
      people: people.slice(0, 30).map((x) => ({ id: x.id, name: x.name, title: x.title || undefined, company: companyById(w.data, x.companyId)?.name })),
    },
    recent_activity: recentActivity(w, p, 10),
  };
  if (schedule.length) out.schedule_percent_complete = schedulePercent(schedule);
  return out;
}

export interface SearchInput {
  project?: string;
  tool?: string;
  status?: string;
  state?: 'open' | 'closed' | 'any';
  overdue?: boolean;
  text?: string;
  ball_in_court?: string;
  company?: string;
  due_from?: string;
  due_to?: string;
  updated_since?: string;
  sort?: 'due' | 'updated' | 'number';
  limit?: number;
  offset?: number;
}

function searchable(w: World, tool: ToolDef, r: ToolRecord): string {
  const parts: string[] = [recordIdent(tool, r), recordTitle(tool, r)];
  const ctx = w.ctx(w.data.projects.find((p) => p.id === r.projectId));
  for (const f of tool.fields) {
    if (f.type === 'table') {
      const rows = Array.isArray(r[f.key]) ? (r[f.key] as Record<string, unknown>[]) : [];
      for (const row of rows) parts.push(Object.values(row).map(String).join(' '));
    } else if (has(r[f.key])) parts.push(textValue(tool, f.key, r, ctx));
  }
  for (const c of r.comments ?? []) if (c.kind !== 'event') parts.push(c.text);
  return parts.join(' \n ').toLowerCase();
}

export function searchItems(w: World, input: SearchInput): Json {
  const project = input.project ? findProject(w.data, input.project) : undefined;
  const tools = input.tool ? [findTool(input.tool)] : TOOLS;
  const state = input.state ?? 'any';
  const holder = input.ball_in_court ? findContact(w.data, input.ball_in_court, w.userId) : undefined;
  const company = input.company ? findCompany(w.data, input.company) : undefined;
  const words = lower(input.text).split(/\s+/).filter(Boolean);

  let statusWanted: string | undefined;
  if (input.status) {
    const all = tools.flatMap((t) => t.statuses ?? []).map((s) => s.value);
    statusWanted = all.find((s) => lower(s) === lower(input.status));
    if (!statusWanted) {
      const options = input.tool ? (tools[0].statuses ?? []).map((s) => s.value) : [...new Set(all)];
      throw new ToolError(`"${input.status}" is not a status${input.tool ? ` of ${tools[0].name}` : ''}. ${options.length ? `The statuses are: ${options.join(', ')}.` : 'This tool has no statuses.'}`);
    }
  }
  if (input.overdue && input.tool && !tools[0].dueField) throw new ToolError(`${tools[0].name} have no due date, so they are never overdue.`);

  const found: { tool: ToolDef; r: ToolRecord }[] = [];
  for (const tool of tools) {
    const list = project ? projectRecords(w.data, tool.key, project.id) : (w.data.records[tool.key] ?? []);
    for (const r of list) {
      if (statusWanted && (!tool.statusField || r[tool.statusField] !== statusWanted)) continue;
      if (state !== 'any') {
        if (!tool.statusField) continue;
        if (isClosed(tool, r) !== (state === 'closed')) continue;
      }
      if (input.overdue) {
        if (!isOverdue(tool, r, w.today)) continue;
        // Across all tools, "overdue" means what the project home page lists, which leaves the schedule out.
        if (tool.key === 'schedule' && !input.tool) continue;
      }
      if (holder && ballInCourt(w, tool, r)?.id !== holder.id) continue;
      if (company) {
        const matches = tool.fields.some((f) => {
          const v = r[f.key];
          if (f.type === 'company') return v === company.id;
          if (f.type === 'contact') return contactById(w.data, v)?.companyId === company.id;
          if (f.type === 'contacts') return Array.isArray(v) && v.some((id) => contactById(w.data, id)?.companyId === company.id);
          return false;
        });
        if (!matches) continue;
      }
      if (input.due_from || input.due_to) {
        const due = tool.dueField ? String(r[tool.dueField] ?? '') : '';
        if (!due) continue;
        if (input.due_from && due < input.due_from) continue;
        if (input.due_to && due > input.due_to) continue;
      }
      if (input.updated_since && String(r.updatedAt ?? '').slice(0, 10) < input.updated_since) continue;
      if (words.length) {
        const hay = searchable(w, tool, r);
        if (!words.every((word) => hay.includes(word))) continue;
      }
      found.push({ tool, r });
    }
  }

  const sort = input.sort ?? (input.overdue || input.due_from || input.due_to ? 'due' : 'updated');
  const dueOf = (x: { tool: ToolDef; r: ToolRecord }) => (x.tool.dueField ? String(x.r[x.tool.dueField] ?? '') : '') || '9999';
  found.sort((a, b) => {
    if (sort === 'due') return dueOf(a) < dueOf(b) ? -1 : dueOf(a) > dueOf(b) ? 1 : 0;
    if (sort === 'number') return recordIdent(a.tool, a.r).localeCompare(recordIdent(b.tool, b.r), undefined, { numeric: true });
    return String(a.r.updatedAt) < String(b.r.updatedAt) ? 1 : -1;
  });

  const paged = page(found, input.limit, input.offset);
  const out: Json = { total: paged.total, offset: paged.offset, returned: paged.returned, more: paged.more };
  if (!input.tool && found.length) {
    const byTool: Record<string, number> = {};
    for (const x of found) byTool[x.tool.key] = (byTool[x.tool.key] ?? 0) + 1;
    out.total_by_tool = byTool;
  }
  if (input.tool && tools[0].statusField && found.length) {
    const byStatus: Record<string, number> = {};
    for (const x of found) {
      const s = String(x.r[tools[0].statusField!] ?? '') || '(none)';
      byStatus[s] = (byStatus[s] ?? 0) + 1;
    }
    out.total_by_status = byStatus;
  }
  out.items = paged.items.map((x) => brief(w, x.tool, x.r, !project));
  if (project) out.project = projectLabel(project);
  return out;
}

/** How many rows of a list (invoices, line items...) get_item shows at a time. */
export const TABLE_PAGE = 100;

/** One value as the app would show it, plus the id behind it where there is one. */
function fieldEntry(tool: ToolDef, f: FieldDef, r: ToolRecord, ctx: Ctx, tableOffset = 0): Json {
  const entry: Json = { key: f.key, label: f.label };
  const v = r[f.key];
  if (f.type === 'table') {
    const rows = Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
    entry.row_count = rows.length;
    // Rows are shown a page at a time. Sending the field replaces every row, so say plainly when some are not shown.
    const start = Math.min(Math.max(tableOffset, 0), rows.length);
    const shown = rows.slice(start, start + TABLE_PAGE);
    if (start > 0 || shown.length < rows.length) {
      entry.rows_shown = shown.length ? `${start + 1} to ${start + shown.length}` : 'none';
      if (start + shown.length < rows.length) entry.next_table_offset = start + shown.length;
      entry.note = `Only some of the ${rows.length} rows are shown. Read the rest with get_item and table_offset before sending this field: sending it replaces every row, so rows left out are deleted.`;
    }
    entry.rows = shown.map((row) => {
      const o: Json = {};
      for (const c of f.columns ?? []) if (has(row[c.key])) o[c.key] = row[c.key];
      if (f.rowTotal) o.row_total = round(f.rowTotal(row));
      return o;
    });
    entry.columns = Object.fromEntries((f.columns ?? []).map((c) => [c.key, c.label]));
    return entry;
  }
  if (f.type === 'number' || f.type === 'currency' || f.type === 'percent') entry.value = typeof v === 'number' ? round(v) : v;
  else if (f.type === 'checkbox') entry.value = !!v;
  else if (f.type === 'date' || f.type === 'time') entry.value = v;
  else entry.value = textValue(tool, f.key, r, ctx);
  if (f.type === 'contact' || f.type === 'company' || f.type === 'recordRef') entry.id = v;
  if (f.type === 'contacts') entry.ids = v;
  return entry;
}

export function getItem(w: World, input: { tool: string; id: string; comments?: number; table_offset?: number }): Json {
  const tool = findTool(input.tool);
  const r = findRecord(w.data, tool, input.id);
  const project = w.data.projects.find((p) => p.id === r.projectId);
  const ctx = w.ctx(project);
  const out: Json = { ...brief(w, tool, r) };
  delete out.more;
  out.created = { on: String(r.createdAt).slice(0, 10), by: contactById(w.data, r.createdById)?.name ?? 'Unknown' };
  out.last_updated = String(r.updatedAt).slice(0, 10);
  const fields: Json[] = [];
  const empty: string[] = [];
  for (const f of tool.fields) {
    if (has(r[f.key]) || f.type === 'checkbox') fields.push(fieldEntry(tool, f, r, ctx, input.table_offset));
    else empty.push(f.key);
  }
  out.fields = fields;
  if (empty.length) out.empty_fields = empty;
  if (tool.computed?.length) out.calculated = tool.computed.map((c) => ({ label: c.label, value: textValue(tool, c.key, r, ctx) }));
  const comments = r.comments ?? [];
  const keep = Math.min(Math.max(input.comments ?? 20, 0), 50);
  out.comments_total = comments.length;
  out.comments = (keep ? comments.slice(-keep) : []).map((c) => ({
    when: c.date,
    by: contactById(w.data, c.authorId)?.name ?? 'Someone',
    kind: c.kind === 'event' ? 'history' : c.kind,
    text: clip(c.text, 1200),
  }));
  const files = r.attachments ?? [];
  if (files.length) out.attachment_names = files.slice(0, 40).map((a) => a.name);
  return out;
}

/** Round money to cents all the way down, leaving the shape exactly as the Budget page computes it. */
function tidy(v: unknown): unknown {
  if (typeof v === 'number') return round(v);
  if (Array.isArray(v)) return v.map(tidy);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Json).map(([k, x]) => [k, tidy(x)]));
  return v;
}

/** How many of a row's invoices, commitments and change orders get_budget lists; get_item on the budget line has every invoice. */
const BUDGET_ROW_ITEMS = 10;

export function getBudget(w: World, input: { project: string; limit?: number; offset?: number }): Json {
  const p = findProject(w.data, input.project);
  const { rows, groups, ...rest } = tidy(computeBudget(w.data, p)) as Json & { rows: Json[]; groups: Json[] };
  const out: Json = { project: projectLabel(p), link: `/p/${p.id}/budget` };
  // limit and offset page the cost-code rows, and each row appears once: a section lists its codes and
  // subtotals, not its rows again. Long lists on a row keep the latest few and say how many there are.
  const paged = page(rows, input.limit, input.offset, 50);
  out.rows = paged.items.map((r) => {
    const o: Json = { ...r };
    for (const key of ['invoices', 'commitments', 'changeOrders']) {
      const list = Array.isArray(r[key]) ? (r[key] as unknown[]) : [];
      if (list.length <= BUDGET_ROW_ITEMS) continue;
      o[key] = list.slice(-BUDGET_ROW_ITEMS);
      o[`${key}_total`] = list.length;
    }
    return o;
  });
  out.rows_total = paged.total;
  out.rows_offset = paged.offset;
  if (paged.more) out.rows_more = true;
  out.groups = groups.map((g) => ({ group: g.group, codes: (g.rows as Json[]).map((r) => r.code), totals: g.totals }));
  Object.assign(out, rest);
  return out;
}

export function getSchedule(w: World, input: { project: string; view?: 'late' | 'look_ahead' | 'all'; days?: number; limit?: number; offset?: number }): Json {
  const p = findProject(w.data, input.project);
  const tool = getTool('schedule');
  if (!tool) throw new ToolError('This app has no schedule tool.');
  const acts = projectRecords(w.data, tool.key, p.id);
  const view = input.view ?? 'look_ahead';
  const days = Math.min(Math.max(input.days ?? 21, 1), 180);
  const horizon = addDays(w.today, days);
  const pct = (r: ToolRecord) => Number(r.percentComplete) || 0;
  const late = acts.filter((r) => isOverdue(tool, r, w.today));
  // Same rule as the look-ahead on the Schedule page: under way or starting within the window, and not finished.
  const ahead = acts.filter((r) => String(r.startDate ?? '') <= horizon && String(r.endDate ?? '') >= w.today && pct(r) < 100);
  const chosen = view === 'late' ? late : view === 'look_ahead' ? ahead : acts;
  const sorted = [...chosen].sort((a, b) => (String(a.startDate ?? '') < String(b.startDate ?? '') ? -1 : 1));
  const paged = page(sorted, input.limit, input.offset);
  return {
    project: projectLabel(p),
    link: `/p/${p.id}/${tool.key}`,
    percent_complete: schedulePercent(acts),
    activities_total: acts.length,
    late_total: late.length,
    view,
    ...(view === 'look_ahead' ? { window: { from: w.today, to: horizon } } : {}),
    total: paged.total,
    offset: paged.offset,
    returned: paged.returned,
    more: paged.more,
    items: paged.items.map((r) => {
      const b = brief(w, tool, r, false);
      delete b.more;
      delete b.due;
      return { ...b, start: r.startDate, finish: r.endDate, percent_complete: pct(r), ...(r.milestone ? { milestone: true } : {}) };
    }),
  };
}

export function findPeople(w: World, input: { text?: string; project?: string; kind?: 'people' | 'companies' | 'both'; limit?: number; offset?: number }): Json {
  const project = input.project ? findProject(w.data, input.project) : undefined;
  const words = lower(input.text).split(/\s+/).filter(Boolean);
  const kind = input.kind ?? 'both';
  const out: Json = {};
  if (project) out.project = projectLabel(project);
  if (kind !== 'companies') {
    const people = w.data.contacts
      .filter((c) => !project || c.projectIds.includes(project.id))
      .filter((c) => {
        if (!words.length) return true;
        const co = companyById(w.data, c.companyId);
        const hay = lower([c.name, c.title, c.email, co?.name, co?.trade, co?.type].join(' '));
        return words.every((word) => hay.includes(word));
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const paged = page(people, input.limit, input.offset);
    out.people = {
      total: paged.total,
      offset: paged.offset,
      more: paged.more,
      items: paged.items.map((c) => {
        const o: Json = { id: c.id, name: c.name };
        if (c.title) o.title = c.title;
        const co = companyById(w.data, c.companyId);
        if (co) o.company = co.name;
        if (c.email) o.email = c.email;
        if (c.phone) o.phone = c.phone;
        if (c.id === w.userId) o.is_the_person_asking = true;
        o.projects = c.projectIds.map((id) => w.data.projects.find((x) => x.id === id)?.number).filter(Boolean);
        return o;
      }),
    };
  }
  if (kind !== 'people') {
    const onProject = project ? new Set(w.data.contacts.filter((c) => c.projectIds.includes(project.id)).map((c) => c.companyId)) : undefined;
    const companies = w.data.companies
      .filter((c) => !onProject || onProject.has(c.id))
      .filter((c) => !words.length || words.every((word) => lower([c.name, c.type, c.trade, c.certifications].join(' ')).includes(word)))
      .sort((a, b) => a.name.localeCompare(b.name));
    const paged = page(companies, input.limit, input.offset);
    out.companies = {
      total: paged.total,
      offset: paged.offset,
      more: paged.more,
      items: paged.items.map((c) => {
        const o: Json = { id: c.id, name: c.name, type: c.type };
        if (c.trade) o.trade = c.trade;
        if (c.phone) o.phone = c.phone;
        if (c.email) o.email = c.email;
        if (c.certifications) o.certifications = c.certifications;
        o.people = w.data.contacts.filter((x) => x.companyId === c.id).length;
        return o;
      }),
    };
  }
  out.link = project ? `/p/${project.id}/directory` : '/directory';
  return out;
}
