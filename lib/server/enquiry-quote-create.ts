import 'server-only';
import type { QuoteSource } from '@/lib/enquiries';
import type { Database } from '@/types/database';
import { formatCustomerSiteAddress, normalizeAddressSnapshot, type CustomerSiteRow } from './customer-sites';
import { current, stale } from './enquiries-access';
import { change } from './enquiries';
import type { FinanceDb } from './job-finance-db';
import { managerOnly, PilotError, type Actor } from './workbooks-access';

type Tables = Database['public']['Tables'];
type Draft = {
  insertPayload: Tables['quotes']['Insert'];
  rows: Tables['quote_line_items']['Insert'][];
};
type Origin = {
  actor: Actor; source: QuoteSource; requestId: string; inputHash: string;
  customerId: string; siteId: string | null; address: string | null; contacts: string[];
  viewHeaders: Record<string, string>;
};

// Never turn arbitrary POST keys into SQL or let them set workflow state.
const columns = [
  'id', 'customer_id', 'customer_site_id', 'quote_reference', 'base_quote_reference', 'quote_thread_id',
  'parent_quote_id', 'revision_number', 'revision_type', 'version_label', 'requester_id', 'requester_initials',
  'quote_date', 'attention_name', 'attention_email', 'site_address', 'subject_line', 'project_description',
  'scope', 'salutation', 'validity_days', 'manager_name', 'manager_email', 'approver_profile_id',
  'signoff_name', 'signoff_title', 'custom_footer_text', 'version_notes', 'start_date', 'start_alert_days',
  'estimated_duration_days', 'estimated_duration_minutes', 'required_staff_count', 'pricing_mode',
  'subtotal', 'total', 'status', 'commercial_status', 'created_by', 'updated_by',
] satisfies (keyof Tables['quotes']['Insert'])[];

export async function createEnquiryQuote(db: FinanceDb, origin: Origin, prepare: (id: string, db: FinanceDb) => Promise<Draft>) {
  const { actor, source, requestId, inputHash, customerId, siteId, address, contacts, viewHeaders } = origin;
  managerOnly(actor);
  const [claim] = (await db.query<{ reserved_quote_id: string; quote_id: string | null; replayed: boolean }>(
    'SELECT * FROM public.quote_create_request_claim_v1($1,$2,$3)', [requestId, inputHash, actor.id])).rows;
  const row = await current(db, actor, source.id, true);
  if (row.status !== 'Complete' || row.customer_id !== customerId || row.site_id !== siteId) throw stale();
  const id = claim.reserved_quote_id;
  if (claim.replayed) {
    // A lost response can be retried, but never reinstate a corrected link.
    if (claim.quote_id !== id || row.quote_id !== id) throw stale();
  } else if (row.token !== source.token || row.quote_id) throw stale();

  const site = (await db.query<CustomerSiteRow>(`SELECT s.address_line_1,s.address_line_2,s.city,s.county,s.postcode
    FROM public.customer_sites s JOIN public.customers c ON c.id=s.customer_id
    WHERE s.id=$1 AND c.id=$2 AND s.is_active AND c.status='active' FOR SHARE OF s,c`, [siteId, customerId])).rows[0];
  if (!site || normalizeAddressSnapshot(formatCustomerSiteAddress(site)) !== normalizeAddressSnapshot(address))
    throw new PilotError('The enquiry site has changed. Refresh the enquiry before creating a quote.', 409);
  if (contacts.length) {
    const valid = await db.query('SELECT id FROM public.customer_contacts WHERE customer_id=$1 AND id=ANY($2::uuid[]) FOR SHARE',
      [customerId, contacts]);
    if (valid.rowCount !== contacts.length) throw new PilotError('Check the selected customer contacts.', 409);
  }
  const draft = claim.replayed ? null : await prepare(id, db);
  // Apply the same authenticated RLS and view-as context as the normal Quotes route.
  await db.query(`SELECT set_config('request.jwt.claims',$1,true),set_config('request.headers',$2,true)`,
    [JSON.stringify({ sub: actor.id, role: 'authenticated' }), JSON.stringify(viewHeaders)]);
  await db.query('SET LOCAL ROLE authenticated');
  if (draft) {
    const { insertPayload, rows } = draft;
    await db.query(`INSERT INTO public.quotes (${columns.join(',')})
      VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')})`, columns.map(key => insertPayload[key]));
    if (rows.length) await db.query(`INSERT INTO public.quote_line_items
      (quote_id,description,quantity,unit,unit_rate,line_total,sort_order)
      SELECT $1,description,quantity,unit,unit_rate,line_total,sort_order
      FROM jsonb_populate_recordset(NULL::public.quote_line_items,$2::jsonb)`, [id, JSON.stringify(rows)]);
    if (contacts.length) await db.query(`INSERT INTO public.quote_customer_contact_recipients
      (quote_id,customer_contact_id,created_by) SELECT $1,unnest($2::uuid[]),$3`, [id, contacts, actor.id]);
  }
  const quote = (await db.query<Tables['quotes']['Row']>(
    'SELECT * FROM public.quotes WHERE id=$1 AND customer_id=$2 AND customer_site_id=$3 AND quote_thread_id=$1',
    [id, customerId, siteId])).rows[0];
  if (!quote) throw new PilotError('Quote unavailable.', 403);
  await db.query('RESET ROLE');
  if (draft) {
    await db.query(`INSERT INTO public.quote_timeline_events
      (quote_id,quote_thread_id,quote_reference,event_type,title,description,to_status,actor_user_id)
      VALUES ($1,$1,$2,'quote_created','Quote created','Initial draft created.','draft',$3)`, [id, quote.quote_reference, actor.id]);
    await change(db, actor, source.id, source.token, requestId, { action: 'link', quote: id });
    await db.query('SELECT public.quote_create_request_complete_v1($1,$2,$3)', [requestId, id, actor.id]);
  }
  return { quote, replayed: claim.replayed };
}
