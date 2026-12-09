-- Publishing OS V2 :: 003 public-site read/write role, first-party analytics, search
SET search_path TO publishing, public;

CREATE TABLE site_hits(
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  site_id uuid NOT NULL REFERENCES sites,
  locale text NOT NULL,
  path text NOT NULL,
  article_id uuid,
  channel text NOT NULL DEFAULT 'direct' CHECK (channel IN ('direct','search','social','referral','internal')),
  is_bot boolean NOT NULL DEFAULT false             -- no IP, no user agent and no cookie stored
);
CREATE INDEX site_hits_day ON site_hits(site_id, ts);

CREATE FUNCTION aggregate_first_party(p_day date) RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  INSERT INTO daily_metrics(site_id, day, locale, channel, pageviews, source)
  SELECT site_id, (ts AT TIME ZONE 'UTC')::date, locale, channel, count(*), 'first_party'
  FROM site_hits WHERE (ts AT TIME ZONE 'UTC')::date = p_day AND NOT is_bot
  GROUP BY 1,2,3,4
  ON CONFLICT (site_id, day, locale, channel, source) DO UPDATE SET pageviews = EXCLUDED.pageviews, imported_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE VIEW public_corrections AS
SELECT c.article_id, p.site_id, p.locale, p.slug, p.title, c.kind, c.note, c.created_at
FROM corrections c JOIN public_articles p ON p.article_id = c.article_id;
CREATE VIEW public_translations AS
SELECT a.translation_group, a.locale, a.slug, a.site_id FROM articles a
JOIN public_articles p ON p.article_id = a.id WHERE a.translation_group IS NOT NULL;
CREATE VIEW public_affiliate_hosts AS
SELECT l.url, p.site_id FROM affiliate_links l JOIN affiliate_programs p ON p.id = l.program_id WHERE l.active;
CREATE VIEW public_method_config AS   -- least privilege: only what the page needs (state + public publisher id + ads.txt line from the APPROVED account)
SELECT site_id, method_id, state, evidence->>'adsense_client' AS adsense_client, evidence->>'ads_txt_line' AS ads_txt_line FROM monetization_activation;
CREATE TABLE mail_queue(      -- no SMTP is configured on the free stack: mail is queued here for manual send/export until an authorised adapter exists
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid REFERENCES sites,
  to_email text NOT NULL, subject text NOT NULL, body text NOT NULL, kind text NOT NULL DEFAULT 'transactional',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent_manually','blocked')), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX articles_search ON articles(site_id, locale, state);

-- The independent public site connects as pubos_site: read-only on public views, narrow inserts only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pubos_site') THEN CREATE ROLE pubos_site LOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA publishing TO pubos_site;
GRANT SELECT ON public_articles, public_assets, public_sources, public_corrections, public_translations, public_affiliate_hosts TO pubos_site;
GRANT SELECT ON public_method_config TO pubos_site;
GRANT SELECT (id, slug, name, domain, default_locale, enabled_locales, paused, publisher_identity) ON sites TO pubos_site;
GRANT SELECT ON ad_placements, ad_creatives, membership_plans TO pubos_site;
GRANT SELECT (id, site_id, method_id, slug, title, description, price_inr, preview_text, status) ON products TO pubos_site;
-- Public write access is column-restricted: visitors can never set status, verification, org links or consent timestamps.
GRANT INSERT ON site_hits TO pubos_site;
GRANT INSERT (site_id, name, email, company, message, interest, source) ON crm_inquiries TO pubos_site;
GRANT INSERT (site_id, email, locale, confirm_token_hash, unsub_token_hash, consent_text) ON subscribers TO pubos_site;
GRANT INSERT (site_id, name, email, company, need, consent_given, consent_text, consent_version) ON b2b_leads TO pubos_site;
GRANT INSERT (site_id, employer_name, employer_domain, contact_email, title, location, apply_url, description) ON job_submissions TO pubos_site;
GRANT UPDATE (status, confirmed_at, unsubscribed_at) ON subscribers TO pubos_site;
GRANT INSERT ON mail_queue TO pubos_site;
GRANT SELECT (id, site_id, email, status, confirm_token_hash, unsub_token_hash) ON subscribers TO pubos_site;
GRANT USAGE, SELECT ON SEQUENCE site_hits_id_seq TO pubos_site;
