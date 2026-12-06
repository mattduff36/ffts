import { test } from '@playwright/test';
import { runWorkbookPilotJourney } from './workbooks-pilot-journey';

test('private site survey becomes a dated visit pack and a completed job sheet', async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  await runWorkbookPilotJourney(browser, testInfo.outputDir);
});
