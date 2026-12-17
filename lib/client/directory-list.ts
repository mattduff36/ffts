import { createContext } from 'react';
import { fetchAllPaginatedItems } from '@/lib/client/paginated-fetch';

export interface DirectoryAccess {
  module_name: string;
  list_scope?: string;
  expires_at: string | null;
}
export const DirectoryScope = createContext<DirectoryAccess | null>(null);

const entries = new Map<string, { key: string; expires: number; value: Promise<unknown> }>();
const ttl = 15_000;

export function clearDirectoryLists() {
  entries.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', clearDirectoryLists);
  window.addEventListener('ffts:scheduling-panel-locked', clearDirectoryLists);
  window.addEventListener('ffts:scheduling-panel-saved', clearDirectoryLists);
}

// Only an active gate for this specific resource can opt in. Embedded customer
// lookups in the quote editor must still pass the customer API's own checks.
export function readDirectory<T>(
  endpoint: string, resource: string, access: DirectoryAccess | null,
  reuse: boolean, firstPageOnly = false, offset = 0,
) {
  const read = () => fetchAllPaginatedItems<T>(endpoint, resource, {
    limit: resource === 'customers' || firstPageOnly ? 50 : 250,
    firstPageOnly, offset,
  });
  if (!reuse) clearDirectoryLists();
  const now = Date.now();
  const expires = Math.min(now + ttl, access?.expires_at ? Date.parse(access.expires_at) : Infinity);
  if (!access?.list_scope || access.module_name !== resource || !(expires > now)) return read();
  const key = JSON.stringify([access.list_scope, endpoint, firstPageOnly, offset]);
  const current = entries.get(key);
  if (current && current.expires > now) return current.value as ReturnType<typeof read>;
  const entry = { key, expires, value: read() };
  const discard = () => { if (entries.get(key) === entry) entries.delete(key); };
  entries.set(key, entry);
  entry.value.then(result => {
    if (entries.get(key) !== entry) return;
    // A short directory fits in one response, shared by both list modes.
    if (!offset && (firstPageOnly || result.items.length <= 50) && !result.firstPagePayload?.pagination?.has_more) {
      const alias = JSON.stringify([access.list_scope, endpoint, !firstPageOnly, offset]);
      if (!entries.has(alias)) {
        entries.set(alias, entry);
        setTimeout(() => { if (entries.get(alias) === entry) entries.delete(alias); }, expires - now);
      }
    }
  }, discard);
  setTimeout(discard, expires - now);
  return entry.value;
}
