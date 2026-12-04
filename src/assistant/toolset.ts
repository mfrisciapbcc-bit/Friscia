/**
 * The assistant's tools as the model sees them: names, descriptions and input shapes. The list is
 * built once when this file loads and never changes after that, because the API caches the tool
 * list together with the instructions and one changed character would throw that cache away.
 */
import { z } from 'zod';
import { TOOLS } from '../lib/tools';
import { CHANGE_NAMES, type ChangeName } from './changes';
import { ToolError, findPeople, findProject, findRecord, findTool, getBudget, getItem, getSchedule, listProjects, projectOverview, searchItems, type Json, type World } from './data';
import { recordIdent } from '../lib/tools';

const toolKey = z.string().describe(`Which tool. One of: ${TOOLS.map((t) => t.key).join(', ')}.`);
const projectRef = z.string().describe('The project: its id (best), its number, or its exact name.');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Write dates as YYYY-MM-DD');
const limit = z.number().int().min(1).max(50).optional().describe('How many to return. Default 25, at most 50.');
const offset = z.number().int().min(0).optional().describe('How many to skip, to read the next page. Default 0.');

const schemas = {
  list_projects: z.object({}).strict(),
  get_project: z.object({ project: projectRef }).strict(),
  search_items: z
    .object({
      project: projectRef.optional().describe('Limit to one project (id, number or exact name). Leave out to search every project.'),
      tool: toolKey.optional().describe(`Limit to one tool: ${TOOLS.map((t) => t.key).join(', ')}. Leave out to search every tool.`),
      state: z.enum(['open', 'closed', 'any']).optional().describe('open = not yet in a finished status; closed = in a finished status. Default any.'),
      status: z.string().optional().describe('An exact status, for example "Under Review". See the data dictionary for each tool\'s statuses.'),
      overdue: z.boolean().optional().describe('true = only items past their due date that are still active.'),
      ball_in_court: z.string().optional().describe('Only items waiting on this person: a contact id, an exact name, or "me" for the person asking.'),
      company: z.string().optional().describe('Only items that involve this company (id or name), directly or through one of its people.'),
      text: z.string().optional().describe('Words to look for in numbers, titles, descriptions, line items and comments. Every word must appear.'),
      due_from: isoDate.optional().describe('Due on or after this date (YYYY-MM-DD).'),
      due_to: isoDate.optional().describe('Due on or before this date (YYYY-MM-DD).'),
      updated_since: isoDate.optional().describe('Changed on or after this date (YYYY-MM-DD).'),
      sort: z.enum(['due', 'updated', 'number']).optional().describe('due = soonest due first; updated = most recently changed first (default); number = by item number.'),
      limit,
      offset,
    })
    .strict(),
  get_item: z
    .object({
      tool: toolKey,
      id: z.string().describe('The item id from a look-up (for example "r_ab12cd").'),
      comments: z.number().int().min(0).max(50).optional().describe('How many of the latest comments to include. Default 20.'),
      table_offset: z.number().int().min(0).optional().describe('For an item with a long list (invoices, line items): the row to start each list at, to read rows past the first 100. Default 0.'),
    })
    .strict(),
  get_budget: z.object({ project: projectRef, limit, offset }).strict(),
  get_schedule: z
    .object({
      project: projectRef,
      view: z.enum(['look_ahead', 'late', 'all']).optional().describe('look_ahead = under way or starting within the window (default); late = past the finish date and not complete; all = every activity.'),
      days: z.number().int().min(1).max(180).optional().describe('Length of the look-ahead window in days. Default 21 (three weeks).'),
      limit,
      offset,
    })
    .strict(),
  find_people: z
    .object({
      text: z.string().optional().describe('Words to look for in names, titles, emails, company names and trades. Leave out to list everyone.'),
      project: projectRef.optional().describe('Limit to people and companies on one project.'),
      kind: z.enum(['people', 'companies', 'both']).optional().describe('Default both.'),
      limit,
      offset,
    })
    .strict(),
  create_item: z
    .object({
      project: projectRef,
      tool: toolKey,
      fields: z.record(z.string(), z.unknown()).describe('Field key -> value, using the keys and value formats in the data dictionary. Include every required field.'),
    })
    .strict(),
  update_item: z
    .object({
      tool: toolKey,
      id: z.string().describe('The item id from a look-up.'),
      fields: z.record(z.string(), z.unknown()).describe('Only the fields to change: field key -> new value. Use null to empty a field. To change the status, set the status field.'),
    })
    .strict(),
  add_comment: z.object({ tool: toolKey, id: z.string().describe('The item id from a look-up.'), text: z.string().describe('The comment, in plain text, as the person would write it.') }).strict(),
  update_project: z
    .object({
      project: projectRef,
      fields: z.record(z.string(), z.unknown()).describe('Only the details to change: key -> new value. See "Project details" in the data dictionary.'),
    })
    .strict(),
} as const;

