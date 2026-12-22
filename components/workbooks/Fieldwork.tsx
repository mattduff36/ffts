'use client';
import { PanelLoader } from '@/components/ui/panel-loader';

import { dailyDefaults } from '@/lib/workbooks/daily';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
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
import { PhotoRun } from './PhotoViewer';
import { FieldInput, MediaPendingContext, control } from './FieldInputs';
import { VisitWorksheet } from './VisitWorksheet';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';
import type { ValidationIssue } from '@/lib/workbooks/validation';
import type { WorkbookDraftCursor } from '@/lib/workbooks/run-draft';
import { focusWorkbookControl, restoreWorkbookScroll, workbookScrollTop } from '@/lib/client/workbook-scroll';
import { WorkbookValidation, ValidationScope, validationTarget } from './ValidationFeedback';
import { useWorkbookPrivateDraft } from './useWorkbookPrivateDraft';
import { useWorkbookLeaveGuard } from './useWorkbookLeaveGuard';
import { WorkbookRequestError } from './Library';

interface Props {
  run: WorkbookRun;
  onSave: (patch: Partial<WorkbookRun>, draftVersion?: number) => Promise<void>;
  onAdvance: (patch: Partial<WorkbookRun>, draftVersion?: number) => Promise<void>;
  onStop: (patch: Partial<WorkbookRun>, draftVersion?: number) => Promise<void>;
  onReload?: () => Promise<void>;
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
      if (!answers[section.id] || (!section.repeatable && !answers[section.id].length))
        answers[section.id] = [{ _rowId: crypto.randomUUID() }];
    }
  return { answers, outcome: run.outcome };
}

