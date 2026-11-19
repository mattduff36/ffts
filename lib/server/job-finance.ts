import 'server-only';
import type { FinanceSources, FinanceQuote, FinanceCost, FinanceLabour, FinanceRate, FinanceHistory, FinanceInvoice } from '@/lib/quotes/job-finance';
import { COST_CATEGORIES, validFinanceDate, londonDate } from '@/lib/quotes/job-finance';
import { buildAllocatedLabourRows, type LabourEntrySourceRow, type LabourJobCodeSourceRow } from '@/lib/server/quotes-overview';
import { withFinanceDb, type FinanceDb } from './job-finance-db';

export class FinanceInputError extends Error {}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const jsonSafe = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export async function loadJobFinanceSources(): Promise<FinanceSources> {
  return withFinanceDb(async db => {
    const quotes = await db.query<FinanceQuote>(`SELECT q.*, c.company_name AS customer_name FROM public.quotes q LEFT JOIN public.customers c ON c.id=q.customer_id WHERE q.is_latest_version ORDER BY q.base_quote_reference`);
    const history = await db.query<FinanceHistory>('SELECT * FROM public.quote_finance_history ORDER BY id');
    const invoices = await db.query<FinanceInvoice>(`SELECT i.*, coalesce(q.quote_thread_id,q.id) AS quote_thread_id, i.invoice_date::text FROM public.quote_invoices i JOIN public.quotes q ON q.id=i.quote_id`);
    const costs = await db.query<FinanceCost>(`SELECT id, quote_thread_id, cost_date::text, category, amount, description, false AS legacy FROM public.quote_job_costs
      UNION ALL SELECT pc.id, coalesce(q.quote_thread_id,q.id), pc.cost_date::text, pc.category, pc.amount, pc.description, true
      FROM public.quote_project_costs pc JOIN public.quote_project_numbers pn ON pn.id=pc.project_number_id
      JOIN public.quotes q ON q.id=coalesce(pc.linked_quote_id,pn.linked_quote_id,pn.converted_quote_id)`);
    const rates = await db.query<FinanceRate>('SELECT effective_from::text,hourly_rate FROM public.quote_labour_cost_rates ORDER BY effective_from DESC');
    const entries = await db.query<{ entry: LabourEntrySourceRow }>(`SELECT to_jsonb(e) || jsonb_build_object('timesheet', to_jsonb(t) || jsonb_build_object('profile',jsonb_build_object('id',p.id,'full_name',p.full_name,'employee_id',p.employee_id))) AS entry
      FROM public.timesheet_entries e JOIN public.timesheets t ON t.id=e.timesheet_id LEFT JOIN public.profiles p ON p.id=t.user_id WHERE t.status <> 'rejected'`);
    const codes = await db.query<LabourJobCodeSourceRow>('SELECT timesheet_entry_id,job_number,display_order FROM public.timesheet_entry_job_codes');
    const versions = await db.query<{quote_thread_id:string;quote_reference:string;base_quote_reference:string}>('SELECT quote_thread_id,quote_reference,base_quote_reference FROM public.quotes');
    const references = versions.rows.flatMap(q => [q.base_quote_reference,q.quote_reference]).filter(Boolean);
    const allocated = buildAllocatedLabourRows(entries.rows.map(e => e.entry),codes.rows,references);
    const labour: FinanceLabour[] = [];
    const byEntry = new Map<string,FinanceLabour>();
    for (const q of quotes.rows) {
      for (const ref of new Set(versions.rows.filter(v=>v.quote_thread_id===q.quote_thread_id).flatMap(v=>[v.base_quote_reference,v.quote_reference]))) {
        for (const row of allocated.get(ref?.trim().toUpperCase()) || []) {
          const key = `${q.quote_thread_id}:${row.timesheet_entry_id}`;
          const existing=byEntry.get(key);
          if (existing) existing.hours += row.allocated_hours;
          else byEntry.set(key,{ quote_thread_id:q.quote_thread_id,entry_date:row.entry_date || row.week_ending,hours:row.allocated_hours,
            approved:['approved','processed','adjusted'].includes(row.timesheet_status || ''),split:row.job_numbers.length>1 });
        }
      }
    }
    labour.push(...byEntry.values());
    return jsonSafe({quotes:quotes.rows,history:history.rows,invoices:invoices.rows,costs:costs.rows,labour,rates:rates.rows});
  }, true);
}

export async function lockFinanceThread(db: FinanceDb, quoteId: string) {
  const found = await db.query<{quote_thread_id:string}>('SELECT coalesce(quote_thread_id,id) AS quote_thread_id FROM public.quotes WHERE id=$1',[quoteId]);
  if (!found.rows[0]) throw new FinanceInputError('Quote not found.');
  const threadId = found.rows[0].quote_thread_id;
  // Finance writes lock every existing version in deterministic order.
  await db.query('SELECT id FROM public.quotes WHERE coalesce(quote_thread_id,id)=$1 ORDER BY id FOR UPDATE',[threadId]);
  return threadId;
}

