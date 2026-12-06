import { NextRequest } from 'next/server';
import { archiveWorkbookReport } from '@/lib/server/workbooks-report';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import {
  pilotActor,
  managerOnly,
  localMutation,
  pilotFailure,
  PilotError,
} from '@/lib/server/workbooks-access';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
import { POST as attach } from '@/app/api/quotes/[id]/attachments/route';
export async function POST(request: NextRequest) {
  try {
    localMutation(request);
    const actor = await pilotActor();
    managerOnly(actor);
    const gate = await requireSensitiveModuleAccess('quotes');
    if (gate) return gate;
    const { id, revision, audience } = await request.json();
    if (!['internal', 'customer'].includes(audience))
      throw new PilotError('Choose the report audience.');
    const issued = await withFinanceDb(async (db) => {
      const row = (
        await db.query(
          'SELECT body,quote_id,revision FROM workbooks_pilot.runs WHERE id=$1 AND ($2 OR owner_id=$3) FOR UPDATE',
          [id, actor.admin, actor.id]
        )
      ).rows[0];
      if (!row?.quote_id) throw new PilotError('Create or link a quote before attaching a report.');
      if (row.revision !== revision)
        throw new PilotError('The workbook changed. Refresh before issuing.', 409);
      const bytes = await archiveWorkbookReport(db, row.body, audience);
      return {
        bytes,
        quoteId: row.quote_id,
        name: row.body.quoteRef + '-' + audience + '-r' + revision + '.pdf',
      };
    });
    const form = new FormData();
    form.set(
      'file',
      new File([new Uint8Array(issued.bytes)], issued.name, { type: 'application/pdf' })
    );
    form.set('attachment_purpose', audience === 'customer' ? 'client_supporting' : 'internal');
    form.set('is_client_visible', String(audience === 'customer'));
    return attach(new NextRequest(request.url, { method: 'POST', body: form }), {
      params: Promise.resolve({ id: issued.quoteId }),
    });
  } catch (e) {
    return pilotFailure(e);
  }
}
