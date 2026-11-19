'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { COST_CATEGORIES, type JobFinanceRow, type FinanceRate } from '@/lib/quotes/job-finance';

interface Result {
  rows: JobFinanceRow[]; exceptions: Array<{jobNumber:string;reason:string}>; notes:string[];
  jobs:Array<{id:string;reference:string;title:string;status:string}>; rates:FinanceRate[]; canEdit:boolean;
}
const currency = (n:number) => n.toLocaleString('en-GB',{style:'currency',currency:'GBP'});
const fieldClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground';

export function JobFinancePanel({dateFrom,dateTo}:{dateFrom:string;dateTo:string}) {
  const [kind,setKind] = useState<'wip'|'completed'>('wip');
  const [result,setResult] = useState<Result|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [action,setAction] = useState('cost');
  const [quoteId,setQuoteId] = useState('');
  const [date,setDate] = useState(dateTo);
  const [amount,setAmount] = useState('');
  const [category,setCategory] = useState('materials');
  const [description,setDescription] = useState('');
  const [supplier,setSupplier] = useState('');
  const [confirmNoCharge,setConfirmNoCharge] = useState(false);
  useEffect(()=>{setResult(null);setDate(dateTo);},[dateFrom,dateTo,kind]);
  const params = new URLSearchParams({kind,dateFrom,dateTo});
  async function load() {
    setBusy(true);setError('');
    try {
      const response = await fetch(`/api/reports/quotes/finance?${params}`,{cache:'no-store'});
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to load report.');
      setResult(body);
    } catch(e) {setError(e instanceof Error?e.message:'Unable to load report.');setResult(null);}
    finally {setBusy(false);}
  }
  async function download(format:string) {
    setBusy(true);setError('');
    try {
      const response = await fetch(`/api/reports/quotes/finance?${params}&format=${format}`,{cache:'no-store'});
      if (!response.ok) throw new Error((await response.json()).error || 'Unable to export.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');link.href=url;
      link.download=`${kind}_${dateTo}_${format==='invoices-csv'?'invoices':'jobs'}.${format==='xlsx'?'xlsx':'csv'}`;
      link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(e) {setError(e instanceof Error?e.message:'Unable to export.');}
    finally {setBusy(false);}
  }
  async function save(event:React.FormEvent) {
    event.preventDefault();setBusy(true);setError('');setMessage('');
    try {
      const response = await fetch('/api/reports/quotes/finance',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,quoteId,date,amount:Number(amount),category,description,supplier})});
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to save.');
      setMessage('Saved. The report has been refreshed.');setAmount('');setDescription('');setConfirmNoCharge(false);
      await load();
    } catch(e) {setError(e instanceof Error?e.message:'Unable to save.');}
    finally {setBusy(false);}
  }
  return <section className="space-y-5 rounded-lg border border-border p-4 sm:p-6" aria-labelledby="job-finance-title">
    <div className="space-y-2">
      <h2 id="job-finance-title" className="text-lg font-semibold">Job finance review</h2>
      <p className="max-w-3xl text-sm text-muted-foreground">WIP uses the end date as its cutoff. Completed Jobs uses the completion-date range. Invoices and costs are included through the end date, including later entries with earlier document dates.</p>
      <p className="text-sm text-muted-foreground">Amounts exclude VAT. Only assigned costs are included; missing rates and historical gaps are flagged for review.</p>
    </div>
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-48 space-y-1"><Label htmlFor="finance-report-kind">Report</Label><select id="finance-report-kind" className={fieldClass} value={kind} onChange={e=>setKind(e.target.value as typeof kind)}><option value="wip">WIP Progress</option><option value="completed">Completed Jobs</option></select></div>
      <Button className="bg-brand-yellow text-slate-950 hover:bg-brand-yellow/90" disabled={busy || !dateTo} onClick={load}>{busy?'Working…':'View report'}</Button>
      {result && <><Button variant="outline" disabled={busy} onClick={()=>download('xlsx')}>Download Excel</Button><Button variant="outline" disabled={busy} onClick={()=>download('csv')}>Jobs CSV</Button><Button variant="outline" disabled={busy} onClick={()=>download('invoices-csv')}>Invoices CSV</Button></>}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {message && <p role="status" className="text-sm text-foreground">{message}</p>}
    {result && <>
      <p className="text-sm font-medium">{result.rows.length} matching jobs · Cutoff {dateTo}</p>
      <div className="overflow-x-auto rounded-md border border-border" tabIndex={0} aria-label="Job finance report">
        <table className="w-full text-sm tabular-nums"><thead className="bg-muted"><tr>{['Job / Customer','Details',kind==='wip'?'Accepted':'Completed','Quote','Invoiced','Remaining','Labour','Vehicle','Plant / Hire','Subcontractor','Materials / Other','Total Costs',...(kind==='completed'?['Gross Profit']:[]),'Review Notes'].map(h=><th key={h} scope="col" className="whitespace-nowrap p-3 text-left font-medium">{h}</th>)}</tr></thead>
          <tbody>{result.rows.map(r=><tr key={r.threadId} className="border-t border-border align-top">
            <td className="p-3"><span className="font-medium">{r.jobNumber}</span><br/>{r.customer}</td><td className="min-w-48 p-3">{r.details}</td><td className="whitespace-nowrap p-3">{(kind==='wip'?r.acceptedDate:r.completedDate)||'Missing'}</td>
            {[r.quoteTotal,r.invoiced,r.remaining,r.costs.labour,r.costs.vehicle,r.costs.plant,r.costs.subcontractor,r.costs.materials+r.costs.other,r.totalCosts].map((n,i)=><td key={i} className="whitespace-nowrap p-3">{currency(n)}</td>)}
            {kind==='completed'&&<td className="whitespace-nowrap p-3">{r.grossProfit===null?'Incomplete':currency(r.grossProfit)}</td>}
            <td className="min-w-72 p-3 text-muted-foreground">{r.warnings.join(' ')||'Recorded costs only.'}{r.invoices.length>0&&<details className="mt-2"><summary className="cursor-pointer text-foreground">{r.invoices.length} invoice(s)</summary>{r.invoices.map(i=><p key={i.id}>{i.invoice_date} / {i.invoice_number} / {currency(Number(i.amount))}</p>)}</details>}</td>
          </tr>)}</tbody></table>
        {!result.rows.length&&<p className="p-4 text-sm text-muted-foreground">No matching jobs. Check the dates and any history exceptions below.</p>}
      </div>
      {result.exceptions.length>0&&<div className="space-y-2"><h3 className="font-medium">History requiring review</h3><ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{result.exceptions.map(e=><li key={e.jobNumber}>{e.jobNumber}: {e.reason}</li>)}</ul></div>}
      <details><summary className="cursor-pointer text-sm font-medium">Report rules and limitations</summary><ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{result.notes.map(n=><li key={n}>{n}</li>)}</ul></details>
      {result.canEdit&&<form onSubmit={save} className="space-y-4 border-t border-border pt-5">
        <h3 className="font-semibold">Record job finance</h3>
        <p className="text-sm text-muted-foreground">Actual costs do not change the customer’s quote. Labour rates are average costs per hour, effective from the chosen date. Confirm amounts are net of VAT.</p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1"><Label htmlFor="finance-action">Action</Label><select id="finance-action" className={fieldClass} value={action} onChange={e=>{setAction(e.target.value);setConfirmNoCharge(false);}}><option value="cost">Add actual job cost</option><option value="rate">Add hourly labour cost rate</option><option value="accept">Record acceptance date</option><option value="start">Record actual start date</option><option value="complete">Record full completion date</option><option value="no_charge">Complete with no charge</option></select></div>
          {action!=='rate'&&<div className="space-y-1"><Label htmlFor="finance-job">Job</Label><select required id="finance-job" className={fieldClass} value={quoteId} onChange={e=>setQuoteId(e.target.value)}><option value="">Select a job</option>{result.jobs.map(j=><option key={j.id} value={j.id}>{j.reference} — {j.title}</option>)}</select></div>}
          <div className="space-y-1"><Label htmlFor="finance-date">{action==='rate'?'Effective from':'Document / actual date'}</Label><Input required id="finance-date" type="date" value={date} onChange={e=>setDate(e.target.value)}/></div>
          {['cost','rate'].includes(action)&&<div className="space-y-1"><Label htmlFor="finance-amount">{action==='rate'?'Hourly cost (£)':'Cost amount (£)'}</Label><Input required id="finance-amount" type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></div>}
          {action==='cost'&&<><div className="space-y-1"><Label htmlFor="finance-category">Cost type</Label><select id="finance-category" className={fieldClass} value={category} onChange={e=>setCategory(e.target.value)}>{COST_CATEGORIES.map(c=><option key={c} value={c}>{c==='plant'?'Plant / hire':c.charAt(0).toUpperCase()+c.slice(1)}</option>)}</select></div><div className="space-y-1"><Label htmlFor="finance-supplier">Supplier (optional)</Label><Input id="finance-supplier" value={supplier} maxLength={200} onChange={e=>setSupplier(e.target.value)}/></div></>}
          {['cost','no_charge'].includes(action)&&<div className="space-y-1 sm:col-span-2"><Label htmlFor="finance-description">{action==='no_charge'?'Reason for no charge':'Cost description'}</Label><Input required id="finance-description" maxLength={2000} value={description} onChange={e=>setDescription(e.target.value)}/></div>}
        </div>
        {action==='no_charge'&&<Label className="flex items-start gap-2"><input type="checkbox" checked={confirmNoCharge} onChange={e=>setConfirmNoCharge(e.target.checked)}/><span>Confirm this job is genuinely free of charge. This sets its quote and line prices to zero and records completion. Existing invoices or pending invoice requests must be reconciled first.</span></Label>}
        {action==='rate'&&<p className="text-sm text-muted-foreground">Existing rates: {result.rates.map(r=>`${r.effective_from}: ${currency(Number(r.hourly_rate))}/hour`).join(' · ')||'None — missing rates are flagged in reports.'} Adding a backdated rate restates earlier reports.</p>}
        <Button className="bg-brand-yellow text-slate-950 hover:bg-brand-yellow/90" type="submit" disabled={busy || (action==='no_charge'&&!confirmNoCharge)}>Save {action==='rate'?'labour rate':action==='cost'?'actual cost':'workflow date'}</Button>
      </form>}
    </>}
  </section>;
}
