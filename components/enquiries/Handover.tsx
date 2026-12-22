'use client';

import { SurveySummary } from './SurveySummary';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/hooks/useAuth';
import { QuoteCreationHost } from '@/app/(dashboard)/quotes/components/QuoteCreationHost';
import { getQuoteStatusConfig } from '@/app/(dashboard)/quotes/types';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import type { Enquiry, QuoteCandidate, QuoteLink } from '@/lib/enquiries';
import { isConflict, read, type Save } from './client';
import { control } from './IntakeForm';

const currency = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const quoteStatus = (q: QuoteLink) => getQuoteStatusConfig(q.status ?? '').label +
  (q.commercial_status === 'closed' && q.status !== 'closed' ? ' (closed)' : '');
function candidateLabel(q: QuoteCandidate) {
  return [q.quote_reference, q.title, q.total == null ? 'Unpriced' : currency.format(q.total),
    q.quote_date.split('-').reverse().join('/'), quoteStatus(q)].join(' · ');
}
export function QuoteOverviewLink({ quote }: { quote: QuoteLink }) {
  return <a className="break-words text-emerald-200 underline focus-visible:ring-2" target="_blank" rel="noopener noreferrer"
    href={`/quotes/overview/${encodeURIComponent(quote.base_quote_reference || quote.quote_reference)}`}>
    {quote.quote_reference} · {quoteStatus(quote)}
  </a>;
}

export function Handover({ item, save, refresh }: { item: Enquiry; save: Save; refresh: () => void }) {
  const [create, setCreate] = useState(false);
  const [selected, setSelected] = useState('');
  const { user } = useAuth();
  const matches = useQuery({ queryKey: ['enquiry-quotes', user?.id, item.id, item.token], retry: false, gcTime: 0,
    queryFn: () => read<QuoteCandidate[]>(`id=${item.id}&matches&token=${item.token}`) });
  const match = matches.data?.find(q => q.id === selected);
  return <section className="space-y-3 rounded-lg border border-slate-700 p-4">
    <h3 className="font-semibold">Quote handover</h3>
    {!!item.review?.checks.length && !item.review.reviewed && <div className="space-y-2">
      <p>Review the checks above for pricing. This does not clear the site for work.</p>
      <Button className={styles.outline} onClick={() => save({ action: 'review' })}>I have reviewed these checks for quotation</Button>
    </div>}
    {matches.isError ? <p role="alert">{matches.error.message} {isConflict(matches.error)
      ? <Button className={styles.outline} onClick={refresh}>Refresh enquiry</Button>
      : <Button className={styles.outline} onClick={() => matches.refetch()}>Retry</Button>}</p>
      : !matches.data ? <p>Loading quotes…</p>
      : item.linked ? <p>Linked quote: {matches.data[0] ? <QuoteOverviewLink quote={matches.data[0]} /> : 'Unavailable'}</p>
      : <>
        <p>Choose a quote for {item.customer} at {item.site}, or create one manually and select that site.</p>
        {matches.data.length ? <label className="block">Matching quotes
          <select value={match?.id ?? ''} className={control} onChange={e => setSelected(e.target.value)}>
            <option value="">Select quote</option>
            {matches.data.map(q => <option value={q.id} key={q.id}>{candidateLabel(q)}</option>)}
          </select></label> : <p>No matching quotes.</p>}
        {match && <p aria-live="polite">{candidateLabel(match)}</p>}
        <div className="flex flex-wrap gap-2">
          <Button className={styles.primary} disabled={!match || matches.isFetching} onClick={() => save({ action: 'link', quote: selected })}>Link quote</Button>
          <Button className={styles.outline} onClick={() => setCreate(true)}>Create quote</Button>
          <Button className={styles.ghost} disabled={matches.isFetching} onClick={() => matches.refetch()}>{matches.isFetching ? 'Refreshing…' : 'Refresh quotes'}</Button>
        </div>
        {create && <QuoteCreationHost open initialCustomerId={item.customer_id} initialSiteId={item.site_id}
          enquiryContext={<div className="space-y-2 text-sm"><p>{item.reference} · {item.customer} · {item.site}</p>
            <p>Contact on enquiry · {item.contact}</p><p className="whitespace-pre-wrap">{item.request}</p>
            {!!item.review?.checks.length && <p className="text-amber-200">Outstanding site checks · {item.review.checks.join(' · ')}</p>}
            <SurveySummary item={item} /></div>} onClose={() => setCreate(false)}
          onCreated={async quote => { setSelected(quote.id); await matches.refetch(); }} />}
      </>}
  </section>;
}