export async function saveJobFinanceAction(body: Record<string,unknown>, actorId: string) {
  const action = body.action;
  if (!validFinanceDate(body.date)) throw new FinanceInputError('Enter a valid date.');
  const date = body.date;
  const amount = Number(body.amount);
  if (action === 'rate') {
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new FinanceInputError('Enter a positive hourly cost rate.');
    return withFinanceDb(async db => {
      // Rates are append-only: changing a past rate could silently restate all old costs.
      const exists = await db.query('SELECT effective_from FROM public.quote_labour_cost_rates WHERE effective_from=$1',[date]);
      if (exists.rows.length) throw new FinanceInputError('A rate already exists for this date. Choose a new effective date.');
      await db.query('INSERT INTO public.quote_labour_cost_rates(effective_from,hourly_rate,created_by) VALUES($1,$2,$3)',[date,amount,actorId]);
    });
  }
  if (typeof body.quoteId !== 'string' || !uuid.test(body.quoteId)) throw new FinanceInputError('Select a job.');
  const quoteId = body.quoteId;
  return withFinanceDb(async db => {
    const threadId = await lockFinanceThread(db,quoteId);
    const result = await db.query<FinanceQuote & {is_latest_version:boolean; started_at:string|null}>('SELECT * FROM public.quotes WHERE id=$1',[quoteId]);
    const q = result.rows[0];
    if (!q?.is_latest_version) throw new FinanceInputError('Select the latest quote version.');
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (action === 'cost') {
      if (!Number.isFinite(amount) || amount <= 0 || amount > 9999999999) throw new FinanceInputError('Enter a positive cost amount.');
      if (!COST_CATEGORIES.includes(body.category as typeof COST_CATEGORIES[number])) throw new FinanceInputError('Select a cost category.');
      if (!description || description.length>2000) throw new FinanceInputError('Enter a description of up to 2,000 characters.');
      await db.query('INSERT INTO public.quote_job_costs(quote_thread_id,quote_id,cost_date,category,description,supplier,amount,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [threadId,quoteId,date,body.category,description,typeof body.supplier === 'string' ? body.supplier.trim().slice(0,200) : null,amount,actorId]);
      return;
    }
    if (!['accept','start','complete','no_charge'].includes(String(action))) throw new FinanceInputError('Unsupported finance action.');
    if (date > new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London'}).format(new Date())) throw new FinanceInputError('Actual workflow dates cannot be in the future.');
    const status = action === 'accept' ? (['in_progress','completed_part','completed_full'].includes(q.status) ? q.status : 'po_received') : action === 'start' ? 'in_progress' : 'completed_full';
    if (action === 'accept' && q.accepted_at) throw new FinanceInputError('Acceptance date is already recorded. Date corrections require a separate reviewed correction.');
    if (action === 'start' && q.started_at) throw new FinanceInputError('Actual start date is already recorded. Date corrections require a separate reviewed correction.');
    if (['complete','no_charge'].includes(String(action)) && q.completed_at && action !== 'no_charge') throw new FinanceInputError('Completion date is already recorded. Date corrections require a separate reviewed correction.');
    if (action === 'no_charge' && q.completed_at && londonDate(String(q.completed_at)) !== date) throw new FinanceInputError('Keep the recorded completion date when making this job no charge.');
    if (action === 'accept' && !['sent','approved','won','po_received','in_progress','completed_part','completed_full'].includes(q.status)) throw new FinanceInputError('Confirm/send this quote before recording acceptance.');
    if (action === 'start' && !['po_received','in_progress'].includes(q.status)) throw new FinanceInputError('Accept the quote before starting work.');
    if (['complete','no_charge'].includes(String(action)) && !['po_received','in_progress','completed_part','completed_full'].includes(q.status)) throw new FinanceInputError('Accept the quote before completing work.');
    const accepted = q.accepted_at ? londonDate(String(q.accepted_at)) : null;
    if (action !== 'accept' && accepted && date<accepted) throw new FinanceInputError('Work cannot precede the acceptance date.');
    if (action === 'no_charge') {
      if (!description || description.length>2000) throw new FinanceInputError('Enter the reason this job has no charge.');
      const invoices = await db.query('SELECT id FROM public.quote_invoices WHERE quote_id IN (SELECT id FROM public.quotes WHERE coalesce(quote_thread_id,id)=$1)',[threadId]);
      if (invoices.rows.length) throw new FinanceInputError('Reconcile existing invoices before making this job no charge.');
      const pending = await db.query("SELECT id FROM public.quote_invoice_requests WHERE quote_id IN (SELECT id FROM public.quotes WHERE coalesce(quote_thread_id,id)=$1) AND status='pending'",[threadId]);
      if (pending.rows.length) throw new FinanceInputError('Retract pending invoice requests before making this job no charge.');
      await db.query('UPDATE public.quote_line_items SET unit_rate=0,line_total=0 WHERE quote_id=$1',[quoteId]);
    }
    // Midday London avoids UTC-midnight/DST date ambiguity for date-only business input.
    const at = `${date} 12:00:00 Europe/London`;
    if (action === 'accept') await db.query("UPDATE public.quotes SET status=$2,accepted=true,accepted_at=$3::timestamptz,updated_by=$4 WHERE id=$1",[quoteId,status,at,actorId]);
    else if (action === 'start') await db.query("UPDATE public.quotes SET status=$2,started=true,started_at=$3::timestamptz,updated_by=$4 WHERE id=$1",[quoteId,status,at,actorId]);
    else await db.query(`UPDATE public.quotes SET status=$2,completion_status='approved_in_full',completed_at=$3::timestamptz,updated_by=$4,
      total=CASE WHEN $5 THEN 0 ELSE total END,subtotal=CASE WHEN $5 THEN 0 ELSE subtotal END,no_charge_reason=CASE WHEN $5 THEN $6 ELSE no_charge_reason END WHERE id=$1`,[quoteId,status,at,actorId,action==='no_charge',description]);
    await db.query(`INSERT INTO public.quote_timeline_events(quote_id,quote_thread_id,quote_reference,event_type,title,description,from_status,to_status,actor_user_id)
      VALUES($1,$2,$3,'finance_workflow','Job finance updated',$4,$5,$6,$7)`,[quoteId,threadId,q.quote_reference,`${String(action)} effective ${date}${description ? ': '+description : ''}`,q.status,status,actorId]);
  });
}
