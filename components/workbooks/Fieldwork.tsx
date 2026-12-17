'use client';

import { dailyDefaults } from '@/lib/workbooks/daily';
import { useEffect, useId, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  deleteWorkshopDraft,
  getWorkshopDraft,
  saveWorkshopDraft,
} from '@/lib/client/workshop-task-drafts';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { isVisible } from '@/lib/workbooks/template';
import {
  inheritedAnswers,
  prepareWorkbookPatch,
  visibleAnswers,
  type AnswerRow,
} from '@/lib/workbooks/validation';
import { FieldInput, MediaPendingContext, control } from './FieldInputs';
import { VisitWorksheet } from './VisitWorksheet';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';

interface Props {
  run: WorkbookRun;
  onSave: (patch: Partial<WorkbookRun>) => Promise<void>;
  onAdvance: (patch: Partial<WorkbookRun>) => Promise<void>;
  onStop: (patch: Partial<WorkbookRun>) => Promise<void>;
  readOnly?: boolean;
  focusOnOpen?: boolean;
  canSetJobResult: boolean;
  ownerId?: string;
  hospitalOptions?: string[];
}
function blankRows(run: WorkbookRun) {
  const answers = { ...run.answers };
  if (run.stage === 'assessment' && !answers._assessment?.length)
    answers._assessment = [dailyDefaults(answers['site-assessment']?.[0])];
  if (run.stage === 'survey')
    for (const section of run.template.sections) {
      if (!answers[section.id]) answers[section.id] = [{ _rowId: crypto.randomUUID() }];
    }
  return { answers, outcome: run.outcome };
}

