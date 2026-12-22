import { describe, expect, it, vi } from 'vitest';
import { allowedChange, canRead, changeSchema, intakeSchema, queueFilters, type Change } from '@/lib/enquiries';
import { change, details, directory, download, search } from '@/lib/server/enquiries';
import { digest, surveyAccess, type RecordRow } from '@/lib/server/enquiries-access';
import { published, saveSurvey } from '@/lib/server/enquiries-surveys';
import { book } from '@/lib/server/enquiries-booking';
import { createEnquiryQuote } from '@/lib/server/enquiry-quote-create';
import { enquiryDefaults } from '@/lib/server/enquiry-quote-defaults';
import type { FinanceDb } from '@/lib/server/job-finance-db';
import { getFilteredEmployeeNav, getFilteredNavByPermissions, managerNavItems } from '@/lib/config/navigation';
import { getEnabledFormsForNavigation } from '@/lib/config/forms';
import { schedulingPanelForLink } from '@/lib/client/scheduling-panel-events';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));
vi.mock('@/lib/server/scheduling-auth', () => ({
  requireSchedulingSelfAccess: async () => ({ allowed: true, userId: 'field' }),
}));
const conflicts = vi.hoisted(() => vi.fn(async () => [] as { message: string }[]));
vi.mock('@/lib/server/scheduling-conflicts', () => ({ detectEmployeeConflicts: conflicts }));

const office = { id: 'office', manager: true, admin: false };
const field = { id: 'field', manager: false, admin: false };
const intake = { channel: 'Event', received: '2026-12-22', contact: 'Example contact', expected: '',
  request: 'Inspect tree', notes: '', referral: 'Noticeboard' };
const row: RecordRow = {
  id: 'enquiry', reference: 'ENQ-1', status: 'Assigned', people: [field.id], owners: ['Field'],
  customer_id: 'customer', site_id: 'site', customer: 'Test', site: 'Site', address: 'Test address',
  intake, required: [], token: 'revision', job_id: null, visit_id: null, quote_id: null,
  completed_at: null, completed_by_name: null, starts_at: null, ends_at: null,
};
const token = digest(row.token);
const database = (record = row, result: (sql: string) => object[] = () => []) => {
  const query = vi.fn(async (sql: string, _args?: unknown[]) => {
    const rows = sql.includes('FROM enquiries.current_records r WHERE r.id') ? [{ ...record }] : result(sql);
    return { rows, rowCount: rows.length };
  });
  return { query, db: { query } as FinanceDb, statements: () => query.mock.calls.map(([sql]) => sql).join('\n') };
};
const survey = {
  id: 'survey', revision: 1, stage: 'survey', template: { id: 'tree', version: 1, name: 'Tree',
    sections: [{ id: 'tree', title: 'Tree', fields: [
      { id: 'species', label: 'Species', audience: 'crew', type: 'text', required: true },
      { id: 'price', label: 'Estimate', audience: 'internal', type: 'text' },
    ] }] }, answers: { tree: [{ price: 'office only' }] },
};

