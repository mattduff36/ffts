export const COST_CATEGORIES = ['materials', 'subcontractor', 'plant', 'vehicle', 'labour', 'other'] as const;
export type CostCategory = typeof COST_CATEGORIES[number];
export type FinanceReportKind = 'wip' | 'completed';
export interface FinanceQuote {
  id: string; quote_thread_id: string; quote_reference: string; base_quote_reference: string;
  customer_name: string | null; subject_line: string | null; project_description: string | null;
  status: string; total: number; accepted_at: string | null; completed_at: string | null;
  created_at: string; no_charge_reason?: string | null;
  invoice_number?: string | null; invoiced_at?: string | null;
}
export interface FinanceHistory { id: string | number; quote_thread_id: string; effective_at: string; recorded_at: string; baseline: boolean; workflow_event?: boolean; snapshot: FinanceQuote }
export interface FinanceInvoice { id: string; quote_thread_id: string; invoice_date: string; invoice_number: string; amount: number }
export interface FinanceCost { id: string; quote_thread_id: string; cost_date: string; category: CostCategory; amount: number; description: string; legacy?: boolean }
export interface FinanceLabour { quote_thread_id: string; entry_date: string; hours: number; approved: boolean; split: boolean }
export interface FinanceRate { effective_from: string; hourly_rate: number }
export interface FinanceSources { quotes: FinanceQuote[]; history: FinanceHistory[]; invoices: FinanceInvoice[]; costs: FinanceCost[]; labour: FinanceLabour[]; rates: FinanceRate[] }
export interface JobFinanceRow {
  threadId: string; jobNumber: string; customer: string; details: string; status: string;
  acceptedDate: string | null; completedDate: string | null; quoteTotal: number; invoiced: number;
  remaining: number; invoices: FinanceInvoice[]; costs: Record<CostCategory, number>; totalCosts: number;
  labourHours: number; uncostedHours: number; grossProfit: number | null; warnings: string[];
}
export const money = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;
export function londonDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}
export function validFinanceDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value;
}

