SET search_path = publishing, public;
REVOKE SELECT ON app_state FROM pubos_site;
CREATE OR REPLACE VIEW public_jobs AS
  SELECT id, site_id, is_demo, employer_name, employer_domain, title, location, apply_url, description, employment_type, remote, salary_text, valid_through, published_at
  FROM job_submissions WHERE status='published' AND valid_through >= current_date;
DROP VIEW IF EXISTS public_hubs;
DROP VIEW public_articles CASCADE;
CREATE VIEW public_articles AS
SELECT a.id AS article_id, a.demo, a.site_id, a.locale, a.slug, a.category, a.kind, a.translation_group,
       r.id AS revision_id, r.title, r.summary, r.body, r.disclosure, r.has_affiliate, r.is_sponsored,
       rel.published_at, rel.canonical_url,
       (SELECT max(created_at) FROM corrections c WHERE c.article_id = a.id) AS last_corrected_at,
       to_tsvector('simple', r.title || ' ' || r.summary || ' ' || r.body) AS tsv
FROM articles a
JOIN revisions r ON r.id = a.published_revision_id
JOIN releases rel ON rel.revision_id = r.id AND rel.status = 'published'
JOIN sites s ON s.id = a.site_id AND NOT s.paused
WHERE a.state <> 'archived' AND a.locale = ANY(s.enabled_locales);
CREATE VIEW public_corrections AS
SELECT c.article_id, p.site_id, p.locale, p.slug, p.title, c.kind, c.note, c.created_at
FROM corrections c JOIN public_articles p ON p.article_id = c.article_id;
CREATE VIEW public_translations AS
SELECT a.translation_group, a.locale, a.slug, a.site_id FROM articles a
JOIN public_articles p ON p.article_id = a.id WHERE a.translation_group IS NOT NULL;
GRANT SELECT ON public_articles, public_corrections, public_translations TO pubos_site;
DELETE FROM app_state WHERE key = 'public_hide_demo';
DROP TRIGGER IF EXISTS releases_v5_guard ON releases; DROP FUNCTION IF EXISTS releases_v5_guard(); DROP FUNCTION IF EXISTS v5_release_checks(uuid);
DROP TABLE IF EXISTS resource_samples, offsite_backups, email_suppressions, alerts, distribution_deliveries, distribution_variants, distribution_accounts CASCADE;
ALTER TABLE job_submissions DROP COLUMN IF EXISTS job_record_id;
DROP TABLE IF EXISTS job_records, growth_experiments, formats, competitor_observations, growth_signals, engine_runs, engines, fetch_cache, source_registry CASCADE;
ALTER TABLE mail_queue DROP CONSTRAINT IF EXISTS mail_queue_status_check;
DELETE FROM mail_queue WHERE status NOT IN ('queued','sent_manually','blocked');
ALTER TABLE mail_queue ADD CONSTRAINT mail_queue_status_check CHECK (status IN ('queued','sent_manually','blocked')),
  DROP COLUMN IF EXISTS attempts, DROP COLUMN IF EXISTS last_error, DROP COLUMN IF EXISTS sent_at, DROP COLUMN IF EXISTS message_id,
  DROP COLUMN IF EXISTS subscriber_id, DROP COLUMN IF EXISTS next_attempt_at, DROP COLUMN IF EXISTS idempotency_key;
ALTER TABLE cost_ledger DROP COLUMN IF EXISTS site_id;
ALTER TABLE zero_cost_providers DROP COLUMN IF EXISTS per_site_share, DROP COLUMN IF EXISTS billing_disabled_evidence, DROP COLUMN IF EXISTS commercial_use_ok;
ALTER TABLE revisions DROP COLUMN IF EXISTS value_evidence;
DROP TABLE IF EXISTS expert_reviews, industry_metrics, industry_opportunities CASCADE;
ALTER TABLE articles DROP COLUMN IF EXISTS industry_id;
DROP TABLE IF EXISTS industry_hubs, industry_synonyms, industry_registry CASCADE;
DROP TRIGGER IF EXISTS site_activation_guard ON sites; DROP FUNCTION IF EXISTS site_activation_guard();
ALTER TABLE sites DROP COLUMN IF EXISTS visibility, DROP COLUMN IF EXISTS template, DROP COLUMN IF EXISTS branding,
  DROP COLUMN IF EXISTS preview_token_hash, DROP COLUMN IF EXISTS activation_checks, DROP COLUMN IF EXISTS created_by;
