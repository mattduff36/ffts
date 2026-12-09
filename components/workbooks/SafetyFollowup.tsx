'use client';

import { useId } from 'react';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { currentSafety, emptySafetyNote, failedSafetyFields, type SafetyNote } from '@/lib/workbooks/safety';
import { FieldInput, control } from './FieldInputs';

export function SafetyFollowup({ run, disabled, canReassess, stopping = false, onChange }: {
  run: WorkbookRun;
  disabled: boolean;
  canReassess: boolean;
  stopping?: boolean;
  onChange: (notes: WorkbookRun['answers'][string]) => void;
}) {
  const prefix = useId();
  const checks = run.safetyChecks ?? [];
  const current = currentSafety(run);
  const failed = failedSafetyFields(run.answers._assessment?.[0] ?? {});
  const unsaved = failed.filter((f) => !current.some((c) => c.fieldId === f.id && c.status === 'open'));
  const notes = run.answers._safetyFollowup ?? [];
  if (!checks.length && !unsaved.length && !run.answers._safetyFailed?.length) return null;
  return (
    <section aria-label="Safety follow-up" className="min-w-0 space-y-3 rounded-lg border border-amber-500/60 bg-slate-900 p-4">
      <h3 className="font-semibold text-amber-200">Safety follow-up</h3>
      <p className="text-sm text-slate-300">
        {stopping
          ? 'Stopped work needs a reason and signature. These checks stay open; resolve them and pass reassessment before resuming.'
          : 'A changed answer does not close a failed check. Record the controls, office discussion and outcome, then the assigned visit lead must record a passing reassessment before normal sign-off.'}
      </p>
      {Boolean(unsaved.length || run.answers._safetyFailed?.length) && (
        <p role="status" className="text-sm text-amber-200">
          Save the draft to record newly failed checks before entering their follow-up.
        </p>
      )}
      {checks.map((check) => {
        const today = check.visitId === run.visitId && check.date === run.visitDate;
        const note = (notes.find((n) => n.fieldId === check.fieldId && n.failure === check.failure) ??
          [...check.history].reverse().find((h) => h.note?.failure === check.failure)?.note ??
          emptySafetyNote(check)) as SafetyNote;
        const editable = today && check.status === 'open' && run.stage === 'assessment';
        const set = (key: string, value: unknown) => {
          onChange([...notes.filter((n) => n.fieldId !== check.fieldId), { ...note, [key]: value }]);
        };
        return (
          <div role="group" aria-label={'Safety follow-up: ' + check.risk} key={[check.visitId, check.date, check.fieldId].join(':')} className="min-w-0 space-y-3 border-t border-slate-700 pt-3">
            <h4 className="break-words font-medium">{check.risk}</h4>
            <p className="text-sm text-amber-200">
              {check.status === 'open' ? 'Unresolved' : 'Resolved'} · {check.date.split('-').reverse().join('/')}
              {!today && ' · Previous day or visit'}
            </p>
            {editable && !stopping && (
              <fieldset disabled={disabled} className="grid min-w-0 gap-3 md:grid-cols-2">
                {[
                  ['controls', 'Control measures / action taken'],
                  ['officeDiscussion', 'Office discussion and agreed advice'],
                  ['outcome', 'Outcome and next steps'],
                ].map(([id, label]) => (
                  <FieldInput key={id} field={{ id, label, type: 'textarea' }}
                    value={note[id as keyof SafetyNote]} onChange={(v) => set(id, v)} />
                ))}
                <div className="space-y-3">
                  <label className="block space-y-2 text-sm" htmlFor={prefix + check.fieldId}>
                    <span>Follow-up decision</span>
                    <select id={prefix + check.fieldId} className={control} value={note.decision} onChange={(e) => set('decision', e.target.value)}>
                      <option value="">Choose an outcome</option>
                      <option value="open">Follow-up still open</option>
                      {canReassess && <option value="proceed">Safe to proceed after reassessment</option>}
                      <option value="stop">Unable to proceed</option>
                    </select>
                  </label>
                  <FieldInput field={{ id: 'reassessment', label: 'Reassessment passed?', type: 'yesno' }}
                    value={note.reassessment} onChange={(v) => set('reassessment', v)} />
                </div>
              </fieldset>
            )}
            <details className="rounded-md border border-slate-700 p-3">
              <summary className="cursor-pointer text-sm focus-visible:outline focus-visible:outline-ring">
                Failure and follow-up history ({check.history.length})
              </summary>
              <ol className="mt-3 space-y-3 text-sm">
                {check.history.map((entry, index) => (
                  <li key={index} className="space-y-1 break-words border-t border-slate-700 pt-2">
                    <p className="font-medium">{entry.kind} · {entry.at ? new Date(entry.at).toLocaleString('en-GB') : 'Pending save'}</p>
                    <p className="text-xs text-slate-300">Responsible user: {entry.by || 'Pending save'}</p>
                    {entry.answer && <p>Original answer: {entry.answer}</p>}
                    {Object.entries(entry.context ?? {}).map(([key, value]) => <p key={key}>{key}: {String(value)}</p>)}
                    {entry.note && <>
                      <p>Controls: {entry.note.controls || 'Not yet recorded'}</p>
                      <p>Office discussion: {entry.note.officeDiscussion || 'Not yet recorded'}</p>
                      <p>Outcome: {entry.note.outcome || 'Not yet recorded'}</p>
                      <p>Decision: {entry.note.decision || 'Open'} · Reassessment passed: {entry.note.reassessment || 'Not recorded'}</p>
                    </>}
                  </li>
                ))}
              </ol>
            </details>
          </div>
        );
      })}
    </section>
  );
}
