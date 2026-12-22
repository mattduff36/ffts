import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { FinanceDb } from '@/lib/server/job-finance-db';
import { PilotError, type Actor } from '@/lib/server/workbooks-access';
import type { WorkbookRun } from '@/lib/workbooks/model';
import type { GalleryPhoto } from '@/lib/workbooks/validation';
import { createAdminClient } from '@/lib/supabase/admin';

const bucket = () => createAdminClient().storage.from('workbook-photos');
const fingerprint = (src: string) => createHash('sha256').update(src).digest('hex');
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
type Version = {
  version: number;
  name: string | null;
  created: Date;
  author: string | null;
  object_path: string | null;
  fingerprint: string;
  thumbnail: string;
};
type Key = { run: string; photo: string };
export function photoKey(run: unknown, photo: unknown): Key {
  if (
    typeof run !== 'string' ||
    !uuid.test(run) ||
    typeof photo !== 'string' ||
    !/^[\w-]{1,96}$/.test(photo)
  )
    throw new PilotError('Choose a workbook photo.');
  return { run: run.toLowerCase(), photo };
}

function photos(value: unknown): GalleryPhoto[] {
  if (!value || typeof value !== 'object') return [];
  if (
    'id' in value &&
    'src' in value &&
    typeof value.id === 'string' &&
    typeof value.src === 'string' &&
    value.src.startsWith('data:image/jpeg;base64,')
  )
    return [value as GalleryPhoto];
  return Object.values(value).flatMap(photos);
}

export async function showCurrentPhotos(db: FinanceDb, runs: WorkbookRun[], enquiry = false) {
  const table = enquiry ? 'enquiries.photo_versions' : 'workbooks_pilot.photo_versions';
  const items = runs.flatMap((run) => photos(run.answers).map((p) => ({ run: run.id, p })));
  if (!items.length) return;
  // An older hosted installation may not yet have received the migration.
  if (
    !(await db.query("SELECT to_regclass('workbooks_pilot.photo_versions') AS ready")).rows[0]
      ?.ready
  )
    return;
  const rows = (
    await db.query<{ i: number; thumbnail: string }>(
      `
 SELECT key.i::integer,latest.thumbnail
 FROM unnest($1::uuid[],$2::text[],$3::text[]) WITH ORDINALITY AS key(run,photo,hash,i)
 JOIN LATERAL (SELECT thumbnail FROM ${table} v
 WHERE v.run_id=key.run AND v.photo_id=key.photo ORDER BY version DESC LIMIT 1) latest ON true
 WHERE EXISTS (SELECT 1 FROM ${table} v WHERE v.run_id=key.run AND v.photo_id=key.photo AND v.fingerprint=key.hash)`,
      [items.map((x) => x.run), items.map((x) => x.p.id), items.map((x) => fingerprint(x.p.src))],
    )
  ).rows;
  for (const row of rows) items[row.i - 1].p.src = row.thumbnail;
}

