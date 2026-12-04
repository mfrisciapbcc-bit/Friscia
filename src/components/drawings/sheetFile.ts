import type { AppData, AttachmentRef, ID, ToolRecord } from '../../lib/types';

/** Small helpers about the file behind a drawing. No PDF engine here, so any page may import them. */

/** Same ceiling as attachments elsewhere in the app. */
export const MAX_SHEET_BYTES = 50 * 1024 * 1024;

/** What the file pickers offer. */
export const SHEET_ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';

export function isSheetType(file: { type: string; name: string }): boolean {
  return file.type === 'application/pdf' || /^image\/(png|jpe?g)$/i.test(file.type) || /\.(pdf|png|jpe?g)$/i.test(file.name);
}

/** The uploaded file a drawing shows, if it has one. */
export function sheetFileOf(r: ToolRecord): AttachmentRef | null {
  const f = r.sheetFile as Partial<AttachmentRef> | null | undefined;
  if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !f.id) return null;
  return { id: f.id, name: typeof f.name === 'string' && f.name ? f.name : 'Sheet', size: Number(f.size) || 0, type: typeof f.type === 'string' ? f.type : '', addedAt: typeof f.addedAt === 'string' ? f.addedAt : '' };
}

/** Which page of that file is this sheet (1 for a single-sheet file). */
export function sheetPageOf(r: ToolRecord): number {
  const n = Number(r.sheetPage);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

const STATUS_ORDER = ['Current', 'Superseded', 'Void'];

/** A project's drawings in sheet-number order (A-2 before A-10); the current revision of a sheet comes first. */
export function drawingsInOrder(data: AppData, projectId: ID): ToolRecord[] {
  const rank = (r: ToolRecord) => {
    const i = STATUS_ORDER.indexOf(String(r.status ?? ''));
    return i < 0 ? STATUS_ORDER.length : i;
  };
  return (data.records.drawings ?? [])
    .filter((r) => r.projectId === projectId)
    .sort(
      (a, b) =>
        String(a.sheetNumber ?? '').localeCompare(String(b.sheetNumber ?? ''), undefined, { numeric: true, sensitivity: 'base' }) ||
        rank(a) - rank(b) ||
        String(b.revision ?? '').localeCompare(String(a.revision ?? ''), undefined, { numeric: true }) ||
        a.createdAt.localeCompare(b.createdAt),
    );
}

/** True when a drawing other than `exceptId` shows this file (sets share one file between their sheets). */
export function fileInUse(data: AppData, fileId: string, exceptId?: ID): boolean {
  return (data.records.drawings ?? []).some((r) => r.id !== exceptId && sheetFileOf(r)?.id === fileId);
}
