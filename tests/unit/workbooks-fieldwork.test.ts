import { describe, expect, it } from 'vitest';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { joeTemplate } from '@/lib/workbooks/template';
import { prepareWorkbookPatch } from '@/lib/workbooks/validation';
import { incompleteJob, readyToInvoice } from '@/lib/workbooks/job-results';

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
    expect(prepareWorkbookPatch(sheet, {
      ...patch,
      answers: { _jobSheet: [{ crewLead: 'Lead' }] },
    }, true).errors).toContain('Record the reason or describe what work is outstanding.');
  });
});
