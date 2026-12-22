import { reviewState } from './enquiry-checks';
import 'server-only';
import { policy, checkType, estimateAccess, latestEstimate, recordEstimate } from './enquiry-settings';
import { createHash } from 'node:crypto';
import { allowedChange, type Card, type Change, type Choice, type Directory, type QueueFilter, type QuoteLink } from '@/lib/enquiries';
import type { FinanceDb } from './job-finance-db';
import { PilotError, managerOnly, type Actor } from './workbooks-access';
import { current, ownersSql, stale, unavailable, type RecordRow } from './enquiries-access';
import { book, finishBooking, validatePerson } from './enquiries-booking';
import { checkCompletion, openSurvey, published, readSurvey, saveSurvey, surveyCards } from './enquiries-surveys';

async function options(db: FinanceDb) {
  return (await published(db)).map(({ id, name }) => ({ id, name }));
}
export async function directory(db: FinanceDb, actor: Actor): Promise<Directory> {
  managerOnly(actor);
  return {
    types: (await policy(db)).types,
    employees: (await db.query<Choice>(`SELECT id,full_name AS name FROM public.profiles
      WHERE is_placeholder=false AND role_id IS NOT NULL AND full_name NOT ILIKE '%(Deleted User)%' ORDER BY full_name`)).rows,
    customers: (await db.query<Directory['customers'][number]>(`SELECT c.id,c.company_name AS name,
      concat_ws(' · ',nullif(trim(c.contact_name),''),nullif(trim(c.contact_phone),''),nullif(trim(c.contact_email),'')) AS contact,
      coalesce(json_agg(json_build_object('id',s.id,'name',concat_ws(' · ',s.site_name,s.postcode))
      ORDER BY s.site_name) FILTER(WHERE s.id IS NOT NULL),'[]') AS sites
      FROM public.customers c LEFT JOIN public.customer_sites s ON s.customer_id=c.id AND s.is_active
      WHERE c.status='active' GROUP BY c.id ORDER BY c.company_name`)).rows,
    templates: await options(db),
  };
}
type QuoteLookup = (ids: string[]) => Promise<Map<string, QuoteLink>>;
export async function search(db: FinanceDb, actor: Actor, query: string, offset: number, quote: string | null,
  filter: QueueFilter = 'All', lookup?: QuoteLookup) {
  if (quote || (filter !== 'All' && filter !== 'Completed')) managerOnly(actor);
  const { rows } = await db.query<Card & { quote_id: string | null }>(`SELECT r.id,reference,customer,site,status,quote_id,
    intake->>'received' AS received,intake->>'contact' AS contact,intake->>'request' AS request,${ownersSql}
    FROM enquiries.current_records r
    WHERE ($1 OR ($2=ANY(people) AND status NOT IN ('On hold','Cancelled') AND (status <> 'Complete' OR $6='Completed')))
      AND ($5::uuid IS NULL OR quote_id=$5)
      AND (($6='Completed' AND status='Complete') OR ($6='All' OR CASE WHEN status='Complete' THEN
        CASE WHEN quote_id IS NULL THEN 'Awaiting quote' ELSE 'Quoted' END
        ELSE status END = $6))
      AND strpos(lower(concat_ws(' ',reference,customer,site,address,status,
        intake->>'received',intake->>'expected',intake->>'contact',intake->>'request',intake->>'additionalInformation',
        ${actor.manager ? "intake->>'channel',intake->>'referral',intake->>'notes'," : ''}
        (SELECT string_agg(p.full_name,' ') FROM public.profiles p WHERE p.id=ANY(r.people)))),lower($3))>0
    ORDER BY number DESC LIMIT 31 OFFSET $4`, [actor.manager, actor.id, query, offset, quote, filter]);
  const page = rows.slice(0, 30);
  const ids = page.flatMap(row => row.quote_id ? [row.quote_id] : []);
  const links = actor.manager && lookup && ids.length ? await lookup(ids) : null;
  const cards = page.map(({ quote_id, ...card }) => {
    if (!actor.manager) return card;
    const link = quote_id && links?.get(quote_id);
    return { ...card, linked: Boolean(quote_id), ...(link ? { quote: link } : {}) };
  });
  return { manager: actor.manager, cards, more: rows.length > 30 };
}

