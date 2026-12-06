const londonDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function bookingReminderCutoff(now: Date, holidays: Set<string>): string | null {
  if (holidays.size === 0) throw new Error('England and Wales bank holiday calendar unavailable.');
  const today = londonDate.format(now);
  const day = new Date(today + 'T12:00:00Z');
  const working = () => day.getUTCDay() !== 0 && day.getUTCDay() !== 6
    && !holidays.has(day.toISOString().slice(0, 10));
  if (!working()) return null;
  // Acceptances before this date have had five complete business days.
  for (let count = 0; count < 5;) {
    day.setUTCDate(day.getUTCDate() - 1);
    if (working()) count++;
  }
  return day.toISOString().slice(0, 10);
}

export function bookingReminderHref(source: string | null | undefined) {
  const match = /^quote_booking_reminder:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(source ?? '');
  return match ? '/quotes?quote_id=' + match[1] : null;
}
