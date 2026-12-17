import type { WorkbookRun } from './model';

export interface WorkbookDraftValue {
  answers: WorkbookRun['answers'];
  outcome: WorkbookRun['outcome'];
}
export interface WorkbookDraftCursor {
  sectionId: string;
  scrollTop: number;
}
export interface WorkbookPrivateDraft {
  version: number;
  revision: number;
  stage: WorkbookRun['stage'];
  templateVersion: number;
  value: WorkbookDraftValue | null;
  cursor: WorkbookDraftCursor;
  updatedAt: string;
}

export function draftMatchesRun(draft: WorkbookPrivateDraft, run: WorkbookRun) {
  return draft.revision === run.revision && draft.stage === run.stage &&
    draft.templateVersion === run.template.version;
}

/** Drafts deliberately accept incomplete/invalid answers, but never workflow properties. */
export function validDraftValue(value: unknown): value is WorkbookDraftValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return Object.keys(candidate).every((key) => ['answers', 'outcome'].includes(key)) &&
    typeof candidate.outcome === 'string' && candidate.outcome.length <= 200 &&
    Boolean(candidate.answers) && typeof candidate.answers === 'object' &&
    !Array.isArray(candidate.answers) &&
    Object.entries(candidate.answers as Record<string, unknown>).every(([key, rows]) =>
      /^[\w.-]{1,120}$/.test(key) && !['constructor', 'prototype', '__proto__'].includes(key) &&
      Array.isArray(rows) && rows.length <= 150 &&
      rows.every((row: unknown) => row && typeof row === 'object' && !Array.isArray(row)));
}

export function validDraftCursor(value: unknown): value is WorkbookDraftCursor {
  if (!value || typeof value !== 'object') return false;
  const cursor = value as Record<string, unknown>;
  return typeof cursor.sectionId === 'string' && cursor.sectionId.length <= 120 &&
    typeof cursor.scrollTop === 'number' && Number.isFinite(cursor.scrollTop) &&
    cursor.scrollTop >= 0 && cursor.scrollTop <= 10_000_000;
}
