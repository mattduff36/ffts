'use client';

import { PanelLoader } from '@/components/ui/panel-loader';
import { useContext, useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { CustomersPanel } from './CustomersPanel';
import { QuotesPanel } from './QuotesPanel';
import { PanelAccess } from './PanelAccess';
import { SchedulingNavPanel } from './SchedulingNavPanel';
import { usePanelList } from './panel-data';
import { matchesWorkspace, matchesCustomer } from './workspace-search';
import type { ScheduleJob } from '@/types/scheduling';
import type { Customer } from '@/app/(dashboard)/customers/types';
import type { Quote } from '@/app/(dashboard)/quotes/types';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { PilotAvailable } from '@/components/workbooks/PilotLink';
import { requestWorkbookNavigation } from '@/components/workbooks/useWorkbookLeaveGuard';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';

const Workspace = dynamic(() => import('@/components/workbooks/Workspace').then((m) => m.Workspace), {
  loading: () => <PanelLoader message="Opening workbook…" />,
});
type Context = { run?: string; site?: string; quote?: string; create?: boolean };
type Screen =
  | { type: 'customer'; id?: string; create?: boolean }
  | { type: 'quote'; id?: string; customer?: string; create?: boolean }
  | { type: 'workbook'; context: Context };
type Run = Pick<
  WorkbookRun,
  | 'id'
  | 'title'
  | 'quoteRef'
  | 'quoteId'
  | 'site'
  | 'customer'
  | 'customerId'
  | 'siteId'
  | 'visitDate'
  | 'stage'
  | 'address'
>;
type Props = {
  userId: string;
  jobs: ScheduleJob[];
  initialJob?: ScheduleJob;
  initialRun?: string;
  canCustomers: boolean;
  canQuotes: boolean;
  date: string;
  bookable: string[];
  onDate: (date: string) => void;
  onBook: (id: string) => void;
  onVisit: (job: ScheduleJob) => void;
  onEdit: (job: ScheduleJob) => void;
  onAdd: () => void;
  onClose: () => void;
  returnFocus: () => void;
  query: string;
  onQuery: (q: string) => void;
};
const card = 'rounded-lg border border-slate-700 bg-slate-800/40 p-3 break-words space-y-2';
const action = styles.outline + ' min-h-11';
function Feedback({
  list,
  count,
}: {
  list: { loading: boolean; error: Error | null; refresh: () => Promise<void> };
  count: number;
}) {
  if (list.error)
    return (
      <div role="alert">
        {list.error.message}{' '}
        <Button variant="outline" onClick={() => void list.refresh()}>
          Retry
        </Button>
      </div>
    );
  if (list.loading) return <PanelLoader message="Searching…" />;
  return count === 0 ? <p className="text-sm text-slate-300">No matches.</p> : null;
}
type HistoryJob = Pick<
  ScheduleJob,
  | 'id'
  | 'title'
  | 'job_reference'
  | 'start_date'
  | 'site_address'
  | 'status'
  | 'quote_id'
  | 'customer_id'
  | 'customer_site_id'
>;
function JobHistory({
  query,
  customerId,
  jobs,
  onDate,
}: {
  query: string;
  customerId?: string;
  jobs: ScheduleJob[];
  onDate: (date: string) => void;
}) {
  const [history, setHistory] = useState<HistoryJob[]>([]),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/scheduling/workspace/jobs', { cache: 'no-store', signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const payload = await r.json();
        if (!controller.signal.aborted) setHistory(payload.jobs);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  if (failed) return <p role="alert">Job history unavailable. Reopen the panel to retry.</p>;
  const results = history.filter((j) =>
    customerId
      ? j.customer_id === customerId
      : !jobs.some((other) => other.id === j.id) &&
        matchesWorkspace(query, j.job_reference, j.title, j.site_address),
  );
  if (!results.length) return null;
  return (
    <div className="space-y-1">
      <h4 className="font-semibold">{customerId ? 'Customer jobs' : 'Other dates'}</h4>
      {results.map((j) => (
        <button
          className="block w-full rounded border border-slate-700 p-2 text-left text-sm hover:border-brand-yellow"
          key={j.id}
          onClick={() => onDate(j.start_date)}
        >
          {j.job_reference} · {j.title}
          <span className="block text-slate-300">
            {j.start_date.split('-').reverse().join('/')} · {j.status.replaceAll('_', ' ')}
          </span>
        </button>
      ))}
    </div>
  );
}
function Customers({
  query,
  open,
  job,
  available,
}: {
  query: string;
  open: (s: Screen) => void;
  job?: ScheduleJob;
  available: boolean;
}) {
  const list = usePanelList<Customer>('/api/customers', 'customers');
  const matches = list.items.filter((c) =>
    job
      ? c.id === job.customer_id || c.sites?.some((s) => s.id === job.customer_site_id)
      : matchesCustomer(query, c),
  );
  return (
    <>
      <Button className={action} onClick={() => open({ type: 'customer', create: true })}>
        Add customer
      </Button>
      <Feedback list={list} count={matches.length} />
      {matches.map((c) => (
        <article key={c.id} className={card}>
          <button
            className="min-h-11 text-left font-semibold text-brand-yellow hover:underline"
            onClick={() => {
              trackSiteUsageAction('customer_open');
              open({ type: 'customer', id: c.id });
            }}
          >
            {c.company_name}
          </button>
          <p className="text-sm">
            {[c.contact_name, c.postcode].filter(Boolean).join(' · ')}{' '}
            {c.contact_phone && (
              <a className="text-brand-yellow" href={'tel:' + c.contact_phone}>
                {c.contact_phone}
              </a>
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className={action} onClick={() => open({ type: 'customer', id: c.id })}>
              Contacts & sites
            </Button>
            <Button
              className={action}
              onClick={() => open({ type: 'quote', customer: c.id, create: true })}
            >
              New quote
            </Button>
          </div>
          {c.sites
            ?.filter((s) => s.is_active)
            .map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700 pt-2 text-sm"
              >
                <span>{[s.site_name, s.address_line_1, s.postcode].filter(Boolean).join(' · ')}</span>
                {available && (
                  <Button
                    className={action}
                    onClick={() => open({ type: 'workbook', context: { site: s.id, create: true } })}
                  >
                    Start survey
                  </Button>
                )}
              </div>
            ))}
        </article>
      ))}
    </>
  );
}

function Quotes({
  query,
  open,
  job,
  available,
  bookable,
  onBook,
  date,
}: { query: string; open: (s: Screen) => void; job?: ScheduleJob; available: boolean } & Pick<
  Props,
  'bookable' | 'onBook' | 'date'
>) {
  const list = usePanelList<Quote>('/api/quotes?include_summary=false', 'quotes');
  const matches = list.items.filter((q) =>
    job
      ? q.id === job.quote_id
      : matchesWorkspace(
          query,
          q.quote_reference,
          q.base_quote_reference,
          q.site_address,
          q.subject_line,
          q.project_description,
          q.customer?.company_name,
          q.customer_site?.site_name,
        ),
  );
  return (
    <>
      <Button className={action} onClick={() => open({ type: 'quote', create: true })}>
        New quote
      </Button>
      <Feedback list={list} count={matches.length} />
      {matches.map((q) => (
        <article className={card} key={q.id}>
          <button
            className="min-h-11 text-left font-semibold text-brand-yellow hover:underline"
            onClick={() => {
              trackSiteUsageAction('quote_open');
              open({ type: 'quote', id: q.id });
            }}
          >
            {q.quote_reference} · {q.customer?.company_name}
          </button>
          <p>{q.subject_line || q.project_description}</p>
          <p className="text-sm text-slate-300">
            {q.site_address} · {q.status.replaceAll('_', ' ')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className={action} onClick={() => open({ type: 'quote', id: q.id })}>
              View quote
            </Button>
            {q.is_latest_version && q.status === 'draft' && q.commercial_status === 'open' && (
              <Button className={action} onClick={() => open({ type: 'quote', id: q.id, create: true })}>
                Edit draft
              </Button>
            )}
            {q.customer_id && (
              <Button className={action} onClick={() => open({ type: 'customer', id: q.customer_id })}>
                Customer & sites
              </Button>
            )}
            {available && q.customer_site_id && q.is_latest_version && (
              <Button
                className={action}
                onClick={() =>
                  open({
                    type: 'workbook',
                    context: { quote: q.id, site: q.customer_site_id!, create: true },
                  })
                }
              >
                Start survey
              </Button>
            )}
            {bookable.includes(q.id) && (
              <Button className={styles.primary + ' min-h-11'} onClick={() => onBook(q.id)}>
                Book {date.split('-').reverse().join('/')}
              </Button>
            )}
          </div>
        </article>
      ))}
    </>
  );
}

function Workbooks({
  query,
  job,
  open,
}: {
  query: string;
  job?: ScheduleJob;
  open: (s: Screen) => void;
}) {
  const [runs, setRuns] = useState<Run[] | null>(null),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/scheduling/workspace', { cache: 'no-store', signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!controller.signal.aborted) setRuns(data.runs);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [retry]);
  const matches = runs?.filter((r) =>
    job
      ? job.quote_id
        ? job.quote_id === r.quoteId
        : !!job.customer_site_id && job.customer_site_id === r.siteId
      : matchesWorkspace(query, r.title, r.site, r.customer, r.address, r.quoteRef, r.visitDate),
  );
  return (
    <>
      <Button
        className={action}
        onClick={() =>
          open({
            type: 'workbook',
            context: {
              create: true,
              quote: job?.quote_id || undefined,
              site: job?.customer_site_id || undefined,
            },
          })
        }
      >
        New workbook
      </Button>
      {error ? (
        <div role="alert">
          Could not load workbooks.{' '}
          <Button variant="outline" onClick={() => {setError(false);setRetry(retry + 1)}}>
            Retry
          </Button>
        </div>
      ) : !matches ? (
        <PanelLoader message="Loading workbooks…" />
      ) : !matches.length ? (
        <p>No matching workbooks.</p>
      ) : (
        matches.map((r) => (
          <button
            key={r.id}
            className={card + ' block w-full text-left hover:border-brand-yellow'}
            onClick={() => {
              trackSiteUsageAction('workbook_open');
              open({ type: 'workbook', context: { run: r.id } });
            }}
          >
            <span className="block font-semibold text-brand-yellow">{r.title}</span>
            <span className="block">{[r.quoteRef, r.customer, r.site].filter(Boolean).join(' · ')}</span>
            <span className="block text-sm text-slate-300">
              {r.stage.replaceAll('-', ' ')} {r.visitDate}
            </span>
          </button>
        ))
      )}
    </>
  );
}

export function BoardWorkspace(props: Props) {
  const {
    query,
    onQuery,
    initialJob: job,
    jobs,
    onClose,
    returnFocus,
    userId,
    canQuotes,
    canCustomers,
  } = props;
  const available = useContext(PilotAvailable);
  const [screen, open] = useState<Screen | null>(props.initialRun && available ? {type:'workbook',context:{run:props.initialRun}} : null);
  const [area, chooseArea] = useState('All');
  const areas = [
    'All',
    'Jobs',
    ...(available ? ['Workbooks'] : []),
    ...(canCustomers ? ['Customers'] : []),
    ...(canQuotes ? ['Quotes'] : []),
  ];
  const matches = jobs.filter((j) =>
    job
      ? j.id === job.id
      : matchesWorkspace(
          query,
          j.job_reference,
          j.title,
          j.customer_name,
          j.site_name,
          j.site_address,
          j.description,
        ),
  );
  const back = () => requestWorkbookNavigation(() => open(null));
  return (
    <SchedulingNavPanel
      title={job?.job_reference || 'Find on schedule'}
      onClose={() => requestWorkbookNavigation(onClose)}
      returnFocus={returnFocus}
    >
      {screen ? (
        <>
          <Button className={action + ' mb-3'} onClick={back}>
            Back to results
          </Button>
          {screen.type === 'workbook' ? (
            <Workspace context={screen.context} manager userId={userId} />
          ) : screen.type === 'customer' ? (
            <PanelAccess module="customers">
              <CustomersPanel
                initialId={screen.id}
                create={screen.create}
                renderJobs={(id) => (
                  <JobHistory customerId={id} jobs={jobs} query="" onDate={props.onDate} />
                )}
              />
            </PanelAccess>
          ) : (
            <PanelAccess module="quotes">
              <QuotesPanel initialId={screen.id} edit={screen.create} customerId={screen.customer} />
            </PanelAccess>
          )}
        </>
      ) : (
        <div className="space-y-5">
          {!job && (
            <div className="flex items-center gap-2">
              <Input
                autoFocus
                aria-label="Find across schedule"
                placeholder="Customer, phone, postcode, site, job, quote or workbook"
                value={query}
                onChange={(e) => {
                  trackSiteUsageAction('scheduling_search_jobs');
                  onQuery(e.target.value);
                }}
                className="min-h-11 border-slate-600 bg-slate-800"
              />
              {query && (
                <Button className={action} onClick={() => onQuery('')}>
                  Clear
                </Button>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter results">
            {areas.map((a) => (
              <Button
                className={(area === a ? styles.primary : styles.outline) + ' min-h-11'}
                key={a}
                aria-pressed={area === a}
                onClick={() => chooseArea(a)}
              >
                {a}
              </Button>
            ))}
          </div>
          <div className={'grid items-start gap-5 ' + (area === 'All' ? 'md:grid-cols-2' : '')}>
            <section
              hidden={area !== 'All' && area !== 'Jobs'}
              className={
                'min-w-0 space-y-2 ' + (area === 'All' ? 'max-h-[38dvh] overflow-y-auto pr-2' : '')
              }
            >
              <h3 className="font-semibold">Jobs on this board</h3>
              {canQuotes && canCustomers && (
                <Button className={action} onClick={props.onAdd}>
                  Quick add job
                </Button>
              )}
              {!matches.length && <p>No matching jobs on this board.</p>}
              {matches.map((j) => (
                <article key={j.id} className={card}>
                  <h4 className="font-semibold">
                    {j.job_reference} · {j.title}
                  </h4>
                  <p className="text-sm">
                    {[j.customer_name, j.site_name, j.site_address].filter(Boolean).join(' · ')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {j.site_address && (
                      <a
                        className="inline-flex min-h-11 items-center text-brand-yellow"
                        href={
                          'https://www.google.com/maps/search/?api=1&query=' +
                          encodeURIComponent(j.site_address)
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Directions
                      </a>
                    )}
                    {j.source_type === 'manual' && (
                      <Button className={action} onClick={() => props.onEdit(j)}>
                        Edit job
                      </Button>
                    )}
                    {j.status !== 'cancelled' && j.status !== 'completed' && (
                      <Button className={action} onClick={() => props.onVisit(j)}>
                        Add visit
                      </Button>
                    )}
                    {j.quote_id && canQuotes && (
                      <Button
                        className={action}
                        onClick={() => open({ type: 'quote', id: j.quote_id! })}
                      >
                        View quote
                      </Button>
                    )}
                    {j.customer_id && canCustomers && (
                      <Button
                        className={action}
                        onClick={() => open({ type: 'customer', id: j.customer_id! })}
                      >
                        Customer & sites
                      </Button>
                    )}
                  </div>
                </article>
              ))}
              {!job && query.trim() && <JobHistory query={query} jobs={jobs} onDate={props.onDate} />}
            </section>
            {available && (
              <section
                hidden={area !== 'All' && area !== 'Workbooks'}
                className={
                  'min-w-0 space-y-2 ' + (area === 'All' ? 'max-h-[38dvh] overflow-y-auto pr-2' : '')
                }
              >
                <h3 className="font-semibold">Workbooks</h3>
                <Workbooks job={job} query={query} open={open} />
              </section>
            )}
            {canCustomers && (
              <section
                hidden={area !== 'All' && area !== 'Customers'}
                className={
                  'min-w-0 space-y-2 ' + (area === 'All' ? 'max-h-[38dvh] overflow-y-auto pr-2' : '')
                }
              >
                <h3 className="font-semibold">Customers & sites</h3>
                <PanelAccess module="customers">
                  <Customers job={job} query={query} open={open} available={available} />
                </PanelAccess>
              </section>
            )}
            {canQuotes && (
              <section
                hidden={area !== 'All' && area !== 'Quotes'}
                className={
                  'min-w-0 space-y-2 ' + (area === 'All' ? 'max-h-[38dvh] overflow-y-auto pr-2' : '')
                }
              >
                <h3 className="font-semibold">Quotes & history</h3>
                <PanelAccess module="quotes">
                  <Quotes
                    query={query}
                    job={job}
                    open={open}
                    available={available}
                    bookable={props.bookable}
                    onBook={props.onBook}
                    date={props.date}
                  />
                </PanelAccess>
              </section>
            )}
          </div>
        </div>
      )}
    </SchedulingNavPanel>
  );
}
