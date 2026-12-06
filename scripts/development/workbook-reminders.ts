import fs from 'node:fs';
import dotenv from 'dotenv';
import { requireDevelopmentTarget } from '../../lib/utils/development-target';

async function tick() {
  const env = { ...dotenv.parse(fs.readFileSync('.env.development.local')), ...process.env };
  const target = requireDevelopmentTarget(env);
  if (!env.CRON_SECRET) throw new Error('Development scheduler secret is missing.');
  const response = await fetch(target.appOrigin + '/api/workbooks/tick', {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: 'Bearer ' + env.CRON_SECRET },
  });
  if (!response.ok) throw new Error('Private reminder check failed (' + response.status + ').');
  const result = await response.json();
  return result.delivered;
}
async function main() {
  do {
    try {
      const count = await tick();
      if (count || !process.argv.includes('--watch'))
        console.log('Private workbook inbox reminders delivered:', count);
    } catch (error) {
      if (!process.argv.includes('--watch')) throw error;
      console.error('Private reminder check unavailable. Retrying in one minute.');
    }
    if (!process.argv.includes('--watch')) break;
    await new Promise((r) => setTimeout(r, 60000));
  } while (true);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
