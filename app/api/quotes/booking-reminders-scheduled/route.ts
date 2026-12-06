import { NextRequest, NextResponse } from 'next/server';
import { runBookingReminders } from '@/lib/server/quote-booking-reminders';

async function handle(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== 'Bearer ' + secret) {
    return NextResponse.json({ error: 'Unauthorised.' }, { status: 401 });
  }
  try {
    const result = await runBookingReminders({ preview: request.nextUrl.searchParams.get('preview') === '1' });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' },
      status: ('failures' in result && result.failures) || ('outstanding_issues' in result && result.outstanding_issues) ? 503 : 200 });
  } catch {
    console.error('Quote booking reminder run failed.');
    return NextResponse.json({ error: 'Unable to process booking reminders.' }, { status: 503 });
  }
}

export const GET = handle;
export const POST = handle;
