import 'server-only';
import { showCurrentPhotos } from './workbook-photos';
import type { FinanceDb } from './job-finance-db';
import { managerOnly, PilotError, type Actor } from './workbooks-access';
import { archiveWorkbookReport } from './workbooks-report';
import {
  applicableActions,
  defaultSettings,
  evaluateRules,
  settingsSchema,
} from '@/lib/workbooks/outputs';
import type { WorkbookRun, SiteChoice, PilotEvent } from '@/lib/workbooks/model';
import { completionItems, prepareWorkbookPatch } from '@/lib/workbooks/validation';
import { calculateQuoteTotals } from '@/lib/utils/quote-workflow';
import { activeAnswers, joeTemplate } from '@/lib/workbooks/template';
import { isJobResult, incompleteJob } from '@/lib/workbooks/job-results';
import { openSafety, failedSafetyFields } from '@/lib/workbooks/safety';

const sitesSql = `SELECT s.id,s.customer_id,s.site_name,c.company_name AS customer,
  coalesce(nullif(s.primary_contact_name,''),c.contact_name,'') AS contact,
  coalesce(nullif(s.primary_contact_email,''),c.contact_email,'') AS email,
  concat_ws(', ',s.address_line_1,s.address_line_2,s.city,s.postcode) AS address
  FROM workbooks_pilot.sites allowed JOIN public.customer_sites s ON s.id=allowed.site_id
  JOIN public.customers c ON c.id=s.customer_id WHERE s.is_active`;
const visitsSql = `SELECT v.id,j.job_reference AS reference,(v.starts_at AT TIME ZONE 'Europe/London')::date::text AS date,
  q.id AS quote_id,q.customer_id,q.customer_site_id AS site_id,v.status
  FROM public.schedule_visits v JOIN public.schedule_jobs j ON j.id=v.job_id JOIN public.quotes q ON q.id=j.quote_id
  JOIN workbooks_pilot.sites s ON s.site_id=q.customer_site_id
  WHERE v.status <> 'cancelled' AND j.status <> 'cancelled' AND NOT EXISTS(SELECT 1 FROM schedule_visit_backlog b WHERE b.visit_id=v.id)`;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
function identifier(x: unknown) {
  if (typeof x !== 'string' || !uuid.test(x)) throw new PilotError('Choose a valid record.');
  return x;
}
function label(x: unknown) {
  if (typeof x !== 'string' || !x.trim() || x.length > 200)
    throw new PilotError('Enter a title of up to 200 characters.');
  return x.trim();
}

