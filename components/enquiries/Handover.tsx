'use client';

import { SurveySummary } from './SurveySummary';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import type { EnquiryQuoteDefaults } from '@/lib/server/enquiry-quote-defaults';
import { QuoteCreationHost } from '@/app/(dashboard)/quotes/components/QuoteCreationHost';
import { getQuoteStatusConfig } from '@/app/(dashboard)/quotes/types';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import type { Enquiry, QuoteCandidate, QuoteLink } from '@/lib/enquiries';
import { isConflict, read, useEnquiryScope, type Save } from './client';
import { control } from './IntakeForm';

const currency = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const quoteStatus = (q: QuoteLink) => getQuoteStatusConfig(q.status ?? '').label +
  (q.commercial_status === 'closed' && q.status !== 'closed' ? ' (closed)' : '');
function candidateLabel(q: QuoteCandidate) {
  return [q.quote_reference, q.title, q.total == null ? 'Unpriced' : currency.format(q.total),
    q.quote_date.split('-').reverse().join('/'), quoteStatus(q), `Commercial: ${q.commercial_status}`].join(' · ');
}
export function QuoteOverviewLink({ quote }: { quote: QuoteLink }) {
  return <a className="break-words text-emerald-200 underline focus-visible:ring-2"
    href={`/quotes/overview/${encodeURIComponent(quote.base_quote_reference || quote.quote_reference)}`}>
    {quote.quote_reference} · {quoteStatus(quote)}
  </a>;
}

