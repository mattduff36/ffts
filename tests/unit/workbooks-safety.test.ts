import { describe, expect, it } from 'vitest';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { joeTemplate } from '@/lib/workbooks/template';
import { emptySafetyNote, openSafety } from '@/lib/workbooks/safety';
import { prepareWorkbookPatch } from '@/lib/workbooks/validation';
import { createSheet, defaultSettings, evaluateRules, reportRows } from '@/lib/workbooks/outputs';
import { incompleteJob, readyToInvoice } from '@/lib/workbooks/job-results';

const signature = 'data:image/png;base64,iVBORw0KGgo=';
const daily = {
  dailyAccess: 'Gate', dailyHospital: 'Hospital', dailyWelfare: 'Cabin', confirmedSite: 'Acknowledged',
  firstAid: 'Lead', meetSite: 'Yes', signal: 'Yes', heightToday: 'No', riskDocs: 'Site', coshh: 'None',
  addRisk1: 'No', safeToday: 'Yes', rigging: 'No', terrain: 'No', water: 'No',
  checkPPE: 'Yes', checkChainsaw: 'Not in use', checkClimbingequipment: 'Not in use',
  checkMEWP: 'Not in use', checkChipper: 'Not in use', checkHedgetrimmer: 'Not in use', checkLadders: 'Not in use',
  operators: 0, conditions: 'Dry', changed: 'No', lead: 'Lead', signature, acknowledged: true,
};
function fresh(): WorkbookRun {
  return { id: 'run', title: 'Safety test', customer: 'Synthetic', customerId: 'c', site: 'Site', siteId: 's',
    contact: '', address: '', stage: 'assessment', template: joeTemplate, answers: { _assessment: [{ ...daily }] },
    visitDate: '2026-12-09', visitId: 'visit', outcome: '', quoteId: '', quoteRef: '', assignedTo: 'lead',
    revision: 1, createdAt: '', updatedAt: '' };
}
function save(run: WorkbookRun, answers = run.answers) {
  const result = prepareWorkbookPatch(run, { answers }, false, false, 'lead');
  expect(result.errors).toEqual([]);
  return { ...run, ...result.patch, answers: { ...result.patch.answers!, _safetyFailed: [] } };
}
function failed() {
  const run = fresh();
  return save(run, { _assessment: [{ ...daily, checkPPE: 'No', checkChainsaw: 'No' }] });
}
function notes(run: WorkbookRun, decision = 'proceed', reassessment = 'Yes') {
  return openSafety(run).map((check) => ({
    ...emptySafetyNote(check), controls: 'Replaced defective equipment', officeDiscussion: 'Discussed with office',
    outcome: 'Replacement checked on site', decision, reassessment,
  }));
}
describe('Audited daily safety follow-up', () => {
  it('retains multiple failures across answer editing, reload and forged ledger patches', () => {
    const run = failed();
    expect(openSafety(run)).toHaveLength(2);
    const edited = { ...run.answers, _assessment: [{ ...daily }] };
    const result = prepareWorkbookPatch(JSON.parse(JSON.stringify(run)), { answers: edited, safetyChecks: [] }, true);
    expect(result.errors.filter((e) => e.includes('Resolve and pass'))).toHaveLength(2);
    expect(result.patch.safetyChecks?.[0].history[0]).toMatchObject({ kind: 'failed', by: 'lead', answer: 'No' });
    expect(result.patch.safetyChecks?.[0].history[0].at).toMatch(/^20/);
  });
  it('requires complete documentation and a passing reassessment for every failure', () => {
    const run = failed();
    const answers = { ...run.answers, _assessment: [{ ...daily }], _safetyFollowup: notes(run) };
    expect(prepareWorkbookPatch(run, { answers }, true, false, 'lead').errors).toEqual([]);
    for (const invalid of [
      { controls: '' }, { officeDiscussion: '' }, { outcome: '' }, { reassessment: 'No' }, { failure: 99 },
    ]) {
      const changed = { ...answers, _safetyFollowup: [answers._safetyFollowup[0], { ...answers._safetyFollowup[1], ...invalid }] };
      expect(prepareWorkbookPatch(run, { answers: changed }, true).errors.join(' ')).toContain('Resolve and pass');
      expect(prepareWorkbookPatch(run, { answers: changed }, false).errors).toEqual([]);
    }
    expect(prepareWorkbookPatch(run, { answers }, true, false, 'office').errors.join(' ')).toContain('assigned visit lead');
    expect(prepareWorkbookPatch(run, { answers: { ...answers, _assessment: [{ ...daily, checkPPE: 'No' }] } }, true).errors.join(' ')).toContain('Resolve and pass');
  });
  it('does not reuse a prior resolution when the same risk fails again', () => {
    const run = failed();
    const resolved = save(run, { ...run.answers, _assessment: [{ ...daily }], _safetyFollowup: notes(run) });
    expect(openSafety(resolved)).toHaveLength(0);
    const again = save(resolved, { ...resolved.answers, _assessment: [{ ...daily, checkPPE: 'No' }] });
    expect(openSafety(again)).toHaveLength(1);
    expect(openSafety(again)[0].failure).toBe(2);
    expect(openSafety(again)[0].history.filter((h) => h.kind === 'failed')).toHaveLength(2);
    expect(prepareWorkbookPatch(again, { answers: { ...again.answers, _assessment: [{ ...daily }] } }, true).errors.join(' ')).toContain('Resolve and pass');
  });
  it('latches an unsaved failure even if its conditional question is subsequently hidden', () => {
    const run = fresh();
    const answers = { ...run.answers, _safetyFailed: [{ fieldId: 'rope', afterFailure: 0 }] };
    expect(prepareWorkbookPatch(run, { answers }, true).errors.join(' ')).toContain('Lowering rope');
    const saved = save(run, answers);
    const resolved = save(saved, { ...saved.answers, _safetyFollowup: notes(saved) });
    expect(openSafety(resolved)).toHaveLength(0);
    expect(resolved.safetyChecks?.[0].history[0].answer).toBe('No');
  });
  it('keeps earlier days visible without carrying their answers or blocking the new day', () => {
    const run = failed();
    const previous = JSON.stringify(run.safetyChecks);
    const next = { ...run, visitDate: '2026-12-10', answers: { _assessment: [{ ...daily }] } };
    const result = prepareWorkbookPatch(next, {}, true);
    expect(result.errors).toEqual([]);
    expect(JSON.stringify(result.patch.safetyChecks)).toBe(previous);
    expect(openSafety(next, true)).toHaveLength(2);
    expect(openSafety(next)).toHaveLength(0);
  });
  it('records stopped work with an explicit incomplete result, reasons and separate signature', () => {
    const run = failed();
    const patch = { outcome: incompleteJob, answers: {
      ...run.answers, _assessment: [{ checkPPE: 'No', checkChainsaw: 'No' }],
      _safetyFollowup: notes(run, 'stop', 'No'),
      _stop: [{ requested: true, reason: 'Replacement equipment unavailable', lead: 'Lead', signature, acknowledged: true }],
    } };
    const result = prepareWorkbookPatch(run, patch, true, true, 'lead');
    expect(result.errors).toEqual([]);
    expect(result.patch.outcome).toBe(incompleteJob);
    expect(openSafety({ ...run, ...result.patch })).toHaveLength(2);
    expect(prepareWorkbookPatch(run, { ...patch, outcome: readyToInvoice }, true, true).errors.join(' ')).toContain('Job incomplete');
    expect(prepareWorkbookPatch(run, { ...patch, answers: { ...patch.answers, _stop: [{ reason: '' }] } }, true, true).errors.join(' ')).toContain('signature');
    expect(prepareWorkbookPatch(run, patch, true, false).errors.join(' ')).toContain('Resolve and pass');
  });
  it('clears an abandoned provisional stop result before normal job result selection', () => {
    const run = { ...fresh(), outcome: incompleteJob };
    const result = prepareWorkbookPatch(run, { answers: { ...run.answers, _stop: [{ requested: false }] } }, true);
    expect(result.errors).toEqual([]);
    expect(result.patch.outcome).toBe('');
  });
  it('guards job completion, exposes the audit to crew and office, and emits no safety notifications', () => {
    const run = failed();
    const complete = prepareWorkbookPatch({ ...run, stage: 'job-sheet' }, { outcome: readyToInvoice,
      answers: { ...run.answers, _jobSheet: [{ crewLead: 'Lead', actualMinutes: 5, customerStatus: 'Unavailable' }] } }, true);
    expect(complete.errors.join(' ')).toContain('Resolve and pass');
    const report = defaultSettings.reports.find((r) => r.id === 'checks')!;
    expect(reportRows([run], report, '2026-12-09')[0].detail).toContain('PPE');
    expect(evaluateRules(run, defaultSettings).some((e) => e.key.includes('safety/'))).toBe(false);
    expect(evaluateRules({ ...run, stage: 'stopped', outcome: incompleteJob }, defaultSettings)).toEqual([]);
    expect(JSON.stringify(createSheet(run, defaultSettings, 'crew'))).toContain('Original failed answer');
    expect(JSON.stringify(createSheet(run, defaultSettings, 'internal'))).toContain('Original failed answer');
    expect(JSON.stringify(createSheet(run, defaultSettings, 'customer'))).not.toContain('Original failed answer');
  });
});
