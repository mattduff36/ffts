import { describe, expect, it } from 'vitest';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { arrangeRisks, dailyDefaults, riskNumbers } from '@/lib/workbooks/daily';
import { createSheet, defaultSettings } from '@/lib/workbooks/outputs';
import { joeTemplate } from '@/lib/workbooks/template';
import { prepareWorkbookPatch } from '@/lib/workbooks/validation';
import { incompleteJob, readyToInvoice } from '@/lib/workbooks/job-results';

const signed = 'data:image/png;base64,iVBORw0KGgo=';
const daily = {
  dailyAccess: 'Gate',
  dailyHospital: 'Hospital',
  dailyWelfare: 'Cabin',
  confirmedSite: 'Acknowledged',
  firstAid: 'Leader',
  meetSite: 'Yes',
  signal: 'Yes',
  heightToday: 'No',
  riskDocs: 'Site',
  coshh: 'None',
  addRisk1: 'No',
  safeToday: 'Yes',
  rigging: 'No',
  terrain: 'No',
  water: 'No',
  checkPPE: 'Yes',
  checkChainsaw: 'Not in use',
  checkClimbingequipment: 'Not in use',
  checkMEWP: 'Not in use',
  checkChipper: 'Not in use',
  checkHedgetrimmer: 'Not in use',
  checkLadders: 'Not in use',
  operators: 0,
  conditions: 'Dry',
  changed: 'No',
  lead: 'Lead',
  signature: signed,
  acknowledged: true,
};
function run(stage: WorkbookRun['stage'], answers: WorkbookRun['answers']): WorkbookRun {
  return {
    id: 'demo',
    title: 'Canopy survey',
    customer: 'Synthetic estate',
    customerId: 'c',
    site: 'Demo site',
    siteId: 's',
    contact: '',
    address: '',
    stage,
    template: joeTemplate,
    answers,
    visitDate: '2026-12-08',
    outcome: '',
    quoteId: '',
    quoteRef: '',
    visitId: 'v',
    assignedTo: 'lead',
    revision: 1,
    createdAt: '',
    updatedAt: '',
  };
}

