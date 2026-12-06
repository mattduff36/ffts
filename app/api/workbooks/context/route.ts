import { NextRequest, NextResponse } from 'next/server';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import {
  pilotActor,
  managerOnly,
  localMutation,
  pilotFailure,
  PilotError,
} from '@/lib/server/workbooks-access';
export async function POST(req: NextRequest) {
  try {
    localMutation(req);
    managerOnly(await pilotActor());
    const { site, quote } = await req.json();
    const gate = await requireSensitiveModuleAccess(quote ? 'quotes' : 'customers');
    if (gate) return gate;
    const result = await withFinanceDb(async (db) => {
      let siteId = site;
      if (quote) {
        const q = (
          await db.query('SELECT customer_site_id FROM quotes WHERE id=$1 AND is_latest_version', [
            quote,
          ])
        ).rows[0];
        if (!q?.customer_site_id)
          throw new PilotError('Choose a current quote with a saved customer site.');
        siteId = q.customer_site_id;
      }
      const s = (
        await db.query('SELECT id FROM customer_sites WHERE id=$1 AND is_active', [siteId])
      ).rows[0];
      if (!s) throw new PilotError('Choose an active saved site.');
      await db.query(
        'INSERT INTO workbooks_pilot.sites(site_id) VALUES($1) ON CONFLICT DO NOTHING',
        [s.id]
      );
      return { site: s.id };
    });
    return NextResponse.json(result);
  } catch (e) {
    return pilotFailure(e);
  }
}
