import { addDays, eachDayOfInterval, format, isValid, parseISO, startOfWeek } from 'date-fns';

const SCHEDULING_TIME_ZONE = 'Europe/London';

export const SCHEDULE_QUOTE_STAGES = {
  draft: 'draft',
  pending: 'pending',
  accepted: 'accepted',
} as const;

export type ScheduleQuoteStage =
  (typeof SCHEDULE_QUOTE_STAGES)[keyof typeof SCHEDULE_QUOTE_STAGES];

const SCHEDULE_QUOTE_STAGE_BY_STATUS: Record<string, ScheduleQuoteStage> = {
  draft: SCHEDULE_QUOTE_STAGES.draft,
  changes_requested: SCHEDULE_QUOTE_STAGES.draft,
  pending_internal_approval: SCHEDULE_QUOTE_STAGES.pending,
  approved: SCHEDULE_QUOTE_STAGES.pending,
  sent: SCHEDULE_QUOTE_STAGES.pending,
  won: SCHEDULE_QUOTE_STAGES.accepted,
  ready_to_invoice: SCHEDULE_QUOTE_STAGES.accepted,
  po_received: SCHEDULE_QUOTE_STAGES.accepted,
  in_progress: SCHEDULE_QUOTE_STAGES.accepted,
  completed_part: SCHEDULE_QUOTE_STAGES.accepted,
  completed_full: SCHEDULE_QUOTE_STAGES.accepted,
  partially_invoiced: SCHEDULE_QUOTE_STAGES.accepted,
  invoiced: SCHEDULE_QUOTE_STAGES.accepted,
};

export function getScheduleQuoteStage(status: string | null): ScheduleQuoteStage | null {
  if (!status) return null;
  return SCHEDULE_QUOTE_STAGE_BY_STATUS[status] || null;
}

export function getScheduleQuoteEndDate(
  startDate: string,
  estimatedDurationDays: number | null
): string {
  const parsedStartDate = parseISO(startDate);
  if (!isValid(parsedStartDate)) return startDate;
  const durationDays = estimatedDurationDays && Number.isFinite(estimatedDurationDays)
    ? Math.max(Math.ceil(estimatedDurationDays), 1)
    : 1;
  return format(addDays(parsedStartDate, durationDays - 1), 'yyyy-MM-dd');
}

export function formatScheduleEmployeeCompactName(fullName: string): string {
  const nameParts = fullName.trim().split(/\s+/).filter(Boolean);
  if (nameParts.length < 2) return nameParts[0] || 'Employee';
  return `${nameParts[0]} ${nameParts[nameParts.length - 1].charAt(0).toUpperCase()}`;
}

export function formatScheduleTeamName(
  leaderFullName: string | null | undefined,
  slotIndex: number,
  options?: { auto?: boolean }
): string {
  const compact = leaderFullName ? formatScheduleEmployeeCompactName(leaderFullName) : '';
  if (!compact || compact === 'Employee') return `Team ${slotIndex}`;
  return options?.auto ? `${compact}'s team (auto)` : `${compact}'s team`;
}