export async function photoAccess(
  db: FinanceDb,
  actor: Actor,
  key: Key,
  crew: (run: WorkbookRun) => WorkbookRun,
  write = false,
) {
  const { run, photo } = key;
  const row = (
    await db.query<{ body: WorkbookRun; owner_id: string }>(
      `
 SELECT body,owner_id FROM workbooks_pilot.runs WHERE id=$1 AND
 ($2 OR ($3 AND owner_id=$4) OR (assigned_to=$4 AND body->>'stage'<>'survey'))${write ? ' FOR UPDATE' : ''}`,
      [run, actor.admin, actor.manager, actor.id],
    )
  ).rows[0];
  const deny = () => new PilotError('Photo unavailable.', 404);
  const enquiry = !row && (await db.query("SELECT to_regclass('enquiries.surveys') AS ready")).rows[0]?.ready
    ? await (await import('./enquiries-access')).surveyAccess(db, actor, run, write)
    : null;
  const body = row?.body ?? enquiry?.body;
  if (!body) throw deny();
  const table = enquiry ? 'enquiries.photo_versions' : 'workbooks_pilot.photo_versions';
  const visible = (enquiry ? actor.manager : actor.admin || (actor.manager && row.owner_id === actor.id))
    ? body : crew(body);
  const existing = photos(visible.answers).find((p) => p.id === photo);
  const versions = (
    await db.query<Version>(
      `
 SELECT v.version,v.created,v.author,v.fingerprint,v.object_path,p.full_name AS name,
 CASE WHEN v.version=0 THEN v.thumbnail END AS thumbnail
 FROM ${table} v LEFT JOIN public.profiles p ON p.id=v.author
 WHERE v.run_id=$1 AND v.photo_id=$2 ORDER BY v.version DESC`,
      [run, photo],
    )
  ).rows;
  if (existing) {
    if (versions.length && !versions.some((v) => v.fingerprint === fingerprint(existing.src)))
      throw deny();
  } else {
    // Unsaved additions are private to their uploader until actually attached.
    if (
      photos(body.answers).some((p) => p.id === photo) ||
      enquiry?.frozen || ['complete', 'stopped'].includes(body.stage) ||
      (versions.length && versions.at(-1)?.author !== actor.id)
    )
      throw deny();
  }
  return { existing, versions, table, frozen: enquiry?.frozen };
}
export function describePhotos(key: Key, versions: Version[]) {
  return versions.map((v) => ({
    version: v.version,
    author: v.version === 0 ? 'Original image' : v.name || 'Workbook user',
    created: v.created,
    url: '/api/workbooks/photos?' + new URLSearchParams({ ...key, version: String(v.version) }),
  }));
}
export async function readPhoto(versions: Version[], version: number) {
  const item = versions.find((v) => v.version === version);
  if (!item) throw new PilotError('Photo unavailable.', 404);
  if (item.version === 0)
    return new Blob([new Uint8Array(Buffer.from(item.thumbnail.split(',')[1], 'base64'))], {
      type: 'image/jpeg',
    });
  const { data, error } = await bucket().download(item.object_path!);
  if (error || !data) throw new PilotError('Unable to download this photo. Please retry.', 502);
  return data;
}
function stagePath(actor: Actor, key: Key, id: string) {
  return 'incoming/' + actor.id + '/' + key.run + '/' + key.photo + '/' + id;
}
export async function signPhoto(actor: Actor, key: Key) {
  const id = randomUUID(),
    path = stagePath(actor, key, id);
  const { data, error } = await bucket().createSignedUploadUrl(path);
  if (error || !data) throw new PilotError('Could not prepare a secure photo upload.', 502);
  return { id, path, token: data.token };
}
export async function prepareUpload(actor: Actor, key: Key, form: FormData) {
  const incoming = form.get('incoming');
  let file = form.get('file');
  if (typeof incoming === 'string' && uuid.test(incoming)) {
    const path = stagePath(actor, key, incoming);
    const { data, error } = await bucket().download(path);
    if (error || !data) throw new PilotError('Upload incomplete. Select the photo again.');
    file = new File([data], 'image', { type: data.type });
    await bucket().remove([path]);
  }
  if (!(file instanceof Blob) || !file.size || file.size > 25 * 1024 * 1024)
    throw new PilotError('Choose a photo up to 25 MB.');
  const bytes = Buffer.from(await file.arrayBuffer());
  try {
    const image = sharp(bytes, { limitInputPixels: 65000000, failOn: 'error' });
    const { format, pages } = await image.metadata();
    if (!format || !['jpeg', 'png', 'webp'].includes(format) || (pages ?? 1) > 1) throw Error();
    const jpeg = await image
      .rotate()
      .resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toBuffer();
    const thumbnail = 'data:image/jpeg;base64,' + jpeg.toString('base64');
    if (thumbnail.length > 560000) throw Error();
    return { bytes, thumbnail, format };
  } catch {
    throw new PilotError('Choose a valid JPG, PNG or WebP photograph.');
  }
}
export async function savePhoto(
  db: FinanceDb,
  actor: Actor,
  key: Key,
  crew: (run: WorkbookRun) => WorkbookRun,
  version: number,
  upload: Awaited<ReturnType<typeof prepareUpload>>,
) {
  const { versions, existing, table } = await photoAccess(db, actor, key, crew, true);
  if ((versions[0]?.version ?? 0) !== version)
    throw new PilotError(
      'This image has changed. Reopen it to review the latest version before editing.',
      409,
    );
  const path = key.run + '/' + key.photo + '/' + randomUUID() + '.' + upload.format;
  const insert = async (n: number, src: string, objectPath: string | null, user: string | null) => {
    await db.query(
      `INSERT INTO ${table}(run_id,photo_id,version,author,object_path,thumbnail,fingerprint)
 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [key.run, key.photo, n, user, objectPath, src, fingerprint(src)],
    );
  };
  if (!versions.length && existing) await insert(0, existing.src, null, null);
  await insert(version + 1, upload.thumbnail, path, actor.id);
  const latest = (
    await db.query<Version>(
      `SELECT v.version,v.created,v.author,p.full_name AS name FROM ${table} v
 LEFT JOIN public.profiles p ON p.id=v.author WHERE v.run_id=$1 AND v.photo_id=$2 ORDER BY v.version DESC`,
      [key.run, key.photo],
    )
  ).rows;
  const { error } = await bucket().upload(path, upload.bytes, {
    contentType: 'image/' + upload.format,
    upsert: false,
  });
  if (error)
    throw new PilotError('Photo upload failed. Your edits are still here. Please retry.', 502);
  return { versions: describePhotos(key, latest), thumbnail: upload.thumbnail };
}
