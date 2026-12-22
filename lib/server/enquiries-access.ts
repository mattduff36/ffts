import 'server-only';
import { createHash } from 'node:crypto';
import { active, canRead, type Intake, type Status } from '@/lib/enquiries';
import type { FinanceDb } from './job-finance-db';
import { requireSchedulingSelfAccess } from './scheduling-auth';
import { PilotError, pilotActor, type Actor } from './workbooks-access';

export type RecordRow = {
  id: string; reference: string; status: Status; customer_id: string; site_id: string;
  customer: string; site: string; address: string; intake: Intake; required: string[];
  people: string[]; owners: string[]; token: string; quote_id: string | null;
  job_id: string | null; visit_id: string | null;
  starts_at: Date | null; ends_at: Date | null; completed_at: Date | null; completed_by_name: string | null;
};
export const ownersSql = `ARRAY(SELECT p.full_name FROM unnest(r.people) WITH ORDINALITY a(id,n)
  JOIN public.profiles p ON p.id=a.id ORDER BY a.n) AS owners`;

export async function checkSelf(actor: Actor) {
  if (actor.manager) return;
  const self = await requireSchedulingSelfAccess();
  if (!self.allowed || self.userId !== actor.id) throw new PilotError('Scheduling access required.', 403);
}
export async function enquiryActor() {
  const actor = await pilotActor();
  await checkSelf(actor);
  return actor;
}
export const unavailable = () => new PilotError('Enquiry unavailable. Check your current assignments.', 404);
export const stale = () => new PilotError('The enquiry or assignment changed. Refresh and review it before retrying.', 409);
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export async function current(db: FinanceDb, actor: Actor, id: string, lock = false) {
  if (lock) {
    await db.query('SELECT id FROM enquiries.records WHERE id=$1 FOR UPDATE', [id]);
    // Scheduling's existing assignment triggers also lock the visit. Read
    // its crew in a new statement after any competing board edit commits.
    await db.query(`SELECT v.id FROM public.schedule_jobs j JOIN public.schedule_visits v ON v.job_id=j.id
      WHERE j.enquiry_id=$1 FOR UPDATE OF v`, [id]);
  }
  const row = (await db.query<RecordRow>(`SELECT r.id,r.reference,r.status,r.customer_id,r.site_id,
    r.customer,r.site,r.address,r.intake,r.required,r.people,r.token,r.quote_id,r.job_id,r.visit_id,
    r.starts_at,r.ends_at,r.completed_at,
    (SELECT p.full_name FROM public.profiles p WHERE p.id=r.completed_by) AS completed_by_name,${ownersSql}
    FROM enquiries.current_records r WHERE r.id=$1`, [id])).rows[0];
  if (!row || !canRead(actor, row)) throw unavailable();
  row.token = digest(row.token);
  return row;
}

export async function surveyAccess(db: FinanceDb, actor: Actor, id: string, write: boolean) {
  const match = (await db.query<{ enquiry_id: string }>(
    'SELECT enquiry_id FROM enquiries.surveys WHERE id=$1', [id])).rows[0];
  if (!match) throw unavailable();
  await checkSelf(actor);
  const record = await current(db, actor, match.enquiry_id, write);
  const survey = (await db.query<{ body: import('@/lib/workbooks/model').WorkbookRun; submitted_at: Date | null }>(
    'SELECT body,submitted_at FROM enquiries.surveys WHERE id=$1 AND enquiry_id=$2', [id, record.id])).rows[0];
  if (!survey || (!actor.manager && record.status === 'Complete' && !survey.submitted_at) || (write && (survey.submitted_at || !active(record.status)))) throw unavailable();
  return { ...survey, frozen: Boolean(survey.submitted_at) || !active(record.status) };
}
