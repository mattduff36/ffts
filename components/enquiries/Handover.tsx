'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/hooks/useAuth';
import { QuoteCreationHost } from '@/app/(dashboard)/quotes/components/QuoteCreationHost';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import type { Enquiry } from '@/lib/enquiries';
import { read, type Save } from './client';
import { control } from './IntakeForm';

type Candidate = { id: string; quote_reference: string; base_quote_reference: string };

export function Handover({ item, save }: { item: Enquiry; save: Save }) {
  const [create, setCreate] = useState(false);
  const [selected, setSelected] = useState('');
  const { user } = useAuth();
  const matches = useQuery({ queryKey: ['enquiry-quotes', user?.id, item.id, item.token], retry: false, gcTime: 0,
    queryFn: () => read<Candidate[]>(`id=${item.id}&matches`) });
  const match = matches.data?.find(q => q.id === selected);
  return <section className="space-y-3 rounded-lg border border-slate-700 p-4">
    <h3 className="font-semibold">Quote handover</h3>
    {matches.isError ? <p role="alert">{matches.error.message} <Button onClick={() => matches.refetch()}>Retry</Button></p>
      : !matches.data ? <p>Loading quotes…</p>
      : item.linked ? <p>Linked quote: {matches.data[0] ? <a className="underline" target="_blank" rel="noopener noreferrer"
          href={`/quotes/overview/${encodeURIComponent(matches.data[0].base_quote_reference || matches.data[0].quote_reference)}`}>{matches.data[0].quote_reference}</a> : 'Unavailable'}</p>
      : <>
        <p>Choose a quote for {item.customer} at {item.site}, or create one manually and select that site.</p>
        {matches.data.length ? <label className="block">Matching quotes
          <select value={selected} className={control} onChange={e => setSelected(e.target.value)}>
            <option value="">Select quote</option>
            {matches.data.map(q => <option value={q.id} key={q.id}>{q.quote_reference}</option>)}
          </select></label> : <p>No matching quotes.</p>}
        <div className="flex flex-wrap gap-2">
          <Button className={styles.primary} disabled={!match} onClick={() => save({ action: 'link', quote: selected })}>Link quote</Button>
          <Button className={styles.outline} onClick={() => setCreate(true)}>Create quote</Button>
          <Button className={styles.ghost} onClick={() => matches.refetch()}>Refresh quotes</Button>
        </div>
        {create && <QuoteCreationHost open initialCustomerId={item.customer_id} onClose={() => setCreate(false)}
          onCreated={async quote => { setSelected(quote.id); await matches.refetch(); }} />}
      </>}
  </section>;
}
