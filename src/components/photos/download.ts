import type { AttachmentRef } from '../../lib/types';
import { getFile } from '../../lib/attachments';

/** Saves a stored file to the person's device under its own name. False when the file could not be fetched. */
export async function downloadFile(ref: AttachmentRef): Promise<boolean> {
  try {
    const blob = await getFile(ref.id);
    if (!blob) return false;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = ref.name || 'photo';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return true;
  } catch {
    return false;
  }
}
