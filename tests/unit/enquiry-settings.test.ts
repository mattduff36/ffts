import { siteMapUrl, validPin } from '@/lib/enquiries';
import { describe, expect, it, vi } from 'vitest';
import { blankEstimate, estimateAmount, estimateSchema, policySchema } from '@/lib/enquiry-settings';
import { checkType, estimateAccess, recordEstimate, savePolicy } from '@/lib/server/enquiry-settings';
import type { RecordRow } from '@/lib/server/enquiries-access';
import type { FinanceDb } from '@/lib/server/job-finance-db';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/enquiries-surveys', () => ({ published: async () => [{ id: 'trees' }] }));
vi.mock('@/lib/server/scheduling-auth', () => ({}));

const id = '97877d3a-6aca-455f-aefc-9eb8a27a6274';
const field = { id, manager: false, admin: false };
const office = { ...field, manager: true };
const admin = { ...office, admin: true };
const config = { revision: 2, types: [{ name: 'Tree work', required: ['trees'] }], estimators: [id] };
const record = { id, status: 'In progress', people: [id] } as RecordRow;
function database(estimators = [id]) {
  const query = vi.fn(async (sql: string, _args?: unknown[]) => {
    const rows = sql.includes('FROM enquiries.settings_history') ? [{ ...config, estimators }]
      : sql.includes('FROM public.profiles') ? [{ id }] : [];
    return { rows, rowCount: rows.length };
  });
  return { db: { query } as FinanceDb, query };
}
describe('Enquiry controls', () => {
  it('uses only the pin when provided and encodes addresses on explicit lookup', () => {
    expect(validPin('90.2, -1')).toBe(false);
    expect(validPin('52,-1&name=Joe')).toBe(false);
    expect(siteMapUrl('Private', '52.1, -1')).toBe('https://www.openstreetmap.org/?mlat=52.1&mlon=-1#map=18/52.1/-1');
    expect(siteMapUrl('A & B')).toContain('A%20%26%20B');
    expect(siteMapUrl('')).toBe('');
  });
  it('only allows administrators to change valid current settings', async () => {
    const { db, query } = database();
    await expect(savePolicy(db, office, config)).rejects.toMatchObject({ status: 403 });
    await expect(savePolicy(db, admin, { ...config, revision: 1 })).rejects.toMatchObject({ status: 409 });
    await expect(savePolicy(db, admin, { ...config, types: [{ name: 'Test', required: ['retired'] }] })).rejects.toThrow(/published/);
    await expect(savePolicy(db, admin, config)).resolves.toMatchObject({ revision: 3 });
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO'))).toHaveLength(1);
    expect(policySchema.safeParse({ ...config, types: [...config.types, { name: ' tree WORK ', required: [] }] }).success).toBe(false);
  });
  it('keeps snapshots on older records and applies the current mandatory set only on creation', async () => {
    const { db } = database();
    await expect(checkType(db, undefined, [])).rejects.toThrow();
    await expect(checkType(db, 'Tree work', [])).rejects.toThrow();
    await expect(checkType(db, 'Tree work', ['trees', 'extra'])).resolves.toEqual(['trees']);
    const prior = { ...record, intake: { typeName: 'Old', typeRequired: ['a'] } } as RecordRow;
    await expect(checkType(db, 'Old', ['a'], prior)).resolves.toEqual(['a']);
    await expect(checkType(db, 'Old', [], prior)).rejects.toThrow();
    await expect(checkType(db, undefined, [], { ...record, intake: {} } as RecordRow)).resolves.toEqual([]);
  });
  it('stores integer pence and rejects fractional minutes, invalid crew and negative costs', () => {
    expect(estimateAmount('15.10')).toBe(1510);
    expect(estimateAmount('0')).toBe(0);
    expect(estimateAmount('')).toBeNull();
    for (const patch of [{ amount: estimateAmount('10.111') }, { amount: -1 }, { travel: 0.1 }, { site: -2 }, { crew: 0 }])
      expect(estimateSchema.safeParse({ ...blankEstimate, ...patch }).success).toBe(false);
  });
  it('requires a current grant and assignment, or authorised office access', async () => {
    const { db, query } = database();
    expect(await estimateAccess(db, office, false)).toBe(false);
    expect(await estimateAccess(db, office, true)).toBe(true);
    expect(await estimateAccess(database([]).db, field, true)).toBe(false);
    for (const row of [{ ...record, people: [] }, { ...record, status: 'Complete' as const }])
      await expect(recordEstimate(db, field, row, blankEstimate, false)).rejects.toMatchObject({ status: 403 });
    await expect(recordEstimate(database([]).db, field, record, blankEstimate, false)).rejects.toMatchObject({ status: 403 });
    await recordEstimate(db, field, record, { ...blankEstimate, amount: 4025 }, false);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO enquiries.estimates'), [id,id,4025,null,null,null,'']);
  });
});
