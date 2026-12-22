import { NextResponse } from 'next/server';
import { withFinanceDb, type FinanceDb } from '@/lib/server/job-finance-db';
import { localMutation, pilotActor, pilotFailure, PilotError } from '@/lib/server/workbooks-access';
import { forCrew } from '@/lib/server/workbooks-store';
import {
  describePhotos,
  photoAccess,
  photoKey,
  prepareUpload,
  readPhoto,
  savePhoto,
  signPhoto,
} from '@/lib/server/workbook-photos';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
async function available(db: FinanceDb) {
  return Boolean(
    (await db.query("SELECT to_regclass('workbooks_pilot.photo_versions') AS ready")).rows[0]
      ?.ready,
  );
}
const unavailable = () => NextResponse.json({ available: false, versions: [] }, { headers });
export async function GET(req: Request) {
  try {
    const actor = await pilotActor();
    const q = new URL(req.url).searchParams,
      key = photoKey(q.get('run'), q.get('photo'));
    const state = await withFinanceDb(
      async (db) => ((await available(db)) ? photoAccess(db, actor, key, forCrew) : null),
      true,
    );
    if (!state) return unavailable();
    if (!q.has('version'))
      return NextResponse.json(
        { available: true, versions: describePhotos(key, state.versions) },
        { headers },
      );
    const file = await readPhoto(state.versions, Number(q.get('version')));
    return new Response(file.stream(), {
      headers: {
        ...headers,
        'Content-Type': file.type,
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch (e) {
    return pilotFailure(e);
  }
}
export async function POST(req: Request) {
  try {
    localMutation(req);
    const actor = await pilotActor();
    if (Number(req.headers.get('content-length')) > 4400000)
      throw new PilotError('Use a secure upload for large images.', 413);
    const form = await req.formData(),
      key = photoKey(form.get('run'), form.get('photo'));
    const version = Number(form.get('baseVersion'));
    if (!form.has('baseVersion') || !Number.isSafeInteger(version) || version < 0)
      throw new PilotError('Invalid image version.');
    const state = await withFinanceDb(
      async (db) => ((await available(db)) ? photoAccess(db, actor, key, forCrew) : null),
      true,
    );
    if (!state) return unavailable();
    if (state.frozen) throw new PilotError('This survey is read-only.', 409);
    if ((state.versions[0]?.version ?? 0) !== version)
      throw new PilotError('Another edit was saved. Reopen this image to review it.', 409);
    if (form.get('sign') === 'yes')
      return NextResponse.json(await signPhoto(actor, key), { headers });
    const upload = await prepareUpload(actor, key, form);
    return NextResponse.json(
      await withFinanceDb((db) => savePhoto(db, actor, key, forCrew, version, upload)),
      { headers },
    );
  } catch (e) {
    return pilotFailure(e);
  }
}
