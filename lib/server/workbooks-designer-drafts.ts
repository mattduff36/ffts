import 'server-only';
import type { FinanceDb } from './job-finance-db';
import { PilotError } from './workbooks-access';
import { validDesignerCursor } from '@/lib/workbooks/designer-draft';

export async function lockDesignerDraft(db: FinanceDb, actor: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,26061702))', [actor]);
  const state = (await db.query<{ version: number; cursor: unknown }>(
    'SELECT version,cursor FROM workbooks_pilot.designer_draft_state WHERE actor=$1', [actor]
  )).rows[0];
  return { version: state?.version ?? 0, cursor: validDesignerCursor(state?.cursor) ? state.cursor : null };
}

export async function checkDesignerDraft(db: FinanceDb, actor: string, expected: unknown) {
  const state = await lockDesignerDraft(db, actor);
  if (!Number.isSafeInteger(expected) || expected !== state.version)
    throw new PilotError('Your Designer draft changed in another tab. Your edits are retained. Reload the saved draft to review it before retrying.', 409);
  return state.version;
}

export async function advanceDesignerDraft(db: FinanceDb, actor: string, version: number, cursor?: unknown) {
  if (cursor !== undefined && !validDesignerCursor(cursor)) throw new PilotError('Invalid draft position.');
  await db.query(
    `INSERT INTO workbooks_pilot.designer_draft_state(actor,version,cursor) VALUES($1,$2,$3)
     ON CONFLICT(actor) DO UPDATE SET version=excluded.version,cursor=excluded.cursor`,
    [actor, version + 1, cursor ?? {}]
  );
  return version + 1;
}
