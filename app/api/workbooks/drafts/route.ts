import { NextResponse } from 'next/server';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { localMutation, pilotActor, pilotFailure, PilotError } from '@/lib/server/workbooks-access';
import { getRunDraft, writeRunDraft } from '@/lib/server/workbooks-run-drafts';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
export async function GET(request: Request) {
  try {
    const actor = await pilotActor();
    return NextResponse.json(await withFinanceDb((db) =>
      getRunDraft(db, actor, new URL(request.url).searchParams.get('id'))), { headers });
  } catch (error) { return pilotFailure(error); }
}
export async function POST(request: Request) {
  try {
    localMutation(request);
    const actor = await pilotActor();
    const raw = await request.text();
    if (raw.length > 16_000_000) throw new PilotError('This draft exceeds the upload limit.', 413);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw new PilotError('Invalid private draft.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PilotError('Invalid private draft.');
    return NextResponse.json(await withFinanceDb((db) =>
      writeRunDraft(db, actor, body as Record<string, unknown>)), { headers });
  } catch (error) { return pilotFailure(error); }
}
