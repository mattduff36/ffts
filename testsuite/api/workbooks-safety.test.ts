import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWorkbookJobResult } from '../../lib/server/workbook-job-result';
import { changePilot, readPilot, syncVisits } from '../../lib/server/workbooks-store';
import type { WorkbookRun } from '../../lib/workbooks/model';
import { openSafety } from '../../lib/workbooks/safety';
import { completionItems } from '../../lib/workbooks/validation';
import { incompleteJob, readyToInvoice } from '../../lib/workbooks/job-results';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { getTestUser } from '../helpers/auth';
import { createSafetyRun, safetyDaily, safetyNotes, safetySignature } from '../helpers/workbook-safety';

describe('Development safety persistence and server gates', () => {
  let db: pg.Client;
  let run: WorkbookRun;
  const admin = () => ({ id: getTestUser('admin').userId!, admin: true, manager: true });
  const crew = () => ({ id: getTestUser('employee').userId!, admin: false, manager: false });
  const other = () => ({ id: getTestUser('manager').userId!, admin: false, manager: true });
  const read = async () => (await db.query('SELECT body FROM workbooks_pilot.runs WHERE id=$1', [run.id])).rows[0].body as WorkbookRun;
  async function call(action: string, patch?: Partial<WorkbookRun>, actor = crew(), extra = {}) {
    return changePilot(db, actor, { action, id: run.id, revision: run.revision, patch, ...extra });
  }
  beforeEach(async () => {
    db = new pg.Client(developmentPgOptions(process.env));
    await db.connect();
    await db.query('BEGIN');
    run = await createSafetyRun(db, admin().id, crew().id);
    await call('save', { answers: run.answers });
    run = await read();
  });
  afterEach(async () => {
    if (db) { await db.query('ROLLBACK'); await db.end(); }
  });
  it('retains audit and partial drafts, blocks forged/partial/office resolutions, then allows normal completion', async () => {
    expect(openSafety(run)).toHaveLength(2);
    const original = structuredClone(run.safetyChecks);
    const answers = { ...run.answers, _assessment: [{ ...safetyDaily }] };
    await expect(call('advance', { answers, safetyChecks: [], stage: 'complete', outcome: readyToInvoice })).rejects.toThrow('Resolve and pass');
    await expect(call('save', { answers }, other())).rejects.toThrow('Workbook unavailable');
    await expect(call('advance', { answers }, admin())).rejects.toThrow('assigned visit lead');
    await call('save', { answers: { ...answers, _safetyFollowup: [{ ...safetyNotes(run)[0], decision: 'open', outcome: '' }] } });
    run = await read();
    expect(run.safetyChecks?.[0].history[0]).toEqual(original?.[0].history[0]);
    expect(run.answers._safetyFollowup[0].officeDiscussion).toContain('office');
    const resolution = { ...answers, _safetyFollowup: safetyNotes(run) };
    await expect(call('save', { answers: resolution }, admin())).rejects.toThrow('assigned visit lead');
    await expect(call('advance', { answers: { ...resolution, _safetyFollowup: resolution._safetyFollowup.slice(0, 1) } })).rejects.toThrow('Resolve and pass');
    for (const actor of [admin(), crew()]) {
      const visible = await readPilot(db, actor);
      expect(visible.events.filter((e) => e.runId === run.id && e.key.startsWith('safety:'))).toHaveLength(2);
    }
    await expect(changePilot(db, admin(), { action: 'resolve', id: 'safety:' + run.id })).rejects.toThrow();
    await call('advance', { answers: resolution });
    run = await read();
    expect(run.stage).toBe('job-sheet');
    expect(openSafety(run)).toHaveLength(0);
    expect(run.safetyChecks?.every((c) => c.history.at(-1)?.by === crew().id && c.history.at(-1)?.at)).toBe(true);
    const complete = { ...run.answers, _jobSheet: [{ actualMinutes: 5, crewLead: 'Testsuite lead', customerStatus: 'Unavailable' }],
      _completion: completionItems(run).map((item) => ({ ...item, result: 'Completed' })) };
    await call('advance', { answers: complete, outcome: readyToInvoice });
    run = await read();
    expect(run).toMatchObject({ stage: 'complete', outcome: readyToInvoice });
    expect(await readWorkbookJobResult(db, run.quoteId)).toMatchObject({ result: readyToInvoice, date: run.visitDate });
    expect((await db.query("SELECT key FROM workbooks_pilot.events WHERE run_id=$1 AND (key LIKE '%safety%' OR key LIKE '%:revisit:%' OR key LIKE '%:report:%')", [run.id])).rows).toEqual([]);
    expect((await db.query('SELECT actor,body FROM workbooks_pilot.history WHERE run_id=$1 ORDER BY revision', [run.id])).rows[0].body.safetyChecks).toEqual(original);
  });
  it('records a signed stop, blocks completion and admin bypass, and retains failures when reopened', async () => {
    const patch = { outcome: incompleteJob, answers: { ...run.answers,
      _safetyFollowup: safetyNotes(run, true),
      _stop: [{ requested: true, reason: 'No safe replacement available', lead: 'Testsuite lead', signature: safetySignature, acknowledged: true }],
    } };
    await expect(call('stop', patch, admin())).rejects.toThrow('assigned visit lead');
    await expect(call('stop', { ...patch, outcome: readyToInvoice })).rejects.toThrow('Job incomplete');
    await call('stop', patch);
    run = await read();
    expect(run).toMatchObject({ stage: 'stopped', outcome: incompleteJob });
    expect(openSafety(run)).toHaveLength(2);
    await expect(call('advance', { answers: run.answers, outcome: readyToInvoice })).rejects.toThrow('read-only');
    await expect(call('job-result-override', undefined, admin(), { result: readyToInvoice, reason: 'Cannot bypass safety' })).rejects.toThrow('cannot be overridden');
    expect((await readPilot(db, admin())).events.filter((e) => e.runId === run.id && e.key.startsWith('safety:'))).toHaveLength(2);
    await call('amend', undefined, admin(), { reason: 'Review whether work can now proceed' });
    run = await read();
    expect(run.stage).toBe('assessment');
    expect(await readWorkbookJobResult(db, run.quoteId)).toMatchObject({ result: incompleteJob, date: run.visitDate });
    expect(run.answers._stop).toBeUndefined();
    await expect(call('advance', { answers: { ...run.answers, _assessment: [{ ...safetyDaily }] } })).rejects.toThrow('Resolve and pass');
  });
  it('retains same-day failures after reassignment while isolating follow-on visits and rescheduled days', async () => {
    const original = structuredClone(run.safetyChecks);
    await call('assign', undefined, admin(), { visitId: run.visitId, assignedTo: other().id });
    run = await read();
    expect(run.safetyChecks).toEqual(original);
    await expect(call('advance', { answers: { _assessment: [{ ...safetyDaily }] } }, other())).rejects.toThrow('Resolve and pass');
    const nextVisit = randomUUID();
    await db.query(`INSERT INTO schedule_visits(id,job_id,sequence_number,starts_at,ends_at)
      SELECT $1,v.job_id,(SELECT max(sequence_number)+1 FROM schedule_visits WHERE job_id=v.job_id),
      v.starts_at + interval '1 day',v.ends_at + interval '1 day' FROM schedule_visits v WHERE v.id=$2`, [nextVisit, run.visitId]);
    const next = await call('follow-on', undefined, admin(), { visitId: nextVisit });
    const child = (await db.query('SELECT body FROM workbooks_pilot.runs WHERE id=$1', [next.id])).rows[0].body;
    expect(child.safetyChecks).toBeUndefined();
    expect(child.answers._assessment).toBeUndefined();
    expect(child.priorRunId).toBe(run.id);
    expect((await read()).safetyChecks).toEqual(original);
    await db.query("UPDATE schedule_visits SET starts_at=starts_at + interval '2 days', ends_at=ends_at + interval '2 days' WHERE id=$1", [run.visitId]);
    await syncVisits(db, admin());
    run = await read();
    expect(openSafety(run)).toHaveLength(0);
    expect(openSafety(run, true)).toHaveLength(2);
    expect(run.safetyChecks).toEqual(original);
    await db.query('UPDATE schedule_employee_assignments SET profile_id=$1,work_date=$2 WHERE visit_id=$3', [other().id, run.visitDate, run.visitId]);
    await call('advance', { answers: { _assessment: [{ ...safetyDaily }] } }, other());
    expect((await read()).stage).toBe('job-sheet');
  });
});
