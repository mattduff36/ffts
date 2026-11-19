import 'server-only';
import pg from 'pg';
import { developmentPgOptions } from '@/lib/utils/development-pg-options';

export interface FinanceDb {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, values?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
}

/** Connections are opened only by explicitly invoked finance actions. */
export async function withFinanceDb<T>(work: (db: FinanceDb) => Promise<T>, readOnly = false): Promise<T> {
  const connectionString = process.env.POSTGRES_URL_NON_POOLING;
  if (!connectionString) throw new Error('Finance database connection is not configured.');
  const url = new URL(connectionString);
  const client = new pg.Client(process.env.FFTS_DATA_ENVIRONMENT === 'development'
    ? developmentPgOptions(process.env, { connectionString, connectionTimeoutMillis: 5000, statement_timeout: 30000 })
    : { host: url.hostname, port: Number(url.port || 5432), database: url.pathname.slice(1),
        user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
        ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 5000, statement_timeout: 30000 });
  await client.connect();
  try {
    await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { await client.end(); }
}
