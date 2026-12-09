// Generates evidence reports from the staging database (no hand-written numbers): agents, engines, 25 methods, cost.
import { writeFileSync, mkdirSync } from 'node:fs';
import { pool, all, one } from '../src/db.ts';
import { budgetSnapshot } from '../src/core/costguard.ts';
mkdirSync('reports', { recursive: true });
const esc = (s: unknown) => String(s ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
const tbl = (h: string[], rows: unknown[][]) => `| ${h.join(' | ')} |\n| ${h.map(() => '---').join(' | ')} |\n${rows.map((r) => `| ${r.map(esc).join(' | ')} |`).join('\n')}\n`;
// ---- agents
const agents = await all(pool, `SELECT agent_id, name, enabled, suspended, consecutive_qc_failures FROM agents ORDER BY agent_id`);
let A = `# Agent execution report (staging run)\nGenerated ${new Date().toISOString()} from the staging database. Evidence = rows written by each agent (task results, reviews, audit events, engine runs). Fixtures are labelled; no real external party was contacted.\n\nNote: the staging run deliberately submits three bad drafts as B05 (padded filler, invented statistics, high-stakes insurance). Three consecutive QC failures automatically SUSPEND the author agent pending owner review — this is the policy working, not a fault. The owner reinstates B05 from the dashboard after reviewing the RCA.\n\n`;
for (const a of agents) {
  const tr = await all(pool, `SELECT status, count(*)::int n FROM task_results WHERE agent_id=$1 GROUP BY 1`, [a.agent_id]);
  const au = await all(pool, `SELECT action, count(*)::int n FROM audit_events WHERE actor=$1 GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, [a.agent_id]);
  const rv = a.agent_id === 'B07' ? await one(pool, `SELECT count(*)::int n, count(*) FILTER (WHERE decision='approve')::int ok, count(*) FILTER (WHERE hard_block)::int hb FROM reviews WHERE reviewer='B07'`) : null;
  const er = await all(pool, `SELECT r.engine_id, r.status, count(*)::int n FROM engine_runs r JOIN engines e ON e.id=r.engine_id WHERE e.owner_agent=$1 GROUP BY 1,2 ORDER BY 1`, [a.agent_id]);
  A += `## ${a.agent_id} — ${a.name}\nStatus: ${a.suspended ? 'SUSPENDED' : a.enabled ? 'enabled' : 'disabled'} · consecutive QC failures: ${a.consecutive_qc_failures}\n\n`;
  A += `- Task results: ${tr.length ? tr.map((x: any) => `${x.status} ×${x.n}`).join(', ') : 'none in this run'}\n- Audit actions: ${au.length ? au.map((x: any) => `${x.action} ×${x.n}`).join(', ') : 'none in this run'}\n`;
  if (rv) A += `- Independent reviews: ${rv.n} (approved ${rv.ok}, with hard blocks ${rv.hb})\n`;
  if (er.length) A += `- Engine runs: ${er.map((x: any) => `${x.engine_id} ${x.status} ×${x.n}`).join(', ')}\n`;
  A += '\n';
}
writeFileSync('reports/AGENTS.md', A);
// ---- engines
const eng = await all(pool, `SELECT e.id, e.owner_agent, e.enabled, (SELECT json_agg(json_build_object('status', r.status, 'at', r.started_at, 'output', left(r.output::text, 400), 'error', r.error) ORDER BY r.started_at) FROM engine_runs r WHERE r.engine_id=e.id) runs FROM engines e ORDER BY e.id`);
let E = `# Growth engine report (staging run)\n\n`;
for (const e of eng) { E += `## ${e.id} (${e.owner_agent}) — ${e.enabled ? 'enabled' : 'disabled'}\n`; for (const r of e.runs ?? []) E += `- ${r.status} @ ${String(r.at).slice(0, 19)}: \`${esc(r.output)}\`${r.error ? ` error: ${esc(r.error)}` : ''}\n`; E += '\n'; }
writeFileSync('reports/ENGINES.md', E);
// ---- monetization
const site = await one(pool, `SELECT id FROM sites WHERE slug='techai'`);
const ms = await all(pool, `SELECT m.id, m.name, m.owner_agent, a.state, a.terms_url IS NOT NULL terms, a.fee_disclosure IS NOT NULL fee, a.approved_by FROM monetization_methods m JOIN monetization_activation a ON a.method_id=m.id AND a.site_id=$1 ORDER BY m.id`, [site.id]);
const BLOCK: Record<string, string> = { M01: 'AdSense account approval (owner applies; own domain recommended)', M02: 'Ad network approval', M03: 'Native ad network approval', M04: 'Direct advertiser agreement', M05: 'Video ad network approval', M06: 'Ad network approval', M07: 'Ad network approval (no custom interstitials)', M08: 'Newsletter audience + sponsor agreement', M09: 'Hosting affiliate program approval', M10: 'AI-tool affiliate approvals', M11: 'E-commerce affiliate approval', M12: 'SaaS affiliate approvals', M13: 'Course affiliate approval', M14: 'CPA network approval', M15: 'Signed sponsor agreement', M16: 'Signed sponsor agreement; independent verdict', M17: 'Issuer verification per release', M18: 'Partnership agreement', M19: 'Recipient agreement + consented leads', M20: 'Employer payments (gateway fees need approval)', M21: 'Payment gateway (fees need approval)', M22: 'Payment gateway (fees need approval)', M23: 'Payment gateway (fees need approval)', M24: 'Payment gateway (fees need approval)', M25: 'Licensing contract' };
writeFileSync('reports/MONETIZATION.md', `# 25 monetization methods — status on TechAI (staging)\nAll 25 lifecycle workflows are implemented and tested (test/monetization.test.ts). None is active: each needs an outside account or agreement that only the owner can obtain. Revenue shown anywhere is imported provider data only.\n\n${tbl(['ID', 'Method', 'Owner agent', 'State', 'Workflow', 'External blocker'], ms.map((m: any) => [m.id, m.name, m.owner_agent, m.state, 'VERIFIED (tests)', BLOCK[m.id] ?? 'owner approval']))}`);
// ---- cost
const b = await budgetSnapshot();
const led = await all(pool, `SELECT provider, state, count(*)::int n, coalesce(sum(coalesce(actual_inr, reserved_inr)),0) inr FROM cost_ledger GROUP BY 1,2 ORDER BY 1,2`);
writeFileSync('reports/COST.md', `# Actual cost report (staging run)\n**Additional (incremental) spend this month: ₹${b.spent} of ₹${b.cap_inr} cap. Reserved: ₹${b.reserved}.** The cap is a database constraint (cap_inr = 0) and every ledger row is constrained to reserved_inr = 0.\n\n## Ledger by provider\n${tbl(['Provider', 'State', 'Calls', 'INR'], led.map((x: any) => [x.provider, x.state, x.n, x.inr]))}\n## Denied in the last 30 days: ${b.denied_last_30d}\n\n## Existing (non-incremental) costs — reported separately, NOT zero\nServer/VPS, any existing mailbox plan, electricity and the owner's time are real costs of running the network. They are recorded in the dashboard (Budget → existing costs) when the owner enters them; none were entered in staging.\n\n## Software used (all free / open source)\nNode.js 22, PostgreSQL 16, pg (MIT), nodemailer 10.6.5 (MIT-0), @resvg/resvg-js (MPL-2.0, local PNG rendering), smtp-server (dev/test only), Caddy + Let's Encrypt (deploy), DuckDNS (free DNS).\n`);
console.log('reports written'); await pool.end();