// Overview resolves a revision to its current quote. Keep the original link
// intact, but do not offer a newer revision to a second enquiry.
export async function linkedQuotes(db: FinanceDb, actor: Actor, ids: string[]) {
  managerOnly(actor);
  if (!ids.length) return [];
  return (await db.query<{ candidate: string; id: string; reference: string }>(`
    SELECT q.id AS candidate,r.id,r.reference FROM public.quotes q
    JOIN public.quotes linked ON linked.quote_thread_id=q.quote_thread_id
    JOIN enquiries.current_records r ON r.quote_id=linked.id
    WHERE q.id=ANY($1::uuid[])
    ORDER BY (linked.id=q.id) DESC,r.number DESC`, [ids])).rows;
}
export async function details(db: FinanceDb, actor: Actor, id: string, run: string | null, quoteAccess = false) {
  const row = await current(db, actor, id);
  const { quote_id, visit_id: _visit, intake, ...item } = row;
  const { contact, request, received, expected, additionalInformation } = intake;
  const history = !actor.manager && row.status === 'Complete';
  const files = history ? [] : (await db.query<Choice>('SELECT id,name FROM enquiries.files WHERE enquiry_id=$1 ORDER BY name', [id])).rows;
  return {
    manager: actor.manager, templates: await options(db),
    item: { ...item, contact, request, received,
      ...(!run && !history && await estimateAccess(db, actor, quoteAccess)
        ? { estimate: await latestEstimate(db, id) } : {}),
      intake: actor.manager ? intake : { contact, request, received, expected, additionalInformation, typeName: intake.typeName, mapPin: intake.mapPin },
      linked: actor.manager && Boolean(quote_id), files,
      review: actor.manager && row.status === 'Complete' ? await reviewState(db, id) : undefined,
      surveys: (await surveyCards(db, id)).filter(s => !history || s.submitted) },
    ...(run ? await readSurvey(db, actor, row, run) : {}),
  };
}
export async function download(db: FinanceDb, actor: Actor, id: string, file: string) {
  const record = await current(db, actor, id);
  if (!actor.manager && record.status === 'Complete') throw unavailable();
  const result = (await db.query<{ name: string; bytes: Buffer }>(
    'SELECT name,bytes FROM enquiries.files WHERE id=$1 AND enquiry_id=$2', [file, id])).rows[0];
  if (!result) throw unavailable();
  return result;
}
async function checkSetup(db: FinanceDb, input: Extract<Change, { action: 'edit' | 'create' }>, previous?: RecordRow) {
  await validatePerson(db, input.assignee);
  const valid = new Set((await options(db)).map(t => t.id));
  if (previous) for (const card of await surveyCards(db, previous.id)) valid.add(card.template);
  if (input.required.some(t => !valid.has(t))) throw new PilotError('Choose published surveys.');
  if (input.intake.expected && input.intake.expected < input.intake.received)
    throw new PilotError('Expected date cannot precede the enquiry date.');
  const typeRequired = await checkType(db, input.intake.typeName, input.required, previous);
  const intake = { ...input.intake };
  if (intake.typeName) intake.typeRequired = typeRequired;
  else delete intake.typeRequired;
  return intake;
}
async function create(db: FinanceDb, actor: Actor, id: string, input: Extract<Change, { action: 'create' }>) {
  managerOnly(actor);
  const intake = await checkSetup(db, input);
  const result = await db.query(`INSERT INTO enquiries.records
    (id,created_by,customer_id,site_id,intake,assignee,status,required)
    SELECT $1,$2,c.id,s.id,$5,$6,$7,$8 FROM public.customers c
    JOIN public.customer_sites s ON c.id=s.customer_id
    WHERE c.id=$3 AND s.id=$4 AND s.is_active AND c.status='active'`,
    [id, actor.id, input.customer, input.site, intake, input.assignee, input.assignee ? 'Assigned' : 'New', input.required]);
  if (!result.rowCount) throw new PilotError('Choose an active site belonging to the selected customer.');
  if (input.required.length) {
    const row = await current(db, actor, id);
    for (const template of input.required) await openSurvey(db, row, template);
  }
}
async function update(db: FinanceDb, actor: Actor, row: RecordRow, input: Change, request: string, file?: Buffer, quoteAccess = false) {
  if (!allowedChange(actor.manager, row.status, input.action))
    throw new PilotError('This action is unavailable in the current state.', 403);
  switch (input.action) {
    case 'estimate': return recordEstimate(db, actor, row, input.value, quoteAccess);
    case 'edit': {
      const intake = await checkSetup(db, input, row);
      if (row.job_id && input.assignee) throw new PilotError('Reassign this visit using booking or the board.');
      const status = row.status === 'New' || row.status === 'Assigned'
        ? input.assignee ? 'Assigned' : 'New' : row.status;
      await db.query(`UPDATE enquiries.records SET intake=intake || $2::jsonb,required=$3,assignee=$4,status=$5 WHERE id=$1`,
        [row.id, intake, input.required, input.assignee, status]);
      for (const template of input.required) await openSurvey(db, row, template);
      break;
    }
    case 'book': return book(db, actor, row, input);
    case 'open': return openSurvey(db, row, input.template);
    case 'survey': return saveSurvey(db, actor, row, input);
    case 'file':
      if (!file?.length || file.length > 4000000) throw new PilotError('Choose a file up to 4 MB.');
      await db.query('INSERT INTO enquiries.files(id,enquiry_id,name,bytes,uploaded_by) VALUES($1,$2,$3,$4,$5)',
        [request, row.id, input.name, file, actor.id]);
      break;
    case 'complete':
      await checkCompletion(db, row);
      await finishBooking(db, actor, row, true);
      await db.query(`UPDATE enquiries.records SET status='Complete',completed_at=now(),completed_by=$2 WHERE id=$1`,
        [row.id, actor.id]);
      break;
    case 'review': {
      managerOnly(actor);
      const review = await reviewState(db, row.id);
      if (!review.checks.length || review.reviewed) throw stale();
      return;
    }
    case 'link': {
      if (row.quote_id) throw new PilotError('This enquiry already has a linked quote.', 409);
      // Revision creation can briefly expose two current rows. Serialize by
      // thread as well as locking the selected row against edits/deletion.
      const match = await db.query<{ quote_reference: string }>(`SELECT id,quote_reference,
        pg_advisory_xact_lock(hashtextextended('enquiry-quote:' || quote_thread_id::text,0))
        FROM public.quotes WHERE id=$1 AND customer_id=$2
        AND customer_site_id=$3 AND is_latest_version FOR UPDATE`, [input.quote, row.customer_id, row.site_id]);
      // A separate statement after the lock sees a competing link that just committed.
      if (!match.rowCount || (await linkedQuotes(db, actor, [input.quote])).length)
        throw new PilotError('Quote no longer available. Select an unlinked current quote for this customer and site.', 409);
      await db.query('UPDATE enquiries.records SET quote_id=$2 WHERE id=$1', [row.id, input.quote]);
      return match.rows[0].quote_reference;
    }
    case 'unlink': {
      if (row.quote_id !== input.quote) throw stale();
      const match = await db.query<{ quote_reference: string }>(`SELECT quote_reference,
        pg_advisory_xact_lock(hashtextextended('enquiry-quote:' || quote_thread_id::text,0))
        FROM public.quotes WHERE id=$1 FOR UPDATE`, [input.quote]);
      if (!match.rowCount) throw stale();
      await db.query('UPDATE enquiries.records SET quote_id=NULL WHERE id=$1 AND quote_id=$2', [row.id, input.quote]);
      return match.rows[0].quote_reference;
    }
    case 'start':
    case 'resume':
    case 'hold':
    case 'cancel': {
      if (input.action === 'cancel') await finishBooking(db, actor, row, false);
      const status = input.action === 'hold' ? 'On hold' : input.action === 'cancel' ? 'Cancelled' :
        input.action === 'start' ? 'In progress' : row.job_id ? 'Scheduled' : row.people.length ? 'Assigned' : 'New';
      await db.query('UPDATE enquiries.records SET status=$2 WHERE id=$1', [row.id, status]);
      break;
    }
    default: throw stale();
  }
}

