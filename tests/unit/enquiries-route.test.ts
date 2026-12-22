import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/enquiries/route';
import { digest } from '@/lib/server/enquiries-access';
import type { FinanceDb } from '@/lib/server/job-finance-db';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), sensitive: vi.fn(), from: vi.fn(), actor: vi.fn(),
}));
vi.mock('@/lib/server/job-finance-db', () => ({
  withFinanceDb: (work: (db: FinanceDb) => Promise<unknown>) => work({ query: mocks.query }),
}));
vi.mock('@/lib/server/workbooks-access', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/server/workbooks-access')>(),
  pilotActor: mocks.actor, localMutation: vi.fn(),
}));
vi.mock('@/lib/server/scheduling-auth', () => ({
  requireSchedulingSelfAccess: async () => ({ allowed: true, userId: 'field' }),
}));
vi.mock('@/lib/server/sensitive-module-access', () => ({ requireSensitiveModuleAccess: mocks.sensitive }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: mocks.from }) }));
vi.mock('@/lib/supabase/admin', () => ({}));
vi.mock('@/lib/server/scheduling-conflicts', () => ({}));

const id = '11111111-1111-4111-8111-111111111111';
const quote = '22222222-2222-4222-8222-222222222222';
const url = 'http://localhost/api/enquiries';
const get = (params: string) => GET(new Request(`${url}?${params}`));
const post = (input: object = { action: 'link', quote }) => POST(new Request(url, { method: 'POST', body: JSON.stringify({
  id, token: digest('v1'), request: '33333333-3333-4333-8333-333333333333', input,
}) }));
const card = { id, reference: 'ENQ-1', quote_id: quote, status: 'Complete' };
const link = { quote_reference: 'Q1', base_quote_reference: 'Q1', status: 'draft', commercial_status: 'open' };
const candidate = { ...link, id: quote, subject_line: ' Tree work ', project_description: 'Oak reduction',
  total: 120, quote_date: '2026-12-22' };
const record = { ...card, token: 'v1', customer_id: 'customer', site_id: 'site', quote_id: null };
const quotes = {
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn(), maybeSingle: vi.fn(), in: vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.actor.mockResolvedValue({ manager: true, id: 'manager' });
  mocks.sensitive.mockResolvedValue(null);
  mocks.from.mockReturnValue(quotes);
  quotes.maybeSingle.mockResolvedValue({ data: { id: quote } });
  quotes.in.mockResolvedValue({ data: [{ id: quote, ...link }] });
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('WHERE r.id=$1')) return { rows: [{ ...record }] };
    if (sql.includes('linked.quote_thread_id')) return { rows: [{ id, reference: 'ENQ-1', candidate: 'used' }] };
    if (sql.includes('LIMIT 31')) return { rows: [card] };
    if (sql.includes('is_latest_version FOR UPDATE')) return { rowCount: 1 };
    return { rows: [] };
  });
});

describe('Enquiry queue and quote boundaries', () => {
  it('rejects unknown filters and binds a valid queue, query and offset together', async () => {
    expect((await get('filter=Complete')).status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
    const response = await get('filter=Quoted&q=Oak&offset=30');
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT 31'), [true, 'manager', 'Oak', 30, null, 'Quoted']);
    expect(quotes.in).toHaveBeenCalledWith('id', [quote]);
    expect((await response.json()).cards[0]).toEqual({ id, reference: 'ENQ-1', status: 'Complete', linked: true, quote: link });
  });
  it.each([403, 428])('keeps the queue usable without quote metadata on %i', async status => {
    mocks.sensitive.mockResolvedValue(new Response(null, { status }));
    const response = await get('filter=All');
    expect((await response.json()).cards[0]).toEqual({ id, reference: 'ENQ-1', status: 'Complete', linked: true });
    expect((await get(`quote=${quote}&source`)).status).toBe(status);
    expect((await get(`id=${id}&matches`)).status).toBe(status);
    expect((await get(`id=${id}&defaults`)).status).toBe(status);
    expect((await post({ action: 'unlink', quote })).status).toBe(status);
    expect((await post()).status).toBe(status);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it('denies field staff before quote access or lookup', async () => {
    mocks.actor.mockResolvedValue({ manager: false, id: 'field' });
    expect((await get(`quote=${quote}&source`)).status).toBe(403);
    expect((await get(`id=${id}&matches`)).status).toBe(403);
    expect((await get(`id=${id}&defaults`)).status).toBe(403);
    expect((await post({ action: 'unlink', quote })).status).toBe(403);
    expect((await post({ action: 'edit', assignee: null, required: [], intake: {
      received: '2026-12-22', channel: 'Call', referral: 'Friend', request: 'Oak', notes: '', expected: '', contact: 'Test',
    } })).status).toBe(403);
    expect((await post()).status).toBe(403);
    expect(mocks.sensitive).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('redacts private fields from direct history requests and rejects a former assignee', async () => {
    mocks.actor.mockResolvedValue({ manager: false, id: 'field' });
    const intake = { notes: 'legacy gate code', channel: 'private channel', referral: 'private referral',
      additionalInformation: 'Meet at yard', request: 'Oak', contact: 'Contact' };
    let people = ['field'];
    mocks.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes('WHERE r.id=$1') ? [{ ...record, intake, people }] : [],
    }));
    const response = await get(`id=${id}`);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const result = await response.json();
    expect(result.item.intake).toEqual({ additionalInformation: 'Meet at yard', request: 'Oak', contact: 'Contact' });
    expect(JSON.stringify(result)).not.toMatch(/legacy gate code|private/);
    people = [];
    expect((await get(`id=${id}`)).status).toBe(404);
  });
  it('returns only the source reference and id for a visible quote', async () => {
    expect(await (await get(`quote=${quote}&source`)).json()).toEqual({ id, reference: 'ENQ-1' });
    quotes.maybeSingle.mockResolvedValue({ data: null });
    expect((await get(`quote=${quote}&source`)).status).toBe(403);
    expect((await post()).status).toBe(409);
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it('limits current customer/site matches to unlinked quotes and returns a concise picker title', async () => {
    quotes.order.mockResolvedValue({ data: [candidate, { ...candidate, id: 'used' }] });
    const response = await get(`id=${id}&matches`);
    expect(await response.json()).toEqual([{ ...link, id: quote, title: 'Tree work', description: 'Oak reduction', total: 120, quote_date: '2026-12-22' }]);
    expect(quotes.eq.mock.calls).toEqual([['customer_id', 'customer'], ['customer_site_id', 'site'], ['is_latest_version', true]]);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('linked.quote_thread_id'), [[quote, 'used']]);
  });
  it('retains its own linked version and rejects a stale handover', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...record, quote_id: quote }] });
    expect((await get(`id=${id}&matches&token=stale`)).status).toBe(409);
    quotes.eq.mockResolvedValueOnce({ data: [candidate] });
    expect(await (await get(`id=${id}&matches`)).json()).toMatchObject([{ id: quote }]);
    expect(quotes.eq.mock.calls).toEqual([['id', quote]]);
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });
  it('maps a concurrent unique constraint loss to a safe link-specific conflict', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE r.id=$1')) return { rows: [{ ...record }] };
      if (sql.includes('is_latest_version FOR UPDATE')) return { rowCount: 1 };
      if (sql.includes('SET quote_id=')) throw Object.assign(new Error('private constraint'), { code: '23505' });
      return { rows: [] };
    });
    const response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Quote link conflict. Review the refreshed enquiry and matching quotes.' });
  });
});
