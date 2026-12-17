'use client';

import { SafetyFollowup } from './SafetyFollowup';
import { currentSafety, failedSafetyFields } from '@/lib/workbooks/safety';
import { PhotoButton } from './PhotoViewer';
import { Button } from '@/components/ui/button';
import { arrangeRisks, dailyGroups, leadDeclaration, riskNumbers } from '@/lib/workbooks/daily';
import { CalendarDays, FileCheck2 } from 'lucide-react';
import type { WorkbookRun } from '@/lib/workbooks/model';
import {
  incompleteJob,
  isJobResult,
  jobResults,
  readyToInvoice,
} from '@/lib/workbooks/job-results';
import { isVisible } from '@/lib/workbooks/template';
import {
  completionItems,
  customerStatuses,
  galleryValue,
  inheritedAnswers,
  outcomes,
  textValue,
  visibleAnswers,
  type AnswerRow,
} from '@/lib/workbooks/validation';
import { FieldInput, PhotoGallery } from './FieldInputs';
import { AnswerChoices as Choice } from './AnswerChoices';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';
import { FieldFeedback, ValidationScope, WorkbookValidation } from './ValidationFeedback';
import { useContext } from 'react';

interface Props {
  run: WorkbookRun;
  disabled: boolean;
  canSetJobResult: boolean;
  hospitalOptions?: string[];
  onChange: (update: { answers: WorkbookRun['answers']; outcome: WorkbookRun['outcome'] }) => void;
}
export function SurveyEvidence({ run }: { run: WorkbookRun }) {
  return (
    <details className="rounded-lg border border-slate-700 bg-slate-900">
      <summary className="cursor-pointer rounded-md px-4 py-3 text-sm font-medium focus-visible:outline focus-visible:outline-ring">
        View survey observations
      </summary>
      <div className="space-y-4 border-t border-slate-700 p-4">
        {run.template.sections.map((section) => {
          const prior = inheritedAnswers(run, section.id);
          const rows = (run.answers[section.id] ?? [])
            .map((row, index) => {
              const effective = { ...prior, ...visibleAnswers(section.fields, row, prior) };
              const fields = section.fields.filter(
                (f) =>
                  f.audience !== 'internal' &&
                  f.type !== 'signature' &&
                  isVisible(f, effective) &&
                  row[f.id] !== undefined &&
                  row[f.id] !== ''
              );
              if (!fields.length) return null;
              return (
                <div className="space-y-1" key={String(row._rowId ?? index)}>
                  {section.repeatable && <p className="text-xs font-semibold">Entry {index + 1}</p>}
                  <dl className="space-y-2">
                    {fields.map((f) => (
                      <div key={f.id}>
                        <dt className="text-xs text-slate-300">{f.label}</dt>
                        <dd className="break-words text-sm">
                          {f.type === 'photo' ? (
                            <div className="flex flex-wrap gap-2">
                              {galleryValue(row[f.id]).map((p, index) => (
                                <figure key={p.id}>
                                  <PhotoButton photos={galleryValue(row[f.id])} index={index} small />
                                  {p.caption && <figcaption>{p.caption}</figcaption>}
                                </figure>
                              ))}
                            </div>
                          ) : Array.isArray(row[f.id]) ? (
                            (row[f.id] as unknown[]).map(textValue).join(', ')
                          ) : (
                            textValue(row[f.id])
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              );
            })
            .filter(Boolean);
          return (
            rows.length > 0 && (
              <section key={section.id} className="space-y-2">
                <h3 className="font-semibold">{section.title}</h3>
                {rows}
              </section>
            )
          );
        })}
      </div>
    </details>
  );
}

export function VisitWorksheet({ run, disabled, canSetJobResult, onChange, hospitalOptions = [] }: Props) {
  const { issues } = useContext(WorkbookValidation);
  const assessment = run.stage === 'assessment' || run.stage === 'stopped';
  const stop = run.answers._stop?.[0] ?? {};
  const stopping = stop.requested === true || run.stage === 'stopped';
  function clearSignatures(value: AnswerRow) {
    const next = { ...value };
    for (const id of Object.keys(next))
      if (id === 'signature' || id === 'acknowledged' || /^operator(Ack|Sign)/.test(id)) delete next[id];
    return next;
  }
  function updateStop(id: string, value: unknown) {
    const next = { ...stop, [id]: value };
    if (id !== 'signature') delete next.signature;
    if (!['signature', 'acknowledged'].includes(id)) delete next.acknowledged;
    onChange({ answers: { ...run.answers, _stop: [next] }, outcome: id === 'requested' ? '' : run.outcome });
  }
  const key = assessment ? '_assessment' : '_jobSheet';
  const row = run.answers[key]?.[0] ?? {};
  const numbers = riskNumbers(row);
  function applyRisks(next: AnswerRow) {
    trackSiteUsageAction('workbook_risk_edit');
    const updated = assessment ? clearSignatures(next) : { ...next };
    if (!assessment) delete updated.signature;
    onChange({ answers: { ...run.answers, [key]: [updated] }, outcome: run.outcome });
  }
  function reorder(from: number, to: number) {
    const order = [...numbers];
    order.splice(to, 0, ...order.splice(from, 1));
    applyRisks(arrangeRisks(row, order));
  }
  const risks = (
    <section aria-label="Additional risks" className="min-w-0 space-y-3">
      <h3 className="font-semibold">{assessment ? 'Additional risks today' : 'Risks identified during work'}</h3>
      <p className="text-sm text-slate-300">Record each risk separately. Enter one control measure per line.</p>
      {numbers.map((n, i) => (
        <fieldset key={textValue(row['riskId' + n]) || n} className="min-w-0 space-y-3 rounded-lg border border-slate-700 bg-slate-950/40 p-3">
          <legend className="px-1 font-medium">Risk {n}</legend>
          {([['hazard', 'Risk description', 'textarea'], ['control', 'Control measures', 'textarea'],
            ['riskAction', 'Action taken or resolution', 'textarea'], ['riskPhoto', 'Risk photos', 'photo']] as const).map(([prefix, label, type]) => (
            <FieldInput key={prefix} field={{ id: prefix + n, label: label + ' ' + n, type,
              required: prefix === 'hazard' || prefix === 'control' }}
              value={row[prefix + n]} onChange={(value) => applyRisks({ ...row, [prefix + n]: value })} />
          ))}
          {!disabled && <div className="flex flex-wrap gap-2">
            {i > 0 && <Button type="button" variant="outline" className="min-h-11" aria-label={'Move risk ' + n + ' up'} onClick={() => reorder(i, i - 1)}>Move up</Button>}
            {i < numbers.length - 1 && <Button type="button" variant="outline" className="min-h-11" aria-label={'Move risk ' + n + ' down'} onClick={() => reorder(i, i + 1)}>Move down</Button>}
            <Button type="button" variant="outline" className="min-h-11" onClick={() => {
              if (window.confirm('Remove risk ' + n + ' and its photos from this draft?'))
                applyRisks(arrangeRisks(row, numbers.filter((id) => id !== n)));
            }}>Remove risk {n}</Button>
          </div>}
        </fieldset>
      ))}
      {!disabled && <Button className="min-h-11" variant="outline" type="button"
        onClick={() => applyRisks(arrangeRisks(row, [...numbers, 0]))}>
        {numbers.length ? 'Add another risk' : 'Add risk'}
      </Button>}
    </section>
  );
  const setRow = (id: string, value: unknown) => {
    if (assessment && (['changed', 'risks', 'controls', 'safeToday', 'rigging', 'terrain', 'water', 'riskDocs', 'coshh'].includes(id)
      || /^(addRisk|hazard|control)\d+$/.test(id))) trackSiteUsageAction('workbook_risk_edit');
    const next = { ...row, [id]: value };
    if (assessment) {
      if (['dailyAccess', 'dailyHospital', 'dailyWelfare'].includes(id)) delete next.confirmedSite;
      const operator = /^operator(Name|Ack)(\d+)$/.exec(id);
      if (operator) {
        delete next.signature;
        delete next.acknowledged;
        delete next['operatorSign' + operator[2]];
        if (operator[1] === 'Name') delete next['operatorAck' + operator[2]];
      } else if (id !== 'signature' && !id.startsWith('operatorSign')) {
        delete next.signature;
        if (id !== 'acknowledged') delete next.acknowledged;
        if (!['lead', 'acknowledged'].includes(id)) {
          for (const key of Object.keys(next))
            if (/^operator(Ack|Sign)/.test(key)) delete next[key];
        }
      }
    }
    const pending = [...(run.answers._safetyFailed ?? [])];
    if (assessment) {
      for (const field of failedSafetyFields(next)) {
        if (!pending.some((p) => p.fieldId === field.id)) pending.push({
          fieldId: field.id,
          afterFailure: currentSafety(run).find((c) => c.fieldId === field.id)?.failure ?? 0,
        });
      }
    }
    onChange({ answers: { ...run.answers, [key]: [next], _safetyFailed: pending }, outcome: run.outcome });
  };
  const single = (
    id: string,
    label: string,
    type: 'text' | 'textarea' | 'number' | 'signature' = 'text',
    required = false
  ) => (
    <FieldInput
      key={id}
      field={{ id, label, type, required }}
      value={row[id]}
      onChange={(v) => setRow(id, v)}
    />
  );
  const items = completionItems(run);
  const completions = run.answers._completion ?? [];
  function updateItem(item: (typeof items)[number], changes: AnswerRow) {
    const next = items.map((it) => {
      const existing =
        completions.find(
          (r) => r.sourceRowId === it.sourceRowId && r.sourceSection === it.sourceSection
        ) ?? {};
      return {
        ...it,
        ...existing,
        ...(it.sourceRowId === item.sourceRowId && it.sourceSection === item.sourceSection
          ? changes
          : {}),
      };
    });
    onChange({ answers: { ...run.answers, _completion: next }, outcome: run.outcome });
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {run.stage === 'stopped' ? 'Work stopped / unable to proceed' : assessment ? 'Day-of-work assessment' : 'Job sheet'}
        </h2>
        {run.visitDate && (
          <p className="inline-flex items-center gap-2 text-sm text-slate-300">
            <CalendarDays className="size-4" />
            {new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(
              new Date(run.visitDate + 'T12:00:00Z')
            )}
          </p>
        )}
      </div>
      <SurveyEvidence run={run} />
      {assessment && (
        <ValidationScope sectionId="_stop"><fieldset aria-label="Stopped work record" disabled={disabled} className="min-w-0 space-y-4 rounded-lg border border-slate-700 bg-slate-900 p-4">
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" checked={stopping} onChange={(e) => updateStop('requested', e.target.checked)} />
            Record work stopped / unable to proceed
          </label>
          {stopping && <>
            <p className="text-sm text-amber-200">This records an incomplete visit. It does not sign off safe work or mark the job ready to invoice.</p>
            <Choice fieldId="outcome" label="Stopped work job result (required)" value={run.outcome} options={[incompleteJob]}
              disabled={!canSetJobResult} onChange={(outcome) => onChange({ answers: { ...run.answers, _stop: [{ ...stop, signature: '', acknowledged: false }] }, outcome })} />
            {([['reason', 'Reason work stopped', 'textarea'], ['lead', 'Stopped work visit lead', 'text']] as const).map(([id, label, type]) => (
              <FieldInput key={id} field={{ id, label, type, required: true }} value={stop[id]} onChange={(v) => updateStop(id, v)} />
            ))}
            <FieldInput field={{ id: 'officeDiscussion', label: 'Office discussion (optional)', type: 'textarea' }}
              value={stop.officeDiscussion} onChange={(v) => updateStop('officeDiscussion', v)} />
            <FieldFeedback fieldId="acknowledged"><label className="flex min-h-11 items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1" checked={stop.acknowledged === true}
                onChange={(e) => updateStop('acknowledged', e.target.checked)} />
              I confirm this records the work stopping and the reasons above.
            </label></FieldFeedback>
            <FieldInput field={{ id: 'signature', label: 'Stopped work signature', type: 'signature', required: true }}
              value={stop.signature} onChange={(v) => updateStop('signature', v)} />
          </>}
        </fieldset></ValidationScope>
      )}
      <SafetyFollowup run={run} disabled={disabled} canReassess={canSetJobResult} stopping={stopping}
        onChange={(notes) => onChange({ answers: { ...run.answers, _safetyFollowup: notes,
          _assessment: [clearSignatures(row)], _stop: [{ ...stop, signature: '', acknowledged: false }] }, outcome: run.outcome })} />
      <fieldset disabled={disabled} className="min-w-0 space-y-4">
        {assessment ? (
          <details open={!stopping} className="min-w-0">
          <summary className="cursor-pointer py-3 text-sm font-medium">{stopping ? 'Review assessment entries (not a sign-off)' : 'Assessment entries'}</summary>
          <div className="space-y-4 rounded-lg border border-slate-700 bg-slate-900 p-4 sm:p-5">
            {single('conditions', 'Current site conditions', 'textarea', true)}
            <Choice
              fieldId="changed"
              label="Have risks or conditions changed since the survey? (required)"
              value={row.changed}
              options={['Yes', 'No']}
              onChange={(v) => setRow('changed', v)}
            />
            {row.changed === 'Yes' && (
              <>
                {single('risks', 'Changed risks', 'textarea', true)}
                {single('controls', 'Control measures', 'textarea', true)}
              </>
            )}
            {run.answers['site-assessment']?.[0]?.['day-wildlife'] === 'Yes' && (
              <div className="space-y-3 rounded-md border border-slate-700 p-3">
                <h3 className="text-sm font-semibold">Wildlife assessment requested at survey</h3>
                <Choice
                  fieldId="wildlifeResult"
                  label="Wildlife assessment result (required)"
                  value={row.wildlifeResult}
                  options={['No new concerns observed', 'Controls required', 'Refer for review']}
                  onChange={(v) => setRow('wildlifeResult', v)}
                />
                {single('wildlifeNotes', 'Wildlife observations and controls', 'textarea', true)}
              </div>
            )}
            {run.visitCrew && (
              <p className="rounded-md border border-slate-700 p-3 text-sm" role="status">
                {run.visitCrew.length === 1 && run.visitCrew[0].id === run.assignedTo
                  ? 'Working alone: ' + run.visitCrew[0].name + '. Enter 0 other operators and complete your own assessment and signature.'
                  : 'Assigned operatives: ' + (run.visitCrew.map((person) => person.name).join(', ') || 'None — ask the office to assign this visit.')}
              </p>
            )}
            {dailyGroups(row).map(({ title, fields }) => (
              <fieldset key={title} className="min-w-0 space-y-4 border-t border-slate-700 pt-4">
                <legend className="pr-3 font-semibold">{title}{issues.some((issue) => issue.sectionId === '_assessment' && fields.some((field) => field.id === issue.fieldId)) ?
                  ` (${issues.filter((issue) => issue.sectionId === '_assessment' && fields.some((field) => field.id === issue.fieldId)).length} errors)` : ''}</legend>
                {title === 'Site hazards' && risks}
                {fields.map((field) => (
                  <FieldInput
                    key={field.id}
                    field={field}
                    outcomes={field.stop ? { pass: 'Yes', fail: field.stop } : undefined}
                    hospitalOptions={hospitalOptions}
                    value={row[field.id]}
                    onChange={(v) => setRow(field.id, v)}
                  />
                ))}
                {fields.some((f) => f.stop && row[f.id] === f.stop) && (
                  <p role="alert" className="text-sm text-amber-300">
                    This check prevents submission. Use Save to workbook to record it for safety follow-up; private autosave does not submit it.
                  </p>
                )}
              </fieldset>
            ))}
            {single('lead', 'Visit lead', 'text', true)}
            <FieldFeedback fieldId="acknowledged"><label className="flex min-h-11 items-start gap-3 rounded-md border border-slate-700 p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0"
                checked={row.acknowledged === true}
                onChange={(e) => setRow('acknowledged', e.target.checked)}
              />
              {leadDeclaration}
            </label></FieldFeedback>
            {single('signature', 'Visit lead signature', 'signature', true)}
          </div>
          </details>
        ) : (
          <>
            {risks}
            {items.length > 0 && (
              <section className="space-y-3" aria-label="Work item results">
                <h3 className="font-semibold">Work item results</h3>
                {items.map((item, index) => {
                  const result =
                    completions.find(
                      (r) =>
                        r.sourceRowId === item.sourceRowId && r.sourceSection === item.sourceSection
                    ) ?? {};
                  return (
                    <ValidationScope key={item.sourceRowId} sectionId="_completion" rowId={item.sourceRowId}><div
                      key={item.sourceRowId}
                      className="min-w-0 space-y-3 rounded-lg border border-slate-700 bg-slate-900 p-4"
                    >
                      <h4 className="break-words text-sm font-semibold">
                        {index + 1}. {item.description}
                      </h4>
                      <Choice
                        fieldId="result"
                        label={
                          'Result for item ' +
                          (index + 1) +
                          (run.outcome === incompleteJob ? '' : ' (required)')
                        }
                        value={result.result}
                        options={outcomes}
                        onChange={(v) => updateItem(item, { result: v })}
                      />
                      <FieldInput
                        field={{
                          id: 'notes',
                          label: 'Work completed or outstanding',
                          type: 'textarea',
                        }}
                        value={result.notes}
                        onChange={(v) => updateItem(item, { notes: v })}
                      />
                      <FieldFeedback fieldId="afterPhotos"><PhotoGallery
                        label={'After-work photos for item ' + (index + 1)}
                        value={result.afterPhotos}
                        onChange={(v) => updateItem(item, { afterPhotos: v })}
                        disabled={disabled}
                      /></FieldFeedback>
                    </div></ValidationScope>
                  );
                })}
              </section>
            )}
            <div className="space-y-4 rounded-lg border border-slate-700 bg-slate-900 p-4 sm:p-5">
              <Choice
                fieldId="outcome"
                label="Job result (required)"
                value={run.outcome}
                options={
                  run.outcome && !isJobResult(run.outcome)
                    ? [run.outcome, ...jobResults]
                    : jobResults
                }
                disabled={!canSetJobResult}
                onChange={(v) =>
                  onChange({ answers: run.answers, outcome: v as WorkbookRun['outcome'] })
                }
              />
              {single(
                'actualMinutes',
                'Actual time on site (minutes)',
                'number',
                run.outcome !== incompleteJob
              )}
              {single('equipment', 'Equipment used', 'textarea')}
              {single(
                'notes',
                run.outcome && run.outcome !== readyToInvoice && run.outcome !== 'Completed'
                  ? 'Reason or outstanding work'
                  : 'Completion notes',
                'textarea',
                Boolean(
                  run.outcome && run.outcome !== readyToInvoice && run.outcome !== 'Completed'
                )
              )}
              <FieldFeedback fieldId="afterPhotos"><PhotoGallery
                label="After-work photos"
                value={row.afterPhotos}
                onChange={(v) => setRow('afterPhotos', v)}
                disabled={disabled}
              /></FieldFeedback>
              {single('crewLead', 'Crew lead', 'text', true)}
            </div>
            <div className="space-y-4 rounded-lg border border-slate-700 bg-slate-900 p-4 sm:p-5">
              <h3 className="flex items-center gap-2 font-semibold">
                <FileCheck2 className="size-4" />
                Customer sign-off
              </h3>
              <Choice
                fieldId="customerStatus"
                label={
                  run.outcome === incompleteJob ? 'Sign-off status' : 'Sign-off status (required)'
                }
                value={row.customerStatus}
                options={customerStatuses}
                onChange={(v) => setRow('customerStatus', v)}
              />
              {row.customerStatus === 'Signed on site' && (
                <>
                  {single('customerName', 'Customer name', 'text', true)}
                  {single('signature', 'Customer signature', 'signature', true)}
                </>
              )}
            </div>
          </>
        )}
      </fieldset>
    </div>
  );
}
