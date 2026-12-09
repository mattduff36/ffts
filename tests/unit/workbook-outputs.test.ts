import { describe, expect, it } from 'vitest';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { joeTemplate } from '@/lib/workbooks/template';
import { jobResults } from '@/lib/workbooks/job-results';
import {
  applicableActions,
  createSheet,
  csvContent,
  defaultSettings,
  evaluateRules,
  exportGrid,
  findings,
  reportRows,
  settingsSchema,
  workingDayBefore,
} from '@/lib/workbooks/outputs';

function pilot(): WorkbookRun {
  return {
    id: 'pilot',
    title: 'Arboricultural survey',
    customer: 'Development Council',
    site: 'Example Park',
    template: structuredClone(joeTemplate),
    stage: 'assessment',
    visitDate: '2026-12-08',
    outcome: '',
    answers: {
      'work-items': [
        {
          _rowId: 'first',
          'item-description': 'Tree 1',
          'item-cost': 100,
          'item-photos': [{ src: 'data:image/jpeg;base64,YQ==', caption: 'Trunk' }],
        },
        { _rowId: 'second', 'item-description': 'Tree 2', 'item-cost': 50 },
      ],
      'site-assessment': [
        {
          tpo: 'Check required',
          conservation: 'Check required',
          'site-risks': 'No',
          'day-wildlife': 'Yes',
        },
      ],
      equipment: [{ 'hired-plant': 'Yes', 'hire-details': 'Tracked platform · one day' }],
    },
  } as unknown as WorkbookRun;
}

describe('workbook rules', () => {
  it('does not turn a manually recorded job result into a reminder or scheduling action', () => {
    for (const outcome of jobResults) {
      const workbook = { ...pilot(), stage: 'complete' as const, outcome };
      expect(findings(workbook, 'revisit')).toEqual([]);
      expect(findings(workbook, 'report')).toEqual([]);
    }
  });
  it('keeps independent checks and the visit assessment, with deterministic keys', () => {
    const a = pilot();
    const actions = evaluateRules(a, defaultSettings);
    expect(actions.filter((e) => e.key.includes(':check:'))).toHaveLength(2);
    expect(actions.find((e) => e.key.includes(':assessment:'))?.due).toBe('2026-12-07');
    expect(actions.find((e) => e.key.includes(':hire:'))?.title).toContain('Tracked platform');
    expect(actions.some((e) => e.key.includes(':risk:'))).toBe(false);
    expect(evaluateRules(a, defaultSettings)).toEqual(actions);
    a.visitDate = '2026-12-14';
    expect(evaluateRules(a, defaultSettings).find((e) => e.key.includes(':assessment:'))?.due).toBe(
      '2026-12-11'
    );
    a.answers['site-assessment'][0].tpo = 'No';
    expect(findings(a, 'check')).toHaveLength(1);
  });
  it('supports role selection, holidays, pausing and specific answer matches', () => {
    const settings = structuredClone(defaultSettings);
    settings.rules = [
      {
        ...settings.rules[0],
        trigger: 'answer',
        fieldId: 'day-wildlife',
        answer: 'Yes',
        recipient: 'Office',
        workingDays: 1,
      },
    ];
    settings.holidays = ['2026-12-07'];
    expect(evaluateRules(pilot(), settings)[0]).toMatchObject({
      due: '2026-12-04',
      recipient: 'Office',
    });
    settings.rules[0].enabled = false;
    expect(evaluateRules(pilot(), settings)).toEqual([]);
    expect(workingDayBefore('', 1, [])).toBe('');
    expect(settingsSchema.safeParse(defaultSettings).success).toBe(true);
    expect(settingsSchema.safeParse({ ...settings, reports: [] }).success).toBe(false);
  });
  it('flags a revisit only for a submitted partial or return visit', () => {
    const a = pilot();
    a.outcome = 'Further work required';
    expect(findings(a, 'revisit')).toEqual([]);
    a.stage = 'complete';
    expect(findings(a, 'revisit')).toHaveLength(1);
    expect(applicableActions(a, defaultSettings).has('flag-revisit')).toBe(true);
    expect(applicableActions(a, defaultSettings).has('prepare-report')).toBe(true);
    expect(
      applicableActions(a, {
        ...defaultSettings,
        rules: defaultSettings.rules.map((r) => ({ ...r, action: 'follow-up' })),
      }).has('flag-revisit')
    ).toBe(false);
    expect(
      settingsSchema.safeParse({
        ...defaultSettings,
        rules: [{ ...defaultSettings.rules[0], action: 'flag-revisit' }],
      }).success
    ).toBe(false);
    expect(findings(a, 'assessment')).toEqual([]);
    expect(findings(a, 'hire')).toEqual([]);
  });
});

