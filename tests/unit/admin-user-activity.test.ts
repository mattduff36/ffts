import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clientOptions: [] as Array<Record<string, unknown>>,
  developmentPgOptions: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/utils/development-pg-options', () => ({
  developmentPgOptions: mocks.developmentPgOptions,
}));
vi.mock('pg', () => ({
  default: {
    Client: class {
      constructor(options: Record<string, unknown>) {
        mocks.clientOptions.push(options);
      }
      async connect() {}
      async query() { return { rows: [{ user_id: 'u1', last_active_at: '2026-12-01' }] }; }
      async end() {}
    },
  },
}));

vi.mock('@/lib/server/admin-users-module-access', () => ({ requireAdminUsersModuleAccess: async () => null }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { admin: {
    listUsers: async () => ({ data: { users: [{ id: 'u1', email: 'user@example.test' }] } }),
  } } }),
}));

describe('admin user activity database connection', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.clientOptions.length = 0; });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('uses verified development options and returns session activity', async () => {
    vi.stubEnv('FFTS_DATA_ENVIRONMENT', 'development');
    const url = 'postgresql://postgres:fictional@127.0.0.1:55322/postgres';
    vi.stubEnv('POSTGRES_URL_NON_POOLING', url);
    const options = { host: '127.0.0.1', port: 55322, ssl: false };
    mocks.developmentPgOptions.mockReturnValue(options);
    const { GET } = await import('@/app/api/admin/users/list-with-emails/route');
    expect(await (await GET()).json()).toMatchObject({ users: [{ id: 'u1', last_active_at: '2026-12-01' }] });
    expect(mocks.developmentPgOptions).toHaveBeenCalledWith(process.env, expect.objectContaining({ connectionString: url }));
    expect(mocks.clientOptions).toEqual([options]);
  });

  it('retains TLS outside development', async () => {
    vi.stubEnv('FFTS_DATA_ENVIRONMENT', 'hosted');
    vi.stubEnv('POSTGRES_URL_NON_POOLING', 'postgresql://postgres:fictional@db.example.test:5432/postgres');
    const { GET } = await import('@/app/api/admin/users/list-with-emails/route');
    expect((await GET()).status).toBe(200);
    expect(mocks.developmentPgOptions).not.toHaveBeenCalled();
    expect(mocks.clientOptions[0]).toMatchObject({ ssl: { rejectUnauthorized: false } });
  });
});
