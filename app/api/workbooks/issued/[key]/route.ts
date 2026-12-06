import { withFinanceDb } from '@/lib/server/job-finance-db';
import { managerOnly, pilotActor, pilotFailure, PilotError } from '@/lib/server/workbooks-access';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  try {
    const actor = await pilotActor();
    managerOnly(actor);
    const gate = await requireSensitiveModuleAccess('quotes');
    if (gate) return gate;
    const { key } = await params;
    const row = await withFinanceDb(
      async (db) =>
        (
          await db.query(
            'SELECT i.bytes,i.revision,i.audience FROM workbooks_pilot.issued i JOIN workbooks_pilot.runs r ON r.id=i.run_id WHERE i.key=$1 AND ($2 OR r.owner_id=$3)',
            [key, actor.admin, actor.id]
          )
        ).rows[0],
      true
    );
    if (!row) throw new PilotError('Issued report unavailable.', 404);
    return new Response(new Uint8Array(row.bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
        'Content-Disposition':
          'inline; filename="Workbook-' + row.audience + '-r' + row.revision + '.pdf"',
      },
    });
  } catch (e) {
    return pilotFailure(e);
  }
}
