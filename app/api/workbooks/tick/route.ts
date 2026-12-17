import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { workbooksAvailable } from '@/lib/workbooks/availability';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { syncVisits } from '@/lib/server/workbooks-store';
import { deliverDueWorkbookMessages } from '@/lib/workbooks/reminder-delivery';
export async function POST(request: Request) {
  if (process.env.VERCEL_ENV === 'preview' || !workbooksAvailable(process.env)) return new Response(null, { status: 404 });
  const secret = process.env.CRON_SECRET;
  const header = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + secret);
  if (!secret || expected.length !== header.length || !timingSafeEqual(expected, header))
    return new Response(null, { status: 401 });
  const delivered = await withFinanceDb(async (db) => {
    await syncVisits(db, null);
    return deliverDueWorkbookMessages(db);
  });
  return NextResponse.json({ delivered });
}

// Vercel Cron sends an authenticated GET. Local development also supports POST.
export const GET = POST;
