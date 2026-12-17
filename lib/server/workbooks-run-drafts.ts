import 'server-only';
import type { FinanceDb } from './job-finance-db';
import { PilotError, type Actor } from './workbooks-access';
import { forCrew, syncVisits } from './workbooks-store';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { validDraftCursor, validDraftValue, type WorkbookPrivateDraft } from '@/lib/workbooks/run-draft';

async function accessibleRun(db: FinanceDb, actor: Actor, id: unknown) {
  if (typeof id !== 'string' || !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id))
    throw new PilotError('Choose a valid workbook.');
  await syncVisits(db, actor);
  const row = (await db.query<{ body: WorkbookRun; owner_id: string }>(
    `SELECT body,owner_id FROM workbooks_pilot.runs
     WHERE id=$1 AND ($2 OR assigned_to=$3 OR ($4 AND owner_id=$3)) FOR UPDATE`,
    [id, actor.admin, actor.id, actor.manager]
  )).rows[0];
  if (!row || (!actor.manager && row.body.stage === 'survey'))
    throw new PilotError('Workbook unavailable.', 404);
  return actor.admin || (actor.manager && row.owner_id === actor.id) ? row.body : forCrew(row.body);
}

async function readDraft(db: FinanceDb, actor: Actor, id: unknown) {
  const draft = (await db.query<WorkbookPrivateDraft>(
    `SELECT version,base_revision AS revision,stage,template_version AS "templateVersion",
     body AS value,cursor,updated_at AS "updatedAt" FROM workbooks_pilot.run_drafts
     WHERE actor=$1 AND run_id=$2`, [actor.id, id]
  )).rows[0] ?? null;
  // A former manager must not recover internal survey answers after a role change.
  if (draft?.stage === 'survey' && !actor.manager) return { ...draft, value: null };
  return draft;
}

export async function getRunDraft(db: FinanceDb, actor: Actor, id: unknown) {
  const run = await accessibleRun(db, actor, id);
  const draft = await readDraft(db, actor, id);
  if (draft?.value && draft.stage === 'survey') {
    const answers = Object.fromEntries(run.template.sections.map((section) => {
      const keys = new Set(['_rowId', ...section.fields.map((field) => field.id)]);
      return [section.id, (draft.value!.answers[section.id] ?? []).map((row) =>
        Object.fromEntries(Object.entries(row).filter(([key]) => keys.has(key))))];
    }));
    return { draft: { ...draft, value: { ...draft.value, answers } } };
  }
  return { draft };
}

export async function writeRunDraft(db: FinanceDb, actor: Actor, input: Record<string, unknown>) {
  const run = await accessibleRun(db, actor, input.id);
  if (!Number.isSafeInteger(input.version) || Number(input.version) < 0)
    throw new PilotError('Invalid draft version.');
  const current = await readDraft(db, actor, run.id);
  if ((current?.version ?? 0) !== input.version)
    throw new PilotError('Your private draft changed in another tab. Review the saved draft before continuing.', 409);
  if (input.action !== 'save' && input.action !== 'discard') throw new PilotError('Invalid draft action.');
  if (input.action === 'save') {
    if (['complete', 'stopped'].includes(run.stage)) throw new PilotError('This stage is read-only.', 403);
    if (input.revision !== run.revision || input.stage !== run.stage ||
        input.templateVersion !== run.template.version)
      throw new PilotError('The workbook or visit changed. Your edits are retained; review the latest workbook.', 409);
    if (!validDraftValue(input.value) || !validDraftCursor(input.cursor))
      throw new PilotError('Invalid private draft.');
  }
  const editableSections = run.stage === 'survey' ? run.template.sections.map((section) => section.id) :
    run.stage === 'assessment' ? ['_assessment', '_stop', '_safetyFollowup', '_safetyFailed'] :
      ['_jobSheet', '_completion', '_safetyFollowup', '_safetyFailed'];
  const value = input.action === 'save' && validDraftValue(input.value) ? {
    answers: Object.fromEntries(Object.entries(input.value.answers).filter(([id]) => editableSections.includes(id)).map(([id, rows]) => {
      if (run.stage !== 'survey') return [id, rows];
      const keys = new Set(['_rowId', ...(run.template.sections.find((section) => section.id === id)?.fields.map((field) => field.id) ?? [])]);
      return [id, rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => keys.has(key))))];
    })),
    outcome: input.value.outcome,
  } : null;
  const cursor = input.action === 'save' ? input.cursor : { sectionId: '', scrollTop: 0 };
  await db.query(
    `INSERT INTO workbooks_pilot.run_drafts(actor,run_id,version,base_revision,stage,template_version,body,cursor)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT(actor,run_id) DO UPDATE SET version=excluded.version,base_revision=excluded.base_revision,
     stage=excluded.stage,template_version=excluded.template_version,body=excluded.body,cursor=excluded.cursor,updated_at=now()`,
    [actor.id, run.id, Number(input.version) + 1, run.revision,
      ['complete', 'stopped'].includes(run.stage) ? current?.stage ?? 'job-sheet' : run.stage,
      run.template.version, value, cursor]
  );
  return { draft: await readDraft(db, actor, run.id) };
}