describe('Enquiries permissions and intake', () => {
  it('keeps legacy notes private until explicitly reclassified and scopes search by current permission', async () => {
    const original = { ...intake, notes: 'Gate 1234; office discussion' };
    const { db, query } = database({ ...row, intake: original });
    expect((await details(db, office, row.id, null)).item.intake).toEqual(original);
    const staff = await details(db, field, row.id, null);
    expect(JSON.stringify(staff)).not.toMatch(/1234|Noticeboard|Event|additionalInformation/);
    const moved = { ...original, notes: 'office discussion', additionalInformation: 'Gate 1234' };
    await change(db, office, row.id, token, 'req', { action: 'edit', intake: moved, assignee: null, required: [] });
    const saved = query.mock.calls.find(([sql]) => sql.includes('SET intake=intake ||'))?.[1]?.[1];
    expect(saved).toEqual(moved);
    const reload = database({ ...row, intake: intakeSchema.parse(saved) });
    const result = await details(reload.db, field, row.id, null);
    expect(result.item.intake.additionalInformation).toBe('Gate 1234');
    expect(JSON.stringify(result)).not.toContain('office discussion');
    await search(db, office, 'discussion', 0, null);
    expect(query.mock.calls.at(-1)?.[0]).toContain("intake->>'notes'");
    await search(db, field, 'discussion', 0, null);
    const sql = query.mock.calls.at(-1)?.[0];
    expect(sql).not.toMatch(/intake::text|notes|referral|channel/);
    expect(sql).toContain("intake->>'additionalInformation'");
  });
  it('uses the Scheduling dashboard entry and intercepts only ordinary board clicks', () => {
    const employee = getFilteredEmployeeNav(new Set(['scheduling']), false, false, false, true);
    expect(getEnabledFormsForNavigation(employee).some(f => f.href === '/enquiries')).toBe(true);
    expect(getFilteredNavByPermissions(managerNavItems, new Set(['scheduling']), false, true)
      .some(f => f.href === '/enquiries')).toBe(true);
    expect(getFilteredEmployeeNav(new Set(), false, false, false, true).some(f => f.href === '/enquiries')).toBe(false);
    const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
    expect(schedulingPanelForLink('/scheduling', '/enquiries', click)).toBe('enquiries');
    expect(schedulingPanelForLink('/scheduling', '/enquiries', { ...click, ctrlKey: true })).toBeNull();
  });
  it('accepts any channel, but validates referral, dates and distinct survey choices', () => {
    expect(intakeSchema.parse(intake)).toEqual(intake);
    expect(intakeSchema.safeParse({ ...intake, referral: ' ' }).success).toBe(false);
    expect(intakeSchema.safeParse({ ...intake, expected: '2026-02-31' }).success).toBe(false);
    expect(changeSchema.safeParse({ action: 'edit', assignee: null, intake, required: ['a', 'a'] }).success).toBe(false);
  });
  it('does not disclose the directory or linked-quote search to employees', async () => {
    const { db, query } = database();
    await expect(directory(db, field)).rejects.toMatchObject({ status: 403 });
    await expect(search(db, field, '', 0, 'quote')).rejects.toMatchObject({ status: 403 });
    await expect(search(db, field, '', 0, null, 'Quoted')).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
  });
  it.each(queueFilters)('binds %s alongside staffing and search before pagination', async filter => {
    const { db, query } = database(row, () => Array.from({ length: 31 }, (_, i) => ({ id: String(i), quote_id: `q${i}` })));
    const lookup = vi.fn(async () => new Map());
    const result = await search(db, office, 'tree', 30, null, filter, lookup);
    const [sql, args] = query.mock.calls[0];
    expect(args).toEqual([true, office.id, 'tree', 30, null, filter]);
    expect(sql).toMatch(/ANY\(people\)[\s\S]+\(\$6='All' OR CASE WHEN status='Complete'[\s\S]+quote_id IS NULL THEN 'Awaiting quote' ELSE 'Quoted'[\s\S]+ELSE status END = \$6\)[\s\S]+strpos[\s\S]+LIMIT 31 OFFSET \$4/);
    expect(result.cards).toHaveLength(30);
    expect(result.more).toBe(true);
    expect(lookup).toHaveBeenCalledWith(Array.from({ length: 30 }, (_, i) => `q${i}`));
    expect(result.cards[0]).toEqual({ id: '0', linked: true });
  });
  it('does not resolve links or add office metadata to the surveyor list', async () => {
    const { db } = database(row, () => [{ id: row.id, quote_id: null }]);
    const lookup = vi.fn();
    expect((await search(db, field, '', 0, null, 'All', lookup)).cards).toEqual([{ id: row.id }]);
    expect(lookup).not.toHaveBeenCalled();
  });
  it('limits completed history to the assigned crew and submitted surveys without files or prices', async () => {
    const { db } = database({ ...row, status: 'Complete', quote_id: 'restricted' }, sql =>
      sql.startsWith('SELECT body,submitted_at') ? [{ body: survey, submitted_at: new Date() }] :
      sql.includes('template_id AS template') ? [{id:'survey', submitted:true}, {id:'hidden', submitted:false}] : []);
    const data = await details(db, field, row.id, 'survey');
    expect(data.readOnly).toBe(true);
    expect(data.item.surveys.map(s => s.id)).toEqual(['survey']);
    expect(JSON.stringify(data)).not.toMatch(/office only|restricted|Estimate/);
    await expect(download(db, field, row.id, 'file')).rejects.toMatchObject({status:404});
    const draft = database({ ...row, status:'Complete' }, sql =>
      sql.startsWith('SELECT body,submitted_at') ? [{body:survey, submitted_at:null}] : []);
    await expect(details(draft.db, field, row.id, 'survey')).rejects.toMatchObject({status:404});
  });
  it('uses live staffing for enquiry, file, photo and write access after rebooking', async () => {
    expect(canRead(field, row)).toBe(true);
    const { db, statements } = database({ ...row, people: ['replacement'], status: 'Scheduled' },
      sql => sql.startsWith('SELECT enquiry_id') ? [{ enquiry_id: row.id }] : []);
    await expect(download(db, field, row.id, 'file')).rejects.toMatchObject({ status: 404 });
    await expect(surveyAccess(db, field, 'survey', true)).rejects.toMatchObject({ status: 404 });
    await expect(change(db, field, row.id, token, 'req', { action: 'complete' })).rejects.toMatchObject({ status: 404 });
    expect(statements()).toContain('FOR UPDATE OF v');
    expect(statements()).not.toMatch(/SELECT name,bytes|SELECT body,submitted_at|UPDATE enquiries/);
  });
  it.each(['On hold', 'Complete', 'Cancelled'] as const)('blocks field work when %s', status => {
    expect(canRead(field, { ...row, status })).toBe(status === 'Complete');
    expect(canRead(field, { ...row, status, people: [] })).toBe(false);
    expect(canRead(office, { ...row, status })).toBe(true);
    for (const action of ['book', 'survey', 'file', 'complete'] as const)
      expect(allowedChange(true, status, action)).toBe(false);
  });
  it('rejects office-only commands and stale tokens even when the actor still has read access', async () => {
    const { db, statements } = database();
    await expect(change(db, field, row.id, token, 'req', { action: 'cancel' })).rejects.toMatchObject({ status: 403 });
    await expect(change(db, field, row.id, 'old', 'req', { action: 'start' })).rejects.toMatchObject({ status: 409 });
    expect(statements()).not.toContain('UPDATE enquiries.records');
  });
});