export async function change(db: FinanceDb, actor: Actor, id: string, token: string, request: string, input: Change, file?: Buffer, quoteAccess = false) {
  if (['create','edit','book','hold','resume','cancel','link','unlink','review'].includes(input.action)) managerOnly(actor);
  let action: string = input.action;
  const fingerprint = createHash('sha256').update(JSON.stringify([actor.id, id, token, input])).update(file ?? '').digest('hex');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [request]);
  const previous = (await db.query<{ fingerprint: string }>(
    'SELECT fingerprint FROM enquiries.changes WHERE request_id=$1', [request])).rows[0];
  if (previous && previous.fingerprint !== fingerprint) throw stale();
  if (input.action === 'create') {
    managerOnly(actor);
    if (!previous) await create(db, actor, id, input);
  } else if (!previous) {
    const row = await current(db, actor, id, true);
    if (row.token !== token) throw stale();
    const reference = await update(db, actor, row, input, request, file, quoteAccess);
    if (input.action === 'link' || input.action === 'unlink') action = `${input.action}: ${reference}`;
    await db.query('UPDATE enquiries.records SET revision=revision+1 WHERE id=$1', [id]);
  }
  if (!previous) await db.query(`INSERT INTO enquiries.changes(request_id,actor,enquiry_id,action,fingerprint)
    VALUES($1,$2,$3,$4,$5)`, [request, actor.id, id, action, fingerprint]);
  return { id };
}
