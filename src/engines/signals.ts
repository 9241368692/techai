// viral (B02) and competitor (B02): dated public signals from AUTHORISED feeds only. No engagement metrics are inferred or invented.
import { pool, all } from '../db.ts';
import { discoverFromFeed } from '../agents/research.ts';
import { recordIndustryEvidence, resolveIndustry, normKey } from '../network/industries.ts';
import { authorizedFetch } from '../agents/fetcher.ts';
import { parseFeed } from '../agents/research.ts';
import type { EngineCtx } from './index.ts';

export const topicKey = (t: string) => normKey(t).split(' ').filter((w) => w.length > 2).slice(0, 12).join(' ');
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
export async function viral(ctx: EngineCtx) {
  const feeds = await all(pool, `SELECT url, industry_hint FROM site_feeds WHERE site_id=$1 AND purpose='trends' AND enabled`, [ctx.siteId]);
  if (!feeds.length) return { blocked: true, reason: 'no authorised trend feeds for this site (Setup → Sources)' };
  let signals = 0, industries = 0; const errors: string[] = [];
  for (const f of feeds) {
    let items; try { items = await discoverFromFeed(f.url, null, ctx.fetchOpts ?? {}, ctx.siteId); } catch (e) { errors.push(`${f.url}: ${(e as Error).message.slice(0, 80)}`); continue; }
    for (const it of items) {
      if (it.flagged.length) continue;                                          // injection-flagged items are never used as signals
      const observed = it.publishedAt ?? new Date();
      let ind = f.industry_hint as string | null;
      for (const c of it.categories) { const r = await recordIndustryEvidence(c, { url: it.url, title: it.title, observedAt: observed, kind: 'feed_category' }); if (r) { industries++; ind = ind ?? r.id; } }
      ind = ind ?? (await resolveIndustry(it.title.split(/[:\-–|]/)[0]));
      const r = await pool.query(`INSERT INTO growth_signals(site_id,industry_id,source_id,source_url,kind,topic,topic_key,observed_at,expires_at,payload) VALUES ($1,$2,$3,$4,'trend',$5,$6,$7,$7::timestamptz + interval '72 hours',$8)
        ON CONFLICT (site_id,kind,topic_key,source_url) DO NOTHING`, [ctx.siteId, ind, it.sourceId, it.url, it.title.slice(0, 300), topicKey(it.title), observed, JSON.stringify({ feed: f.url, categories: it.categories })]);
      signals += r.rowCount ?? 0;
    }
  }
  // rank: corroboration by independent domains on overlapping topic words, then freshness
  const live = await all(pool, `SELECT topic, topic_key, source_url, observed_at, industry_id FROM growth_signals WHERE site_id=$1 AND kind='trend' AND (expires_at IS NULL OR expires_at > now())`, [ctx.siteId]);
  const ranked = live.map((s: any) => { const words = new Set(s.topic_key.split(' ')); const corroborating = new Set(live.filter((o: any) => o !== s && [...words].filter((w) => o.topic_key.includes(w)).length >= 2).map((o: any) => host(o.source_url))); corroborating.delete(host(s.source_url));
    return { topic: s.topic, industry: s.industry_id, independent_sources: corroborating.size + 1, age_hours: Math.round((Date.now() - new Date(s.observed_at).getTime()) / 36e5), evidence: s.source_url }; })
    .sort((a, b) => b.independent_sources - a.independent_sources || a.age_hours - b.age_hours).slice(0, 15);
  return { feeds: feeds.length, new_signals: signals, industry_evidence: industries, ranked_candidates: ranked, errors, note: 'Signals are dated feed items; engagement is not measured or inferred.' };
}
const FORMAT_RULES: [string, RegExp][] = [['comparison', /\bvs\.?\b|versus|compared|comparison/i], ['listicle', /^\s*(top\s+)?\d+\s/i], ['how-to', /^how to\b|\bguide\b|step[- ]by[- ]step/i], ['explainer', /^(what|why|how) (is|are|does|do)\b|explained/i], ['report', /\breport\b|\bsurvey\b|\bdata\b|\bstudy\b/i], ['jobs', /\bjobs?\b|hiring|careers?/i]];
export async function competitor(ctx: EngineCtx) {
  const feeds = await all(pool, `SELECT url FROM site_feeds WHERE site_id=$1 AND purpose='competitor' AND enabled`, [ctx.siteId]);
  if (!feeds.length) return { blocked: true, reason: 'no authorised publisher feeds to observe (Setup → Sources)' };
  const obs: unknown[] = [];
  for (const f of feeds) {
    let r; try { r = await authorizedFetch(f.url, { siteId: ctx.siteId, fetchOpts: ctx.fetchOpts as any, maxAgeSec: 6 * 3600 }); } catch (e) { obs.push({ feed: f.url, error: (e as Error).message.slice(0, 80) }); continue; }
    const items = parseFeed(r.text, !!(ctx.fetchOpts as any)?.allowLoopbackForTests);
    const formats: Record<string, number> = {}; for (const it of items) { const k = FORMAT_RULES.find(([, re]) => re.test(it.title))?.[0] ?? 'news'; formats[k] = (formats[k] ?? 0) + 1; }
    const dates = items.map((i) => i.publishedAt?.getTime()).filter((x): x is number => !!x).sort();
    const spanWeeks = dates.length > 1 ? (dates[dates.length - 1] - dates[0]) / (7 * 864e5) : null;
    const cadence = spanWeeks && spanWeeks > 0 ? Math.round((dates.length / spanWeeks) * 10) / 10 : null;
    const patterns = { avg_title_words: items.length ? Math.round(items.reduce((a, i) => a + i.title.split(/\s+/).length, 0) / items.length * 10) / 10 : null,
      share_with_numbers: items.length ? Math.round(items.filter((i) => /\d/.test(i.title)).length / items.length * 100) : null, share_questions: items.length ? Math.round(items.filter((i) => /\?$/.test(i.title)).length / items.length * 100) : null };
    await pool.query(`INSERT INTO competitor_observations(site_id,publisher,feed_url,observed_at,sample_size,formats,cadence_per_week,headline_patterns) VALUES ($1,$2,$3,now(),$4,$5,$6,$7)`, [ctx.siteId, host(f.url), f.url, items.length, JSON.stringify(formats), cadence, JSON.stringify(patterns)]);
    obs.push({ publisher: host(f.url), sample: items.length, formats, cadence_per_week: cadence, patterns });
  }
  return { observations: obs, hypotheses: (obs as any[]).filter((o) => o.formats).map((o) => `${o.publisher}: most frequent format "${Object.entries(o.formats as Record<string, number>).sort((a, b) => b[1] - a[1])[0]?.[0]}" in a sample of ${o.sample} items — a hypothesis to pilot, not evidence of revenue.`),
    limitations: 'Public feed metadata only; no text copied; engagement and earnings are not inferred.' };
}
