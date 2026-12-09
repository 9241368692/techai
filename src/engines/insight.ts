// organic (B09), retention (B12), hybrid (B03), formats (B01). Measured data only; anything not measured is reported as unavailable.
import { pool, one, all } from '../db.ts';
import { refreshHubStates, scoreOpportunity, measuredRpm } from '../network/industries.ts';
import type { EngineCtx } from './index.ts';

export async function organic(ctx: EngineCtx) {
  const hubs = await refreshHubStates();
  const arts = await all(pool, `SELECT a.id, a.locale, a.slug, a.translation_group, r.title, r.summary, r.body,
      (SELECT max(width) FROM assets s WHERE s.revision_id=r.id AND s.is_hero) hero_w FROM articles a JOIN revisions r ON r.id=a.published_revision_id WHERE a.site_id=$1 AND a.state <> 'archived'`, [ctx.siteId]);
  const issues: { article: string; issue: string; priority: 'high' | 'medium' | 'low' }[] = [];
  for (const a of arts) {
    const at = `${a.locale}/${a.slug}`;
    if (a.title.length < 20 || a.title.length > 75) issues.push({ article: at, issue: `title length ${a.title.length} (aim 20–75)`, priority: 'medium' });
    if (a.summary.length < 70 || a.summary.length > 170) issues.push({ article: at, issue: `meta description ${a.summary.length} chars (aim 70–160)`, priority: 'medium' });
    if (!a.hero_w || a.hero_w < 1200) issues.push({ article: at, issue: 'no 1200px+ hero image (Discover eligibility)', priority: 'high' });
    const internal = (a.body.match(/href="\/[a-z]{2}\//g) ?? []).length; if (internal < 1) issues.push({ article: at, issue: 'no internal links', priority: 'low' });
    if (a.translation_group) { const sib = await all(pool, `SELECT locale FROM articles WHERE translation_group=$1 AND published_revision_id IS NOT NULL`, [a.translation_group]); if (sib.length < 2) issues.push({ article: at, issue: 'translation group has no published counterpart: hreflang omitted', priority: 'low' }); }
  }
  const orphanHubs = await all(pool, `SELECT industry_id, locale, state FROM industry_hubs WHERE site_id=$1 AND state='noindex'`, [ctx.siteId]);
  const order = { high: 0, medium: 1, low: 2 } as const;
  return { articles_checked: arts.length, hubs, noindex_hubs: orphanHubs.length, fixes: issues.sort((x, y) => order[x.priority] - order[y.priority]).slice(0, 50),
    search_console: (await one(pool, `SELECT max(day) d FROM daily_metrics WHERE site_id=$1 AND source='search_console'`, [ctx.siteId]))?.d ?? 'unavailable (not connected)',
    built_in: ['canonical', 'reciprocal hreflang + x-default', 'XML sitemap', 'RSS', 'NewsArticle/Breadcrumb/JobPosting data', 'max-image-preview:large'] };
}
export async function retention(ctx: EngineCtx) {
  const cohorts = await all(pool, `SELECT to_char(date_trunc('week', confirmed_at), 'YYYY-MM-DD') week, count(*)::int confirmed, count(*) FILTER (WHERE status='unsubscribed')::int unsubscribed
    FROM subscribers WHERE site_id=$1 AND confirmed_at IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 12`, [ctx.siteId]);
  const withRate = cohorts.map((c: any) => ({ ...c, retained_pct: c.confirmed ? Math.round((1 - c.unsubscribed / c.confirmed) * 1000) / 10 : null }));
  const total = withRate.reduce((a: number, c: any) => a + c.confirmed, 0);
  const exp = total >= 200 ? { hypothesis: 'A weekly digest retains more subscribers than two sends a week', metric: 'unsubscribe rate per send', minimum_sample: 200 } : null;
  if (exp) await pool.query(`INSERT INTO growth_experiments(site_id,engine_id,hypothesis,metric,state) SELECT $1,'retention',$2,$3,'proposed' WHERE NOT EXISTS (SELECT 1 FROM growth_experiments WHERE site_id=$1 AND hypothesis=$2)`, [ctx.siteId, exp.hypothesis, exp.metric]);
  return { newsletter_cohorts: withRate, returning_readers: 'unavailable — analytics are cookieless by design (no reader identifiers are stored)', experiment: exp ?? `not proposed: ${total} confirmed subscribers (< 200 needed for a meaningful test)` };
}
export async function hybrid(ctx: EngineCtx) {
  const sigs = await all(pool, `SELECT industry_id, topic, topic_key, source_url, observed_at FROM growth_signals WHERE site_id=$1 AND kind='trend' AND industry_id IS NOT NULL AND (expires_at IS NULL OR expires_at > now())`, [ctx.siteId]);
  const byInd = new Map<string, any[]>(); for (const s of sigs) byInd.set(s.industry_id, [...(byInd.get(s.industry_id) ?? []), s]);
  const maxRpm = Number((await one(pool, `SELECT max(ad_inr*1000.0/nullif(pageviews,0)) m FROM industry_metrics WHERE source='adsense' AND day > current_date - 28`))?.m ?? 0);
  let scored = 0, exploratory = 0; const out: unknown[] = [];
  for (const [ind, list] of byInd) {
    const reg = await one(pool, 'SELECT risk, state, evidence FROM industry_registry WHERE id=$1', [ind]); if (!reg || ['rejected', 'paused'].includes(reg.state) || reg.risk === 'restricted') continue;
    const rpm = await measuredRpm(ind); const domains = new Set(list.map((s) => new URL(s.source_url).hostname));
    const newest = Math.min(...list.map((s) => (Date.now() - new Date(s.observed_at).getTime()) / 36e5));
    // affiliate fit is only known when at least one APPROVED program on an ACTIVE method exists for this site; otherwise unknown (null)
    const aff = await one(pool, `SELECT count(*)::int n FROM affiliate_programs p JOIN monetization_activation a ON a.method_id=p.method_id AND a.site_id=p.site_id WHERE p.site_id=$1 AND a.state='active' AND p.approved AND (p.commission_note ILIKE '%' || $2 || '%' OR p.name ILIKE '%' || $2 || '%')`, [ctx.siteId, ind.replace(/-/g, ' ')]);
    const comp = { revenue: rpm.rpm !== null && maxRpm > 0 ? Math.round(Math.min(100, (rpm.rpm / maxRpm) * 100)) : null, demand: Math.min(100, Math.round(Math.log2(1 + list.length) * 25)),
      feasibility: null, affiliate: aff.n > 0 ? 100 : null, evidence: Math.min(100, domains.size * 34), freshness: Math.max(0, Math.round(100 - newest / 72 * 100)) };
    const s = scoreOpportunity(comp);
    for (const sg of list.slice(0, 5)) {
      await pool.query(`INSERT INTO industry_opportunities(industry_id,site_id,locale,topic,topic_key,components,score,queue,confidence,evidence,expires_at) VALUES ($1,$2,'en',$3,$4,$5,$6,$7,$8,$9,now() + interval '72 hours')
        ON CONFLICT (industry_id,locale,topic_key) DO UPDATE SET components=$5, score=$6, queue=$7, confidence=$8, evidence=$9, expires_at=now() + interval '72 hours'`,
        [ind, ctx.siteId, sg.topic, sg.topic_key, JSON.stringify(comp), s.score, s.queue, s.confidence, JSON.stringify({ sources: [...domains], signals: list.length, rpm_sample: rpm, missing: s.missing, exploratory_rank: (s as any).exploratoryRank ?? null })]);
      s.queue === 'scored' ? scored++ : exploratory++;
    }
    out.push({ industry: ind, ...s, components: comp });
  }
  return { industries: out, scored, exploratory, rule: 'Forecast components are labelled; RPM comes only from measured provider data (>=1000 pageviews / 28 days); missing => exploratory queue.' };
}
const FORMATS = [['explainer', 'Explainer'], ['how-to', 'Tutorial / how-to'], ['comparison', 'Comparison'], ['report', 'Data report'], ['guide', 'Guide'], ['job-roundup', 'Verified job roundup'], ['calculator', 'Calculator']];
export async function formats(ctx: EngineCtx) {
  for (const [id, name] of FORMATS) await pool.query(`INSERT INTO formats(id,name,state) VALUES ($1,$2,'candidate') ON CONFLICT DO NOTHING`, [id, name]);
  const rows = await all(pool, `SELECT coalesce(a.format,'explainer') f, count(*)::int articles,
      (SELECT count(*)::int FROM site_hits h WHERE h.site_id=$1 AND h.article_id = ANY(array_agg(a.id)) AND h.ts > now() - interval '28 days') views
    FROM articles a WHERE a.site_id=$1 AND a.published_revision_id IS NOT NULL AND NOT a.demo GROUP BY 1`, [ctx.siteId]);
  const decisions = [];
  for (const r of rows) {
    const per = r.articles ? r.views / r.articles : 0;
    const decision = r.articles < 3 ? 'pilot' : per >= 100 ? 'scale_candidate (owner decides)' : 'keep_pilot';
    if (r.articles >= 1) await pool.query(`UPDATE formats SET state=CASE WHEN state='candidate' THEN 'pilot' ELSE state END, evidence=$2, decided_at=now(), decided_by='B01' WHERE id=$1`, [r.f, JSON.stringify({ articles: r.articles, views_28d: r.views, views_per_article: Math.round(per) })]);
    decisions.push({ format: r.f, articles: r.articles, views_28d: r.views, decision });
  }
  return { decisions, note: 'Scaling a format needs >=3 published articles and measured first-party views; quality gates never change.' };
}
