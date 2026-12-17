/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from 'vitest';
import { fetchUserDirectory } from '@/lib/client/user-directory';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('shares matching directory reads only for the same identity, scope and freshness window', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => Response.json({ users: [] }));
  vi.stubGlobal('fetch', fetcher);
  const user = {};
  const options = { module: 'inspections' as const, limit: 200 };
  await Promise.all([fetchUserDirectory(options, user), fetchUserDirectory(options, user)]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await fetchUserDirectory(options, {});
  await fetchUserDirectory({ ...options, module: 'timesheets' }, user);
  window.dispatchEvent(new Event('avs:view-as-change'));
  await fetchUserDirectory(options, user);
  expect(fetcher).toHaveBeenCalledTimes(4);
  vi.advanceTimersByTime(15_001);
  await fetchUserDirectory(options, user);
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it('does not cache access failures', async () => {
  const fetcher = vi.fn(async () => Response.json({ users: [] }))
    .mockResolvedValueOnce(Response.json({ error: 'Forbidden' }, { status: 403 }));
  vi.stubGlobal('fetch', fetcher);
  const user = {};
  await expect(fetchUserDirectory({ limit: 200 }, user)).rejects.toMatchObject({ status: 403 });
  expect(await fetchUserDirectory({ limit: 200 }, user)).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