export default function Fieldwork(props: Props) {
  return (
    <Runner key={[props.run.id, props.run.stage, props.ownerId ?? 'guest'].join(':')} {...props} />
  );
}
function Runner({ run, onSave, onAdvance, onStop, onReload, readOnly = false, focusOnOpen, canSetJobResult, ownerId, hospitalOptions = [] }: Props) {
  const frozen = readOnly || run.stage === 'complete' || run.stage === 'stopped';
  const [draft, setDraft] = useState(() => blankRows(run));
  const [pendingMedia, setPendingMedia] = useState(0);
  const [dirty, setDirty] = useState(false),
    [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(''),
    [errors, setErrors] = useState<string[]>([]);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [sectionIndex, setSectionIndex] = useState(0);
  const [recovery, setRecovery] = useState<{ draft: typeof draft; cursor?: WorkbookDraftCursor; base: string; revision?: number } | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [deleteId, setDeleteId] = useState('');
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const formRef = useRef<HTMLDivElement>(null);
  const sectionId = useRef('');
  const cursor = () => ({
    sectionId: sectionId.current,
    scrollTop: formRef.current ? workbookScrollTop(formRef.current) : 0,
  });
  const privateDraft = useWorkbookPrivateDraft({
    run, value: draft, dirty, enabled: Boolean(ownerId) && !frozen,
    blocked: saving || pendingMedia > 0, cursor,
  });
  const [pendingFocus, requestFocus] = useState<ValidationIssue | 'top' | WorkbookDraftCursor | null>(null);
  useEffect(() => {
    const target = pendingFocus;
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      if ('scrollTop' in Object(target)) {
        if (formRef.current) restoreWorkbookScroll(formRef.current, (target as WorkbookDraftCursor).scrollTop);
      } else {
        const element = target === 'top' ? formRef.current :
          document.getElementById(validationTarget(target as ValidationIssue)) ??
          document.getElementById(validationTarget({ ...(target as ValidationIssue), fieldId: undefined })) ??
          document.getElementById(validationTarget({ sectionId: (target as ValidationIssue).sectionId })) ?? formRef.current;
        if (element) {
          const control = element.querySelector<HTMLElement>('input:not(:disabled),textarea:not(:disabled),select:not(:disabled)') ??
            element.querySelector<HTMLElement>('button:not(:disabled)') ?? element;
          focusWorkbookControl(target === 'top' ? element : control);
        }
      }
      requestFocus(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingFocus]);
  useEffect(() => {
    if (focusOnOpen && formRef.current) focusWorkbookControl(formRef.current);
  }, [focusOnOpen]);
  const feedback = useRef<HTMLDivElement>(null);
  const sectionSelect = useId();
  const storageKey =
    ownerId && !frozen
      ? ['ffts-workbooks', ownerId, run.id, run.stage, run.template.version].join(':')
      : '';
  const enteredRun = useRef(run);
  const token = (r: WorkbookRun) => JSON.stringify([r.stage, r.answers, r.outcome, r.safetyChecks]);
  const baseRevision = useRef(run.revision);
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
      void getWorkshopDraft<{ draft: typeof draft; base: string; revision?: number; cursor?: WorkbookDraftCursor }>(storageKey)
        .then((record) => {
          if (
            alive &&
            record &&
            record.ownerId === ownerId
          )
            setRecovery(record.payload);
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
          payload: { base: baseline.current, revision: baseRevision.current, draft, cursor: cursor() },
        })
      )
      .then(() => {
        if (valid) setStatus('Device recovery copy saved.');
      })
      .catch(() => {
        if (valid) setStatus('Device storage is unavailable. Save to FFTS before leaving.');
      });
    return () => {
      valid = false;
    };
  }, [dirty, storageKey, ownerId, draft, storageReady, saving]);
  const positionSave = useRef<() => void>(() => {});
  positionSave.current = () => {
    if (!dirty || saving || pendingMedia || !storageReady || !storageKey || recovery || privateDraft.recovery) return;
    queue.current = queue.current.catch(() => undefined).then(() => saveWorkshopDraft({
      id: storageKey, ownerId, kind: 'workbook',
      payload: { base: baseline.current, revision: baseRevision.current, draft, cursor: cursor() },
    })).catch(() => setStatus('Device storage is unavailable. Save your private draft before leaving.'));
    if (privateDraft.phase === 'saved') void privateDraft.savePosition().catch(() => undefined);
  };
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => positionSave.current(), 800);
    };
    document.addEventListener('scroll', schedule, true);
    schedule();
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('scroll', schedule, true);
    };
  }, [sectionIndex]);
  useEffect(() => {
    if (!dirty && !saving && run !== enteredRun.current) {
      enteredRun.current = run;
      baseline.current = token(run);
      baseRevision.current = run.revision;
      setDraft(blankRows(run));
    }
  }, [run, dirty, saving]);

  function edit(next: typeof draft) {
    setDraft(next);
    setDirty(true);
    setErrors([]);
    setIssues([]);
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
  const incomplete = useMemo(() => new Set(run.stage === 'survey' ?
    prepareWorkbookPatch(run, draft, true).issues.map(issue => issue.sectionId) : []), [run, draft]);
  const visibleIds = sections.map(value => value.id).join('|');
  const previousIds = useRef(visibleIds);
  const [added, setAdded] = useState('');
  useEffect(() => {
    const prior = previousIds.current.split('|');
    previousIds.current = visibleIds;
    if (previousIds.current === prior.join('|')) return;
    setAdded(run.template.sections.filter(s => visibleIds.split('|').includes(s.id) && !prior.includes(s.id))
      .map(s => s.title).join(', '));
  }, [visibleIds, run.template.sections]);
  const index = Math.min(sectionIndex, Math.max(0, sections.length - 1));
  const section = sections[index];
  sectionId.current = section?.id ?? '';
  useEffect(() => { setAdded(''); }, [section?.id]);
  const rows = section ? (draft.answers[section.id] ?? []) : [];
  function changeRows(sectionKey: string, next: AnswerRow[]) {
    edit({ ...draft, answers: { ...draft.answers, [sectionKey]: next } });
  }
  function changeSection(i: number) {
    trackSiteUsageAction('workbook_section_change');
    setSectionIndex(i);
    setDeleteId('');
    requestFocus('top');
  }
  function showErrors(messages: string[], details: ValidationIssue[] = []) {
    setErrors(messages);
    setIssues(details);
    requestAnimationFrame(() => feedback.current?.focus());
  }
  function goToIssue(issue: ValidationIssue) {
    const targetIndex = sections.findIndex((s) => s.id === issue.sectionId);
    if (targetIndex >= 0) setSectionIndex(targetIndex);
    requestFocus({ ...issue });
  }
  async function discardPrivate() {
    if (busy.current || pendingMedia) throw new Error('Wait for the current operation to finish.');
    busy.current = true;
    setSaving(true);
    try {
      if (ownerId) await privateDraft.discard();
      await queue.current;
      if (storageKey) await deleteWorkshopDraft(storageKey);
      setDirty(false);
      setRecovery(null);
      setDraft(blankRows(run));
      baseline.current = token(run);
      baseRevision.current = run.revision;
    } finally { busy.current = false; setSaving(false); }
  }
  const leaveDialog = useWorkbookLeaveGuard({
    id: storageKey || run.id,
    dirty: !frozen && (dirty || pendingMedia > 0 || saving || Boolean(recovery) || Boolean(privateDraft.recovery)),
    save: async () => {
      if (busy.current || pendingMedia) throw new Error('Wait for the current operation to finish.');
      if (recovery) throw new Error('Restore or discard your device recovery copy first.');
      if (ownerId) await privateDraft.save();
      else await onSave(draft);
      await queue.current;
    },
    discard: discardPrivate,
  });
  async function persist(advance: boolean) {
    if (busy.current || frozen || pendingMedia > 0) return;
    const stopping = advance && run.stage === 'assessment' && draft.answers._stop?.[0]?.requested === true;
    const result = prepareWorkbookPatch(run, draft, advance, stopping);
    if (result.errors.length) {
      trackSiteUsageAction('workbook_validation_failed');
      showErrors(result.errors, result.issues);
      return;
    }
    if (dirty && (baseline.current !== token(run) || baseRevision.current !== run.revision)) {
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
      await privateDraft.beginCommit();
      await (stopping ? onStop : advance ? onAdvance : onSave)(result.patch, privateDraft.version());
      privateDraft.committed();
      setDirty(false);
      setRecovery(null);
      const saved = { ...run, ...result.patch };
      baseline.current = token(saved);
      let cleanupFailed = false;
      if (storageKey) await deleteWorkshopDraft(storageKey).catch(() => { cleanupFailed = true; });
      setDraft(blankRows(saved));
      setStatus(cleanupFailed ? 'Saved to FFTS, but the old device recovery copy could not be removed.' :
        stopping ? 'Stopped work recorded.' : advance ? 'Stage submitted.' : 'Saved to FFTS.');
    } catch (e) {
      showErrors([
        e instanceof Error
          ? e.message
          : 'Could not save to FFTS. Your entered values are still here.',
      ], e instanceof WorkbookRequestError ? e.issues : []);
    } finally {
      privateDraft.endCommit();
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
    <PhotoRun.Provider value={run.id}><MediaPendingContext.Provider value={(delta) => setPendingMedia((n) => Math.max(0, n + delta))}>
      <WorkbookValidation.Provider value={{ issues, sectionId: run.stage === 'assessment' ? '_assessment' : '_jobSheet' }}>
      <section aria-label={heading} className="min-w-0 space-y-5">
        {leaveDialog}
        {!frozen && !privateDraft.ready && (
          <div>
            {privateDraft.error ? <p role="alert">{privateDraft.error}</p> : <PanelLoader message="Opening your private draft..." />}
            {privateDraft.error && <Button variant="outline" onClick={() => void privateDraft.load()}>Retry opening draft</Button>}
          </div>
        )}
        {privateDraft.recovery && (
          <div className="space-y-3 rounded-md border border-slate-700 p-3" role="status">
            <p>{!privateDraft.recovery.value ? 'The saved private copy was discarded or submitted in another tab. Your current input is retained.' :
              privateDraft.recoveryMatches ? 'You have a private draft saved to FFTS.' : 'Your private draft is based on an older workbook or visit. Review the retained edits; do not reuse old signatures.'}</p>
            {recovery && <p>There is also a device copy below. Review both; restoring one replaces the other recovery copy with your chosen edits.</p>}
            {privateDraft.recovery.value && <details><summary>Review retained edits</summary><pre className="max-h-60 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(privateDraft.recovery.value, null, 2)}</pre></details>}
            {privateDraft.recoveryMatches && privateDraft.recovery.value && <Button variant="outline" onClick={() => {
              const saved = privateDraft.recovery!;
              edit({ ...saved.value!, answers: { ...run.answers, ...saved.value!.answers } });
              const at = sections.findIndex((s) => s.id === saved.cursor.sectionId);
              if (at >= 0) setSectionIndex(at);
              requestFocus({ ...saved.cursor });
              privateDraft.acceptRecovery();
            }}>Restore private draft</Button>}
            {!privateDraft.recovery.value && privateDraft.recoveryMatches && <Button variant="outline"
              onClick={() => privateDraft.acceptRecovery()}>Keep my current input</Button>}
            <Button variant="outline" onClick={() => void privateDraft.discard().catch((e: Error) => showErrors([e.message]))}>Discard private draft</Button>
          </div>
        )}
        {recovery && (
          <div
            className="flex flex-wrap items-center gap-3 rounded-md border border-slate-700 bg-slate-800 p-3"
            role="status"
          >
            <span className="text-sm">{recovery.base === baseline.current && (recovery.revision === undefined || recovery.revision === run.revision) ? 'There is an unsent draft on this device.' : 'This device recovery copy is based on an older workbook. Review it before discarding; old signatures must not be reused.'}</span>
            <details><summary>Review device edits</summary><pre className="max-h-60 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(recovery.draft, null, 2)}</pre></details>
            {recovery.base === baseline.current && (recovery.revision === undefined || recovery.revision === run.revision) && <Button
              type="button"
              variant="outline"
              onClick={() => {
                trackSiteUsageAction('workbook_recovery_restore');
                if (privateDraft.recovery) privateDraft.acceptRecovery();
                edit(recovery.draft);
                const at = sections.findIndex((s) => s.id === recovery.cursor?.sectionId);
                if (at >= 0) setSectionIndex(at);
                requestFocus(recovery.cursor ? { ...recovery.cursor } : null);
                setRecovery(null);
              }}
            >
              Restore draft
            </Button>}
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                trackSiteUsageAction('workbook_recovery_discard');
                void deleteWorkshopDraft(storageKey).then(() => setRecovery(null))
                  .catch(() => showErrors(['The device draft could not be discarded. Try again.']));
              }}
            >
              Discard device draft
            </Button>
          </div>
        )}
        {!online && (
          <p role="status" className="rounded-md border border-slate-700 p-3 text-sm">
            Connection unavailable. Your device recovery copy is not a submission. Reconnect to save to FFTS.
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
              {[...issues, ...errors.filter((message) => !issues.some((issue) => issue.message === message))
                .map((message) => ({ message, sectionId: '' }))].map((issue, i) => (
                <li key={i}>{issue.sectionId ? <button type="button" className="text-left underline" onClick={() => goToIssue(issue)}>{issue.message}</button> : issue.message}</li>
              ))}
            </ul>
          </div>
        )}
        <div ref={formRef} role="region" aria-label="Workbook worksheet" tabIndex={-1} className="space-y-4 outline-none">
          {run.stage === 'survey' && section ? (
            <>
              <div className="space-y-1 text-sm">
                <p aria-live="polite">{sections.filter(s => !incomplete.has(s.id)).length} of {sections.length} worksheets complete</p>
                {added && !added.includes(section.title) && <p role="status" className="text-amber-200">Worksheet added · {added}</p>}
                {!frozen && <p className="text-slate-300">{ownerId && 'Private drafts are visible only to you. '}Save to workbook shares your answers with authorised colleagues. Submit survey locks your answers.</p>}
              </div>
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
                      {i + 1}. {s.title}{!incomplete.has(s.id) && ' ✓'}{issues.some((issue) => issue.sectionId === s.id) ? ` (${issues.filter((issue) => issue.sectionId === s.id).length} errors)` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <fieldset id={validationTarget({ sectionId: section.id })} tabIndex={-1} disabled={frozen || saving || !privateDraft.ready || Boolean(privateDraft.recovery) || Boolean(recovery)} className="min-w-0 space-y-4 outline-none">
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
                    <ValidationScope key={rowId} sectionId={section.id} rowId={rowId}><div
                      key={rowId}
                      className="min-w-0 space-y-4 rounded-lg border border-slate-700 bg-slate-900 p-4 sm:p-5"
                    >
                      {section.repeatable && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-base font-semibold">{String(row['item-description'] || row['risk'] || `Entry ${rowIndex + 1}`)}</h3>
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
                      {fields.map((field) => {
                        const heading = section.id === 'site-assessment' ? ({
                          'nearest-ae': 'Welfare and access', height: 'Working method and access equipment',
                          'site-risks': 'Risks, permissions and wildlife',
                        } as Record<string, string>)[field.id] : undefined;
                        return <div key={field.id} className="space-y-2">
                        {heading && <h4 className="border-b border-slate-600 pb-2 font-semibold">{heading}</h4>}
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
                        </div>;
                      })}
                    </div></ValidationScope>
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
              disabled={frozen || saving || !privateDraft.ready || Boolean(privateDraft.recovery) || Boolean(recovery)}
              canSetJobResult={canSetJobResult}
              onChange={(patch) => edit({ ...draft, ...patch })}
            />
          )}
        </div>
        {!frozen && (privateDraft.error || privateDraft.conflict) && <div role="alert" className="rounded-lg border border-red-500/70 p-3 text-sm">
          {privateDraft.error || 'Review the changed private draft before continuing.'} Your entered values are retained.
          {privateDraft.conflict ? <>
            <details><summary>Review my current edits</summary><pre className="max-h-60 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(draft, null, 2)}</pre></details>
            <Button variant="outline" disabled={!onReload} onClick={() => void onReload?.().catch((e: Error) => showErrors([e.message]))}>Load latest workbook for review</Button>
            <Button variant="outline" onClick={() => void privateDraft.load()}>Review saved private draft</Button>
            <Button variant="outline" onClick={() => void discardPrivate().then(() => onReload?.()).catch((e: Error) => showErrors([e.message]))}>Discard my edits and use latest</Button>
          </> : <Button variant="outline" onClick={() => void privateDraft.save().catch(() => undefined)}>Retry private save</Button>}
        </div>}
        <div className="sticky bottom-0 z-10 flex flex-col items-stretch justify-between gap-2 sm:flex-row sm:items-center sm:gap-3 rounded-lg border border-slate-700 bg-slate-900 p-3 shadow">
          <span role="status" aria-live="polite" className="text-sm text-slate-300">
            {frozen ? 'Read only' : saving ? 'Saving workbook…' : privateDraft.phase === 'saving' ? 'Saving private draft…' :
              privateDraft.phase === 'error' ? 'Private draft not saved. Retry before leaving.' :
                dirty && privateDraft.phase === 'discarded' ? 'Private copy discarded. Current edits are not saved.' :
                dirty && !ownerId ? 'Unsaved changes. Save before leaving.' :
                dirty && privateDraft.phase === 'saved' ? 'Private draft saved to FFTS. Not submitted.' :
                  status || (!dirty ? 'Saved to FFTS.' : 'Changes pending.')}
          </span>
          {!frozen && (
            <div className="flex flex-wrap justify-end gap-2">
              {ownerId && <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={saving || pendingMedia > 0 || !online || !storageReady || !privateDraft.ready || Boolean(privateDraft.recovery) || Boolean(recovery)}
                onClick={() => void privateDraft.save().catch(() => undefined)}
              >
                Save private draft
              </Button>}
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={saving || pendingMedia > 0 || !online || !storageReady || !privateDraft.ready || Boolean(privateDraft.recovery) || Boolean(recovery)}
                onClick={() => void persist(false)}
              >
                <Save />
                Save to workbook
              </Button>
              <Button
                type="button"
                className="min-h-11 bg-brand-yellow text-slate-950 hover:bg-brand-yellow-hover focus-visible:ring-brand-yellow"
                disabled={saving || pendingMedia > 0 || !online || !storageReady || !privateDraft.ready || Boolean(privateDraft.recovery) || Boolean(recovery)}
                onClick={() => void persist(true)}
              >
                {saving ? 'Saving…' : nextLabel}
              </Button>
            </div>
          )}
        </div>
        {errors.length > 0 && <p className="text-sm text-red-300">Not submitted. Resolve {issues.length || errors.length} highlighted issue(s) above and try again.</p>}
      </section>
      </WorkbookValidation.Provider>
    </MediaPendingContext.Provider></PhotoRun.Provider>
  );
}
