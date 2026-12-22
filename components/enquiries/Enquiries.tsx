'use client';

import { EstimatePanel } from './EstimatePanel';
import { EnquirySettings } from './EnquirySettings';
import { siteMapUrl } from '@/lib/enquiries';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PanelLoader } from '@/components/ui/panel-loader';
import Fieldwork from '@/components/workbooks/Fieldwork';
import { requestWorkbookNavigation } from '@/components/workbooks/useWorkbookLeaveGuard';
import { PanelAccess } from '@/components/scheduling-panels/PanelAccess';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { useAuth } from '@/lib/hooks/useAuth';
import { notifySchedulingPanelSaved } from '@/lib/client/scheduling-panel-events';
import { formatScheduleVisitTime, getScheduleVisitDate, getSchedulingWeek } from '@/lib/utils/scheduling';
import { active, closed, missingSurveys, queueFilters, type Card, type Details, type Enquiry, type QueueFilter } from '@/lib/enquiries';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { isConflict, read, useEnquiryScope, write, type Save } from './client';
import { control, IntakeForm } from './IntakeForm';
import { SurveyReport, SurveySummary } from './SurveySummary';
import { Handover, QuoteOverviewLink, SurveyChecks } from './Handover';

const display = (day: string) => day.split('-').reverse().join('/');
const box = 'min-w-0 space-y-3 rounded-lg border border-slate-700 bg-slate-900 p-4';
type Listing = { manager: boolean; cards: Card[]; more: boolean };
type View = 'list' | 'detail' | 'new' | 'book' | 'edit' | 'estimate';

export default function Enquiries({ panel = false }: { panel?: boolean }) {
  const scope = useEnquiryScope();
  return <EnquiryWorkspace key={scope} scope={scope} panel={panel} />;
}

