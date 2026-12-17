import { describe, expect, it, vi } from 'vitest';
import { readPilot, readWorkbookCards, readWorkbookFollowups, readWorkbookSites, syncVisits } from '@/lib/server/workbooks-store';
import type { FinanceDb } from '@/lib/server/job-finance-db';

vi.mock('server-only', () => ({}));
const actor = { id: 'employee', admin: false, manager: false };
const database = () => {
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [] as unknown[], rowCount: 0 }));
  return { query, db: { query } as unknown as FinanceDb };
};

describe('Workbook read projections', () => {
  it('reconciles visits, scopes by actor and pages a narrow result, with no detail hydration', async () => {
    const { db, query } = database();
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: Array.from({ length: 41 }, (_, id) => ({ id })), rowCount: 41 });
    const result = await readWorkbookCards(db, actor, new URLSearchParams('page=2&search=A%25&site=S&quote=Q'));
    expect(result.cards).toHaveLength(40);
    expect(result.more).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE');
    const [sql, values] = query.mock.calls[1];
    expect(sql).toContain("assigned_to=$1 AND body->>'stage'<>'survey'");
    expect(sql).toContain("($3 OR ($2 AND owner_id=$1)) AND body->>'quoteId'=$4");
    expect(sql).not.toMatch(/answers|template|photos|routing/);
    expect(values).toEqual(['employee', false, false, 'Q', 'S', 'A%', 41, 80]);
  });

  it('rejects a crew directory request and inaccessible run without retrying the full list', async () => {
    const { db, query } = database();
    await expect(readWorkbookSites(db, actor)).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
    const id = '12345678-1234-1234-1234-123456789012';
    await expect(readPilot(db, actor, id)).rejects.toMatchObject({ status: 404 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][1]).toEqual(['employee', false, false, id]);
  });

  it('preserves older unresolved safety actions without loading answers or routing data', async () => {
    const { db, query } = database();
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 'r', safetyChecks: [
        { status: 'open', risk: 'Wind', visitId: 'v', date: '2026-01-01', fieldId: 'f' },
        { status: 'resolved' },
      ] }], rowCount: 1 });
    const result = await readWorkbookFollowups(db, actor);
    expect(result.events.map(e => e.key)).toEqual(['safety:r:v:2026-01-01:f']);
    expect(result.people).toEqual([]);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('checks two crews in one query and keeps days separate', async () => {
    const { db, query } = database();
    const rows = ['d1', 'd2'].map(date => ({ date, body: { visitDate: date, visitId: 'v', assessmentCrew: [date] } }));
    query.mockResolvedValueOnce({ rows, rowCount: 2 })
      .mockResolvedValueOnce({ rows: rows.map(({ date }) => ({ visit: 'v', day: date, id: date })), rowCount: 2 });
    await syncVisits(db, actor);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][1]).toEqual([['v', 'v'], ['d1', 'd2']]);
  });
});
