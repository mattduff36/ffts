import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { WorkbookRun } from '../../lib/workbooks/model';
import { emptySafetyNote, openSafety } from '../../lib/workbooks/safety';
import { requireDevelopmentTarget } from '../../lib/utils/development-target';

export const safetySignature = 'data:image/png;base64,iVBORw0KGgo=';
export const safetyDaily = {
  dailyAccess: 'Synthetic gate', dailyHospital: 'Synthetic hospital', dailyWelfare: 'Synthetic cabin',
  confirmedSite: 'Acknowledged', firstAid: 'Testsuite lead', meetSite: 'Yes', signal: 'Yes', heightToday: 'No',
  riskDocs: 'Synthetic site assessment', coshh: 'None', addRisk1: 'No', safeToday: 'Yes',
  rigging: 'No', terrain: 'No', water: 'No', checkPPE: 'Yes', checkChainsaw: 'Not in use',
  checkClimbingequipment: 'Not in use', checkMEWP: 'Not in use', checkChipper: 'Not in use',
  checkHedgetrimmer: 'Not in use', checkLadders: 'Not in use', operators: 0, conditions: 'Dry',
  changed: 'No', lead: 'Testsuite lead', signature: safetySignature, acknowledged: true,
  wildlifeResult: 'No new concerns observed', wildlifeNotes: 'Synthetic observations',
};
export async function createSafetyRun(db: pg.Client, owner: string, lead: string) {
  requireDevelopmentTarget(process.env);
  const source = (await db.query(
    "SELECT * FROM workbooks_pilot.runs WHERE site_id=$1 AND owner_id=$2 AND visit_id IS NOT NULL AND body->>'stage'='complete' AND body->>'title' LIKE 'Pilot acceptance %' ORDER BY body->>'updatedAt' DESC LIMIT 1",
    ['ede60000-0000-4000-8000-000000000002', owner]
  )).rows[0];
  if (!source) throw new Error('A completed private Workbooks pilot fixture is required; run the development pilot journey.');
  const run: WorkbookRun = {
    ...source.body, id: randomUUID(), title: 'TESTSUITE-safety-' + randomUUID(),
    revision: 1, stage: 'assessment', assignedTo: lead, outcome: '', reviewRequired: false,
    safetyChecks: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    answers: { ...Object.fromEntries(Object.entries(source.body.answers).filter(([key]) => !key.startsWith('_'))),
      _assessment: [{ ...safetyDaily, checkPPE: 'No', checkChainsaw: 'No' }] },
  };
  delete run.review;
  await db.query(
    'INSERT INTO workbooks_pilot.runs(id,owner_id,site_id,quote_id,assigned_to,visit_id,body) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [run.id, owner, run.siteId, run.quoteId, lead, run.visitId, run]
  );
  return run;
}
export function safetyNotes(run: WorkbookRun, stopped = false) {
  return openSafety(run).map((check) => ({
    ...emptySafetyNote(check), controls: 'Equipment isolated and replacement checked',
    officeDiscussion: 'Discussed with the office; synthetic agreed action',
    outcome: stopped ? 'Replacement unavailable; work stopped' : 'Replacement passed on-site reassessment',
    decision: stopped ? 'stop' : 'proceed', reassessment: stopped ? 'No' : 'Yes',
  }));
}

/** Remove only this test's exact synthetic records; preserve the source visit and every existing workbook. */
export async function cleanupSafetyRuns(db: pg.Client, ids: string[]) {
  requireDevelopmentTarget(process.env);
  if (!ids.length) return;
  await db.query('BEGIN');
  try {
    const owned = await db.query(
      "SELECT id FROM workbooks_pilot.runs WHERE id=ANY($1::uuid[]) AND body->>'title' LIKE 'TESTSUITE-safety-%' FOR UPDATE", [ids]);
    if (owned.rowCount !== ids.length) throw new Error('Safety fixture ownership mismatch; inspect the exact run IDs.');
    const issued = await db.query('SELECT key FROM workbooks_pilot.issued WHERE run_id=ANY($1::uuid[])', [ids]);
    const delivered = await db.query('SELECT id FROM workbooks_pilot.events WHERE run_id=ANY($1::uuid[]) AND message_id IS NOT NULL', [ids]);
    if (issued.rowCount || delivered.rowCount) throw new Error('Safety fixture has unexpected issued output or delivered messages; inspect before cleanup.');
    await db.query('DELETE FROM workbooks_pilot.events WHERE run_id=ANY($1::uuid[])', [ids]);
    await db.query('DELETE FROM workbooks_pilot.history WHERE run_id=ANY($1::uuid[])', [ids]);
    await db.query('DELETE FROM workbooks_pilot.runs WHERE id=ANY($1::uuid[])', [ids]);
    await db.query('COMMIT');
  } catch (error) { await db.query('ROLLBACK'); throw error; }
}