function EnquiryWorkspace({ panel, scope }: { panel: boolean; scope: string }) {
  const { user, isAdmin, isManager } = useAuth();
  const params = useSearchParams();
  const initial = panel ? '' : params.get('id') || '';
  const quote = panel ? '' : params.get('quote') || '';
  const [id, setId] = useState(initial);
  const [view, setView] = useState<View>(initial ? 'detail' : 'list');
  const [runId, setRunId] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<QueueFilter>('All');
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);
  const heading = useRef<HTMLDivElement>(null);
  const retry = useRef<{ key: string; request: string; file?: File } | null>(null);
  const pending = useRef(false);
  const client = useQueryClient();
  const userId = user?.id ?? '';
  const list = useQuery({
    queryKey: ['enquiries', scope, q, filter, offset, quote, generation, view === 'list'],
    queryFn: () => read<Listing>(new URLSearchParams({ q, filter, offset: String(offset), ...(quote ? { quote } : {}) }).toString()),
    enabled: !!userId && view === 'list', gcTime: 0, retry: false,
  });
  const detail = useQuery({
    queryKey: ['enquiry', scope, id, runId, generation],
    queryFn: () => read<Details>(new URLSearchParams({ id, ...(runId ? { run: runId } : {}) }).toString()),
    enabled: !!userId && !!id && view !== 'list' && view !== 'new',
    gcTime: 0, retry: false, refetchOnWindowFocus: !runId && view === 'detail', refetchOnReconnect: false,
  });
  const data = detail.data;
  const item = data?.item;
  function refreshHandover() {
    void client.invalidateQueries({ queryKey: ['quote-enquiry'] });
    void client.invalidateQueries({ queryKey: ['enquiries'] });
    notifySchedulingPanelSaved();
    setGeneration(v => v + 1);
  }
  function show(next: View, target = id, run = '') {
    setError(''); setNotice(''); setView(next); setId(target); setRunId(run);
    if (!panel) {
      const url = new URL(window.location.href);
      if (next === 'list' || next === 'new') url.searchParams.delete('id');
      else url.searchParams.set('id', target);
      window.history.replaceState(null, '', url);
    }
  }
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'nearest' });
  }, [view, runId]);
  const save: Save = async (input, file) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const token = view === 'new' ? '' : item?.token ?? '';
      const key = JSON.stringify({ id, token, input });
      if (retry.current?.key !== key || file !== retry.current.file)
        retry.current = { key, file, request: crypto.randomUUID() };
      await write(JSON.stringify({ id, token, input, request: retry.current.request }), file);
      retry.current = null;
      if (['book','complete','cancel'].includes(input.action)) {
        notifySchedulingPanelSaved();
        const days = [item?.starts_at && getScheduleVisitDate(item.starts_at), input.action === 'book' && input.date];
        for (const day of days) if (day) {
          const week = getSchedulingWeek(day).start;
          void client.invalidateQueries({ queryKey: ['my-schedule', userId, week] });
          if (!panel) void client.invalidateQueries({ queryKey: ['scheduling-board', week], exact: true });
        }
      }
      if (input.action === 'complete' && !data?.manager) {
        show('list', ''); setFilter('All'); setOffset(0);
        setNotice(`${item?.reference} complete. The office can now prepare a quote. Find submitted surveys under Completed.`);
      } else if (input.action === 'survey' && !input.submit) {
        await detail.refetch({ throwOnError: true });
        return;
      } else {
        show('detail');
        if (input.action === 'estimate') setNotice('Internal estimate saved.');
        if (input.action === 'survey') setNotice('Survey submitted. Check all required surveys before choosing Complete enquiry.');
        if (input.action === 'open') {
          const fresh = await detail.refetch({ throwOnError: true });
          setRunId(fresh.data?.item.surveys.find(s => s.template === input.template)?.id ?? '');
          return;
        }
      }
      if (input.action === 'link' || input.action === 'unlink') refreshHandover();
      else setGeneration(v => v + 1);
    } catch (e) {
      if (input.action === 'survey') throw e;
      if ((input.action === 'link' || input.action === 'unlink') && isConflict(e)) {
        retry.current = null;
        setGeneration(v => v + 1);
      }
      const message = e instanceof Error ? e.message : 'Could not save. Please retry.';
      setError(message);
      // Leave the sticky Save controls reachable for an immediate retry on phones.
      toast.error(message, { position: 'top-center', id: 'enquiry-save-error' });
    } finally { pending.current = false; setBusy(false); }
  };
  const back = () => show(view === 'new' ? 'list' : 'detail', view === 'new' ? '' : id);
  const current = view === 'list' ? list : detail;
  const run = data?.run;
  const surveySave = (submit: boolean) => async (patch: Partial<WorkbookRun>) => {
    if (!run) throw new Error('Reopen this survey.');
    await save({ action: 'survey', run: run.id, revision: run.revision, submit, answers: patch.answers ?? {} });
  };
  return <div className="space-y-4 break-words text-slate-100" ref={heading} tabIndex={-1}>
    {error && <p role="alert" className="text-red-300">{error}</p>}
    {busy && !run && <p role="status">Saving…</p>}
    {notice && !run && <div role="status" className="rounded-md border border-emerald-600 p-3">{notice}
      <button type="button" className="ml-3 underline" onClick={() => setNotice('')}>Dismiss</button></div>}
    {view === 'list' && isAdmin && !quote && !panel && <EnquirySettings key={scope} userId={scope} />}
    {view === 'list' && <div className="flex flex-wrap items-center gap-2">
      <Input className="min-w-40 flex-1" type="search" aria-label="Search enquiries" value={q}
        placeholder="Reference, customer, site, contact or status" onChange={e => { setQ(e.target.value); setOffset(0); }} />
      {list.data && !list.data.manager && <Button className={styles.outline} onClick={() => {
        setFilter(filter === 'Completed' ? 'All' : 'Completed'); setOffset(0);
      }}>{filter === 'Completed' ? 'Show active enquiries' : 'Completed'}</Button>}
      {(list.data?.manager ?? (isAdmin || isManager)) && !quote && <label className="flex items-center gap-2">Queue
        <select className={control} value={filter} onChange={e => { setFilter(e.target.value as QueueFilter); setOffset(0); }}>
          {queueFilters.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>}
      {(q || filter !== 'All') && <Button className={styles.ghost} onClick={() => { setQ(''); setFilter('All'); setOffset(0); }}>Clear</Button>}
      {list.data?.manager && !quote && <Button className={styles.primary} onClick={() => show('new', crypto.randomUUID())}>New enquiry</Button>}
      {quote && <a className="underline" href="/enquiries">All enquiries</a>}
    </div>}
    {view !== 'new' && current.error ? <div role="alert">{current.error.message}
      <Button className={styles.outline} onClick={() => current.refetch()}>Retry</Button>
      {view !== 'list' && <Button className={styles.ghost} onClick={() => show('list', '')}>All enquiries</Button>}
    </div> : view === 'list' ? !list.data ? <PanelLoader message="Loading enquiries…" /> : <>
      {!list.data.cards.length && <p role="status">{offset ? 'No more enquiries. Go back to the previous page.' :
        filter === 'Completed' && !q ? 'No completed enquiries yet.' : filter === 'Awaiting quote' && !q ? 'No enquiries awaiting a quote.' :
        q || filter !== 'All' || quote ? 'No matching enquiries.' :
        list.data.manager ? 'No enquiries yet. Select New enquiry to record a request.' : 'No active enquiries assigned to you.'}</p>}
      {list.data.cards.map(card => <article key={card.id} className={`${box} hover:border-emerald-300`}>
        <button className="block w-full text-left focus-visible:ring-2" onClick={() => show('detail', card.id)}>
          <span className="flex flex-wrap items-center gap-2"><strong>{card.reference}</strong>
            <span className="rounded border border-slate-500 px-2 text-sm">{card.status}</span>{display(card.received)}</span>
          <span className="block">{card.customer} · {card.site}</span>
          <span className="block text-sm text-slate-300">{card.contact} · {card.owners.join(', ') || 'Unassigned'}</span>
          <span className="line-clamp-2">{card.request}</span>
        </button>
        {list.data.manager && card.status === 'Complete' && <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded border border-slate-500 px-2">{card.linked ? 'Quoted' : 'Awaiting quote'}</span>
          {card.quote && <QuoteOverviewLink quote={card.quote} />}
        </div>}
      </article>)}
      {!!offset && <Button className={styles.outline} onClick={() => setOffset(offset - 30)}>Previous</Button>}
      {list.data.more && <Button className={styles.outline} onClick={() => setOffset(offset + 30)}>Next</Button>}
    </> : view === 'estimate' && item ? <fieldset disabled={busy} className="space-y-4">
      <h2 className="font-semibold">{item.reference} · {item.customer} · {item.site}</h2>
      <Button className={styles.outline} onClick={back}>Cancel</Button>
      {item.estimate !== undefined && active(item.status) ?
        <EstimatePanel value={item.estimate} save={save} /> : <p role="alert">Estimate unavailable. Return to the enquiry.</p>}
    </fieldset> : view === 'new' || (view !== 'detail' && item) ?
      <IntakeForm user={scope} item={view === 'new' ? undefined : item} save={save} book={view === 'book'} back={back} busy={busy} />
      : !data || !item ? <PanelLoader message="Opening enquiry…" /> : run ? <>
        <Button className={styles.outline} disabled={busy} onClick={() => requestWorkbookNavigation(back)}>Back to {item.reference}</Button>
        <h2 className="text-lg font-semibold">{run.template.name}{data.readOnly && ' · Read only'}</h2>
        <p className="text-sm">{item.reference} · {item.customer} · {item.site} · {item.address}</p>
        {item.intake.additionalInformation && <p className="whitespace-pre-wrap">Additional information: {item.intake.additionalInformation}</p>}
        {data.readOnly ? <SurveyReport run={run} /> : <Fieldwork run={run} readOnly={data.readOnly} canSetJobResult={false}
          onSave={surveySave(false)} onAdvance={surveySave(true)} onStop={surveySave(false)} />}
      </> : <fieldset disabled={busy} className="min-w-0 space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button className={styles.outline} onClick={() => show('list', '')}>Back to enquiries</Button>
          <Button className={styles.ghost} onClick={() => { setError(''); void detail.refetch(); }}>Refresh</Button>
          {data.manager && !closed(item.status) && <Button className={styles.outline} onClick={() => show('edit')}>Edit enquiry</Button>}
        </div>
        <Summary item={item} manager={data.manager} />
        {item.estimate && <EstimatePanel key={item.token} value={item.estimate} />}
        {item.estimate !== undefined && active(item.status) && <Button className={styles.outline}
          onClick={() => show('estimate')}>{item.estimate ? 'Edit internal estimate' : 'Add internal estimate'}</Button>}
        {data.manager && item.review?.checks.length ? <aside className="rounded-lg border border-amber-500 p-3">
          <h3 className="font-semibold">Outstanding survey checks</h3>
          <SurveyChecks checks={item.review.checks} />
          {item.review.reviewer ? <p>Reviewed for quotation by {item.review.reviewer.name} on {new Date(item.review.reviewer.date).toLocaleDateString('en-GB')}. Site checks remain outstanding.</p>
            : <p>Office review required before sending or marking a linked quote as sent.</p>}
        </aside> : null}
        {data.manager && <SurveySummary item={item} />}
        {data.manager && active(item.status) && <Button className={styles.outline} onClick={() => show('book')}>
          {item.job_id ? 'Rebook' : 'Book'} quoting visit</Button>}
        <div className={box}>
          <h3 className="font-semibold">Private attachments</h3>
          {item.files.map(file => <a key={file.id} download className="block py-2 underline" href={`/api/enquiries?id=${item.id}&file=${file.id}`}>{file.name}</a>)}
          {active(item.status) && <AttachmentForm key={item.id + ':' + item.files.length} save={save} />}
        </div>
        <div className={box}>
          <h3 className="font-semibold">Survey workbooks</h3>
          {item.surveys.map(s => <button key={s.id} onClick={() => show('detail', id, s.id)}
            className={`${styles.outline} block min-h-11 w-full rounded-md p-3 text-left`}>
            {s.name} · v{s.version} {item.required.includes(s.template) && ' · Required'} · {s.submitted ? 'Submitted' : 'Not submitted'}
          </button>)}
          {active(item.status) && data.templates.filter(t => !item.surveys.some(s => s.template === t.id)).map(t =>
            <button key={t.id} className={`${styles.outline} block min-h-11 w-full rounded-md p-3 text-left`}
              onClick={() => save({ action: 'open', template: t.id })}>Start {t.name}</button>)}
        </div>
        {!closed(item.status) && <Actions item={item} manager={data.manager} save={save} />}
        {data.manager && item.status === 'Complete' && <PanelAccess module="quotes">
          <Handover key={item.token} item={item} save={save} refresh={refreshHandover} />
        </PanelAccess>}
      </fieldset>}
  </div>;
}

