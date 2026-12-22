import { expect as baseExpect, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyDevelopmentAppTarget } from '../helpers/preflight';
import { getTestUser } from '../helpers/auth';
import { ensureSensitiveModuleAccess } from '../helpers/sensitive-access';

const expect = baseExpect.configure({ timeout: 30_000 });

export async function runWorkbookPilotJourney(browser: Browser, outputDir: string) {
  const { appOrigin } = await verifyDevelopmentAppTarget();
  await mkdir(outputDir, { recursive: true });
  const admin = await browser.newContext({
    baseURL: appOrigin,
    viewport: { width: 1440, height: 940 },
  });
  const crew = await browser.newContext({
    baseURL: appOrigin,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  async function workspace(page: Page, role: 'admin' | 'employee') {
    {
      const account = getTestUser(role);
      const response = await page.request.post('/api/auth/login', {
        data: { email: account.email, password: account.password },
      });
      expect(
        response.status(),
        'Test account authenticates against the verified development app'
      ).toBe(200);
    }
    if (role === 'admin') await ensureSensitiveModuleAccess(page, { role, moduleName: 'quotes' });
    const first = await page.goto('/workbooks', { waitUntil: 'domcontentloaded', timeout: 90000 });
    if (!first?.ok() || !page.url().includes('/workbooks'))
      throw new Error(
        role +
          ' Workbooks navigation failed: ' +
          first?.status() +
          ' ' +
          new URL(page.url()).pathname
      );

    await expect(page.getByRole('heading', { name: 'Workbooks', exact: true }))
      .toBeVisible({ timeout: 45000 })
      .catch(async (err) => {
        const head = (await page.locator('h1,h2').allTextContents()).slice(0, 3).join(' ');
        throw new Error(
          role + ' page ' + new URL(page.url()).pathname + ' headings ' + head + ': ' + err.message
        );
      });
  }
  async function frame(page: Page, stage: string) {
    const original = page.viewportSize()!;
    for (const [mode, width, height] of [
      ['desktop', 1440, 940],
      ['phone', 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      const heading = page.getByRole('heading', { name: 'Workbooks', exact: true });
      // Let mobile viewport resizing and the assessment's initial focus settle before framing.
      await heading.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await heading.evaluate((el) => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          parent.scrollTo({ top: 0, behavior: 'instant' });
        }
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
      await expect(heading).toBeInViewport();
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done()))
          )
      );
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), {
          timeout: 10000,
          message: stage + ' fits ' + mode + ' viewport',
        })
        .toBeTruthy();
      await page.screenshot({
        animations: 'disabled',
        path: join(outputDir, stage + '-' + mode + '.png'),
      });
    }
    await page.setViewportSize(original);
  }
  const db = new pg.Client(developmentPgOptions(process.env));
  let assignmentId: string | undefined;
  try {
    await db.connect();
    const p = await admin.newPage(),
      c = await crew.newPage();
    p.setDefaultTimeout(45000);
    c.setDefaultTimeout(45000);
    p.setDefaultNavigationTimeout(90000);
    c.setDefaultNavigationTimeout(90000);
    await Promise.all([workspace(p, 'admin'), workspace(c, 'employee')]);
    const title = 'Pilot acceptance ' + new Date().toISOString().replace('T', ' ').slice(0, 19);
    const runList = async (page: Page) =>
      (await (await page.request.get('/api/workbooks')).json()).runs as {
        id: string;
        revision: number;
        title: string;
        quoteId: string;
        visitId: string;
        template: {
          version: number;
          sections: { fields: { type: string; audience?: string }[] }[];
        };
        stage: string;
        outcome: string;
      }[];
    const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
    await btn(p, 'Start site survey').click();
    await p.getByLabel('Survey title', { exact: true }).fill(title);
    await p
      .getByRole('combobox', { name: /Customer site/ })
      .selectOption('ede60000-0000-4000-8000-000000000002');
    await p
      .getByRole('combobox', { name: /Published template/ })
      .selectOption({ value: 'arboricultural-survey' });
    const starting = p.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/workbooks' && r.request().method() === 'POST'
    );
    await btn(p, 'Open survey').click();
    const sr = await starting;
    if (sr.status() !== 200)
      throw new Error('Survey creation ' + sr.status() + ': ' + (await sr.text()).slice(0, 180));
    await expect(btn(p, 'Submit survey')).toBeVisible({ timeout: 45000 });
    const opened = (await runList(p)).find((r) => r.title === title)!;
    expect(opened).toBeDefined();
    const entry = appOrigin + '/workbooks?run=' + opened.id;
    expect((await runList(c)).some((r) => r.id === opened.id)).toBe(false);
    expect(
      (
        await c.request.post('/api/workbooks', {
          data: { action: 'save', id: opened.id, revision: opened.revision, patch: {} },
        })
      ).status()
    ).toBe(404);
    expect((await c.request.get('/api/workbooks/templates')).status()).toBe(403);
    await btn(p, 'Submit survey').focus();
    await p.keyboard.press('Enter');
    await expect(p.getByRole('alert').filter({ hasText: 'Check these entries' })).toBeVisible();
    await p.getByLabel('Tree or work item (required)').fill('T1 Lime canopy reduction');
    await p
      .getByLabel('Description and proposed work')
      .fill('Reduce the lower canopy above the pedestrian path.');
    await p.getByLabel('Estimated cost (£)').fill('190');
    await p.getByLabel('Timescale and billable resources').fill('PRIVATE COST EVIDENCE');
    for (const [i, t] of [
      'T2 Hedge clearance',
      'T3 Stump survey',
      'T4 Remove arisings',
    ].entries()) {
      await btn(p, 'Add entry').click();
      await p
        .getByLabel('Tree or work item (required)')
        .nth(i + 1)
        .fill(t);
    }
    const picture = await sharp({
      create: { width: 600, height: 400, channels: 3, background: '#4c8262' },
    }).png().toBuffer();
    await p
      .getByLabel('Item photographs', { exact: true })
      .first()
      .setInputFiles({ name: 'test-canopy.png', mimeType: 'image/png', buffer: picture });
    await p.getByLabel('Photo 1 caption').fill('Synthetic canopy evidence');
    await btn(p, 'View photo 1').first().click();
    const viewer = p.getByRole('dialog').filter({ has: p.getByLabel('Markup tool') });
    await expect(viewer).toBeVisible();
    await viewer.getByLabel('Markup tool').selectOption({ label: 'Pen' });
    const photoCanvas = viewer.locator('canvas:visible').first();
    await expect(photoCanvas).toBeVisible();
    const area = (await photoCanvas.boundingBox())!;
    await p.mouse.move(area.x + area.width * 0.2, area.y + area.height * 0.4);
    await p.mouse.down();
    await p.mouse.move(area.x + area.width * 0.7, area.y + area.height * 0.6, { steps: 15 });
    await p.mouse.up();
    await viewer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(viewer.getByText('Saved to Workbook.', { exact: true })).toBeVisible();
    await p.screenshot({ path: join(outputDir, '02-photo-markup.png'), animations: 'disabled' });
    await viewer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(viewer).toBeHidden();
    await frame(p, '02-site-survey');
    await btn(p, 'Next worksheet').click();
    const select = (l: string, v: string) =>
      p.getByRole('radiogroup', { name: l + ' (required)', exact: true }).getByRole('radio', { name: v, exact: true }).locator('..').click();
    await expect(p.getByLabel('Nearest welfare arrangements (required)')).toBeVisible();
    const hospital = p.getByLabel('Nearest A&E', { exact: true });
    const hasHospital = (await hospital.count()) > 0;
    if (
      opened.template.version === 2 &&
      opened.template.sections.some((s) => s.fields.some((f) => 'id' in f && f.id === 'nearest-ae'))
    )
      expect(hasHospital).toBe(true);
    if (hasHospital) await hospital.fill('Synthetic hospital');
    await p.getByLabel('Nearest welfare arrangements (required)').fill('Synthetic welfare cabin');
    await select('Can vehicles directly access every work item?', 'No');
    await p.getByLabel('Nearest suitable vehicle access').fill('Pedestrian gate');
    await p.getByLabel('Arrangements for arisings (required)').fill('Chip on site');
    await select('Is work at height required?', 'No');
    await select('Are there obvious site risks?', 'Yes');
    await select('Is the site within a conservation area?', 'Check required');
    await select('Are there tree preservation orders on site?', 'Check required');
    await select('Do felling licence obligations apply?', 'No');
    await select('Are there signs of wildlife from ground level?', 'No');
    await select('Likelihood of disturbing wildlife (1 high, 5 low)', '5');
    await select('Will an ecologist be required?', 'No');
    await select('Will a wildlife assessment be required on the day?', 'Yes');
    await p.getByLabel('Survey worksheet', { exact: true }).selectOption('risks');
    await p.getByLabel('Identified risk (required)').fill('Footpath access');
    await p.getByLabel('Control measures (required)').fill('Use barriers');
    await p.getByLabel('Survey worksheet', { exact: true }).selectOption('equipment');
    for (const n of ['Ground saws', 'Barriers', 'First aid kit'])
      await p.getByRole('checkbox', { name: n, exact: true }).check();
    await select('Is hired-in plant required?', 'Yes');
    await p
      .getByLabel('Hire requirements and duration (required)')
      .fill('Tracked platform for one morning');
    const save = p.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/workbooks' && r.request().method() === 'POST'
    );
    await btn(p, 'Save to workbook').click();
    const saved = await save;
    if (!saved.ok())
      throw new Error('Survey draft ' + saved.status() + ': ' + (await saved.text()).slice(0, 230));
    await expect(p.getByText('Saved to FFTS.', { exact: true })).toBeVisible();
    await p.goto(entry, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const advancing = p.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/workbooks' && r.request().method() === 'POST'
    );
    await btn(p, 'Submit survey').click();
    const step = await advancing;
    if (!step.ok())
      throw new Error('Survey advance ' + step.status() + ': ' + (await step.text()).slice(0, 220));
    const handover = p.getByRole('heading', { name: 'Site survey submitted' });
    await expect(handover).toBeVisible({ timeout: 30000 });
    await expect(handover).toBeFocused();
    await expect(btn(p, 'Submit assessment')).toHaveCount(0);
    await p.reload({ waitUntil: 'domcontentloaded' });
    await expect(handover).toBeVisible();
    await expect(btn(p, 'Open day-of-work assessment')).toHaveCount(0);
    await frame(p, '02b-survey-submitted');
    await btn(p, 'Review for quote').click();
    await expect(p.getByLabel('Description', { exact: true }).first()).toHaveValue(/T1 Lime/);
    const visitDay = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    await p.getByLabel('Book first visit on (optional)').fill(visitDay);
    const posted = p.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/quotes' && r.request().method() === 'POST'
    );
    await btn(p, 'Create draft quote').click();
    const qr = await posted;
    if (!qr.ok())
      throw new Error('Quote creation ' + qr.status() + ': ' + (await qr.text()).slice(0, 400));
    await btn(p, 'Assign visit pack').click();
    await p
      .getByRole('combobox', { name: /Visit lead/ })
      .selectOption(getTestUser('employee').userId!);
    await btn(p, 'Assign pack').click();
    await expect
      .poll(async () => (await runList(c)).some((r) => r.id === opened.id), {
        timeout: 45000,
        message: 'Assigned visit is visible to crew',
      })
      .toBe(true);
    // A pack assignment does not staff the booking. Only staff this run's newly created pilot visit.
    const booked = await db.query<{ id: string }>(
      `INSERT INTO schedule_employee_assignments(job_id,visit_id,work_date,profile_id,assigned_by)
       SELECT v.job_id, v.id, $2::date, r.assigned_to, r.owner_id
       FROM workbooks_pilot.runs r JOIN schedule_visits v ON r.visit_id = v.id
       WHERE r.id = $1 AND r.assigned_to = $3 AND r.owner_id = $4 AND r.body->>'title' = $5
         AND r.site_id = 'ede60000-0000-4000-8000-000000000002'
       ON CONFLICT DO NOTHING RETURNING id`,
      [opened.id, visitDay, getTestUser('employee').userId, getTestUser('admin').userId, title]
    );
    assignmentId = booked.rows[0]?.id;
    await c.goto(entry, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await expect(btn(c, 'Open day-of-work assessment')).toBeVisible({ timeout: 30000 });
    await expect(btn(c, 'Submit assessment')).toHaveCount(0);
    await btn(c, 'Open day-of-work assessment').tap();
    await expect(btn(c, 'Submit assessment')).toBeVisible({ timeout: 30000 });
    await frame(c, '03-day-assessment');
    const crewRecord = (await runList(c)).find((r) => r.id === opened.id)!;
    expect(crewRecord.quoteId).toBe('');
    expect(JSON.stringify(crewRecord)).not.toContain('PRIVATE COST EVIDENCE');
    expect(
      crewRecord.template.sections
        .flatMap((s) => s.fields)
        .some((f) => f.type === 'cost' || f.audience === 'internal')
    ).toBe(false);
    const stale = await c.request.post('/api/workbooks', {
      data: { action: 'save', id: opened.id, revision: opened.revision, patch: {} },
    });
    expect(stale.status()).toBe(409);
    await btn(c, 'Submit assessment').tap();
    await expect(
      c.getByRole('alert').filter({ hasText: 'Describe the current site conditions' })
    ).toBeVisible();
    await c
      .getByLabel('Current site conditions (required)')
      .fill('Conditions checked at site entry');
    await c
      .getByRole('radiogroup', { name: 'Have risks or conditions changed since the survey? (required)' })
      .getByRole('radio', { name: 'Yes', exact: true }).locator('..').click();
    await c.getByLabel('Changed risks (required)').fill('Delivery traffic');
    await c.getByLabel('Control measures (required)').fill('Station banksman');
    await c
      .getByRole('radiogroup', { name: 'Wildlife assessment result (required)' })
      .getByRole('radio', { name: 'No new concerns observed', exact: true }).locator('..').click();
    await c
      .getByLabel('Wildlife observations and controls (required)')
      .fill('Ground-level signs checked this morning.');
    const daily = (name: string) => c.getByRole(
      ['Estimated weight (kg)', 'Number of operators besides the visit lead'].includes(name) ? 'spinbutton' : 'textbox',
      { name: name + ' (required)', exact: true },
    );
    const answer = (name: string, value: string) => c.getByRole('radiogroup', { name: name + ' (required)', exact: true }).getByRole('radio', { name: value, exact: true }).locator('..').click();
    await expect(daily('Vehicle access today')).toHaveValue('Pedestrian gate');
    await expect(daily('Nearest A&E today')).toHaveValue(hasHospital ? 'Synthetic hospital' : '');
    if (!hasHospital) await daily('Nearest A&E today').fill('Synthetic hospital');
    await expect(daily('Welfare arrangements today')).toHaveValue('Synthetic welfare cabin');
    await daily('Vehicle access today').fill('North gate today');
    await c.getByLabel(/I have checked access/).check();
    await daily('First aiders on site').fill('Pilot lead');
    await answer('Will emergency vehicles meet you at the work site?', 'Yes');
    await answer('Is there a phone signal on site?', 'Yes');
    await answer('Working at height today?', 'No');
    await daily('Applicable generic risk assessments').fill('Site access');
    await daily('Applicable COSHH assessments or none').fill('None');
    await btn(c, 'Add risk').click();
    await daily('Risk description 1').fill('Delivery vehicles');
    await daily('Control measures 1').fill('Separate the pedestrian route');
    await btn(c, 'Add another risk').click();
    await daily('Risk description 2').fill('Loose gravel');
    await daily('Control measures 2').fill('Use level access');
    await answer('Is it safe to proceed?', 'Yes');
    await answer('Rigging today?', 'Yes');
    await expect(daily('Estimated weight (kg)')).toBeVisible();
    await answer('Rigging today?', 'No');
    await expect(daily('Estimated weight (kg)')).toHaveCount(0);
    await answer('Dangerous or uneven terrain?', 'No');
    await answer('Working near water?', 'Yes');
    await daily('Designated water rescuer').fill('Pilot operator');
    await daily('Water rescue plan').fill('Synthetic site rescue plan');
    for (const item of [
      'PPE',
      'Chainsaw',
      'Climbing equipment',
      'MEWP',
      'Chipper',
      'Hedge trimmer',
      'Ladders',
    ])
      await answer(item + ' – checked and fit for use?', item === 'PPE' ? 'Yes' : 'Not in use');
    await daily('Number of operators besides the visit lead').fill('1');
    await daily('Operator 1 name').fill('Pilot operator');
    await c.getByLabel(/I understand today/).check();
    for (const [mode, width, height] of [
      ['desktop', 1440, 940],
      ['phone', 390, 844],
    ] as const) {
      await c.setViewportSize({ width, height });
      const group = c.getByRole('group', { name: 'Terrain and water', exact: true });
      await expect(group).toBeVisible();
      await group.screenshot({ path: join(outputDir, '03-terrain-' + mode + '.png') });
      expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await daily('Visit lead').fill('Pilot lead');
    await c.getByLabel(/I have reviewed today/).check();
    for (const signer of ['Operator 1', 'Visit lead']) {
      const signatureField = c.getByRole('group', { name: signer + ' signature (required)' });
      await signatureField.getByRole('button', { name: 'Capture signature' }).tap();
      const canvas = signatureField.locator('canvas');
      await canvas.scrollIntoViewIfNeeded();
      const bounds = (await canvas.boundingBox())!;
      await c.mouse.move(bounds.x + 20, bounds.y + 30);
      await c.mouse.down();
      await c.mouse.move(bounds.x + 95, bounds.y + 60, { steps: 5 });
      await c.mouse.up();
      await signatureField.getByRole('button', { name: 'Save Signature' }).tap();
    }
    const submitted = c.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/workbooks' &&
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'advance' &&
      response.request().postDataJSON()?.id === opened.id);
    await btn(c, 'Submit assessment').tap();
    const assessmentResponse = await submitted;
    expect(assessmentResponse.status(), await assessmentResponse.text()).toBe(200);
    expect((await assessmentResponse.json()).run).toMatchObject({ id: opened.id, stage: 'job-sheet' });
    const afterAssessment = await c.request.get('/api/workbooks');
    expect(afterAssessment.status()).toBe(200);
    expect((await afterAssessment.json()).runs.find((run: { id: string }) => run.id === opened.id))
      .toMatchObject({ stage: 'job-sheet' });
    await expect(btn(c, 'Issue job sheet')).toBeVisible({ timeout: 30000 });
    await frame(c, '04-job-sheet');
    for (let i = 1; i <= 4; i++)
      await c
        .getByRole('radiogroup', { name: 'Result for item ' + i + ' (required)', exact: true })
        .getByRole('radio', { name: i === 4 ? 'Further work required' : 'Completed', exact: true }).locator('..').click();
    await expect(c.getByRole('radiogroup', { name: 'Job result (required)', exact: true }).locator('input:checked')).toHaveCount(0);
    await answer('Job result', 'Partially complete');
    await c.getByLabel('Actual time on site (minutes) (required)').fill('165');
    await c
      .getByLabel('Reason or outstanding work (required)')
      .fill('Return to clear retained arisings.');
    await c.getByLabel('Crew lead (required)').fill('Pilot lead');
    await answer('Sign-off status', 'Unavailable');
    await btn(c, 'Issue job sheet').tap();
    await expect(c.getByText('Read only', { exact: true })).toBeVisible({ timeout: 30000 });
    await p.goto(entry, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await expect(btn(p, 'View job sheet and reports')).toBeVisible();
    const details = await (await p.request.get('/api/workbooks')).json();
    const final = details.runs.find((r: { id: string }) => r.id === opened.id);
    expect(final).toMatchObject({
      stage: 'complete',
      outcome: 'Partially complete',
      visitDate: visitDay,
      assignedTo: getTestUser('employee').userId,
    });
    expect(final.answers._assessment[0]).toMatchObject({
      hazard1: 'Delivery vehicles', control1: 'Separate the pedestrian route',
      hazard2: 'Loose gravel', control2: 'Use level access',
    });
    expect(final.quoteId).toBeTruthy();
    expect(final.visitId).toBeTruthy();
    expect(
      details.events.filter((e: { runId: string }) => e.runId === opened.id).length
    ).toBeGreaterThan(0);
    expect(
      details.events.filter(
        (e: { runId: string; key: string }) =>
          e.runId === opened.id && /:(revisit|report):/.test(e.key)
      )
    ).toEqual([]);
    const override = {
      action: 'job-result-override',
      id: opened.id,
      revision: final.revision,
      result: 'Job complete - ready to invoice',
      reason: 'Office reviewed the daily result',
    };
    expect((await c.request.post('/api/workbooks', { data: override })).status()).toBe(403);
    await p.getByText('Admin job result and reminder', { exact: true }).click();
    await p.getByLabel('Override job result').selectOption(override.result);
    await p.getByLabel('Reason for override').fill(override.reason);
    const overrideResponse = p.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/workbooks' && r.request().method() === 'POST'
    );
    await btn(p, 'Save override').click();
    expect((await overrideResponse).status()).toBe(200);
    const quoteResult = await p.request.get('/api/quotes/' + final.quoteId, {timeout: 45000});
    expect(quoteResult.status()).toBe(200);
    expect((await quoteResult.json()).quote).toMatchObject({
      workbook_job_result: { result: 'Job complete - ready to invoice', date: visitDay },
      invoice_requests: [],
    });
    const reminder = {
      action: 'job-result-reminder',
      id: opened.id,
      revision: final.revision + 1,
      days: 3,
    };
    expect((await c.request.post('/api/workbooks', { data: reminder })).status()).toBe(403);
    expect((await p.request.post('/api/workbooks', { data: reminder })).status()).toBe(200);
    const withReminder = await (await p.request.get('/api/workbooks')).json();
    expect(withReminder.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: opened.id,
          title: 'Review job result',
          recipient: 'Administrator',
        }),
      ])
    );
    await p.reload({ waitUntil: 'domcontentloaded' });
    await btn(p, 'View job sheet and reports').click();
    await p.getByRole('combobox', { name: /^Workbook/ }).selectOption(opened.id);
    await p.getByRole('combobox', { name: /Document audience/ }).selectOption('customer');
    const preview = p.getByRole('article', { name: 'Document preview' });
    await expect(preview).toContainText('T1 Lime canopy reduction');
    await expect(preview).not.toContainText('PRIVATE COST EVIDENCE');
    const issue = p.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/workbooks/issue' && r.request().method() === 'POST',
      { timeout: 60000 }
    );
    await btn(p, 'Attach to quote').click();
    const attachment = await issue;
    if (!attachment.ok())
      throw new Error(
        'Quote attachment ' + attachment.status() + ': ' + (await attachment.text()).slice(0, 250)
      );
    await btn(p, 'Follow-ups').click();
    await expect(p.getByRole('heading', { name: 'Follow-ups' })).toBeVisible();
    await frame(p, '06-follow-ups');
    return { id: opened.id, title, quoteRef: final.quoteRef, visitDate: visitDay };
  } finally {
    try {
      if (assignmentId) await db.query('DELETE FROM schedule_employee_assignments WHERE id=$1 AND profile_id=$2',
        [assignmentId, getTestUser('employee').userId]);
    } finally {
      await Promise.all([db.end(), admin.close(), crew.close()]);
    }
  }
}
