import { describe, expect, it } from 'vitest';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { joeTemplate } from '@/lib/workbooks/template';
import { dailyDefaults } from '@/lib/workbooks/daily';
import { prepareWorkbookPatch } from '@/lib/workbooks/validation';
import { emptySafetyNote, openSafety } from '@/lib/workbooks/safety';
import { createSheet, defaultSettings, evaluateRules, settingsSchema } from '@/lib/workbooks/outputs';
import { incompleteJob, readyToInvoice } from '@/lib/workbooks/job-results';
import { safetyDaily, safetySignature } from '../../testsuite/helpers/workbook-safety';

const solo = [{ id: 'lead', name: 'Assigned operative' }];
function run(): WorkbookRun {
  return { id: 'run', title: 'Synthetic mowing', site: 'Synthetic', customer: 'Synthetic', customerId: 'c',
    siteId: 's', contact: '', address: '', stage: 'assessment', template: joeTemplate,
    answers: { _assessment: [{ ...safetyDaily }] }, assignedTo: 'lead', visitCrew: solo,
    visitDate: '2026-12-09', visitId: 'visit', outcome: '', quoteId: '', quoteRef: '', revision: 1, createdAt: '', updatedAt: '' };
}
const submit = (record: WorkbookRun, extra = {}) =>
  prepareWorkbookPatch(record, { answers: { ...record.answers, _assessment: [{ ...safetyDaily, ...extra }] } }, true, false, 'lead');