describe('Enquiries surveys, completion and handover', () => {
  it('excludes retired publications and rejects empty submissions using real Workbook validation', async () => {
    const { db, statements } = database(row, sql => sql.includes('workbooks_pilot.templates')
      ? [{ body: survey.template, retired: true }] : [{ body: survey, submitted_at: null }]);
    expect((await published(db)).some(t => t.id === 'tree')).toBe(false);
    await expect(saveSurvey(db, field, row, { action: 'survey', run: survey.id, revision: 1, submit: true, answers: {} }))
      .rejects.toMatchObject({ status: 400 });
    expect(statements()).not.toContain('UPDATE enquiries.surveys');
  });
  it('accepts field answers but never allows overwriting hidden office values or implicit completion', async () => {
    const { db, query, statements } = database(row, () => [{ body: survey, submitted_at: null }]);
    await saveSurvey(db, field, row, { action: 'survey', run: survey.id, revision: 1, submit: true,
      answers: { tree: [{ species: 'Oak', price: 'edited' }] } });
    expect(query.mock.calls.find(([sql]) => sql.includes('UPDATE enquiries.surveys'))?.[1])
      .toMatchObject([survey.id, { revision: 2, answers: { tree: [{ species: 'Oak', price: 'office only' }] } }, field.id]);
    expect(statements()).toContain("status='In progress'");
    expect(statements()).not.toContain("status='Complete'");
  });
  it('rejects edits to submitted answers and photos', async () => {
    const { db } = database(row, sql => sql.startsWith('SELECT enquiry_id')
      ? [{ enquiry_id: row.id }] : [{ body: survey, submitted_at: new Date() }]);
    await expect(surveyAccess(db, field, survey.id, true)).rejects.toMatchObject({ status: 404 });
    await expect(saveSurvey(db, office, row, { action: 'survey', run: survey.id, revision: 1, submit: false, answers: {} }))
      .rejects.toMatchObject({ status: 409 });
  });
  it.each([office, field])('requires every selected submission, even for $id', async actor => {
    const { db, statements } = database({ ...row, required: ['tree'] }, sql => sql.includes('FROM enquiries.surveys')
      ? [{ template: 'tree', submitted: false }, { template: 'other', submitted: true }] : []);
    await expect(change(db, actor, row.id, token, 'req', { action: 'complete' })).rejects.toMatchObject({ status: 409 });
    expect(statements()).not.toContain("status='Complete'");
  });
  it.each(['complete', 'cancel'] as const)('binds the visit release separately from the varchar status on %s', async action => {
    const { db, query } = database({ ...row, job_id: 'job', visit_id: 'visit' },
      sql => sql.includes('FROM enquiries.surveys') ? [{ template: 'tree', submitted: true }] : []);
    const actor = action === 'complete' ? field : office;
    await change(db, actor, row.id, token, 'req', { action });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('CASE WHEN $4::boolean'),
      ['visit', action === 'complete' ? 'completed' : 'cancelled', actor.id, action === 'complete']);
  });
  it('allows explicit desktop completion without a visit and replays the same request exactly once', async () => {
    const previous: { fingerprint?: unknown } = {};
    const { db, query, statements } = database({ ...row, status: 'New', people: [] }, sql =>
      sql.includes('SELECT fingerprint') && previous.fingerprint ? [previous] : []);
    const submit = () => change(db, office, row.id, token, 'req', { action: 'complete' });
    await submit();
    previous.fingerprint = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO enquiries.changes'))?.[1]?.[4];
    await submit();
    await expect(change(db, office, row.id, token, 'req', { action: 'cancel' })).rejects.toMatchObject({ status: 409 });
    expect(statements().match(/SET status='Complete'/g)).toHaveLength(1);
    expect(statements()).not.toMatch(/INSERT INTO public\.(schedule_jobs|quotes)/);
  });
  it('links only a matching latest quote after completion and never creates one', async () => {
    expect(allowedChange(true, 'Scheduled', 'link')).toBe(false);
    expect(allowedChange(false, 'Complete', 'link')).toBe(false);
    for (const match of [false, true]) {
      const { db, query, statements } = database({ ...row, status: 'Complete' }, sql =>
        sql.includes('is_latest_version FOR UPDATE') && match ? [{ id: 'quote' }] : []);
      const link = change(db, office, row.id, token, 'req', { action: 'link', quote: 'quote' });
      if (match) await expect(link).resolves.toEqual({ id: row.id });
      else await expect(link).rejects.toMatchObject({ status: 409 });
      expect(query.mock.calls.find(([sql]) => sql.includes('is_latest_version FOR UPDATE'))?.[1])
        .toEqual(['quote', row.customer_id, row.site_id]);
      expect(statements().includes('SET quote_id=')).toBe(match);
      expect(statements()).not.toContain('INSERT INTO public.quotes');
    }
  });
  it('rechecks links after the quote lock and never replaces an existing link', async () => {
    for (const quote_id of [null, 'existing']) {
      const { db, statements } = database({ ...row, status: 'Complete', quote_id }, sql =>
        sql.includes('is_latest_version FOR UPDATE') ? [{ id: 'quote' }] :
        sql.includes('linked.quote_thread_id') ? [{ candidate: 'quote', id: 'other' }] : []);
      await expect(change(db, office, row.id, token, 'req', { action: 'link', quote: 'quote' }))
        .rejects.toMatchObject({ status: 409 });
      if (!quote_id) expect(statements()).toMatch(/pg_advisory_xact_lock\(hashtextextended\('enquiry-quote:' \|\| quote_thread_id::text,0\)\)[\s\S]+is_latest_version FOR UPDATE[\s\S]+linked.quote_thread_id/);
      expect(statements()).not.toMatch(/SET quote_id=|revision=revision|INSERT INTO enquiries.changes/);
    }
  });
});

