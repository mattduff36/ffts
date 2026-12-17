import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  photoAccess,
  photoKey,
  showCurrentPhotos,
  savePhoto,
  prepareUpload,
  describePhotos,
} from '@/lib/server/workbook-photos';
import type { WorkbookRun } from '@/lib/workbooks/model';
import type { FinanceDb } from '@/lib/server/job-finance-db';
vi.mock('@/lib/server/workbooks-access', () => ({
  PilotError: class extends Error {
    constructor(
      message: string,
      readonly status = 400,
    ) {
      super(message);
    }
  },
}));
const actor = { id: 'crew', manager: false, admin: false };
const key = photoKey('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', 'sample');
const image = {
  id: 'sample',
  name: 'original.jpg',
  caption: '',
  src: 'data:image/jpeg;base64,/9j/abc',
};
const run = {
  id: key.run,
  stage: 'assessment',
  answers: { _assessment: [{ riskPhoto1: [{ ...image }] }] },
} as unknown as WorkbookRun;
const versions = [
  {
    version: 1,
    author: 'original',
    fingerprint: createHash('sha256').update(image.src).digest('hex'),
    object_path: 'private',
  },
];
const expose = (r: WorkbookRun) => r;
function mockDb(...responses: unknown[][]) {
  const query = vi.fn(async () => ({ rows: responses.shift() || [] }));
  return { db: { query } as unknown as FinanceDb, query };
}
describe('workbook photo privacy and versions', () => {
  it('rejects invalid identifiers before looking up a storage path', () => {
    expect(() => photoKey(key.run, '../private')).toThrow();
    expect(() => photoKey('unknown', key.photo)).toThrow();
  });
  it('scopes access to visible answers, including day-of-work risk photos', async () => {
    const { db } = mockDb([{ body: run }], versions);
    const state = await photoAccess(db, actor, key, expose);
    expect(state.existing).toEqual(image);
    const descriptor = describePhotos(key, state.versions)[0];
    expect(descriptor.url).toContain('version=1');
    expect(descriptor).not.toHaveProperty('object_path');
  });
  it('denies access to a hidden survey photo even with known id', async () => {
    const { db } = mockDb([{ body: run }], versions);
    await expect(photoAccess(db, actor, key, (r) => ({ ...r, answers: {} }))).rejects.toMatchObject(
      { status: 404 },
    );
  });
  it('does not allow another user to read private pending uploads', async () => {
    const { db } = mockDb([{ body: { ...run, answers: {} } }], versions);
    await expect(photoAccess(db, actor, key, expose)).rejects.toMatchObject({ status: 404 });
  });
  it('rejects stale changes before storing an object', async () => {
    const { db, query } = mockDb([{ body: run }], versions);
    await expect(
      savePhoto(db, actor, key, expose, 0, {
        bytes: Buffer.alloc(0),
        thumbnail: '',
        format: 'jpeg',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('keeps the historical side unchanged while projecting the newest live version', async () => {
    const { db } = mockDb([{ ready: true }], [{ i: 1, thumbnail: 'updated' }]);
    const live = structuredClone(run);
    await showCurrentPhotos(db, [live]);
    expect(live.answers._assessment[0].riskPhoto1).toEqual([{ ...image, src: 'updated' }]);
    expect(run.answers._assessment[0].riskPhoto1).toEqual([image]);
  });
  it('supports installations before migration', async () => {
    const { db, query } = mockDb([{ ready: false }]);
    await showCurrentPhotos(db, [run]);
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid image bytes even with a plausible MIME type', async () => {
    const form = new FormData();
    form.set('file', new Blob(['fake'], { type: 'image/jpeg' }), 'fake.jpg');
    await expect(prepareUpload(actor, key, form)).rejects.toThrow(/valid JPG/);
  });
});

const upload = vi.hoisted(() => vi.fn(async () => ({ error: null })));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ storage: { from: () => ({ upload }) } }),
}));

it('archives a legacy original before recording the first edit, leaving the signed body unchanged', async () => {
  const { db, query } = mockDb([{ body: { ...run, stage: 'complete' } }], [], [], [], [{version:1, name:'Editor'}, {version:0}]);
  const form = new FormData();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  form.set('file',new Blob([new Uint8Array(png)], {type:'image/png'}), 'test.png');
  const edited = await prepareUpload(actor, key, form);
  const saved = await savePhoto(db, actor, key, expose, 0, edited);
  expect(saved.versions.map(v => v.version)).toEqual([1,0]);
  expect(saved.thumbnail).toMatch(/^data:image\/jpeg;base64,/);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO workbooks_pilot.photo_versions'),
      [run.id, key.photo, 0, null, null, image.src, expect.any(String)]);
  expect(query).not.toHaveBeenCalledWith(expect.stringMatching(/(?:UPDATE|DELETE FROM) workbooks_pilot.runs/),expect.anything());
  expect(upload).toHaveBeenCalledWith(expect.stringContaining(key.run),png,{contentType:'image/png', upsert:false});
});
