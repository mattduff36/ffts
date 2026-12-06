import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const db = new PGlite();
const quoteId = '10000000-0000-4000-8000-000000000001';
const actor = '10000000-0000-4000-8000-000000000002';
const quoteArgs = [quoteId, actor];
const status = async () => (await db.query('SELECT stage,visit_at,revisit_id FROM quote_scheduling_state WHERE quote_id=$1',[quoteId])).rows[0] as {
  stage: string; visit_at: Date | null; revisit_id: string | null;
};

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE profiles(id uuid PRIMARY KEY);
    CREATE TABLE quotes(id uuid PRIMARY KEY,quote_thread_id uuid,quote_reference text,base_quote_reference text,
      subject_line text,project_description text,site_address text,status text DEFAULT 'po_received',commercial_status text DEFAULT 'open',
      is_latest_version boolean DEFAULT true,start_date date,estimated_duration_days integer,estimated_duration_minutes integer,
      start_alert_days integer,required_staff_count integer,customer_id uuid,customer_site_id uuid,created_by uuid,updated_by uuid,updated_at timestamptz);
    CREATE TABLE schedule_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),job_reference text UNIQUE,title text,description text,site_address text,
      status text,source_type text,start_date date,end_date date,estimated_duration_minutes integer,required_staff_count integer,quote_id uuid,
      customer_id uuid,customer_site_id uuid,created_by uuid,updated_by uuid,updated_at timestamptz);
    CREATE TABLE schedule_visits(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),job_id uuid,sequence_number integer,title text,
      starts_at timestamptz,ends_at timestamptz,status text,created_by uuid,updated_by uuid,updated_at timestamptz,UNIQUE(job_id,sequence_number));
    CREATE TABLE schedule_visit_backlog(visit_id uuid, original_starts_at timestamptz,original_ends_at timestamptz);
    CREATE TABLE schedule_visit_transition_requests(request_id uuid,action text,visit_id uuid,input_hash text,result jsonb,actor_user_id uuid);
    CREATE TABLE schedule_visit_transition_events(visit_id uuid,job_id uuid,action text,actor_user_id uuid,assignment_count integer,
      from_starts_at timestamptz,from_ends_at timestamptz,to_starts_at timestamptz,to_ends_at timestamptz);
    CREATE TABLE quote_timeline_events(quote_id uuid,quote_thread_id uuid,quote_reference text,event_type text,title text,description text,actor_user_id uuid);
  `);
  await db.exec(readFileSync('supabase/migrations/20261206090000_quote_bookings_revisits.sql','utf8'));
  await db.exec(`CREATE TRIGGER sync_job AFTER INSERT OR UPDATE OF start_date,estimated_duration_days ON quotes FOR EACH ROW EXECUTE FUNCTION sync_operational_quote_schedule_job();`);
  await db.query('INSERT INTO profiles VALUES ($1)',[actor]);
}, 60000);
beforeEach(async () => {
  await db.exec('TRUNCATE quotes,schedule_jobs,schedule_visits,schedule_visit_backlog,quote_timeline_events,quote_revisits CASCADE');
  await db.query("INSERT INTO quotes(id,quote_reference,created_by) VALUES ($1,'Q-1',$2)",quoteArgs);
});
afterAll(async () => { await db.close(); });

describe('quote bookings and revisits', () => {
  it('creates one London booking and preserves custom board times and staffing dates on repeated save',async () => {
    await db.exec(readFileSync('supabase/migrations/20260723235000_atomic_daily_quote_schedule.sql','utf8'));
    await db.query("SELECT schedule_quote_with_initial_visit($1,'2026-07-20','2026-07-20','2026-07-20 11:00+01','2026-07-20 12:00+01',$2)",quoteArgs);
    await db.query("SELECT ffts_save_quote_booking($1,'2026-07-20',1,$2)",quoteArgs);
    const rows=await db.query<{hour:number}>("SELECT extract(hour from starts_at AT TIME ZONE 'Europe/London')::int AS hour FROM schedule_visits");
    expect(rows.rows).toEqual([{hour:11}]);
    await expect(db.query("SELECT ffts_save_quote_booking($1,'2026-07-21',1,$2)",quoteArgs)).rejects.toThrow(/Reschedule/);
    expect((await status()).stage).toBe('Booked');
  });
  it('tracks only explicit revisits, keeps the estimate, and restores the requirement after return or cancellation',async () => {
    expect((await status()).stage).toBe('Awaiting booking');
    await db.query("UPDATE quotes SET start_date='2026-12-08',estimated_duration_days=1 WHERE id=$1",[quoteId]);
    const booked = await status();
    expect(booked.visit_at?.toISOString()).toBe('2026-12-08T08:00:00.000Z');
    await db.query("SELECT ffts_change_quote_revisit($1,'flag',null,'Finish pruning',null,null,$2)",quoteArgs);
    await db.query("SELECT ffts_change_quote_revisit($1,'flag',null,'Finish pruning',null,null,$2)",quoteArgs);
    const request=await status();
    expect(request.stage).toBe('Revisit required');
    const args=[quoteId,request.revisit_id,actor];
    const book="SELECT ffts_change_quote_revisit($1,'book',$2,null,'2026-12-18 08:00Z','2026-12-18 11:00Z',$3)";
    await db.query(book,args); await db.query(book,args);
    expect((await status()).stage).toBe('Revisit booked');
    expect((await db.query('SELECT estimated_duration_days, (SELECT count(*)::int FROM schedule_visits) AS visits FROM quotes')).rows)
      .toEqual([{estimated_duration_days:1,visits:2}]);
    await db.exec('UPDATE quotes SET estimated_duration_days=1');
    await db.exec('INSERT INTO schedule_visit_backlog SELECT id,starts_at,ends_at FROM schedule_visits WHERE sequence_number=2');
    expect((await status()).stage).toBe('Revisit required');
    await db.query("SELECT ffts_change_quote_revisit($1,'book',$2,null,'2026-12-21 08:00Z','2026-12-21 11:00Z',$3)",args);
    expect((await status()).visit_at?.toISOString()).toBe('2026-12-21T08:00:00.000Z');
    expect((await db.query('SELECT estimated_duration_days FROM quotes')).rows).toEqual([{estimated_duration_days:1}]);
    await db.exec("UPDATE schedule_visits SET status='cancelled' WHERE sequence_number=2");
    expect((await status()).stage).toBe('Revisit required');
    await db.query("SELECT ffts_change_quote_revisit($1,'clear',$2,null,null,null,$3)",args);
    expect((await status()).stage).toBe('Booked');
    expect((await db.query("SELECT count(*)::int AS count FROM quote_timeline_events WHERE event_type='revisit_flag'")).rows).toEqual([{count:1}]);
  });
  it('recovers a legacy date-only job without silently restoring a cancelled visit',async () => {
    await db.query("UPDATE quotes SET start_date='2026-12-08' WHERE id=$1",[quoteId]);
    await db.exec('DELETE FROM schedule_visits; UPDATE schedule_jobs SET last_visit_removed_at=NULL');
    expect((await db.query('SELECT can_recover FROM quote_scheduling_state')).rows).toEqual([{can_recover:true}]);
    await db.query("SELECT ffts_save_quote_booking($1,'2026-12-08',1,$2)",quoteArgs);
    await db.exec("UPDATE schedule_visits SET status='cancelled'");
    await db.query("SELECT ffts_save_quote_booking($1,'2026-12-08',1,$2)",quoteArgs);
    expect((await status()).stage).toBe('Awaiting booking');
    expect((await db.query('SELECT status FROM schedule_visits')).rows).toEqual([{status:'cancelled'}]);
    await db.exec('DELETE FROM schedule_visits');
    await db.query("SELECT ffts_save_quote_booking($1,'2026-12-08',1,$2)",quoteArgs);
    expect((await db.query('SELECT can_recover FROM quote_scheduling_state')).rows).toEqual([{can_recover:false}]);
    expect((await db.query('SELECT * FROM schedule_visits')).rows).toHaveLength(0);
  });
});
