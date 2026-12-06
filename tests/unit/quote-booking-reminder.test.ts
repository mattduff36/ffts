import { describe, expect, it } from 'vitest';
import { bookingReminderCutoff, bookingReminderHref } from '@/lib/quotes/booking-reminder';

const holidays = new Set(['2026-05-25','2026-12-25','2026-12-28']);
const cutoff = (date: string) => bookingReminderCutoff(new Date(date), holidays);

describe('quote first-booking reminder', () => {
  it('allows five full working days after Monday acceptance', () => {
    expect(cutoff('2026-12-07T07:00:00Z')).toBe('2026-11-30');
    expect(cutoff('2026-12-08T07:00:00Z')).toBe('2026-12-01');
  });
  it('excludes weekends, bank holidays and the acceptance day', () => {
    expect(cutoff('2026-05-25T07:00:00Z')).toBeNull();
    expect(cutoff('2026-05-31T07:00:00Z')).toBeNull();
    expect(cutoff('2026-06-01T07:00:00Z')).toBe('2026-05-22');
    expect(cutoff('2026-06-02T07:00:00Z')).toBe('2026-05-26');
    expect(cutoff('2026-12-31T07:00:00Z')).toBe('2026-12-22');
  });
  it('uses London dates across British Summer Time and rejects an unavailable calendar', () => {
    expect(cutoff('2026-06-01T23:30:00Z')).toBe('2026-05-26');
    expect(() => bookingReminderCutoff(new Date(),new Set())).toThrow();
  });
  it('links only recognised booking notifications to a local quote', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(bookingReminderHref('quote_booking_reminder:' + id)).toBe('/quotes?quote_id=' + id);
    expect(bookingReminderHref('quote_booking_reminder://untrusted')).toBeNull();
    expect(bookingReminderHref(undefined)).toBeNull();
  });
});
