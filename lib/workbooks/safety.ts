import { dailyGroups } from './daily';
import type { WorkbookRun } from './model';
import type { AnswerRow } from './validation';

export interface SafetyNote {
  fieldId: string;
  failure: number;
  controls: string;
  officeDiscussion: string;
  outcome: string;
  decision: '' | 'open' | 'proceed' | 'stop';
  reassessment: '' | 'Yes' | 'No';
}
export interface SafetyEntry {
  kind: 'failed' | 'follow-up' | 'resolved' | 'stopped';
  by: string;
  at: string;
  answer?: string;
  context?: AnswerRow;
  note?: SafetyNote;
}
export interface SafetyCheck {
  visitId: string;
  date: string;
  fieldId: string;
  risk: string;
  failure: number;
  status: 'open' | 'resolved';
  history: SafetyEntry[];
}
interface SafetyIssue {
  message: string;
  fieldId?: string;
  failure?: number;
  control?: keyof SafetyNote;
}
export const safetyRowId = (check: Pick<SafetyCheck, 'visitId' | 'date' | 'fieldId' | 'failure'>) =>
  [check.visitId, check.date, check.fieldId, check.failure].join('.');
const fields = dailyGroups({ rigging: 'Yes' }).flatMap((g) => g.fields).filter((f) => f.stop);
export const safetyField = (id: string) => fields.find((f) => f.id === id);
export function failedSafetyFields(row: AnswerRow) {
  return dailyGroups(row).flatMap((g) => g.fields).filter((f) => f.stop && row[f.id] === f.stop);
}
export function currentSafety(run: WorkbookRun) {
  return (run.safetyChecks ?? []).filter((c) => c.visitId === run.visitId && c.date === run.visitDate);
}
export function openSafety(run: WorkbookRun, allDays = false) {
  return (allDays ? run.safetyChecks ?? [] : currentSafety(run)).filter((c) => c.status === 'open');
}
export function emptySafetyNote(check: Pick<SafetyCheck, 'fieldId' | 'failure'>): SafetyNote {
  return { fieldId: check.fieldId, failure: check.failure, controls: '', officeDiscussion: '',
    outcome: '', decision: '', reassessment: '' };
}

