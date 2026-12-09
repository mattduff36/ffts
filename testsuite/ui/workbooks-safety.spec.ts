import pg from 'pg';
import { test, expect, type Page, type Locator } from '@playwright/test';
import type { WorkbookRun } from '../../lib/workbooks/model';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { verifyDevelopmentAppTarget } from '../helpers/preflight';
import { getTestUser } from '../helpers/auth';
import { cleanupSafetyRuns, createSafetyRun, safetyDaily, safetyNotes } from '../helpers/workbook-safety';

test('safety follow-up resolves every failure or records signed stopped work', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const { appOrigin } = await verifyDevelopmentAppTarget();
  const db = new pg.Client(developmentPgOptions(process.env));
  await db.connect();
  const ids: string[] = [];
  const admin = await browser.newContext({ baseURL: appOrigin, viewport: { width: 1440, height: 940 } });
  const crew = await browser.newContext({ baseURL: appOrigin, viewport: { width: 390, height: 844 }, hasTouch: true });
  const p = await admin.newPage(), c = await crew.newPage();
  for (const page of [p, c]) { page.setDefaultTimeout(30000); page.setDefaultNavigationTimeout(60000); }
  async function login(page: Page, role: 'admin' | 'employee') {
    const account = getTestUser(role);
    expect((await page.request.post('/api/auth/login', { data: { email: account.email, password: account.password } })).status()).toBe(200);
  }
  async function read(page: Page, id: string): Promise<WorkbookRun> {
    const response = await page.request.get('/api/workbooks');
    expect(response.status()).toBe(200);
    return (await response.json()).runs.find((run: WorkbookRun) => run.id === id);
  }
  async function open(page: Page, id: string) {
    await page.goto('/workbooks?run=' + id, { waitUntil: 'domcontentloaded' });
    const btn = page.getByRole('button', { name: 'Open day-of-work assessment', exact: true });
    const run = await read(page, id);
    if (run.stage === 'assessment') await btn.click();
  }
  async function save(page: Page) {
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/workbooks' && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    expect((await response).status()).toBe(200);
    await expect(page.getByText('Saved to FFTS.', { exact: true })).toBeVisible();
  }
  async function sign(page: Page, label: string) {
    const group = page.getByRole('group', { name: label + ' (required)', exact: true });
    await group.getByRole('button', { name: 'Capture signature' }).click();
    const canvas = group.locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + 20, bounds.y + 20);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 110, bounds.y + 60, { steps: 6 });
    await page.mouse.up();
    await group.getByRole('button', { name: 'Save Signature', exact: true }).click();
  }
  async function images(page: Page, name: string, target: Locator) {
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    for (const [mode, width, height] of [['desktop', 1440, 940], ['mobile', 390, 844], ['short', 844, 390]] as const) {
      await page.setViewportSize({ width, height });
      await target.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await target.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await target.evaluate((element) => {
        element.scrollIntoView({ block: 'start' });
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY))
            parent.scrollTop = Math.max(0, parent.scrollTop - 100);
        }
      });
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await page.screenshot({ path: info.outputPath(name + '-' + mode + '.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 390, height: 844 });
  }
  try {
    await Promise.all([login(p, 'admin'), login(c, 'employee')]);
    const runs: WorkbookRun[] = [];
    for (let i = 0; i < 2; i++) {
      const run = await createSafetyRun(db, getTestUser('admin').userId!, getTestUser('employee').userId!);
      ids.push(run.id);
      expect((await c.request.post('/api/workbooks', { data: { action: 'save', id: run.id, revision: 1, patch: { answers: run.answers } } })).status()).toBe(200);
      runs.push(await read(c, run.id));
    }
    let run = runs[0];
    await open(c, run.id);
    const safety = c.getByRole('region', { name: 'Safety follow-up', exact: true });
    const risk = c.getByRole('group', { name: 'Safety follow-up: PPE – checked and fit for use?', exact: true });
    await expect(risk).toBeVisible();
    await risk.getByLabel('Control measures / action taken', { exact: true }).fill('Draft isolation note');
    await expect(c.getByText('Draft saved on this device.', { exact: true })).toBeVisible();
    await open(c, run.id);
    await c.getByRole('button', { name: 'Restore draft', exact: true }).click();
    await expect(risk.getByLabel('Control measures / action taken', { exact: true })).toHaveValue('Draft isolation note');
    await save(c);
    await open(c, run.id);
    await expect(risk.getByLabel('Control measures / action taken', { exact: true })).toHaveValue('Draft isolation note');
    run = await read(c, run.id);
    const bypass = await c.request.post('/api/workbooks', { data: { action: 'advance', id: run.id, revision: run.revision,
      patch: { safetyChecks: [], answers: { ...run.answers, _assessment: [{ ...safetyDaily }] } } } });
    expect(bypass.status()).toBe(400);
    expect((await bypass.json()).error).toContain('Resolve and pass');
    expect((await p.request.post('/api/workbooks', { data: { action: 'save', id: run.id, revision: run.revision,
      patch: { answers: { ...run.answers, _assessment: [{ ...safetyDaily }], _safetyFollowup: safetyNotes(run) } } } })).status()).toBe(400);
    await c.getByLabel('PPE – checked and fit for use? (required)', { exact: true }).selectOption('Yes');
    await c.getByLabel('Chainsaw – checked and fit for use? (required)', { exact: true }).selectOption('Yes');
    await c.getByRole('button', { name: 'Submit assessment', exact: true }).focus();
    await c.keyboard.press('Enter');
    await expect(c.getByRole('alert').filter({ hasText: 'Resolve and pass' })).toBeVisible();
    for (const label of ['PPE', 'Chainsaw']) {
      const group = c.getByRole('group', { name: 'Safety follow-up: ' + label + ' – checked and fit for use?', exact: true });
      await group.getByLabel('Control measures / action taken').fill('Defective equipment isolated; replacement inspected');
      await group.getByLabel('Office discussion and agreed advice').fill('Discussed with office; replacement and controls agreed');
      await group.getByLabel('Outcome and next steps').fill('Replacement passed; team briefed');
      await group.getByLabel('Follow-up decision').selectOption('proceed');
      await group.getByLabel('Reassessment passed?').selectOption('Yes');
    }
    await images(c, 'safety-follow-up', risk);
    await save(c);
    await open(c, run.id);
    await expect(safety.getByText(/^Resolved ·/)).toHaveCount(2);
    await c.getByLabel(/I have reviewed today/).check();
    await sign(c, 'Visit lead signature');
    await c.getByRole('button', { name: 'Submit assessment', exact: true }).click();
    await expect(c.getByRole('button', { name: 'Issue job sheet', exact: true })).toBeVisible();
    const results = c.getByRole('combobox', { name: /^Result for item/ });
    for (let i = 0; i < await results.count(); i++) await results.nth(i).selectOption('Completed');
    await expect(c.getByLabel('Job result (required)', { exact: true })).toHaveValue('');
    await c.getByLabel('Job result (required)', { exact: true }).selectOption('Job complete - ready to invoice');
    await c.getByLabel('Actual time on site (minutes) (required)').fill('5');
    await c.getByLabel('Crew lead (required)').fill('Testsuite lead');
    await c.getByLabel('Sign-off status (required)').selectOption('Unavailable');
    await c.getByRole('button', { name: 'Issue job sheet', exact: true }).click();
    await expect(c.getByText('Read only', { exact: true })).toBeVisible();
    expect(await read(c, run.id)).toMatchObject({ stage: 'complete', outcome: 'Job complete - ready to invoice' });

    run = runs[1];
    await open(c, run.id);
    for (const label of ['PPE', 'Chainsaw']) {
      const group = c.getByRole('group', { name: 'Safety follow-up: ' + label + ' – checked and fit for use?', exact: true });
      await group.getByLabel('Control measures / action taken').fill('Equipment isolated; work area made safe');
      await group.getByLabel('Office discussion and agreed advice').fill('Office advised no replacement available');
      await group.getByLabel('Outcome and next steps').fill('Unable to proceed today');
      await group.getByLabel('Follow-up decision').selectOption('stop');
      await group.getByLabel('Reassessment passed?').selectOption('No');
    }
    await c.getByLabel('Record work stopped / unable to proceed', { exact: true }).check();
    await expect(c.getByLabel('Stopped work job result (required)')).toHaveValue('');
    await c.getByLabel('Stopped work job result (required)').selectOption('Job incomplete');
    await c.getByLabel('Reason work stopped (required)').fill('Safe replacement equipment is unavailable; work stopped after office discussion.');
    await c.getByLabel('Stopped work visit lead (required)').fill('Testsuite lead');
    await c.getByLabel('I confirm this records the work stopping and the reasons above.').check();
    await sign(c, 'Stopped work signature');
    await images(c, 'stopped-work', c.getByRole('group', { name: 'Stopped work record', exact: true }));
    const submit = c.getByRole('button', { name: 'Record unable to proceed', exact: true });
    await submit.focus();
    await c.keyboard.press('Enter');
    await expect(c.getByText('Read only', { exact: true })).toBeVisible();
    await open(c, run.id);
    const stopped = await read(c, run.id);
    expect(stopped).toMatchObject({ stage: 'stopped', outcome: 'Job incomplete' });
    expect(stopped.safetyChecks?.filter((check) => check.status === 'open')).toHaveLength(2);
    expect((await p.request.post('/api/workbooks', { data: { action: 'job-result-override', id: run.id,
      revision: stopped.revision, result: 'Job complete - ready to invoice', reason: 'Bypass test' } })).status()).toBe(400);
    await open(p, run.id);
    await expect(p.getByText('2 unresolved safety check(s).', { exact: false })).toBeVisible();
    await p.getByRole('button', { name: 'Follow-ups', exact: true }).click();
    const actions = await (await p.request.get('/api/workbooks')).json();
    expect(actions.events.filter((event: { runId: string; key: string }) => event.runId === run.id && event.key.startsWith('safety:'))).toHaveLength(2);
    expect((await db.query("SELECT key FROM workbooks_pilot.events WHERE run_id=ANY($1::uuid[]) AND key LIKE '%safety%'", [ids])).rowCount).toBe(0);
  } finally {
    await admin.close();
    await crew.close();
    try {
      await cleanupSafetyRuns(db, ids);
      expect((await db.query('SELECT id FROM workbooks_pilot.runs WHERE id=ANY($1::uuid[])', [ids])).rowCount).toBe(0);
    } finally { await db.end(); }
  }
});
