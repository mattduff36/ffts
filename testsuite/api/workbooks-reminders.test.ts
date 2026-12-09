import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { deliverDueWorkbookMessages } from '../../lib/workbooks/reminder-delivery';
import { getTestUser } from '../helpers/auth';

it('delivers one private inbox message for a due event and skips future and dismissed reminders', async () => {
  const client = new pg.Client(developmentPgOptions(process.env));
  await client.connect();
  try {
    await client.query('BEGIN');
    const owner = getTestUser('admin').userId;
    const reminderRecipient = getTestUser('manager').userId;
    const manualKey = 'manual:job-result:' + reminderRecipient;
    const runId = randomUUID();
    await client.query(
      'INSERT INTO workbooks_pilot.runs(id,owner_id,site_id,body) VALUES ($1,$2,$3,$4)',
      [runId, owner, 'ede60000-0000-4000-8000-000000000002', { title: 'Inbox delivery test' }]
    );
    for (const [key, due, dismissed] of [
      ['today', '2000-01-01', false],
      ['future', '2999-01-01', false],
      ['dismissed', '2000-01-01', true],
    ]) {
      await client.query(
        "INSERT INTO workbooks_pilot.events(run_id,key,title,recipient,due,status,dismissed) VALUES($1,$2,'Check site','Quote manager',$3,'open',$4)",
        [runId, key, due, dismissed]
      );
    }
    await client.query(
      "INSERT INTO workbooks_pilot.events(run_id,key,title,recipient,due,status) VALUES($1,$2,'Review job result','Administrator','2000-01-01','open')",
      [runId, manualKey]
    );
    await deliverDueWorkbookMessages(client);
    await deliverDueWorkbookMessages(client);
    const result = await client.query(
      "SELECT e.key,mr.user_id FROM workbooks_pilot.events e LEFT JOIN public.messages m ON m.created_via='workbook_pilot:'||e.id LEFT JOIN public.message_recipients mr ON mr.message_id=m.id WHERE e.run_id=$1 ORDER BY e.key",
      [runId]
    );
    expect(result.rows).toEqual([
      { key: 'dismissed', user_id: null },
      { key: 'future', user_id: null },
      { key: manualKey, user_id: reminderRecipient },
      { key: 'today', user_id: owner },
    ]);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
