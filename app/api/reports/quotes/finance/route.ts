import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
import { canEffectiveRoleAccessModule, canEffectiveRoleUseModuleLevel } from '@/lib/utils/rbac';
import { canManageQuoteSage } from '@/lib/server/quote-sage-access';
import { loadJobFinanceSources, saveJobFinanceAction, FinanceInputError } from '@/lib/server/job-finance';
import { buildJobFinanceReport, financeSummaryRows, financeCsv, validFinanceDate, londonDate } from '@/lib/quotes/job-finance';
import { generateExcelFile } from '@/lib/utils/excel';

export const dynamic = 'force-dynamic';
const privateHeaders = { 'Cache-Control': 'private, no-store' };
async function access(write = false) {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { response: NextResponse.json({error:'You must be signed in.'},{status:401,headers:privateHeaders}) };
  if (!await canEffectiveRoleAccessModule('reports')) return { response: NextResponse.json({error:'Forbidden'},{status:403,headers:privateHeaders}) };
  const denied = await requireSensitiveModuleAccess('quotes');
  if (denied) return { response: denied };
  if (write && !await canManageQuoteSage() && !await canEffectiveRoleUseModuleLevel('quotes',4)) return { response: NextResponse.json({error:'Accounts or Quotes manager access required.'},{status:403,headers:privateHeaders}) };
  return { user };
}
function failure(error: unknown) {
  if (error instanceof FinanceInputError) return NextResponse.json({error:error.message},{status:400,headers:privateHeaders});
  console.error('Job finance request failed:',error);
  const code = error && typeof error==='object' && 'code' in error ? error.code : null;
  return NextResponse.json({error: code==='42P01' || code==='42703' ? 'Job finance setup is not installed on this database yet.' : 'Unable to load or save job finance. Please try again.'},{status:503,headers:privateHeaders});
}
export async function GET(request: NextRequest) {
  try {
    const auth = await access();
    if (auth.response) return auth.response;
    const p = request.nextUrl.searchParams;
    const kind = p.get('kind') || 'wip';
    if (!['wip','completed'].includes(kind)) throw new FinanceInputError('Choose WIP or Completed Jobs.');
    const cutoff = p.get('dateTo') || londonDate(new Date().toISOString());
    const from = p.get('dateFrom') || undefined;
    if (!validFinanceDate(cutoff) || (from && !validFinanceDate(from)) || (from && from>cutoff)) throw new FinanceInputError('Enter a valid report date range.');
    if (cutoff>londonDate(new Date().toISOString())) throw new FinanceInputError('Choose today or an earlier cutoff.');
    const format = p.get('format') || 'json';
    if (!['json','xlsx','csv','invoices-csv'].includes(format)) throw new FinanceInputError('Unsupported export format.');
    const sources = await loadJobFinanceSources();
    const report = buildJobFinanceReport(sources,kind as 'wip'|'completed',cutoff,from);
    const notes = ['Review version. Values are net of VAT; only recorded costs are included.',
      `End-of-day Europe/London cutoff: ${cutoff}. ${kind==='wip' ? 'WIP ignores the start date.' : 'Completion range starts '+(from || 'at the earliest available date')+'.'}`,
      'Late-entered invoices/costs use document/work dates. Reruns restate earlier periods. No frozen month-end close.',
      'History is reliable only from installation forward. See Exceptions and per-job review notes.',
      'Approved, processed and adjusted timesheets only. Average labour cost rates are configurable; missing rates leave profit blank.',
      'Manual labour costs replace calculated labour for that job. Confirm coverage. Equal multi-job allocation requires review.',
      'Vehicle, plant and subcontractor amounts must be entered as actual costs. No Sage synchronisation or credit-note processing in this version.'];
    if (format==='json') return NextResponse.json({...report,notes,cutoff,kind,
      jobs:sources.quotes.map(q => ({id:q.id,reference:q.base_quote_reference || q.quote_reference,title:q.subject_line || q.project_description || '',status:q.status})),rates:sources.rates,
      canEdit:await canManageQuoteSage() || await canEffectiveRoleUseModuleLevel('quotes',4)}, {headers:privateHeaders});
    const summary = financeSummaryRows(report.rows,kind as 'wip'|'completed') as Array<Record<string,string|number|null>>;
    const invoices = report.rows.flatMap(r => r.invoices.map(i => ({'Job Number':r.jobNumber,Customer:r.customer,'Invoice Date':i.invoice_date,'Invoice Ref':i.invoice_number,Amount:Number(i.amount)})));
    if (format==='csv' || format==='invoices-csv') {
      const data = format==='csv' ? [...summary,...report.exceptions.map(e=>Object.assign(Object.fromEntries((summary[0] ? Object.keys(summary[0]) : ['Job Number','Review Notes']).map(k=>[k,null])),{'Job Number':e.jobNumber,'Review Notes':'EXCLUDED: '+e.reason}))] : invoices;
      return new NextResponse(data.length ? financeCsv(data) : '\uFEFF"No matching records"\r\n',{headers:{...privateHeaders,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${kind}_${cutoff}_${format==='csv'?'jobs':'invoices'}.csv"`}});
    }
    const sheet = (sheetName:string,data:Array<Record<string,string|number|null>>,fallback:string[]) => ({sheetName,columns:(data[0] ? Object.keys(data[0]) : fallback).map(key => ({header:key,key,width:24})),data});
    const buffer = await generateExcelFile([
      sheet('Jobs',summary,['Job Number','Customer','Quote Total','Invoiced to Date','Remaining to Invoice']),
      sheet('Invoice Details',invoices,['Job Number','Invoice Date','Invoice Ref','Amount']),
      sheet('Exceptions',report.exceptions.map(e => ({'Job Number':e.jobNumber,'Review Required':e.reason})),['Job Number','Review Required']),
      sheet('Report Notes',notes.map(Note=>({Note})),['Note']),
    ]);
    return new NextResponse(new Uint8Array(buffer),{headers:{...privateHeaders,'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="${kind}_${cutoff}.xlsx"`}});
  } catch(error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  try {
    const auth = await access(true);
    if (auth.response) return auth.response;
    const body = await request.json();
    if (!body || typeof body!=='object' || Array.isArray(body)) throw new FinanceInputError('Invalid finance action.');
    await saveJobFinanceAction(body,auth.user!.id);
    return NextResponse.json({success:true},{headers:privateHeaders});
  } catch(error) { return failure(error); }
}
