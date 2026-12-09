'use client';

import {
  cloneElement,
  isValidElement,
  useId,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ReactElement,
} from 'react';
import { Download, FileCheck2, FileSpreadsheet, Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { schedulingControlStyles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import type { PilotEvent, WorkbookRun } from '@/lib/workbooks/model';
import {
  actionNames,
  allowedActions,
  effectiveAction,
  audiences,
  audienceNames,
  columnNames,
  createSheet,
  csvContent,
  defaultSettings,
  evaluateRules,
  exportGrid,
  reportRows,
  settingsSchema,
  triggerNames,
} from '@/lib/workbooks/outputs';
import type {
  Audience,
  Layout,
  PilotSettings,
  Report,
  ReportColumn,
  Rule,
  RuleEffect,
} from '@/lib/workbooks/outputs';

interface Props {
  runs: WorkbookRun[];
  events?: PilotEvent[];
  settings: PilotSettings;
  onSettings: (settings: PilotSettings) => Promise<void>;
  onAttach: (runId: string, audience: 'internal' | 'customer') => Promise<void>;
  canManage?: boolean;
}
const inputClass =
  'min-h-10 w-full min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring';
const grid = 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3';
function Labeled({ name, children }: { name: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1 text-sm font-medium">
      <label htmlFor={id}>{name}</label>
      {isValidElement(children)
        ? cloneElement(children as ReactElement<{ id?: string }>, { id })
        : children}
    </div>
  );
}
function SaveSettings({ save, busy }: { save: () => void; busy: boolean }) {
  return (
    <Button
      className={schedulingControlStyles.primary}
      type="button"
      onClick={save}
      disabled={busy}
    >
      {busy ? 'Saving…' : 'Save settings'}
    </Button>
  );
}
function download(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
async function fileForSheet(sheet: ReturnType<typeof createSheet>, fileName: string) {
  const [{ pdf }, { JobSheetPdf }] = await Promise.all([
    import('@react-pdf/renderer'),
    import('@/lib/workbooks/JobSheetPdf'),
  ]);
  return new File([await pdf(JobSheetPdf({ sheet })).toBlob()], fileName, {
    type: 'application/pdf',
  });
}
function safeName(name: string) {
  return (
    name
      .replace(/[^\w\s.-]/g, '')
      .slice(0, 90)
      .trim() || 'Workbook'
  );
}
function ukToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
const reportNames: Record<Report['filter'], string> = {
  all: 'All jobs',
  checks: 'Open site checks',
  hire: 'Hired plant',
  exceptions: 'Completion exceptions',
};

export default function Outputs({
  runs,
  events = [],
  settings,
  onSettings,
  onAttach,
  canManage = false,
}: Props) {
  const [runId, setRunId] = useState('');
  const [selectedAudience, setAudience] = useState<Audience>(canManage ? 'internal' : 'crew');
  const audience = canManage ? selectedAudience : 'crew';
  const [draft, setDraft] = useState(settings);
  const [stored, setStored] = useState(settings);
  if (settings !== stored && JSON.stringify(settings) !== JSON.stringify(stored)) {
    setStored(settings);
    setDraft(settings);
  }
  const [reportId, setReportId] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error && errorRef.current) {
      errorRef.current.focus({ preventScroll: true });
      errorRef.current.scrollIntoView({ block: 'center' });
    }
  }, [error]);
  const [tab, setTab] = useState('documents');
  const run = runs.find((r) => r.id === runId) || runs[0];
  const sheet = run && createSheet(run, draft, audience);
  const layout =
    draft.documents.find((d) => d.audience === audience) || defaultSettings.documents[0];
  const report = draft.reports.find((r) => r.id === reportId) || draft.reports[0];
  const rule = draft.rules.find((r) => r.id === ruleId) || draft.rules[0];
  const questions = Array.from(
    new Map(
      runs.flatMap((r) =>
        r.template.sections.flatMap((section) =>
          section.fields
            .filter((f) => !['photo', 'signature'].includes(f.type))
            .map((field) => {
              const key = [r.template.id, section.id, field.id].join('/');
              return [
                key,
                {
                  templateId: r.template.id,
                  sectionId: section.id,
                  fieldId: field.id,
                  label: field.label,
                },
              ] as const;
            })
        )
      )
    ).entries()
  );
  const rows = report ? reportRows(runs, report, ukToday(), events, draft.rules) : [];
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const resetNotice = () => {
    setError('');
    setMessage('');
  };
  const change = (next: PilotSettings) => {
    resetNotice();
    setDraft(next);
  };
  function patchReport(patch: Partial<Report>) {
    change({
      ...draft,
      reports: draft.reports.map((r) => (r.id === report.id ? { ...r, ...patch } : r)),
    });
  }
  function patchRule(patch: Partial<Rule>) {
    change({
      ...draft,
      rules: draft.rules.map((r) => (r.id === rule.id ? { ...r, ...patch } : r)),
    });
  }
  function patchLayout(patch: Partial<Layout>) {
    change({
      ...draft,
      documents: draft.documents.map((d) => (d.audience === audience ? { ...d, ...patch } : d)),
    });
  }
  async function act(tag: string, fn: () => Promise<void>, success: string) {
    if (busy) return;
    resetNotice();
    setBusy(tag);
    try {
      await fn();
      setMessage(success);
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : 'Unable to finish. Try again.');
    } finally {
      setBusy('');
    }
  }
  function save() {
    const parsed = settingsSchema.safeParse({
      ...draft,
      holidays: draft.holidays.map((d) => d.trim()).filter(Boolean),
      hospitals: (draft.hospitals ?? []).map((value) => value.trim()).filter(Boolean),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path.at(-1);
      setError(
        field === 'name'
          ? 'Enter a name for this rule or report.'
          : field === 'columns'
            ? 'Choose at least one report column.'
            : field === 'title'
              ? 'Enter a document title.'
              : issue?.message || 'Check your settings.'
      );
      return;
    }
    void act(
      'settings',
      async () => {
        await onSettings(parsed.data);
        setEditing(false);
      },
      'Settings saved.'
    );
  }
  async function pdfAction(attach: boolean) {
    if (!run || !sheet || (attach && (!canManage || audience === 'crew' || dirty))) return;
    await act(
      attach ? 'attach' : 'pdf',
      async () => {
        if (attach && audience !== 'crew') {
          await onAttach(run.id, audience);
          return;
        }
        const file = await fileForSheet(
          sheet,
          safeName(run.title) + ' - ' + safeName(sheet.title) + '.pdf'
        );
        download(file, file.name);
      },
      attach ? 'Report attached to the quote.' : 'PDF downloaded.'
    );
  }
  async function exportData(kind: 'CSV' | 'Excel') {
    const data = exportGrid(report, rows);
    if (kind === 'CSV') {
      download(
        new Blob([csvContent(data)], { type: 'text/csv;charset=utf-8' }),
        safeName(report.name) + '.csv'
      );
      return;
    }
    const { Workbook } = await import('exceljs');
    const workbook = new Workbook();
    const page = workbook.addWorksheet('Jobs');
    page.addRows(data);
    page.getRow(1).font = { bold: true };
    page.columns.forEach((col) => {
      col.width = 26;
    });
    const buffer = await workbook.xlsx.writeBuffer();
    download(
      new Blob([new Uint8Array(buffer)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      safeName(report.name) + '.xlsx'
    );
  }
  const ruleMatches = rule
    ? runs.flatMap((r) =>
        evaluateRules(r, { ...draft, rules: [{ ...rule, enabled: true }] }).map((event) => ({
          run: r,
          event,
        }))
      )
    : [];
  return (
    <div className="min-w-0 space-y-4">
      {error && (
        <p
          role="alert"
          tabIndex={-1}
          ref={errorRef}
          className="scroll-mt-20 rounded-md border border-amber-500 bg-amber-950 p-3 text-sm text-amber-100"
        >
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-md border border-border p-3 text-sm">
          {message}
        </p>
      )}
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          setEditing(false);
          resetNotice();
        }}
      >
        <TabsList
          aria-label="Workbook outputs"
          className={
            canManage ? 'grid h-auto w-full grid-cols-2 sm:grid-cols-4' : 'grid h-auto w-full grid-cols-1'
          }
        >
          <TabsTrigger value="documents">Documents</TabsTrigger>
          {canManage && <TabsTrigger value="reports">Reports</TabsTrigger>}
          {canManage && <TabsTrigger value="rules">Rules</TabsTrigger>}
          {canManage && <TabsTrigger value="daily">Daily checks</TabsTrigger>}
        </TabsList>
        {canManage && (
          <TabsContent value="daily">
            <Card>
              <CardHeader><CardTitle role="heading" aria-level={2}>A&E choices</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">Enter one A&E option per line when the office supplies the list. Other allows a different location. Leave this empty to use free text. Saved survey and daily answers stay unchanged.</p>
                <Labeled name="A&E options (one per line)">
                  <textarea className={inputClass} rows={6} value={(draft.hospitals ?? []).join('\n')}
                    onChange={(e) => change({ ...draft, hospitals: e.target.value.split('\n') })} />
                </Labeled>
                <SaveSettings busy={!!busy} save={save} />
              </CardContent>
            </Card>
          </TabsContent>
        )}
        <TabsContent value="documents" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle role="heading" aria-level={2}>
                Job documents
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className={grid}>
                <Labeled name="Workbook">
                  <select
                    className={inputClass}
                    value={run?.id || ''}
                    onChange={(e) => {
                      setRunId(e.target.value);
                      resetNotice();
                    }}
                  >
                    {!runs.length && <option value="">No assigned workbooks</option>}
                    {runs.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title} · {r.site}
                      </option>
                    ))}
                  </select>
                </Labeled>
                <Labeled name="Document audience">
                  <select
                    className={inputClass}
                    value={audience}
                    disabled={!canManage}
                    onChange={(e) => {
                      setAudience(e.target.value as Audience);
                      resetNotice();
                    }}
                  >
                    {(canManage ? audiences : (['crew'] as const)).map((a) => (
                      <option key={a} value={a}>
                        {audienceNames[a]}
                      </option>
                    ))}
                  </select>
                </Labeled>
              </div>
              {canManage && (
                <Button
                  type="button"
                  variant="outline"
                  aria-expanded={editing}
                  onClick={() => setEditing(!editing)}
                >
                  {editing ? 'Close layout editor' : 'Edit document layout'}
                </Button>
              )}
              {canManage && editing && (
                <div className="space-y-3 rounded-lg border p-3">
                  <Labeled name="Document title">
                    <Input
                      maxLength={160}
                      value={layout.title}
                      onChange={(e) => patchLayout({ title: e.target.value })}
                    />
                  </Labeled>
                  <div className="flex flex-wrap gap-4">
                    {(['photos', 'signatures'] as const).map((key) => (
                      <label className="flex min-h-10 items-center gap-2 text-sm" key={key}>
                        <input
                          type="checkbox"
                          checked={layout[key]}
                          onChange={(e) => patchLayout({ [key]: e.target.checked })}
                        />
                        Include {key}
                      </label>
                    ))}
                  </div>
                  {run && (
                    <details>
                      <summary className="cursor-pointer py-2 text-sm">
                        Questions included in this layout
                      </summary>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {run.template.sections.flatMap((section) =>
                          section.fields
                            .filter(
                              (f) =>
                                audience === 'internal' ||
                                (f.type !== 'cost' &&
                                  (f.audience === 'customer' ||
                                    (audience === 'crew' && f.audience === 'crew')))
                            )
                            .map((field) => {
                              const key = section.id + '/' + field.id;
                              return (
                                <label
                                  key={key}
                                  className="flex min-h-9 items-center gap-2 text-sm"
                                >
                                  <input
                                    type="checkbox"
                                    checked={!layout.omitFields.includes(key)}
                                    onChange={(e) =>
                                      patchLayout({
                                        omitFields: e.target.checked
                                          ? layout.omitFields.filter((k) => k !== key)
                                          : [...layout.omitFields, key],
                                      })
                                    }
                                  />
                                  {field.label}
                                </label>
                              );
                            })
                        )}
                      </div>
                    </details>
                  )}
                  <SaveSettings busy={!!busy} save={save} />
                </div>
              )}
              {sheet ? (
                <>
                  <article
                    aria-label="Document preview"
                    className="space-y-4 rounded-lg border border-border bg-background p-4"
                  >
                    <header>
                      <h3 className="text-lg font-semibold">{sheet.title}</h3>
                      <p>{sheet.job}</p>
                      <p className="text-sm text-muted-foreground">
                        {[sheet.customer, sheet.site, sheet.date].filter(Boolean).join(' · ')}
                      </p>
                      {(sheet.contact || sheet.address) && (
                        <p className="text-sm text-muted-foreground">
                          {[sheet.contact, sheet.address].filter(Boolean).join(' · ')}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {sheet.reference && (
                          <>
                            Quote {sheet.reference} · Workbook revision {sheet.revision} ·{' '}
                          </>
                        )}
                        {sheet.template} · version {sheet.version}
                      </p>
                    </header>
                    {sheet.sections.length === 0 && (
                      <p className="text-sm text-muted-foreground">
                        No answers available for this audience yet.
                      </p>
                    )}
                    {sheet.sections.map((section, i) => (
                      <section key={i} className="space-y-2 border-t pt-3">
                        <h4 className="font-semibold">{section.title}</h4>
                        <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
                          {section.answers.map((answer, j) => (
                            <div key={j} className="min-w-0">
                              <dt className="text-xs text-muted-foreground">{answer.label}</dt>
                              <dd className="whitespace-pre-wrap break-words text-sm">
                                {answer.value}
                                {answer.media?.map((img, k) => (
                                  <figure key={k}>
                                    {/* Photo is a locally resized data URL. */}
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      className="my-2 max-h-40 max-w-full rounded object-contain"
                                      src={img.src}
                                      alt={img.caption || answer.label}
                                    />
                                    {img.caption && <figcaption>{img.caption}</figcaption>}
                                  </figure>
                                ))}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </section>
                    ))}
                  </article>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      disabled={!!busy}
                      onClick={() => void pdfAction(false)}
                    >
                      <Download />
                      {busy === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}
                    </Button>
                    {canManage && audience !== 'crew' && (
                      <Button
                        className={schedulingControlStyles.primary}
                        disabled={!!busy || dirty}
                        onClick={() => void pdfAction(true)}
                      >
                        <Paperclip />
                        {busy === 'attach' ? 'Attaching…' : 'Attach to quote'}
                      </Button>
                    )}
                    {dirty && (
                      <p className="w-full text-xs text-muted-foreground">
                        Save layout changes before attaching this report.
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <p>No workbooks available. Start a site survey to preview its report.</p>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        {canManage && (
          <TabsContent value="reports">
            <Card>
              <CardHeader>
                <CardTitle role="heading" aria-level={2}>
                  Operational reports
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Labeled name="Saved report">
                  <select
                    className={inputClass}
                    value={report.id}
                    onChange={(e) => setReportId(e.target.value)}
                  >
                    {draft.reports.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </Labeled>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setEditing(!editing)}
                    aria-expanded={editing}
                  >
                    {editing ? 'Close report editor' : 'Edit report'}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      const next: Report = {
                        ...report,
                        id: crypto.randomUUID(),
                        name: 'New report',
                        filter: 'all',
                        period: 'all',
                      };
                      change({ ...draft, reports: [...draft.reports, next] });
                      setReportId(next.id);
                      setEditing(true);
                    }}
                  >
                    New report
                  </Button>
                </div>
                {editing && (
                  <div className="space-y-3 rounded-md border p-3">
                    <div className={grid}>
                      <Labeled name="Report name">
                        <Input
                          value={report.name}
                          onChange={(e) => patchReport({ name: e.target.value })}
                        />
                      </Labeled>
                      <Labeled name="Show jobs with">
                        <select
                          className={inputClass}
                          value={report.filter}
                          onChange={(e) =>
                            patchReport({ filter: e.target.value as Report['filter'] })
                          }
                        >
                          {Object.entries(reportNames).map(([key, name]) => (
                            <option key={key} value={key}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </Labeled>
                      <Labeled name="Visit period">
                        <select
                          className={inputClass}
                          value={report.period}
                          onChange={(e) =>
                            patchReport({ period: e.target.value as Report['period'] })
                          }
                        >
                          <option value="all">All dates</option>
                          <option value="next-week">Next week (Monday–Sunday)</option>
                        </select>
                      </Labeled>
                      <Labeled name="Group by">
                        <select
                          className={inputClass}
                          value={report.group}
                          onChange={(e) =>
                            patchReport({ group: e.target.value as Report['group'] })
                          }
                        >
                          <option value="none">No grouping</option>
                          <option value="customer">Customer</option>
                          <option value="stage">Stage</option>
                        </select>
                      </Labeled>
                    </div>
                    <fieldset>
                      <legend className="text-sm font-medium">Columns</legend>
                      <div className="flex flex-wrap gap-x-4">
                        {Object.entries(columnNames).map(([key, name]) => (
                          <label key={key} className="flex min-h-10 items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={report.columns.includes(key as ReportColumn)}
                              onChange={(e) =>
                                patchReport({
                                  columns: e.target.checked
                                    ? [...report.columns, key as ReportColumn]
                                    : report.columns.filter((k) => k !== key),
                                })
                              }
                            />
                            {name}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <details>
                      <summary className="cursor-pointer py-2 text-sm">
                        Worksheet answer columns
                      </summary>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {questions.map(([key, q]) => {
                          const selected = (report.answers || []).some(
                            (col) => [col.templateId, col.sectionId, col.fieldId].join('/') === key
                          );
                          return (
                            <label key={key} className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={selected}
                                onChange={(e) =>
                                  patchReport({
                                    answers: e.target.checked
                                      ? [...(report.answers || []), q]
                                      : (report.answers || []).filter(
                                          (col) =>
                                            [col.templateId, col.sectionId, col.fieldId].join(
                                              '/'
                                            ) !== key
                                        ),
                                  })
                                }
                              />
                              {q.label}
                            </label>
                          );
                        })}
                      </div>
                    </details>
                    <SaveSettings busy={!!busy} save={save} />
                  </div>
                )}
                <p className="text-sm">
                  {rows.length} {rows.length === 1 ? 'matching job' : 'matching jobs'}
                </p>
                {rows.length > 0 && (
                  <div className="space-y-2">
                    {rows.map((row, i) => (
                      <div key={row.runId}>
                        {report.group !== 'none' &&
                          (i === 0 || row[report.group] !== rows[i - 1][report.group]) && (
                            <h4 className="mb-2 font-semibold">
                              {row[report.group] || 'Unspecified'}
                            </h4>
                          )}
                        <dl className="grid grid-cols-2 gap-3 rounded-md border p-3 text-sm md:grid-cols-4">
                          {report.columns.map((key) => (
                            <div key={key} className="min-w-0">
                              <dt className="text-xs text-muted-foreground">{columnNames[key]}</dt>
                              <dd className="break-words">{row[key] || '—'}</dd>
                            </div>
                          ))}
                          {(report.answers || []).map((q, index) => (
                            <div
                              className="min-w-0"
                              key={[q.templateId, q.sectionId, q.fieldId].join('/')}
                            >
                              <dt className="text-xs text-muted-foreground">{q.label}</dt>
                              <dd className="break-words">{row.answerCells[index] || '—'}</dd>
                            </div>
                          ))}
                          <div>
                            <dt className="sr-only">Document</dt>
                            <dd>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setRunId(row.runId);
                                  setTab('documents');
                                  setEditing(false);
                                }}
                              >
                                Open document
                              </Button>
                            </dd>
                          </div>
                        </dl>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {(['CSV', 'Excel'] as const).map((kind) => (
                    <Button
                      key={kind}
                      variant="outline"
                      disabled={!!busy || !report.columns.length}
                      onClick={() => void act(kind, () => exportData(kind), kind + ' downloaded.')}
                    >
                      <FileSpreadsheet />
                      {busy === kind ? 'Exporting…' : 'Export ' + kind}
                    </Button>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        )}
        {canManage && (
          <TabsContent value="rules">
            <Card>
              <CardHeader>
                <CardTitle role="heading" aria-level={2}>
                  Automation rules
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Labeled name="Rule">
                  <select
                    className={inputClass}
                    value={rule?.id || ''}
                    onChange={(e) => setRuleId(e.target.value)}
                  >
                    {draft.rules.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                        {r.enabled ? '' : ' (paused)'}
                      </option>
                    ))}
                  </select>
                </Labeled>
                <Button
                  variant="outline"
                  onClick={() => {
                    const next: Rule = {
                      ...defaultSettings.rules[0],
                      id: crypto.randomUUID(),
                      name: 'New workbook rule',
                      enabled: false,
                    };
                    change({ ...draft, rules: [...draft.rules, next] });
                    setRuleId(next.id);
                  }}
                >
                  Add rule
                </Button>
                {rule && (
                  <>
                    <div className={grid}>
                      <Labeled name="Action title">
                        <Input
                          value={rule.name}
                          onChange={(e) => patchRule({ name: e.target.value })}
                        />
                      </Labeled>
                      <Labeled name="When">
                        <select
                          className={inputClass}
                          value={rule.trigger}
                          onChange={(e) => {
                            const trigger = e.target.value as Rule['trigger'];
                            patchRule({
                              trigger,
                              action:
                                allowedActions(trigger).length === 1
                                  ? 'follow-up'
                                  : allowedActions(trigger)[1],
                            });
                          }}
                        >
                          {Object.entries(triggerNames).map(([key, label]) => (
                            <option key={key} value={key}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </Labeled>
                      <Labeled name="Then">
                        <select
                          className={inputClass}
                          value={effectiveAction(rule)}
                          onChange={(e) => patchRule({ action: e.target.value as RuleEffect })}
                        >
                          {allowedActions(rule.trigger).map((a) => (
                            <option key={a} value={a}>
                              {actionNames[a]}
                            </option>
                          ))}
                        </select>
                      </Labeled>
                      <Labeled name="Assign to">
                        <select
                          className={inputClass}
                          value={rule.recipient}
                          onChange={(e) =>
                            patchRule({ recipient: e.target.value as Rule['recipient'] })
                          }
                        >
                          {['Quote manager', 'Visit lead', 'Office', 'Plant coordinator'].map(
                            (r) => (
                              <option key={r}>{r}</option>
                            )
                          )}
                        </select>
                      </Labeled>
                      <Labeled name="Weekdays before visit">
                        <Input
                          type="number"
                          min={0}
                          max={30}
                          value={rule.workingDays}
                          onChange={(e) => patchRule({ workingDays: Number(e.target.value) })}
                        />
                      </Labeled>
                      {rule.trigger === 'answer' && (
                        <>
                          <Labeled name="Question">
                            <select
                              className={inputClass}
                              value={rule.fieldId}
                              onChange={(e) => patchRule({ fieldId: e.target.value })}
                            >
                              <option value="">Choose a question</option>
                              {Array.from(
                                new Map(
                                  runs.flatMap((r) =>
                                    r.template.sections.flatMap((s) =>
                                      s.fields.map((f) => [f.id, f.label] as const)
                                    )
                                  )
                                )
                              ).map(([key, label]) => (
                                <option key={key} value={key}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </Labeled>
                          <Labeled name="Answer equals">
                            <Input
                              value={rule.answer}
                              onChange={(e) => patchRule({ answer: e.target.value })}
                            />
                          </Labeled>
                        </>
                      )}
                    </div>
                    <label className="flex min-h-10 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(e) => patchRule({ enabled: e.target.checked })}
                      />
                      Enable for future workbook changes
                    </label>
                    <Labeled name="Excluded holiday dates (YYYY-MM-DD, one per line)">
                      <textarea
                        className={inputClass}
                        value={draft.holidays.join('\n')}
                        onChange={(e) => change({ ...draft, holidays: e.target.value.split('\n') })}
                      />
                    </Labeled>
                    <SaveSettings busy={!!busy} save={save} />
                    <section className="space-y-2 border-t pt-3" aria-label="Rule preview">
                      <h3 className="flex items-center gap-2 font-semibold">
                        <FileCheck2 size={18} />
                        Preview matches
                      </h3>
                      <p className="text-sm text-muted-foreground">
                        Preview only. Matches here do not create actions or send messages.
                      </p>
                      {ruleMatches.length ? (
                        <ul className="space-y-2">
                          {ruleMatches.map(({ run: r, event }) => (
                            <li key={event.key} className="rounded border p-2 text-sm">
                              <b>{r.title}</b>
                              <p>{event.title}</p>
                              <p>
                                {actionNames[effectiveAction(rule)]} · {event.recipient} ·{' '}
                                {event.due || 'On trigger'}
                              </p>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm">No current workbooks match this rule.</p>
                      )}
                    </section>
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
