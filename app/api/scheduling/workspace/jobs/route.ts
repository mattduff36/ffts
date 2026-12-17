import { NextResponse } from 'next/server';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { requireSchedulingManagerAccess } from '@/lib/server/scheduling-auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const access = await requireSchedulingManagerAccess();
  if (!access.allowed || !access.userId)
    return NextResponse.json(
      { error: access.error || 'Manager access required' },
      { status: access.status || 403 },
    );
  try {
    const jobs = await withFinanceDb(
      async (db) =>
        (
          await db.query(
            `SELECT j.id,j.job_reference,j.title,j.site_address,j.start_date::text,j.status,j.quote_id,
       coalesce(j.customer_id,q.customer_id) AS customer_id,coalesce(j.customer_site_id,q.customer_site_id) AS customer_site_id
       FROM public.schedule_jobs j LEFT JOIN public.quotes q ON q.id=j.quote_id
       ORDER BY j.start_date DESC`,
          )
        ).rows,
    );
    return NextResponse.json({ jobs }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Unable to load job history.' }, { status: 500 });
  }
}