export function forCrew(run: WorkbookRun): WorkbookRun {
  const sections = run.template.sections
    .map((s) => ({
      ...s,
      fields: s.fields.filter((f) => f.audience && f.audience !== 'internal' && f.type !== 'cost'),
    }))
    .filter((s) => s.fields.length);
  const answers: WorkbookRun['answers'] = {};
  for (const section of sections) {
    const keys = new Set(['_rowId', ...section.fields.map((f) => f.id)]);
    answers[section.id] = (run.answers[section.id] || []).map((row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => keys.has(key)))
    );
  }
  let inherited: Record<string, unknown> = {};
  for (const section of run.template.sections) {
    for (const [i, row] of (run.answers[section.id] || []).entries()) {
      const effective = activeAnswers(section.fields, row, inherited);
      if (answers[section.id]?.[i])
        for (const key of Object.keys(answers[section.id][i]))
          if (key !== '_rowId' && !(key in effective)) delete answers[section.id][i][key];
      if (!section.repeatable) inherited = effective;
    }
  }
  for (const key of ['_assessment', '_jobSheet', '_stop', '_safetyFollowup', '_safetyFailed'])
    if (run.answers[key]) answers[key] = run.answers[key];
  if (run.answers._completion) {
    const visible = completionItems({ template: { ...run.template, sections }, answers });
    answers._completion = run.answers._completion.map((entry, i) => ({
      ...entry,
      description:
        visible.find(
          (v) => v.sourceRowId === entry.sourceRowId && v.sourceSection === entry.sourceSection
        )?.description || 'Item ' + (i + 1),
    }));
  }
  return { ...run, quoteId: '', template: { ...run.template, sections }, answers };
}
async function settings(db: FinanceDb) {
  const row = (await db.query('SELECT body,version FROM workbooks_pilot.settings WHERE id'))
    .rows[0];
  return { settings: { ...defaultSettings, ...row?.body }, settingsVersion: row?.version ?? 0 };
}
async function syncActions(db: FinanceDb, run: WorkbookRun) {
  const rules = (await settings(db)).settings;
  const active = evaluateRules(run, rules);
  await db.query(
    "UPDATE workbooks_pilot.events SET status='resolved' WHERE run_id=$1 AND key NOT LIKE 'manual:job-result:%' AND NOT(key=ANY($2::text[]))",
    [run.id, active.map((x) => x.key)]
  );
  for (const event of active) {
    await db.query(
      `INSERT INTO workbooks_pilot.events(run_id,key,title,recipient,due,status) VALUES($1,$2,$3,$4,$5,'open')
      ON CONFLICT(run_id,key) DO UPDATE SET title=excluded.title,recipient=excluded.recipient,due=excluded.due,status=CASE WHEN workbooks_pilot.events.dismissed THEN 'resolved' ELSE 'open' END`,
      [run.id, event.key, event.title, event.recipient, event.due]
    );
  }
}
async function persist(db: FinanceDb, run: WorkbookRun, actor: Actor | null, reason: string) {
  run.updatedAt = new Date().toISOString();
  await db.query(
    'UPDATE workbooks_pilot.runs SET body=$2,assigned_to=$3,revision=$4,quote_id=$5,visit_id=$6 WHERE id=$1',
    [run.id, run, run.assignedTo || null, run.revision, run.quoteId || null, run.visitId || null]
  );
  await db.query(
    'INSERT INTO workbooks_pilot.history(run_id,revision,actor,reason,body) VALUES($1,$2,$3,$4,$5)',
    [run.id, run.revision, actor?.id ?? null, reason, run]
  );
  await syncActions(db, run);
}
async function visitCrew(db: FinanceDb, run: WorkbookRun): Promise<NonNullable<WorkbookRun['visitCrew']>> {
  if (!run.visitId || !run.visitDate) return [];
  return (await db.query<{ id: string; name: string }>(
    `SELECT DISTINCT p.id,coalesce(p.full_name,'Assigned operative') AS name
     FROM schedule_visits v JOIN schedule_employee_assignments a ON
       (a.visit_id=v.id OR (a.visit_id IS NULL AND a.job_id=v.job_id))
       AND a.work_date::text=$2
     JOIN profiles p ON p.id=a.profile_id
     WHERE v.id=$1 ORDER BY p.id`, [run.visitId, run.visitDate]
  )).rows;
}
// Read all requested (visit, work day) pairs in one snapshot, keeping the
// visit-specific and whole-job assignment semantics of visitCrew.
async function visitCrews(db: FinanceDb, runs: WorkbookRun[]) {
  const pairs = runs.filter(r => r.visitId && r.visitDate);
  const grouped = new Map<string, NonNullable<WorkbookRun['visitCrew']>>();
  if (pairs.length) {
    const { rows } = await db.query<{ visit: string; day: string; id: string; name: string }>(
      `SELECT DISTINCT v.id AS visit, requested.day, p.id, coalesce(p.full_name,'Assigned operative') AS name
       FROM unnest($1::uuid[], $2::text[]) AS requested(visit, day)
       JOIN schedule_visits v ON v.id=requested.visit
       JOIN schedule_employee_assignments a ON
         (a.visit_id=v.id OR (a.visit_id IS NULL AND a.job_id=v.job_id))
         AND a.work_date::text=requested.day
       JOIN profiles p ON p.id=a.profile_id
       ORDER BY p.id`,
      [pairs.map(r => r.visitId), pairs.map(r => r.visitDate)]
    );
    for (const { visit, day, id, name } of rows) {
      const key = visit + ':' + day;
      const crew = grouped.get(key) ?? [];
      crew.push({ id, name });
      grouped.set(key, crew);
    }
  }
  return (run: WorkbookRun) => grouped.get(run.visitId + ':' + run.visitDate) ?? [];
}
const crewIds = (crew: NonNullable<WorkbookRun['visitCrew']>) => crew.map((person) => person.id).sort();
function requireFreshAssessment(run: WorkbookRun) {
  delete run.review;
  if (run.stage === 'job-sheet') run.stage = 'assessment';
  delete run.assessmentCrew;
  delete run.visitCrew;
  delete run.answers._assessment;
  delete run.answers._jobSheet;
  delete run.answers._completion;
  delete run.answers._safetyFollowup;
  delete run.answers._safetyFailed;
  delete run.answers._stop;
  run.outcome = '';
}
export async function syncVisits(db: FinanceDb, actor: Actor | null) {
  const changed = await db.query(
    `SELECT r.body,coalesce(v.date,'') AS date FROM workbooks_pilot.runs r
  LEFT JOIN (${visitsSql}) v ON v.id=r.visit_id WHERE r.visit_id IS NOT NULL AND r.body->>'stage' NOT IN ('complete','stopped')
  AND (r.assigned_to=$1 OR r.owner_id=$1 OR $2) AND ((r.body->>'visitDate') IS DISTINCT FROM coalesce(v.date,'') OR r.body ? 'assessmentCrew') ORDER BY r.id FOR UPDATE OF r`,
    [actor?.id ?? null, actor?.admin ?? true]
  );
  const lookupCrew = await visitCrews(db, changed.rows.filter(row => row.body.assessmentCrew).map(row => row.body));
  for (const row of changed.rows) {
    const run = row.body as WorkbookRun;
    const crewChanged = run.assessmentCrew &&
      JSON.stringify([...run.assessmentCrew].sort()) !== JSON.stringify(crewIds(lookupCrew(run)));
    if (run.visitDate === row.date && !crewChanged) continue;
    run.visitDate = row.date;
    run.revision++;
    requireFreshAssessment(run);
    if (!row.date) {
      run.visitId = '';
      run.assignedTo = '';
    }
    await persist(db, run, actor, row.date ? (crewChanged ? 'Visit crew changed; fresh assessment required' : 'Visit rescheduled') : 'Visit removed from board');
  }
}
const readableRuns = `((assigned_to=$1 AND body->>'stage'<>'survey') OR ($2 AND owner_id=$1) OR $3)`;

