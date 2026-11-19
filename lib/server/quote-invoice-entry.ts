import 'server-only';
import { withFinanceDb } from './job-finance-db';
import { FinanceInputError, lockFinanceThread } from './job-finance';
import { validFinanceDate } from '@/lib/quotes/job-finance';
import type { Database } from '@/types/database';

export interface InvoiceEntry {
  quoteId: string; actorId: string; number: string; date: string; amount: number; scope: 'full'|'partial';
  comments: string|null; requestId: string|null;
  allocations?: Array<{quote_line_item_id?:string|null;quantity_invoiced?:number|null;amount_invoiced:number;comments?:string|null}>;
}
export async function persistQuoteInvoice(input: InvoiceEntry) {
  if (!validFinanceDate(input.date)) throw new FinanceInputError('Enter a valid invoice date.');
  return withFinanceDb(async db => {
    const threadId = await lockFinanceThread(db,input.quoteId);
    const quotes = await db.query<{total:number;is_latest_version:boolean}>('SELECT total,is_latest_version FROM public.quotes WHERE id=$1',[input.quoteId]);
    if (!quotes.rows[0]?.is_latest_version) throw new FinanceInputError('Only the latest quote version can be invoiced.');
    const totals = await db.query<{total:number}>(`SELECT coalesce(sum(i.amount),0) AS total FROM public.quote_invoices i JOIN public.quotes q ON q.id=i.quote_id WHERE coalesce(q.quote_thread_id,q.id)=$1`,[threadId]);
    const remaining = Number(quotes.rows[0].total)-Number(totals.rows[0].total);
    if (!Number.isFinite(input.amount) || input.amount<=0 || input.amount-remaining>0.005) throw new FinanceInputError('Invoice amount exceeds the remaining job balance or is invalid.');
    if (input.scope==='full' && Math.abs(input.amount-remaining)>0.005) throw new FinanceInputError('A full invoice must equal the remaining job balance.');
    const duplicate = await db.query(`SELECT i.id FROM public.quote_invoices i JOIN public.quotes q ON q.id=i.quote_id WHERE coalesce(q.quote_thread_id,q.id)=$1 AND lower(trim(i.invoice_number))=lower(trim($2))`,[threadId,input.number]);
    if (duplicate.rows.length) throw new FinanceInputError('This invoice reference is already recorded against this job.');
    if (input.requestId) {
      const requests = await db.query<{status:string;requested_amount:number;requested_invoice_date:string;requested_invoice_scope:string}>(`SELECT status,requested_amount,requested_invoice_date::text,requested_invoice_scope FROM public.quote_invoice_requests WHERE id=$1 AND quote_id IN (SELECT id FROM public.quotes WHERE coalesce(quote_thread_id,id)=$2) FOR UPDATE`,[input.requestId,threadId]);
      const r = requests.rows[0];
      if (!r || r.status!=='pending' || Math.abs(Number(r.requested_amount)-input.amount)>0.005 || r.requested_invoice_date!==input.date || r.requested_invoice_scope!==input.scope) throw new FinanceInputError('The invoice request has changed or was already processed. Reload the quote.');
    }
    if (input.allocations?.length) {
      let total = 0;
      for (const a of input.allocations) {
        if (!Number.isFinite(a.amount_invoiced) || a.amount_invoiced<=0 || (a.quantity_invoiced!=null && (!Number.isFinite(a.quantity_invoiced)||a.quantity_invoiced<0))) throw new FinanceInputError('Invoice allocations must contain valid positive amounts.');
        total+=a.amount_invoiced;
        if (a.quote_line_item_id) {
          const line = await db.query('SELECT id FROM public.quote_line_items WHERE id=$1 AND quote_id=$2',[a.quote_line_item_id,input.quoteId]);
          if (!line.rows.length) throw new FinanceInputError('Invoice allocation belongs to another quote.');
        }
      }
      if (Math.abs(total-input.amount)>0.005) throw new FinanceInputError('Invoice allocations must add up to the invoice amount.');
    }
    const result = await db.query<Database['public']['Tables']['quote_invoices']['Row']>(`INSERT INTO public.quote_invoices(quote_id,invoice_request_id,invoice_number,invoice_date,amount,invoice_scope,comments,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[input.quoteId,input.requestId,input.number,input.date,input.amount,input.scope,input.comments,input.actorId]);
    const invoice = result.rows[0];
    for (const a of input.allocations || []) await db.query(`INSERT INTO public.quote_invoice_allocations(quote_invoice_id,quote_line_item_id,quantity_invoiced,amount_invoiced,comments) VALUES($1,$2,$3,$4,$5)`,[invoice.id,a.quote_line_item_id || null,a.quantity_invoiced ?? null,a.amount_invoiced,a.comments || null]);
    if (input.requestId) await db.query(`UPDATE public.quote_invoice_requests SET status='fulfilled',fulfilled_invoice_id=$2,fulfilled_by=$3,fulfilled_at=now() WHERE id=$1`,[input.requestId,invoice.id,input.actorId]);
    await db.query(`UPDATE public.quotes SET invoice_number=$2,invoice_notes=$3,last_invoice_at=$4,invoiced_at=CASE WHEN $5 THEN now() ELSE NULL END,updated_by=$6 WHERE id=$1`,[input.quoteId,input.number,input.comments,input.date,Math.abs(remaining-input.amount)<0.005,input.actorId]);
    // PG date/timestamp values are normalised to the same API representation as Supabase.
    return JSON.parse(JSON.stringify(invoice)) as typeof invoice;
  });
}