export default function Fieldwork(props: Props) {
  return (
    <Runner key={[props.run.id, props.run.stage, props.ownerId ?? 'guest'].join(':')} {...props} />
  );
}
function Runner({ run, onSave, onAdvance, onStop, readOnly = false, focusOnOpen, canSetJobResult, ownerId, hospitalOptions = [] }: Props) {
  const frozen = readOnly || run.stage === 'complete' || run.stage === 'stopped';
  const [draft, setDraft] = useState(() => blankRows(run));
  const [pendingMedia, setPendingMedia] = useState(0);
  const [dirty, setDirty] = useState(false),
    [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(''),
    [errors, setErrors] = useState<string[]>([]);
  const [sectionIndex, setSectionIndex] = useState(0);
  const [recovery, setRecovery] = useState<typeof draft | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [deleteId, setDeleteId] = useState('');
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnOpen) formRef.current?.focus();
  }, [focusOnOpen]);
  const feedback = useRef<HTMLDivElement>(null);
  const sectionSelect = useId();
  const storageKey =
    ownerId && !frozen
      ? ['ffts-workbooks', ownerId, run.id, run.stage, run.template.version].join(':')
      : '';
  const enteredRun = useRef(run);
  const token = (r: WorkbookRun) => JSON.stringify([r.stage, r.answers, r.outcome, r.safetyChecks]);
  const baseline = useRef(token(run));
  const busy = useRef(false);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    let alive = true;
    if (storageKey)
      void getWorkshopDraft<{ draft: typeof draft; base: string }>(storageKey)
        .then((record) => {
          if (
            alive &&
            record &&
            record.ownerId === ownerId &&
            record.payload.base === baseline.current
          )
            setRecovery(record.payload.draft);
        })
        .catch(() => {
          if (alive) setStatus('Device draft could not be opened.');
        })
        .finally(() => {
          if (alive) setStorageReady(true);
        });
    else setStorageReady(true);
    return () => {
      alive = false;
    };
  }, [storageKey, ownerId]);
  useEffect(() => {
    if (!dirty || !storageReady || !storageKey || saving) return;
    let valid = true;
    queue.current = queue.current
      .catch(() => {})
      .then(() =>
        saveWorkshopDraft({
          id: storageKey,
          ownerId,
          kind: 'workbook',
          payload: { base: baseline.current, draft },
        })
      )
      .then(() => {
        if (valid) setStatus('Draft saved on this device.');
      })
      .catch(() => {
        if (valid) setStatus('Device storage is unavailable. Save to FFTS before leaving.');
      });
    return () => {
      valid = false;
    };
  }, [dirty, storageKey, ownerId, draft, storageReady, saving]);
  useEffect(() => {
    if (!dirty && !saving && run !== enteredRun.current) {
      enteredRun.current = run;
      baseline.current = token(run);
      setDraft(blankRows(run));
    }
  }, [run, dirty, saving]);

  function edit(next: typeof draft) {
    setDraft(next);
    setDirty(true);
    setErrors([]);
    setStatus('Changes pending.');
    setRecovery(null);
  }
  const state = { ...run, ...draft };
  const sections = run.template.sections.filter((section) => {
    const inherited = inheritedAnswers(state, section.id);
    const local = new Set(section.fields.map((f) => f.id));
    return section.fields.some(
      (f) =>
        !f.condition ||
        isVisible(f, inherited) ||
        [f.condition, ...(f.alternatives ?? [])].some((c) => c && local.has(c.fieldId))
    );
  });
  const index = Math.min(sectionIndex, Math.max(0, sections.length - 1));
  const section = sections[index];
  const rows = section ? (draft.answers[section.id] ?? []) : [];
  function changeRows(sectionKey: string, next: AnswerRow[]) {
    edit({ ...draft, answers: { ...draft.answers, [sectionKey]: next } });
  }
  function changeSection(i: number) {
    trackSiteUsageAction('workbook_section_change');
    setSectionIndex(i);
    setDeleteId('');
    formRef.current?.focus();
  }
  function showErrors(messages: string[]) {
    setErrors(messages);
    requestAnimationFrame(() => feedback.current?.focus());
  }
  async function persist(advance: boolean) {
    if (busy.current || frozen || pendingMedia > 0) return;
    const stopping = advance && run.stage === 'assessment' && draft.answers._stop?.[0]?.requested === true;
    const result = prepareWorkbookPatch(run, draft, advance, stopping);
    if (result.errors.length) {
      trackSiteUsageAction('workbook_validation_failed');
      showErrors(result.errors);
      return;
    }
    if (dirty && baseline.current !== token(run)) {
      trackSiteUsageAction('workbook_revision_conflict');
      showErrors([
        'This workbook changed after you opened it. Reopen it and review the latest saved version before submitting.',
      ]);
      return;
    }
    trackSiteUsageAction(
      !advance ? 'workbook_draft_save'
        : stopping ? 'workbook_submit_stopped'
          : run.stage === 'survey' ? 'workbook_submit_survey'
            : run.stage === 'assessment' ? 'workbook_submit_assessment'
              : 'workbook_submit_job_sheet'
    );
    busy.current = true;
    setSaving(true);
    setErrors([]);
    try {
      await queue.current.catch(() => {});
      await (stopping ? onStop : advance ? onAdvance : onSave)(result.patch);
      setDirty(false);
      setRecovery(null);
      const saved = { ...run, ...result.patch };
      baseline.current = token(saved);
      if (storageKey) await deleteWorkshopDraft(storageKey).catch(() => {});
      setDraft(blankRows(saved));
      setStatus(stopping ? 'Stopped work recorded.' : advance ? 'Stage submitted.' : 'Saved to FFTS.');
    } catch (e) {
      showErrors([
        e instanceof Error
          ? e.message
          : 'Could not save to FFTS. Your entered values are still here.',
      ]);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  const heading =
    run.stage === 'survey'
      ? 'Site survey'
      : run.stage === 'assessment'
        ? 'Day-of-work assessment'
        : 'Job sheet';
  const nextLabel =
    run.stage === 'survey'
      ? 'Submit survey'
      : run.stage === 'assessment'
        ? (draft.answers._stop?.[0]?.requested === true ? 'Record unable to proceed' : 'Submit assessment')
        : 'Issue job sheet';
  return (
    <MediaPendingContext.Provider value={(delta) => setPendingMedia((n) => Math.max(0, n + delta))}>
      <section aria-label={heading} className="min-w-0 space-y-5">
        {recovery && (
          <div
            className="flex flex-wrap items-center gap-3 rounded-md border border-slate-700 bg-slate-800 p-3"
            role="status"
          >
            <span className="text-sm">There is an unsent draft on this device.</span>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                trackSiteUsageAction('workbook_recovery_restore');
                edit(recovery);
                setRecovery(null);
              }}
            >
              Restore draft
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                trackSiteUsageAction('workbook_recovery_discard');
                setRecovery(null);
                void deleteWorkshopDraft(storageKey).catch(() => {});
              }}
            >
              Discard device draft
            </Button>
          </div>
        )}
        {!online && (
          <p role="status" className="rounded-md border border-slate-700 p-3 text-sm">
            Offline. Continue your draft here and reconnect to submit it to FFTS.
          </p>
        )}
        {errors.length > 0 && (
          <div
            ref={feedback}
            tabIndex={-1}
            role="alert"
            className="rounded-md border border-red-500/70 p-3 text-sm"
          >
            <strong>Check these entries</strong>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {errors.map((v, i) => (
                <li key={i}>{v}</li>
              ))}
            </ul>
          </div>
        )}
        <div ref={formRef} tabIndex={-1} className="space-y-4 outline-none">
          {run.stage === 'survey' && section ? (
            <>
              <div className="grid min-w-0 gap-1 sm:max-w-md">
                <label className="text-sm font-medium" htmlFor={sectionSelect}>
                  Survey worksheet
                </label>
                <select
                  id={sectionSelect}
                  disabled={pendingMedia > 0}
                  className={control}
                  value={section.id}
                  onChange={(e) =>
                    changeSection(sections.findIndex((s) => s.id === e.target.value))
                  }
                >
                  {sections.map((s, i) => (
                    <option key={s.id} value={s.id}>
                      {i + 1}. {s.title}
                    </option>
                  ))}
                </select>
              </div>
              <fieldset disabled={frozen || saving} className="min-w-0 space-y-4">
                <legend className="pb-3 text-lg font-semibold">{section.title}</legend>
                {rows.map((row, rowIndex) => {
                  const inherited = inheritedAnswers(state, section.id);
                  const values = {
                    ...inherited,
                    ...visibleAnswers(section.fields, row, inherited),
                  };
                  const fields = section.fields.filter((f) => isVisible(f, values));
                  const rowId = String(row._rowId ?? rowIndex);
                  return (
                    <div
                      key={rowId}
                      className="min-w-0 space-y-4 rounded-lg border border-slate-700 bg-slate-900 p-4 sm:p-5"
                    >
                      {section.repeatable && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-base font-semibold">Entry {rowIndex + 1}</h3>
                          {!frozen &&
                            (deleteId === rowId ? (
                              <div className="flex flex-wrap gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setDeleteId('')}
                                >
                                  Keep entry
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => {
                                    trackSiteUsageAction(section.id === 'risks' ? 'workbook_risk_remove' : 'workbook_entry_remove');
                                    changeRows(
                                      section.id,
                                      rows.filter((_, i) => i !== rowIndex)
                                    );
                                    setDeleteId('');
                                  }}
                                >
                                  Confirm removal
                                </Button>
                              </div>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                aria-label={'Remove entry ' + (rowIndex + 1)}
                                onClick={() => setDeleteId(rowId)}
                              >
                                <Trash2 />
                                Remove
                              </Button>
                            ))}
                        </div>
                      )}
                      {fields.map((field) => (
                        <FieldInput
                          key={field.id}
                          field={field}
                          hospitalOptions={hospitalOptions}
                          value={row[field.id]}
                          onChange={(v) => {
                            if (section.id === 'risks') trackSiteUsageAction('workbook_risk_edit');
                            changeRows(
                              section.id,
                              rows.map((r, i) => (i === rowIndex ? { ...r, [field.id]: v } : r))
                            );
                          }}
                        />
                      ))}
                    </div>
                  );
                })}
                {section.repeatable && !frozen && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => {
                      trackSiteUsageAction(section.id === 'risks' ? 'workbook_risk_add' : 'workbook_entry_add');
                      changeRows(section.id, [...rows, { _rowId: crypto.randomUUID() }]);
                    }}
                  >
                    <Plus />
                    Add entry
                  </Button>
                )}
              </fieldset>
              <nav
                aria-label="Survey worksheets"
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <Button
                  type="button"
                  variant="outline"
                  disabled={index === 0 || pendingMedia > 0}
                  onClick={() => changeSection(index - 1)}
                >
                  <ChevronLeft />
                  Previous worksheet
                </Button>
                {index < sections.length - 1 && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pendingMedia > 0}
                    onClick={() => changeSection(index + 1)}
                  >
                    Next worksheet
                    <ChevronRight />
                  </Button>
                )}
              </nav>
            </>
          ) : (
            <VisitWorksheet
              run={state}
              hospitalOptions={hospitalOptions}
              disabled={frozen || saving}
              canSetJobResult={canSetJobResult}
              onChange={(patch) => edit({ ...draft, ...patch })}
            />
          )}
        </div>
        <div className="sticky bottom-0 z-10 flex flex-col items-stretch justify-between gap-2 sm:flex-row sm:items-center sm:gap-3 rounded-lg border border-slate-700 bg-slate-900 p-3 shadow">
          <span role="status" aria-live="polite" className="text-sm text-slate-300">
            {frozen ? 'Read only' : status || (!dirty ? 'Saved to FFTS.' : 'Changes pending.')}
          </span>
          {!frozen && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={saving || pendingMedia > 0 || !online || !storageReady}
                onClick={() => void persist(false)}
              >
                <Save />
                Save draft
              </Button>
              <Button
                type="button"
                className="min-h-11 bg-brand-yellow text-slate-950 hover:bg-brand-yellow-hover focus-visible:ring-brand-yellow"
                disabled={saving || pendingMedia > 0 || !online || !storageReady}
                onClick={() => void persist(true)}
              >
                {saving ? 'Saving…' : nextLabel}
              </Button>
            </div>
          )}
        </div>
      </section>
    </MediaPendingContext.Provider>
  );
}
