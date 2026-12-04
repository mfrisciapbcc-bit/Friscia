import type { LucideIcon } from 'lucide-react';
import {
  CalendarRange,
  Camera,
  Eye,
  FileCheck2,
  FileDiff,
  Handshake,
  Layers,
  ListChecks,
  MessageCircleQuestion,
  NotebookPen,
  Users,
  Wallet,
} from 'lucide-react';
import type { AppData, ID, Project, ToolRecord } from './types';
import { addDays, todayISO } from './format';
import { COST_CODE_OPTIONS } from './costCodes';
import { budgetRowForLine, lineInvoices, roundPercent, type BudgetRow } from '../components/budget/compute';

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'currency'
  | 'percent'
  | 'date'
  | 'time'
  | 'select'
  | 'contact'
  | 'contacts'
  | 'company'
  | 'checkbox'
  | 'costCode'
  | 'recordRef'
  | 'table';

export interface Ctx {
  data: AppData;
  project?: Project;
  userId: ID;
}

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  placeholder?: string;
  help?: string;
  /** Column span in the 6-column form grid. Defaults by type. */
  span?: 2 | 3 | 4 | 6;
  /** For recordRef: the tool key the field points at. */
  refTool?: string;
  /** For table fields: the columns of each row. */
  columns?: FieldDef[];
  /** For table fields: per-row total, summed in the footer. */
  rowTotal?: (row: Record<string, unknown>) => number;
  rowTotalLabel?: string;
  /** Extra footer sums for table columns (keys of numeric columns). */
  sumColumns?: string[];
  defaultValue?: (ctx: Ctx) => unknown;
  section?: string;
  /** Hide from the create/edit form (e.g. values set by workflow). */
  readOnly?: boolean;
  /** For number and percent fields: the lowest and highest value accepted; the box keeps what is typed within them. */
  min?: number;
  max?: number;
}

export type Tone = 'gray' | 'blue' | 'amber' | 'green' | 'red' | 'violet' | 'teal';

export interface StatusDef {
  value: string;
  tone: Tone;
  /** Terminal status: the item is done. */
  closed?: boolean;
  /** Set false for statuses that should not count as overdue or ball-in-court (e.g. Draft, Answered). */
  active?: boolean;
}

export interface ComputedDef {
  key: string;
  label: string;
  kind: 'currency' | 'number' | 'date' | 'text' | 'percent';
  value: (r: ToolRecord, ctx: Ctx) => unknown;
}

export type ToolGroup = 'Project Management' | 'Field' | 'Financials';

export interface ToolDef {
  key: string;
  name: string;
  singular: string;
  description: string;
  icon: LucideIcon;
  group: ToolGroup;
  numberPrefix: string;
  numberPad: number;
  titleField: string;
  /** Use this field instead of the auto number as the item's identifier (e.g. drawing sheet number). */
  identField?: string;
  statusField?: string;
  statuses?: StatusDef[];
  dueField?: string;
  ballInCourt?: (r: ToolRecord) => ID | undefined;
  amount?: (r: ToolRecord, ctx: Ctx) => number;
  fields: FieldDef[];
  computed?: ComputedDef[];
  listColumns: string[];
  defaultSort: { key: string; dir: 'asc' | 'desc' };
  /** Show a formal responses thread (RFIs) in addition to comments. */
  responses?: boolean;
  /** Tool renders its own list page. */
  customList?: boolean;
  /** Auto-set date fields when a status is reached. */
  statusDates?: Record<string, string>;
  /** Leave this tool's items out of "recent activity" feeds (e.g. bulk photo uploads). */
  quiet?: boolean;
}

/** The PBCC cost codes, each written the standard way ("7500-01 Roofing"). The list itself lives in costCodes.ts. */
export const COST_CODES: string[] = COST_CODE_OPTIONS;

const sevenDaysOut = () => addDays(todayISO(), 7);
const today = () => todayISO();
const me = (ctx: Ctx) => ctx.userId;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : Number(v) || 0);

export function tableRows(r: ToolRecord, key: string): Record<string, unknown>[] {
  const v = r[key];
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
}

/** Change-order total: sum of line items plus markup. */
export function changeOrderTotal(r: ToolRecord): number {
  const sub = tableRows(r, 'lineItems').reduce((s, row) => s + num(row.qty) * num(row.unitCost), 0);
  return Math.round(sub * (1 + num(r.markupPct) / 100) * 100) / 100;
}

