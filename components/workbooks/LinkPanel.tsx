'use client';
import { useState } from 'react';
import { QuoteRamsActionPanel } from '@/app/(dashboard)/quotes/components/QuoteRamsActionPanel';
import { schedulingControlStyles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { Button } from '@/components/ui/button';
import { command } from './Library';
import type { WorkbookRun, SiteChoice, VisitChoice } from '@/lib/workbooks/model';

export interface Person {
  id: string;
  name: string;
}
export const box =
  'min-h-11 w-full min-w-0 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white';
export function LinkPanel({
  run,
  site,
  visits,
  people,
  userId,
  mutate,
}: {
  run: WorkbookRun;
  site?: SiteChoice & { email: string };
  visits: VisitChoice[];
  people: Person[];
  userId: string;
  mutate: (b: Record<string, unknown>) => Promise<void>;
}) {
  const [mode, setMode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [date, setDate] = useState('');
  const [lead, setLead] = useState(run.assignedTo || userId);
  const [review, setReview] = useState(run.reviewRequired === true);
  const [visit, setVisit] = useState(run.visitId || '');
  const initialRows = (run.answers['work-items'] || []).map((r) => ({
    selected: true,
    description: [r['item-description'], r['item-details']].filter(Boolean).join(' — '),
    unit_rate: Number(r['item-cost'] || 0),
  }));
  const [lines, setLines] = useState(
    initialRows.length ? initialRows : [{ selected: true, description: run.title, unit_rate: 0 }]
  );
  const matching = visits.filter((v) => v.quote_id === run.quoteId && v.site_id === run.siteId);
  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await work();
      setMode('');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/60 p-4">
      <h3 className="font-semibold">Quote and visit</h3>
      <div className="flex flex-wrap items-center gap-2">
        {run.quoteId ? (
          <a
            href={'/quotes/overview/' + encodeURIComponent(run.quoteRef)}
            className="text-brand-yellow underline"
          >
            {run.quoteRef}
          </a>
        ) : (
          <Button variant="outline" onClick={() => setMode(mode === 'quote' ? '' : 'quote')}>
            Review for quote
          </Button>
        )}
        {run.quoteId && !run.quoteMapped && (
          <Button variant="outline" onClick={() => setMode(mode === 'quote' ? '' : 'quote')}>
            Review survey items for draft
          </Button>
        )}
        {run.quoteId && !['complete', 'stopped'].includes(run.stage) && (
          <Button variant="outline" onClick={() => setMode(mode === 'visit' ? '' : 'visit')}>
            {run.visitId ? 'Manage visit pack' : 'Assign visit pack'}
          </Button>
        )}
        {run.visitDate && (
          <span>
            {run.visitDate} · {people.find((p) => p.id === run.assignedTo)?.name || 'Assigned'}
          </span>
        )}
      </div>
      {mode === 'quote' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void perform(async () => {
              const items = lines
                .filter((l) => l.selected && l.description.trim())
                .map((l, i) => ({
                  description: l.description,
                  unit_rate: l.unit_rate,
                  quantity: 1,
                  unit: 'item',
                  sort_order: i,
                }));
              if (!items.length) throw new Error('Select at least one quote line.');
              if (run.quoteId) {
                await mutate({ action: 'map', lines: items });
                return;
              }
              const scope = items.map((l) => l.description).join('\n');
              await command('/api/quotes', {
                request_id: run.id,
                customer_id: run.customerId,
                customer_site_id: run.siteId,
                manager_profile_id: userId,
                attention_name: site?.contact,
                attention_email: site?.email,
                quote_date: run.createdAt.slice(0, 10),
                validity_days: 30,
                subject_line: run.title,
                project_description: run.title,
                scope,
                site_address: run.address,
                pricing_mode: 'itemized',
                status: 'draft',
                line_items: items,
                ...(date ? { start_date: date } : {}),
              });
              await mutate({ action: 'quote' });
            });
          }}
        >
          <p className="text-sm text-slate-300">
            Select and edit the survey items to include in the draft quote.
          </p>
          {lines.map((l, i) => (
            <div key={i} className="grid items-end gap-2 sm:grid-cols-[auto_1fr_8rem]">
              <label className="p-2">
                <input
                  type="checkbox"
                  checked={l.selected}
                  aria-label={'Include item ' + (i + 1)}
                  onChange={(e) =>
                    setLines(
                      lines.map((v, j) => (j === i ? { ...v, selected: e.target.checked } : v))
                    )
                  }
                />
              </label>
              <label>
                Description
                <input
                  className={box}
                  value={l.description}
                  onChange={(e) =>
                    setLines(
                      lines.map((v, j) => (j === i ? { ...v, description: e.target.value } : v))
                    )
                  }
                />
              </label>
              <label>
                Rate (£)
                <input
                  className={box}
                  type="number"
                  min="0"
                  step="0.01"
                  value={l.unit_rate}
                  onChange={(e) =>
                    setLines(
                      lines.map((v, j) =>
                        j === i ? { ...v, unit_rate: Number(e.target.value) } : v
                      )
                    )
                  }
                />
              </label>
            </div>
          ))}
          {!run.quoteId && (
            <label className="block max-w-xs">
              Book first visit on (optional)
              <input
                className={box}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          )}
          <Button className={schedulingControlStyles.primary} disabled={busy}>
            {run.quoteId ? 'Add reviewed items to draft' : 'Create draft quote'}
          </Button>
        </form>
      )}
      {mode === 'visit' && (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void perform(() =>
              mutate({
                action: 'assign',
                visitId: visit || matching[0]?.id,
                assignedTo: lead,
                reviewRequired: review,
              })
            );
          }}
        >
          <label>
            Booked visit
            <select
              aria-label="Booked visit"
              className={box}
              value={visit || matching[0]?.id || ''}
              onChange={(e) => setVisit(e.target.value)}
            >
              {matching.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.date} · {v.reference}
                </option>
              ))}
            </select>
          </label>
          <label>
            Visit lead
            <select
              aria-label="Visit lead"
              className={box}
              value={lead}
              onChange={(e) => setLead(e.target.value)}
            >
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-h-10 items-center gap-2">
            <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
            Manager review before completing assessment
          </label>
          {matching.length ? (
            <Button className={schedulingControlStyles.primary} disabled={busy}>
              Assign pack
            </Button>
          ) : (
            <p>Book a visit on this quote in FFTS Scheduling, then refresh.</p>
          )}
        </form>
      )}
      {run.quoteId && (
        <details>
          <summary className="cursor-pointer py-2">RAMS documents and requests</summary>
          <QuoteRamsActionPanel quoteId={run.quoteId} quote={run.quoteState} />
        </details>
      )}
      {run.stage === 'assessment' && run.reviewRequired && (
        <div>
          {run.review ? (
            'Assessment reviewed'
          ) : (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void perform(() => mutate({ action: 'review' }))}
            >
              Review saved assessment
            </Button>
          )}
        </div>
      )}
      {message && (
        <p role="alert" className="text-amber-300">
          {message}
        </p>
      )}
    </section>
  );
}
