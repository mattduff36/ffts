import { prepareSafety, openSafety, safetyRowId } from './safety';
import { dailyGroups, riskNumbers } from '@/lib/workbooks/daily';
import type { WorkbookRun } from './model';
import { incompleteJob, isJobResult, readyToInvoice } from './job-results';
import { isVisible, activeAnswers, type Field } from './template';

export type AnswerRow = Record<string, unknown>;
export interface ValidationIssue {
  message: string;
  sectionId: string;
  fieldId?: string;
  rowId?: string;
}
type ReportIssue = (message: string, ...fieldIds: string[]) => void;
export type GalleryPhoto = { id: string; name: string; caption: string; src: string };
export const outcomes = ['Completed', 'Partially completed', 'Further work required'];
export const customerStatuses = [
  'Signed on site',
  'Unavailable',
  'Declined',
  'Sign-off not requested',
];
export const maxPhotoChars = 560_000;
export const maxGalleryPhotos = 12;

export function textValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}
export function galleryValue(value: unknown): GalleryPhoto[] {
  return Array.isArray(value)
    ? value.filter((p) => p && typeof p === 'object' && typeof p.src === 'string')
    : [];
}
function present(value: unknown) {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  return typeof value === 'number' || value === true;
}
const safeId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,96}$/.test(v);
const safeText = (v: unknown, limit = 8000) => typeof v === 'string' && v.length <= limit;
const imageUri = (v: unknown, format: 'png' | 'jpeg') =>
  typeof v === 'string' &&
  v.length <= maxPhotoChars &&
  v.startsWith('data:image/' + format + ';base64,') &&
  (format === 'png'
    ? v.split(',')[1]?.startsWith('iVBORw0KGgo')
    : v.split(',')[1]?.startsWith('/9j/')) &&
  /^[A-Za-z0-9+/]+=*$/u.test(v.slice(v.indexOf(',') + 1));
function validPhotos(v: unknown) {
  return (
    Array.isArray(v) &&
    v.length <= maxGalleryPhotos &&
    v.every(
      (p) =>
        p &&
        typeof p === 'object' &&
        safeId(p.id) &&
        safeText(p.name, 256) &&
        safeText(p.caption, 1000) &&
        imageUri(p.src, 'jpeg')
    ) &&
    new Set(v.map((p) => p.id)).size === v.length
  );
}
function missingHospitalDetails(id: string, value: unknown) {
  return ['nearest-ae', 'dailyHospital'].includes(id) &&
    typeof value === 'string' && value.trim().toLowerCase() === 'other';
}
function validField(f: Field, v: unknown) {
  switch (f.type) {
    case 'photo':
      return validPhotos(v);
    case 'signature':
      return imageUri(v, 'png');
    case 'statement':
      return v === 'Acknowledged';
    case 'number':
    case 'cost':
      return typeof v === 'number' && Number.isFinite(v) && (f.type !== 'cost' || v >= 0);
    case 'yesno':
      return v === 'Yes' || v === 'No';
    case 'choice':
      return typeof v === 'string' && (f.options ?? []).includes(v);
    case 'multi':
      return (
        Array.isArray(v) &&
        v.every((x) => typeof x === 'string' && f.options?.includes(x)) &&
        new Set(v).size === v.length
      );
    case 'date':
      return (
        typeof v === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        Number.isFinite(Date.parse(v)) &&
        new Date(v).toISOString().startsWith(v)
      );
    default:
      return safeText(v);
  }
}

/** Evaluate in template order so hiding a parent also hides dependent descendants. */
export function visibleAnswers(
  fields: Field[],
  row: AnswerRow,
  inherited: AnswerRow = {}
): AnswerRow {
  const result: AnswerRow = {};
  if (safeId(row._rowId)) result._rowId = row._rowId;
  for (const field of fields) {
    if (isVisible(field, { ...inherited, ...result }) && Object.hasOwn(row, field.id))
      result[field.id] = row[field.id];
  }
  return result;
}

export function inheritedAnswers(
  run: Pick<WorkbookRun, 'template' | 'answers'>,
  sectionId: string
): AnswerRow {
  let inherited: AnswerRow = {};
  for (const section of run.template.sections) {
    if (section.id === sectionId) break;
    if (!section.repeatable)
      inherited = activeAnswers(section.fields, run.answers[section.id]?.[0] ?? {}, inherited);
  }
  return inherited;
}

