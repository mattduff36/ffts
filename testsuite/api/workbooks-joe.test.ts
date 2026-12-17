import pg from 'pg';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { WorkbookRun } from '../../lib/workbooks/model';
import { changePilot, readPilot } from '../../lib/server/workbooks-store';
import { readWorkbookJobResult } from '../../lib/server/workbook-job-result';
import { openSafety } from '../../lib/workbooks/safety';
import { incompleteJob, readyToInvoice } from '../../lib/workbooks/job-results';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { getTestUser } from '../helpers/auth';
import { createSafetyRun, safetyDaily, safetyNotes, safetySignature } from '../helpers/workbook-safety';

describe('Development confirmed workbook feedback', () => {
  let db: pg.Client, run: WorkbookRun;
  const admin = () => ({ id: getTestUser('admin').userId!, admin: true, manager: true });
  const lead = () => ({ id: getTestUser('employee').userId!, admin: false, manager: false });
  const other = () => ({ id: getTestUser('manager').userId!, admin: false, manager: true });
  const read = async () => (await db.query('select body from workbooks_pilot.runs where id=$1', [run.id])).rows[0].body as WorkbookRun;
  const call = (action: string, patch?: Partial<WorkbookRun>, actor = lead(), extra = {}) =>
    changePilot(db, actor, { action, id: run.id, revision: run.revision, patch, ...extra });
  async function assign(profileId: string) {
    await db.query('insert into schedule_employee_assignments(job_id,visit_id,work_date,profile_id,assigned_by) select job_id,id,$2,$3,$4 from schedule_visits where id=$1',
      [run.visitId, run.visitDate, profileId, admin().id]);
  }
  beforeEach(async () => {
    db = new pg.Client(developmentPgOptions(process.env)); await db.connect(); await db.query('begin');
    run = await createSafetyRun(db, admin().id, lead().id);
    run.answers._assessment = [{ ...safetyDaily }];
    await db.query('update workbooks_pilot.runs set body=$2 where id=$1', [run.id, run]);
  });
  afterEach(async () => { if (db) { await db.query('rollback'); await db.end(); } });
  it('permits the sole booked operative to self-assess; rejects other users, missing assignments and missing checks', async () => {
    const visible = (await readPilot(db, lead())).runs.find((r: WorkbookRun) => r.id === run.id);
    expect(visible?.visitCrew?.map((p: { id: string }) => p.id)).toEqual([lead().id]);
    await expect(call('advance', { answers: run.answers }, admin())).rejects.toThrow('assigned visit lead');
    await expect(call('advance', { answers: run.answers }, other())).rejects.toThrow('Workbook unavailable');
    await expect(call('advance', { answers: { ...run.answers, _assessment: [{ ...safetyDaily, signature: '' }] } })).rejects.toThrow('signature');
    await db.query('delete from schedule_employee_assignments where visit_id=$1', [run.visitId]);
    await expect(call('advance', { answers: run.answers, visitCrew: [{ id: lead().id, name: 'Forged' }] })).rejects.toThrow('Assign the visit lead');
    await assign(lead().id);
    await call('advance', { answers: run.answers }); run = await read();
    expect(run).toMatchObject({ stage: 'job-sheet', assessmentCrew: [lead().id], outcome: '' });
  });
  it('requires all booked crew signatures and invalidates an assessment after staffing changes', async () => {
    await assign(other().id);
    await expect(call('advance', { answers: run.answers, visitCrew: [{ id: lead().id, name: 'Forged' }] })).rejects.toThrow('every other assigned operative');
    await expect(call('advance', { answers: { ...run.answers, _assessment: [{ ...safetyDaily, operators: 1 }] } })).rejects.toThrow('Operator 1 signature');
    await call('advance', { answers: { ...run.answers, _assessment: [{ ...safetyDaily, operators: 1,
      operatorName1: 'Testsuite second operative', operatorAck1: 'Acknowledged', operatorSign1: safetySignature }] } });
    run = await read(); expect(run.assessmentCrew).toHaveLength(2);
    await assign(admin().id);
    await expect(call('advance', { outcome: readyToInvoice, answers: { ...run.answers, _jobSheet: [{ crewLead: 'Lead' }] } })).rejects.toThrow('workbook has changed');
    // The caller's failed transaction would roll back the refresh; a normal read persists it.
    await readPilot(db, lead()); run = await read();
    expect(run.stage).toBe('assessment');
    expect(run.answers._assessment).toBeUndefined();
    expect(run.assessmentCrew).toBeUndefined();
    expect((await db.query("select reason from workbooks_pilot.history where run_id=$1 order by revision desc limit 1", [run.id])).rows[0].reason).toContain('crew changed');
  });
  it('records a reason-only signed stop, keeps failures open and requires full resolution before resumption', async () => {
    await call('save', { answers: { ...run.answers, _assessment: [{ checkPPE: 'No', checkChainsaw: 'No' }] } }); run = await read();
    const original = structuredClone(run.safetyChecks);
    const stop = { requested: true, reason: 'No safe alternative after phone call', lead: 'Testsuite lead', acknowledged: true, signature: safetySignature };
    const patch = { outcome: incompleteJob, answers: { ...run.answers, _stop: [stop] } };
    await expect(call('stop', { ...patch, answers: { ...patch.answers, _stop: [{ ...stop, reason: '' }] } })).rejects.toThrow('why work stopped');
    await expect(call('stop', patch, admin())).rejects.toThrow('assigned visit lead');
    await call('stop', patch); run = await read();
    expect(run).toMatchObject({ stage: 'stopped', outcome: incompleteJob });
    expect(openSafety(run)).toHaveLength(2);
    expect(run.answers._stop[0].officeDiscussion).toBeUndefined();
    for (const [i, check] of run.safetyChecks!.entries()) {
      expect(check.history[0]).toEqual(original![i].history[0]);
      expect(check.history.at(-1)).toMatchObject({ kind: 'stopped', by: lead().id, note: { outcome: stop.reason, reassessment: '' } });
    }
    await expect(call('job-result-override', undefined, admin(), { result: readyToInvoice, reason: 'Bypass attempt' })).rejects.toThrow('cannot be overridden');
    expect((await db.query("select id from workbooks_pilot.events where run_id=$1 and status='open'", [run.id])).rowCount).toBe(0);
    expect(await readWorkbookJobResult(db, run.quoteId)).toMatchObject({ result: incompleteJob });
    await call('amend', undefined, admin(), { reason: 'Replacement available; reassess' }); run = await read();
    const safe = { ...run.answers, _assessment: [{ ...safetyDaily }] };
    await expect(call('advance', { answers: safe, safetyChecks: [] })).rejects.toThrow('Resolve and pass');
    await expect(call('advance', { answers: { ...safe, _safetyFollowup: safetyNotes(run).slice(0, 1) } })).rejects.toThrow('Resolve and pass');
    await call('advance', { answers: { ...safe, _safetyFollowup: safetyNotes(run) } }); run = await read();
    expect(run.stage).toBe('job-sheet'); expect(openSafety(run)).toHaveLength(0);
    expect(run.safetyChecks?.every(check => check.history.some(entry => entry.kind === 'stopped'))).toBe(true);
  });
  it('requires fresh passing confirmation after stopping even when passing notes were prepared beforehand', async () => {
    await call('save', { answers: { ...run.answers, _assessment: [{ ...safetyDaily, checkPPE: 'No' }] } }); run = await read();
    const notes = safetyNotes(run);
    await call('stop', { outcome: incompleteJob, answers: { ...run.answers, _assessment: [{ ...safetyDaily }],
      _safetyFollowup: notes, _stop: [{ requested: true, reason: 'Alternative no longer safe', lead: 'Testsuite lead', acknowledged: true, signature: safetySignature }] } });
    run = await read();
    expect(run.answers._safetyFollowup[0]).toMatchObject({ decision: 'stop', reassessment: '' });
    expect(openSafety(run)).toHaveLength(1);
    await call('amend', undefined, admin(), { reason: 'Reassess the alternative' }); run = await read();
    const answers = { ...run.answers, _assessment: [{ ...safetyDaily }] };
    await expect(call('advance', { answers })).rejects.toThrow('Resolve and pass');
    await call('advance', { answers: { ...answers, _safetyFollowup: notes } }); run = await read();
    expect(run.stage).toBe('job-sheet');
  });
  it('allows stopping before any daily answers while rejecting a completion result or normal advance', async () => {
    const stop = { requested: true, reason: 'Unsafe access; cannot enter site', lead: 'Testsuite lead', signature: safetySignature, acknowledged: true };
    const patch = { outcome: incompleteJob, answers: { _stop: [stop] } };
    await expect(call('advance', { ...patch, answers: { ...run.answers, _stop: [stop] } })).rejects.toThrow('Record unable to proceed');
    await expect(call('stop', { ...patch, outcome: readyToInvoice })).rejects.toThrow('Job incomplete');
    await call('stop', patch); run = await read();
    expect(run.stage).toBe('stopped');
    expect(run.answers._stop[0].reason).toBe(stop.reason);
    await expect(call('advance', { outcome: readyToInvoice })).rejects.toThrow('read-only');
  });
  it('persists editable A&E choices for crew, preserves answers and denies unauthorised configuration', async () => {
    const initial = await readPilot(db, admin());
    const settings = { ...initial.settings, hospitals: ['TESTSUITE A&E option A', 'TESTSUITE A&E option B'] };
    await expect(changePilot(db, lead(), { action: 'settings', settings, version: initial.settingsVersion })).rejects.toThrow('manager access');
    await changePilot(db, admin(), { action: 'settings', settings, version: initial.settingsVersion });
    expect((await readPilot(db, lead())).settings.hospitals).toEqual(settings.hospitals);
    expect((await read()).answers._assessment[0].dailyHospital).toBe(safetyDaily.dailyHospital);
    await expect(call('advance', { answers: { ...run.answers, _assessment: [{ ...safetyDaily, dailyHospital: 'Other' }] } })).rejects.toThrow('A&E details');
    await call('save', { answers: { ...run.answers, _assessment: [{ ...safetyDaily, dailyHospital: 'Historic free text and directions' }] } }); run = await read();
    expect(run.answers._assessment[0].dailyHospital).toBe('Historic free text and directions');
    await call('advance', { answers: run.answers });
    expect((await read()).stage).toBe('job-sheet');
  });
});