function failed() {
  const record = run();
  const prepared = prepareWorkbookPatch(record, { answers: { _assessment: [{ checkPPE: 'No', checkChainsaw: 'No' }] } }, false, false, 'lead');
  expect(prepared.errors).toEqual([]);
  return { ...record, ...prepared.patch };
}
const stop = { requested: true, reason: 'No safe alternative available', lead: 'Assigned operative', acknowledged: true, signature: safetySignature };
describe('Confirmed Joe workbook feedback', () => {
  it('allows a genuinely assigned solo operative and still requires all checks and their own signature', () => {
    expect(submit(run()).errors).toEqual([]);
    expect(submit(run(), { signature: '' }).errors.join(' ')).toContain('signature');
    expect(submit(run(), { checkPPE: '' }).errors.join(' ')).toContain('PPE');
    for (const visitCrew of [[], [{ id: 'other', name: 'Other operative' }]]) {
      expect(submit({ ...run(), visitCrew }).errors.join(' ')).toContain('Assign the visit lead');
    }
  });
  it('cannot use zero operators or forged crew metadata to omit booked crew declarations or signatures', () => {
    const record = { ...run(), visitCrew: [...solo, { id: 'second', name: 'Second operative' }] };
    const forged = prepareWorkbookPatch(record, { visitCrew: solo, assessmentCrew: ['lead'], answers: record.answers }, true);
    expect(forged.errors.join(' ')).toContain('every other assigned operative');
    expect(forged.patch).not.toHaveProperty('visitCrew');
    expect(forged.patch).not.toHaveProperty('assessmentCrew');
    expect(submit(record, { operators: 1 }).errors.join(' ')).toContain('Operator 1 signature');
    expect(submit(record, { operators: 1, operatorName1: 'Second operative', operatorAck1: 'Acknowledged', operatorSign1: safetySignature }).errors).toEqual([]);
  });
  it('keeps historic A&E text and daily carry-forward while requiring details for Other', () => {
    const record = run();
    const survey: WorkbookRun = { ...record, stage: 'survey', template: { ...joeTemplate, sections: [{ id: 'site-assessment', title: 'Site', fields: [{ id: 'nearest-ae', label: 'Nearest A&E', type: 'text' }] }] }, answers: {} };
    const other = { answers: { 'site-assessment': [{ 'nearest-ae': 'Other' }] } };
    expect(prepareWorkbookPatch(survey, other, false).errors).toEqual([]);
    expect(prepareWorkbookPatch(survey, other, true).errors).toContain('Enter A&E details for Other.');
    expect(submit(record, { dailyHospital: 'Other' }).errors).toContain('Enter A&E details for Other.');
    expect(submit(record, { dailyHospital: '' }).errors.join(' ')).toContain('Nearest A&E');
    const saved = { 'nearest-ae': 'Historic free-text location and directions' };
    expect(dailyDefaults(saved).dailyHospital).toBe(saved['nearest-ae']);
    expect(submit(record, dailyDefaults(saved)).patch.answers?._assessment[0].dailyHospital).toBe(saved['nearest-ae']);
    expect(prepareWorkbookPatch(survey, { answers: { 'site-assessment': [saved] } }, true).errors).toEqual([]);
  });
  it('accepts a reason-only signed stop, retains every unresolved check and records the stop in each audit', () => {
    const record = failed();
    const original = structuredClone(record.safetyChecks);
    const result = prepareWorkbookPatch(record, { outcome: incompleteJob, answers: { ...record.answers, _stop: [stop] } }, true, true, 'lead');
    expect(result.errors).toEqual([]);
    expect(openSafety({ ...record, ...result.patch })).toHaveLength(2);
    for (const [index, check] of result.patch.safetyChecks!.entries()) {
      expect(check.history[0]).toEqual(original![index].history[0]);
      expect(check.history.at(-1)).toMatchObject({ kind: 'stopped', by: 'lead', note: { outcome: stop.reason, officeDiscussion: '', reassessment: '' } });
      expect(check.history.at(-1)?.at).toMatch(/^20/);
    }
    expect(evaluateRules({ ...record, ...result.patch, stage: 'stopped' }, defaultSettings)).toEqual([]);
  });
  it('can stop before finishing the assessment, but cannot omit the reason/signature or claim invoice readiness', () => {
    const record = { ...run(), answers: {} };
    const patch = { outcome: incompleteJob, answers: { _stop: [stop] } };
    expect(prepareWorkbookPatch(record, patch, true, true, 'lead').errors).toEqual([]);
    for (const change of [{ reason: ' ' }, { signature: '' }, { acknowledged: false }]) {
      expect(prepareWorkbookPatch(record, { ...patch, answers: { _stop: [{ ...stop, ...change }] } }, true, true).errors.join(' ')).toContain('signature');
    }
    expect(prepareWorkbookPatch(record, { ...patch, outcome: readyToInvoice }, true, true).errors.join(' ')).toContain('Job incomplete');
    expect(prepareWorkbookPatch(run(), { ...patch, answers: { ...run().answers, _stop: [stop] } }, true).errors.join(' ')).toContain('Record unable to proceed');
  });
  it('keeps office discussion optional and private to crew/office outputs', () => {
    const record = failed();
    const result = prepareWorkbookPatch(record, { outcome: incompleteJob, answers: { ...record.answers, _stop: [{ ...stop, officeDiscussion: 'Phoned office; no alternative' }] } }, true, true, 'lead');
    expect(result.errors).toEqual([]);
    const stopped: WorkbookRun = { ...record, ...result.patch, stage: 'stopped' };
    expect(JSON.stringify(createSheet(stopped, defaultSettings, 'crew'))).toContain('Phoned office');
    expect(JSON.stringify(createSheet(stopped, defaultSettings, 'customer'))).not.toContain('Phoned office');
  });
  it('does not resolve hazards while stopping, and requires documented passing reassessment on resumption', () => {
    const record = failed();
    const notes = openSafety(record).map(check => ({ ...emptySafetyNote(check), controls: 'Replaced', officeDiscussion: 'Office agreed', outcome: 'Rechecked', decision: 'proceed', reassessment: 'Yes' }));
    const answers = { ...record.answers, _assessment: [{ ...safetyDaily }], _safetyFollowup: notes, _stop: [stop] };
    const stopped = prepareWorkbookPatch(record, { outcome: incompleteJob, answers }, true, true, 'lead');
    expect(stopped.errors).toEqual([]);
    expect(openSafety({ ...record, ...stopped.patch })).toHaveLength(2);
    expect(stopped.patch.answers?._safetyFollowup.every(note => note.decision === 'stop' && note.reassessment === '')).toBe(true);
    expect(stopped.patch.safetyChecks?.[0].history.find(entry => entry.kind === 'follow-up')?.note?.reassessment).toBe('Yes');
    const resumed = { ...record, ...stopped.patch, answers: { ...stopped.patch.answers!, _stop: [] } };
    expect(submit(resumed).errors.join(' ')).toContain('Resolve and pass');
    expect(prepareWorkbookPatch(resumed, { answers: { ...resumed.answers, _safetyFollowup: notes } }, true, false, 'lead').errors).toEqual([]);
  });
  it('accepts an empty editable list, rejects reserved/duplicate entries and keeps old settings compatible', () => {
    expect(settingsSchema.safeParse(defaultSettings).success).toBe(true);
    const { hospitals: _hospitals, ...legacy } = defaultSettings;
    expect(settingsSchema.safeParse(legacy).success).toBe(true);
    for (const hospitals of [['Other'], ['Test option', 'test option']])
      expect(settingsSchema.safeParse({ ...defaultSettings, hospitals }).success).toBe(false);
    expect(settingsSchema.safeParse({ ...defaultSettings, hospitals: ['Synthetic A&E option'] }).success).toBe(true);
  });
});
