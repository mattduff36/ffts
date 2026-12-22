'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { blankEstimate, estimateAmount, estimateSchema, type Estimate } from '@/lib/enquiry-settings';
import type { Save } from './client';

export function EstimatePanel({ value, save }: { value: Estimate | null; save?: Save }) {
  const initial = value ?? blankEstimate;
  const [cost, setCost] = useState(initial.amount === null ? '' : (initial.amount / 100).toFixed(2));
  const [error, setError] = useState('');
  if (!save) return value && <details className="rounded-lg border border-slate-700 p-4">
    <summary className="cursor-pointer font-semibold">Internal estimate · {value.amount === null ? 'Cost not entered' :
      (value.amount / 100).toLocaleString('en-GB', { style: 'currency', currency: 'GBP' })}</summary>
    <p>Crew: {value.crew ?? '—'} · On site: {value.site ?? '—'} min · Travel: {value.travel ?? '—'} min</p>
    <p className="whitespace-pre-wrap">Extra plant: {value.plant || '—'}</p>
  </details>;
  return <section className="min-w-0 rounded-lg border border-slate-700 bg-slate-900 p-4">
    <h3 className="font-semibold">Internal estimate</h3>
    <p className="my-2 text-sm">Optional total for the whole job. Kept separate from the customer price. Include travel and any extra plant in the total.</p>
    <form className="space-y-3" onSubmit={e => {
      e.preventDefault();

      const data = new FormData(e.currentTarget);
      const integer = (key: string) => data.get(key) ? Number(data.get(key)) : null;
      const parsed = estimateSchema.safeParse({ amount: estimateAmount(cost), crew: integer('crew'),
        site: integer('site'), travel: integer('travel'), plant: data.get('plant') });
      if (!parsed.success) { setError('Check the figures. Use whole minutes and at most two decimal places for cost.'); return; }
      setError('');
      void save({ action: 'estimate', value: parsed.data });
    }}>
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <label>Total estimated cost (£)<Input inputMode="decimal" value={cost} maxLength={12} onChange={e => setCost(e.target.value)} /></label>
        <label>Crew size<Input type="number" name="crew" min={1} max={999} defaultValue={initial.crew ?? ''} /></label>
        <label>On site (minutes)<Input type="number" name="site" min={0} max={600000} defaultValue={initial.site ?? ''} /></label>
        <label>Travel (minutes)<Input type="number" name="travel" min={0} max={600000} defaultValue={initial.travel ?? ''} /></label>
        <label className="sm:col-span-2">Extra billable plant<Textarea name="plant" maxLength={1000} defaultValue={initial.plant} /></label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" className={styles.primary}>Save estimate</Button>
    </form>
  </section>;
}
