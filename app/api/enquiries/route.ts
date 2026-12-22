import { NextResponse } from 'next/server';
import { z } from 'zod';
import { changeSchema, queueFilterSchema, type QuoteCandidate, type QuoteLink } from '@/lib/enquiries';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { localMutation, managerOnly, PilotError, pilotFailure } from '@/lib/server/workbooks-access';
import { current, enquiryActor, stale } from '@/lib/server/enquiries-access';
import { enquiryDefaults } from '@/lib/server/enquiry-quote-defaults';
import { change, details, directory, download, linkedQuotes, search } from '@/lib/server/enquiries';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const uuid = (value: unknown) => {
  if (!z.uuid().safeParse(value).success) throw new PilotError('Choose a valid record.');
  return String(value);
};

async function cardQuotes(ids: string[]) {
  const links = new Map<string, QuoteLink>();
  if (await requireSensitiveModuleAccess('quotes')) return links;
  const client = await createClient();
  const { data, error } = await client.from('quotes')
    .select('id,quote_reference,base_quote_reference,status,commercial_status').in('id', ids);
  if (error) throw new PilotError('Unable to load linked quotes.', 500);
  for (const { id, ...link } of data) links.set(id, link);
  return links;
}

export async function GET(req: Request) {
  try {
    const actor = await enquiryActor();
    const params = new URL(req.url).searchParams;
    const id = params.has('id') ? uuid(params.get('id')) : null;
    if (id && params.has('file')) {
      const file = await withFinanceDb(db => download(db, actor, id, uuid(params.get('file'))), true);
      return new Response(new Uint8Array(file.bytes), { headers: {
        ...headers, 'Content-Type': 'application/octet-stream', 'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      } });
    }
    const quote = params.has('quote') ? uuid(params.get('quote')) : null;
    if (quote || params.has('matches') || params.has('defaults')) {
      managerOnly(actor);
      const denied = await requireSensitiveModuleAccess('quotes');
      if (denied) return denied;
      if (params.has('defaults')) {
        if (!id) throw new PilotError('Choose an enquiry.');
        const defaults = await withFinanceDb(db => enquiryDefaults(db, actor, id, params.get('token')), true);
        return NextResponse.json(defaults, { headers });
      }
      const client = await createClient();
      if (quote) {
        const { data, error } = await client.from('quotes').select('id').eq('id', quote).maybeSingle();
        if (error || !data) throw new PilotError('Quote unavailable.', 403);
        if (params.has('source')) {
          const [source] = await withFinanceDb(db => linkedQuotes(db, actor, [quote]), true);
          return NextResponse.json(source ? { id: source.id, reference: source.reference } : null, { headers });
        }
      } else if (id) {
        const row = await withFinanceDb(db => current(db, actor, id), true);
        if (row.status !== 'Complete') throw new PilotError('Complete the enquiry first.', 409);
        if (params.has('token') && row.token !== params.get('token')) throw stale();
        const query = client.from('quotes').select('id,quote_reference,base_quote_reference,subject_line,project_description,total,quote_date,status,commercial_status');
        const { data, error } = await (row.quote_id ? query.eq('id', row.quote_id) :
          query.eq('customer_id', row.customer_id).eq('customer_site_id', row.site_id)
            .eq('is_latest_version', true).order('created_at', { ascending: false }));
        if (error) throw new PilotError('Unable to load matching quotes.', 500);
        const taken = new Set(row.quote_id || !data.length ? [] :
          (await withFinanceDb(db => linkedQuotes(db, actor, data.map(q => q.id)), true)).map(r => r.candidate));
        const candidates: QuoteCandidate[] = data.filter(q => !taken.has(q.id))
          .map(({ subject_line, project_description, ...q }) => ({
            ...q, title: subject_line?.trim() || project_description?.trim() || 'Untitled quote',
            description: project_description?.trim() || undefined,
          }));
        return NextResponse.json(candidates, { headers });
      } else throw new PilotError('Choose an enquiry.');
    }
    const offset = Math.max(0, Math.min(1000000, parseInt(params.get('offset') ?? '', 10) || 0));
    const filter = queueFilterSchema.safeParse(params.get('filter') ?? 'All');
    if (!filter.success) throw new PilotError('Choose a valid enquiry filter.');
    const quoteAccess = !!id && actor.manager && !params.has('run') && !params.has('directory')
      && !(await requireSensitiveModuleAccess('quotes'));
    const data = await withFinanceDb(async db => {
      if (params.has('directory')) return directory(db, actor);
      if (id) return details(db, actor, id, params.has('run') ? uuid(params.get('run')) : null, quoteAccess);
      return search(db, actor, (params.get('q') ?? '').trim().slice(0, 200), offset, quote, filter.data, cardQuotes);
    }, true);
    return NextResponse.json(data, { headers });
  } catch (e) { return pilotFailure(e); }
}

export async function POST(req: Request) {
  let linking = false;
  try {
    localMutation(req);
    const actor = await enquiryActor();
    if (Number(req.headers.get('content-length')) > 4400000) throw new PilotError('Maximum upload is 4 MB.', 413);
    const form = req.headers.get('content-type')?.startsWith('multipart/form-data') ? await req.formData() : null;
    const body = JSON.parse(form ? String(form.get('data')) : await req.text());
    const input = changeSchema.parse(body?.input);
    const id = uuid(body.id), request = uuid(body.request);
    const token = z.string().max(64).parse(body.token);
    const upload = form?.get('file');
    const file = upload instanceof Blob ? Buffer.from(await upload.arrayBuffer()) : undefined;
    if (input.action === 'review') {
      managerOnly(actor);
      const denied = await requireSensitiveModuleAccess('quotes');
      if (denied) return denied;
    }
    if (input.action === 'link' || input.action === 'unlink') {
      linking = true;
      managerOnly(actor);
      const denied = await requireSensitiveModuleAccess('quotes');
      if (denied) return denied;
      const client = await createClient();
      const { data, error } = await client.from('quotes').select('id').eq('id', input.quote).maybeSingle();
      if (error) throw new PilotError('Unable to verify this quote.', 500);
      if (!data) throw new PilotError('Quote unavailable. Choose another matching quote.', 409);
    }
    const estimate = input.action === 'estimate' && actor.manager;
    if (estimate) {
      const denied = await requireSensitiveModuleAccess('quotes');
      if (denied) return denied;
    }
    const result = await withFinanceDb(db => estimate
      ? change(db, actor, id, token, request, input, file, true)
      : change(db, actor, id, token, request, input, file));
    return NextResponse.json(result, { headers });
  } catch (e) {
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return pilotFailure(new PilotError(e instanceof z.ZodError ? `Check ${e.issues[0].path.join(' ')}: ${e.issues[0].message}` : 'Invalid request.'));
    if (e instanceof Error && (e.message.includes('RESOURCE_OVERLAP') ||
        ('code' in e && ['23505', '40P01', '55P03', '40001'].includes(String(e.code)))))
      return pilotFailure(new PilotError(linking ? 'Quote link conflict. Review the refreshed enquiry and matching quotes.' :
        'Conflicting booking or existing link. Refresh and review before retrying.', 409));
    return pilotFailure(e);
  }
}