function AttachmentForm({ save }: { save: Save }) {
  const [file, setFile] = useState<File>();
  const invalid = file && (!file.size || file.size > 4_000_000);
  return <form className="flex flex-wrap items-end gap-2" onSubmit={e => {
    e.preventDefault();
    if (file && !invalid) void save({ action: 'file', name: file.name }, file);
  }}>
    <label>Private file (optional, up to 4 MB)
      <Input type="file" name="file" className="min-w-48 flex-1" onChange={e => setFile(e.target.files?.[0])} />
    </label>
    <Button type="submit" className={styles.outline} disabled={!file || invalid}>Attach file</Button>
    {invalid && <p role="alert">Choose a non-empty file up to 4 MB.</p>}
  </form>;
}

function Summary({ item, manager }: { item: Enquiry; manager: boolean }) {
  const i = item.intake;
  const map = siteMapUrl(item.address, i.mapPin);
  return <section className={box}>
    <h2 className="text-lg font-semibold">{item.reference} · {item.status}</h2>
    <p>{item.customer} · {item.site}<br />{item.address}</p>
    {i.typeName && <p>Enquiry type · {i.typeName}</p>}
    {map && <details>
      <summary className="cursor-pointer underline">Site map</summary>
      <p className="text-sm">Opening OpenStreetMap shares the {i.mapPin ? 'pin coordinates' : 'site address'} with it.</p>
      <a href={map} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">
        {i.mapPin ? 'Open site pin in OpenStreetMap' : 'Find address on OpenStreetMap'}
      </a>
    </details>}
    <p>{i.contact} · {display(i.received)}<br />{manager && <>{i.channel} · Referral: {i.referral} · </>}Expected: {i.expected ? display(i.expected) : 'Not set'}</p>
    <p className="whitespace-pre-wrap">{i.request}</p>
    {i.additionalInformation && <p className="whitespace-pre-wrap">Additional information: {i.additionalInformation}</p>}
    {manager && i.notes && <p className="whitespace-pre-wrap text-slate-300">Notes (office only): {i.notes}</p>}
    {manager && i.notes && !i.additionalInformation && !closed(item.status) && <p className="text-sm text-amber-200">Use Additional information for access instructions that staff need on site.</p>}
    <p>Assigned to: {item.owners.join(', ') || 'Unassigned'}</p>
    {item.completed_at && <p>Completed by {item.completed_by_name || 'Unknown user'} · {display(getScheduleVisitDate(item.completed_at))} · {formatScheduleVisitTime(item.completed_at)}</p>}
    {item.starts_at && item.ends_at && <p>Quoting visit · {display(getScheduleVisitDate(item.starts_at))} · {formatScheduleVisitTime(item.starts_at)}–{formatScheduleVisitTime(item.ends_at)}</p>}
  </section>;
}

