import { describe,it,expect } from 'vitest';
import { buildJobFinanceReport,financeCsv,londonDate,validFinanceDate,type FinanceSources,type FinanceQuote } from '@/lib/quotes/job-finance';
import { getInvoiceSummary } from '@/lib/utils/quote-workflow';

const quote:FinanceQuote = {id:'q',quote_thread_id:'t',quote_reference:'100-JC',base_quote_reference:'100-JC',customer_name:'Example customer',subject_line:'Tree works',project_description:null,status:'po_received',total:1000,accepted_at:'2026-11-01T12:00:00Z',completed_at:null,created_at:'2026-10-20T12:00:00Z'};
function sources():FinanceSources { return {quotes:[quote],history:[{id:1,quote_thread_id:'t',effective_at:'2026-11-01T12:00:00Z',recorded_at:'2026-11-01T12:00:00Z',baseline:false,snapshot:{...quote}}],invoices:[],costs:[],labour:[],rates:[]}; }
describe('job finance reporting',()=>{
  it('uses invoice dates for late-entered invoices and excludes later invoice dates',()=>{
    const s=sources();s.invoices=[{id:'1',quote_thread_id:'t',invoice_date:'2026-11-15',invoice_number:'P1',amount:250},{id:'2',quote_thread_id:'t',invoice_date:'2026-12-01',invoice_number:'P2',amount:400}];
    const row=buildJobFinanceReport(s,'wip','2026-11-30').rows[0];expect(row.invoiced).toBe(250);expect(row.remaining).toBe(750);
  });
  it('includes jobs active at cutoff even if completed later',()=>{
    const s=sources();s.history.push({id:2,quote_thread_id:'t',effective_at:'2026-12-02T12:00:00Z',recorded_at:'2026-12-02T12:00:00Z',baseline:false,snapshot:{...quote,status:'completed_full',completed_at:'2026-12-02T12:00:00Z'}});
    expect(buildJobFinanceReport(s,'wip','2026-11-30').rows).toHaveLength(1);expect(buildJobFinanceReport(s,'wip','2026-12-03').rows).toHaveLength(0);
  });
  it('does not leak later price edits through a backdated acceptance snapshot',()=>{
    const s=sources();s.history[0].snapshot={...quote,status:'sent',accepted_at:null};
    s.history.push({id:2,quote_thread_id:'t',effective_at:'2026-11-20T12:00:00Z',recorded_at:'2026-12-03T12:00:00Z',baseline:false,snapshot:{...quote,total:1500}});
    expect(buildJobFinanceReport(s,'wip','2026-11-30').rows[0].quoteTotal).toBe(1000);
  });
  it('does not let a price edit override a backdated completion event',()=>{
    const s=sources();s.history[0].snapshot={...quote,status:'in_progress'};
    s.history.push({id:2,quote_thread_id:'t',effective_at:'2026-11-15T12:00:00Z',recorded_at:'2026-11-15T12:00:00Z',baseline:false,workflow_event:false,snapshot:{...quote,status:'in_progress',total:1500}});
    s.history.push({id:3,quote_thread_id:'t',effective_at:'2026-11-10T12:00:00Z',recorded_at:'2026-11-20T12:00:00Z',baseline:false,workflow_event:true,snapshot:{...quote,status:'completed_full',completed_at:'2026-11-10T12:00:00Z',total:1500}});
    expect(buildJobFinanceReport(s,'wip','2026-11-16').rows).toHaveLength(0);
    const row=buildJobFinanceReport(s,'completed','2026-11-16','2026-11-01').rows[0];expect(row.completedDate).toBe('2026-11-10');expect(row.quoteTotal).toBe(1500);
  });
  it('does not treat a later inherited revision snapshot as a new work transition',()=>{
    const s=sources();s.history[0].snapshot={...quote,status:'in_progress'};
    s.history.push({id:2,quote_thread_id:'t',effective_at:'2026-11-15T12:00:00Z',recorded_at:'2026-11-15T12:00:00Z',baseline:false,workflow_event:false,snapshot:{...quote,id:'revision',quote_reference:'100-JC-REV1',status:'in_progress',total:1250}});
    s.history.push({id:3,quote_thread_id:'t',effective_at:'2026-11-10T12:00:00Z',recorded_at:'2026-11-20T12:00:00Z',baseline:false,workflow_event:true,snapshot:{...quote,id:'revision',status:'completed_full',completed_at:'2026-11-10T12:00:00Z',total:1250}});
    expect(buildJobFinanceReport(s,'wip','2026-11-16').rows).toHaveLength(0);expect(buildJobFinanceReport(s,'completed','2026-11-16').rows[0].quoteTotal).toBe(1250);
  });
  it('flags missing history instead of using current state at an earlier date',()=>{
    const s=sources();s.history[0].effective_at='2026-12-01T12:00:00Z';expect(buildJobFinanceReport(s,'wip','2026-11-30')).toMatchObject({rows:[],exceptions:[{jobNumber:'100-JC'}]});
  });
  it('uses completion dates, actual invoices and dated expenses for gross profit',()=>{
    const s=sources();s.history[0].snapshot={...quote,status:'completed_full',completed_at:'2026-11-15T12:00:00Z'};
    s.invoices=[{id:'i',quote_thread_id:'t',invoice_date:'2026-11-10',invoice_number:'INV-1',amount:700}];
    s.costs=[{id:'c',quote_thread_id:'t',cost_date:'2026-11-20',category:'vehicle',amount:100,description:'Vehicle cost'},{id:'future',quote_thread_id:'t',cost_date:'2026-12-01',category:'plant',amount:200,description:'Later hire'}];
    const row=buildJobFinanceReport(s,'completed','2026-11-30','2026-11-01').rows[0];expect(row.grossProfit).toBe(600);expect(row.totalCosts).toBe(100);
    expect(buildJobFinanceReport(s,'completed','2026-11-30','2026-11-16').rows).toHaveLength(0);
  });
  it('uses effective labour rates and leaves profit incomplete for uncosted hours',()=>{
    const s=sources();s.labour=[{quote_thread_id:'t',entry_date:'2026-11-02',hours:8,approved:true,split:false},{quote_thread_id:'t',entry_date:'2026-11-10',hours:4,approved:true,split:true},{quote_thread_id:'t',entry_date:'2026-11-12',hours:10,approved:false,split:false}];
    s.rates=[{effective_from:'2026-11-05',hourly_rate:25}];let row=buildJobFinanceReport(s,'wip','2026-11-30').rows[0];
    expect(row.costs.labour).toBe(100);expect(row.uncostedHours).toBe(8);expect(row.grossProfit).toBeNull();expect(row.labourHours).toBe(12);
    s.rates.push({effective_from:'2026-11-01',hourly_rate:20});row=buildJobFinanceReport(s,'wip','2026-11-30').rows[0];expect(row.costs.labour).toBe(260);expect(row.uncostedHours).toBe(0);
  });
  it('does not add calculated labour to a manual labour total',()=>{
    const s=sources();s.costs=[{id:'c',quote_thread_id:'t',cost_date:'2026-11-02',category:'labour',amount:300,description:'Actual payroll'}];s.labour=[{quote_thread_id:'t',entry_date:'2026-11-02',hours:8,approved:true,split:false}];s.rates=[{effective_from:'2026-11-01',hourly_rate:25}];
    const row=buildJobFinanceReport(s,'wip','2026-11-30').rows[0];expect(row.costs.labour).toBe(300);expect(row.warnings.join()).toContain('replace');
  });
  it('uses London business dates at summer UTC boundaries and validates dates',()=>{
    expect(londonDate('2026-06-30T23:30:00Z')).toBe('2026-07-01');expect(validFinanceDate('2026-02-30')).toBe(false);expect(validFinanceDate('2026-11-30')).toBe(true);
  });
  it('escapes CSV quotes, newlines and formula-like text while preserving numeric negatives',()=>{
    const csv=financeCsv([{Job:'=1+1',Details:'a,"b"\nc',Amount:-100}]);expect(csv).toContain("\"'=1+1\"");expect(csv).toContain('"-100"');expect(csv).toContain('a,""b""\nc');
  });
  it('distinguishes no-charge jobs from unpriced zero-value quotes',()=>{
    expect(getInvoiceSummary({total:0,invoices:[]}).status).toBe('unpriced');expect(getInvoiceSummary({total:0,noChargeReason:'Goodwill',invoices:[]}).status).toBe('no_charge');
  });
  it('flags legacy invoice markers without inventing invoice amounts or profit',()=>{
    const s=sources();s.history[0].snapshot.invoice_number='LEGACY-1';
    const row=buildJobFinanceReport(s,'wip','2026-11-30').rows[0];expect(row.invoiced).toBe(0);expect(row.grossProfit).toBeNull();expect(row.warnings.join()).toContain('Legacy invoice marker');
  });
  it('uses a later priced revision after an earlier no-charge completion',()=>{
    const s=sources();s.history[0].snapshot={...quote,status:'completed_full',completed_at:'2026-11-01T12:00:00Z',total:0,no_charge_reason:'Goodwill'};
    s.history.push({id:2,quote_thread_id:'t',effective_at:'2026-11-15T12:00:00Z',recorded_at:'2026-11-15T12:00:00Z',baseline:false,workflow_event:false,snapshot:{...quote,id:'rev',status:'completed_full',completed_at:'2026-11-01T12:00:00Z',total:500,no_charge_reason:null}});
    expect(buildJobFinanceReport(s,'completed','2026-11-30').rows[0].quoteTotal).toBe(500);
  });
});