/** Only the server's saved ledger is trusted. Client notes can append, never replace history. */
export function prepareSafety(
  run: WorkbookRun, input: WorkbookRun['answers'], assessment: AnswerRow, actor?: string, stop?: AnswerRow
) {
  const errors: string[] = [];
  const issues: SafetyIssue[] = [];
  const report = (message: string, note?: Pick<SafetyNote, 'fieldId' | 'failure'>, ...controls: (keyof SafetyNote)[]) => {
    errors.push(message);
    for (const control of controls.length ? controls : [undefined])
      issues.push({ message, fieldId: note?.fieldId, failure: note?.failure, control });
  };
  const checks: SafetyCheck[] = structuredClone(run.safetyChecks ?? []);
  const notes: SafetyNote[] = [];
  const pending: { fieldId: string; afterFailure: number }[] = [];
  const rawPending = input._safetyFailed ?? [];
  const rawNotes = input._safetyFollowup ?? run.answers._safetyFollowup ?? [];
  if (!Array.isArray(rawPending) || rawPending.length > fields.length ||
      !Array.isArray(rawNotes) || rawNotes.length > fields.length) {
    return { checks, notes, pending, errors: ['Invalid safety follow-up entries.'], issues };
  }
  for (const item of rawPending) {
    if (!item || !safetyField(String(item.fieldId)) || !Number.isInteger(item.afterFailure) ||
        Number(item.afterFailure) < 0) errors.push('Invalid failed safety check.');
    else pending.push({ fieldId: String(item.fieldId), afterFailure: Number(item.afterFailure) });
  }
  for (const raw of rawNotes) {
    if (!raw || !safetyField(String(raw.fieldId)) || !Number.isInteger(raw.failure) ||
        Number(raw.failure) < 1 || notes.some((n) => n.fieldId === raw.fieldId)) {
      errors.push('Invalid safety follow-up reference.');
      continue;
    }
    const note = emptySafetyNote({ fieldId: String(raw.fieldId), failure: Number(raw.failure) });
    for (const key of ['controls', 'officeDiscussion', 'outcome'] as const) {
      if (typeof raw[key] !== 'string' || (raw[key] as string).length > 8000)
        report('Enter a shorter safety ' + key + '.', note, key);
      else note[key] = (raw[key] as string).trim();
    }
    if (!['', 'open', 'proceed', 'stop'].includes(String(raw.decision)) ||
        !['', 'Yes', 'No'].includes(String(raw.reassessment)))
      report('Choose a listed safety follow-up outcome and reassessment.', note, 'decision', 'reassessment');
    else {
      note.decision = raw.decision as SafetyNote['decision'];
      note.reassessment = raw.reassessment as SafetyNote['reassessment'];
    }
    notes.push(note);
  }
  const at = actor ? new Date().toISOString() : '';
  const before = run.answers._assessment?.[0] ?? {};
  const failed = new Map([...failedSafetyFields(before), ...failedSafetyFields(assessment)]
    .map((field) => [field.id, field]));
  for (const item of pending) {
    const saved = checks.find((c) => c.visitId === run.visitId && c.date === run.visitDate &&
      c.fieldId === item.fieldId);
    if (!saved || item.afterFailure === saved.failure) failed.set(item.fieldId, safetyField(item.fieldId)!);
  }
  for (const field of failed.values()) {
    let check = checks.find((c) => c.visitId === run.visitId && c.date === run.visitDate && c.fieldId === field.id);
    if (check?.status === 'open') continue;
    if (!check) {
      check = { visitId: run.visitId, date: run.visitDate, fieldId: field.id, risk: field.label,
        failure: 0, status: 'open', history: [] };
      checks.push(check);
    }
    check.failure++;
    check.status = 'open';
    const source = before[field.id] === field.stop ? before : assessment;
    const context = Object.fromEntries(Object.entries(source).filter(([key]) =>
      ['conditions', 'risks', 'controls', 'dailyAccess', 'dailyHospital', 'dailyWelfare'].includes(key) ||
      /^(hazard|control|riskAction)\d+$/.test(key)));
    check.history.push({ kind: 'failed', by: actor ?? '', at, answer: field.stop, context });
  }
  const activeFields = dailyGroups(assessment).flatMap((g) => g.fields);
  for (const check of checks.filter((c) => c.visitId === run.visitId && c.date === run.visitDate && c.status === 'open')) {
    const note = notes.find((n) => n.fieldId === check.fieldId && n.failure === check.failure);
    if (!note) continue;
    if (actor && note.decision === 'proceed' && actor !== run.assignedTo) {
      report('Only the assigned visit lead can record a passing safety reassessment.', check, 'decision');
      continue;
    }
    const field = activeFields.find((f) => f.id === check.fieldId);
    const passing = !field || assessment[check.fieldId] === 'Yes' ||
      (field.options?.includes('Not in use') && assessment[check.fieldId] === 'Not in use');
    const resolved = !stop && note.decision === 'proceed' && note.reassessment === 'Yes' && passing &&
      Boolean(note.controls && note.officeDiscussion && note.outcome);
    const last = check.history.at(-1);
    if (JSON.stringify(last?.note) !== JSON.stringify(note) &&
        (note.controls || note.officeDiscussion || note.outcome || note.decision || note.reassessment)) {
      check.history.push({ kind: resolved ? 'resolved' : 'follow-up', by: actor ?? '', at, note });
    }
    if (resolved) check.status = 'resolved';
  }
  if (stop) {
    for (const check of checks.filter((c) => c.visitId === run.visitId && c.date === run.visitDate && c.status === 'open')) {
      const index = notes.findIndex((note) => note.fieldId === check.fieldId && note.failure === check.failure);
      // Retain prior advice in history, but require a new decision/reassessment after a stop.
      // Replace the note rather than mutating the object already appended to history above.
      if (index >= 0) notes[index] = { ...notes[index], decision: 'stop', reassessment: '' };
      check.history.push({ kind: 'stopped', by: actor ?? '', at, note: {
        ...emptySafetyNote(check), decision: 'stop',
        outcome: typeof stop.reason === 'string' ? stop.reason : '',
        officeDiscussion: typeof stop.officeDiscussion === 'string' ? stop.officeDiscussion : '',
      } });
    }
  }
  return { checks, notes, pending, errors, issues };
}
