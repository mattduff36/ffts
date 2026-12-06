import { describe, expect, it } from 'vitest';
import {
  activeAnswers,
  isVisible,
  joeTemplate,
  validateTemplate,
  type WorkbookTemplate,
} from '../../lib/workbooks/template';

describe('workbook designer publishing and branching', () => {
  it('accepts the seeded workbook with unique, source-stable fields', () => {
    expect(validateTemplate(joeTemplate)).toEqual([]);
    const fields = joeTemplate.sections.flatMap((s) => s.fields);
    expect(new Set(fields.map((f) => f.id)).size).toBe(fields.length);
    expect(fields.find((f) => f.id === 'item-cost')?.audience).toBe('internal');
    expect(fields.find((f) => f.id === 'wildlife-probability')?.options).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
  });
  it('rejects a dangling or forward condition after an editor reorder', () => {
    const draft: WorkbookTemplate = structuredClone(joeTemplate);
    const section = draft.sections[1];
    const field = section.fields.find((f) => f.id === 'machine-type')!;
    section.fields.unshift(...section.fields.splice(section.fields.indexOf(field), 1));
    expect(validateTemplate(draft).join(' ')).toMatch(/earlier question/);
  });
  it('rejects branches from a different repeat entry and invalid choices', () => {
    const draft = structuredClone(joeTemplate);
    draft.sections[2].fields[0].condition = { fieldId: 'item-description', equals: 'Item A' };
    draft.sections[1].fields.find((f) => f.id === 'mewp-unsuitable')!.condition!.equals =
      'Removed option';
    const errors = validateTemplate(draft).join(' ');
    expect(errors).toMatch(/earlier question/);
    expect(errors).toMatch(/existing source answer/);
  });
  it('ignores stale downstream answers when an earlier answer changes', () => {
    const fields = joeTemplate.sections[1].fields;
    const saved = {
      height: 'No',
      'access-method': 'Climbing',
      anchors: 'No',
      'adjacent-anchors': 'No',
      machine: 'Yes',
      'machine-type': 'Loader',
    };
    const active = activeAnswers(fields, saved);
    expect(active['machine-type']).toBe('Loader');
    expect(active['access-method']).toBeUndefined();
    expect(
      isVisible(
        fields.find((f) => f.id === 'alternative-controls')!,
        active
      )
    ).toBe(false);
  });
  it('supports convergent routes and multi-choice condition values', () => {
    const fields = joeTemplate.sections[1].fields;
    const ground = fields.find((f) => f.id === 'ground')!;
    expect(isVisible(ground, { 'access-method': 'MEWP' })).toBe(true);
    expect(isVisible(ground, { 'partial-mewp': 'Yes' })).toBe(true);
    expect(isVisible(ground, { 'partial-mewp': 'No' })).toBe(false);
    const other = joeTemplate.sections[3].fields.find((f) => f.id === 'other-tools')!;
    expect(isVisible(other, { tools: ['Rigging kit', 'Other'] })).toBe(true);
  });
  it('returns readable validation errors for malformed submissions', () => {
    expect(validateTemplate(null).length).toBeGreaterThan(0);
    expect(
      validateTemplate({ id: 'constructor', name: '', sections: [null] }).length
    ).toBeGreaterThan(0);
  });
});
