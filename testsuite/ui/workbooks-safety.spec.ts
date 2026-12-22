import pg from 'pg';
import { test, expect, type Page, type Locator } from '@playwright/test';
import type { WorkbookRun } from '../../lib/workbooks/model';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { verifyDevelopmentAppTarget } from '../helpers/preflight';
import { getTestUser } from '../helpers/auth';
import { cleanupSafetyRuns, createSafetyRun, safetyDaily, safetyNotes } from '../helpers/workbook-safety';

test('answer tiles, solo assessment, A&E and stopped work retain safety gates', async ({ browser }, info) => {
  test.setTimeout(420_000);
  const { appOrigin } = await verifyDevelopmentAppTarget();
  const db = new pg.Client(developmentPgOptions(process.env));
  await db.connect();
  const ids: string[] = [];
  const hospitals = ['TESTSUITE A&E option A', 'TESTSUITE A&E option B'];
  let originalHospitals: string[] | undefined;
  let settingsTouched = false;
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
  const choices = (scope: Page | Locator, label: string) => scope.getByRole('radiogroup', { name: label, exact: true });
  const answer = (scope: Page | Locator, label: string, value: string) =>
    choices(scope, label).getByRole('radio', { name: value, exact: true }).locator('..').click();
  async function save(page: Page) {
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/workbooks' && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save to workbook', exact: true }).click();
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
    for (const [mode, width, height] of [['desktop', 1440, 940], ['mobile', 320, 740], ['short', 844, 390]] as const) {
      await page.setViewportSize({ width, height });
      await target.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await target.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const tiles = await target.locator('input[type="radio"]').evaluateAll((inputs) => inputs.map((input) => {
        const tile = input.nextElementSibling!;
        const rect = tile.getBoundingClientRect(), css = getComputedStyle(tile);
        return { width: rect.width, height: rect.height, font: parseFloat(css.fontSize), fits: tile.scrollWidth <= tile.clientWidth };
      }));
      for (const tile of tiles) {
        expect(tile.width).toBeGreaterThanOrEqual(44);
        expect(tile.height).toBeGreaterThanOrEqual(48);
        expect(tile.font).toBeGreaterThanOrEqual(14);
        expect(tile.fits).toBe(true);
      }
      await page.screenshot({ path: info.outputPath(name + '-' + mode + '.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 390, height: 844 });
  }
  try {
    await Promise.all([login(p, 'admin'), login(c, 'employee')]);
    const initial = await (await p.request.get('/api/workbooks', {timeout: 45000})).json();
    originalHospitals = initial.settings.hospitals ?? [];
    settingsTouched = true;
    expect((await p.request.post('/api/workbooks', { data: { action: 'settings', settings: { ...initial.settings, hospitals: [] }, version: initial.settingsVersion } })).status()).toBe(200);
    const runs: WorkbookRun[] = [];
    for (let i = 0; i < 2; i++) {
      const run = await createSafetyRun(db, getTestUser('admin').userId!, getTestUser('employee').userId!);
      ids.push(run.id);
      expect((await c.request.post('/api/workbooks', { data: { action: 'save', id: run.id, revision: 1, patch: { answers: run.answers } } })).status()).toBe(200);
      runs.push(await read(c, run.id));
    }
    let run = runs[0];
    await open(c, run.id);
    await expect(c.getByText(/^Working alone:/)).toBeVisible();
    await expect(c.getByRole('textbox', { name: 'Nearest A&E today (required)', exact: true })).toHaveValue(safetyDaily.dailyHospital);
    const changedLabel = 'Have risks or conditions changed since the survey? (required)';
    const changed = choices(c, changedLabel);
    await expect(changed.getByRole('radio', { name: 'No', exact: true })).toBeEnabled({ timeout: 30000 });
    await changed.getByRole('radio', { name: 'No', exact: true }).focus();
    await c.keyboard.press('ArrowLeft');
    await expect(changed.getByRole('radio', { name: 'Yes', exact: true })).toBeChecked();
    await expect(changed.getByRole('radio', { name: 'Yes', exact: true })).toBeFocused();
    await c.getByRole('button', { name: 'Clear answer: ' + changedLabel, exact: true }).focus();
    await c.keyboard.press('Enter');
    await expect(changed.locator('input:checked')).toHaveCount(0);
    await c.keyboard.press('Space');
    await expect(changed.getByRole('radio', { name: 'Yes', exact: true })).toBeChecked();
    const yesTile = changed.getByRole('radio', { name: 'Yes', exact: true }).locator('..');
    await yesTile.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(yesTile.locator('span[data-outcome]')).toHaveCSS('font-size', '14px');
    expect(await yesTile.locator('span[data-outcome]').evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
    const borders = await changed.locator('span[data-outcome]').evaluateAll((tiles) => tiles.map((tile) => getComputedStyle(tile).borderColor));
    expect(borders[0]).not.toBe(borders[1]);
    await c.screenshot({ path: info.outputPath('keyboard-focus.png'), animations: 'disabled' });
    await c.getByRole('textbox', { name: 'Changed risks (required)', exact: true }).fill('Synthetic vehicle movement');
    await c.getByRole('textbox', { name: 'Control measures (required)', exact: true }).fill('Use the agreed pedestrian route');
    await answer(c, changedLabel, 'No');
    await expect(c.getByRole('textbox', { name: 'Changed risks (required)', exact: true })).toHaveCount(0);
    await answer(c, changedLabel, 'Yes');
    await expect(c.getByRole('textbox', { name: 'Changed risks (required)', exact: true })).toHaveValue('Synthetic vehicle movement');
    await images(c, 'assessment-conditions', changed.locator('..'));
    await answer(c, changedLabel, 'No');
    const waterLabel = 'Working near water? (required)';
    await choices(c, waterLabel).getByRole('radio', { name: 'Yes', exact: true }).locator('..').tap();
    await c.getByRole('textbox', { name: 'Designated water rescuer (required)', exact: true }).fill('Synthetic assigned rescuer');
    await c.getByRole('textbox', { name: 'Water rescue plan (required)', exact: true }).fill('Recorded site arrangements');
    await answer(c, waterLabel, 'No');
    await expect(c.getByRole('textbox', { name: 'Water rescue plan (required)', exact: true })).toHaveCount(0);
    await answer(c, waterLabel, 'Yes');
    await expect(c.getByRole('textbox', { name: 'Water rescue plan (required)', exact: true })).toHaveValue('Recorded site arrangements');
    await images(c, 'hazard-yes-neutral', choices(c, waterLabel).locator('..'));
    const ppeLabel = 'PPE – checked and fit for use? (required)';
    await c.getByRole('button', { name: 'Clear answer: ' + ppeLabel, exact: true }).click();
    await expect(choices(c, ppeLabel).locator('input:checked')).toHaveCount(0);
    await images(c, 'unanswered-check', choices(c, ppeLabel).locator('..'));
    await answer(c, ppeLabel, 'No');
    await images(c, 'failed-check', choices(c, ppeLabel).locator('..'));
    await save(c); await open(c, run.id);
    await expect(choices(c, waterLabel).getByRole('radio', { name: 'Yes', exact: true })).toBeChecked();
    await expect(c.getByRole('textbox', { name: 'Water rescue plan (required)', exact: true })).toHaveValue('Recorded site arrangements');
    await expect(choices(c, ppeLabel).getByRole('radio', { name: 'No', exact: true })).toBeChecked();
    await p.goto('/workbooks?view=reports', { waitUntil: 'domcontentloaded' });
    await p.getByRole('button', { name: 'Reports and rules', exact: true }).click();
    await p.getByRole('tab', { name: 'Daily checks', exact: true }).click();
    await p.getByLabel('A&E options (one per line)', { exact: true }).fill(hospitals.join('\n'));
    const settingSave = p.waitForResponse(r => new URL(r.url()).pathname === '/api/workbooks' && r.request().method() === 'POST');
    await p.getByRole('button', { name: 'Save settings', exact: true }).click();
    expect((await settingSave).status()).toBe(200);
    await expect(p.getByText('Settings saved.', { exact: true })).toBeVisible();
    await images(p, 'ae-settings', p.getByLabel('A&E options (one per line)', { exact: true }));
    await open(c, run.id);
    const hospital = c.getByRole('combobox', { name: 'Nearest A&E today (required)', exact: true });
    await expect(hospital).toHaveValue('Other');
    await expect(c.getByRole('textbox', { name: 'Other A&E (required)', exact: true })).toHaveValue(safetyDaily.dailyHospital);
    await hospital.selectOption(hospitals[0]); await hospital.selectOption('Other');
    await c.getByRole('button', { name: 'Submit assessment', exact: true }).click();
    await expect(c.getByRole('alert').filter({ hasText: 'Enter A&E details for Other.' })).toBeVisible();
    await c.getByRole('textbox', { name: 'Other A&E (required)', exact: true }).fill('Synthetic custom location and directions');
    await images(c, 'ae-other', c.getByRole('textbox', { name: 'Other A&E (required)', exact: true }));
    await save(c); await open(c, run.id);
    await expect(c.getByRole('textbox', { name: 'Other A&E (required)', exact: true })).toHaveValue('Synthetic custom location and directions');
    const safety = c.getByRole('region', { name: 'Safety follow-up', exact: true });
    const risk = c.getByRole('group', { name: 'Safety follow-up: PPE – checked and fit for use?', exact: true });
    await expect(risk).toBeVisible();
    await risk.getByLabel('Control measures / action taken', { exact: true }).fill('Draft isolation note');
    await c.getByRole('button', { name: 'Save private draft', exact: true }).click();
    await expect(c.getByText('Private draft saved to FFTS. Not submitted.', { exact: true })).toBeVisible();
    await c.getByRole('button', { name: 'Back to field work', exact: true }).click();
    const leave = c.getByRole('alertdialog', { name: 'Leave this workbook?', exact: true });
    await leave.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(risk.getByLabel('Control measures / action taken', { exact: true })).toHaveValue('Draft isolation note');
    await c.getByRole('button', { name: 'Back to field work', exact: true }).click();
    await leave.getByRole('button', { name: 'Save and leave', exact: true }).click();
    await expect(leave).toHaveCount(0);
    await open(c, run.id);
    await c.getByRole('button', { name: 'Restore private draft', exact: true }).click();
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
    await answer(c, ppeLabel, 'Yes');
    await answer(c, 'Chainsaw – checked and fit for use? (required)', 'Yes');
    await images(c, 'passing-check', choices(c, ppeLabel).locator('..'));
    await c.getByRole('button', { name: 'Submit assessment', exact: true }).focus();
    await c.keyboard.press('Enter');
    await expect(c.getByRole('alert').filter({ hasText: 'Resolve and pass' })).toBeVisible();
    for (const label of ['PPE', 'Chainsaw']) {
      const group = c.getByRole('group', { name: 'Safety follow-up: ' + label + ' – checked and fit for use?', exact: true });
      await group.getByLabel('Control measures / action taken').fill('Defective equipment isolated; replacement inspected');
      await group.getByLabel('Office discussion and agreed advice').fill('Discussed with office; replacement and controls agreed');
      await group.getByLabel('Outcome and next steps').fill('Replacement passed; team briefed');
      await answer(group, 'Follow-up decision', 'Safe to proceed after reassessment');
      await answer(group, 'Reassessment passed?', 'Yes');
    }
    await images(c, 'safety-follow-up', risk);
    await save(c);
    await open(c, run.id);
    await expect(safety.getByText(/^Resolved ·/)).toHaveCount(2);
    await c.getByRole('checkbox', { name: 'I have checked access, A&E and welfare for today (required)', exact: true }).check();
    await c.getByLabel(/I have reviewed today/).check();
    await sign(c, 'Visit lead signature');
    await c.getByRole('button', { name: 'Submit assessment', exact: true }).click();
    await expect(c.getByRole('button', { name: 'Issue job sheet', exact: true })).toBeVisible();
    const results = c.getByRole('radiogroup', { name: /^Result for item/ });
    for (let i = 0; i < await results.count(); i++) await results.nth(i).getByRole('radio', { name: 'Completed', exact: true }).locator('..').click();
    const resultChoices = choices(c, 'Job result (required)');
    await expect(resultChoices.locator('input:checked')).toHaveCount(0);
    await answer(c, 'Job result (required)', 'Job complete - further work required');
    await expect(c.getByRole('textbox', { name: 'Reason or outstanding work (required)', exact: true })).toBeVisible();
    await images(c, 'job-result-long-labels', resultChoices.locator('..'));
    await c.getByRole('button', { name: 'Clear answer: Job result (required)', exact: true }).click();
    await expect(resultChoices.locator('input:checked')).toHaveCount(0);
    await answer(c, 'Job result (required)', 'Job complete - ready to invoice');
    await c.getByLabel('Actual time on site (minutes) (required)').fill('5');
    await c.getByLabel('Crew lead (required)').fill('Testsuite lead');
    await answer(c, 'Sign-off status (required)', 'Unavailable');
    await c.getByRole('button', { name: 'Issue job sheet', exact: true }).click();
    await expect(c.getByText('Read only', { exact: true })).toBeVisible();
    expect(await read(c, run.id)).toMatchObject({ stage: 'complete', outcome: 'Job complete - ready to invoice' });
    await expect(choices(c, 'Job result (required)').getByRole('radio', { name: 'Job complete - ready to invoice', exact: true })).toBeDisabled();

    run = runs[1];
    await open(c, run.id);
    await c.getByLabel('Record work stopped / unable to proceed', { exact: true }).check();
    await expect(choices(c, 'Stopped work job result (required)').locator('input:checked')).toHaveCount(0);
    await answer(c, 'Stopped work job result (required)', 'Job incomplete');
    await c.getByRole('button', { name: 'Record unable to proceed', exact: true }).click();
    await expect(c.getByRole('alert').filter({ hasText: 'why work stopped' })).toBeVisible();
    await expect(c.getByLabel('Office discussion (optional)', { exact: true })).toHaveValue('');
    await expect(c.getByLabel('Control measures / action taken', { exact: true })).toHaveCount(0);
    await c.getByLabel('Reason work stopped (required)').fill('No safe alternative is available; work stopped.');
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
    expect(stopped.answers._stop[0].officeDiscussion).toBeUndefined();
    expect(stopped.safetyChecks?.every(check => check.history.at(-1)?.kind === 'stopped')).toBe(true);
    expect((await p.request.post('/api/workbooks', { data: { action: 'job-result-override', id: run.id,
      revision: stopped.revision, result: 'Job complete - ready to invoice', reason: 'Bypass test' } })).status()).toBe(400);
    await open(p, run.id);
    await expect(p.getByText('2 unresolved safety check(s).', { exact: false })).toBeVisible();
    await p.getByRole('button', { name: 'Follow-ups', exact: true }).click();
    const actions = await (await p.request.get('/api/workbooks')).json();
    expect(actions.events.filter((event: { runId: string; key: string }) => event.runId === run.id && event.key.startsWith('safety:'))).toHaveLength(2);
    expect((await db.query("SELECT key FROM workbooks_pilot.events WHERE run_id=ANY($1::uuid[]) AND key LIKE '%safety%'", [ids])).rowCount).toBe(0);
    await open(p, run.id);
    await p.getByText('Reopen stopped assessment', { exact: true }).click();
    await p.getByLabel('Reason for correction', { exact: true }).fill('Replacement available; reassess before resuming');
    await p.getByRole('button', { name: 'Open new revision', exact: true }).click();
    await expect(p.getByRole('button', { name: 'Open day-of-work assessment', exact: true })).toBeVisible();
    await open(c, run.id);
    await expect(c.getByRole('region', { name: 'Safety follow-up', exact: true }).getByText(/^Unresolved ·/)).toHaveCount(2);
    run = await read(c, run.id);
    expect((await c.request.post('/api/workbooks', { data: { action: 'advance', id: run.id, revision: run.revision,
      patch: { answers: { ...run.answers, _assessment: [{ ...safetyDaily }] }, safetyChecks: [] } } })).status()).toBe(400);
    await images(c, 'reopened-safety', c.getByRole('region', { name: 'Safety follow-up', exact: true }));

    // A separate owned survey demonstrates legacy answers and survey-to-day carry-forward.
    const survey = await createSafetyRun(db, getTestUser('admin').userId!, getTestUser('employee').userId!);
    ids.push(survey.id);
    survey.stage = 'survey'; delete survey.answers._assessment;
    survey.answers['site-assessment'][0]['nearest-ae'] = 'Legacy survey A&E and directions';
    await db.query('update workbooks_pilot.runs set body=$2 where id=$1', [survey.id, survey]);
    await open(p, survey.id);
    await p.getByLabel('Survey worksheet', { exact: true }).selectOption('site-assessment');
    await answer(p, 'Can vehicles directly access every work item? (required)', 'No');
    await p.getByLabel('Nearest suitable vehicle access', { exact: true }).fill('Synthetic side gate');
    await answer(p, 'Is work at height required? (required)', 'Yes');
    const accessLabel = 'Access method (select MEWP only for entirely MEWP work) (required)';
    await answer(p, accessLabel, 'Other');
    await p.getByLabel('Specify the access method', { exact: true }).fill('Synthetic access arrangements');
    await images(p, 'survey-short-choices', choices(p, accessLabel).locator('..'));
    await answer(p, 'Is work at height required? (required)', 'No');
    await expect(p.getByLabel('Specify the access method', { exact: true })).toHaveCount(0);
    const surveyHospital = p.getByLabel('Nearest A&E', { exact: true });
    await expect(surveyHospital).toHaveValue('Other');
    await expect(p.getByRole('textbox', { name: 'Other A&E (required)', exact: true })).toHaveValue('Legacy survey A&E and directions');
    await surveyHospital.selectOption(hospitals[1]); await surveyHospital.selectOption('Other');
    await p.getByRole('button', { name: 'Submit survey', exact: true }).click();
    await expect(p.getByRole('alert').filter({ hasText: 'Enter A&E details for Other.' })).toBeVisible();
    await p.getByRole('textbox', { name: 'Other A&E (required)', exact: true }).fill('User supplied survey A&E');
    await save(p);
    const savedSurvey = await read(p, survey.id);
    expect(savedSurvey.answers['site-assessment'][0]['nearest-ae']).toBe('User supplied survey A&E');
    await p.getByRole('button', { name: 'Submit survey', exact: true }).click();
    await expect(p.getByRole('button', { name: 'Open day-of-work assessment', exact: true })).toBeVisible();
    await open(c, survey.id);
    await expect(c.getByRole('textbox', { name: 'Other A&E (required)', exact: true })).toHaveValue('User supplied survey A&E');
    await images(c, 'ae-carried-forward', c.getByRole('textbox', { name: 'Other A&E (required)', exact: true }));
    await p.goto('/workbooks?view=designer', { waitUntil: 'domcontentloaded' });
    await p.getByRole('button', { name: 'Designer', exact: true }).click();
    await p.getByLabel('Workbook library', { exact: true }).selectOption('arboricultural-survey');
    await p.getByRole('button', { name: 'Preview', exact: true }).click();
    await p.getByRole('button', { name: 'Next worksheet', exact: true }).click();
    await answer(p, 'Is work at height required? *', 'Yes');
    await answer(p, 'Access method (select MEWP only for entirely MEWP work) *', 'Other');
    await expect(p.getByLabel('Specify the access method', { exact: true })).toBeVisible();
    await images(p, 'designer-answer-preview', choices(p, 'Access method (select MEWP only for entirely MEWP work) *').locator('..'));
    await answer(p, 'Is work at height required? *', 'No');
    await expect(p.getByLabel('Specify the access method', { exact: true })).toHaveCount(0);
  } finally {
    try {
    if (settingsTouched) {
      const latest = await (await p.request.get('/api/workbooks')).json();
      if (!latest.settings || ![JSON.stringify(hospitals), '[]'].includes(JSON.stringify(latest.settings.hospitals ?? [])))
        throw new Error('A&E choices changed concurrently; preserve them and inspect fixture cleanup.');
      expect((await p.request.post('/api/workbooks', { data: { action: 'settings',
        settings: { ...latest.settings, hospitals: originalHospitals ?? [] }, version: latest.settingsVersion } })).status()).toBe(200);
    }
    } finally {
    await admin.close();
    await crew.close();
    try {
      await cleanupSafetyRuns(db, ids);
      expect((await db.query('SELECT id FROM workbooks_pilot.runs WHERE id=ANY($1::uuid[])', [ids])).rowCount).toBe(0);
    } finally { await db.end(); }
    }
  }
});
