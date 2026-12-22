import 'server-only';
import type { FinanceDb } from './job-finance-db';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { unresolvedChecks } from '@/lib/enquiry-review';

export async function reviewState(db: FinanceDb, id: string) {
  const { rows } = await db.query<{ body: WorkbookRun }>(
    'SELECT body FROM enquiries.surveys WHERE enquiry_id=$1 AND submitted_at IS NOT NULL ORDER BY id', [id]);
  const checks = rows.flatMap(({ body }) => unresolvedChecks(body));
  if (!checks.length) return { checks, reviewed: false };
  const review = await db.query<{ name: string; date: string }>(
    `SELECT p.full_name AS name,c.changed_at AS date FROM enquiries.changes c
      JOIN public.profiles p ON p.id=c.actor WHERE c.enquiry_id=$1 AND c.action='review'
      ORDER BY c.changed_at DESC LIMIT 1`, [id]);
  return { checks, reviewed: !!review.rows.length, reviewer: review.rows[0] };
}

export async function pendingQuoteReview(db: FinanceDb, id: string) {
  const { rows } = await db.query<{ id: string; number: string }>(
    `SELECT r.id,r.number FROM enquiries.records r JOIN public.quotes linked ON linked.id=r.quote_id
      JOIN public.quotes q ON q.quote_thread_id=linked.quote_thread_id WHERE q.id=$1`, [id]);
  for (const row of rows) {
    const review = await reviewState(db, row.id);
    if (review.checks.length && !review.reviewed) return 'ENQ-' + row.number;
  }
  return null;
}
