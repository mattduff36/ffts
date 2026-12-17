import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { draftMatchesRun, validDraftCursor, validDraftValue, type WorkbookPrivateDraft } from '@/lib/workbooks/run-draft';
import { validDesignerDraft } from '@/lib/workbooks/designer-draft';
import { validateTemplate } from '@/lib/workbooks/template';
import type { Actor } from '@/lib/server/workbooks-access';

vi.mock('@/lib/server/workbooks-store', () => ({ syncVisits: vi.fn(), forCrew: vi.fn((run) => run) }));
import { forCrew, syncVisits } from '@/lib/server/workbooks-store';
import { getRunDraft, writeRunDraft } from '@/lib/server/workbooks-run-drafts';
import { advanceDesignerDraft, checkDesignerDraft, lockDesignerDraft } from '@/lib/server/workbooks-designer-drafts';

const actor: Actor = { id: 'person', admin: false, manager: true };
const run: WorkbookRun = {
  id: '11111111-1111-4111-8111-111111111111', revision: 4, title: 'Synthetic workbook',
  customer: 'Customer', customerId: 'customer', site: 'Site', siteId: 'site', address: '', contact: '',
  assignedTo: actor.id, quoteId: '', quoteRef: '', visitId: 'visit', visitDate: '2026-12-17',
  createdAt: '', updatedAt: '', stage: 'survey', outcome: '', answers: {},
  template: { id: 'template', version: 1, name: 'Template', sections: [
    { id: 'site', title: 'Site', fields: [
      { id: 'name', label: 'Name', type: 'text', required: true },
      { id: 'private', label: 'Private cost', type: 'cost', audience: 'internal' },
    ] },
  ] },
};
function database(options: { accessible?: boolean; draft?: WorkbookPrivateDraft | null; owner?: string } = {}) {
  let draft = options.draft ?? null;
  const query = vi.fn(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('SELECT body,owner_id')) return { rows: options.accessible === false ? [] : [{ body: run, owner_id: options.owner ?? actor.id }] };
    if (sql.includes('FROM workbooks_pilot.run_drafts')) return { rows: draft ? [structuredClone(draft)] : [] };
    if (sql.includes('INSERT INTO workbooks_pilot.run_drafts')) {
      draft = { version: Number(args[2]), revision: Number(args[3]), stage: args[4] as WorkbookRun['stage'],
        templateVersion: Number(args[5]), value: args[6] as WorkbookPrivateDraft['value'],
        cursor: args[7] as WorkbookPrivateDraft['cursor'], updatedAt: '2026-12-17T00:00:00Z' };
    }
    return { rows: [] };
  });
  return { db: { query } as never, query };
}
const input = () => ({
  action: 'save', id: run.id, version: 0, revision: run.revision, stage: run.stage,
  templateVersion: run.template.version, value: { answers: { site: [{ name: '' }] }, outcome: '' },
  cursor: { sectionId: 'site', scrollTop: 120 },
});

beforeEach(() => { vi.clearAllMocks(); });