// List cards carry no worksheet, signature, crew, template, photo or routing data.
// Keep the same visit reconciliation as a normal open. Never speculate this read.
export async function readWorkbookCards(db: FinanceDb, actor: Actor, params: URLSearchParams) {
  await syncVisits(db, actor);
  const page = Math.min(1000000, Math.max(0, Math.floor(Number(params.get('page')) || 0)));
  const size = 40;
  const cards = (await db.query(
    `SELECT id,body->>'title' AS title,body->>'customer' AS customer,body->>'site' AS site,
       body->>'stage' AS stage,body->>'visitDate' AS "visitDate",body->>'visitId' AS "visitId",
       body->>'assignedTo' AS "assignedTo",body->>'quoteRef' AS "quoteRef"
     FROM workbooks_pilot.runs
     WHERE ${readableRuns}
       AND ($4='' OR (($3 OR ($2 AND owner_id=$1)) AND body->>'quoteId'=$4))
       AND ($5='' OR body->>'siteId'=$5)
       AND ($6='' OR strpos(lower(concat_ws(' ',body->>'title',body->>'site',body->>'quoteRef',body->>'customer')),lower($6))>0)
     ORDER BY body->>'updatedAt' DESC,id LIMIT $7 OFFSET $8`,
    [actor.id, actor.manager, actor.admin, params.get('quote') || '', params.get('site') || '',
      params.get('search') || '', size + 1, page * size]
  )).rows;
  return {
    cards: cards.slice(0, size),
    more: cards.length > size,
  };
}

export async function readWorkbookSites(db: FinanceDb, actor: Actor) {
  managerOnly(actor);
  const { rows } = await db.query(
    `SELECT sites.id,sites.customer,sites.site_name FROM (${sitesSql}) sites ORDER BY sites.customer,sites.site_name`
  );
  return { sites: rows };
}

async function readEvents(db: FinanceDb, actor: Actor, runs: Pick<WorkbookRun, 'id' | 'safetyChecks'>[]) {
  const events = (
    await db.query(
      `SELECT e.id,e.run_id AS "runId",e.key,CASE WHEN $2 OR (r.owner_id=$1 AND $3) THEN e.title ELSE split_part(e.title,' · ',1) END AS title,e.recipient,e.due,e.status FROM workbooks_pilot.events e
   JOIN workbooks_pilot.runs r ON r.id=e.run_id WHERE ($2 OR e.key NOT LIKE 'manual:job-result:%') AND ($2 OR (r.owner_id=$1 AND $3) OR (r.assigned_to=$1 AND e.recipient='Visit lead') OR EXISTS(SELECT FROM workbooks_pilot.routing rr WHERE rr.label=e.recipient AND rr.profile_id=$1) OR (e.recipient='Quote manager' AND EXISTS(SELECT FROM quotes q WHERE q.id=r.quote_id AND q.requester_id=$1))) ORDER BY e.due,e.title`,
      [actor.id, actor.admin, actor.manager]
    )
  ).rows as PilotEvent[];
  // Derived actions cannot be dismissed or delivered as notifications.
  for (const run of runs) {
    for (const check of (run.safetyChecks ?? []).filter(check => check.status === 'open')) {
      const key = ['safety', run.id, check.visitId, check.date, check.fieldId].join(':');
      events.push({ id: key, key, runId: run.id, title: check.risk + ' · ' + check.date,
        recipient: 'Crew and office', due: check.date, status: 'open' });
    }
  }
  return events;
}