export function completionItems(run: Pick<WorkbookRun, 'template' | 'answers'>) {
  const sections = run.template.sections.filter((s) => s.repeatable);
  const items = sections.find(
    (s) => s.id === 'items' || /work item|items and timescale/i.test(s.title)
  );
  if (!items) return [];
  return (run.answers[items.id] ?? []).map((row, i) => {
    const name = items.fields
      .filter((f) => f.type === 'text' || f.type === 'textarea')
      .map((f) => textValue(row[f.id]).trim())
      .find(Boolean);
    return {
      sourceSection: items.id,
      sourceRowId: textValue(row._rowId) || String(i + 1),
      description: name || 'Item ' + (i + 1),
    };
  });
}

function surveyAnswers(
  run: WorkbookRun,
  input: WorkbookRun['answers'],
  advance: boolean,
  errors: string[],
  issues: ValidationIssue[]
) {
  const output: WorkbookRun['answers'] = {};
  const inherited: AnswerRow = {};
  for (const section of run.template.sections) {
    const rows = input[section.id] ?? [];
    if (!Array.isArray(rows) || rows.length > (section.repeatable ? 150 : 1)) {
      errors.push(section.title + ' has an invalid number of entries.');
      issues.push({ message: section.title + ' has an invalid number of entries.', sectionId: section.id });
      continue;
    }
    if (
      !rows.length &&
      advance &&
      section.fields.some((f) => f.required && isVisible(f, inherited))
    ) {
      errors.push('Complete ' + section.title + '.');
      issues.push({ message: 'Complete ' + section.title + '.', sectionId: section.id });
    }
    const ids = new Set<string>();
    output[section.id] = rows.map((row, index) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        errors.push('Invalid entry in ' + section.title + '.');
        issues.push({ message: 'Invalid entry in ' + section.title + '.', sectionId: section.id });
        return {};
      }
      const value = visibleAnswers(section.fields, row, inherited);
      const report = (message: string, fieldId?: string) => {
        errors.push(message);
        issues.push({ message, sectionId: section.id, fieldId, rowId: textValue(row._rowId) || String(index) });
      };
      if (section.repeatable) {
        const id = textValue(value._rowId);
        if (!safeId(id) || ids.has(id)) {
          errors.push(section.title + ' contains an invalid or duplicate item key.');
          issues.push({ message: section.title + ' contains an invalid or duplicate item key.', sectionId: section.id });
        }
        ids.add(id);
      }
      for (const f of section.fields) {
        if (!isVisible(f, { ...inherited, ...value })) continue;
        const answer = value[f.id];
        if (advance && missingHospitalDetails(f.id, answer)) report('Enter A&E details for Other.', f.id);
        const label =
          section.title + (section.repeatable ? ' ' + (index + 1) : '') + ' · ' + f.label;
        if (
          answer === undefined ||
          answer === null ||
          answer === '' ||
          (f.type === 'statement' && answer === false)
        ) {
          if (advance && f.required) report(label + ' is required.', f.id);
        } else if (f.id === 'enquiry-crew' && (!Number.isSafeInteger(answer) || Number(answer) < 1))
          report('Enter a whole crew size of at least one.', f.id);
        else if (f.id === 'enquiry-hours' && !(Number(answer) > 0))
          report('Estimated hours must be greater than zero.', f.id);
        else if (!validField(f, answer)) report(label + ' contains an invalid value.', f.id);
        else if (advance && f.required && !present(answer)) report(label + ' is required.', f.id);
      }
      if (!section.repeatable) Object.assign(inherited, value);
      return value;
    });
  }
  return output;
}

function checkRow(input: unknown, fields: string[], errors: string[], report: ReportIssue = (message) => { errors.push(message); }): AnswerRow {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const row = input as AnswerRow;
  const result: AnswerRow = {};
  for (const key of fields) {
    if (row[key] === undefined || row[key] === '') continue;
    if (key === 'acknowledged') {
      if (typeof row[key] === 'boolean') result[key] = row[key];
      else report('Invalid acknowledgement.', key);
    } else if (key === 'actualMinutes') {
      if (
        typeof row[key] === 'number' &&
        Number.isInteger(row[key]) &&
        (row[key] as number) >= 0 &&
        (row[key] as number) <= 1440
      )
        result[key] = row[key];
      else report('Actual time must be between 0 and 1,440 minutes.', key);
    } else if (key === 'afterPhotos') {
      if (validPhotos(row[key])) result[key] = row[key];
      else report('After-work photos contain an unsupported image.', key);
    } else if (key === 'signature') {
      if (imageUri(row[key], 'png')) result[key] = row[key];
      else report('Invalid signature.', key);
    } else if (safeText(row[key])) result[key] = row[key];
    else report('Enter a shorter value for ' + key + '.', key);
  }
  return result;
}