describe('private workbook draft boundaries', () => {
  it('accepts incomplete answer values but rejects workflow properties and malformed positions', () => {
    expect(validDraftValue(input().value)).toBe(true);
    expect(validDraftValue({ ...input().value, stage: 'complete' })).toBe(false);
    expect(validDraftValue({ ...input().value, answers: { site: 'bad' } })).toBe(false);
    expect(validDraftValue({ ...input().value, answers: JSON.parse('{"__proto__":[]}') })).toBe(false);
    expect(validDraftCursor({ sectionId: 'site', scrollTop: -1 })).toBe(false);
    expect(validDraftCursor({ sectionId: 'site', scrollTop: Infinity })).toBe(false);
  });
  it('checks current access before reading a user-scoped private draft', async () => {
    const { db, query } = database({ accessible: false });
    await expect(getRunDraft(db, actor, run.id)).rejects.toMatchObject({ status: 404 });
    expect(syncVisits).toHaveBeenCalledWith(db, actor);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('assigned_to=$3 OR ($4 AND owner_id=$3)');
    expect(query.mock.calls[0][1]).toEqual([run.id, false, actor.id, true]);
  });
  it('saves incomplete private edits under the actor/run lock without an official revision or event', async () => {
    const { db, query } = database();
    const result = await writeRunDraft(db, actor, { ...input(), value: {
      answers: { site: [{ name: '', injected: 'drop' }], _assessment: [{ conditions: 'drop' }] }, outcome: '',
    } });
    expect(result.draft).toMatchObject({ version: 1, revision: 4, value: { answers: { site: [{ name: '' }] } } });
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE');
    const writes = query.mock.calls.filter(([sql]) => /INSERT|UPDATE|DELETE/.test(sql) && !sql.includes('FOR UPDATE'));
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toContain('INSERT INTO workbooks_pilot.run_drafts');
    expect(writes[0][1]?.slice(0, 2)).toEqual([actor.id, run.id]);
    expect(query.mock.calls.filter(([sql]) => sql.includes('FROM workbooks_pilot.run_drafts'))
      .every(([, args]) => args?.[0] === actor.id && args?.[1] === run.id)).toBe(true);
  });
  it.each([
    { revision: 3 }, { stage: 'assessment' }, { templateVersion: 2 }, { version: 1 },
  ])('rejects stale input %j without writing', async (patch) => {
    const { db, query } = database();
    await expect(writeRunDraft(db, actor, { ...input(), ...patch })).rejects.toMatchObject({ status: 409 });
    expect(query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
  });
  it('keeps discard as a versioned tombstone so a late save cannot resurrect it', async () => {
    const { db } = database();
    const discarded = await writeRunDraft(db, actor, { action: 'discard', id: run.id, version: 0 });
    expect(discarded.draft).toMatchObject({ version: 1, value: null });
    await expect(writeRunDraft(db, actor, input())).rejects.toMatchObject({ status: 409 });
  });
  it('filters both recovered and written survey fields using current access', async () => {
    vi.mocked(forCrew).mockReturnValueOnce({ ...run, template: {
      ...run.template, sections: [{ ...run.template.sections[0], fields: [run.template.sections[0].fields[0]] }],
    } });
    const { db } = database({ owner: 'other-manager' });
    const saved = await writeRunDraft(db, actor, { ...input(), value: {
      answers: { site: [{ name: 'Visible', private: 'not accessible' }] }, outcome: '',
    } });
    expect(saved.draft?.value?.answers.site).toEqual([{ name: 'Visible' }]);
    expect(draftMatchesRun(saved.draft!, run)).toBe(true);
    expect(draftMatchesRun(saved.draft!, { ...run, revision: 5 })).toBe(false);
    vi.mocked(forCrew).mockReturnValueOnce({ ...run, template: { ...run.template, sections: [] } });
    expect((await getRunDraft(db, actor, run.id)).draft?.value?.answers).toEqual({});
  });
});

describe('private Designer draft versions', () => {
  it('accepts unfinished labels, answer lists and branches only as drafts', () => {
    const unfinished = { ...run.template, name: '', sections: [{ id: 'site', title: '', fields: [
      { id: 'question', label: '', type: 'choice', options: [''], condition: { fieldId: '', equals: '' } },
    ] }] };
    expect(validDesignerDraft(unfinished)).toBe(true);
    expect(validateTemplate(unfinished).length).toBeGreaterThan(0);
    expect(validDesignerDraft({ ...unfinished, sections: [{ ...unfinished.sections[0], fields: [{ id: 'x', label: '', type: 'execute' }] }] })).toBe(false);
  });
  it('serializes actor-scoped version checks and normalizes discarded cursor metadata', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ version: 2, cursor: {} }] });
    expect(await lockDesignerDraft({ query } as never, actor.id)).toEqual({ version: 2, cursor: null });
    expect(query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
    expect(query.mock.calls[1][1]).toEqual([actor.id]);
    query.mockResolvedValue({ rows: [{ version: 2, cursor: {} }] });
    await expect(checkDesignerDraft({ query } as never, actor.id, 1)).rejects.toMatchObject({ status: 409 });
    query.mockResolvedValue({ rows: [] });
    expect(await advanceDesignerDraft({ query } as never, actor.id, 2, { sectionId: 'site', fieldId: 'name', scrollTop: 30 })).toBe(3);
    expect(query.mock.lastCall?.[1]).toEqual([actor.id, 3, { sectionId: 'site', fieldId: 'name', scrollTop: 30 }]);
  });
});
