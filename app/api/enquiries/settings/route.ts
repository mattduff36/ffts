import { NextResponse } from 'next/server';
import { enquiryActor } from '@/lib/server/enquiries-access';
import { policy, savePolicy } from '@/lib/server/enquiry-settings';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { localMutation, pilotFailure, PilotError } from '@/lib/server/workbooks-access';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';

const headers = { 'Cache-Control': 'private, no-store' };
async function handle(request?: Request) {
  try {
    if (request) localMutation(request);
    const actor = await enquiryActor();
    if (!actor.admin) throw new PilotError('Administrator access required.', 403);
    const denied = await requireSensitiveModuleAccess('quotes');
    if (denied) return denied;
    if (!request) return NextResponse.json(await withFinanceDb(db => policy(db), true), { headers });
    const input: unknown = await request.json();
    return NextResponse.json(await withFinanceDb(db => savePolicy(db, actor, input)), { headers });
  } catch (error) {
    return pilotFailure(error instanceof SyntaxError ? new PilotError('Invalid settings.') : error);
  }
}
export async function GET() { return handle(); }
export async function POST(request: Request) { return handle(request); }
