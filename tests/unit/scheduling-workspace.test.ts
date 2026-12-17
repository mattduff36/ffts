import { describe, expect, it, vi, beforeEach } from 'vitest';
import { schedulingPanelForLink } from '@/lib/client/scheduling-panel-events';
import { matchesCustomer, matchesWorkspace } from '@/components/scheduling-panels/workspace-search';
import type { Customer } from '@/app/(dashboard)/customers/types';

const { actor, query, manager } = vi.hoisted(() => ({
  actor: vi.fn(),
  query: vi.fn(),
  manager: vi.fn(),
}));
vi.mock('@/lib/server/job-finance-db', () => ({
  withFinanceDb: (fn: (db: unknown) => unknown) => fn({ query }),
}));
vi.mock('@/lib/server/workbooks-access', () => ({
  pilotActor: actor,
  managerOnly: (user: { manager: boolean }) => {
    if (!user.manager) throw Error('Forbidden');
  },
  pilotFailure: () => new Response(null, { status: 403 }),
}));
vi.mock('@/lib/server/scheduling-auth', () => ({ requireSchedulingManagerAccess: manager }));
import { GET as workbookPreview } from '@/app/api/scheduling/workspace/route';
import { GET as jobHistory } from '@/app/api/scheduling/workspace/jobs/route';

describe('Scheduling workspace', () => {
  beforeEach(() => vi.clearAllMocks());
  it('opens the Workbooks side panel on Scheduling and respects new-tab gestures',()=>{
    const click={button:0,shiftKey:false,altKey:false,metaKey:false,ctrlKey:false,defaultPrevented:false};
    expect(schedulingPanelForLink('/scheduling','/workbooks',click)).toBe('workbooks');
    expect(schedulingPanelForLink('/scheduling','/workbooks',{...click,ctrlKey:true})).toBeNull();
    expect(schedulingPanelForLink('/dashboard','/workbooks',click)).toBeNull();
  });
  it('finds phone numbers, secondary contacts, site addresses and references without exact formatting', () => {
    const customer = {
      company_name: 'Trees',
      secondary_contacts: [{ name: 'Joe', phone: '01234 567890' }],
      sites: [{ address_line_1: 'The Pines', postcode: 'SW1A 1AA' }],
    } as unknown as Customer;
    for (const value of ['01234567890', 'JOE', 'SW1A1AA', 'the pines'])
      expect(matchesCustomer(value, customer)).toBe(true);
    expect(matchesCustomer('never', customer)).toBe(false);
    expect(matchesWorkspace('q123', 'Q-123')).toBe(true);
  });
  it('refuses employee access before loading private data', async () => {
    actor.mockResolvedValue({ manager: false });
    manager.mockResolvedValue({ allowed: false, status: 403 });
    expect((await workbookPreview()).status).toBe(403);
    expect((await jobHistory()).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
  it('uses actor-scoped read-only workbook summaries', async () => {
    actor.mockResolvedValue({ id: 'manager', manager: true, admin: false });
    query.mockResolvedValue({ rows: [{ id: 'run' }] });
    const res = await workbookPreview();
    expect(await res.json()).toEqual({ runs: [{ id: 'run' }] });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('assigned_to=$1'), ['manager', false]);
    expect(query.mock.calls[0][0]).not.toMatch(/insert|update\s|delete|answers/i);
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });
  it('reads scheduling history only after manager access', async () => {
    manager.mockResolvedValue({ allowed: true, userId: 'id' });
    query.mockResolvedValue({ rows: [] });
    expect(await (await jobHistory()).json()).toEqual({ jobs: [] });
    expect(query).toHaveBeenCalledOnce();
  });
});
