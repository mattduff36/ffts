import 'server-only';

import { workbooksAvailable } from '@/lib/workbooks/availability';
import { jobResults, type JobResult } from '@/lib/workbooks/job-results';
import { withFinanceDb, type FinanceDb } from './job-finance-db';

/** A reopened stopped visit retains its signed incomplete result until another result is signed. */
export async function readWorkbookJobResult(db: FinanceDb, quoteId: string) {
  const { rows } = await db.query<{ result: JobResult; date: string }>(
    `SELECT latest.record->>'outcome' AS result, r.body->>'visitDate' AS date
     FROM workbooks_pilot.runs r
     LEFT JOIN schedule_visits v ON v.id=r.visit_id
     JOIN LATERAL (
       SELECT record FROM (
         SELECT r.body AS record WHERE r.body->>'stage' IN ('complete','stopped')
         UNION ALL
         SELECT h.body FROM workbooks_pilot.history h
         WHERE h.run_id=r.id AND r.body->>'stage' IN ('assessment','job-sheet')
           AND h.body->>'stage'='stopped'
           AND h.body->>'visitId'=r.body->>'visitId'
           AND h.body->>'visitDate'=r.body->>'visitDate'
       ) recorded ORDER BY record->>'updatedAt' DESC LIMIT 1
     ) latest ON true
     WHERE r.quote_id=$1 AND latest.record->>'outcome'=ANY($2::text[])
     ORDER BY r.body->>'visitDate' DESC, v.starts_at DESC NULLS LAST,
       latest.record->>'updatedAt' DESC, r.id LIMIT 1`,
    [quoteId, jobResults]
  );
  return rows[0] ?? null;
}

export async function latestWorkbookJobResult(quoteId: string | null | undefined) {
  if (!quoteId || !workbooksAvailable(process.env)) return null;
  try {
    return await withFinanceDb((db) => readWorkbookJobResult(db, quoteId), true);
  } catch (error) {
    console.error('Unable to read workbook job result', error instanceof Error ? error.name : 'Unknown');
    return null;
  }
}
