'use client';
import { focusWorkbookControl } from '@/lib/client/workbook-scroll';
import { WorkbookPhotos } from './PhotoViewer';
import { PageLoader } from '@/components/ui/page-loader';
import { PanelLoader } from '@/components/ui/panel-loader';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, ClipboardList, FileBarChart2, Workflow, Bell } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { schedulingControlStyles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { Button } from '@/components/ui/button';
import { AppPageShell, AppPageHeader } from '@/components/layout/AppPageShell';
import { Library, command } from './Library';
import { LinkPanel, box, type Person } from './LinkPanel';
import { stageNames, type PilotSettings } from '@/lib/workbooks/outputs';
import { openSafety } from '@/lib/workbooks/safety';
import { isJobResult, jobResults, incompleteJob } from '@/lib/workbooks/job-results';
import type { WorkbookRun, SiteChoice, VisitChoice, PilotEvent } from '@/lib/workbooks/model';
import type { WorkbookTemplate } from '@/lib/workbooks/template';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';
import { requestWorkbookNavigation } from './useWorkbookLeaveGuard';
const Outputs = dynamic(() => import('./Outputs'), {
  loading: () => <PanelLoader message="Opening reports…" />,
});
const Fieldwork = dynamic(() => import('./Fieldwork'), {
  loading: () => <PanelLoader message="Opening worksheet…" />,
});
interface State {
  admin: boolean;
  routing: { label: string; profile_id: string }[];
  issued: { key: string; runId: string; audience: string; revision: number }[];
  runs: WorkbookRun[];
  sites: (SiteChoice & { email: string })[];
  visits: VisitChoice[];
  people: Person[];
  events: PilotEvent[];
  settings: PilotSettings;
  settingsVersion: number;
}
interface WorkspaceProps {
  manager: boolean;
  userId: string;
  context?: { run?: string; quote?: string; site?: string; create?: boolean };
}
type Card = Pick<WorkbookRun, 'id' | 'title' | 'site' | 'customer' | 'stage' | 'visitId' | 'visitDate' | 'assignedTo' | 'quoteRef'>;
interface CardPage { cards: Card[]; more: boolean }

export function Workspace(props: WorkspaceProps) {
  return <WorkspaceSession key={props.userId + ':' + props.manager} {...props} />;
}
function WorkspaceSession({ manager, userId, context }: WorkspaceProps) {
  const query = useSearchParams();
  const [tab, setTab] = useState((context ? null : query.get('view')) || 'work'),
    [data, setData] = useState<State | null>(null),
    [templates, setTemplates] = useState<WorkbookTemplate[]>([]);
  const [selected, setSelected] = useState((context ? context.run : query.get('run')) || ''),
    [newForm, setNewForm] = useState(false),
    [title, setTitle] = useState(''),
    [site, setSite] = useState((context ? context.site : query.get('site')) || ''),
    [template, setTemplate] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState(''),
    [reason, setReason] = useState(''),
    [returnId, setReturnId] = useState(''),
    [createId, setCreateId] = useState(''),
    [openedAssessment, setOpenedAssessment] = useState('');
  const contextQuote = context ? context.quote : query.get('quote');
  const contextSite = context ? context.site : query.get('site');
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [followups, setFollowups] = useState<Pick<State, 'events' | 'admin' | 'routing' | 'people'> | null>(null);
  const [list, setList] = useState<CardPage | null>(null);
  const [loaded, setLoaded] = useState('');
  const [sites, setSites] = useState<Pick<SiteChoice, 'id' | 'site_name' | 'customer'>[]>([]);
  useEffect(() => {
    if (filter === search) return;
    const timer = setTimeout(() => {
      setSearch(filter);
      setPage(0);
    }, 200);
    return () => clearTimeout(timer);
  }, [filter, search]);

  const params = new URLSearchParams({ view: 'cards', page: String(page) });
  if (contextQuote) params.set('quote', contextQuote);
  if (contextSite) params.set('site', contextSite);
  if (search) params.set('search', search);
  const listView = !selected && tab !== 'actions' && tab !== 'reports' && !(tab === 'designer' && manager);
  const path = tab === 'designer' && manager ? ''
    : tab === 'actions' ? '/api/workbooks?view=actions'
    : tab === 'reports' ? '/api/workbooks'
    : selected ? '/api/workbooks?run=' + encodeURIComponent(selected)
    : '/api/workbooks?' + params;
  const refreshSequence = useRef(0);
  const activePath = useRef(path);
  const refresh = useCallback(async () => {
    if (!path || path !== activePath.current) return;
    const sequence = ++refreshSequence.current;
    try {
      const d: State | CardPage | Pick<State, 'events' | 'admin' | 'routing' | 'people'> = await command(path);
      if (path !== activePath.current || sequence !== refreshSequence.current) return;
      if ('cards' in d) {
        setList(d);
        setData(null);
        setFollowups(null);
      } else if (!('runs' in d)) setFollowups(d);
      else {
        setData(d);
        setList(null);
        setFollowups(null);
      }
      setLoaded(path);
    } catch (failure) {
      if (path === activePath.current && sequence === refreshSequence.current) throw failure;
    }
  }, [path]);
  useEffect(() => {
    activePath.current = path;
    refresh().catch((e) => setError(e.message));
    return () => { activePath.current = ''; };
  }, [path, refresh]);

  const prepareSurvey = useCallback(async () => {
    const [directory, published] = await Promise.all([
      command('/api/workbooks?view=sites'),
      command('/api/workbooks/templates'),
    ]);
    setSites(directory.sites);
    setTemplates(published.templates);
    setCreateId(crypto.randomUUID());
    setNewForm(true);
  }, []);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (!manager || !context?.create || !list || started) return;
    setStarted(true);
    void act(async () => {
      if (context.quote || context.site) {
        const resolved = await command('/api/workbooks/context', { site:context.site, quote:context.quote });
        setSite(resolved.site);
      }
      await prepareSurvey();
    });
  }, [manager,context,list,started,prepareSurvey]);
  const run = tab === 'work' && loaded === path && selected ? data?.runs.find((r) => r.id === selected) : undefined;
  const assessmentVisit =
    run?.stage === 'assessment' && run.visitId && run.visitDate && run.assignedTo
      ? [run.id, run.visitId, run.visitDate, run.assignedTo].join(':')
      : '';
  const showHandover = run?.stage === 'assessment' &&
    (!assessmentVisit || openedAssessment !== assessmentVisit);
  const focusHandover = useCallback((heading: HTMLHeadingElement | null) => {
    if (heading) focusWorkbookControl(heading);
  }, []);
  const visible = list?.cards ?? data?.runs ?? [];
  // A full snapshot can still arrive from an older server during a rolling deployment.
  const actions = followups ?? (data && loaded.includes('view=cards') ? data : null);
  async function mutate(body: Record<string, unknown>) {
    ++refreshSequence.current;
    const result: { run?: WorkbookRun } = await command('/api/workbooks', { id: run?.id, revision: run?.revision, ...body });
    const committed = result.run;
    if (committed) setData((current) => current ? {
      ...current, runs: current.runs.map((item) => item.id === committed.id ? { ...item, ...committed } : item),
    } : current);
    try { await refresh(); }
    catch (failure) {
      setError('The change was saved, but the list could not refresh. Do not submit it again. ' +
        (failure instanceof Error ? failure.message : 'Retry loading the list.'));
    }
  }
  async function act(work: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  if (!context && !loaded && path && !error) return <PageLoader message="Loading workbooks..." />;
  const nav = [
    { id: 'work', label: 'Field work', icon: ClipboardList },
    { id: 'actions', label: 'Follow-ups', icon: Bell },
    { id: 'reports', label: 'Reports and rules', icon: FileBarChart2 },
    ...(manager ? [{ id: 'designer', label: 'Designer', icon: Workflow }] : []),
  ];
  return (
    <AppPageShell width="wide">
      <AppPageHeader
        title="Workbooks"
        description="Site surveys, visit assessments and job sheets"
        icon={<BookOpen className="h-5 w-5" />}
      />
      <nav
        aria-label="Workbooks sections"
        className="mb-5 grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1 sm:flex"
      >
        {nav.map((n) => (
          <Button
            key={n.id}
            variant={tab === n.id ? 'default' : 'ghost'}
            aria-pressed={tab === n.id}
            className="workbooks-section-button min-h-11 min-w-0 whitespace-normal"
            onClick={() => {
              if (n.id === 'work') trackSiteUsageAction('workbook_nav_work');
              else if (n.id === 'actions') trackSiteUsageAction('workbook_nav_actions');
              else if (n.id === 'reports') trackSiteUsageAction('workbook_nav_reports');
              else if (n.id === 'designer') trackSiteUsageAction('workbook_nav_designer');
              requestWorkbookNavigation(() => {
                setTab(n.id);
                setError('');
              });
            }}
          >
            <n.icon size={16} />
            {n.label}
          </Button>
        ))}
      </nav>
      {error && (
        <p role="alert" className="mb-4 rounded-lg border border-amber-600 p-3 text-amber-200">
          {error} <button onClick={() => void act(refresh)}>Retry</button>
          {selected && !run && <button className="ml-3 underline" onClick={() => { setSelected(''); setError(''); }}>Back to field work</button>}
        </p>
      )}
      {tab === 'designer' && manager ? (
        <Library />
      ) : (!loaded || (!listView && loaded !== path && !(tab === 'actions' && actions))) ? (
        error ? null : <PanelLoader message="Loading workbooks..." />
      ) : tab === 'reports' && data ? (
        <Outputs
          events={data.events}
          runs={data.runs}
          settings={data.settings}
          canManage={manager}
          onSettings={(settings) =>
            mutate({ action: 'settings', settings, version: data.settingsVersion })
          }
          onAttach={async (id, audience) => {
            const r = data.runs.find((x) => x.id === id);
            await command('/api/workbooks/issue', { id, revision: r?.revision, audience });
            await refresh();
          }}
        />
      ) : tab === 'actions' && actions ? (
        <section>
          <h2 className="mb-3 text-xl font-semibold">Follow-ups</h2>
          {actions.admin && (
            <details className="mb-4 rounded-lg border border-slate-700 p-3">
              <summary>Office notification recipients</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {['Office', 'Plant coordinator'].map((label) => (
                  <label key={label}>
                    {label}
                    <select
                      aria-label={label}
                      className={box}
                      value={actions.routing.find((r) => r.label === label)?.profile_id || ''}
                      disabled={busy}
                      onChange={(e) =>
                        void act(() =>
                          mutate({ action: 'route', label, profileId: e.target.value })
                        )
                      }
                    >
                      <option value="">Workbook owner</option>
                      {actions.people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </details>
          )}
          {actions.events.length === 0 && <p>No workbook actions are due.</p>}
          <ul className="space-y-2">
            {actions.events.map((e) => (
              <li
                key={e.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 p-3"
              >
                <div>
                  <strong>{e.title}</strong>
                  <p className="text-sm text-slate-300">
                    {e.recipient} · {e.due || 'On submission'} · {e.status}
                  </p>
                </div>
                {e.key.startsWith('safety:') ? (
                  <Button variant="outline" onClick={() => { trackSiteUsageAction('workbook_open'); setSelected(e.runId); setTab('work'); }}>
                    Open safety follow-up
                  </Button>
                ) : e.status === 'open' && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void act(() => mutate({ action: 'resolve', id: e.id }))}
                  >
                    Resolve
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : run && data ? (
        <div className="space-y-4">
          <Button
            variant="outline"
            onClick={() => {
              trackSiteUsageAction('workbook_back');
              requestWorkbookNavigation(() => {
                setSelected('');
                setOpenedAssessment('');
              });
            }}
          >
            Back to field work
          </Button>
          <header>
            <p className="text-sm text-slate-300">
              {run.customer} · {run.site}
            </p>
            <h2 className="text-2xl font-semibold">{run.title}</h2>
            <p className="mt-1 text-sm">
              {run.stage === 'assessment' && !assessmentVisit
                ? 'Survey submitted'
                : stageNames[run.stage]} · {run.template.name} v{run.template.version}
              {run.visitDate && <span> · Work date {run.visitDate.split('-').reverse().join('/')}</span>}
            </p>
          </header>
          {run.stage !== 'survey' && <WorkbookPhotos key={run.id} run={run.id} answers={run.answers} />}
          {Boolean(openSafety(run, true).length) && (
            <p role="status" className="rounded-lg border border-amber-500/60 p-3 text-sm text-amber-200">
              {openSafety(run, true).length} unresolved safety check(s). See Safety follow-up in the visit assessment.
            </p>
          )}
          {showHandover && (
            <section className="space-y-2 rounded-lg border border-slate-700 p-4">
              <h3 className="font-semibold" ref={focusHandover} tabIndex={-1}>
                Site survey submitted
              </h3>
              <p className="text-sm text-slate-300">
                {assessmentVisit
                  ? 'The day-of-work assessment is available for this booked visit.'
                  : 'The survey is saved. Link a booked work visit and assign a visit lead to open the day-of-work assessment.'}
              </p>
              {assessmentVisit && (
                <Button
                  className={schedulingControlStyles.primary}
                  onClick={() => {
                    trackSiteUsageAction('workbook_assessment_open');
                    setOpenedAssessment(assessmentVisit);
                  }}
                >
                  Open day-of-work assessment
                </Button>
              )}
            </section>
          )}
          {manager && (
            <LinkPanel
              key={run.id + '-' + run.revision}
              run={run}
              site={data.sites.find((s) => s.id === run.siteId)}
              people={data.people}
              visits={data.visits}
              userId={userId}
              mutate={mutate}
            />
          )}
          {Boolean(run.ramsDocs?.length) && (
            <section className="rounded-lg border border-slate-700 p-3">
              <h3>Linked RAMS</h3>
              {run.ramsDocs?.map((d) => (
                <a
                  className="block py-2 text-emerald-300 underline"
                  key={d.id}
                  href={'/rams/' + d.id + '/read'}
                >
                  {d.title}
                </a>
              ))}
            </section>
          )}
          {manager && data.issued?.some((i) => i.runId === run.id) && (
            <details className="rounded-lg border border-slate-700 p-3">
              <summary>Issued reports</summary>
              {data.issued
                .filter((i) => i.runId === run.id)
                .map((i) => (
                  <a
                    className="block py-2 text-emerald-300 underline"
                    key={i.key}
                    href={'/api/workbooks/issued/' + i.key}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {i.audience} report · revision {i.revision}
                  </a>
                ))}
            </details>
          )}
          {!showHandover && (
            <Fieldwork
              run={run}
              ownerId={userId}
              hospitalOptions={data.settings.hospitals ?? []}
              readOnly={run.stage === 'complete' || run.stage === 'stopped' || (
                run.stage === 'job-sheet' && run.assignedTo !== userId && !(data.admin && run.outcome)
              )}
              focusOnOpen={run.stage === 'assessment'}
              canSetJobResult={run.assignedTo === userId}
              onReload={refresh}
              onSave={(patch, privateDraftVersion) => mutate({ action: 'save', patch, privateDraftVersion })}
              onAdvance={(patch, privateDraftVersion) => mutate({ action: 'advance', patch, privateDraftVersion })}
              onStop={(patch, privateDraftVersion) => mutate({ action: 'stop', patch, privateDraftVersion })}
            />
          )}
          {manager && run.stage !== 'survey' && run.quoteId && run.visitId &&
            data.visits.some((v) => v.quote_id === run.quoteId && v.id !== run.visitId) && (
            <details className="rounded-lg border border-slate-700 p-3">
              <summary>Prepare a workbook for another day</summary>
              <label>
                Booked visit
                <select
                  aria-label="Another booked visit"
                  className={box}
                  value={returnId}
                  onChange={(e) => setReturnId(e.target.value)}
                >
                    <option value="">Choose another booked visit</option>
                  {data.visits
                    .filter((v) => v.quote_id === run.quoteId && v.id !== run.visitId)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.date} · {v.reference}
                      </option>
                    ))}
                </select>
              </label>
              <Button
                className={schedulingControlStyles.primary}
                disabled={busy || !returnId}
                onClick={() =>
                  void act(async () => {
                    trackSiteUsageAction('workbook_daily_open');
                    const result = await command('/api/workbooks', {
                      id: run.id,
                      revision: run.revision,
                      action: 'follow-on',
                      visitId: returnId,
                    });
                    setSelected(result.id);
                    setReturnId('');
                  })
                }
              >
                Open daily workbook
              </Button>
            </details>
          )}
          {data.admin && ['complete', 'stopped'].includes(run.stage) && run.visitId && (
            <details className="space-y-4 rounded-lg border border-slate-700 p-3">
              <summary>Admin job result and reminder</summary>
              <form key={run.id + ':' + run.revision} className="space-y-2" onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void act(() => mutate({
                  action: 'job-result-override',
                  result: form.get('result'),
                  reason: form.get('reason'),
                }));
              }}>
                <label className="block">
                  Override job result
                  <select
                    className={box}
                    name="result"
                    required
                    defaultValue={isJobResult(run.outcome) ? run.outcome : ''}
                  >
                    <option value="">Choose a result</option>
                    {(run.stage === 'stopped' || openSafety(run).length ? [incompleteJob] : jobResults).map((result) => <option key={result}>{result}</option>)}
                  </select>
                </label>
                <label className="block">
                  Reason for override
                  <input className={box} name="reason" required maxLength={200} />
                </label>
                <Button type="submit" variant="outline" disabled={busy}>Save override</Button>
              </form>
              <form className="space-y-2" onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void act(async () => {
                  await mutate({ action: 'job-result-reminder', days: Number(form.get('days')) });
                  setTab('actions');
                });
              }}>
                <label className="block">
                  Remind me in days
                  <input className={box} name="days" required type="number" min={1} max={365} />
                </label>
                <Button type="submit" variant="outline" disabled={busy}>Set reminder</Button>
              </form>
            </details>
          )}
          {['complete', 'stopped'].includes(run.stage) && manager && (
            <details className="rounded-lg border border-slate-700 p-3">
              <summary>{run.stage === 'stopped' ? 'Reopen stopped assessment' : 'Correct issued job sheet'}</summary>
              <label>
                Reason for correction
                <input className={box} value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <Button
                className={schedulingControlStyles.primary}
                disabled={!reason.trim() || busy}
                onClick={() => void act(() => mutate({ action: 'amend', reason }))}
              >
                Open new revision
              </Button>
            </details>
          )}
          {['complete', 'stopped'].includes(run.stage) && (
            <Button className={schedulingControlStyles.primary} onClick={() => { trackSiteUsageAction('workbook_nav_reports'); setTab('reports'); }}>
              View job sheet and reports
            </Button>
          )}
        </div>
      ) : (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">{manager ? 'Field work' : 'My assigned work'}</h2>
            {manager && (
              <Button
                className={schedulingControlStyles.primary}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    if (!newForm && (contextQuote || contextSite)) {
                      const ctx = await command('/api/workbooks/context', {
                        site: contextSite,
                        quote: contextQuote,
                      });
                      setSite(ctx.site);
                    }
                    if (!newForm) await prepareSurvey();
                    else setNewForm(false);
                  })
                }
              >
                {newForm ? 'Cancel' : 'Start site survey'}
              </Button>
            )}
          </div>
          {newForm && (
            <form
              className="grid gap-3 rounded-xl border border-slate-700 bg-slate-950 p-4 md:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                trackSiteUsageAction('workbook_create');
                void act(async () => {
                  const result = await command('/api/workbooks', {
                    action: 'create',
                    id: createId,
                    title,
                    quoteId: contextQuote || undefined,
                    siteId: site,
                    templateId: template || templates[0]?.id,
                  });
                  setSelected(result.id);
                  setNewForm(false);
                  setTitle('');
                });
              }}
            >
              <label>
                Survey title
                <input
                  required
                  className={box}
                  maxLength={200}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label>
                Customer site
                <select
                  aria-label="Customer site"
                  className={box}
                  required
                  value={site}
                  onChange={(e) => setSite(e.target.value)}
                >
                  <option value="">{sites.length ? 'Choose a customer site' : 'Choose a site in Customers first'}</option>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.customer} · {s.site_name}
                    </option>
                  ))}
                </select>
              </label>
              {!sites.length && <p className="text-sm text-muted-foreground">Open a saved site in <a className="underline" href="/customers">Customers</a> and select Site surveys to start its first survey.</p>}
              <label>
                Published template
                <select
                  aria-label="Published template"
                  className={box}
                  required
                  value={template || templates[0]?.id || ''}
                  onChange={(e) => setTemplate(e.target.value)}
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · v{t.version}
                    </option>
                  ))}
                </select>
              </label>
              <div className="self-end">
                <Button
                  className={schedulingControlStyles.primary}
                  disabled={busy || !templates.length || !sites.length}
                >
                  Open survey
                </Button>
              </div>
            </form>
          )}
          <input
            className={box + ' max-w-md'}
            aria-label="Search field work"
            placeholder="Search by job, site or quote"
            value={filter}
            onChange={(e) => { trackSiteUsageAction('workbook_search'); setFilter(e.target.value); }}
          />
          {loaded !== path && !(error && !list && data && !selected) ? (error ? null : <PanelLoader message="Updating workbooks…" />) : <>
          {!visible.length && (
            <p className="rounded-lg border border-slate-700 p-5 text-slate-300">
              {search || page ? 'No matching workbooks.' : 'No workbooks here yet.'}
            </p>
          )}
          <ul className="grid gap-3 lg:grid-cols-2">
            {visible.map((r) => (
              <li key={r.id}>
                <button
                  onClick={() => { trackSiteUsageAction('workbook_open'); setSelected(r.id); }}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 p-4 text-left hover:border-emerald-400 focus-visible:outline-emerald-400"
                >
                  <span className="block text-sm text-emerald-300">
                    {r.stage === 'assessment' && !(r.visitId && r.visitDate && r.assignedTo)
                      ? 'Survey submitted'
                      : stageNames[r.stage]}
                  </span>
                  <strong className="break-words text-lg">{r.title}</strong>
                  <span className="block text-sm text-slate-300">
                    {r.customer} · {r.site}
                  </span>
                  {r.visitDate && (
                    <span className="block text-sm text-slate-300">
                      Work date {r.visitDate.split('-').reverse().join('/')}
                    </span>
                  )}
                  {r.quoteRef && <span className="font-mono text-xs">{r.quoteRef}</span>}
                </button>
              </li>
            ))}
          </ul>
          {(page > 0 || list?.more) && (
            <nav aria-label="Field work pages" className="flex items-center gap-3">
              <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
              <span>Page {page + 1}</span>
              <Button variant="outline" disabled={!list?.more} onClick={() => setPage(page + 1)}>Next</Button>
            </nav>
          )}
          </>}
        </section>
      )}
    </AppPageShell>
  );
}
