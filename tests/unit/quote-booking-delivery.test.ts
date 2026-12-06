import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const state = vi.hoisted(() => ({ db: null as PGlite | null, afterScan: false }));
vi.mock('@/lib/server/job-finance-db', () => ({
  withFinanceDb: async (work: (tx: Transaction) => Promise<unknown>, readOnly?: boolean) => {
    const result = await state.db!.transaction(work);
    if (readOnly && state.afterScan) {
      await state.db!.exec("UPDATE quote_scheduling_state SET first_visit_at=now()");
      state.afterScan = false;
    }
    return result;
  },
}));
vi.mock('@/lib/utils/bank-holidays', () => ({ getBankHolidaysForYear: async () => [{date:'2026-12-25'}] }));
vi.mock('@/lib/server/resend-email-config', () => ({ getQuoteResendEmailConfig: () => ({apiKey:'mock',fromEmail:'test@example.test'}) }));
import { runBookingReminders } from '@/lib/server/quote-booking-reminders';
const run = (preview = false) => runBookingReminders({preview, now:new Date('2026-12-08T07:15:00Z')});
const quote = '10000000-0000-4000-8000-000000000001';
const manager = '20000000-0000-4000-8000-000000000001';

describe('overdue booking reminder delivery', () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,deleted_at timestamptz,banned_until timestamptz);
      CREATE TABLE profiles(id uuid PRIMARY KEY,role_id uuid,team_id text,is_placeholder boolean DEFAULT false,super_admin boolean DEFAULT false);
      CREATE FUNCTION public.user_module_access_level(uuid,uuid,text,text) RETURNS int LANGUAGE sql AS $$ SELECT 4 $$;
      CREATE TABLE customers(id uuid,company_name text);
      CREATE TABLE quotes(id uuid PRIMARY KEY,quote_thread_id uuid,quote_reference text,requester_id uuid,customer_id uuid,
        accepted_at timestamptz, is_latest_version boolean,commercial_status text,status text);
      CREATE TABLE quote_scheduling_state(quote_id uuid,first_visit_at timestamptz);
      CREATE TABLE schedule_jobs(id uuid,quote_id uuid);
      CREATE TABLE schedule_visits(id uuid,job_id uuid,status text,ends_at timestamptz);
      CREATE TABLE schedule_visit_backlog(visit_id uuid);
      CREATE TABLE notification_preferences(user_id uuid,module_key text,enabled boolean,notify_in_app boolean,notify_email boolean);
      CREATE TABLE messages(id serial PRIMARY KEY,type text,priority text,module_key text,subject text,body text,sender_id uuid,created_via text);
      CREATE TABLE message_recipients(message_id integer,user_id uuid,status text);`);
    await state.db.exec(readFileSync('supabase/migrations/20261206000200_quote_booking_reminders.sql','utf8'));
    await state.db.query("UPDATE quote_booking_reminder_settings SET accepted_from='2026-01-01'");
    await state.db.query("INSERT INTO profiles (id,role_id) VALUES ($1,$1)",[manager]);
    await state.db.query("INSERT INTO auth.users VALUES ($1,'manager@example.test')",[manager]);
  });
  beforeEach(async () => {
    vi.stubEnv('FFTS_DATA_ENVIRONMENT','test');
    state.afterScan = false;
    await state.db!.query('UPDATE profiles SET role_id=id');
    await state.db!.exec('TRUNCATE quotes, quote_booking_reminder_delivery, quote_scheduling_state, messages, message_recipients CASCADE');
    await state.db!.query("INSERT INTO quotes VALUES($1,$1,'10000-TEST',$2,null,'2026-11-30',true,'open','po_received')",[quote,manager]);
    await state.db!.query("INSERT INTO quote_scheduling_state VALUES ($1,null)",[quote]);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  afterAll(async () => { await state.db?.close(); });
  it('previews without sending, retries a rejected email alone and ignores repeat runs', async () => {
    const send = vi.fn().mockResolvedValueOnce(new Response(null,{status:422})).mockResolvedValue(new Response(null,{status:200}));
    vi.stubGlobal('fetch',send);
    expect(await run(true)).toMatchObject({overdue:1,historical:0});
    expect(send).not.toHaveBeenCalled();
    expect(await run()).toMatchObject({in_app:1,emailed:0,failures:1});
    expect(await run()).toMatchObject({in_app:0,emailed:1,failures:0});
    expect(await run()).toMatchObject({processed:0});
    expect((await state.db!.query('SELECT * FROM message_recipients')).rows).toHaveLength(1);
    expect(JSON.parse(send.mock.calls[0][1].body).html).toContain(quote);
  });
  it('withholds both channels when the assigned manager cannot access Quotes', async () => {
    await state.db!.query('UPDATE profiles SET role_id=null');
    const send = vi.fn();
    vi.stubGlobal('fetch',send);
    expect(await run()).toMatchObject({in_app:0,emailed:0,outstanding_issues:1});
    expect(send).not.toHaveBeenCalled();
    expect((await state.db!.query('SELECT * FROM messages')).rows).toHaveLength(0);
    await state.db!.query("UPDATE quotes SET commercial_status='closed'");
    expect(await run()).toMatchObject({outstanding_issues:0});
  });
  it('holds uncertain email results for reconciliation',async () => {
    const send = vi.fn().mockRejectedValue(new Error('Disconnected'));
    vi.stubGlobal('fetch',send);
    expect(await run()).toMatchObject({in_app:1,failures:1,outstanding_issues:1});
    expect(await run()).toMatchObject({processed:0,outstanding_issues:1});
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('rechecks a booking made between scan and delivery', async () => {
    state.afterScan = true;
    expect(await run()).toMatchObject({processed:1,in_app:0,emailed:0});
    expect((await state.db!.query('SELECT * FROM messages')).rows).toHaveLength(0);
  });
  it('excludes closed, superseded and historical acceptances from sending', async () => {
    await state.db!.exec("UPDATE quotes SET commercial_status='closed'");
    expect(await run(true)).toMatchObject({overdue:0});
    await state.db!.exec("UPDATE quotes SET commercial_status='open', is_latest_version=false");
    expect(await run(true)).toMatchObject({overdue:0});
    await state.db!.exec("UPDATE quotes SET is_latest_version=true, accepted_at='2025-12-01'");
    expect(await run(true)).toMatchObject({historical:1});
    expect(await run()).toMatchObject({processed:0});
  });
});
