import { describe, expect, it } from 'vitest';
import { workbooksAvailable } from '@/lib/workbooks/availability';

describe('hosted Workbooks availability', () => {
  it('enables the deployed production application', () => {
    expect(workbooksAvailable({ VERCEL: '1', VERCEL_ENV: 'production' })).toBe(true);
  });
  it('keeps previews, incomplete local environments and mixed hosted/development configurations closed', () => {
    for (const env of [
      {},
      { VERCEL: '1', VERCEL_ENV: 'preview' },
      { VERCEL: '1', VERCEL_ENV: 'production', FFTS_DATA_ENVIRONMENT: 'development' },
    ]) {
      expect(workbooksAvailable(env)).toBe(false);
    }
  });
});
