import type { FinanceDb } from '../server/job-finance-db';

/** Deliver only to the private FFTS inbox. The caller must validate the development DB before opening a transaction. */
export async function deliverDueWorkbookMessages(db: FinanceDb) {
  const due = await db.query(`SELECT e.*,r.owner_id,r.assigned_to,r.body->>'title' AS job,
    CASE WHEN e.key LIKE 'manual:job-result:%' THEN split_part(e.key,':',3)::uuid
      ELSE coalesce(rr.profile_id,CASE WHEN e.recipient='Quote manager' THEN coalesce(q.requester_id,r.owner_id) WHEN e.recipient='Visit lead' THEN r.assigned_to ELSE r.owner_id END) END AS target
    FROM workbooks_pilot.events e JOIN workbooks_pilot.runs r ON r.id=e.run_id
    LEFT JOIN public.quotes q ON q.id=r.quote_id
    LEFT JOIN workbooks_pilot.routing rr ON rr.label=e.recipient
    WHERE e.status='open' AND NOT e.dismissed AND e.message_id IS NULL
    AND (e.due='' OR e.due<=to_char(now() AT TIME ZONE 'Europe/London','YYYY-MM-DD'))
    AND (e.recipient<>'Visit lead' OR r.assigned_to IS NOT NULL)
    AND (e.key LIKE 'manual:job-result:%' OR r.visit_id IS NULL OR EXISTS(SELECT FROM schedule_visits v WHERE v.id=r.visit_id AND v.status<>'cancelled'
      AND (v.starts_at AT TIME ZONE 'Europe/London')::date::text=r.body->>'visitDate' AND NOT EXISTS(SELECT FROM schedule_visit_backlog b WHERE b.visit_id=v.id)))
    ORDER BY e.id LIMIT 100 FOR UPDATE OF e SKIP LOCKED`);
  let delivered = 0;
  for (const event of due.rows) {
    if (!event.target) continue;
    const permitted = await db.query(
      "SELECT p.id FROM profiles p WHERE p.id=$1 AND p.role_id IS NOT NULL AND (NOT p.is_placeholder OR p.id IN(SELECT profile_id FROM workbooks_pilot.test_people)) AND coalesce((SELECT enabled AND notify_in_app FROM notification_preferences WHERE user_id=p.id AND module_key='general_notifications'),true)",
      [event.target]
    );
    if (!permitted.rowCount) continue;
    const result = await db.query(
      `INSERT INTO public.messages(type,priority,module_key,subject,body,sender_id,created_via)
      VALUES('NOTIFICATION','LOW','general_notifications',$1,$2,$3,$4) RETURNING id`,
      [
        'Workbook follow-up · ' + event.job,
        (event.target === event.owner_id ? event.title : 'You have a workbook follow-up.') +
          '\n/workbooks?view=actions',
        event.owner_id,
        'workbook_pilot:' + event.id,
      ]
    );
    await db.query(
      "INSERT INTO message_recipients(message_id,user_id,status) VALUES($1,$2,'PENDING')",
      [result.rows[0].id, event.target]
    );
    await db.query('UPDATE workbooks_pilot.events SET message_id=$1 WHERE id=$2', [
      result.rows[0].id,
      event.id,
    ]);
    delivered++;
  }
  return delivered;
}
