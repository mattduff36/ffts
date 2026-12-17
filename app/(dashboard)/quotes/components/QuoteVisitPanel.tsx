'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toScheduleLondonDateTimeIso } from '@/lib/utils/scheduling';
import { formatQuoteVisit, type QuoteSchedulingState } from '../overview-types';
import { schedulingControlStyles } from '../../scheduling/components/scheduling-control-styles';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';

interface Props {
  quoteId: string;
  updatedAt: string;
  onRecover?: () => Promise<boolean>;
  onChanged: () => void;
}

export function QuoteVisitPanel({ quoteId, updatedAt, onRecover, onChanged }: Props) {
  const [state, setState] = useState<QuoteSchedulingState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'flag' | 'book' | null>(null);
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('08:00');
  const [minutes, setMinutes] = useState('180');
  const [refresh, setRefresh] = useState(0);
  const stageLabel = useRef<HTMLSpanElement>(null);
  const duration = Number(state?.returned_minutes ?? minutes);

  function closeEditor() {
    setMode(null);
    stageLabel.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch(`/api/quotes/${quoteId}/scheduling`, { signal: controller.signal, cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Unable to load job visits.');
        if (!controller.signal.aborted) { setState(data.scheduling); setError(''); }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Unable to load job visits.');
      }
    }
    void load();
    return () => controller.abort();
  }, [quoteId, updatedAt, refresh]);

  async function change(action: 'flag' | 'clear' | 'book') {
    if (!state || busy) return;
    trackSiteUsageAction(action === 'flag' ? 'quote_revisit_flag'
      : action === 'clear' ? 'quote_revisit_clear' : 'quote_revisit_book');
    setBusy(true);
    setError('');
    try {
      const start = action === 'book' ? toScheduleLondonDateTimeIso(date, time) : undefined;
      const end = start ? new Date(Date.parse(start) + Number(state.returned_minutes ?? minutes) * 60000).toISOString() : undefined;
      const res = await fetch(`/api/quotes/${quoteId}/scheduling`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, requestId: state.revisit_id, reason, start, end }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to update the revisit.');
      setState(data.scheduling);
      closeEditor();
      setReason('');
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update the revisit.');
    } finally { setBusy(false); }
  }

  if (!state && !error) return null;
  return (
    <section className="space-y-3 rounded-lg border border-slate-700 bg-slate-950/60 p-4" aria-label="Job visits" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold"><CalendarClock className="h-4 w-4" /> Job visits</h4>
        {state && <span ref={stageLabel} tabIndex={-1} role="status" className="rounded-sm text-sm font-medium text-slate-200 focus-visible:outline">{state.stage}{state.visit_at && ` · ${formatQuoteVisit(state.visit_at)}`}</span>}
      </div>
      {state?.reason && <p className="break-words text-sm text-slate-300">{state.reason}</p>}
      {error && <div role="alert" className="text-sm text-rose-300">{error} <button type="button" className="underline" onClick={() => setRefresh(value => value + 1)}>Refresh</button></div>}
      {state && !mode && <div className="flex flex-wrap gap-2">
        {onRecover && state.can_recover && <Button type="button" variant="outline" disabled={busy} onClick={async () => {
          setBusy(true);
          try { if (await onRecover()) setRefresh(value => value + 1); } finally { setBusy(false); }
        }}>Book on board</Button>}
        {state.stage !== 'Revisit required' && <Button type="button" variant="outline" disabled={busy} onClick={() => setMode('flag')}>Mark revisit required</Button>}
        {state.stage === 'Revisit required' && <>
          <Button type="button" variant="outline" disabled={busy || !state.first_visit_at} onClick={() => setMode('book')}>Book revisit</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void change('clear')}>Clear requirement</Button>
          {!state.first_visit_at && <p className="w-full text-sm text-slate-400">Book the first visit before scheduling the return.</p>}
        </>}
      </div>}
      {mode && <div className="space-y-3">
        {mode === 'flag' ? <div className="space-y-1">
          <Label htmlFor="quote-revisit-reason">Reason for return (optional)</Label>
          <Input id="quote-revisit-reason" autoFocus value={reason} maxLength={1000} onChange={e => setReason(e.target.value)} />
        </div> : <div className="grid gap-3 sm:grid-cols-3">
          <div><Label htmlFor="quote-revisit-date">Visit date</Label><Input id="quote-revisit-date" type="date" autoFocus value={date} onChange={e => setDate(e.target.value)} /></div>
          <div><Label htmlFor="quote-revisit-time">Start time (UK)</Label><Input id="quote-revisit-time" type="time" value={time} onChange={e => setTime(e.target.value)} /></div>
          <div><Label htmlFor="quote-revisit-length">Duration (minutes)</Label><Input id="quote-revisit-length" type="number" min={30} max={1440} value={state?.returned_minutes ?? minutes} disabled={Boolean(state?.returned_minutes)} onChange={e => setMinutes(e.target.value)} /></div>
        </div>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={closeEditor}>Cancel</Button>
          <Button type="button" className={schedulingControlStyles.primary} disabled={busy || (mode === 'book' && (!date || !time || !Number.isInteger(duration) || duration < 30 || duration > 1440))}
            onClick={() => void change(mode)}>{busy ? 'Saving…' : mode === 'flag' ? 'Save revisit requirement' : 'Confirm revisit'}</Button>
        </div>
      </div>}
    </section>
  );
}
