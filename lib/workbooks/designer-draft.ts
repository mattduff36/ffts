import { fieldTypes, type WorkbookTemplate } from './template';

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length <= 1200;
const identifier = (value: unknown) => typeof value === 'string' &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(value) &&
  !['constructor', 'prototype', '__proto__'].includes(value);
const condition = (value: unknown) => object(value) && text(value.fieldId) && text(value.equals);

/** Private drafts allow unfinished names/options/branches, not malformed executable shapes. */
export function validDesignerDraft(value: unknown): value is WorkbookTemplate {
  return object(value) && identifier(value.id) && text(value.name) &&
    Number.isSafeInteger(value.version) && Number(value.version) > 0 &&
    Array.isArray(value.sections) && value.sections.length > 0 && value.sections.length <= 100 &&
    value.sections.every((section) => object(section) && identifier(section.id) && text(section.title) &&
      (section.repeatable === undefined || typeof section.repeatable === 'boolean') &&
      Array.isArray(section.fields) && section.fields.length <= 200 &&
      section.fields.every((field) => object(field) && identifier(field.id) && text(field.label) &&
        fieldTypes.some((type) => type === field.type) &&
        (field.required === undefined || typeof field.required === 'boolean') &&
        (field.audience === undefined || ['internal', 'crew', 'customer'].includes(String(field.audience))) &&
        (field.options === undefined || (Array.isArray(field.options) && field.options.length <= 200 && field.options.every(text))) &&
        (field.condition === undefined || condition(field.condition)) &&
        (field.alternatives === undefined || (Array.isArray(field.alternatives) && field.alternatives.length <= 100 && field.alternatives.every(condition)))));
}

export interface DesignerCursor {
  sectionId: string;
  fieldId: string;
  scrollTop: number;
}
export function validDesignerCursor(value: unknown): value is DesignerCursor {
  return object(value) && text(value.sectionId) && text(value.fieldId) &&
    typeof value.scrollTop === 'number' && Number.isFinite(value.scrollTop) &&
    value.scrollTop >= 0 && value.scrollTop <= 10_000_000;
}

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
  now = Date.now(),
  cursor?: DesignerCursor
): void {
  if (!owner) return;
  if (draft) storage.setItem(key(owner), JSON.stringify({ draft, updatedAt: now, cursor }));
  else storage.removeItem(key(owner));
}

export function recoverDesignerCursor(storage: DraftStorage, owner: string): DesignerCursor | null {
  if (!recoverDesignerDraft(storage, owner)) return null;
  const { cursor } = JSON.parse(storage.getItem(key(owner))!);
  return validDesignerCursor(cursor) ? cursor : null;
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
      validDesignerDraft(draft)
    )
      return draft;
  } catch {
    /* Ignore an incomplete browser write. */
  }
  storage.removeItem(key(owner));
  return null;
}
