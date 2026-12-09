import pg from 'pg';
import { config } from './config.ts';

pg.types.setTypeParser(1700, (v: string) => v);       // numeric stays a string: no float drift in money
pg.types.setTypeParser(20, (v: string) => Number(v)); // bigint counts

const opts = (url: string) => ({ connectionString: url, max: 10, options: '-c search_path=publishing,public' });
export const pool = new pg.Pool(opts(config.databaseUrl));
export const sitePool = new pg.Pool(opts(config.siteDatabaseUrl));
// An idle client can be dropped by the server (restart, failover, admin termination). Without these handlers pg emits an
// unhandled 'error' and the whole process crashes; with them the broken client is discarded and the pool reconnects.
for (const [name, p] of [['main', pool], ['site', sitePool]] as const) p.on('error', (e) => console.error(`[db:${name}] idle client error: ${e.message}`));

export type Q = { query: (text: string, params?: unknown[]) => Promise<pg.QueryResult<any>> };

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>, p: pg.Pool = pool): Promise<T> {
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
export const one = async (q: Q, text: string, params: unknown[] = []) => (await q.query(text, params)).rows[0];
export const all = async (q: Q, text: string, params: unknown[] = []) => (await q.query(text, params)).rows;
/** Extract the stable gate code (GATE:..., ACT:..., etc.) from a Postgres exception. */
export function gateCode(e: unknown): string | null {
  const m = String((e as Error)?.message ?? '').match(/\b(GATE|ACT|REV|SPN|AD|AFF|LEAD|JOB|PRD|LIC|COST|LOCALE):[a-z0-9_]+/);
  return m ? m[0] : null;
}
