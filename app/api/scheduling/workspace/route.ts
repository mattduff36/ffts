import { NextResponse } from 'next/server';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { pilotActor, managerOnly, pilotFailure } from '@/lib/server/workbooks-access';

export const dynamic = 'force-dynamic';

// Deliberately avoid readPilot, which reconciles crew/visit changes and can write.
export async function GET() {
  try {
    const actor = await pilotActor();
    managerOnly(actor);
    const runs = await withFinanceDb(
      async (db) =>
        (
          await db.query(
            `SELECT id, body->>'title' AS title, body->>'stage' AS stage,
        body->>'customer' AS customer, body->>'site' AS site, body->>'address' AS address,
        body->>'quoteRef' AS "quoteRef", CASE WHEN owner_id=$1 OR $2 THEN quote_id END AS "quoteId", site_id AS "siteId", visit_id AS "visitId",
        body->>'customerId' AS "customerId", body->>'visitDate' AS "visitDate"
        FROM workbooks_pilot.runs
        WHERE owner_id=$1 OR $2 OR (assigned_to=$1 AND body->>'stage'<>'survey')
        ORDER BY body->>'updatedAt' DESC`,
            [actor.id, actor.admin],
          )
        ).rows,
    );
    return NextResponse.json({ runs }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return pilotFailure(error);
  }
}