export async function readWorkbookFollowups(db: FinanceDb, actor: Actor) {
  await syncVisits(db, actor);
  const { rows } = await db.query<Pick<WorkbookRun, 'id' | 'safetyChecks'>>(
    `SELECT id,body->'safetyChecks' AS "safetyChecks" FROM workbooks_pilot.runs WHERE ${readableRuns}`,
    [actor.id, actor.manager, actor.admin]
  );
  return {
    admin: actor.admin,
    events: await readEvents(db, actor, rows),
    routing: actor.admin ? (await db.query('SELECT label,profile_id FROM workbooks_pilot.routing')).rows : [],
    people: actor.admin
      ? (
          await db.query(
            'SELECT id,full_name AS name FROM profiles WHERE role_id IS NOT NULL AND (NOT is_placeholder OR id IN(SELECT profile_id FROM workbooks_pilot.test_people)) AND full_name IS NOT NULL ORDER BY full_name'
          )
        ).rows
      : [],
  };
}

export async function readPilot(db: FinanceDb, actor: Actor, selected?: string | null) {
  const id = selected == null ? null : identifier(selected);
  await syncVisits(db, actor);
  const runs: WorkbookRun[] = (
    await db.query(
      `SELECT body,owner_id FROM workbooks_pilot.runs WHERE ${readableRuns}
       AND ($4::uuid IS NULL OR id=$4) ORDER BY body->>'updatedAt' DESC`,
      [actor.id, actor.manager, actor.admin, id]
    )
  ).rows.map((r) =>
    actor.admin || (actor.manager && r.owner_id === actor.id) ? r.body : forCrew(r.body)
  );
  if (id && !runs.length) throw new PilotError('This workbook is unavailable. Return to field work.', 404);
  await showCurrentPhotos(db, runs);
  const ids = runs.map((r) => r.id);
  const linked = (
    await db.query(
      `SELECT r.id,q.status,q.is_latest_version,q.commercial_status,q.requester_id,d.id AS doc_id,d.title
    FROM workbooks_pilot.runs r JOIN quotes q ON q.id=r.quote_id LEFT JOIN rams_documents d ON d.quote_id=q.id AND d.is_active AND d.document_type_id IN(SELECT id FROM project_document_types WHERE name='RAMS')
    WHERE r.id=ANY($1::uuid[])`,
      [ids]
    )
  ).rows;
  const lookupCrew = await visitCrews(db, runs.filter(r => r.stage === 'assessment' || r.stage === 'job-sheet'));
  for (const run of runs) {
    if (run.stage === 'assessment' || run.stage === 'job-sheet') run.visitCrew = lookupCrew(run);
    const docs = linked.filter((d) => d.id === run.id);
    run.ramsDocs = docs.filter((d) => d.doc_id).map((d) => ({ id: d.doc_id, title: d.title }));
    if (actor.manager && docs[0]) {
      const { status, is_latest_version, commercial_status, requester_id } = docs[0];
      run.quoteState = { status, is_latest_version, commercial_status, requester_id };
    }
  }
  const events = id ? [] : await readEvents(db, actor, runs);
  const issued = actor.manager
    ? (
        await db.query(
          'SELECT key,run_id AS "runId",revision,audience,issued_at FROM workbooks_pilot.issued WHERE run_id=ANY($1::uuid[]) ORDER BY issued_at DESC',
          [ids]
        )
      ).rows
    : [];
  return {
    runs,
    events,
    issued,
    admin: actor.admin,
    routing: !id && actor.manager
      ? (await db.query('SELECT label,profile_id FROM workbooks_pilot.routing')).rows
      : [],
    ...(actor.manager ? await settings(db) : { settings: { ...defaultSettings, hospitals: (await settings(db)).settings.hospitals ?? [] }, settingsVersion: 0 }),
    sites: actor.manager
      ? (await db.query(sitesSql + ' ORDER BY c.company_name,s.site_name')).rows
      : [],
    visits: actor.manager ? (await db.query(visitsSql + ' ORDER BY v.starts_at DESC')).rows : [],
    people: actor.manager
      ? (
          await db.query(
            'SELECT id,full_name AS name FROM profiles WHERE role_id IS NOT NULL AND (NOT is_placeholder OR id IN(SELECT profile_id FROM workbooks_pilot.test_people)) AND full_name IS NOT NULL ORDER BY full_name'
          )
        ).rows
      : [],
  };
}

