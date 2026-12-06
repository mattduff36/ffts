import 'server-only';
import { withFinanceDb as withQuoteTransaction, type FinanceDb } from '@/lib/server/job-finance-db';
import { emailButton, emailDetailTable, emailParagraph, renderOperationalEmail } from '@/lib/email/operational-email-shell';
import { templateConfig } from '@/lib/config/template-config';
import { requireDevelopmentTarget } from '@/lib/utils/development-target';
import { getQuoteResendEmailConfig } from '@/lib/server/resend-email-config';
import { bookingReminderCutoff } from '@/lib/quotes/booking-reminder';
import { getBankHolidaysForYear } from '@/lib/utils/bank-holidays';

const eligibility = `
  FROM public.quotes q
  JOIN public.quote_scheduling_state s ON s.quote_id = q.id
  CROSS JOIN public.quote_booking_reminder_settings settings
  LEFT JOIN public.quote_booking_reminder_delivery d ON d.quote_thread_id = coalesce(q.quote_thread_id, q.id)
  WHERE q.is_latest_version AND q.commercial_status = 'open'
    AND q.status IN ('po_received','won','in_progress','completed_part')
    AND q.accepted_at < ($1::date::timestamp AT TIME ZONE 'Europe/London')
    AND s.first_visit_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.quotes older
      JOIN public.schedule_jobs j ON j.quote_id = older.id
      JOIN public.schedule_visits v ON v.job_id = j.id
      WHERE older.id <> q.id AND coalesce(older.quote_thread_id, older.id) = coalesce(q.quote_thread_id, q.id)
        AND v.status <> 'cancelled' AND v.ends_at <= now()
        AND NOT EXISTS (SELECT 1 FROM public.schedule_visit_backlog b WHERE b.visit_id = v.id)
    )`;

interface Reminder {
  quote_id: string;
  thread_id: string;
  manager: string | null;
  address: string | null;
  authorised: boolean;
  customer: string;
  reference: string;
  accepted: string;
  in_app: boolean;
  email: boolean;
}

export function renderBookingReminder(row: Pick<Reminder, 'quote_id' | 'reference' | 'customer' | 'accepted'>, origin: string) {
  const href = new URL('/quotes?quote_id=' + row.quote_id, origin).href;
  const subject = 'Booking overdue · ' + row.reference.replace(/[\r\n]+/g, ' ');
  const body = row.reference + ' for ' + row.customer + ' was accepted on ' + row.accepted
    + '. Five working days have passed and the first visit still needs booking.';
  const html = renderOperationalEmail({
    title: 'Book the first visit', preheader: subject,
    bodyHtml: emailParagraph('Five working days have passed since acceptance. Open the quote to book its first visit.')
      + emailDetailTable([{ label: 'Quote', value: row.reference }, { label: 'Customer', value: row.customer },
        { label: 'Accepted', value: row.accepted }]) + emailButton('Open quote to book', href),
  });
  return { subject, body, html };
}

async function eligibleQuote(db: FinanceDb, id: string, cutoff: string) {
  // Recheck after waiting for concurrent quote updates and schedule placements.
  await db.query('SELECT id FROM public.quotes WHERE id = $1 FOR UPDATE', [id]);
  await db.query('SELECT id FROM public.schedule_jobs WHERE quote_id = $1 ORDER BY id FOR UPDATE', [id]);
  return (await db.query<Reminder>(`SELECT q.id AS quote_id, coalesce(q.quote_thread_id,q.id) AS thread_id,
    q.quote_reference AS reference, q.requester_id AS manager,
    (SELECT email FROM auth.users WHERE id = q.requester_id) AS address,
    EXISTS (SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id=p.id
      WHERE p.id=q.requester_id AND p.role_id IS NOT NULL AND NOT p.is_placeholder
        AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
        AND (p.super_admin IS TRUE OR public.user_module_access_level(p.id,p.role_id,p.team_id,'quotes') > 0)) AS authorised,
    coalesce((SELECT company_name FROM public.customers WHERE id = q.customer_id),'Unknown customer') AS customer,
    to_char(q.accepted_at AT TIME ZONE 'Europe/London','DD Mon YYYY') AS accepted,
    coalesce((SELECT enabled AND notify_in_app FROM public.notification_preferences WHERE user_id=q.requester_id AND module_key='quotes'),true) AS in_app,
    coalesce((SELECT enabled AND notify_email FROM public.notification_preferences WHERE user_id=q.requester_id AND module_key='quotes'),true) AS email
    ${eligibility} AND q.id = $2 AND q.accepted_at >= settings.accepted_from`, [cutoff, id])).rows[0];
}

