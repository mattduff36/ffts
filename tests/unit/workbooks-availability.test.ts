import { describe, expect, it } from 'vitest';
import { workbooksAvailable } from '@/lib/workbooks/availability';

describe('hosted Workbooks availability', () => {
  it('enables the deployed production application', () => {
    expect(workbooksAvailable({ NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'production' })).toBe(true);
  });
  it('enables only the designated development preview with hosted settings', () => {
    const preview = { NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/dev' } as const;
    expect(workbooksAvailable(preview)).toBe(true);
    expect(workbooksAvailable({ ...preview, VERCEL_GIT_COMMIT_REF: 'other' })).toBe(false);
    expect(workbooksAvailable({ ...preview, FFTS_DATA_ENVIRONMENT: 'development' })).toBe(false);
  });
  it('keeps other previews, incomplete local environments and mixed hosted/development configurations closed', () => {
    for (const env of [
      {},
      { VERCEL: '1', VERCEL_ENV: 'preview' },
      { VERCEL: '1', VERCEL_ENV: 'production', FFTS_DATA_ENVIRONMENT: 'development' },
    ]) {
      expect(workbooksAvailable({ NODE_ENV: 'test', ...env })).toBe(false);
    }
  });
});
