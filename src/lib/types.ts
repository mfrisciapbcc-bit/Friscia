export type ID = string;

export type ProjectStage =
  | 'Bidding'
  | 'Pre-Construction'
  | 'Course of Construction'
  | 'Closeout'
  | 'Complete'
  | 'On Hold';

export interface Project {
  id: ID;
  number: string;
  name: string;
  address: string;
  city: string;
  state: string;
  owner: string;
  stage: ProjectStage;
  contractValue: number;
  startDate: string; // yyyy-mm-dd
  endDate: string;
  description: string;
  projectManagerId?: ID;
  superintendentId?: ID;
  createdAt: string;
}

export type CompanyType =
  | 'Owner'
  | 'Architect'
  | 'Engineer'
  | 'General Contractor'
  | 'Subcontractor'
  | 'Supplier'
  | 'Consultant';

export interface Company {
  id: ID;
  name: string;
  type: CompanyType;
  trade: string;
  phone: string;
  email: string;
  address: string;
  certifications: string; // e.g. MBE, WBE, DBE
  notes: string;
}

export interface Contact {
  id: ID;
  companyId: ID;
  name: string;
  title: string;
  email: string;
  phone: string;
  projectIds: ID[];
}

export interface Comment {
  id: ID;
  authorId: ID;
  date: string; // ISO timestamp
  text: string;
  kind: 'comment' | 'response' | 'official' | 'event';
}

export interface AttachmentRef {
  id: ID;
  name: string;
  size: number;
  type: string;
  addedAt: string;
}

/** A markup or pinned comment drawn on a drawing sheet. The drawing viewer owns the rest of its shape. */
export type StoredMarkup = { id: ID } & Record<string, unknown>;

/** Generic record stored by every project tool (RFIs, Submittals, etc.). */
export interface ToolRecord {
  id: ID;
  projectId: ID;
  number: string;
  createdAt: string;
  updatedAt: string;
  createdById: ID;
  comments: Comment[];
  attachments: AttachmentRef[];
  // Tool-specific fields
  [field: string]: unknown;
}

export interface Settings {
  currentUserId: ID;
  companyName: string;
}

export interface AppData {
  version: number;
  settings: Settings;
  projects: Project[];
  companies: Company[];
  contacts: Contact[];
  records: Record<string, ToolRecord[]>;
}
