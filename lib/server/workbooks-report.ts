import 'server-only';
import type { FinanceDb } from './job-finance-db';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { createSheet, defaultSettings } from '@/lib/workbooks/outputs';

export async function archiveWorkbookReport(
  db: FinanceDb,
  run: WorkbookRun,
  audience: 'customer' | 'internal'
) {
  const pref = (await db.query('SELECT version,body FROM workbooks_pilot.settings WHERE id'))
    .rows[0];
  const key = [run.id, run.revision, audience, pref?.version ?? 0].join('_');
  const previous = (await db.query('SELECT bytes FROM workbooks_pilot.issued WHERE key=$1', [key]))
    .rows[0];
  if (previous) return previous.bytes as Uint8Array;
  const [{ renderToBuffer }, { JobSheetPdf }] = await Promise.all([
    import('@react-pdf/renderer'),
    import('@/lib/workbooks/JobSheetPdf'),
  ]);
  const bytes = await renderToBuffer(
    JobSheetPdf({ sheet: createSheet(run, pref?.body ?? defaultSettings, audience) })
  );
  await db.query(
    'INSERT INTO workbooks_pilot.issued(key,bytes,run_id,revision,audience) VALUES($1,$2,$3,$4,$5)',
    [key, bytes, run.id, run.revision, audience]
  );
  return bytes;
}