type EmailResult = 'sent' | 'pending' | 'uncertain';

async function deliverEmail(row: Reminder, origin: string): Promise<EmailResult> {
  const { html, subject } = renderBookingReminder(row, origin);
  let response: Response;
  const options = { method: 'POST', redirect: 'error' as const, signal: AbortSignal.timeout(8000) };
  if (process.env.FFTS_DATA_ENVIRONMENT === 'development') {
    requireDevelopmentTarget(process.env);
    response = await fetch('http://127.0.0.1:55324/api/v1/send', {
      ...options, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ From: { Email: 'ffts@example.test' }, To: [{ Email: row.address }], Subject: subject, HTML: html }),
    });
  } else {
    const { apiKey, fromEmail } = getQuoteResendEmailConfig();
    if (!apiKey || !fromEmail) return 'pending';
    response = await fetch('https://api.resend.com/emails', {
      ...options, headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
        'Idempotency-Key': 'booking-overdue/' + row.thread_id },
      body: JSON.stringify({ from: fromEmail, to: [row.address], subject, html }),
    });
  }
  if (response.ok) return 'sent';
  return response.status >= 400 && response.status < 500 && ![408,409].includes(response.status) ? 'pending' : 'uncertain';
}

export async function runBookingReminders(options: { preview: boolean; now?: Date; quoteId?: string }) {
  const now = options.now ?? new Date();
  const year = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric' }).format(now));
  const years = [year];
  if (now.getUTCMonth() === 0 && now.getUTCDate() < 20) years.push(year - 1);
  const calendars = await Promise.all(years.map(y => getBankHolidaysForYear(y, 'england-and-wales')));
  if (calendars.some(holidays => holidays.length === 0)) throw new Error('Bank holiday calendar unavailable.');
  const holidays = new Set(calendars.flat().map(day => day.date));
  let cutoff = bookingReminderCutoff(now, holidays);
  if (!cutoff && options.preview) {
    const prior = new Date(now);
    while (!cutoff) {
      prior.setUTCDate(prior.getUTCDate() - 1);
      cutoff = bookingReminderCutoff(prior, holidays);
    }
  }
  if (!cutoff) return { processed: 0, non_working_day: true };
  if (options.preview) {
    return withQuoteTransaction(async db => (await db.query(`SELECT count(*)::int AS overdue,
      count(*) FILTER (WHERE q.accepted_at < settings.accepted_from)::int AS historical,
      count(*) FILTER (WHERE q.requester_id IS NULL)::int AS missing_manager
      ${eligibility}`, [cutoff])).rows[0], true);
  }

  const ids = await withQuoteTransaction(async db => (await db.query<{id: string}>(`SELECT q.id ${eligibility}
    AND q.accepted_at >= settings.accepted_from
    AND ($2::uuid IS NULL OR q.id=$2::uuid)
    AND (d.in_app_at IS NULL OR d.email_state = 'pending')
    ORDER BY d.last_attempt_at NULLS FIRST, q.accepted_at, q.id LIMIT 50`, [cutoff, options.quoteId ?? null])).rows, true);
  const origin = process.env.FFTS_DATA_ENVIRONMENT === 'development'
    ? requireDevelopmentTarget(process.env).appOrigin : templateConfig.branding.publicUrl;
  let inApp = 0;
  let emailed = 0;
  let failures = 0;
  for (const { id } of ids) {
    try {
      const result = await withQuoteTransaction(async db => {
        const row = await eligibleQuote(db, id, cutoff);
        if (!row) return null;
        const { rows: [delivery] } = await db.query(`INSERT INTO public.quote_booking_reminder_delivery(quote_thread_id,quote_id)
          VALUES ($1,$2) ON CONFLICT (quote_thread_id) DO UPDATE SET last_attempt_at=now(), quote_id=excluded.quote_id
          RETURNING in_app_at, email_state`, [row.thread_id, id]);
        if (!row.manager || !row.authorised) {
          await db.query("UPDATE public.quote_booking_reminder_delivery SET problem=$2 WHERE quote_thread_id=$1", [row.thread_id, row.manager ? 'Manager cannot access Quotes' : 'Missing quote manager']);
          return null;
        }
        let notified = false;
        if (!delivery.in_app_at) {
          if (row.in_app) {
            const { subject, body } = renderBookingReminder(row, origin);
            const message = await db.query(`INSERT INTO public.messages(type,priority,module_key,subject,body,sender_id,created_via)
              VALUES ('NOTIFICATION','HIGH','quotes',$1,$2,$3,$4) RETURNING id`,
              [subject,body,row.manager,'quote_booking_reminder:' + id]);
            await db.query("INSERT INTO public.message_recipients(message_id,user_id,status) VALUES ($1,$2,'PENDING')",
              [message.rows[0].id,row.manager]);
            notified = true;
          }
          await db.query('UPDATE public.quote_booking_reminder_delivery SET in_app_at=now() WHERE quote_thread_id=$1',[row.thread_id]);
        }
        let send = false;
        if (delivery.email_state === 'pending') {
          const state = !row.email ? 'skipped' : row.address ? 'sending' : 'pending';
          await db.query(`UPDATE public.quote_booking_reminder_delivery SET email_state=$2,
            email_attempted_at=CASE WHEN $2='sending' THEN now() ELSE email_attempted_at END, problem=$3 WHERE quote_thread_id=$1`,
            [row.thread_id,state,state === 'pending' ? 'Missing manager email' : null]);
          send = state === 'sending';
        }
        return { notified, send, threadId: row.thread_id };
      });
      if (result?.notified) inApp++;
      if (!result?.send) continue;
      // The durable claim survives a process crash. Recheck eligibility and recipient immediately before sending.
      const status = await withQuoteTransaction(async db => {
        const row = await eligibleQuote(db, id, cutoff);
        let state: EmailResult | 'skipped' = 'pending';
        if (row && !row.email) state = 'skipped';
        if (row?.authorised && row.address && row.email) {
          try { state = await deliverEmail(row, origin); } catch { state = 'uncertain'; }
        }
        const problem = state === 'uncertain' ? 'Verify delivery before retry' : state === 'pending' ? 'Email outstanding' : null;
        await db.query('UPDATE public.quote_booking_reminder_delivery SET email_state=$2,problem=$3 WHERE quote_thread_id=$1',
          [result.threadId,state,problem]);
        return state;
      });
      if (status === 'sent') emailed++;
      if (status === 'pending' || status === 'uncertain') failures++;
    } catch {
      failures++;
    }
  }
  const { outstanding_issues } = await withQuoteTransaction(async db => (await db.query(`SELECT count(*)::int AS outstanding_issues
    FROM public.quote_booking_reminder_delivery issue
    WHERE issue.email_state = 'uncertain'
      OR (issue.email_state='sending' AND issue.email_attempted_at < now()-interval '10 minutes')
      OR (issue.problem IS NOT NULL AND EXISTS (SELECT 1 ${eligibility}
        AND coalesce(q.quote_thread_id,q.id) = issue.quote_thread_id
        AND q.accepted_at >= settings.accepted_from))`, [cutoff])).rows[0], true);
  return { processed: ids.length, in_app: inApp, emailed, failures, outstanding_issues };
}
