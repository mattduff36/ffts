import { describe, it, expect } from 'vitest';
import { capacityEnd, scheduleVisitIntervalsOverlap } from '@/lib/utils/scheduling';
import { surveyRows, unresolvedChecks } from '@/lib/enquiry-review';
import { joeTemplate } from '@/lib/workbooks/template';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { allowedChange } from '@/lib/enquiries';
import { draftDefaults } from '@/lib/server/enquiry-quote-defaults';

describe('Approved quote text', () => {
  const run = (rows: Record<string, unknown>[], historical = false) => {
    const template = structuredClone(joeTemplate);
    if (!historical) template.sections.find(s => s.id === 'work-items')!.fields.push(
      { id: 'enquiry-crew', type: 'number', audience: 'crew', label: 'Estimated crew size' },
      { id: 'enquiry-hours', type: 'number', audience: 'crew', label: 'Estimated hours on site' });
    return { template, answers: { 'work-items': rows, 'site-assessment': [{ method: 'Private assessment' }] } } as WorkbookRun;
  };
  const first = { 'item-description': 'T1', 'item-details': 'Reduce crown', 'enquiry-hours': 1.5, 'enquiry-crew': 3 };
  it('uses the explicit job estimate without leaking private plant or cost into the draft', () => {
    const draft = draftDefaults('', [run([first, first])], { amount: 789123, crew: 4, site: 135, travel: 60, plant: 'INTERNAL' });
    expect(draft).toMatchObject({ staff: 4, duration: 2.25 });
    expect(JSON.stringify(draft)).not.toMatch(/789123|INTERNAL/);
  });
  it('keeps multiple trees together with their own work, not internal resources, photos, raw answers or assessments', () => {
    const { estimates, ...copy } = draftDefaults('Do not use request', [run([
      { ...first, 'item-resource': 'Private equipment', 'item-cost': 'Private price', 'item-photos': ['Private photo'] },
      { ...first, 'item-description': 'T2', 'item-details': 'Prune', 'enquiry-crew': 4, other: 'Private raw' },
    ])]);
    expect(copy.descriptions).toEqual(['T1 — Reduce crown', 'T2 — Prune']);
    expect(copy.scope).toEqual(copy.descriptions.join('\n'));
    expect(copy.summary).toEqual(copy.scope);
    expect(JSON.stringify(copy)).not.toMatch(/Private|request/);
    expect(estimates[0]).toMatchObject({ resources: 'Private equipment', hours: 1.5, crew: 3 });
    expect(copy.duration).toBeNull();
    expect(copy.staff).toBeNull();
    expect(copy.warnings).toHaveLength(2);
  });
  it('trusts only a single explicit hour estimate at minute precision, not historical or empty values', () => {
    expect(draftDefaults('', [run([first])])).toMatchObject({ duration: 1.5, staff: 3 });
    expect(draftDefaults('', [run([{ ...first, 'enquiry-hours': 1.003 }])]).duration).toBeNull();
    expect(draftDefaults('', [run([first], true)])).toMatchObject({ duration: null, staff: null, title: 'T1 — Reduce crown' });
    expect(draftDefaults('Do not use request', [run([])])).toMatchObject({ descriptions: [], scope: '', title: '' });
    const privateRun = run([first]);
    privateRun.template.sections.find(s => s.id === 'work-items')!.fields.find(f => f.id === 'item-details')!.audience = 'internal';
    expect(JSON.stringify(draftDefaults('', [privateRun]))).not.toContain('Reduce crown');
  });
});

describe('completed quoting visits', () => {
  const at = (time: string) => '2026-12-23T' + time + ':00Z';
  const visit = { starts_at: at('10:00'), ends_at: at('11:00') };
  it.each([['09:00','10:00'],['10:30','10:30'],['12:00','11:00']])('releases at %s without changing booked bounds', (time, end) => {
    const released = {...visit, enquiry_released_at: at(time)};
    expect(capacityEnd(released)).toBe(at(end));
    expect(scheduleVisitIntervalsOverlap(released, {starts_at:at(end),ends_at:at('12:00')})).toBe(false);
    expect(scheduleVisitIntervalsOverlap(released, {starts_at:at('09:00'),ends_at:at('12:00')})).toBe(end !== '10:00');
    expect(capacityEnd(visit)).toBe(at('11:00'));
  });
  it('limits review to managers after completion', () => {
    expect(allowedChange(false,'Complete','review')).toBe(false);
    expect(allowedChange(true,'Complete','review')).toBe(true);
    expect(allowedChange(true,'New','review')).toBe(false);
    expect(allowedChange(false,'Complete','survey')).toBe(false);
  });
  it('summarises visible answers only, with unresolved and missing checks', () => {
    const run = { template: joeTemplate, answers: {
      'site-assessment': [{conservation:'Check required',tpo:'No',height:'No','access-method':'Climbing'}],
      'work-items': [{'item-description':'T1','item-details':'Reduce crown'}],
    } } as unknown as WorkbookRun;
    expect(unresolvedChecks(run)).toHaveLength(2);
    expect(unresolvedChecks(run).join(' ')).toMatch(/conservation area/);
    expect(JSON.stringify(surveyRows(run))).not.toContain('Climbing');
    expect(surveyRows(run)[0].title).toContain('T1');
  });
});