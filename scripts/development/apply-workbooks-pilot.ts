import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';

async function main() {
  const env = { ...dotenv.parse(fs.readFileSync('.env.development.local')), ...process.env };
  const client = new pg.Client(developmentPgOptions(env));
  await client.connect();
  try {
    await client.query(fs.readFileSync(path.resolve('supabase/migrations/20261206220000_workbooks.sql'),'utf8'));
    await client.query(
      fs.readFileSync(path.resolve('scripts/development/workbooks-schema.sql'), 'utf8')
    );
    const fixturePath = 'testsuite/.state/test-users.json';
    if (fs.existsSync(fixturePath)) {
      const fixtures = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as Record<
        string,
        { email: string }
      >;
      for (const role of ['admin', 'manager', 'employee']) {
        if (!fixtures[role]?.email) continue;
        await client.query(
          'INSERT INTO workbooks_pilot.test_people(profile_id) SELECT p.id FROM public.profiles p JOIN auth.users u ON u.id=p.id WHERE lower(u.email)=lower($1) AND p.is_placeholder ON CONFLICT DO NOTHING',
          [fixtures[role].email]
        );
      }
    }
    console.log('Private Workbooks schema ready on verified FFTS development database.');
  } finally {
    await client.end();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