export type ToolName = keyof typeof schemas;
export type ReadName = Exclude<ToolName, ChangeName>;

const descriptions: Record<ToolName, string> = {
  list_projects:
    'List every project with its id, number, name, stage, people in charge, dates, and three headline counts: open items, overdue items, and items waiting on the person asking. Call this first when a question is about "my projects", about several projects, or names a project you have not seen yet.',
  get_project:
    'One project at a glance: its details, who is on it, how many items each tool holds by status, the overdue items (soonest due first), how far along the schedule is, and the latest activity. Use it for "how is this job doing" and "what needs attention" questions before drilling in with search_items.',
  search_items:
    'Find items (RFIs, submittals, punch items, change orders, daily logs and so on) in one project or all of them. Combine any of the filters. Returns short entries with id, number, title, status, due date, who it is waiting on and a link, plus the total and counts by tool or status, so you can answer "how many" without reading every page. Results come 25 at a time; use offset to read on. Late schedule activities are not included in cross-tool "overdue" searches; use get_schedule for those.',
  get_item:
    'Everything about one item: every filled-in field with its label, calculated values, line items, the latest comments and history, and the names of attached files (you cannot open the files themselves). Call it before you describe an item in detail or propose a change to it, so you work from what it holds now.',
  get_budget:
    'The project budget exactly as the Budget page calculates it: one row per cost code (50 at a time; use offset to read on), each section with its codes and subtotals, plus totals and the contract summary. Amounts are dollars. A row lists its latest 10 invoices, commitments and change orders and gives the full count; get_item on the budget line has every invoice. Use it for budget, cost, commitment, variance and margin questions.',
  get_schedule:
    'Schedule activities for one project: the look-ahead (what is under way or starting soon), what is late, or everything, with start, finish and percent complete, plus overall percent complete and the count of late activities.',
  find_people:
    'Search the directory of people and companies, across the team or on one project. Returns ids you need for person and company fields, and contact details.',
  create_item:
    'Propose a new item in any tool. This does not create it: the person sees a card listing every field that will be set and must approve it. The result tells you whether they approved. Photos and drawings cannot be created this way because they start from an uploaded file.',
  update_item:
    'Propose changes to fields of an existing item, including its status. This does not change it: the person sees a card with each field, its value now and the new value, and must approve it. The result tells you whether they approved.',
  add_comment:
    'Propose adding a comment to an item, under the name of the person asking. This does not post it: the person sees the exact text on a card and must approve it. The result tells you whether they approved.',
  update_project:
    'Propose changes to a project\'s details (name, number, stage, address, owner, contract value, dates, project manager, superintendent, description). This does not change them: the person sees a card with each detail, its value now and the new value, and must approve it.',
};

/** The request field `tools`, in a fixed order. */
export interface ApiTool {
  name: string;
  description: string;
  input_schema: { type: 'object'; [k: string]: unknown };
  eager_input_streaming: true;
}

function strip(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strip);
  if (schema && typeof schema === 'object') {
    const out: Json = {};
    for (const [k, v] of Object.entries(schema as Json)) {
      if (k === '$schema' || k === 'propertyNames' || k === 'pattern') continue;
      out[k] = strip(v);
    }
    return out;
  }
  return schema;
}

export const API_TOOLS: ApiTool[] = (Object.keys(schemas) as ToolName[]).map((name) => ({
  name,
  description: descriptions[name],
  input_schema: strip(z.toJSONSchema(schemas[name])) as ApiTool['input_schema'],
  eager_input_streaming: true,
}));

export function isToolName(name: string): name is ToolName {
  return name in schemas;
}

export function isChangeName(name: string): name is ChangeName {
  return (CHANGE_NAMES as string[]).includes(name);
}

/** Check a tool call's input against its shape. The words in a failure are written for the model. */
export function checkInput(name: ToolName, input: unknown): { ok: true; input: Json } | { ok: false; message: string } {
  const parsed = schemas[name].safeParse(input);
  if (parsed.success) return { ok: true, input: parsed.data as Json };
  return { ok: false, message: `The input for ${name} is not valid, so nothing was done. ${z.prettifyError(parsed.error).replace(/\s*\n\s*/g, ' ')} Fix the input and call the tool again.` };
}

const readers: Record<ReadName, (w: World, input: never) => Json> = {
  list_projects: (w) => listProjects(w),
  get_project: projectOverview,
  search_items: searchItems,
  get_item: getItem,
  get_budget: getBudget,
  get_schedule: getSchedule,
  find_people: findPeople,
};

export interface ToolOutcome {
  ok: boolean;
  /** What goes back to the model. */
  content: string;
  /** The look-up worked and matched nothing at all. */
  empty?: boolean;
  /** It failed because a name matched more than one project, item or person. */
  ambiguous?: boolean;
}

