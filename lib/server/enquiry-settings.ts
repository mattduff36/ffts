import 'server-only';
import { policySchema, type Estimate, type Policy } from '@/lib/enquiry-settings';
import type { FinanceDb } from './job-finance-db';
import { PilotError, type Actor } from './workbooks-access';
import { published } from './enquiries-surveys';
import { stale, type RecordRow } from './enquiries-access';
import { active } from '@/lib/enquiries';

export async function policy(db: FinanceDb, lock = false): Promise<Policy> {
  // Serialise privilege and policy changes with writes that use them, including the first setup.
  if (lock) await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('enquiries.settings',0))");
  const row = (await db.query('SELECT revision,types,estimators FROM enquiries.settings_history ORDER BY revision DESC LIMIT 1')).rows[0];
  return row ? policySchema.parse(row) : { revision: 0, types: [], estimators: [] };
}

export async function savePolicy(db: FinanceDb, actor: Actor, input: unknown) {
  if (!actor.admin) throw new PilotError('Administrator access required.', 403);
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) throw new PilotError('Choose unique type names, valid workbooks and eligible people.');
  const { revision, types, estimators } = parsed.data;
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('enquiries.settings',0))");
  if ((await policy(db)).revision !== revision) throw stale();
  const available = new Set((await published(db)).map(t => t.id));
  if (types.some(t => t.required.some(id => !available.has(id))))
    throw new PilotError('Choose currently published workbooks.');
  const employees = await db.query(`SELECT id FROM public.profiles WHERE id=ANY($1::uuid[])
    AND is_placeholder=false AND role_id IS NOT NULL AND full_name NOT ILIKE '%(Deleted User)%'`, [estimators]);
  if (employees.rowCount !== estimators.length) throw new PilotError('Choose eligible employees.');
  await db.query('INSERT INTO enquiries.settings_history (revision,types,estimators,actor) VALUES ($1,$2,$3,$4)',
    [revision + 1, JSON.stringify(types), estimators, actor.id]);
  return { ...parsed.data, revision: revision + 1 };
}

export async function checkType(db: FinanceDb, name: string | undefined, required: string[], prior?: RecordRow) {
  if (prior) {
    if ((prior.intake.typeName || '') !== (name || '')) throw new PilotError('Keep the original enquiry type.');
    if (!name) return [];
    const fixed = prior.intake.typeRequired ?? [];
    if (fixed.some(id => !required.includes(id))) throw new PilotError('Keep the required workbooks for this enquiry.');
    return fixed;
  }
  const { types } = await policy(db, true);
  if (!name && !types.length) return [];
  const rule = types.find(t => t.name === name);
  if (!rule || rule.required.some(id => !required.includes(id)))
    throw new PilotError('Check the enquiry type and required workbooks. Reload if settings changed.', 409);
  return rule.required;
}

export async function estimateAccess(db: FinanceDb, actor: Actor, quoteAccess: boolean, lock = false) {
  if (actor.manager) return quoteAccess;
  return (await policy(db, lock)).estimators.includes(actor.id);
}

export async function latestEstimate(db: FinanceDb, id: string) {
  return (await db.query<Estimate>(`SELECT amount_pence::int AS amount, crew, site_minutes AS site,
    travel_minutes AS travel, extra_plant AS plant FROM enquiries.estimates
    WHERE enquiry_id=$1 ORDER BY sequence DESC LIMIT 1`, [id])).rows[0] ?? null;
}

export async function recordEstimate(db: FinanceDb, actor: Actor, row: RecordRow, value: Estimate, quoteAccess: boolean) {
  if (!active(row.status) || (!actor.manager && !row.people.includes(actor.id)) ||
      !(await estimateAccess(db, actor, quoteAccess, true))) throw new PilotError('Estimate access required.', 403);
  await db.query(`INSERT INTO enquiries.estimates
    (enquiry_id, actor, amount_pence, crew, site_minutes, travel_minutes, extra_plant)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [row.id, actor.id, value.amount, value.crew, value.site, value.travel, value.plant]);
}