describe('Enquiry draft transaction and corrections', () => {
  const complete = { ...row, status: 'Complete' as const };
  const origin = { actor: office, source: { id: row.id, token, reviewed: true as const }, requestId: 'req',
    inputHash: 'hash', customerId: row.customer_id, siteId: row.site_id, address: row.address, contacts: ['contact'], viewHeaders: {} };
  const quote = { id: 'draft', quote_reference: 'Q1' };
  const prepare = vi.fn(async () => ({ insertPayload: quote, rows: [{ quote_id: quote.id }] } as never));
  const result = (sql: string, replayed = false) => {
    if (sql.includes('request_claim')) return [{ reserved_quote_id: quote.id, quote_id: replayed ? quote.id : null, replayed }];
    if (sql.includes('FROM public.customer_sites')) return [{ address_line_1: row.address }];
    if (sql.includes('FROM public.customer_contacts')) return [{ id: 'contact' }];
    if (sql.includes('FROM public.quotes WHERE')) return [quote];
    return [];
  };
  it('uses only submitted surveys or the request, not access instructions or booking duration', async () => {
    const { db, statements } = database({ ...complete, intake: { ...intake, notes: 'private', additionalInformation: 'access' },
      starts_at: new Date(0), ends_at: new Date(3600000) });
    await expect(enquiryDefaults(db, office, row.id, 'stale')).rejects.toMatchObject({ status: 409 });
    const defaults = await enquiryDefaults(db, office, row.id, token);
    expect(defaults).toMatchObject({ descriptions: [intake.request], duration: null });
    expect(JSON.stringify(defaults)).not.toMatch(/private|access/);
    expect(statements()).toContain('submitted_at IS NOT NULL');
  });
  it('creates, links, audits and completes the claim on one transaction handle; replay writes nothing', async () => {
    const { db, statements, query } = database(complete, sql => result(sql));
    expect(await createEnquiryQuote(db, origin, prepare)).toEqual({ quote, replayed: false });
    expect(prepare).toHaveBeenCalledWith(quote.id, db);
    expect(statements()).toMatch(/request_claim[\s\S]+FOR UPDATE[\s\S]+ROLE authenticated[\s\S]+INSERT INTO public.quotes [\s\S]+quote_line_items[\s\S]+contact_recipients[\s\S]+RESET ROLE[\s\S]+quote_timeline_events[\s\S]+SET quote_id=[\s\S]+INSERT INTO enquiries.changes[\s\S]+request_complete/);
    expect(query.mock.calls.find(([sql]) => sql.includes('INSERT INTO enquiries.changes'))?.[1])
      .toEqual(['req', office.id, row.id, 'link: Q1', expect.any(String)]);
    const replay = database({ ...complete, quote_id: quote.id, token: 'new' }, sql => result(sql, true));
    expect(await createEnquiryQuote(replay.db, origin, prepare)).toEqual({ quote, replayed: true });
    expect(replay.statements()).not.toMatch(/INSERT|request_complete|SET quote_id/);
    const corrected = database({ ...complete, quote_id: 'replacement' }, sql => result(sql, true));
    await expect(createEnquiryQuote(corrected.db, origin, prepare)).rejects.toMatchObject({ status: 409 });
  });
  it('fails before creating on denied access, a second editor, stale revision, incomplete job or wrong site/customer', async () => {
    for (const overrides of [{ token: 'new' }, { quote_id: 'first' }, { status: 'Assigned' as const },
      { site_id: 'other' }, { customer_id: 'other' }]) {
      const { db, statements } = database({ ...complete, ...overrides }, sql => result(sql));
      await expect(createEnquiryQuote(db, origin, prepare)).rejects.toMatchObject({ status: 409 });
      expect(statements()).not.toContain('INSERT');
    }
    const { db, query } = database(complete);
    await expect(createEnquiryQuote(db, { ...origin, actor: field }, prepare)).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
  });
  it('propagates a failed line save for rollback without completing the request', async () => {
    const { db, statements } = database(complete, sql => {
      if (sql.includes('INSERT INTO public.quote_line_items')) throw new Error('line failure');
      return result(sql);
    });
    await expect(createEnquiryQuote(db, origin, prepare)).rejects.toThrow('line failure');
    expect(statements()).not.toMatch(/SET quote_id=|request_complete/);
  });
  it('only removes the named current link, preserves related work and allows a fresh link', async () => {
    const linked = { ...complete, quote_id: 'draft' };
    const { db, statements, query } = database(linked, sql => result(sql));
    const unlink = (version: string, id: string) => change(db, office, row.id, version, 'unlink', { action: 'unlink', quote: id });
    await expect(unlink('old', 'draft')).rejects.toMatchObject({ status: 409 });
    await expect(unlink(token, 'other')).rejects.toMatchObject({ status: 409 });
    expect(statements()).not.toContain('SET quote_id=NULL');
    await unlink(token, 'draft');
    expect(statements()).toContain('SET quote_id=NULL WHERE id=$1 AND quote_id=$2');
    expect(statements()).not.toMatch(/UPDATE public|DELETE FROM|UPDATE enquiries.surveys/);
    expect(query.mock.calls.at(-1)?.[1]).toEqual(['unlink', office.id, row.id, 'unlink: Q1', expect.any(String)]);
    const fresh = database({ ...complete, token: 'new' }, sql => sql.includes('is_latest_version') ? [{ quote_reference: 'Q2' }] : []);
    await change(fresh.db, office, row.id, digest('new'), 'relink', { action: 'link', quote: 'replacement' });
    expect(fresh.statements()).toContain('SET quote_id=$2');
  });
});

