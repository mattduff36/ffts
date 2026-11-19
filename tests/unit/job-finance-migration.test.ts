import { beforeAll,afterAll,describe,it,expect,vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const state=vi.hoisted(()=>({db:null as PGlite|null}));
vi.mock('@/lib/server/job-finance-db',()=>({withFinanceDb:async <T>(work:(db:unknown)=>Promise<T>)=>{
  const db=state.db!;await db.exec('BEGIN');
  try {const result=await work({query:async(sql:string,values?:unknown[])=>{const r=await db.query(sql,values);return {rows:r.rows,rowCount:r.affectedRows};}});await db.exec('COMMIT');return result;}
  catch(e){await db.exec('ROLLBACK');throw e;}
}}));
import { saveJobFinanceAction } from '@/lib/server/job-finance';
import { persistQuoteInvoice } from '@/lib/server/quote-invoice-entry';
const actor='11111111-1111-4111-8111-111111111111';
const quote='22222222-2222-4222-8222-222222222222';
const customer='33333333-3333-4333-8333-333333333333';
beforeAll(async()=>{
  state.db=new PGlite();
  await state.db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE FUNCTION public.effective_has_module_permission(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY); INSERT INTO profiles VALUES('${actor}');
    CREATE TABLE customers(id uuid PRIMARY KEY,company_name text); INSERT INTO customers VALUES('${customer}','Example Ltd');
    CREATE TABLE quotes(id uuid PRIMARY KEY,quote_thread_id uuid,quote_reference text,base_quote_reference text,customer_id uuid,status text,total numeric,subtotal numeric,is_latest_version boolean DEFAULT true,subject_line text,project_description text,accepted boolean DEFAULT false,accepted_at timestamptz,started boolean DEFAULT false,created_at timestamptz DEFAULT now(),updated_by uuid,completion_status text,invoice_number text,invoice_notes text,last_invoice_at date,invoiced_at timestamptz);
    CREATE TABLE quote_invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),quote_id uuid,invoice_request_id uuid,invoice_number text,invoice_date date,amount numeric,invoice_scope text,comments text,created_by uuid,created_at timestamptz DEFAULT now());
    CREATE TABLE quote_invoice_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),quote_id uuid,status text,requested_amount numeric,requested_invoice_date date,requested_invoice_scope text,fulfilled_invoice_id uuid,fulfilled_by uuid,fulfilled_at timestamptz);
    CREATE TABLE quote_line_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),quote_id uuid,unit_rate numeric,line_total numeric);
    CREATE TABLE quote_invoice_allocations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),quote_invoice_id uuid,quote_line_item_id uuid,quantity_invoiced numeric,amount_invoiced numeric,comments text);
    CREATE TABLE quote_timeline_events(quote_id uuid,quote_thread_id uuid,quote_reference text,event_type text,title text,description text,from_status text,to_status text,actor_user_id uuid);
    INSERT INTO quotes(id,quote_thread_id,quote_reference,base_quote_reference,customer_id,status,total,subtotal) VALUES('${quote}','${quote}','100-JC','100-JC','${customer}','sent',1000,1000);`);
  await state.db.exec(readFileSync(resolve('supabase/migrations/20261119000239_job_finance_review.sql'),'utf8'));
},60000);
afterAll(async()=>{await state.db?.close();});
describe('job finance migration and transactional writes',()=>{
  it('records a baseline without inventing acceptance/completion dates',async()=>{
    const r=await state.db!.query<{baseline:boolean;snapshot:{accepted_at:null;completed_at:null}}>('SELECT baseline,snapshot FROM quote_finance_history');expect(r.rows[0].baseline).toBe(true);expect(r.rows[0].snapshot.accepted_at).toBeNull();expect(r.rows[0].snapshot.completed_at).toBeNull();
  });
  it('can safely reapply the migration without duplicating baseline history',async()=>{
    await state.db!.exec(readFileSync(resolve('supabase/migrations/20261119000239_job_finance_review.sql'),'utf8'));
    expect((await state.db!.query('SELECT id FROM quote_finance_history')).rows).toHaveLength(1);
  });
  it('records acceptance and start as separate dated transitions',async()=>{
    await saveJobFinanceAction({action:'accept',quoteId:quote,date:'2026-11-01'},actor);
    let r=await state.db!.query<{status:string;accepted_at:Date;started_at:null}>(`SELECT status,accepted_at,started_at FROM quotes WHERE id='${quote}'`);expect(r.rows[0].status).toBe('po_received');expect(r.rows[0].started_at).toBeNull();
    await saveJobFinanceAction({action:'start',quoteId:quote,date:'2026-11-02'},actor);
    const h=await state.db!.query<{status:string}>("SELECT snapshot->>'status' AS status FROM quote_finance_history ORDER BY id DESC LIMIT 1");expect(h.rows[0].status).toBe('in_progress');
  });
  it('assigns an actual expense without changing customer quote value',async()=>{
    await saveJobFinanceAction({action:'cost',quoteId:quote,date:'2026-11-02',category:'vehicle',amount:75,description:'Vehicle use'},actor);
    const r=await state.db!.query<{total:string}>(`SELECT total FROM quotes WHERE id='${quote}'`);expect(Number(r.rows[0].total)).toBe(1000);
  });
  it('keeps price-only snapshots out of workflow reconstruction and refuses date overwrites',async()=>{
    await state.db!.query('UPDATE quotes SET total=1100 WHERE id=$1',[quote]);
    const h=await state.db!.query<{workflow_event:boolean}>('SELECT workflow_event FROM quote_finance_history ORDER BY id DESC LIMIT 1');expect(h.rows[0].workflow_event).toBe(false);
    await state.db!.query('UPDATE quotes SET total=1000 WHERE id=$1',[quote]);
    await expect(saveJobFinanceAction({action:'start',quoteId:quote,date:'2026-11-05'},actor)).rejects.toThrow('already recorded');
  });
  it('rejects no-charge completion with pending requests',async()=>{
    await state.db!.exec(`INSERT INTO quote_invoice_requests(quote_id,status) VALUES('${quote}','pending')`);
    await expect(saveJobFinanceAction({action:'no_charge',quoteId:quote,date:'2026-11-03',description:'Goodwill'},actor)).rejects.toThrow('Retract');
    await state.db!.exec('DELETE FROM quote_invoice_requests');
  });
  it('saves partial invoices and rejects duplicates or excess amounts atomically',async()=>{
    const input={quoteId:quote,actorId:actor,number:'INV-1',date:'2026-11-03',amount:400,scope:'partial' as const,comments:null,requestId:null};
    await persistQuoteInvoice(input);await expect(persistQuoteInvoice(input)).rejects.toThrow('already recorded');
    await expect(persistQuoteInvoice({...input,number:'INV-2',amount:700})).rejects.toThrow('remaining');
    expect((await state.db!.query('SELECT * FROM quote_invoices')).rows).toHaveLength(1);
  });
  it('retains invoice balance across revisions',async()=>{
    const revision='44444444-4444-4444-8444-444444444444';
    await state.db!.exec(`UPDATE quotes SET is_latest_version=false WHERE id='${quote}'; INSERT INTO quotes(id,quote_thread_id,quote_reference,base_quote_reference,customer_id,status,total,subtotal) VALUES('${revision}','${quote}','100-JC-REV1','100-JC','${customer}','in_progress',1200,1200);`);
    expect((await state.db!.query<{workflow_event:boolean}>('SELECT workflow_event FROM quote_finance_history ORDER BY id DESC LIMIT 1')).rows[0].workflow_event).toBe(false);
    await expect(persistQuoteInvoice({quoteId:revision,actorId:actor,number:'INV-2',date:'2026-11-05',amount:900,scope:'partial',comments:null,requestId:null})).rejects.toThrow('remaining');
    const requestId='55555555-5555-4555-8555-555555555555';
    await state.db!.query("INSERT INTO quote_invoice_requests(id,quote_id,status,requested_amount,requested_invoice_date,requested_invoice_scope) VALUES($1,$2,'pending',800,'2026-11-05','full')",[requestId,quote]);
    await persistQuoteInvoice({quoteId:revision,actorId:actor,number:'INV-2',date:'2026-11-05',amount:800,scope:'full',comments:null,requestId});
    expect((await state.db!.query<{status:string}>('SELECT status FROM quote_invoice_requests WHERE id=$1',[requestId])).rows[0].status).toBe('fulfilled');
    expect((await state.db!.query('SELECT * FROM quote_invoices')).rows).toHaveLength(2);
    await expect(saveJobFinanceAction({action:'no_charge',quoteId:revision,date:'2026-11-06',description:'Goodwill'},actor)).rejects.toThrow('existing invoices');
  });
  it('denies anonymous access and authenticated forged financial writes',async()=>{
    await state.db!.exec('SET ROLE anon');await expect(state.db!.query('SELECT * FROM quote_job_costs')).rejects.toThrow('permission');await state.db!.exec('RESET ROLE');
    await state.db!.exec('SET ROLE authenticated');await expect(state.db!.query("INSERT INTO quote_labour_cost_rates(effective_from,hourly_rate,created_by) VALUES('2026-11-01',20,$1)",[actor])).rejects.toThrow('permission');await state.db!.exec('RESET ROLE');
  });
});
