/**
 * A few bytes about the conversation that the launcher button can read without loading the chat
 * itself: whose it is, whether the panel was open, and whether a change is waiting for approval.
 * Keeping this apart is what lets the button load in an instant and the rest only on first use.
 */
export interface AssistantMeta {
  owner: string;
  open: boolean;
  active: boolean;
  attention: boolean;
}

const META_KEY = 'groundwork:assistant:meta';
export const META_EVENT = 'groundwork-assistant-meta';

const NONE: AssistantMeta = { owner: '', open: false, active: false, attention: false };

/** The saved state for this person. Someone else's, left in the tab from an earlier sign-in, reads as nothing. */
export function readMeta(owner: string): AssistantMeta {
  try {
    const saved = JSON.parse(sessionStorage.getItem(META_KEY) || 'null') as Partial<AssistantMeta> | null;
    if (saved && saved.owner === owner) return { ...NONE, ...saved };
  } catch {
    /* storage is switched off: carry on without it */
  }
  return { ...NONE, owner };
}

export function writeMeta(owner: string, patch: Partial<AssistantMeta>): void {
  try {
    sessionStorage.setItem(META_KEY, JSON.stringify({ ...readMeta(owner), ...patch, owner }));
  } catch {
    /* storage is full or switched off: the button just shows no dot */
  }
  try {
    window.dispatchEvent(new Event(META_EVENT));
  } catch {
    /* not in a browser */
  }
}