describe('Enquiries quoting visits', () => {
  const input: Extract<Change, { action: 'book' }> = { action: 'book', date: '2026-06-08', start: '09:00',
    end: '10:30', assignee: '33333333-3333-4333-8333-333333333333' };
  it('rejects a staffing conflict before touching the existing visit', async () => {
    const { db, statements } = database(row, sql => sql.includes('public.profiles') ? [{ id: input.assignee }] : []);
    conflicts.mockResolvedValueOnce([{ message: 'Employee is unavailable' }]);
    await expect(book(db, office, { ...row, job_id: 'job', visit_id: 'visit' }, input)).rejects.toThrow('unavailable');
    expect(statements()).not.toMatch(/INSERT|DELETE|UPDATE/);
  });
  it('books a London-time visit with the real assignment RPC and retires the pre-booking assignee', async () => {
    const { db, statements, query } = database(row, () => [{ id: input.assignee }]);
    await book(db, office, row, changeSchema.parse(input) as typeof input);
    expect(statements()).toContain('INSERT INTO public.schedule_jobs');
    expect(statements()).toContain('create_schedule_assignment_v1');
    expect(statements()).toContain("status='Scheduled',assignee=NULL");
    expect(query.mock.calls.find(([sql]) => sql.includes('INSERT INTO public.schedule_visits'))?.[1])
      .toEqual(expect.arrayContaining(['2026-06-08T08:00:00.000Z', '2026-06-08T09:30:00.000Z']));
  });
});
