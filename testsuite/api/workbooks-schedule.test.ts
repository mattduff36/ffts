import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { changePilot, syncVisits } from '../../lib/server/workbooks-store';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { getTestUser } from '../helpers/auth';

it('rechecks an in-progress pack when its booked date changes or the visit is cancelled', async (context) => {
  const db = new pg.Client(developmentPgOptions(process.env));
  await db.connect();
  try {
    await db.query('BEGIN');
    const ownerId = getTestUser('admin').userId;
    if (!ownerId) throw new Error('Missing development office user.');
    const actor = { id: ownerId, admin: false, manager: true };
    // A private native visit created by the browser acceptance journey supplies the scheduling fixture.
    const source = (
      await db.query(
        "SELECT * FROM workbooks_pilot.runs WHERE site_id=$1 AND visit_id IS NOT NULL AND body->>'stage'='complete' AND body->>'title' LIKE 'Pilot acceptance %' AND owner_id=$2 ORDER BY body->>'updatedAt' DESC LIMIT 1",
        ['ede60000-0000-4000-8000-000000000002', actor.id]
      )
    ).rows[0];
    if (!source) {
      context.skip();
      return;
    }
    const id = randomUUID();
    const body = {
      ...source.body,
      id,
      revision: 1,
      visitDate: '2000-01-01',
      stage: 'job-sheet',
      review: { by: actor.id },
      outcome: '',
    };
    await db.query(
      'INSERT INTO workbooks_pilot.runs(id,owner_id,site_id,quote_id,assigned_to,visit_id,body) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, actor.id, source.site_id, source.quote_id, source.assigned_to, source.visit_id, body]
    );
    const read = async () =>
      (await db.query('SELECT body FROM workbooks_pilot.runs WHERE id=$1', [id])).rows[0].body;
    await syncVisits(db, actor);
    const rescheduled = await read();
    expect(rescheduled).toMatchObject({
      stage: 'assessment',
      revision: 2,
      visitDate: source.body.visitDate,
    });
    expect(rescheduled.review).toBeUndefined();
    expect(rescheduled.answers._assessment).toBeUndefined();

    const nextVisit = randomUUID();
    await db.query(
      `INSERT INTO schedule_visits(id,job_id,sequence_number,starts_at,ends_at)
       SELECT $1,v.job_id,(SELECT max(sequence_number)+1 FROM schedule_visits WHERE job_id=v.job_id),
       v.starts_at + interval '1 day',v.ends_at + interval '1 day'
       FROM schedule_visits v WHERE v.id=$2`,
      [nextVisit, source.visit_id]
    );
    const openAnotherDay = {
      action: 'follow-on',
      id: source.id,
      revision: source.body.revision,
      visitId: nextVisit,
    };
    const next = await changePilot(db, actor, openAnotherDay);
    expect(await changePilot(db, actor, openAnotherDay)).toEqual(next);
    const newRun = (await db.query('SELECT body FROM workbooks_pilot.runs WHERE id=$1', [next.id])).rows[0].body;
    expect(newRun).toMatchObject({ stage: 'assessment', outcome: '', assignedTo: '', visitId: nextVisit });
    expect(newRun.visitDate).not.toBe(source.body.visitDate);
    expect(newRun.answers._assessment).toBeUndefined();
    expect(newRun.answers._jobSheet).toBeUndefined();
    expect(newRun.answers['work-items']).toEqual(source.body.answers['work-items']);

    await db.query("UPDATE public.schedule_visits SET status='cancelled' WHERE id=$1", [
      source.visit_id,
    ]);
    await syncVisits(db, actor);
    expect(await read()).toMatchObject({ revision: 3, visitId: '', visitDate: '', assignedTo: '' });
    const sourceNow = (
      await db.query('SELECT body FROM workbooks_pilot.runs WHERE id=$1', [source.id])
    ).rows[0].body;
    expect(sourceNow).toEqual(source.body);
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