describe('workbook audiences and exports', () => {
  it('projects one safe document for screen, PDF and quote attachment', () => {
    const a = pilot();
    a.answers._jobSheet = [
      {
        equipment: 'Internal hire note',
        notes: 'Office note',
        customerStatus: 'Unavailable',
        customerName: 'Old signature name',
        signature: 'data:image/png;base64,YQ==',
      },
    ];
    a.answers._completion = [
      {
        sourceSection: 'work-items',
        sourceRowId: 'first',
        description: 'Internal fallback description',
        result: 'Done',
        notes: 'Internal line note',
      },
    ];
    const publicCopy = JSON.stringify(createSheet(a, defaultSettings, 'customer'));
    expect(publicCopy).toContain('Tree 1');
    expect(publicCopy).toContain('Trunk');
    for (const secret of [
      'Estimated cost',
      'Internal hire note',
      'Office note',
      'Internal line note',
      'Old signature name',
      'Internal fallback description',
    ])
      expect(publicCopy).not.toContain(secret);
    expect(JSON.stringify(createSheet(a, defaultSettings, 'internal'))).toContain('Estimated cost');
    expect(JSON.stringify(createSheet(a, defaultSettings, 'crew'))).not.toContain('Estimated cost');
    const settings = structuredClone(defaultSettings);
    settings.documents[2].photos = false;
    settings.documents[2].omitFields = ['work-items/item-description'];
    expect(JSON.stringify(createSheet(a, settings, 'customer'))).not.toContain('Tree 1');
    expect(JSON.stringify(createSheet(a, settings, 'customer'))).not.toContain('data:image');
  });
  it('discards stale branch answers even if a descendant has a value', () => {
    const a = pilot();
    a.template.sections = [
      {
        id: 's',
        title: 'S',
        fields: [
          { id: 'parent', label: 'Has risk?', type: 'yesno', audience: 'customer' },
          {
            id: 'child',
            label: 'Detail',
            type: 'choice',
            condition: { fieldId: 'parent', equals: 'Yes' },
            audience: 'customer',
          },
          {
            id: 'last',
            label: 'Final',
            type: 'text',
            condition: { fieldId: 'child', equals: 'X' },
            audience: 'customer',
          },
        ],
      },
    ];
    a.answers = { s: [{ parent: 'No', child: 'X', last: 'Hidden data' }] };
    expect(JSON.stringify(createSheet(a, defaultSettings, 'customer'))).not.toContain(
      'Hidden data'
    );
    expect(findings(a, 'answer', 'last', 'Hidden data')).toEqual([]);
  });
  it('keeps one report row per job, sorts groups, and filters the next ISO week', () => {
    const a = pilot(),
      b = { ...pilot(), id: 'other', visitDate: '2026-12-15' };
    const withAnswers = {
      ...defaultSettings.reports[0],
      answers: [
        {
          templateId: a.template.id,
          sectionId: 'work-items',
          fieldId: 'item-description',
          label: 'Trees',
        },
      ],
    };
    const byJob = reportRows([a], withAnswers, '2026-12-06');
    expect(byJob[0].answerCells).toEqual(['Tree 1 · Tree 2']);
    expect(exportGrid(withAnswers, byJob)[0].at(-1)).toBe('Trees');
    const rows = reportRows([a, b], defaultSettings.reports[1], '2026-12-06');
    expect(rows).toHaveLength(1);
    expect(rows[0].runId).toBe('pilot');
    const checks = reportRows([a], defaultSettings.reports[0], '2026-12-06');
    const closed = evaluateRules(a, defaultSettings)
      .filter((e) => e.key.includes(':check:'))
      .map((e) => ({ key: e.key, status: 'resolved' as const }));
    expect(reportRows([a], defaultSettings.reports[0], '2026-12-06', closed)).toHaveLength(0);
    expect(checks).toHaveLength(1);
    expect(exportGrid(defaultSettings.reports[0], checks)).toHaveLength(2);
    expect(csvContent([['=formula', 'A"B', 'x,y']])).toContain('"\'=formula","A""B","x,y"');
  });
});
