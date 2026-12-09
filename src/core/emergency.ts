import { type Q, one, tx, pool } from '../db.ts';
import { audit } from './audit.ts';

export async function killSwitch(q: Q = pool) {
  const r = await one(q, `SELECT value FROM app_state WHERE key='kill_switch'`);
  return r.value as { active: boolean; reason?: string };
}
/** Global emergency pause: blocks release gate, cost guard, activation; pauses every active monetization method. */
export async function setKillSwitch(active: boolean, actor: string, reason: string) {
  if (!actor.startsWith('owner:') && active === false) throw new Error('only the owner can release the kill switch');
  return tx(async (c) => {
    await c.query(`UPDATE app_state SET value=$1, updated_at=now(), updated_by=$2 WHERE key='kill_switch'`, [JSON.stringify({ active, reason }), actor]);
    let paused = 0;
    if (active) paused = (await one(c, 'SELECT pause_all_active(NULL, $1) AS n', [actor])).n;
    await audit(c, actor, active ? 'kill_switch.on' : 'kill_switch.off', { reason, methods_paused: paused });
    return { active, methods_paused: paused };
  });
}
export async function setSitePause(siteId: string, paused: boolean, actor: string, reason: string) {
  if (!paused && !actor.startsWith('owner:')) throw new Error('only the owner can unpause a site');
  return tx(async (c) => {
    await c.query('UPDATE sites SET paused=$2 WHERE id=$1', [siteId, paused]);
    let n = 0;
    if (paused) n = (await one(c, 'SELECT pause_all_active($1,$2) AS n', [siteId, actor])).n;
    await audit(c, actor, paused ? 'site.pause' : 'site.unpause', { reason, methods_paused: n }, siteId);
    return { paused, methods_paused: n };
  });
}
export async function setFeatureFlag(enabled: boolean, actor: string) {
  await pool.query(`UPDATE app_state SET value=jsonb_build_object('publishing_os_enabled',$1::boolean), updated_at=now(), updated_by=$2 WHERE key='feature_flag'`, [enabled, actor]);
  await audit(pool, actor, 'feature_flag.set', { enabled });
}