function collectRisks(input: AnswerRow, target: AnswerRow, advance: boolean, report: ReportIssue) {
  for (const n of riskNumbers(input)) {
    target['addRisk' + n] = 'Yes';
    const id = input['riskId' + n];
    if (safeId(id)) target['riskId' + n] = id;
    for (const [prefix, label] of [['hazard', 'description'], ['control', 'control measures'], ['riskAction', 'action taken']]) {
      const key = prefix + n;
      const value = input[key];
      if (value !== undefined && !safeText(value)) report('Invalid ' + label + ' for risk ' + n + '.', key);
      else if (present(value)) target[key] = value;
      else if (advance && prefix !== 'riskAction') report('Enter ' + label + ' for risk ' + n + '.', key);
    }
    const key = 'riskPhoto' + n;
    if (input[key] !== undefined) {
      if (validPhotos(input[key])) target[key] = input[key];
      else report('Check the photos for risk ' + n + '.', key);
    }
  }
}

export function prepareWorkbookPatch(
  run: WorkbookRun,
  patch: Partial<WorkbookRun>,
  advance: boolean,
  stopping = false,
  actor?: string
): { patch: Partial<WorkbookRun>; errors: string[]; issues: ValidationIssue[] } {
  const errors: string[] = [];
  const issues: ValidationIssue[] = [];
  const sectionId = run.stage === 'assessment' ? '_assessment' : run.stage === 'survey' ? '' : '_jobSheet';
  const report: ReportIssue = (message, ...fieldIds) => {
    if (!errors.includes(message)) errors.push(message);
    for (const fieldId of fieldIds.length ? fieldIds : [undefined])
      issues.push({ message, sectionId, fieldId });
  };
  if (stopping && run.stage !== 'assessment')
    return { patch: {}, errors: ['Record stopped work from the visit assessment.'], issues };
  if (stopping) advance = false;
  const input = patch.answers ?? run.answers;
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { patch: {}, errors: ['Invalid workbook answers.'], issues };
  const answers = { ...run.answers };
  const result: Partial<WorkbookRun> = { answers };
  if (run.stage === 'survey') {
    Object.assign(answers, surveyAnswers(run, input, advance, errors, issues));
  } else if (run.stage === 'assessment') {
    const row = checkRow(
      input._assessment?.[0],
      [
        'conditions',
        'changed',
        'risks',
        'controls',
        'wildlifeResult',
        'wildlifeNotes',
        'lead',
        'acknowledged',
        'signature',
      ],
      errors, report
    );
    const wildlifeRequired = run.answers['site-assessment']?.[0]?.['day-wildlife'] === 'Yes';
    if (!wildlifeRequired) {
      delete row.wildlifeResult;
      delete row.wildlifeNotes;
    } else if (
      row.wildlifeResult &&
      !['No new concerns observed', 'Controls required', 'Refer for review'].includes(
        textValue(row.wildlifeResult)
      )
    )
      report('Choose a wildlife assessment result.', 'wildlifeResult');
    if (
      advance &&
      wildlifeRequired &&
      (!present(row.wildlifeResult) || !present(row.wildlifeNotes))
    )
      report('Complete the wildlife assessment result and observations for this visit.',
        ...(!present(row.wildlifeResult) ? ['wildlifeResult'] : []),
        ...(!present(row.wildlifeNotes) ? ['wildlifeNotes'] : []));
    if (row.changed && !['Yes', 'No'].includes(textValue(row.changed)))
      report('Choose Yes or No for changed conditions.', 'changed');
    if (row.changed !== 'Yes') {
      delete row.risks;
      delete row.controls;
    }
    if (advance) {
      if (!present(row.conditions)) report('Describe the current site conditions.', 'conditions');
      if (!row.changed) report('Confirm whether site conditions have changed.', 'changed');
      if (row.changed === 'Yes' && (!present(row.risks) || !present(row.controls)))
        report('Record the changed risks and controls.',
          ...(!present(row.risks) ? ['risks'] : []), ...(!present(row.controls) ? ['controls'] : []));
      if (!present(row.lead) || row.acknowledged !== true)
        report('Record the visit lead and acknowledge the assessment.',
          ...(!present(row.lead) ? ['lead'] : []), ...(row.acknowledged !== true ? ['acknowledged'] : []));
      if (!row.signature) report('Capture the visit lead signature.', 'signature');
    }
    const daily = input._assessment?.[0] ?? {};
    collectRisks(daily, row, advance, report);
    for (const { fields } of dailyGroups(daily)) {
      for (const field of fields) {
        const value = daily[field.id];
        if (advance && missingHospitalDetails(field.id, value)) report('Enter A&E details for Other.', field.id);
        if (value === undefined || value === '') {
          if (advance) report('Complete: ' + field.label, field.id);
          continue;
        }
        if (
          !validField(field, value) ||
          (typeof value === 'number' && (value < 0 || (field.id === 'weight' && value === 0))) ||
          (field.id === 'operators' && (!Number.isInteger(value) || Number(value) > 50))
        ) {
          report(
            field.id === 'operators'
              ? 'Enter a whole number of operators from 0 to 50.'
              : 'Invalid entry: ' + field.label, field.id
          );
          continue;
        }
        row[field.id] = value;
        if (advance && !present(value)) report('Complete: ' + field.label, field.id);
        if (advance && value === field.stop) report('Unresolved check: ' + field.label, field.id);
      }
    }
    if (advance && run.visitCrew) {
      if (!run.visitCrew.some((person) => person.id === run.assignedTo))
        errors.push('Assign the visit lead to this booked visit before submitting the assessment.');
      const others = run.visitCrew.filter((person) => person.id !== run.assignedTo).length;
      if (typeof row.operators === 'number' && row.operators < others)
        report('Record every other assigned operative and their declaration and signature.', 'operators');
    }
    answers._assessment = [row];
    const stopInput = input._stop?.[0] ?? {};
    const stopReport: ReportIssue = (message, ...fieldIds) => {
      errors.push(message);
      fieldIds.forEach((fieldId) => issues.push({ message, sectionId: '_stop', fieldId }));
    };
    const stop = checkRow(stopInput, ['reason', 'officeDiscussion', 'lead', 'signature', 'acknowledged'], errors, stopReport);
    stop.requested = stopInput.requested === true;
    if (advance && stop.requested) errors.push('Use Record unable to proceed for stopped work, or clear it before normal assessment submission.');
    answers._stop = [stop];
    if (!stop.requested) result.outcome = '';
    if (stop.requested) {
      if (patch.outcome && patch.outcome !== incompleteJob)
        errors.push('Unsafe work can only be recorded as Job incomplete.');
      result.outcome = patch.outcome ?? run.outcome;
    }
    if (stopping) {
      if (patch.outcome !== incompleteJob) stopReport('Choose Job incomplete for stopped work.', 'outcome');
      if (!present(stop.reason) || !present(stop.lead) || !stop.signature || stop.acknowledged !== true)
        stopReport('Record why work stopped, the visit lead, acknowledgement and signature.',
          ...(['reason', 'lead', 'signature', 'acknowledged'].filter((id) =>
            id === 'acknowledged' ? stop[id] !== true : !present(stop[id]))));
      result.outcome = incompleteJob;
    }
  } else if (run.stage === 'job-sheet') {
    const row = checkRow(
      input._jobSheet?.[0],
      [
        'actualMinutes',
        'equipment',
        'notes',
        'afterPhotos',
        'crewLead',
        'customerStatus',
        'customerName',
        'signature',
      ],
      errors, report
    );
    collectRisks(input._jobSheet?.[0] ?? {}, row, advance, report);
    const outcome = patch.outcome ?? run.outcome;
    if (
      outcome &&
      !isJobResult(outcome) &&
      !(outcome === run.outcome && outcomes.includes(outcome))
    )
      report('Choose a listed job result.', 'outcome');
    const incomplete = outcome === incompleteJob;
    const ready = outcome === readyToInvoice || outcome === 'Completed';
    result.outcome = outcome;
    if (row.customerStatus && !customerStatuses.includes(textValue(row.customerStatus)))
      report('Choose a listed sign-off status.', 'customerStatus');
    if (row.customerStatus !== 'Signed on site') {
      delete row.signature;
      delete row.customerName;
    }
    if (advance) {
      if (!outcome || !present(row.crewLead)) report('Enter the job result and crew lead.',
        ...(!outcome ? ['outcome'] : []), ...(!present(row.crewLead) ? ['crewLead'] : []));
      if (!incomplete && (row.actualMinutes === undefined || !row.customerStatus))
        report('Enter the actual time and customer sign-off status.',
          ...(row.actualMinutes === undefined ? ['actualMinutes'] : []), ...(!row.customerStatus ? ['customerStatus'] : []));
      if (row.customerStatus === 'Signed on site' && (!row.signature || !present(row.customerName)))
        report('Enter the customer name and capture their signature.',
          ...(!present(row.customerName) ? ['customerName'] : []), ...(!row.signature ? ['signature'] : []));
      if (outcome && !ready && !present(row.notes))
        report('Record the reason or describe what work is outstanding.', 'notes');
    }
    answers._jobSheet = [row];
    const existing = input._completion ?? [];
    if (!Array.isArray(existing)) return { patch: {}, errors: ['Invalid completion items.'], issues };
    answers._completion = completionItems(run).map((item) => {
      const match = existing.find(
        (r) => r?.sourceSection === item.sourceSection && r?.sourceRowId === item.sourceRowId
      );
      const itemReport: ReportIssue = (message, ...fieldIds) => {
        errors.push(message);
        for (const fieldId of fieldIds)
          issues.push({ message, sectionId: '_completion', rowId: item.sourceRowId, fieldId });
      };
      const checked = checkRow(match, ['result', 'notes', 'afterPhotos'], errors, itemReport);
      if (checked.result && !outcomes.includes(textValue(checked.result)))
        itemReport('Choose a listed item result.', 'result');
      if (advance && !incomplete && !checked.result)
        itemReport('Choose a result for ' + item.description + '.', 'result');
      if (advance && ready && checked.result && checked.result !== 'Completed')
        itemReport('The job has unfinished items. Choose a partial or return outcome.', 'result');
      return { ...item, ...checked };
    });
  } else if (run.stage === 'complete' || run.stage === 'stopped') {
    errors.push('This issued job sheet is read-only.');
  }
  if (run.stage === 'assessment' || run.stage === 'job-sheet') {
    const safety = prepareSafety(run, run.stage === 'assessment' ? input : run.answers,
      answers._assessment?.[0] ?? {}, actor, stopping ? answers._stop?.[0] : undefined);
    result.safetyChecks = safety.checks;
    answers._safetyFollowup = safety.notes.map((note) => ({ ...note }));
    answers._safetyFailed = safety.pending;
    errors.push(...safety.errors);
    for (const issue of safety.issues) {
      const check = safety.checks.find((entry) => entry.visitId === run.visitId && entry.date === run.visitDate &&
        entry.fieldId === issue.fieldId && entry.failure === issue.failure);
      issues.push({ message: issue.message, sectionId: '_safetyFollowup',
        rowId: check ? safetyRowId(check) : undefined, fieldId: issue.control });
    }
    const outstanding = openSafety({ ...run, safetyChecks: safety.checks });
    if (advance)
      for (const check of outstanding) {
        const message = 'Resolve and pass reassessment before sign-off: ' + check.risk;
        errors.push(message);
        const saved = run.safetyChecks?.some((entry) => safetyRowId(entry) === safetyRowId(check));
        if (!saved) {
          issues.push({ message, sectionId: '_assessment', fieldId: check.fieldId });
          continue;
        }
        const note = safety.notes.find((entry) => entry.fieldId === check.fieldId && entry.failure === check.failure);
        const missing = (['controls', 'officeDiscussion', 'outcome', 'decision', 'reassessment'] as const).filter((key) =>
          key === 'decision' ? note?.decision !== 'proceed' :
            key === 'reassessment' ? note?.reassessment !== 'Yes' :
              !present(note?.[key]));
        for (const fieldId of missing.length ? missing : ['reassessment'])
          issues.push({ message, sectionId: '_safetyFollowup', rowId: safetyRowId(check), fieldId });
      }

  }
  for (const message of errors)
    if (!issues.some((issue) => issue.message === message)) issues.push({ message, sectionId });
  return { patch: result, errors, issues };
}
