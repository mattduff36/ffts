import type { ModuleName } from '@/types/roles';
import { fetchAllPaginatedItems } from '@/lib/client/paginated-fetch';
import { createStatusError } from '@/lib/utils/http-error';

export interface DirectoryUserRole {
  id?: string | null;
  name?: string | null;
  display_name?: string | null;
  is_manager_admin?: boolean | null;
  is_super_admin?: boolean | null;
}

export interface DirectoryUserTeam {
  id?: string | null;
  name?: string | null;
}

export interface DirectoryUser {
  id: string;
  full_name: string | null;
  employee_id: string | null;
  super_admin?: boolean | null;
  annual_holiday_allowance_days?: number | null;
  role?: DirectoryUserRole | null;
  team?: DirectoryUserTeam | null;
  has_module_access?: boolean;
}

export interface FetchUserDirectoryOptions {
  includeRole?: boolean;
  includeAllowance?: boolean;
  includeDeleted?: boolean;
  ids?: string[];
  module?: ModuleName;
  context?: 'actions-assignment' | 'toolbox-talks-assignment';
  limit?: number;
  offset?: number;
}

// Directory choices are short lived and scoped to the authenticated user
// object, which is replaced by AuthProvider when it reloads session state.
// Never reuse results across different fields, visibility scopes or modules.
type Read = { expires: number; value: Promise<DirectoryUser[]> };
let lookups = new WeakMap<object, Map<string, Read>>();
if (typeof window !== 'undefined') {
  const reset = () => { lookups = new WeakMap(); };
  window.addEventListener('avs:view-as-change', reset);
  window.addEventListener('pagehide', reset);
}

export async function fetchUserDirectory(
  options: FetchUserDirectoryOptions = {},
  identity?: object | null,
): Promise<DirectoryUser[]> {
  if (!identity || typeof window === 'undefined' || options.includeAllowance ||
      options.includeDeleted || options.context || options.ids || options.offset) {
    return readDirectoryPage(options);
  }
  const key = JSON.stringify(options);
  const scope = lookups.get(identity) ?? new Map<string, Read>();
  lookups.set(identity, scope);
  const cached = scope.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const entry = { expires: Date.now() + 15_000, value: readDirectoryPage(options) };
  scope.set(key, entry);
  const discard = () => { if (scope.get(key) === entry) scope.delete(key); };
  entry.value.catch(discard);
  setTimeout(discard, 15_000);
  return entry.value;
}

async function readDirectoryPage(
  options: FetchUserDirectoryOptions = {}
): Promise<DirectoryUser[]> {
  const params = new URLSearchParams();

  if (options.includeRole) {
    params.set('includeRole', 'true');
  }

  if (options.includeAllowance) {
    params.set('includeAllowance', 'true');
  }

  if (options.includeDeleted) {
    params.set('includeDeleted', 'true');
  }

  if (options.ids?.length) {
    params.set('ids', options.ids.join(','));
  }

  if (options.module) {
    params.set('module', options.module);
  }

  if (options.context) {
    params.set('context', options.context);
  }

  if (typeof options.limit === 'number') {
    params.set('limit', String(options.limit));
  }

  if (typeof options.offset === 'number') {
    params.set('offset', String(options.offset));
  }

  const query = params.toString();
  const endpoint = query ? `/api/users/directory?${query}` : '/api/users/directory';

  if (typeof options.limit === 'number' || typeof options.offset === 'number') {
    const response = await fetch(endpoint, { cache: 'no-store' });
    const payload = (await response.json()) as {
      error?: string;
      users?: DirectoryUser[];
    };

    if (!response.ok) {
      throw createStatusError(payload.error || 'Failed to load users', response.status, payload);
    }

    return payload.users || [];
  }

  const { items } = await fetchAllPaginatedItems<DirectoryUser>(endpoint, 'users', {
    limit: 500,
    errorMessage: 'Failed to load users',
  });

  return items;
}