export async function changePilot(db: FinanceDb, actor: Actor, b: Record<string, unknown>) {
  if (b.action === 'route') {
    if (!actor.admin)
      throw new PilotError('Administrator access required to change office recipients.', 403);
    if (!['Plant coordinator', 'Office'].includes(String(b.label)))
      throw new PilotError('Choose an office role.');
    if (b.profileId) {
      const id = identifier(b.profileId);
      if (
        !(
          await db.query(
            'SELECT id FROM profiles WHERE id=$1 AND role_id IS NOT NULL AND (NOT is_placeholder OR id IN(SELECT profile_id FROM workbooks_pilot.test_people))',
            [id]
          )
        ).rowCount
      )
        throw new PilotError('Choose an active recipient.');
      await db.query(
        'INSERT INTO workbooks_pilot.routing(label,profile_id) VALUES($1,$2) ON CONFLICT(label) DO UPDATE SET profile_id=excluded.profile_id',
        [b.label, id]
      );
    } else await db.query('DELETE FROM workbooks_pilot.routing WHERE label=$1', [b.label]);
    return {};
  }
  if (b.action === 'settings') {
    managerOnly(actor);
    const parsed = settingsSchema.safeParse(b.settings);
    if (!parsed.success) throw new PilotError('Check the rule and report settings.');
    await db.query('SELECT pg_advisory_xact_lock(26061201)');
    if ((await settings(db)).settingsVersion !== b.version)
      throw new PilotError('Settings have changed. Refresh and try again.', 409);
    const enabled = parsed.data.rules.filter((r) => r.enabled).map((r) => r.id);
    await db.query(
      "UPDATE workbooks_pilot.events SET status='resolved' WHERE status='open' AND key NOT LIKE 'manual:job-result:%' AND NOT(split_part(key,':',2)=ANY($1::text[]))",
      [enabled]
    );
    await db.query(
      'INSERT INTO workbooks_pilot.settings(id,body,version) VALUES(true,$1,1) ON CONFLICT(id) DO UPDATE SET body=excluded.body,version=workbooks_pilot.settings.version+1',
      [parsed.data]
    );
    return {};
  }
  if (b.action === 'resolve') {
    const result = await db.query(
      `UPDATE workbooks_pilot.events e SET status='resolved',dismissed=true FROM workbooks_pilot.runs r WHERE e.run_id=r.id AND e.id=$1 AND ($2 OR e.key NOT LIKE 'manual:job-result:%') AND ($2 OR (r.owner_id=$3 AND $4) OR (r.assigned_to=$3 AND e.recipient='Visit lead') OR EXISTS(SELECT FROM workbooks_pilot.routing rr WHERE rr.label=e.recipient AND rr.profile_id=$3) OR (e.recipient='Quote manager' AND EXISTS(SELECT FROM quotes q WHERE q.id=r.quote_id AND q.requester_id=$3))) RETURNING e.id`,
      [identifier(b.id), actor.admin, actor.id, actor.manager]
    );
    if (!result.rowCount) throw new PilotError('Action unavailable.', 404);
    return {};
  }
  if (b.action === 'create') {
    managerOnly(actor);
    const site = (await db.query(sitesSql + ' AND s.id=$1', [identifier(b.siteId)]))
      .rows[0] as SiteChoice;
    if (!site) throw new PilotError('Choose a pilot site.');
    const latest = (
      await db.query(
        'SELECT body,retired FROM workbooks_pilot.templates WHERE id=$1 ORDER BY version DESC LIMIT 1',
        [b.templateId]
      )
    ).rows[0];
    const template = latest?.body ?? (b.templateId === joeTemplate.id ? joeTemplate : null);
    if (!template || latest?.retired) throw new PilotError('Choose a published workbook.');
    const id = identifier(b.id);
    const run: WorkbookRun = {
      id,
      title: label(b.title),
      template,
      site: site.site_name,
      customer: site.customer,
      siteId: site.id,
      customerId: site.customer_id,
      contact: site.contact,
      address: site.address,
      stage: 'survey',
      answers: {},
      visitDate: '',
      outcome: '',
      quoteId: '',
      quoteRef: '',
      visitId: '',
      assignedTo: '',
      revision: 1,
      createdAt: new Date().toISOString(),
      updatedAt: '',
    };
    if (b.quoteId) {
      const q = (
        await db.query(
          "SELECT id,quote_reference FROM quotes WHERE id=$1 AND customer_site_id=$2 AND is_latest_version AND commercial_status='open'",
          [identifier(b.quoteId), site.id]
        )
      ).rows[0];
      if (!q) throw new PilotError('The selected quote is no longer current for this site.');
      run.quoteId = q.id;
      run.quoteRef = q.quote_reference;
    }
    const result = await db.query(
      'INSERT INTO workbooks_pilot.runs(id,owner_id,site_id,body) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
      [id, actor.id, site.id, run]
    );
    if (result.rowCount) await persist(db, run, actor, 'Survey opened');
    return { id };
  }
  await syncVisits(db, actor);
  const row = (
    await db.query(
      'SELECT body,owner_id FROM workbooks_pilot.runs WHERE id=$1 AND ($2 OR assigned_to=$3 OR ($4 AND owner_id=$3)) FOR UPDATE',
      [identifier(b.id), actor.admin, actor.id, actor.manager]
    )
  ).rows[0];
  if (!row) throw new PilotError('Workbook unavailable.', 404);
  if (!actor.admin && actor.id !== row.owner_id && !['save', 'advance', 'stop'].includes(String(b.action)))
    throw new PilotError('Only the workbook owner may manage this visit.', 403);
  const run: WorkbookRun = row.body;
  if (b.revision !== run.revision)
    throw new PilotError('This workbook has changed. Reload it before saving your edits.', 409);
  if (b.action === 'job-result-override' || b.action === 'job-result-reminder') {
    if (!actor.admin) throw new PilotError('Administrator access required.', 403);
    if (!['complete', 'stopped'].includes(run.stage) || !run.visitId)
      throw new PilotError('Choose an issued daily job sheet.');
    if (b.action === 'job-result-override') {
      if (!isJobResult(b.result)) throw new PilotError('Choose a listed job result.');
      const reason = label(b.reason);
      if ((run.stage === 'stopped' || openSafety(run).length ||
          failedSafetyFields(run.answers._assessment?.[0] ?? {}).length) && b.result !== incompleteJob)
        throw new PilotError('Unresolved safety checks cannot be overridden to a completion result.');
      if (run.outcome === b.result) return { id: run.id };
      run.outcome = b.result;
      run.revision++;
      await persist(db, run, actor, 'Job result override: ' + reason);
    } else {
      const days = typeof b.days === 'number' ? b.days : Number.NaN;
      if (!Number.isInteger(days) || days < 1 || days > 365)
        throw new PilotError('Choose a reminder between 1 and 365 days.');
      await db.query(
        `INSERT INTO workbooks_pilot.events(run_id,key,title,recipient,due,status)
         VALUES($1,$2,'Review job result','Administrator',((now() AT TIME ZONE 'Europe/London')::date + $3::integer)::text,'open')
         ON CONFLICT(run_id,key) DO UPDATE SET due=excluded.due,status='open',dismissed=false,message_id=NULL`,
        [run.id, 'manual:job-result:' + actor.id, days]
      );
    }
    return { id: run.id, run: actor.admin || (actor.manager && row.owner_id === actor.id) ? run : forCrew(run) };
  }
  if (b.action === 'follow-on') {
    managerOnly(actor);
    if (run.stage === 'survey' || !run.quoteId || !run.visitId)
      throw new PilotError('Choose a submitted survey with a linked work visit.');
    const requested = identifier(b.visitId);
    if (requested === run.visitId) throw new PilotError('Choose the separate booked return visit.');
    const v = (await db.query(visitsSql + ' AND v.id=$1 AND q.id=$2', [requested, run.quoteId]))
      .rows[0];
    if (!v) throw new PilotError('Return visit unavailable.');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 26061201))', [requested]);
    const found = (
      await db.query(
        'SELECT id,owner_id,assigned_to FROM workbooks_pilot.runs WHERE quote_id=$1 AND visit_id=$2',
        [run.quoteId, requested]
      )
    ).rows[0];
    if (found) {
      if (!actor.admin && found.owner_id !== actor.id && found.assigned_to !== actor.id)
        throw new PilotError('A workbook for this visit already exists.', 409);
      return { id: found.id };
    }
    const next: WorkbookRun = {
      ...run,
      id: crypto.randomUUID(),
      title: run.title,
      priorRunId: run.id,
      stage: 'assessment',
      outcome: '',
      revision: 1,
      visitId: v.id,
      visitDate: v.date,
      assignedTo: '',
      createdAt: new Date().toISOString(),
      answers: Object.fromEntries(Object.entries(run.answers).filter(([k]) => !k.startsWith('_'))),
    };
    delete next.review;
    delete next.safetyChecks;
    delete next.visitCrew;
    delete next.assessmentCrew;
    await db.query(
      'INSERT INTO workbooks_pilot.runs(id,owner_id,site_id,body) VALUES($1,$2,$3,$4)',
      [next.id, actor.id, next.siteId, next]
    );
    await persist(db, next, actor, 'Daily visit pack carried forward from ' + run.title);
    return { id: next.id };
  }
  if (b.action === 'review') {
    managerOnly(actor);
    if (
      run.stage !== 'assessment' ||
      !run.reviewRequired ||
      !run.answers._assessment?.[0]?.conditions
    )
      throw new PilotError('Save the assessment before recording review.');
    run.review = { by: actor.id, at: new Date().toISOString() };
    run.revision++;
    await persist(db, run, actor, 'Assessment reviewed');
    return { id: run.id };
  }
  if (b.action === 'amend') {
    managerOnly(actor);
    if (!['complete', 'stopped'].includes(run.stage))
      throw new PilotError('Only an issued job sheet or stopped visit can be corrected.');
    const reason = label(b.reason);
    if (run.stage === 'stopped') {
      run.stage = 'assessment';
      run.outcome = '';
      delete run.answers._stop;
    } else run.stage = 'job-sheet';
    run.revision++;
    await persist(db, run, actor, 'Correction: ' + reason);
    return { id: run.id };
  }
  if (b.action === 'map') {
    managerOnly(actor);
    const q = (
      await db.query(
        "SELECT * FROM quotes WHERE id=$1 AND customer_site_id=$2 AND is_latest_version AND status='draft' AND commercial_status='open' FOR UPDATE",
        [run.quoteId, run.siteId]
      )
    ).rows[0];
    if (!q || run.quoteMapped)
      throw new PilotError(
        'This mapping requires an editable draft that has not already received these items.'
      );
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 200)
      throw new PilotError('Select the reviewed quote lines.');
    if (q.pricing_mode !== 'itemized')
      throw new PilotError('This quote uses attachment-only pricing.');
    let order =
      Number(
        (
          await db.query(
            'SELECT coalesce(max(sort_order),-1) AS last FROM quote_line_items WHERE quote_id=$1',
            [q.id]
          )
        ).rows[0].last
      ) + 1;
    for (const line of b.lines) {
      if (
        !line ||
        typeof line.description !== 'string' ||
        !line.description.trim() ||
        line.description.length > 4000 ||
        !Number.isFinite(line.unit_rate) ||
        line.unit_rate < 0
      )
        throw new PilotError('Check the description and price of each line.');
      await db.query(
        "INSERT INTO quote_line_items(quote_id,description,quantity,unit,unit_rate,line_total,sort_order) VALUES($1,$2,1,'item',$3,$3,$4)",
        [q.id, line.description, line.unit_rate, order++]
      );
    }
    const all = await db.query<{ quantity: number; unit_rate: number }>(
      'SELECT quantity,unit_rate FROM quote_line_items WHERE quote_id=$1',
      [q.id]
    );
    const totals = calculateQuoteTotals(all.rows);
    await db.query(
      'UPDATE quotes SET total=$2,subtotal=$3,updated_at=now(),updated_by=$4 WHERE id=$1',
      [q.id, totals.total, totals.subtotal, actor.id]
    );
    await db.query(
      "INSERT INTO quote_timeline_events(quote_id,quote_thread_id,quote_reference,event_type,title,description,actor_user_id) VALUES($1,$2,$3,'updated','Survey items added',$4,$5)",
      [q.id, q.quote_thread_id || q.id, q.quote_reference, run.title, actor.id]
    );
    run.quoteMapped = true;
  } else if (b.action === 'assign') {
    managerOnly(actor);
    if (['complete', 'stopped'].includes(run.stage)) throw new PilotError('Open a correction before changing this recorded visit.');
    const visit = (
      await db.query(visitsSql + ' AND v.id=$1 AND q.id=$2 AND q.customer_site_id=$3', [
        identifier(b.visitId),
        run.quoteId || null,
        run.siteId,
      ])
    ).rows[0];
    if (!visit) throw new PilotError('Choose a booked visit for this quote and site.');
    const assigned = identifier(b.assignedTo);
    if (
      !(
        await db.query(
          'SELECT id FROM profiles WHERE id=$1 AND role_id IS NOT NULL AND (NOT is_placeholder OR id IN(SELECT profile_id FROM workbooks_pilot.test_people))',
          [assigned]
        )
      ).rowCount
    )
      throw new PilotError('Choose a crew lead.');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 26061201))', [visit.id]);
    if (run.visitId !== visit.id && (await db.query(
      'SELECT id FROM workbooks_pilot.runs WHERE quote_id=$1 AND visit_id=$2 AND id<>$3',
      [run.quoteId, visit.id, run.id]
    )).rowCount) throw new PilotError('A workbook for this visit already exists.', 409);
    if (run.visitId !== visit.id || run.assignedTo !== assigned) requireFreshAssessment(run);
    run.visitId = visit.id;
    run.visitDate = visit.date;
    run.assignedTo = assigned;
    run.reviewRequired = b.reviewRequired === true;
    delete run.review;
  } else if (b.action === 'quote') {
    managerOnly(actor);
    const quote = (
      await db.query(
        'SELECT q.id,q.quote_reference FROM public.quotes q JOIN public.quote_create_requests rq ON rq.quote_id=q.id WHERE rq.request_id=$1 AND q.customer_site_id=$2 AND q.is_latest_version',
        [run.id, run.siteId]
      )
    ).rows[0];
    if (!quote) throw new PilotError('Create the draft quote before linking it.');
    run.quoteId = quote.id;
    run.quoteRef = quote.quote_reference;
    run.quoteMapped = true;
  } else if (b.action === 'save' || b.action === 'advance' || b.action === 'stop') {
    if (b.privateDraftVersion !== undefined) {
      const ownDraft = (await db.query('SELECT version FROM workbooks_pilot.run_drafts WHERE actor=$1 AND run_id=$2', [actor.id, run.id])).rows[0];
      if (!Number.isSafeInteger(b.privateDraftVersion) || (ownDraft?.version ?? 0) !== b.privateDraftVersion)
        throw new PilotError('Your private draft changed in another tab. Review it before submitting.', 409);
    }
    if (['complete', 'stopped'].includes(run.stage) || (!actor.manager && run.stage === 'survey'))
      throw new PilotError('This stage is read-only.', 403);
    if (!b.patch || typeof b.patch !== 'object' || Array.isArray(b.patch))
      throw new PilotError('Invalid work details.');
    const stopping = b.action === 'stop';
    const advance = b.action === 'advance' || stopping;
    if (advance && run.stage === 'assessment' && actor.id !== run.assignedTo)
      throw new PilotError('Only the assigned visit lead can submit the signed assessment.', 403);
    run.visitCrew = await visitCrew(db, run);
    const prepared = prepareWorkbookPatch(run, b.patch as Partial<WorkbookRun>, advance, stopping, actor.id);
    if (prepared.errors.length) throw new PilotError(prepared.errors.join(' '), 400, prepared.issues);
    if (run.stage === 'job-sheet') {
      const changesResult = prepared.patch.outcome !== run.outcome;
      if ((advance || changesResult) && actor.id !== run.assignedTo &&
        !(actor.admin && !changesResult && run.outcome)) {
        throw new PilotError('Only the assigned visit lead can record the job result.', 403);
      }
    }
    if (run.stage === 'assessment' && run.reviewRequired && !stopping) {
      if (
        JSON.stringify(prepared.patch.answers?._assessment) !==
        JSON.stringify(run.answers._assessment)
      )
        delete run.review;
      if (advance && !run.review)
        throw new PilotError(
          'Save the current assessment and ask a manager to review it before continuing.'
        );
    }
    if (prepared.patch.answers) run.answers = { ...run.answers, ...prepared.patch.answers };
    if (prepared.patch.safetyChecks) run.safetyChecks = prepared.patch.safetyChecks;
    run.answers._safetyFailed = [];
    if (prepared.patch.outcome !== undefined) run.outcome = prepared.patch.outcome;
    if (advance) {
      if (
        (run.stage === 'assessment' || run.stage === 'job-sheet') &&
        (!run.visitId ||
          !(
            await db.query(
              visitsSql +
                " AND v.id=$1 AND (v.starts_at AT TIME ZONE 'Europe/London')::date::text=$2",
              [run.visitId, run.visitDate]
            )
          ).rowCount)
      )
        throw new PilotError('Link a current booked visit before completing this stage.');
      if (run.stage === 'assessment' && !stopping) run.assessmentCrew = crewIds(run.visitCrew ?? []);
      run.stage = stopping ? 'stopped' :
        run.stage === 'survey'
          ? 'assessment'
          : run.stage === 'assessment'
            ? 'job-sheet'
            : 'complete';
      const effects = applicableActions(run, (await settings(db)).settings);
      if (run.stage === 'complete' && effects.has('flag-revisit') && run.quoteId) {
        const s = (
          await db.query(
            'SELECT s.stage,s.revisit_id,r.visit_id FROM quote_scheduling_state s LEFT JOIN quote_revisits r ON r.id=s.revisit_id WHERE s.quote_id=$1',
            [run.quoteId]
          )
        ).rows[0];
        if (
          s &&
          s.stage !== 'Revisit required' &&
          (s.stage !== 'Revisit booked' || s.visit_id === run.visitId)
        )
          await db.query("SELECT public.ffts_change_quote_revisit($1,'flag',$2,$3,NULL,NULL,$4)", [
            run.quoteId,
            s.revisit_id,
            'Further work recorded in ' + run.title,
            actor.id,
          ]);
      }
    }
  } else throw new PilotError('Unknown operation.');
  run.revision++;
  await persist(db, run, actor, String(b.action));
  if (['save', 'advance', 'stop'].includes(String(b.action)) && b.privateDraftVersion !== undefined)
    await db.query('UPDATE workbooks_pilot.run_drafts SET body=NULL,version=version+1,updated_at=now() WHERE actor=$1 AND run_id=$2 AND version=$3',
      [actor.id, run.id, b.privateDraftVersion]);
  if (
    b.action === 'advance' &&
    run.stage === 'complete' &&
    applicableActions(run, (await settings(db)).settings).has('prepare-report')
  )
    await archiveWorkbookReport(db, run, 'internal');
  return { id: run.id, run: actor.admin || (actor.manager && row.owner_id === actor.id) ? run : forCrew(run) };
}
