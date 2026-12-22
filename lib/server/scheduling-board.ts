import type { SupabaseClient } from '@supabase/supabase-js';
import { buildEmployeeCapacity, buildEmployeeDaySessions } from '@/lib/server/scheduling-capacity';
import { absenceCoversWorkDate, isEmployeeWorkingOnDate } from '@/lib/server/scheduling-conflicts';
import { loadScheduleDayTeams } from '@/lib/server/scheduling-day-teams';
import { loadScheduleTeamSettings } from '@/lib/server/scheduling-team-settings';
import { loadSchedulingSelfDetails } from '@/lib/server/scheduling-self-details';
import { normalizeScheduleJobTag } from '@/lib/server/scheduling-tags';
import {
  enumerateScheduleDates,
  getScheduleLondonStartsAtRangeIso,
  scheduleVisitIntervalsOverlap,
} from '@/lib/utils/scheduling';
import {
  readBoardSequence,
  sortJobsByBoardSequence,
} from '@/lib/utils/scheduling-board-order';
import { scheduleEmployeeKindFromRole } from '@/lib/utils/scheduling-staffing';
import type {
  ScheduleAssignment,
  ScheduleEmployeeAssignment,
  ScheduleEmployeeResource,
  ScheduleJob,
  SchedulePlantAssignment,
  SchedulePlantResource,
  ScheduleVisit,
  SchedulingBoardPayload,
  SchedulingConflict,
  SchedulingSelfPayload,
} from '@/types/scheduling';

function pickRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function mapEmployee(row: Record<string, unknown>): ScheduleEmployeeResource {
  const team = pickRelation(row.team as { name?: string | null } | Array<{ name?: string | null }> | null);
  const role = pickRelation(
    row.role as { name?: string | null; display_name?: string | null } | Array<{ name?: string | null; display_name?: string | null }> | null
  );
  return {
    id: String(row.id),
    full_name: String(row.full_name || 'Unknown employee'),
    employee_id: typeof row.employee_id === 'string' ? row.employee_id : null,
    team_id: typeof row.team_id === 'string' ? row.team_id : null,
    team_name: team?.name || null,
    kind: scheduleEmployeeKindFromRole(role),
  };
}

function mapPlant(row: Record<string, unknown>): SchedulePlantResource {
  return {
    id: String(row.id),
    plant_id: String(row.plant_id),
    nickname: typeof row.nickname === 'string' ? row.nickname : null,
    make: typeof row.make === 'string' ? row.make : null,
    model: typeof row.model === 'string' ? row.model : null,
    status: (row.status as SchedulePlantResource['status']) || null,
  };
}

