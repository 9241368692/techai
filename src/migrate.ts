import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';
import { config } from './config.ts';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export async function migrateUp(url = config.databaseUrl, target?: string) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(`CREATE TABLE IF NOT EXISTS public.pubos_migrations(name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Map((await c.query('SELECT name, checksum FROM public.pubos_migrations')).rows.map((r) => [r.name, r.checksum]));
    const files = readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f) && !f.endsWith('.down.sql')).sort();
    const done: string[] = [];
    for (const f of files) {
      const body = readFileSync(join(dir, f), 'utf8');
      if (applied.has(f)) {
        if (applied.get(f) !== sha(body)) throw new Error(`Migration ${f} was modified after being applied (checksum mismatch)`);
        continue;
      }
      await c.query('BEGIN');
      try {
        await c.query(body);
        await c.query('INSERT INTO public.pubos_migrations(name, checksum) VALUES ($1,$2)', [f, sha(body)]);
        await c.query('COMMIT');
        done.push(f);
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
      }
      if (target && f.startsWith(target)) break;
    }
    return done;
  } finally {
    await c.end();
  }
}

/** Roll back the most recent N applied migrations (default 1). Only touches publishing.* objects. */
export async function migrateDown(url = config.databaseUrl, steps = 1) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const rows = (await c.query('SELECT name FROM public.pubos_migrations ORDER BY name DESC LIMIT $1', [steps])).rows;
    const out: string[] = [];
    for (const { name } of rows) {
      const down = readFileSync(join(dir, name.replace(/\.sql$/, '.down.sql')), 'utf8');
      await c.query('BEGIN');
      try {
        await c.query(down);
        await c.query('DELETE FROM public.pubos_migrations WHERE name = $1', [name]);
        await c.query('COMMIT');
        out.push(name);
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`Rollback of ${name} failed: ${(e as Error).message}`);
      }
    }
    return out;
  } finally {
    await c.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] ?? 'up';
  const r = cmd === 'down' ? await migrateDown(config.databaseUrl, Number(process.argv[3] ?? 1)) : await migrateUp();
  console.log(cmd, r.length ? r.join(', ') : '(nothing to do)');
}
