import { pool, tx, all } from '../db.ts';
import { audit } from './audit.ts';

export type Handler = (payload: any, row: { id: string; attempts: number }) => Promise<void>;
/** Transactional outbox consumer: SKIP LOCKED, bounded retries (3), then dead-letter. Duplicates are dropped by dedupe_key. */
export async function processOutbox(handlers: Record<string, Handler>, limit = 20) {
  const res = { processed: 0, failed: 0, dead: 0 };
  for (let n = 0; n < limit; n++) {
    const did = await tx(async (c) => {
      const row = (await c.query(`SELECT * FROM outbox WHERE processed_at IS NULL AND attempts < 3 ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
      if (!row) return false;
      const h = handlers[row.event_type];
      if (!h) { await c.query('UPDATE outbox SET attempts=3 WHERE id=$1', [row.id]); res.dead++; return true; }
      try { await h(row.payload, row); await c.query('UPDATE outbox SET processed_at=now() WHERE id=$1', [row.id]); res.processed++; }
      catch (e) {
        await c.query('UPDATE outbox SET attempts=attempts+1 WHERE id=$1', [row.id]);
        res.failed++;
        if (row.attempts + 1 >= 3) { res.dead++; await audit(c, 'system', 'outbox.dead_letter', { id: row.id, event: row.event_type, error: String((e as Error).message).slice(0, 300) }); }
      }
      return true;
    });
    if (!did) break;
  }
  return res;
}
export const deadLetters = () => all(pool, `SELECT id, event_type, payload, attempts, created_at FROM outbox WHERE processed_at IS NULL AND attempts >= 3 ORDER BY created_at`);