export function SurveyChecks({ checks }: { checks: string[] }) {
  const groups = new Map<string, string[]>();
  for (const check of checks) {
    const index = check.lastIndexOf(' · ');
    const heading = index < 0 ? '' : check.slice(0, index);
    const questions = groups.get(heading) ?? [];
    questions.push(index < 0 ? check : check.slice(index + 3));
    groups.set(heading, questions);
  }
  return <>{Array.from(groups, ([heading, questions]) => <div key={heading}>
    {heading && <p className="text-sm font-medium">{heading}</p>}
    <ul className="list-disc pl-5">{questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
  </div>)}</>;
}

export function Handover({ item, save, refresh }: { item: Enquiry; save: Save; refresh: () => void }) {
  const [existing, setExisting] = useState(false);
  const [create, setCreate] = useState(false);
  const [selected, setSelected] = useState('');
  const [confirm, setConfirm] = useState<QuoteCandidate | null>(null);
  const scope = useEnquiryScope();
  const matches = useQuery({ enabled: item.linked || existing, queryKey: ['enquiry-quotes', scope, item.id, item.token], retry: false, gcTime: 0,
    queryFn: () => read<QuoteCandidate[]>(`id=${item.id}&matches&token=${item.token}`) });
  const match = item.linked ? matches.data?.[0] : matches.data?.find(q => q.id === selected);
  const defaults = useQuery({ queryKey: ['enquiry-defaults', scope, item.id, item.token], retry: false, gcTime: 0,
    enabled: create, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: () => read<EnquiryQuoteDefaults>(`id=${item.id}&defaults&token=${item.token}`) });
  const action = item.linked ? 'unlink' : 'link';
  return <section className="space-y-3 rounded-lg border border-slate-700 p-4">
    <h3 className="font-semibold">Quote handover</h3>
    {!!item.review?.checks.length && !item.review.reviewed && <div className="space-y-2">
      <p>Review the checks above for pricing. This does not clear the site for work.</p>
      <Button className={styles.outline} onClick={() => save({ action: 'review' })}>I have reviewed these checks for quotation</Button>
    </div>}
    {(item.linked || existing) && matches.isError ? <p role="alert">{matches.error.message} {isConflict(matches.error)
      ? <Button className={styles.outline} onClick={refresh}>Refresh enquiry</Button>
      : <Button className={styles.outline} onClick={() => matches.refetch()}>Retry</Button>}</p>
      : (item.linked || existing) && !matches.data ? <p>Loading quotes…</p>
      : item.linked ? match ? <>
        <p>Open quote: <QuoteOverviewLink quote={match} /></p>
        <Button className={styles.outline} disabled={!!confirm || matches.isFetching} onClick={() => setConfirm(match)}>Unlink</Button>
      </> : <p>Linked quote unavailable.</p> : <>
        <p>{item.customer} · {item.site}</p>
        <Button className={styles.primary} disabled={create || !!confirm} onClick={() => setCreate(true)}>
          {create && defaults.isLoading ? 'Loading draft…' : 'Create quote'}</Button>
        {create && defaults.isError && <p role="alert">{defaults.error.message}
          <Button className={styles.outline} onClick={() => isConflict(defaults.error) ? refresh() : defaults.refetch()}>
            {isConflict(defaults.error) ? 'Refresh enquiry' : 'Retry'}</Button>
          <Button className={styles.ghost} onClick={() => setCreate(false)}>Cancel</Button></p>}
        <Button className={styles.ghost} aria-expanded={existing} disabled={create}
          onClick={() => { setSelected(''); setConfirm(null); setExisting(!existing); }}>
          {existing ? 'Hide existing quotes' : 'Choose an existing quote'}
        </Button>
        {existing && matches.data && <>
        {matches.data.length ? <label className="block">Matching quotes
          <select value={match?.id ?? ''} className={control} onChange={e => { setConfirm(null); setSelected(e.target.value); }}>
            <option value="">Select quote</option>
            {matches.data.map(q => <option value={q.id} key={q.id}>{candidateLabel(q)}</option>)}
          </select></label> : <p>No matching quotes.</p>}
        <div className="flex flex-wrap gap-2">
          <Button className={styles.outline} disabled={!match || create || !!confirm || matches.isFetching} onClick={() => match && setConfirm(match)}>Link existing quote</Button>
          <Button className={styles.ghost} disabled={matches.isFetching} onClick={() => { setConfirm(null); setSelected(''); void matches.refetch(); }}>{matches.isFetching ? 'Refreshing…' : 'Refresh quotes'}</Button>
        </div></>}
        {create && defaults.data && <QuoteCreationHost open initialCustomerId={item.customer_id} initialSiteId={item.site_id}
          handover={{ source: { id: item.id, token: item.token }, defaults: defaults.data }}
          enquiryContext={<div className="space-y-2 text-sm"><p>{item.reference} · {item.customer} · {item.site}</p>
            <p>Contact on enquiry · {item.contact}</p><p className="whitespace-pre-wrap">{item.request}</p>
            {item.estimate && <p className="whitespace-pre-wrap">Internal job estimate · {item.estimate.amount === null ? 'Cost not entered' :
              currency.format(item.estimate.amount / 100)} · Travel: {item.estimate.travel ?? '—'} min · Extra plant: {item.estimate.plant || '—'}.
              Check the selling price separately.</p>}
            {defaults.data.estimates.map((e, i) => <p key={i}>Internal estimate · {e.tree || `Item ${i + 1}`} ·
              Crew: {e.crew ?? 'Not recorded'} · Hours: {e.hours ?? 'Not recorded'} {e.resources}</p>)}
            {defaults.data.warnings.map(w => <p key={w} className="text-amber-200">{w}</p>)}
            {!!item.review?.checks.length && <div className="text-amber-200">
              <p className="font-semibold">Outstanding site checks</p>
              <SurveyChecks checks={item.review.checks} />
            </div>}
            <SurveySummary item={item} /></div>} onClose={() => setCreate(false)}
          onCreated={refresh} />}
      </>}
    {confirm && !matches.isError && <div className="space-y-2 rounded-lg border border-amber-500 p-3" aria-live="polite">
      {confirm === match ? <>
        <p>{item.linked ? 'Unlink' : 'Link'} {item.reference} {item.linked ? 'from' : 'to'} {confirm.quote_reference}?</p>
        <p>{candidateLabel(confirm)}</p>
        <p className="whitespace-pre-wrap">{confirm.description || confirm.title}</p>
        {item.linked && <p className="text-amber-200">Check for progressed work and later revisions first. Unlink only restores Awaiting quote.
          It does not cancel or change the quote, purchase orders, scheduling, invoices, checks or surveys.</p>}
        <Button className={styles.primary} disabled={matches.isFetching}
          onClick={() => save({ action, quote: confirm.id })}>Confirm {action}</Button>
      </> : <p>The quote changed. Cancel and check the latest details.</p>}
      <Button className={styles.ghost} onClick={() => setConfirm(null)}>Cancel</Button>
    </div>}
  </section>;
}