const RFIS: ToolDef = {
  key: 'rfis',
  name: 'RFIs',
  singular: 'RFI',
  description: 'Requests for information to the design team, with responses and impact tracking.',
  icon: MessageCircleQuestion,
  group: 'Project Management',
  numberPrefix: 'RFI-',
  numberPad: 3,
  titleField: 'subject',
  statusField: 'status',
  statuses: [
    { value: 'Draft', tone: 'gray', active: false },
    { value: 'Open', tone: 'blue' },
    { value: 'Answered', tone: 'teal', active: false },
    { value: 'Closed', tone: 'green', closed: true },
  ],
  statusDates: { Closed: 'dateClosed' },
  dueField: 'dueDate',
  ballInCourt: (r) => (r.status === 'Open' ? str(r.assigneeId) : r.status === 'Answered' || r.status === 'Draft' ? str(r.rfiManagerId) : undefined),
  responses: true,
  fields: [
    { key: 'subject', label: 'Subject', type: 'text', required: true, span: 6, placeholder: 'e.g. Beam bearing at grid C/4 conflicts with existing duct' },
    { key: 'question', label: 'Question', type: 'textarea', required: true, span: 6 },
    { key: 'suggestedAnswer', label: 'Proposed solution', type: 'textarea', span: 6, help: 'Optional. Offer the fix you would like approved.' },
    { key: 'status', label: 'Status', type: 'select', options: ['Draft', 'Open', 'Answered', 'Closed'], defaultValue: () => 'Open', span: 2 },
    { key: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Normal', 'High'], defaultValue: () => 'Normal', span: 2 },
    { key: 'dueDate', label: 'Due date', type: 'date', defaultValue: sevenDaysOut, span: 2 },
    { key: 'rfiManagerId', label: 'RFI manager', type: 'contact', defaultValue: me, span: 2 },
    { key: 'assigneeId', label: 'Assigned to', type: 'contact', required: true, span: 2, help: 'Who owes the answer (ball in court while Open).' },
    { key: 'receivedFromId', label: 'Received from', type: 'contact', span: 2 },
    { key: 'dateInitiated', label: 'Date initiated', type: 'date', defaultValue: today, span: 2 },
    { key: 'dateClosed', label: 'Date closed', type: 'date', span: 2, readOnly: true },
    { key: 'specSection', label: 'Spec section', type: 'text', span: 2, placeholder: '08 71 00' },
    { key: 'drawingRef', label: 'Drawing / sheet', type: 'text', span: 2, placeholder: 'A-201, detail 4' },
    { key: 'location', label: 'Location', type: 'text', span: 4 },
    { key: 'costImpact', label: 'Cost impact', type: 'select', options: ['TBD', 'No', 'Yes'], defaultValue: () => 'TBD', span: 2, section: 'Impact' },
    { key: 'costImpactAmount', label: 'Est. cost', type: 'currency', span: 2, section: 'Impact' },
    { key: 'scheduleImpact', label: 'Schedule impact', type: 'select', options: ['TBD', 'No', 'Yes'], defaultValue: () => 'TBD', span: 2, section: 'Impact' },
    { key: 'scheduleImpactDays', label: 'Est. days', type: 'number', span: 2, section: 'Impact' },
  ],
  listColumns: ['number', 'subject', 'status', 'assigneeId', 'dueDate', 'costImpact', 'scheduleImpact'],
  defaultSort: { key: 'number', dir: 'desc' },
};

const SUBMITTALS: ToolDef = {
  key: 'submittals',
  name: 'Submittals',
  singular: 'Submittal',
  description: 'Shop drawings, product data and samples with review status, lead times and order-by dates.',
  icon: FileCheck2,
  group: 'Project Management',
  numberPrefix: 'SUB-',
  numberPad: 3,
  titleField: 'title',
  statusField: 'status',
  statuses: [
    { value: 'Draft', tone: 'gray', active: false },
    { value: 'Pending from Sub', tone: 'amber' },
    { value: 'Under Review', tone: 'blue' },
    { value: 'Revise & Resubmit', tone: 'red' },
    { value: 'Rejected', tone: 'red', closed: true },
    { value: 'Approved as Noted', tone: 'teal', closed: true },
    { value: 'Approved', tone: 'green', closed: true },
  ],
  statusDates: { Approved: 'returnedDate', 'Approved as Noted': 'returnedDate', 'Revise & Resubmit': 'returnedDate', Rejected: 'returnedDate', 'Under Review': 'submitDate' },
  dueField: 'dueDate',
  ballInCourt: (r) =>
    r.status === 'Under Review' ? str(r.approverId) : r.status === 'Pending from Sub' || r.status === 'Revise & Resubmit' || r.status === 'Draft' ? str(r.submittalManagerId) : undefined,
  fields: [
    { key: 'title', label: 'Title', type: 'text', required: true, span: 6, placeholder: 'e.g. Hollow metal doors and frames – shop drawings' },
    { key: 'specSection', label: 'Spec section', type: 'text', required: true, span: 2, placeholder: '08 11 13' },
    { key: 'type', label: 'Type', type: 'select', options: ['Product Data', 'Shop Drawings', 'Samples', 'Mock-Up', 'Calculations', 'Certificates', 'O&M Manual', 'Warranty', 'Other'], defaultValue: () => 'Product Data', span: 2 },
    { key: 'revision', label: 'Revision', type: 'number', defaultValue: () => 0, span: 2 },
    { key: 'status', label: 'Status', type: 'select', options: ['Draft', 'Pending from Sub', 'Under Review', 'Revise & Resubmit', 'Rejected', 'Approved as Noted', 'Approved'], defaultValue: () => 'Pending from Sub', span: 2 },
    { key: 'responsibleCompanyId', label: 'Responsible contractor', type: 'company', span: 4 },
    { key: 'submittalManagerId', label: 'Submittal manager', type: 'contact', defaultValue: me, span: 3 },
    { key: 'approverId', label: 'Approver (design team)', type: 'contact', span: 3 },
    { key: 'receivedDate', label: 'Received from sub', type: 'date', span: 2, section: 'Dates' },
    { key: 'submitDate', label: 'Sent for review', type: 'date', span: 2, section: 'Dates' },
    { key: 'dueDate', label: 'Review due', type: 'date', span: 2, section: 'Dates' },
    { key: 'returnedDate', label: 'Returned', type: 'date', span: 2, section: 'Dates' },
    { key: 'requiredOnSite', label: 'Required on site', type: 'date', span: 2, section: 'Dates' },
    { key: 'leadTimeDays', label: 'Lead time (days)', type: 'number', span: 2, section: 'Dates' },
    { key: 'description', label: 'Description / notes', type: 'textarea', span: 6 },
  ],
  computed: [
    {
      key: 'orderBy',
      label: 'Order by',
      kind: 'date',
      value: (r) => (r.requiredOnSite && num(r.leadTimeDays) ? addDays(str(r.requiredOnSite), -num(r.leadTimeDays)) : ''),
    },
  ],
  listColumns: ['number', 'specSection', 'title', 'revision', 'status', 'responsibleCompanyId', 'dueDate', 'orderBy'],
  defaultSort: { key: 'number', dir: 'asc' },
};

const CHANGE_ORDERS: ToolDef = {
  key: 'changeOrders',
  name: 'Change Orders',
  singular: 'Change Order',
  description: 'Potential and approved change orders on the prime contract and subcontracts, with line items.',
  icon: FileDiff,
  group: 'Financials',
  numberPrefix: 'PCO-',
  numberPad: 3,
  titleField: 'title',
  statusField: 'status',
  statuses: [
    { value: 'Draft', tone: 'gray', active: false },
    { value: 'Pending Pricing', tone: 'amber' },
    { value: 'Submitted', tone: 'blue' },
    { value: 'Approved', tone: 'green', closed: true },
    { value: 'Rejected', tone: 'red', closed: true },
    { value: 'Void', tone: 'gray', closed: true },
  ],
  statusDates: { Approved: 'dateApproved', Submitted: 'dateSubmitted' },
  dueField: 'dueDate',
  amount: (r) => changeOrderTotal(r),
  fields: [
    { key: 'title', label: 'Title', type: 'text', required: true, span: 6 },
    { key: 'contract', label: 'Contract', type: 'select', options: ['Prime Contract', 'Commitment'], defaultValue: () => 'Prime Contract', span: 2 },
    { key: 'status', label: 'Status', type: 'select', options: ['Draft', 'Pending Pricing', 'Submitted', 'Approved', 'Rejected', 'Void'], defaultValue: () => 'Pending Pricing', span: 2 },
    { key: 'reason', label: 'Reason', type: 'select', options: ['Owner Request', 'Design Error / Omission', 'Unforeseen Condition', 'Code Requirement', 'Allowance', 'Value Engineering', 'Schedule Recovery', 'Other'], defaultValue: () => 'Owner Request', span: 2 },
    { key: 'commitmentId', label: 'Commitment (if sub CO)', type: 'recordRef', refTool: 'commitments', span: 3 },
    { key: 'rfiId', label: 'Related RFI', type: 'recordRef', refTool: 'rfis', span: 3 },
    { key: 'dateSubmitted', label: 'Submitted', type: 'date', span: 2 },
    { key: 'dueDate', label: 'Response due', type: 'date', span: 2 },
    { key: 'dateApproved', label: 'Approved', type: 'date', span: 2 },
    { key: 'scheduleImpactDays', label: 'Schedule impact (days)', type: 'number', defaultValue: () => 0, span: 2 },
    { key: 'markupPct', label: 'Markup / OH&P (%)', type: 'percent', defaultValue: () => 10, span: 2 },
    { key: 'description', label: 'Description / justification', type: 'textarea', span: 6 },
    {
      key: 'lineItems',
      label: 'Line items',
      type: 'table',
      span: 6,
      columns: [
        { key: 'costCode', label: 'Cost code', type: 'costCode' },
        { key: 'description', label: 'Description', type: 'text' },
        { key: 'qty', label: 'Qty', type: 'number' },
        { key: 'unit', label: 'Unit', type: 'text' },
        { key: 'unitCost', label: 'Unit cost', type: 'currency' },
      ],
      rowTotal: (row) => num(row.qty) * num(row.unitCost),
      rowTotalLabel: 'Amount',
    },
  ],
  computed: [{ key: 'total', label: 'Total (with markup)', kind: 'currency', value: (r) => changeOrderTotal(r) }],
  listColumns: ['number', 'title', 'contract', 'status', 'reason', 'scheduleImpactDays', 'total'],
  defaultSort: { key: 'number', dir: 'desc' },
};

const DAILY_LOGS: ToolDef = {
  key: 'dailyLogs',
  name: 'Daily Log',
  singular: 'Daily Log',
  description: 'Weather, manpower, work performed, deliveries, visitors and safety, one log per day.',
  icon: NotebookPen,
  group: 'Field',
  numberPrefix: 'DL-',
  numberPad: 3,
  titleField: 'logDate',
  statusField: 'status',
  statuses: [
    { value: 'Draft', tone: 'gray', active: false },
    { value: 'Complete', tone: 'green', closed: true },
  ],
  fields: [
    { key: 'logDate', label: 'Log date', type: 'date', required: true, defaultValue: today, span: 2 },
    { key: 'status', label: 'Status', type: 'select', options: ['Draft', 'Complete'], defaultValue: () => 'Draft', span: 2 },
    { key: 'weatherDelay', label: 'Weather delay', type: 'checkbox', span: 2 },
    { key: 'weatherConditions', label: 'Conditions', type: 'select', options: ['Clear', 'Partly Cloudy', 'Overcast', 'Rain', 'Snow', 'Fog', 'Windy', 'Extreme Heat', 'Extreme Cold'], defaultValue: () => 'Clear', span: 2, section: 'Weather' },
    { key: 'tempHigh', label: 'High (°F)', type: 'number', span: 2, section: 'Weather' },
    { key: 'tempLow', label: 'Low (°F)', type: 'number', span: 2, section: 'Weather' },
    {
      key: 'manpower',
      label: 'Manpower',
      type: 'table',
      span: 6,
      section: 'Manpower',
      columns: [
        { key: 'companyId', label: 'Company', type: 'company' },
        { key: 'workers', label: 'Workers', type: 'number' },
        { key: 'hours', label: 'Hours each', type: 'number' },
        { key: 'location', label: 'Location / activity', type: 'text' },
      ],
      rowTotal: (row) => num(row.workers) * num(row.hours),
      rowTotalLabel: 'Man-hours',
      sumColumns: ['workers'],
    },
    { key: 'workPerformed', label: 'Work performed', type: 'textarea', span: 6, section: 'Activity' },
    { key: 'deliveries', label: 'Deliveries', type: 'textarea', span: 3, section: 'Activity' },
    { key: 'equipment', label: 'Equipment on site', type: 'textarea', span: 3, section: 'Activity' },
    { key: 'visitors', label: 'Visitors / inspections', type: 'textarea', span: 3, section: 'Activity' },
    { key: 'safety', label: 'Safety / incidents', type: 'textarea', span: 3, section: 'Activity' },
    { key: 'delays', label: 'Delays / issues', type: 'textarea', span: 6, section: 'Activity' },
  ],
  computed: [
    { key: 'workers', label: 'Workers', kind: 'number', value: (r) => tableRows(r, 'manpower').reduce((s, row) => s + num(row.workers), 0) },
    { key: 'manHours', label: 'Man-hours', kind: 'number', value: (r) => tableRows(r, 'manpower').reduce((s, row) => s + num(row.workers) * num(row.hours), 0) },
  ],
  listColumns: ['logDate', 'status', 'weatherConditions', 'tempHigh', 'workers', 'manHours', 'weatherDelay'],
  defaultSort: { key: 'logDate', dir: 'desc' },
};

const PUNCH: ToolDef = {
  key: 'punch',
  name: 'Punch List',
  singular: 'Punch Item',
  description: 'Deficiencies to correct before turnover, assigned to the responsible trade.',
  icon: ListChecks,
  group: 'Field',
  numberPrefix: 'P-',
  numberPad: 3,
  titleField: 'title',
  statusField: 'status',
  statuses: [
    { value: 'Open', tone: 'blue' },
    { value: 'Work Required', tone: 'amber' },
    { value: 'Ready for Review', tone: 'violet' },
    { value: 'Not Accepted', tone: 'red' },
    { value: 'Closed', tone: 'green', closed: true },
  ],
  dueField: 'dueDate',
  ballInCourt: (r) => (r.status === 'Ready for Review' ? str(r.punchManagerId) : r.status === 'Closed' ? undefined : str(r.assigneeId)),
  fields: [
    { key: 'title', label: 'Title', type: 'text', required: true, span: 6 },
    { key: 'location', label: 'Location', type: 'text', span: 2, placeholder: 'Room 104' },
    { key: 'status', label: 'Status', type: 'select', options: ['Open', 'Work Required', 'Ready for Review', 'Not Accepted', 'Closed'], defaultValue: () => 'Open', span: 2 },
    { key: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Medium', 'High'], defaultValue: () => 'Medium', span: 2 },
    { key: 'responsibleCompanyId', label: 'Responsible contractor', type: 'company', span: 2 },
    { key: 'assigneeId', label: 'Assignee', type: 'contact', span: 2 },
    { key: 'punchManagerId', label: 'Punch item manager', type: 'contact', defaultValue: me, span: 2 },
    { key: 'dueDate', label: 'Due date', type: 'date', defaultValue: sevenDaysOut, span: 2 },
    { key: 'description', label: 'Description', type: 'textarea', span: 6 },
  ],
  listColumns: ['number', 'title', 'location', 'status', 'responsibleCompanyId', 'assigneeId', 'dueDate'],
  defaultSort: { key: 'number', dir: 'asc' },
};

const OBSERVATIONS: ToolDef = {
  key: 'observations',
  name: 'Observations',
  singular: 'Observation',
  description: 'Safety, quality and environmental observations found during site walks.',
  icon: Eye,
  group: 'Field',
  numberPrefix: 'OBS-',
  numberPad: 3,
  titleField: 'title',
  statusField: 'status',
  statuses: [
    { value: 'Initiated', tone: 'amber' },
    { value: 'Ready for Review', tone: 'violet' },
    { value: 'Not Accepted', tone: 'red' },
    { value: 'Closed', tone: 'green', closed: true },
  ],
  dueField: 'dueDate',
  ballInCourt: (r) => (r.status === 'Ready for Review' ? str(r.createdById) : r.status === 'Closed' ? undefined : str(r.assigneeId)),
  fields: [
    { key: 'title', label: 'Title', type: 'text', required: true, span: 6 },
    { key: 'type', label: 'Type', type: 'select', options: ['Safety', 'Quality', 'Environmental', 'Housekeeping', 'Commissioning'], defaultValue: () => 'Safety', span: 2 },
    { key: 'status', label: 'Status', type: 'select', options: ['Initiated', 'Ready for Review', 'Not Accepted', 'Closed'], defaultValue: () => 'Initiated', span: 2 },
    { key: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Medium', 'High', 'Urgent'], defaultValue: () => 'Medium', span: 2 },
    { key: 'location', label: 'Location', type: 'text', span: 2 },
    { key: 'responsibleCompanyId', label: 'Responsible contractor', type: 'company', span: 2 },
    { key: 'assigneeId', label: 'Assignee', type: 'contact', span: 2 },
    { key: 'dueDate', label: 'Due date', type: 'date', defaultValue: () => addDays(todayISO(), 2), span: 2 },
    { key: 'description', label: 'Description', type: 'textarea', span: 6 },
  ],
  listColumns: ['number', 'title', 'type', 'status', 'priority', 'responsibleCompanyId', 'dueDate'],
  defaultSort: { key: 'number', dir: 'desc' },
};

const MEETINGS: ToolDef = {
  key: 'meetings',
  name: 'Meetings',
  singular: 'Meeting',
  description: 'Agendas and minutes for OAC, coordination and safety meetings, with action items.',
  icon: Users,
  group: 'Project Management',
  numberPrefix: 'MTG-',
  numberPad: 3,
  titleField: 'title',
  statusField: 'status',
  statuses: [
    { value: 'Scheduled', tone: 'blue', active: false },
    { value: 'Minutes Draft', tone: 'amber' },
    { value: 'Distributed', tone: 'green', closed: true },
  ],
  fields: [
    { key: 'title', label: 'Title', type: 'text', required: true, span: 6, placeholder: 'OAC Meeting #6' },
    { key: 'meetingType', label: 'Type', type: 'select', options: ['OAC', 'Subcontractor Coordination', 'Safety', 'Pre-Construction', 'Pre-Installation', 'Closeout', 'Internal'], defaultValue: () => 'OAC', span: 2 },
    { key: 'meetingDate', label: 'Date', type: 'date', required: true, defaultValue: today, span: 2 },
    { key: 'startTime', label: 'Start time', type: 'time', defaultValue: () => '10:00', span: 2 },
    { key: 'location', label: 'Location', type: 'text', span: 3, placeholder: 'Site trailer / Teams' },
    { key: 'status', label: 'Status', type: 'select', options: ['Scheduled', 'Minutes Draft', 'Distributed'], defaultValue: () => 'Scheduled', span: 3 },
    { key: 'attendeeIds', label: 'Attendees', type: 'contacts', span: 6 },
    {
      key: 'items',
      label: 'Agenda & action items',
      type: 'table',
      span: 6,
      columns: [
        { key: 'topic', label: 'Topic / discussion', type: 'text' },
        { key: 'ownerId', label: 'Owner', type: 'contact' },
        { key: 'dueDate', label: 'Due', type: 'date' },
        { key: 'status', label: 'Status', type: 'select', options: ['Open', 'Closed', 'Info'] },
      ],
    },
    { key: 'notes', label: 'General notes', type: 'textarea', span: 6 },
    { key: 'nextMeeting', label: 'Next meeting', type: 'date', span: 2 },
  ],
  computed: [
    { key: 'openActions', label: 'Open actions', kind: 'number', value: (r) => tableRows(r, 'items').filter((i) => i.status === 'Open').length },
  ],
  listColumns: ['number', 'title', 'meetingType', 'meetingDate', 'status', 'openActions'],
  defaultSort: { key: 'meetingDate', dir: 'desc' },
};

const SCHEDULE: ToolDef = {
  key: 'schedule',
  name: 'Schedule',
  singular: 'Activity',
  description: 'Activities, durations and progress, shown as a Gantt chart against today.',
  icon: CalendarRange,
  group: 'Project Management',
  numberPrefix: 'A',
  numberPad: 3,
  titleField: 'name',
  statusField: 'status',
  statuses: [
    { value: 'Not Started', tone: 'gray' },
    { value: 'In Progress', tone: 'blue' },
    { value: 'Complete', tone: 'green', closed: true },
  ],
  dueField: 'endDate',
  customList: true,
  fields: [
    { key: 'name', label: 'Activity name', type: 'text', required: true, span: 6 },
    { key: 'startDate', label: 'Start', type: 'date', required: true, defaultValue: today, span: 2 },
    { key: 'endDate', label: 'Finish', type: 'date', required: true, defaultValue: sevenDaysOut, span: 2 },
    { key: 'percentComplete', label: '% complete', type: 'percent', defaultValue: () => 0, span: 2 },
    { key: 'status', label: 'Status', type: 'select', options: ['Not Started', 'In Progress', 'Complete'], defaultValue: () => 'Not Started', span: 2 },
    { key: 'phase', label: 'Phase / area', type: 'text', span: 2, placeholder: 'Phase 1' },
    { key: 'responsibleCompanyId', label: 'Responsible', type: 'company', span: 2 },
    { key: 'milestone', label: 'Milestone', type: 'checkbox', span: 2 },
    { key: 'predecessors', label: 'Predecessors', type: 'text', span: 4, placeholder: 'A010, A020' },
    { key: 'notes', label: 'Notes', type: 'textarea', span: 6 },
  ],
  listColumns: ['number', 'name', 'startDate', 'endDate', 'percentComplete', 'status', 'responsibleCompanyId'],
  defaultSort: { key: 'startDate', dir: 'asc' },
};

const DRAWINGS: ToolDef = {
  key: 'drawings',
  name: 'Drawings',
  singular: 'Drawing',
  description: 'The current drawing log: sheets, revisions, issue sets and superseded sheets.',
  icon: Layers,
  group: 'Project Management',
  numberPrefix: 'DWG-',
  numberPad: 3,
  titleField: 'title',
  identField: 'sheetNumber',
  statusField: 'status',
  statuses: [
    { value: 'Current', tone: 'green' },
    { value: 'Superseded', tone: 'gray', closed: true },
    { value: 'Void', tone: 'red', closed: true },
  ],
  fields: [
    { key: 'sheetNumber', label: 'Sheet number', type: 'text', required: true, span: 2, placeholder: 'A-201' },
    { key: 'title', label: 'Sheet title', type: 'text', required: true, span: 4, placeholder: 'Second Floor Plan' },
    { key: 'discipline', label: 'Discipline', type: 'select', options: ['General', 'Civil', 'Architectural', 'Structural', 'Mechanical', 'Electrical', 'Plumbing', 'Fire Protection', 'Landscape'], defaultValue: () => 'Architectural', span: 2 },
    { key: 'revision', label: 'Revision', type: 'text', defaultValue: () => '0', span: 2 },
    { key: 'status', label: 'Status', type: 'select', options: ['Current', 'Superseded', 'Void'], defaultValue: () => 'Current', span: 2 },
    { key: 'setName', label: 'Drawing set', type: 'text', defaultValue: () => 'Issued for Construction', span: 3 },
    { key: 'issueDate', label: 'Issue date', type: 'date', defaultValue: today, span: 3 },
    { key: 'notes', label: 'Notes', type: 'textarea', span: 6 },
  ],
  // The sheet PDF and its markups are saved on the drawing by the viewer, not typed into the form:
  //   sheetFile  the uploaded PDF (an attachment reference)
  //   sheetPage  which page of that PDF is this sheet (1 when the file is a single sheet)
  //   markups    the markups and pinned comments drawn on the sheet
  computed: [
    { key: 'sheet', label: 'PDF', kind: 'text', value: (r) => (r.sheetFile ? 'Attached' : '') },
    { key: 'markupCount', label: 'Markups', kind: 'number', value: (r) => (Array.isArray(r.markups) && r.markups.length ? r.markups.length : '') },
  ],
  listColumns: ['sheetNumber', 'title', 'discipline', 'revision', 'setName', 'issueDate', 'sheet', 'markupCount', 'status'],
  defaultSort: { key: 'sheetNumber', dir: 'asc' },
};

export const PHOTO_PHASES = ['Pre-construction', 'Progress', 'Final'] as const;
export type PhotoPhase = (typeof PHOTO_PHASES)[number];

const PHOTOS: ToolDef = {
  key: 'photos',
  name: 'Photos',
  singular: 'Photo',
  description: 'Pre-construction, progress and final photos of the job.',
  icon: Camera,
  group: 'Field',
  numberPrefix: 'PH-',
  numberPad: 4,
  titleField: 'caption',
  customList: true,
  quiet: true,
  // The picture itself is saved by the Photos page, not typed into a form:
  //   image, thumb   attachment references for the full-size picture and its small preview
  //                  (both are also listed in `attachments`, so deleting the photo deletes the files)
  //   width, height  pixel size of the full-size picture
  fields: [
    { key: 'caption', label: 'Caption', type: 'text', span: 6 },
    { key: 'phase', label: 'Phase', type: 'select', options: [...PHOTO_PHASES], required: true, defaultValue: () => 'Progress', span: 2 },
    { key: 'takenOn', label: 'Date taken', type: 'date', defaultValue: today, span: 2 },
    { key: 'area', label: 'Location / area', type: 'text', span: 2, placeholder: 'Roof, north elevation, Room 104' },
    { key: 'notes', label: 'Notes', type: 'textarea', span: 6 },
  ],
  listColumns: ['number', 'caption', 'phase', 'takenOn', 'area'],
  defaultSort: { key: 'takenOn', dir: 'desc' },
};

/** Approved commitment change orders linked to a commitment. */
export function commitmentChanges(ctx: Ctx, commitmentId: ID, approvedOnly = true): number {
  return (ctx.data.records.changeOrders ?? [])
    .filter((co) => co.commitmentId === commitmentId && co.contract === 'Commitment' && (!approvedOnly || co.status === 'Approved'))
    .reduce((s, co) => s + changeOrderTotal(co), 0);
}

const COMMITMENTS: ToolDef = {
  key: 'commitments',
  name: 'Commitments',
  singular: 'Commitment',
  description: 'Subcontracts and purchase orders: value, approved changes, billing and retainage.',
  icon: Handshake,
  group: 'Financials',
  numberPrefix: 'SC-',
  numberPad: 3,
  titleField: 'title',
  statusField: 'status',
  statuses: [
    { value: 'Draft', tone: 'gray' },
    { value: 'Out for Signature', tone: 'amber' },
    { value: 'Executed', tone: 'blue' },
    { value: 'Complete', tone: 'green', closed: true },
    { value: 'Terminated', tone: 'red', closed: true },
  ],
  amount: (r, ctx) => num(r.originalValue) + commitmentChanges(ctx, r.id),
  fields: [
    { key: 'title', label: 'Scope / title', type: 'text', required: true, span: 6, placeholder: 'HVAC – furnish and install' },
    { key: 'companyId', label: 'Contractor / vendor', type: 'company', required: true, span: 3 },
    { key: 'contractType', label: 'Type', type: 'select', options: ['Subcontract', 'Purchase Order'], defaultValue: () => 'Subcontract', span: 3 },
    { key: 'status', label: 'Status', type: 'select', options: ['Draft', 'Out for Signature', 'Executed', 'Complete', 'Terminated'], defaultValue: () => 'Draft', span: 2 },
    { key: 'costCode', label: 'Cost code', type: 'costCode', span: 4 },
    { key: 'originalValue', label: 'Original value', type: 'currency', span: 2, section: 'Money' },
    { key: 'billedToDate', label: 'Billed to date', type: 'currency', span: 2, section: 'Money' },
    { key: 'retainagePct', label: 'Retainage (%)', type: 'percent', defaultValue: () => 10, span: 2, section: 'Money' },
    { key: 'executedDate', label: 'Executed', type: 'date', span: 2, section: 'Dates' },
    { key: 'startDate', label: 'Start', type: 'date', span: 2, section: 'Dates' },
    { key: 'completionDate', label: 'Completion', type: 'date', span: 2, section: 'Dates' },
    { key: 'scopeOfWork', label: 'Scope of work', type: 'textarea', span: 6, section: 'Scope' },
    { key: 'inclusions', label: 'Inclusions', type: 'textarea', span: 3, section: 'Scope' },
    { key: 'exclusions', label: 'Exclusions', type: 'textarea', span: 3, section: 'Scope' },
  ],
  computed: [
    { key: 'approvedChanges', label: 'Approved COs', kind: 'currency', value: (r, ctx) => commitmentChanges(ctx, r.id) },
    { key: 'revisedValue', label: 'Revised value', kind: 'currency', value: (r, ctx) => num(r.originalValue) + commitmentChanges(ctx, r.id) },
    {
      key: 'percentBilled',
      label: '% billed',
      kind: 'percent',
      value: (r, ctx) => {
        const v = num(r.originalValue) + commitmentChanges(ctx, r.id);
        return v ? Math.round((num(r.billedToDate) / v) * 100) : 0;
      },
    },
    { key: 'retainageHeld', label: 'Retainage held', kind: 'currency', value: (r) => (num(r.billedToDate) * num(r.retainagePct)) / 100 },
    { key: 'remaining', label: 'Remaining to bill', kind: 'currency', value: (r, ctx) => num(r.originalValue) + commitmentChanges(ctx, r.id) - num(r.billedToDate) },
  ],
  listColumns: ['number', 'title', 'companyId', 'status', 'originalValue', 'approvedChanges', 'revisedValue', 'percentBilled'],
  defaultSort: { key: 'number', dir: 'asc' },
};

/** A figure from the Budget page row for the line's cost code (see components/budget/compute.ts), so the two never disagree. */
const budgetFigure = (pick: (row: BudgetRow) => number) => (r: ToolRecord, ctx: Ctx) => {
  const row = budgetRowForLine(ctx.data, r, ctx.project);
  return row ? pick(row) : 0;
};

const BUDGET: ToolDef = {
  key: 'budget',
  name: 'Budget',
  singular: 'Budget Line',
  description: 'Budget by cost code against change orders, commitments, invoices and projected cost.',
  icon: Wallet,
  group: 'Financials',
  numberPrefix: 'B-',
  numberPad: 3,
  titleField: 'costCode',
  customList: true,
  fields: [
    { key: 'costCode', label: 'Cost code', type: 'costCode', required: true, span: 4, help: 'Search the company cost codes by number or name. Anything else you type is kept exactly as typed.' },
    { key: 'companyId', label: 'Sub / vendor', type: 'company', span: 2 },
    { key: 'originalBudget', label: 'Original budget', type: 'currency', required: true, span: 2 },
    { key: 'percentComplete', label: 'Typed % complete', type: 'percent', span: 2, min: 0, max: 100, help: 'Optional, 0 to 100. Leave blank and it is worked out from what has been invoiced.' },
    {
      key: 'invoices',
      label: 'Invoices',
      type: 'table',
      span: 6,
      columns: [
        { key: 'date', label: 'Date', type: 'date' },
        { key: 'invoiceNo', label: 'Invoice no.', type: 'text' },
        { key: 'amount', label: 'Amount', type: 'currency' },
        { key: 'note', label: 'Note', type: 'text' },
      ],
      sumColumns: ['amount'],
    },
    { key: 'notes', label: 'Notes', type: 'textarea', span: 6 },
  ],
  computed: [
    { key: 'approvedChanges', label: 'Approved COs', kind: 'currency', value: budgetFigure((row) => row.approved) },
    { key: 'revisedBudget', label: 'Revised budget', kind: 'currency', value: budgetFigure((row) => row.revised) },
    { key: 'committed', label: 'Committed', kind: 'currency', value: budgetFigure((row) => row.committed) },
    { key: 'invoicedHere', label: 'Invoices on this line', kind: 'currency', value: (r) => lineInvoices(r).reduce((s, i) => s + i.amount, 0) },
    { key: 'invoiced', label: 'Invoiced to date', kind: 'currency', value: budgetFigure((row) => row.invoiced) },
    {
      key: 'percentShown',
      label: '% complete',
      kind: 'text',
      // Blank, like the Budget page, when there is nothing to measure against (no revised budget, or a profit line).
      value: (r, ctx) => {
        const pct = budgetRowForLine(ctx.data, r, ctx.project)?.percentComplete;
        return pct == null ? '' : `${roundPercent(pct)}%`;
      },
    },
    { key: 'remaining', label: 'Remaining', kind: 'currency', value: budgetFigure((row) => row.remaining) },
  ],
  listColumns: ['costCode', 'companyId', 'originalBudget', 'revisedBudget', 'invoiced', 'percentShown', 'remaining'],
  defaultSort: { key: 'costCode', dir: 'asc' },
};

export const TOOLS: ToolDef[] = [RFIS, SUBMITTALS, MEETINGS, SCHEDULE, DRAWINGS, DAILY_LOGS, PHOTOS, PUNCH, OBSERVATIONS, BUDGET, COMMITMENTS, CHANGE_ORDERS];

export const TOOL_MAP: Record<string, ToolDef> = Object.fromEntries(TOOLS.map((t) => [t.key, t]));

export const TOOL_GROUPS: ToolGroup[] = ['Project Management', 'Field', 'Financials'];

export function getTool(key: string | undefined): ToolDef | undefined {
  return key ? TOOL_MAP[key] : undefined;
}

export function statusDef(tool: ToolDef, value: unknown): StatusDef | undefined {
  return tool.statuses?.find((s) => s.value === value);
}

export function isClosed(tool: ToolDef, r: ToolRecord): boolean {
  if (!tool.statusField) return false;
  return !!statusDef(tool, r[tool.statusField])?.closed;
}

export function isActive(tool: ToolDef, r: ToolRecord): boolean {
  if (!tool.statusField) return true;
  const s = statusDef(tool, r[tool.statusField]);
  if (!s) return true;
  return !s.closed && s.active !== false;
}

/** True when the item is open and the ball is in this person's court. */
export function inCourtOf(tool: ToolDef, r: ToolRecord, userId: ID): boolean {
  return !!tool.ballInCourt && !isClosed(tool, r) && tool.ballInCourt(r) === userId;
}

/** Lower-case a noun for use mid-sentence, keeping acronyms like RFI or RFIs. */
export function nounLower(s: string): string {
  return s
    .split(' ')
    .map((w) => (/^[A-Z]{2,}s?$/.test(w) ? w : w.toLowerCase()))
    .join(' ');
}

export function isOverdue(tool: ToolDef, r: ToolRecord, today = todayISO()): boolean {
  if (!tool.dueField) return false;
  const due = r[tool.dueField];
  if (typeof due !== 'string' || !due) return false;
  if (!isActive(tool, r)) return false;
  if (tool.key === 'schedule' && num(r.percentComplete) >= 100) return false;
  return due < today;
}

export function recordIdent(tool: ToolDef, r: ToolRecord): string {
  if (tool.identField) return str(r[tool.identField]) || r.number;
  return r.number;
}

export function recordTitle(tool: ToolDef, r: ToolRecord): string {
  const v = r[tool.titleField];
  if (tool.key === 'dailyLogs' && typeof v === 'string') {
    const d = new Date(`${v}T00:00:00`);
    return isNaN(d.getTime()) ? 'Daily log' : `Daily log – ${d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  if (tool.key === 'photos' && !(typeof v === 'string' && v)) {
    const d = typeof r.takenOn === 'string' && r.takenOn ? new Date(`${r.takenOn}T00:00:00`) : null;
    const phase = typeof r.phase === 'string' && r.phase ? `${r.phase} photo` : 'Photo';
    return d && !isNaN(d.getTime()) ? `${phase} – ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : phase;
  }
  return typeof v === 'string' && v ? v : '(untitled)';
}

export function fieldDef(tool: ToolDef, key: string): FieldDef | undefined {
  return tool.fields.find((f) => f.key === key);
}

export function computedDef(tool: ToolDef, key: string): ComputedDef | undefined {
  return tool.computed?.find((c) => c.key === key);
}

export function columnLabel(tool: ToolDef, key: string): string {
  if (key === 'number') return '#';
  return fieldDef(tool, key)?.label ?? computedDef(tool, key)?.label ?? key;
}