function isBoardVisibleTimedVisit(
  visit: ScheduleVisit,
  rangeStartMs: number,
  rangeEndMs: number
): boolean {
  if (visit.status === 'cancelled') return false;
  const startMs = Date.parse(visit.starts_at);
  const endMs = Date.parse(visit.ends_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return false;
  return startMs < rangeEndMs && endMs > rangeStartMs;
}

export function mapScheduleJob(row: Record<string, unknown>): ScheduleJob {
  const customer = pickRelation(row.customer as { company_name?: string | null } | Array<{ company_name?: string | null }> | null);
  const tagLinks = Array.isArray(row.tag_links)
    ? row.tag_links as Array<Record<string, unknown>>
    : [];
  const tags = tagLinks.flatMap((link) => {
    const tag = pickRelation(
      link.tag as Record<string, unknown> | Array<Record<string, unknown>> | null
    );
    return tag && tag.is_active !== false ? [normalizeScheduleJobTag(tag)] : [];
  });
  const { customer: _customer, tag_links: _tagLinks, ...job } = row;
  return {
    ...job,
    customer_name: customer?.company_name || null,
    site_name: pickRelation(row.customer_site as { site_name?: string } | Array<{ site_name?: string }> | null)?.site_name || null,
    is_drop_on_ready: row.is_drop_on_ready === true,
    tags,
    board_sequence: readBoardSequence(row.board_sequence),
  } as unknown as ScheduleJob;
}

function hasAbsence(
  profileId: string,
  workDate: string,
  absences: Array<{ profile_id: string; date: string; end_date: string | null }>
): boolean {
  return absences.some(
    (absence) =>
      absence.profile_id === profileId && absenceCoversWorkDate(absence, workDate)
  );
}

function assignmentRowsOverlap(
  first: Record<string, unknown>,
  second: Record<string, unknown>,
  visits: Map<string, ScheduleVisit>
): boolean {
  const firstVisitId = typeof first.visit_id === 'string' ? first.visit_id : null;
  const secondVisitId = typeof second.visit_id === 'string' ? second.visit_id : null;
  for (const id of [firstVisitId, secondVisitId]) {
    const visit = id && visits.get(id);
    if (visit && visit.enquiry_released_at && Date.parse(visit.enquiry_released_at) <= Date.parse(visit.starts_at)) return false;
  }
  if (!firstVisitId || !secondVisitId) return true;
  const firstVisit = visits.get(firstVisitId);
  const secondVisit = visits.get(secondVisitId);
  if (!firstVisit || !secondVisit) return true;
  if (firstVisit.status === 'cancelled' || secondVisit.status === 'cancelled') return false;
  return scheduleVisitIntervalsOverlap(firstVisit, secondVisit);
}

export function buildEmployeeAssignmentConflicts(
  row: Record<string, unknown>,
  allRows: Array<Record<string, unknown>>,
  jobs: Map<string, ScheduleJob>,
  absences: Array<{ profile_id: string; date: string; end_date: string | null }>,
  shifts: Map<string, Record<string, boolean>>,
  visits: Map<string, ScheduleVisit> = new Map()
): SchedulingConflict[] {
  const profileId = String(row.profile_id);
  const workDate = String(row.work_date);
  const conflicts: SchedulingConflict[] = allRows
    .filter(
      (candidate) =>
        String(candidate.profile_id) === profileId &&
        String(candidate.work_date) === workDate &&
        candidate !== row &&
        (!candidate.id || !row.id || String(candidate.id) !== String(row.id)) &&
        assignmentRowsOverlap(row, candidate, visits)
    )
    .map((candidate) => {
      const conflictingJob = jobs.get(String(candidate.job_id));
      return {
        code: 'employee_double_booked',
        severity: 'warning',
        conflictingJobId: String(candidate.job_id),
        conflictingJobReference: conflictingJob?.job_reference,
        message: `Employee is also assigned to ${conflictingJob?.job_reference || 'another job'}.`,
      };
    });

  if (hasAbsence(profileId, workDate, absences)) {
    conflicts.push({
      code: 'employee_absent',
      severity: 'warning',
      message: 'Employee has an approved or processed absence.',
    });
  }
  if (!isEmployeeWorkingOnDate(workDate, shifts.get(profileId))) {
    conflicts.push({
      code: 'employee_off_shift',
      severity: 'warning',
      message: 'Employee is not scheduled to work on this day.',
    });
  }
  return conflicts;
}

export function buildPlantAssignmentConflicts(
  row: Record<string, unknown>,
  allRows: Array<Record<string, unknown>>,
  jobs: Map<string, ScheduleJob>,
  plants: Map<string, SchedulePlantResource>,
  blocks: Array<{ plant_id: string; start_date: string; end_date: string; reason: string }>,
  visits: Map<string, ScheduleVisit> = new Map()
): SchedulingConflict[] {
  const plantId = String(row.plant_id);
  const workDate = String(row.work_date);
  const conflicts: SchedulingConflict[] = allRows
    .filter(
      (candidate) =>
        String(candidate.plant_id) === plantId &&
        String(candidate.work_date) === workDate &&
        candidate !== row &&
        (!candidate.id || !row.id || String(candidate.id) !== String(row.id)) &&
        assignmentRowsOverlap(row, candidate, visits)
    )
    .map((candidate) => {
      const conflictingJob = jobs.get(String(candidate.job_id));
      return {
        code: 'plant_double_booked',
        severity: 'warning',
        conflictingJobId: String(candidate.job_id),
        conflictingJobReference: conflictingJob?.job_reference,
        message: `Plant is also assigned to ${conflictingJob?.job_reference || 'another job'}.`,
      };
    });

  const plant = plants.get(plantId);
  if (plant?.status !== 'active') {
    conflicts.push({
      code: 'plant_inactive',
      severity: 'warning',
      message: `Plant status is ${plant?.status || 'unknown'}.`,
    });
  }
  for (const block of blocks.filter(
    (block) => block.plant_id === plantId && block.start_date <= workDate && block.end_date >= workDate
  )) {
    conflicts.push({
      code: 'plant_unavailable',
      severity: 'warning',
      message: `Plant is unavailable: ${block.reason}.`,
    });
  }
  return conflicts;
}

function normalizeBaseAssignment(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    job_id: String(row.job_id),
    work_date: String(row.work_date),
    visit_id: typeof row.visit_id === 'string' ? row.visit_id : null,
    notes: typeof row.notes === 'string' ? row.notes : null,
    conflict_override: row.conflict_override === true,
    conflict_codes: Array.isArray(row.conflict_codes) ? row.conflict_codes : [],
    conflict_override_by: typeof row.conflict_override_by === 'string' ? row.conflict_override_by : null,
    conflict_override_at: typeof row.conflict_override_at === 'string' ? row.conflict_override_at : null,
    assigned_by: typeof row.assigned_by === 'string' ? row.assigned_by : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export async function loadSchedulingBoard(
  admin: SupabaseClient,
  weekStart: string,
  weekEnd: string
): Promise<SchedulingBoardPayload> {
  const visitRange = getScheduleLondonStartsAtRangeIso(weekStart, weekEnd);
  const [tagsResult, visitsResult, employeeAssignmentsResult, plantAssignmentsResult, employeesResult, plantResult, blocksResult, absencesResult, shiftsResult] =
    await Promise.all([
      admin
        .from('schedule_job_tags')
        .select('id, name, color, description, is_active')
        .eq('is_active', true)
        .order('name'),
      admin
        .from('schedule_visits')
        .select('*')
        .lt('starts_at', visitRange.endExclusiveIso)
        .gte('ends_at', visitRange.startInclusiveIso)
        .neq('status', 'cancelled')
        .order('starts_at'),
      admin
        .from('schedule_employee_assignments')
        .select('*')
        .gte('work_date', weekStart)
        .lte('work_date', weekEnd),
      admin
        .from('schedule_plant_assignments')
        .select('*')
        .gte('work_date', weekStart)
        .lte('work_date', weekEnd),
      admin
        .from('profiles')
        .select('id, full_name, employee_id, team_id, is_placeholder, team:org_teams!profiles_team_id_fkey(name), role:roles(name, display_name)')
        .eq('is_placeholder', false)
        .order('full_name'),
      admin
        .from('plant')
        .select('id, plant_id, nickname, make, model, status')
        .neq('status', 'retired')
        .order('plant_id'),
      admin
        .from('schedule_plant_unavailability')
        .select('*')
        .lte('start_date', weekEnd)
        .gte('end_date', weekStart)
        .order('start_date'),
      admin
        .from('absences')
        .select('profile_id, date, end_date, is_half_day, half_day_session')
        .in('status', ['approved', 'processed'])
        .lte('date', weekEnd)
        .or(`end_date.gte.${weekStart},end_date.is.null`),
      admin.from('employee_work_shifts').select('*'),
    ]);

  const results = [
    tagsResult,
    visitsResult,
    employeeAssignmentsResult,
    plantAssignmentsResult,
    employeesResult,
    plantResult,
    blocksResult,
    absencesResult,
    shiftsResult,
  ];
  const failed = results.find((result) => result.error);
  if (failed?.error) throw failed.error;

  // Read markers after visits and assignments so an enqueue committed between
  // snapshots is still removed from this response.
  const visitBacklogResult = await admin
    .from('schedule_visit_backlog')
    .select('visit_id');
  if (visitBacklogResult.error) throw visitBacklogResult.error;

  const rangeStartMs = Date.parse(visitRange.startInclusiveIso);
  const rangeEndMs = Date.parse(visitRange.endExclusiveIso);
  const visitRows = ((visitsResult.data || []) as ScheduleVisit[]).filter((visit) =>
    isBoardVisibleTimedVisit(visit, rangeStartMs, rangeEndMs)
  );
  const queuedVisitIds = new Set(
    ((visitBacklogResult.data || []) as Array<{ visit_id: string }>).map(
      (row) => row.visit_id
    )
  );
  const visits = visitRows.filter(
    (visit) => !queuedVisitIds.has(visit.id)
  );
  const visibleJobIds = new Set(visits.map((visit) => visit.job_id));
  const jobsResult = visibleJobIds.size === 0
    ? { data: [], error: null }
    : await admin
      .from('schedule_jobs')
      .select('*, customer_site:customer_sites!schedule_jobs_customer_site_id_fkey(site_name), customer:customers(company_name), tag_links:schedule_job_tag_links(tag:schedule_job_tags(id, name, color, description, is_active))')
      .in('id', [...visibleJobIds])
      .order('board_sequence')
      .order('id');
  if (jobsResult.error) throw jobsResult.error;
  const jobs = sortJobsByBoardSequence(
    ((jobsResult.data || []) as Array<Record<string, unknown>>)
      .map(mapScheduleJob)
      .filter((job) => visibleJobIds.has(job.id))
  );
  const employeeRows = (
    (employeeAssignmentsResult.data || []) as Array<Record<string, unknown>>
  ).filter((row) => !row.visit_id || !queuedVisitIds.has(String(row.visit_id)));
  const plantRows = (
    (plantAssignmentsResult.data || []) as Array<Record<string, unknown>>
  ).filter((row) => !row.visit_id || !queuedVisitIds.has(String(row.visit_id)));
  const employees = ((employeesResult.data || []) as Array<Record<string, unknown>>).map(mapEmployee);
  const plants = ((plantResult.data || []) as Array<Record<string, unknown>>).map(mapPlant);
  const blocks = (blocksResult.data || []) as Array<{
    plant_id: string;
    start_date: string;
    end_date: string;
    reason: string;
  }>;
  const absences = (absencesResult.data || []) as Array<{
    profile_id: string;
    date: string;
    end_date: string | null;
    is_half_day: boolean | null;
    half_day_session: 'AM' | 'PM' | null;
  }>;
  const shifts = new Map(
    ((shiftsResult.data || []) as Array<Record<string, unknown>>).map((row) => [
      String(row.profile_id),
      row as Record<string, boolean>,
    ])
  );
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  const employeesById = new Map(employees.map((employee) => [employee.id, employee]));
  const teamSettings = await loadScheduleTeamSettings(admin, employeesById);
  const plantsById = new Map(plants.map((plant) => [plant.id, plant]));
  const visitsById = new Map(visits.map((visit) => [visit.id, visit]));
  const weekDates = enumerateScheduleDates(weekStart, weekEnd);

  const employeeAssignments: ScheduleEmployeeAssignment[] = employeeRows.map((row) => ({
    ...normalizeBaseAssignment(row),
    resource_type: 'employee',
    profile_id: String(row.profile_id),
    employee: employeesById.get(String(row.profile_id)) || null,
    visit: visitsById.get(String(row.visit_id)) || null,
    conflicts: buildEmployeeAssignmentConflicts(row, employeeRows, jobsById, absences, shifts, visitsById),
  }));
  const plantAssignments: SchedulePlantAssignment[] = plantRows.map((row) => ({
    ...normalizeBaseAssignment(row),
    resource_type: 'plant',
    plant_id: String(row.plant_id),
    plant: plantsById.get(String(row.plant_id)) || null,
    visit: visitsById.get(String(row.visit_id)) || null,
    conflicts: buildPlantAssignmentConflicts(row, plantRows, jobsById, plantsById, blocks, visitsById),
  }));

  return {
    week: { start: weekStart, end: weekEnd },
    jobs,
    tags: ((tagsResult.data || []) as Array<Record<string, unknown>>).map(normalizeScheduleJobTag),
    visits,
    assignments: [...employeeAssignments, ...plantAssignments],
    resources: { employees, plant: plants },
    employee_capacity: buildEmployeeCapacity({
      dates: weekDates,
      employees,
      assignments: employeeAssignments,
      absences,
      shifts,
    }),
    employee_day_sessions: buildEmployeeDaySessions({
      dates: weekDates,
      employees,
      absences,
      shifts,
    }),
    plant_unavailability: (blocksResult.data || []) as SchedulingBoardPayload['plant_unavailability'],
    team_settings: teamSettings,
    day_teams: await loadScheduleDayTeams(
      admin,
      weekStart,
      weekEnd,
      employeesById,
      teamSettings,
      plantsById
    ),
  };
}

const SELF_ASSIGNMENT_TOKEN = /^[A-Za-z0-9_-]+$/;
const SELF_WORK_DATE = /^\d{4}-\d{2}-\d{2}$/;

function selfVisitId(row: { visit_id?: unknown }): string | null {
  return typeof row.visit_id === 'string' && row.visit_id.length > 0 ? row.visit_id : null;
}

function selfSlotKey(jobId: string, workDate: string, visitId: string | null): string {
  return `${jobId}|${workDate}|${visitId ?? ''}`;
}

function buildSchedulingSelfPlantFilter(rows: Array<Record<string, unknown>>): string | null {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const row of rows) {
    const jobId = typeof row.job_id === 'string' ? row.job_id : '';
    const workDate = typeof row.work_date === 'string' ? row.work_date : '';
    const visitId = selfVisitId(row);
    if (!SELF_ASSIGNMENT_TOKEN.test(jobId) || !SELF_WORK_DATE.test(workDate)) continue;
    if (visitId !== null && !SELF_ASSIGNMENT_TOKEN.test(visitId)) continue;
    const key = selfSlotKey(jobId, workDate, visitId);
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(
      visitId === null
        ? `and(job_id.eq.${jobId},work_date.eq.${workDate},visit_id.is.null)`
        : `and(job_id.eq.${jobId},work_date.eq.${workDate},visit_id.eq.${visitId})`
    );
  }
  return parts.length > 0 ? parts.join(',') : null;
}

const emptySelfSchedule = (weekStart: string, weekEnd: string): SchedulingSelfPayload => ({
  week: { start: weekStart, end: weekEnd },
  assignments: [],
  jobs: [],
  visits: [],
  plant_assignments: [],
});

export async function loadSchedulingSelf(
  admin: SupabaseClient,
  userId: string,
  weekStart: string,
  weekEnd: string
): Promise<SchedulingSelfPayload> {
  const employeeResult = await admin
    .from('schedule_employee_assignments')
    .select('*')
    .eq('profile_id', userId)
    .gte('work_date', weekStart)
    .lte('work_date', weekEnd)
    .order('work_date');
  if (employeeResult.error) throw employeeResult.error;

  const employeeRows = ((employeeResult.data || []) as Array<Record<string, unknown>>)
    .filter((row) => String(row.profile_id) === userId);
  const jobIds = Array.from(new Set(employeeRows.map((row) => String(row.job_id)).filter(Boolean)));
  if (jobIds.length === 0) return emptySelfSchedule(weekStart, weekEnd);

  const visitIds = Array.from(new Set(
    employeeRows.map((row) => selfVisitId(row)).filter((id): id is string => Boolean(id))
  ));
  const plantFilter = buildSchedulingSelfPlantFilter(employeeRows);
  const [jobsResult, visitsResult, plantAssignmentsResult, visitBacklogResult] = await Promise.all([
    admin
      .from('schedule_jobs')
      .select('*, customer_site:customer_sites!schedule_jobs_customer_site_id_fkey(site_name), customer:customers(company_name), tag_links:schedule_job_tag_links(tag:schedule_job_tags(id, name, color, description, is_active))')
      .in('id', jobIds),
    visitIds.length > 0
      ? admin.from('schedule_visits').select('*').in('id', visitIds)
      : Promise.resolve({ data: [], error: null }),
    plantFilter
      ? admin
        .from('schedule_plant_assignments')
        .select('*, plant:plant(id, plant_id, nickname, make, model, status)')
        .or(plantFilter)
      : Promise.resolve({ data: [], error: null }),
    visitIds.length > 0
      ? admin.from('schedule_visit_backlog').select('visit_id').in('visit_id', visitIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (jobsResult.error) throw jobsResult.error;
  if (visitsResult.error) throw visitsResult.error;
  if (plantAssignmentsResult.error) throw plantAssignmentsResult.error;
  if (visitBacklogResult.error) throw visitBacklogResult.error;

  const requestedVisitIds = new Set(visitIds);
  const queuedVisitIds = new Set(
    ((visitBacklogResult.data || []) as Array<{ visit_id: string }>)
      .map((row) => row.visit_id)
      .filter((visitId) => requestedVisitIds.has(visitId))
  );
  const jobsById = new Map(
    ((jobsResult.data || []) as Array<Record<string, unknown>>)
      .map(mapScheduleJob)
      .filter((job) => job.status !== 'cancelled')
      .map((job) => [job.id, job])
  );
  const visits = ((visitsResult.data || []) as ScheduleVisit[]).filter(
    (visit) =>
      requestedVisitIds.has(visit.id)
      && !queuedVisitIds.has(visit.id)
      && visit.status !== 'cancelled'
      && jobsById.has(visit.job_id)
  );
  const visitsById = new Map(visits.map((visit) => [visit.id, visit]));
  const assignments: ScheduleEmployeeAssignment[] = employeeRows
    .filter((row) => {
      const jobId = String(row.job_id);
      if (!jobsById.has(jobId)) return false;
      const visitId = selfVisitId(row);
      return !visitId || visitsById.has(visitId);
    })
    .map((row) => {
      const visitId = selfVisitId(row);
      return {
        ...normalizeBaseAssignment(row),
        resource_type: 'employee' as const,
        profile_id: userId,
        employee: null,
        visit: visitId ? visitsById.get(visitId) || null : null,
        conflicts: [],
      };
    });
  if (assignments.length === 0) return emptySelfSchedule(weekStart, weekEnd);

  const includedSlots = new Set(
    assignments.map((assignment) => selfSlotKey(assignment.job_id, assignment.work_date, assignment.visit_id))
  );
  const includedVisitIds = new Set(
    assignments.map((assignment) => assignment.visit_id).filter((id): id is string => Boolean(id))
  );
  const includedJobIds = new Set(assignments.map((assignment) => assignment.job_id));
  const plantAssignments: SchedulePlantAssignment[] = (
    (plantAssignmentsResult.data || []) as Array<Record<string, unknown>>
  )
    .filter((row) => includedSlots.has(selfSlotKey(String(row.job_id), String(row.work_date), selfVisitId(row))))
    .map((row) => {
      const plant = pickRelation(row.plant as Record<string, unknown> | Array<Record<string, unknown>> | null);
      const visitId = selfVisitId(row);
      return {
        ...normalizeBaseAssignment(row),
        resource_type: 'plant' as const,
        plant_id: String(row.plant_id),
        plant: plant ? mapPlant(plant) : null,
        visit: visitId ? visitsById.get(visitId) || null : null,
        conflicts: [],
      };
    });

  const jobs = sortJobsByBoardSequence(
      Array.from(includedJobIds).flatMap((jobId) => {
        const job = jobsById.get(jobId);
        return job ? [job] : [];
      })
  );
  const details = await loadSchedulingSelfDetails(admin, userId, jobs, assignments);
  return {
    week: { start: weekStart, end: weekEnd },
    assignments,
    jobs,
    visits: visits.filter((visit) => includedVisitIds.has(visit.id)),
    plant_assignments: plantAssignments,
    ...details,
  };
}

export function assignmentsForJobDate(
  assignments: ScheduleAssignment[],
  jobId: string,
  workDate: string
): ScheduleAssignment[] {
  return assignments.filter(
    (assignment) => assignment.job_id === jobId && assignment.work_date === workDate
  );
}
