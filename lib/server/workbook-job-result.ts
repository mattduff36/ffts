import 'server-only';

import { workbooksAvailable } from '@/lib/workbooks/availability';
import { jobResults, type JobResult } from '@/lib/workbooks/job-results';
import { withFinanceDb } from './job-finance-db';

export async function latestWorkbookJobResult(quoteId: string | null | undefined) {
  if (!quoteId || !workbooksAvailable(process.env)) return null;
  try {
    return await withFinanceDb(async (db) => {
      const { rows } = await db.query<{ result: JobResult; date: string }>(
        `SELECT r.body->>'outcome' AS result, r.body->>'visitDate' AS date
         FROM workbooks_pilot.runs r
         LEFT JOIN schedule_visits v ON v.id=r.visit_id
         WHERE r.quote_id=$1 AND r.body->>'stage'='complete' AND r.body->>'outcome'=ANY($2::text[])
         ORDER BY r.body->>'visitDate' DESC, v.starts_at DESC NULLS LAST, r.body->>'updatedAt' DESC, r.id
         LIMIT 1`,
        [quoteId, jobResults]
      );
      return rows[0] ?? null;
    }, true);
  } catch (error) {
    console.error('Unable to read workbook job result', error instanceof Error ? error.name : 'Unknown');
    return null;
  }
}
