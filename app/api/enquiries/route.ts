import { NextResponse } from 'next/server';
import { z } from 'zod';
import { changeSchema } from '@/lib/enquiries';
import { withFinanceDb } from '@/lib/server/job-finance-db';
import { localMutation, managerOnly, PilotError, pilotFailure } from '@/lib/server/workbooks-access';
import { current, enquiryActor } from '@/lib/server/enquiries-access';
import { change, details, directory, download, search } from '@/lib/server/enquiries';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const uuid = (value: unknown) => {
  if (!z.uuid().safeParse(value).success) throw new PilotError('Choose a valid record.');
  return String(value);
};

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
    if (quote || params.has('matches')) {
      managerOnly(actor);
      const denied = await requireSensitiveModuleAccess('quotes');
      if (denied) return denied;
      const client = await createClient();
      if (quote) {
        const { data, error } = await client.from('quotes').select('id').eq('id', quote).maybeSingle();
        if (error || !data) throw new PilotError('Quote unavailable.', 403);
      } else if (id) {
        const row = await withFinanceDb(db => current(db, actor, id), true);
        if (row.status !== 'Complete') throw new PilotError('Complete the enquiry first.', 409);
        const query = client.from('quotes').select('id,quote_reference,base_quote_reference');
        const { data, error } = await (row.quote_id ? query.eq('id', row.quote_id) :
          query.eq('customer_id', row.customer_id).eq('customer_site_id', row.site_id)
            .eq('is_latest_version', true).order('created_at', { ascending: false }));
        if (error) throw new PilotError('Unable to load matching quotes.', 500);
        return NextResponse.json(data, { headers });
      }
    }
    const offset = Math.max(0, Math.min(1000000, parseInt(params.get('offset') ?? '', 10) || 0));
    const data = await withFinanceDb(async db => {
      if (params.has('directory')) return directory(db, actor);
      if (id) return details(db, actor, id, params.has('run') ? uuid(params.get('run')) : null);
      return search(db, actor, (params.get('q') ?? '').trim().slice(0, 200), offset, quote);
    }, true);
    return NextResponse.json(data, { headers });
  } catch (e) { return pilotFailure(e); }
}

export async function POST(req: Request) {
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
    if (input.action === 'link') {
      managerOnly(actor);
      const denied = await requireSensitiveModuleAccess('quotes');
      if (denied) return denied;
      const client = await createClient();
      const { data, error } = await client.from('quotes').select('id').eq('id', input.quote).maybeSingle();
      if (error || !data) throw new PilotError('Quote unavailable.', 403);
    }
    const result = await withFinanceDb(db => change(db, actor, id, token, request, input, file));
    return NextResponse.json(result, { headers });
  } catch (e) {
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return pilotFailure(new PilotError(e instanceof z.ZodError ? `Check ${e.issues[0].path.join(' ')}: ${e.issues[0].message}` : 'Invalid request.'));
    if (e instanceof Error && (e.message.includes('RESOURCE_OVERLAP') ||
        ('code' in e && ['23505', '40P01', '55P03'].includes(String(e.code)))))
      return pilotFailure(new PilotError('Conflicting booking or existing link. Refresh and review before retrying.', 409));
    return pilotFailure(e);
  }
}