export function formatScheduleDate(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

export function getSchedulingWeek(value?: string | null): { start: string; end: string } {
  const parsed = value ? parseISO(value) : new Date();
  const safeDate = isValid(parsed) ? parsed : new Date();
  const start = startOfWeek(safeDate, { weekStartsOn: 1 });
  return {
    start: formatScheduleDate(start),
    end: formatScheduleDate(addDays(start, 6)),
  };
}

export function enumerateScheduleDates(startDate: string, endDate: string): string[] {
  const start = parseISO(startDate);
  const end = parseISO(endDate);
  if (!isValid(start) || !isValid(end) || end < start) return [];
  return eachDayOfInterval({ start, end }).map(formatScheduleDate);
}

export function isScheduleDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parsed = parseISO(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && isValid(parsed);
}

export interface DailyScheduleCoordinateInput {
  clientX: number;
  rangeLeft: number;
  hourWidth: number;
  startHour: number;
  endHour: number;
}

export interface DailyInitialVisitWindow {
  startMinutes: number;
  endMinutes: number;
  durationMinutes: number;
}

export function mapDailyScheduleClientXToMinutes(
  input: DailyScheduleCoordinateInput
): number {
  const rawMinutes =
    input.startHour * 60
    + ((input.clientX - input.rangeLeft) / input.hourWidth) * 60;
  const snappedMinutes = Math.round(rawMinutes / 30) * 30;
  return Math.min(
    Math.max(snappedMinutes, input.startHour * 60),
    input.endHour * 60 - 30
  );
}

export function getDailyInitialVisitWindow(
  startMinutes: number,
  estimatedMinutes: number | null,
  endHour = 20
): DailyInitialVisitWindow {
  const requestedDuration =
    estimatedMinutes && Number.isFinite(estimatedMinutes)
      ? Math.min(Math.max(Math.round(estimatedMinutes), 30), 180)
      : 180;
  const endMinutes = Math.min(startMinutes + requestedDuration, endHour * 60);
  const durationMinutes = Math.max(endMinutes - startMinutes, 30);
  return {
    startMinutes,
    endMinutes: startMinutes + durationMinutes,
    durationMinutes,
  };
}

const scheduleDateFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: SCHEDULING_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const scheduleTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: SCHEDULING_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const schedulePartsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: SCHEDULING_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function getScheduleVisitDate(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  const parts = scheduleDateFormatter.formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function formatScheduleVisitTime(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  return scheduleTimeFormatter.format(date);
}

type CapacityVisit = { starts_at: string; ends_at: string; enquiry_released_at?: string | null };

/** Calendar cards keep their booked bounds. Capacity ends at early completion. */
export function capacityEnd(visit: CapacityVisit): string {
  const released = visit.enquiry_released_at;
  if (!released || Date.parse(released) >= Date.parse(visit.ends_at)) return visit.ends_at;
  return Date.parse(released) <= Date.parse(visit.starts_at) ? visit.starts_at : released;
}

export function scheduleVisitIntervalsOverlap(first: CapacityVisit, second: CapacityVisit): boolean {
  return Math.max(Date.parse(first.starts_at), Date.parse(second.starts_at))
    < Math.min(Date.parse(capacityEnd(first)), Date.parse(capacityEnd(second)));
}

function readScheduleLondonParts(ms: number): {
  date: string;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = Object.fromEntries(
    schedulePartsFormatter.formatToParts(new Date(ms)).map((part) => [part.type, part.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour === '24' ? 0 : parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function compareLondonWallClock(
  parts: { date: string; hour: number; minute: number; second: number },
  date: string,
  hour: number,
  minute: number
): number {
  if (parts.date !== date) {
    return parts.date < date ? -1 : 1;
  }
  const left = parts.hour * 3600 + parts.minute * 60 + parts.second;
  const right = hour * 3600 + minute * 60;
  return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * Inclusive London calendar-date range as UTC timestamptz bounds for starts_at filters.
 * Uses half-open [start, endExclusive) so early-morning BST visits are not dropped.
 */
export function getScheduleLondonStartsAtRangeIso(
  startDate: string,
  endDate: string
): { startInclusiveIso: string; endExclusiveIso: string } {
  const endExclusiveDate = format(addDays(parseISO(endDate), 1), 'yyyy-MM-dd');
  return {
    startInclusiveIso: toScheduleLondonDateTimeIso(startDate, '00:00'),
    endExclusiveIso: toScheduleLondonDateTimeIso(endExclusiveDate, '00:00'),
  };
}

/**
 * Convert a Europe/London wall-clock date and HH:mm time into a UTC ISO string.
 * Nonexistent spring-forward times snap forward to the next valid London minute.
 * Ambiguous fall-back times resolve to the earlier (BST) occurrence.
 */
export function toScheduleLondonDateTimeIso(date: string, time: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if (
    !year || !month || !day
    || Number.isNaN(hour) || Number.isNaN(minute)
  ) {
    return new Date(`${date}T${time}:00`).toISOString();
  }

  // Linear scan so fall-back ambiguity stays monotonic; prefer the earlier match.
  const nominalUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  // Check BST first to preserve the earlier occurrence during the autumn overlap.
  // Gaps and historic offsets still use the minute search below.
  if (year >= 1972) {
    for (const candidate of [nominalUtc - 60 * 60_000, nominalUtc]) {
      if (compareLondonWallClock(readScheduleLondonParts(candidate), date, hour, minute) === 0) {
        return new Date(candidate).toISOString();
      }
    }
  }
  const windows: Array<[number, number]> = [
    [nominalUtc - 3 * 60 * 60_000, nominalUtc + 3 * 60 * 60_000],
    [Date.UTC(year, month - 1, day - 1, 0, 0, 0), Date.UTC(year, month - 1, day + 1, 23, 59, 0)],
  ];

  for (const [scanStart, scanEnd] of windows) {
    let exact: number | null = null;
    let firstAtOrAfter: number | null = null;
    const alignedStart = scanStart - (scanStart % 60_000);
    for (let cursor = alignedStart; cursor <= scanEnd; cursor += 60_000) {
      const parts = readScheduleLondonParts(cursor);
      const cmp = compareLondonWallClock(parts, date, hour, minute);
      if (cmp === 0) {
        exact = cursor;
        break;
      }
      if (cmp > 0 && parts.date === date && firstAtOrAfter == null) {
        firstAtOrAfter = cursor;
      }
    }
    if (exact != null) {
      return new Date(exact).toISOString();
    }
    if (firstAtOrAfter != null) {
      return new Date(firstAtOrAfter).toISOString();
    }
  }

  return new Date(nominalUtc).toISOString();
}
