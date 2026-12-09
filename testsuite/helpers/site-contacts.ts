import pg from 'pg';
import { verifyDevelopmentAppTarget } from './preflight';

// Only the exact customer owned by this run may be removed. A quote must still
// be an unissued draft; unexpected operational dependants stop cleanup.
export async function cleanupSiteContactFixture(db: pg.Client, tag: string, actorId: string) {
  await verifyDevelopmentAppTarget();
  if (!/^TESTSUITE-site-contacts-[0-9a-f-]{36}$/.test(tag)) throw new Error('Invalid site-contact fixture tag');
  await db.query('begin');
  try {
    const customers = await db.query('select id, created_by from customers where company_name=$1 for update', [tag]);
    if (!customers.rowCount) { await db.query('commit'); return; }
    if (customers.rowCount !== 1 || customers.rows[0].created_by !== actorId) throw new Error('Fixture ownership mismatch');
    const customerId = customers.rows[0].id;
    const quotes = await db.query('select id, created_by, status, sent_at, customer_sent_at from quotes where customer_id=$1 for update', [customerId]);
    if (quotes.rows.some(q => q.created_by !== actorId || q.status !== 'draft' || q.sent_at || q.customer_sent_at)) {
      throw new Error('Cleanup refused: quote is not an owned unissued draft');
    }
    const ids = quotes.rows.map(q => q.id);
    for (const table of ['quote_attachments', 'quote_invoices', 'quote_invoice_requests', 'quote_booking_reminder_delivery',
      'quote_job_costs', 'quote_rams_actions', 'quote_revisits', 'schedule_jobs', 'rams_documents', 'work_calendar_entries', 'workbooks_pilot.runs']) {
      const dependants = await db.query('select 1 from ' + table + ' where quote_id=any($1::uuid[]) limit 1', [ids]);
      if (dependants.rowCount) throw new Error('Cleanup refused: unexpected dependant in ' + table);
    }
    for (const column of ['linked_quote_id', 'converted_quote_id']) {
      if ((await db.query('select 1 from quote_project_numbers where ' + column + '=any($1::uuid[]) limit 1', [ids])).rowCount)
        throw new Error('Cleanup refused: project number linked to fixture');
    }
    if ((await db.query('select 1 from inventory_locations where source_id=any($1::uuid[]) limit 1', [ids])).rowCount)
      throw new Error('Cleanup refused: inventory location linked to fixture');
    await db.query('delete from quotes where id=any($1::uuid[])', [ids]);
    await db.query('delete from customers where id=$1', [customerId]);
    for (const [table, column, values] of [
      ['customers', 'id', [customerId]], ['customer_sites', 'customer_id', [customerId]],
      ['quotes', 'id', ids], ['quote_line_items', 'quote_id', ids], ['quote_timeline_events', 'quote_id', ids],
      ['quote_create_requests', 'quote_id', ids],
    ] as const) {
      if ((await db.query('select 1 from ' + table + ' where ' + column + '=any($1::uuid[]) limit 1', [values])).rowCount)
        throw new Error('Cleanup residue in ' + table);
    }
    await db.query('commit');
    console.log('Site-contact fixtures removed:', { customerId, quoteIds: ids });
  } catch (error) {
    await db.query('rollback');
    console.error('Site-contact cleanup failed; inspect exact fixture:', tag);
    throw error;
  }
}