export function buildJobFinanceReport(sources: FinanceSources, kind: FinanceReportKind, cutoff: string, from?: string) {
  const rows: JobFinanceRow[] = [];
  const exceptions: Array<{ jobNumber: string; reason: string }> = [];
  const threads = new Set(sources.quotes.map(q => q.quote_thread_id));
  const rates = [...sources.rates].sort((a,b) => b.effective_from.localeCompare(a.effective_from));
  for (const threadId of threads) {
    const current = sources.quotes.find(q => q.quote_thread_id === threadId)!;
    const history = sources.history.filter(h => h.quote_thread_id === threadId && h.workflow_event !== false && londonDate(h.effective_at) <= cutoff)
      .sort((a,b) => b.effective_at.localeCompare(a.effective_at) || Number(b.id) - Number(a.id));
    const selected = history[0];
    if (!selected) {
      if (londonDate(current.created_at) <= cutoff) exceptions.push({ jobNumber: current.base_quote_reference || current.quote_reference, reason: 'No reliable status/value snapshot at this cutoff. Earlier history was not captured.' });
      continue;
    }
    const valueSnapshot = sources.history.filter(h => h.quote_thread_id === threadId && londonDate(h.recorded_at) <= cutoff)
      .sort((a,b) => Number(b.id)-Number(a.id))[0];
    if (!valueSnapshot) {
      exceptions.push({ jobNumber: current.base_quote_reference || current.quote_reference, reason: 'No verified quote value was captured by this cutoff.' });
      continue;
    }
    // Backdated status entries must not import later selling-price edits into an earlier period.
    const acceptance = sources.history.filter(h=>h.quote_thread_id===threadId && h.snapshot.accepted_at && londonDate(h.snapshot.accepted_at)<=cutoff).sort((a,b)=>Number(b.id)-Number(a.id))[0]?.snapshot.accepted_at || null;
    const quote = { ...valueSnapshot.snapshot, status: selected.snapshot.status,
      accepted_at:acceptance, completed_at:selected.snapshot.completed_at };
    if (selected.snapshot.no_charge_reason && selected.snapshot.status === 'completed_full' && Number(selected.id) >= Number(valueSnapshot.id)) {
      quote.total = 0; quote.no_charge_reason = selected.snapshot.no_charge_reason;
    }
    if (kind === 'wip' && !['po_received','in_progress'].includes(quote.status)) continue;
    if (kind === 'completed' && quote.status !== 'completed_full') continue;
    const completedDate = quote.completed_at ? londonDate(quote.completed_at) : null;
    if (kind === 'completed' && (!completedDate || completedDate > cutoff || (from && completedDate < from))) {
      if (!completedDate) exceptions.push({ jobNumber: quote.base_quote_reference || quote.quote_reference, reason: 'Completed job has no confirmed completion date; confirm it before reporting by completion date.' });
      continue;
    }
    const warnings: string[] = [];
    if (sources.history.some(h => h.quote_thread_id === threadId && h.baseline)) warnings.push('History starts at installation; earlier status/value changes are not verified.');
    if (!quote.accepted_at) warnings.push('Acceptance date is missing.');
    if (Number(quote.total) === 0 && !quote.no_charge_reason) warnings.push('Zero quote value: confirm pricing or explicitly record no charge.');
    const invoices = sources.invoices.filter(i => i.quote_thread_id === threadId && i.invoice_date <= cutoff)
      .sort((a,b) => a.invoice_date.localeCompare(b.invoice_date) || a.invoice_number.localeCompare(b.invoice_number));
    const invoiced = money(invoices.reduce((sum,i) => sum + Number(i.amount),0));
    const legacyInvoiceGap = Boolean((quote.invoice_number || quote.invoiced_at) && !sources.invoices.some(i=>i.quote_thread_id===threadId));
    if (legacyInvoiceGap) warnings.push('Legacy invoice marker has no itemised invoice records. Reconcile invoicing before relying on the balance or profit.');
    const costs = Object.fromEntries(COST_CATEGORIES.map(category => [category,0])) as Record<CostCategory,number>;
    const assignedCosts = sources.costs.filter(c => c.quote_thread_id === threadId && c.cost_date <= cutoff);
    assignedCosts.forEach(c => { costs[c.category] += Number(c.amount); });
    if (assignedCosts.some(c => c.legacy)) warnings.push('Includes legacy project costs; reconcile their assignment and VAT basis.');
    const labour = sources.labour.filter(l => l.quote_thread_id === threadId && l.entry_date <= cutoff);
    if (labour.some(l => !l.approved)) warnings.push('Unapproved timesheet hours excluded.');
    const approvedLabour = labour.filter(l => l.approved);
    if (approvedLabour.some(l => l.split)) warnings.push('Some daily hours are divided equally across job numbers; review allocation.');
    let uncostedHours = 0;
    const labourHours = money(approvedLabour.reduce((sum,l) => sum+l.hours,0));
    if (costs.labour > 0) warnings.push('Manual labour costs replace calculated labour for this job; confirm full coverage.');
    else approvedLabour.forEach(l => {
      const rate = rates.find(r => r.effective_from <= l.entry_date);
      if (!rate) uncostedHours += l.hours;
      else costs.labour += money(l.hours * Number(rate.hourly_rate));
    });
    if (uncostedHours > 0) warnings.push('Labour cost rate missing for some hours; costs and gross profit are incomplete.');
    COST_CATEGORIES.forEach(c => { costs[c] = money(costs[c]); });
    const totalCosts = money(Object.values(costs).reduce((sum,c) => sum+c,0));
    if (invoiced > Number(quote.total)) warnings.push('Invoiced exceeds quote value; reconcile revisions or credits.');
    rows.push({ threadId, jobNumber: quote.base_quote_reference || quote.quote_reference, customer: quote.customer_name || 'Unknown customer',
      details: quote.subject_line || quote.project_description || '', status: quote.status,
      acceptedDate: quote.accepted_at ? londonDate(quote.accepted_at) : null, completedDate,
      quoteTotal: Number(quote.total), invoiced, remaining: money(Number(quote.total)-invoiced), invoices,
      costs, totalCosts, labourHours, uncostedHours: money(uncostedHours), grossProfit: uncostedHours > 0 || legacyInvoiceGap ? null : money(invoiced-totalCosts), warnings });
  }
  return { rows: rows.sort((a,b) => a.jobNumber.localeCompare(b.jobNumber)), exceptions };
}

export function financeSummaryRows(rows: JobFinanceRow[], kind: FinanceReportKind) {
  return rows.map(r => ({ 'Job Number': r.jobNumber, Customer: r.customer, Details: r.details,
    [kind === 'wip' ? 'Date Accepted' : 'Date Completed']: (kind === 'wip' ? r.acceptedDate : r.completedDate) || '',
    'Quote Total': r.quoteTotal, 'Invoiced to Date': r.invoiced,
    ...(kind === 'completed' ? { Invoices: r.invoices.map(i => `${i.invoice_date} / ${i.invoice_number} / ${Number(i.amount).toFixed(2)}`).join('\n') } : {}),
    'Remaining to Invoice': r.remaining, 'Employee Hours': r.labourHours, 'Labour Cost': r.costs.labour, 'Vehicle Cost': r.costs.vehicle,
    'Plant / Hire Cost': r.costs.plant, 'Subcontractor Cost': r.costs.subcontractor, 'Materials Cost': r.costs.materials,
    'Other Cost': r.costs.other, 'Total Costs': r.totalCosts,
    ...(kind === 'completed' ? { 'Gross Profit': r.grossProfit } : {}), 'Uncosted Hours': r.uncostedHours, 'Review Notes': r.warnings.join(' ') }));
}

export function financeCsv(rows: Array<Record<string,string | number | null>>) {
  if (!rows.length) return '';
  const columns = Object.keys(rows[0]);
  const escape = (value: unknown) => {
    let s = String(value ?? '');
    // Prevent spreadsheet formula execution in user-controlled text, preserving numeric negatives.
    if (typeof value !== 'number' && /^[\s]*[=+\-@]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g,'""')}"`;
  };
  return '\uFEFF' + [columns.map(escape).join(','), ...rows.map(r => columns.map(c => escape(r[c])).join(','))].join('\r\n');
}