function Actions({ item, manager, save }: { item: Enquiry; manager: boolean; save: Save }) {
  const [confirm, setConfirm] = useState<'complete' | 'cancel'>();
  const missing = missingSurveys(item.required, item.surveys);
  if (confirm) return <div className={box}>
    <p>{confirm === 'complete' ? 'Complete this enquiry and hand it to the office for quotation? You cannot add further information afterwards.' : 'Cancel this enquiry and release its booking?'}</p>
    <Button className={styles.outline} onClick={() => setConfirm(undefined)}>Go back</Button>
    <Button className={confirm === 'complete' ? styles.primary : styles.danger} onClick={() => save({ action: confirm })}>Confirm {confirm === 'complete' ? 'completion' : 'cancellation'}</Button>
  </div>;
  return <div className="flex flex-wrap items-center gap-2">
    {active(item.status) && <>
      {item.status !== 'In progress' && <Button className={styles.outline} onClick={() => save({ action: 'start' })}>Start work</Button>}
      <Button className={styles.primary} disabled={!!missing.length} onClick={() => setConfirm('complete')}>Complete enquiry</Button>
      {!!missing.length && <span>Submit {missing.length === 1 ? 'the required survey' : `${missing.length} required surveys`} first.</span>}
    </>}
    {manager && <>
      <Button className={styles.outline} onClick={() => save({ action: item.status === 'On hold' ? 'resume' : 'hold' })}>{item.status === 'On hold' ? 'Resume' : 'Put on hold'}</Button>
      <Button className={styles.danger} onClick={() => setConfirm('cancel')}>Cancel enquiry</Button>
    </>}
  </div>;
}
