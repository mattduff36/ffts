import { describe, it, expect } from 'vitest';
import { capacityEnd, scheduleVisitIntervalsOverlap } from '@/lib/utils/scheduling';
import { surveyRows, unresolvedChecks } from '@/lib/enquiry-review';
import { joeTemplate } from '@/lib/workbooks/template';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { allowedChange } from '@/lib/enquiries';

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