import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';

const mutation = z.object({
  action: z.enum(['flag', 'book', 'clear']),
  requestId: z.uuid().nullable(),
  reason: z.string().trim().max(1000).optional(),
  start: z.iso.datetime().optional(),
  end: z.iso.datetime().optional(),
});
type Context = { params: Promise<{ id: string }> };

async function access() {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { response: NextResponse.json({ error: 'Sign in to view this job.' }, { status: 401 }) };
  const response = await requireSensitiveModuleAccess('quotes');
  return response ? { response } : { user };
}

async function state(id: string) {
  const { data, error } = await createAdminClient().from('quote_scheduling_state')
    .select('stage,visit_at,first_visit_at,revisit_id,reason,can_recover,returned_minutes').eq('quote_id', id).maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to load the scheduling stage.' }, { status: 500 });
  return NextResponse.json({ scheduling: data }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(_request: NextRequest, context: Context) {
  const auth = await access();
  if (auth.response) return auth.response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid quote.' }, { status: 400 });
  return state(id);
}

export async function POST(request: NextRequest, context: Context) {
  const auth = await access();
  if (auth.response) return auth.response;
  const { id } = await context.params;
  const body = mutation.safeParse(await request.json().catch(() => null));
  if (!z.uuid().safeParse(id).success || !body.success) {
    return NextResponse.json({ error: 'Check the revisit details and try again.' }, { status: 400 });
  }
  const { action, requestId, reason, start, end } = body.data;
  const { error } = await createAdminClient().rpc('ffts_change_quote_revisit', {
    p_quote_id: id, p_action: action, p_request: requestId, p_reason: reason ?? null,
    p_start: start ?? null, p_end: end ?? null, p_actor: auth.user!.id,
  });
  if (error) {
    const expected = error.code === 'P0001';
    return NextResponse.json({ error: expected ? error.message : 'Unable to save the revisit.' }, { status: expected ? 409 : 500 });
  }
  return state(id);
}
