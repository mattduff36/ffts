import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDirectoryLists, readDirectory } from '@/lib/client/directory-list';

const access = { module_name: 'customers', list_scope: 'a', expires_at: null };
const read = (scope = access, reuse = true, first = false, offset = 0) =>
  readDirectory('/api/customers', 'customers', scope, reuse, first, offset);

describe('sensitive directory pages', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ customers: [{ id: 'a' }], pagination: { has_more: false } })));
  });
  afterEach(() => {
    clearDirectoryLists();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('coalesces concurrent loads, shares complete pages and bypasses on refresh', async () => {
    await Promise.all([read(), read()]);
    await read(access, true, true);
    expect(fetch).toHaveBeenCalledTimes(1);
    await read(access, false);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(15001);
    await read();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('isolates scopes, expiry, modules and offsets', async () => {
    await read();
    await read({ ...access, list_scope: 'b' });
    await read({ ...access, module_name: 'quotes' });
    await readDirectory('/api/customers', 'customers', { ...access, expires_at: '2000-01-01' }, true);
    await read(access, true, true, 50);
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(fetch).toHaveBeenLastCalledWith('/api/customers?limit=50&offset=50', { cache: 'no-store' });
  });
  it('does not treat a partial page as a complete directory', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ customers: [], pagination: { has_more: true } }));
    await read(access, true, true);
    await read();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('evicts failed reads', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'locked' }, { status: 428 }));
    await expect(read()).rejects.toThrow('locked');
    await read();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
