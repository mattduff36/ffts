import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
import { NextResponse } from 'next/server';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { pilotActor, pilotFailure, localMutation, PilotError } from '@/lib/server/workbooks-access';
import { readPilot, readWorkbookCards, readWorkbookSites, readWorkbookFollowups, changePilot } from '@/lib/server/workbooks-store';
export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  try {
    const actor = await pilotActor();
    const params = new URL(req.url).searchParams;
    const result = params.get('view') === 'cards'
      ? await withFinanceDb((db) => readWorkbookCards(db, actor, params))
      : params.get('view') === 'actions'
      ? await withFinanceDb((db) => readWorkbookFollowups(db, actor))
      : params.get('view') === 'sites'
      ? await withFinanceDb((db) => readWorkbookSites(db, actor), true)
      : await withFinanceDb((db) => readPilot(db, actor, params.get('run')));
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (e) {
    return pilotFailure(e);
  }
}
export async function POST(req: Request) {
  try {
    localMutation(req);
    const actor = await pilotActor();
    const raw = await req.text();
    if (raw.length > 16000000)
      throw new PilotError('This submission exceeds the pilot upload limit.', 413);
    const body = JSON.parse(raw);
    if (
      body.action === 'map' ||
      body.action === 'quote' ||
      (body.action === 'create' && body.quoteId)
    ) {
      const gate = await requireSensitiveModuleAccess('quotes');
      if (gate) return gate;
    }
    return NextResponse.json(await withFinanceDb((db) => changePilot(db, actor, body)));
  } catch (e) {
    return pilotFailure(e);
  }
}