describe('Workbooks field answers', () => {
  it('retains legacy and more than five risks, validates controls and keeps evidence out of customer reports', () => {
    const sheet = run('assessment', {});
    const row: Record<string, unknown> = { ...daily, addRisk1: 'Yes', hazard1: 'Tree', control1: 'Fence' };
    for (let n = 2; n <= 7; n++) {
      row['hazard' + n] = 'Custom risk ' + n;
      row['control' + n] = 'Control ' + n;
    }
    row.riskAction7 = 'Area secured';
    row.riskPhoto7 = [{ id: 'image', name: 'Evidence', caption: 'Fence', src: 'data:image/jpeg;base64,/9j/' }];
    const save = (input: typeof row, submit = true) =>
      prepareWorkbookPatch(sheet, { answers: { _assessment: [input] } }, submit);
    expect(save({ ...row, control7: '  ' }).issues).toContainEqual(expect.objectContaining({ fieldId: 'control7' }));
    expect(save({ ...row, control7: '' }, false).errors).toEqual([]);
    expect(save({ ...row, riskPhoto7: ['unsafe'] }).errors.length).toBeGreaterThan(0);
    const saved = save(row);
    expect(saved.errors).toEqual([]);
    const stored = saved.patch.answers!._assessment[0];
    expect(riskNumbers(stored)).toHaveLength(7);
    expect(stored.hazard1).toBe('Tree');
    const reordered = arrangeRisks(stored, [7, 1]);
    expect(reordered.hazard1).toBe('Custom risk 7');
    expect(reordered.riskPhoto1).toEqual(row.riskPhoto7);
    expect(reordered.control2).toBe('Fence');
    expect(riskNumbers(reordered)).toHaveLength(2);
    const updated = { ...sheet, ...saved.patch };
    expect(JSON.stringify(createSheet(updated, defaultSettings, 'internal'))).toContain('Area secured');
    expect(JSON.stringify(createSheet(updated, defaultSettings, 'customer'))).not.toContain('Custom risk 7');
  });
  it('requires controls for risks added on the job sheet before completion', () => {
    const sheet = run('job-sheet', {});
    const result = prepareWorkbookPatch(sheet, { answers: { _jobSheet: [{ hazard1: 'New risk' }] } }, true);
    expect(result.issues).toContainEqual(expect.objectContaining({ fieldId: 'control1', sectionId: '_jobSheet' }));
  });
  it('keeps a recorded risk on an active branch and removes hidden responses on changed branches', () => {
    const sheet = run('survey', {
      'site-assessment': [
        {
          'site-risks': 'Yes',
          height: 'Yes',
          'access-method': 'Climbing',
          'mewp-unsuitable': 'Restricted access',
        },
      ],
      risks: [{ _rowId: 'r1', risk: 'Footpath', controls: 'Barriers' }],
    });
    expect(prepareWorkbookPatch(sheet, {}, false).patch.answers?.risks[0].controls).toBe(
      'Barriers'
    );
    const answers = {
      ...sheet.answers,
      'site-assessment': [
        {
          'site-risks': 'No',
          height: 'No',
          'access-method': 'Climbing',
          'mewp-unsuitable': 'Restricted access',
        },
      ],
    };
    const changed = prepareWorkbookPatch(sheet, { answers }, false);
    expect(changed.patch.answers?.risks[0]).toEqual({ _rowId: 'r1' });
    expect(changed.patch.answers?.['site-assessment'][0]['mewp-unsuitable']).toBeUndefined();
  });
  it('starts each visit from survey details without inheriting confirmations or signatures', () => {
    const site = {
      'vehicle-access': 'No',
      'access-alternative': 'Gate',
      'nearest-ae': 'Hospital',
      welfare: 'Cabin',
    };
    const day = dailyDefaults(site);
    expect(day.dailyHospital).toBe('Hospital');
    day.dailyAccess = 'Other gate';
    expect(dailyDefaults(site)).toEqual({
      dailyAccess: 'Gate',
      dailyHospital: 'Hospital',
      dailyWelfare: 'Cabin',
    });
    expect(dailyDefaults().dailyHospital).toBeUndefined();
  });
  it('validates visible branches, accepts unresolved drafts and protects crew signatures', () => {
    const sheet = run('assessment', {});
    const save = (extra: Record<string, unknown>, advance = true) =>
      prepareWorkbookPatch(sheet, { answers: { _assessment: [{ ...daily, ...extra }] } }, advance);
    for (const extra of [
      { safeToday: 'No' },
      { checkPPE: 'No' },
      { rigging: 'Yes' },
      { water: 'Yes' },
      { terrain: 'Yes', avoid: 'No', pedestrian: 'No', ropeAccess: 'No' },
      { addRisk1: 'Yes' },
      { operators: 1 },
    ]) {
      expect(save(extra).errors.length).toBeGreaterThan(0);
      expect(save(extra, false).errors).toEqual([]);
    }
    expect(save({ operators: 1, operatorSign1: 'url' }, false).errors).toContain(
      'Invalid entry: Operator 1 signature'
    );
    const saved = save({
      waterPlan: 'hidden',
      operators: 1,
      operatorName1: 'Test operator',
      operatorAck1: 'Acknowledged',
      operatorSign1: signed,
    });
    expect(saved.errors).toEqual([]);
    expect(saved.patch.answers?._assessment[0]).not.toHaveProperty('waterPlan');
    const record = { ...sheet, ...saved.patch };
    expect(JSON.stringify(createSheet(record, defaultSettings, 'crew'))).toContain(
      'Operator 1 signature'
    );
    expect(JSON.stringify(createSheet(record, defaultSettings, 'customer'))).not.toContain(
      'Test operator'
    );
  });
  it('enforces survey-requested wildlife observations and isolates the assessment write', () => {
    const sheet = run('assessment', { 'site-assessment': [{ 'day-wildlife': 'Yes' }] });
    const section = { conditions: 'Dry', changed: 'No', lead: 'Test lead', acknowledged: true };
    const result = prepareWorkbookPatch(
      sheet,
      { answers: { 'site-assessment': [{ 'day-wildlife': 'No' }], _assessment: [section] } },
      true
    );
    expect(result.errors.join(' ')).toMatch(/wildlife/);
    expect(result.errors.join(' ')).toMatch(/signature/);
    expect(result.patch.answers?.['site-assessment']).toEqual(sheet.answers['site-assessment']);
    expect(
      prepareWorkbookPatch(
        sheet,
        {
          answers: {
            _assessment: [
              {
                ...daily,
                ...section,
                signature: 'data:image/png;base64,iVBORw0KGgo=',
                wildlifeResult: 'Controls required',
                wildlifeNotes: 'Survey before work',
              },
            ],
          },
        },
        true
      ).errors
    ).toEqual([]);
  });
  it('prevents closing a whole job with an outstanding item and rejects image URLs', () => {
    const sheet = run('job-sheet', { 'work-items': [{ _rowId: 't1', 'item-description': 'T1' }] });
    const answers = {
      _completion: [
        {
          sourceSection: 'work-items',
          sourceRowId: 't1',
          result: 'Further work required',
          afterPhotos: [
            { id: 'x', name: 'test', caption: '', src: 'https://example.invalid/picture' },
          ],
        },
      ],
      _jobSheet: [{ actualMinutes: 60, crewLead: 'Lead', customerStatus: 'Unavailable' }],
    };
    const result = prepareWorkbookPatch(sheet, { answers, outcome: readyToInvoice }, true);
    expect(result.errors.join(' ')).toMatch(/unfinished items/);
    expect(result.errors.join(' ')).toMatch(/unsupported image/);
  });
  it('records an incomplete job with a reason and without invented completion details', () => {
    const sheet = run('job-sheet', { 'work-items': [{ _rowId: 't1', 'item-description': 'T1' }] });
    const patch = {
      outcome: incompleteJob,
      answers: { _jobSheet: [{ crewLead: 'Lead', notes: 'Access unavailable' }] },
    };
    expect(prepareWorkbookPatch(sheet, patch, true).errors).toEqual([]);
    expect(
      prepareWorkbookPatch(
        sheet,
        {
          ...patch,
          answers: { _jobSheet: [{ crewLead: 'Lead' }] },
        },
        true
      ).errors
    ).toContain('Record the reason or describe what work is outstanding.');
  });
  it('locates conditional daily, stopped-work, completion and customer-signature errors', () => {
    const assessment = prepareWorkbookPatch(run('assessment', {}), {
      answers: { _assessment: [{ ...daily, water: 'Yes', operators: 1 }] },
    }, true);
    expect(assessment.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ sectionId: '_assessment', fieldId: 'waterPlan' }),
      expect.objectContaining({ sectionId: '_assessment', fieldId: 'operatorSign1' }),
    ]));
    expect(assessment.errors.every((message) => assessment.issues.some((issue) => issue.message === message))).toBe(true);
    const stopped = prepareWorkbookPatch(run('assessment', {}), {
      outcome: incompleteJob, answers: { _assessment: [daily], _stop: [{ requested: true }] },
    }, false, true);
    expect(stopped.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ sectionId: '_stop', fieldId: 'reason' }),
      expect.objectContaining({ sectionId: '_stop', fieldId: 'signature' }),
    ]));
    const sheet = run('job-sheet', { 'work-items': [{ _rowId: 't1', 'item-description': 'T1' }] });
    const completion = prepareWorkbookPatch(sheet, {
      outcome: readyToInvoice, answers: { _jobSheet: [{ crewLead: 'Lead', actualMinutes: 60, customerStatus: 'Signed on site' }] },
    }, true);
    expect(completion.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ sectionId: '_completion', rowId: 't1', fieldId: 'result' }),
      expect.objectContaining({ sectionId: '_jobSheet', fieldId: 'customerName' }),
      expect.objectContaining({ sectionId: '_jobSheet', fieldId: 'signature' }),
    ]));
  });
});
