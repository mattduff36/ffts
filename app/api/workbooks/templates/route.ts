import { NextResponse } from 'next/server';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import {
  pilotActor,
  managerOnly,
  localMutation,
  PilotError,
  pilotFailure,
} from '@/lib/server/workbooks-access';
import { joeTemplate, validateTemplate, type WorkbookTemplate } from '@/lib/workbooks/template';
import { validDesignerDraft } from '@/lib/workbooks/designer-draft';
import { advanceDesignerDraft, checkDesignerDraft, lockDesignerDraft } from '@/lib/server/workbooks-designer-drafts';
export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    const actor = await pilotActor();
    managerOnly(actor);
    const templates = await withFinanceDb(async (db) => {
      // Only advance the built-in starter. Preserve retired, edited and in-progress versions.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [joeTemplate.id]);
      await db.query(
        `INSERT INTO workbooks_pilot.templates(id,version,body)
         SELECT $1,$2,$3
         WHERE NOT EXISTS (
           SELECT 1 FROM workbooks_pilot.templates
           WHERE id=$1 AND (retired OR actor IS NOT NULL OR version >= $2)
         ) AND NOT EXISTS (
           SELECT 1 FROM workbooks_pilot.drafts WHERE template_id=$1
         ) ON CONFLICT DO NOTHING`,
        [joeTemplate.id, joeTemplate.version, joeTemplate]
      );
      return (
        await db.query(
          "SELECT body FROM (SELECT DISTINCT ON (id) * FROM workbooks_pilot.templates ORDER BY id,version DESC) t WHERE NOT retired ORDER BY body->>'name'"
        )
      ).rows.map((r) => r.body as WorkbookTemplate);
    });
    const recovery = await withFinanceDb(async (db) => {
      const state = await lockDesignerDraft(db, actor.id);
      const draft = (await db.query('SELECT body FROM workbooks_pilot.drafts WHERE actor=$1', [actor.id])).rows[0]?.body ?? null;
      return { draft, draftVersion: state.version, draftCursor: state.cursor };
    });
    return NextResponse.json({ templates, ...recovery, userId: actor.id }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    return pilotFailure(e);
  }
}
export async function POST(request: Request) {
  try {
    localMutation(request);
    const actor = await pilotActor();
    managerOnly(actor);
    const raw = await request.text();
    if (raw.length > 4_000_000) throw new PilotError('The template draft is too large.', 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { throw new PilotError('Invalid workbook request.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PilotError('Invalid workbook request.');
    const draftVersion = await withFinanceDb(async (db) => {
      const version = await checkDesignerDraft(db, actor.id, body.draftVersion);
      const template = body.template as WorkbookTemplate;
      if (body.discardDraft) {
        await db.query('DELETE FROM workbooks_pilot.drafts WHERE actor=$1', [actor.id]);
        return advanceDesignerDraft(db, actor.id, version);
      }
      if (body.draft) {
        if (!validDesignerDraft(body.draft)) throw new PilotError('Invalid Designer draft structure.');
        await db.query(
          'INSERT INTO workbooks_pilot.drafts(actor,template_id,body) VALUES($1,$2,$3) ON CONFLICT(actor) DO UPDATE SET template_id=excluded.template_id,body=excluded.body',
          [actor.id, body.draft.id, body.draft]
        );
        return advanceDesignerDraft(db, actor.id, version, body.cursor);
      }
      const id = body.retire ?? template?.id;
      if (typeof id !== 'string') throw new PilotError('Choose a workbook.');
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
      const latest = (
        await db.query(
          'SELECT version,retired FROM workbooks_pilot.templates WHERE id=$1 ORDER BY version DESC LIMIT 1',
          [id]
        )
      ).rows[0];
      if (body.retire) {
        if (!latest || latest.version !== body.version)
          throw new PilotError('The template changed. Reload the library.', 409);
        await db.query(
          'UPDATE workbooks_pilot.templates SET retired=true WHERE id=$1 AND version=$2',
          [id, latest.version]
        );
      } else {
        const errors = validateTemplate(template);
        if (errors.length) throw new PilotError(errors.join(' '));
        if (latest?.retired || template.version !== (latest?.version ?? 0) + 1)
          throw new PilotError('The template version changed. Reload the library.', 409);
        await db.query(
          'INSERT INTO workbooks_pilot.templates(id,version,body,actor) VALUES($1,$2,$3,$4)',
          [id, template.version, template, actor.id]
        );
      }
      await db.query(
        "DELETE FROM workbooks_pilot.drafts WHERE actor=$1 AND template_id=$2 AND (body->>'version')::int <= $3",
        [actor.id, id, body.version ?? template?.version]
      );
      return advanceDesignerDraft(db, actor.id, version);
    });
    return NextResponse.json({ ok: true, draftVersion }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    return pilotFailure(e);
  }
}
