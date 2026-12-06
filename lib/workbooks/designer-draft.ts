import type { WorkbookTemplate } from './template';

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
const ttl = 7 * 24 * 60 * 60 * 1000;
const key = (owner: string) => 'ffts:workbook-designer:draft:' + owner;

export function storeDesignerDraft(
  storage: DraftStorage,
  owner: string,
  draft: WorkbookTemplate | null,
  now = Date.now()
): void {
  if (!owner) return;
  if (draft) storage.setItem(key(owner), JSON.stringify({ draft, updatedAt: now }));
  else storage.removeItem(key(owner));
}

export function recoverDesignerDraft(
  storage: DraftStorage,
  owner: string,
  now = Date.now()
): WorkbookTemplate | null {
  if (!owner) return null;
  const raw = storage.getItem(key(owner));
  if (!raw) return null;
  try {
    const { draft, updatedAt } = JSON.parse(raw);
    if (
      now - updatedAt <= ttl &&
      now >= updatedAt &&
      typeof draft?.name === 'string' &&
      typeof draft.id === 'string' &&
      Number.isSafeInteger(draft.version) &&
      draft.version > 0 &&
      Array.isArray(draft.sections) &&
      draft.sections.length &&
      draft.sections.every(
        (s: { fields?: unknown[] }) =>
          Array.isArray(s?.fields) && s.fields.every((f) => typeof f === 'object' && f !== null)
      )
    )
      return draft;
  } catch {
    /* Ignore an incomplete browser write. */
  }
  storage.removeItem(key(owner));
  return null;
}
