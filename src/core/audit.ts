import { type Q, all, one } from '../db.ts';
import { redact } from '../lib/crypto.ts';

export async function audit(q: Q, actor: string, action: string, details: Record<string, unknown> = {}, siteId: string | null = null) {
  await q.query('INSERT INTO audit_events(site_id, actor, action, details) VALUES ($1,$2,$3,$4)', [siteId, actor, action, JSON.stringify(redact(details))]);
}
/** Recompute the SHA-256 chain; returns first broken sequence or null. */
export async function verifyAuditChain(q: Q): Promise<{ ok: boolean; checked: number; brokenAt: number | null }> {
  const rows = await all(q, `SELECT seq, id, actor, action, details::text AS d, prev_hash, hash,
    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS ts FROM audit_events ORDER BY seq`);
  const { createHash } = await import('node:crypto');
  let prev = 'GENESIS';
  for (const r of rows) {
    const h = createHash('sha256').update(`${r.prev_hash}|${r.id}|${r.actor}|${r.action}|${r.d}|${r.ts}`).digest('hex');
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, checked: rows.length, brokenAt: r.seq };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length, brokenAt: null };
}
export const recentAudit = (q: Q, limit = 100) => all(q, 'SELECT seq, actor, action, details, created_at, hash FROM audit_events ORDER BY seq DESC LIMIT $1', [limit]);
void one;
