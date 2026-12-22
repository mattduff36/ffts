import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Change } from '@/lib/enquiries';
import { createAdminClient } from '@/lib/supabase/admin';
import { formatScheduleVisitTime, getScheduleVisitDate, toScheduleLondonDateTimeIso } from '@/lib/utils/scheduling';
import type { FinanceDb } from './job-finance-db';
import { detectEmployeeConflicts } from './scheduling-conflicts';
import { PilotError, type Actor } from './workbooks-access';
import type { RecordRow } from './enquiries-access';

export async function validatePerson(db: FinanceDb, id: string | null) {
  if (id && !(await db.query(`SELECT id FROM public.profiles WHERE id=$1
    AND is_placeholder=false AND role_id IS NOT NULL AND full_name NOT ILIKE '%(Deleted User)%'`, [id])).rowCount)
    throw new PilotError('Choose an available employee.');
}

export async function book(db: FinanceDb, actor: Actor, row: RecordRow, input: Extract<Change, { action: 'book' }>) {
  const { date, start, end, assignee } = input;
  const visit = {
    id: row.visit_id ?? randomUUID(),
    starts_at: toScheduleLondonDateTimeIso(date, start),
    ends_at: toScheduleLondonDateTimeIso(date, end),
  };
  if (start >= end || getScheduleVisitDate(visit.starts_at) !== date || getScheduleVisitDate(visit.ends_at) !== date ||
      formatScheduleVisitTime(visit.starts_at) !== start || formatScheduleVisitTime(visit.ends_at) !== end)
    throw new PilotError('Choose a valid start and later finish on the same London day.');
  await validatePerson(db, assignee);
  const jobId = row.job_id ?? randomUUID();
  if (row.job_id && (row.people.length > 1 || (await db.query(
    'SELECT 1 FROM public.schedule_plant_assignments WHERE job_id=$1 LIMIT 1', [row.job_id])).rowCount))
    throw new PilotError('Remove extra staff and plant on the board before rebooking.', 409);
  const conflicts = await detectEmployeeConflicts(createAdminClient(), { jobId, workDate: date, profileId: assignee, visit });
  if (conflicts.length) throw new PilotError(conflicts.map(c => c.message).join(' '), 409);

  await db.query("SET LOCAL ffts.enquiry_booking = 'on'");
  if (row.job_id) {
    await db.query('DELETE FROM public.schedule_employee_assignments WHERE job_id=$1 AND visit_id=$2', [jobId, visit.id]);
    await db.query(`UPDATE public.schedule_jobs SET start_date=$2,end_date=$2,updated_by=$3 WHERE id=$1`,
      [jobId, date, actor.id]);
    await db.query(`UPDATE public.schedule_visits SET starts_at=$2,ends_at=$3,updated_by=$4 WHERE id=$1`,
      [visit.id, visit.starts_at, visit.ends_at, actor.id]);
  } else {
    await db.query(`INSERT INTO public.schedule_jobs
      (id,enquiry_id,source_type,job_reference,title,site_address,customer_id,customer_site_id,
       status,start_date,end_date,created_by,updated_by,required_staff_count)
      VALUES ($1,$2,'enquiry',$3,$4,$5,$6,$7,'scheduled',$8,$8,$9,$9,1)`,
      [jobId, row.id, row.reference, `Quoting visit · ${row.site}`.slice(0, 250), row.address,
        row.customer_id, row.site_id, date, actor.id]);
    await db.query(`INSERT INTO public.schedule_visits(id,job_id,title,starts_at,ends_at,created_by,updated_by)
      VALUES($1,$2,'Quoting visit',$3,$4,$5,$5)`, [visit.id, jobId, visit.starts_at, visit.ends_at, actor.id]);
  }
  // The board RPC repeats overlap checks under its resource/day lock.
  await db.query(`SELECT assignment_id FROM public.create_schedule_assignment_v1(
    $1,$2,'employee',$3,$4,NULL,false,'{}',$5)`, [jobId, visit.id, assignee, date, actor.id]);
  await db.query(`UPDATE enquiries.records SET status='Scheduled',assignee=NULL WHERE id=$1`, [row.id]);
}

export async function finishBooking(db: FinanceDb, actor: Actor, row: RecordRow, complete: boolean) {
  if (!row.job_id) return;
  await db.query("SET LOCAL ffts.enquiry_booking = 'on'");
  const status = complete ? 'completed' : 'cancelled';
  await db.query(`UPDATE public.schedule_visits SET status=$2,updated_by=$3,
    enquiry_released_at=CASE WHEN $4::boolean THEN now() END WHERE id=$1`,
    [row.visit_id, status, actor.id, complete]);
  await db.query('UPDATE public.schedule_jobs SET status=$2,updated_by=$3 WHERE id=$1', [row.job_id, status, actor.id]);
  if (!complete) {
    await db.query('DELETE FROM public.schedule_employee_assignments WHERE job_id=$1', [row.job_id]);
    await db.query('DELETE FROM public.schedule_plant_assignments WHERE job_id=$1', [row.job_id]);
  }
}
