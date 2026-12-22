import 'server-only';
import { randomUUID } from 'node:crypto';
import { active, missingSurveys, type Change, type Survey } from '@/lib/enquiries';
import { joeTemplate, type WorkbookTemplate } from '@/lib/workbooks/template';
import { prepareWorkbookPatch } from '@/lib/workbooks/validation';
import type { WorkbookRun } from '@/lib/workbooks/model';
import type { FinanceDb } from './job-finance-db';
import { PilotError, type Actor } from './workbooks-access';
import { forCrew } from './workbooks-store';
import { showCurrentPhotos } from './workbook-photos';
import { stale, unavailable, type RecordRow } from './enquiries-access';

export async function published(db: FinanceDb) {
  const { rows } = await db.query<{ body: WorkbookTemplate; retired: boolean }>(
    'SELECT DISTINCT ON (id) body,retired FROM workbooks_pilot.templates ORDER BY id,version DESC');
  if (!rows.some(r => r.body.id === joeTemplate.id)) rows.push({ body: joeTemplate, retired: false });
  return rows.filter(r => !r.retired).map(r => r.body);
}
export async function surveyCards(db: FinanceDb, id: string) {
  return (await db.query<Survey>(`SELECT id,template_id AS template,body#>>'{template,name}' AS name,
    (body#>>'{template,version}')::int AS version,submitted_at IS NOT NULL AS submitted
    FROM enquiries.surveys WHERE enquiry_id=$1 ORDER BY name`, [id])).rows;
}
export async function checkCompletion(db: FinanceDb, row: RecordRow) {
  if (missingSurveys(row.required, await surveyCards(db, row.id)).length)
    throw new PilotError('Submit every required survey before completing this enquiry.', 409);
}
export async function openSurvey(db: FinanceDb, row: RecordRow, templateId: string) {
  const prior = (await db.query<{ id: string }>(
    'SELECT id FROM enquiries.surveys WHERE enquiry_id=$1 AND template_id=$2', [row.id, templateId])).rows[0];
  if (prior) return prior.id;
  const template = structuredClone((await published(db)).find(t => t.id === templateId));
  if (!template) throw new PilotError('Choose a published survey.');
  // Snapshot the extra field estimates only for newly opened enquiry runs.
  if (template.id === joeTemplate.id) {
    const items = template.sections.find(section => section.id === 'work-items');
    for (const [id, label] of [['enquiry-crew','Estimated crew size'], ['enquiry-hours','Estimated hours on site']]) {
      if (items && !items.fields.some(field => field.id === id))
        items.fields.push({ id, label, type: 'number', audience: 'crew' });
    }
  }
  const now = new Date().toISOString();
  const run: WorkbookRun = {
    id: randomUUID(), title: `${row.reference} · ${template.name}`, site: row.site, customer: row.customer,
    customerId: row.customer_id, siteId: row.site_id, contact: row.intake.contact, address: row.address,
    stage: 'survey', template, answers: {}, visitDate: '', outcome: '', quoteId: '', quoteRef: '',
    visitId: '', assignedTo: '', revision: 1, createdAt: now, updatedAt: now,
  };
  await db.query('INSERT INTO enquiries.surveys(id,enquiry_id,template_id,body) VALUES($1,$2,$3,$4)',
    [run.id, row.id, templateId, run]);
  return run.id;
}
async function load(db: FinanceDb, row: RecordRow, id: string) {
  const survey = (await db.query<{ body: WorkbookRun; submitted_at: Date | null }>(
    'SELECT body,submitted_at FROM enquiries.surveys WHERE id=$1 AND enquiry_id=$2', [id, row.id])).rows[0];
  if (!survey) throw unavailable();
  return survey;
}
export async function readSurvey(db: FinanceDb, actor: Actor, row: RecordRow, id: string) {
  const { body, submitted_at } = await load(db, row, id);
  if (!actor.manager && row.status === 'Complete' && !submitted_at) throw unavailable();
  const run = actor.manager ? body : forCrew(body);
  await showCurrentPhotos(db, [run], true);
  return { run, readOnly: Boolean(submitted_at) || !active(row.status) };
}
export async function saveSurvey(db: FinanceDb, actor: Actor, row: RecordRow, input: Extract<Change, { action: 'survey' }>) {
  const { body, submitted_at } = await load(db, row, input.run);
  if (submitted_at || body.revision !== input.revision) throw stale();
  const visible = actor.manager ? body : forCrew(body);
  const result = prepareWorkbookPatch(visible, { answers: input.answers }, input.submit);
  if (result.errors.length) throw new PilotError(result.errors.join(' '), 400, result.issues);
  if (!actor.manager) {
    // Never accept internal/cost answers from the field or overwrite office-only answers.
    for (const section of body.template.sections) {
      const hidden = section.fields.filter(f => !f.audience || f.audience === 'internal' || f.type === 'cost');
      if (!hidden.length || hidden.length === section.fields.length) continue;
      for (const old of body.answers[section.id] ?? []) {
        const next = result.patch.answers?.[section.id]?.find(r => !section.repeatable || r._rowId === old._rowId);
        for (const field of hidden) if (field.id in old) {
          if (!next) throw new PilotError('Ask the office to review this item before removing it.', 409);
          next[field.id] = old[field.id];
        }
      }
    }
    const full = prepareWorkbookPatch(body, { answers: { ...body.answers, ...result.patch.answers } }, input.submit);
    if (full.errors.length) throw new PilotError('Office answers are required. Save and ask the office to submit.', 409);
    result.patch = full.patch;
  }
  const run = { ...body, ...result.patch, revision: body.revision + 1, updatedAt: new Date().toISOString() };
  await db.query(`UPDATE enquiries.surveys SET body=$2,submitted_by=$3,
    submitted_at=CASE WHEN $3::uuid IS NOT NULL THEN now() END WHERE id=$1`,
    [run.id, run, input.submit ? actor.id : null]);
  await db.query("UPDATE enquiries.records SET status='In progress' WHERE id=$1", [row.id]);
}