/** True when a look-up's result holds a total and every total is zero. */
function isEmpty(result: Json): boolean {
  const totals: unknown[] = [];
  if ('total' in result) totals.push(result.total);
  for (const key of ['people', 'companies']) {
    const part = result[key];
    if (part && typeof part === 'object' && 'total' in part) totals.push((part as Json).total);
  }
  return totals.length > 0 && totals.every((t) => t === 0);
}

export function runRead(name: ReadName, input: Json, w: World): ToolOutcome {
  try {
    const result = readers[name](w, input as never);
    return { ok: true, content: JSON.stringify(result), empty: isEmpty(result) };
  } catch (e) {
    if (e instanceof ToolError) return { ok: false, content: e.message, ambiguous: e.ambiguous };
    return { ok: false, content: 'That look-up failed inside the app. Try a different look-up, or tell the person you could not read this.' };
  }
}

/** A project as the person knows it, or '' when the reference does not single one out. Never the raw reference. */
function projectName(w: World, ref: unknown): string {
  if (typeof ref !== 'string' || !ref) return '';
  try {
    const p = findProject(w.data, ref);
    return p.number || p.name;
  } catch {
    return '';
  }
}

function toolName(ref: unknown): string {
  if (typeof ref !== 'string' || !ref) return '';
  try {
    return findTool(ref).name;
  } catch {
    return '';
  }
}

/**
 * One quiet line for the conversation saying what was looked up, in the person's words. A look-up
 * that failed says "Could not ..." (and why, when a name matched more than one thing); one that
 * worked but matched nothing says so. A reference the app could not resolve is never printed as
 * typed, because it may be an internal id.
 */
export function activityLine(name: ReadName, input: Json, w: World, outcome: ToolOutcome): string {
  /** " on EC49", " on that project" when it could not be resolved, or `all` when no project was given. */
  const on = (ref: unknown, all = '') => {
    if (typeof ref !== 'string' || !ref) return all;
    const p = projectName(w, ref);
    return p ? ` on ${p}` : ' on that project';
  };
  // [what was done, what could not be done, the words added when nothing matched]
  let line: [string, string, string];
  switch (name) {
    case 'list_projects':
      line = ['Looked at the list of projects', 'Could not read the list of projects', ', but there are none yet'];
      break;
    case 'get_project': {
      const p = projectName(w, input.project);
      line = p ? [`Looked up project ${p}`, `Could not look up project ${p}`, ''] : ['Looked up a project', 'Could not look up that project', ''];
      break;
    }
    case 'search_items': {
      const bits: string[] = [];
      if (input.overdue) bits.push('overdue');
      if (input.state === 'open' || input.state === 'closed') bits.push(String(input.state));
      if (typeof input.status === 'string' && input.status) bits.push(`"${input.status}"`);
      bits.push(toolName(input.tool) || 'items');
      let what = bits.join(' ');
      if (typeof input.text === 'string' && input.text) what += ` mentioning "${input.text}"`;
      if (typeof input.ball_in_court === 'string' && input.ball_in_court) what += input.ball_in_court.toLowerCase() === 'me' ? ' waiting on you' : ' waiting on one person';
      what += on(input.project, ' across all projects');
      line = [`Looked up ${what}`, `Could not look up ${what}`, ' and found none'];
      break;
    }
    case 'get_item': {
      let tool: ReturnType<typeof findTool> | null = null;
      try {
        tool = findTool(String(input.tool));
        const r = findRecord(w.data, tool, String(input.id));
        const what = `${recordIdent(tool, r)}${on(r.projectId)}`;
        line = [`Read ${what}`, `Could not read ${what}`, ''];
      } catch {
        const what = tool ? `that ${tool.singular}` : 'that item';
        line = [`Read ${what}`, `Could not find ${what}`, ''];
      }
      break;
    }
    case 'get_budget':
      line = [`Looked up the budget${on(input.project)}`, `Could not look up the budget${on(input.project)}`, ''];
      break;
    case 'get_schedule': {
      const what = `${input.view === 'late' ? 'late schedule activities' : input.view === 'all' ? 'the schedule' : 'the schedule look-ahead'}${on(input.project)}`;
      line = [`Looked up ${what}`, `Could not look up ${what}`, input.view === 'late' ? ' and found none' : ', but there is nothing on it'];
      break;
    }
    case 'find_people': {
      const what = typeof input.text === 'string' && input.text ? `the directory for "${input.text}"${on(input.project)}` : `the directory${on(input.project)}`;
      line = [`Searched ${what}`, `Could not search ${what}`, ' and found nobody'];
      break;
    }
  }
  if (!outcome.ok) return outcome.ambiguous ? `${line[1]}: more than one matched` : line[1];
  return outcome.empty && line[2] ? line[0] + line[2] : line[0];
}
