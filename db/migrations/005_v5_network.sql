-- Publishing OS V5 :: 005 multi-industry network, website factory, growth engines, distribution, alerts, outbox, off-site backups.
-- Reconciled against the live 001-004 schema (package SQL was a proposal: names/keys adapted, nothing applied blindly).
SET search_path = publishing, public;

-- ---------------------------------------------------------------- website factory (tenants)
ALTER TABLE sites
  ADD COLUMN visibility text NOT NULL DEFAULT 'active' CHECK (visibility IN ('private','active')),   -- private = not served publicly, noindex
  ADD COLUMN template text NOT NULL DEFAULT 'magazine' CHECK (template IN ('magazine','jobs','industry')),
  ADD COLUMN branding jsonb NOT NULL DEFAULT '{}'::jsonb,       -- {primary, accent, tagline}; never Karmyug corporate assets
  ADD COLUMN preview_token_hash text,                          -- owner preview of private sites
  ADD COLUMN activation_checks jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN created_by text NOT NULL DEFAULT 'owner';
UPDATE sites SET template = 'jobs' WHERE site_kind = 'jobs';
-- A private site can only become active when the readiness checks recorded by the factory all pass. Enforced here.
CREATE FUNCTION site_activation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.visibility = 'active' AND OLD.visibility = 'private' THEN
    IF coalesce((NEW.activation_checks->>'passed')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'SITE:activation_checks_not_passed'; END IF;
    IF coalesce(NEW.activation_checks->>'approved_by', '') NOT LIKE 'owner:%' THEN RAISE EXCEPTION 'SITE:owner_activation_required'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_activation_guard BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION site_activation_guard();

-- ---------------------------------------------------------------- industries (51 seed + dynamic discovery)
CREATE TABLE industry_registry(
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,60}$'),
  name text NOT NULL,
  norm_key text UNIQUE NOT NULL,                       -- normalised name for synonym de-duplication
  synonyms text[] NOT NULL DEFAULT '{}',
  parent_id text REFERENCES industry_registry,
  risk text NOT NULL CHECK (risk IN ('standard','expert_review','restricted')),
  priority text NOT NULL DEFAULT 'candidate',
  state text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','exploring','active','paused','rejected')),
  origin text NOT NULL DEFAULT 'seed' CHECK (origin IN ('seed','discovered','owner')),
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,         -- [{url, title, observed_at, kind}]
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE industry_synonyms(term text PRIMARY KEY, industry_id text NOT NULL REFERENCES industry_registry);
CREATE TABLE industry_hubs(
  site_id uuid NOT NULL REFERENCES sites, industry_id text NOT NULL REFERENCES industry_registry, locale text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9-]+$'),
  state text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','noindex','indexable','paused')),
  min_articles int NOT NULL DEFAULT 5 CHECK (min_articles >= 1),
  editorial_scope text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(site_id, industry_id, locale), UNIQUE(site_id, locale, slug)
);
ALTER TABLE articles ADD COLUMN industry_id text REFERENCES industry_registry;
CREATE TABLE industry_opportunities(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  industry_id text NOT NULL REFERENCES industry_registry, site_id uuid REFERENCES sites, locale text NOT NULL DEFAULT 'en',
  topic text NOT NULL, topic_key text NOT NULL,
  components jsonb NOT NULL,                           -- {revenue, demand, feasibility, affiliate, evidence, freshness}: each 0-100 or null (never fabricated)
  score numeric CHECK (score BETWEEN 0 AND 100),       -- null when required components are missing
  queue text NOT NULL CHECK (queue IN ('scored','exploratory')),
  confidence text NOT NULL CHECK (confidence IN ('measured','partial','exploratory')),
  evidence jsonb NOT NULL, state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','queued','rejected','expired','done')),
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(industry_id, locale, topic_key)
);
CREATE TABLE industry_metrics(
  site_id uuid NOT NULL REFERENCES sites, industry_id text NOT NULL REFERENCES industry_registry, day date NOT NULL,
  locale text NOT NULL DEFAULT '', country text NOT NULL DEFAULT '', device text NOT NULL DEFAULT '', source text NOT NULL,
  pageviews bigint CHECK (pageviews >= 0), ad_inr numeric(14,2), attribution_note text,
  PRIMARY KEY(site_id, industry_id, day, locale, country, device, source)
);
CREATE TABLE expert_reviews(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES revisions, reviewer_id text NOT NULL,
  qualification_evidence text NOT NULL CHECK (length(qualification_evidence) >= 10),
  jurisdiction text NOT NULL, approved boolean NOT NULL, content_hash text NOT NULL, notes text NOT NULL DEFAULT '',
  recorded_by text NOT NULL CHECK (recorded_by LIKE 'owner:%'),
  reviewed_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- original information value (anti-slop)
ALTER TABLE revisions ADD COLUMN value_evidence jsonb;   -- {type: comparison|analysis|synthesis|first_hand, ...}; checked by QC + gate
-- revisions are immutable (001 trigger blocks UPDATE); the column is set at INSERT only.

-- ---------------------------------------------------------------- authorised sources, fetch cache, per-site fairness
CREATE TABLE source_registry(
  domain text PRIMARY KEY CHECK (domain ~ '^[a-z0-9.-]+$'),
  label text NOT NULL, kind text NOT NULL CHECK (kind IN ('official','regulator','employer','publisher_feed','dataset','other')),
  terms_url text NOT NULL, terms_checked_at timestamptz NOT NULL, allowed boolean NOT NULL DEFAULT false,
  min_interval_sec int NOT NULL DEFAULT 10 CHECK (min_interval_sec >= 0), last_fetch_at timestamptz,
  approved_by text, notes text NOT NULL DEFAULT ''
);
CREATE TABLE fetch_cache(
  url_hash text PRIMARY KEY, url text NOT NULL, fetched_at timestamptz NOT NULL, status int NOT NULL,
  etag text, last_modified text, content_sha256 text, body text, expires_at timestamptz NOT NULL
);
ALTER TABLE zero_cost_providers ADD COLUMN per_site_share numeric(4,3) NOT NULL DEFAULT 1.0 CHECK (per_site_share > 0 AND per_site_share <= 1),
  ADD COLUMN billing_disabled_evidence text,          -- required for model/API providers (owner states billing is off, with date)
  ADD COLUMN commercial_use_ok boolean NOT NULL DEFAULT false;
ALTER TABLE cost_ledger ADD COLUMN site_id uuid REFERENCES sites;

-- ---------------------------------------------------------------- growth engines
CREATE TABLE engines(
  id text PRIMARY KEY CHECK (id IN ('viral','jobs','linkedin','distribution','organic','competitor','retention','repurposing','hybrid','formats')),
  owner_agent text NOT NULL REFERENCES agents, procedure text NOT NULL, output text NOT NULL,
  enabled boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false,
  essential boolean NOT NULL DEFAULT false,            -- non-essential engines stop first under resource pressure
  last_run_at timestamptz, last_status text
);
CREATE TABLE engine_runs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), engine_id text NOT NULL REFERENCES engines, site_id uuid REFERENCES sites,
  started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  status text NOT NULL CHECK (status IN ('running','ok','blocked','failed','skipped')),
  output jsonb NOT NULL DEFAULT '{}'::jsonb, error text
);
CREATE INDEX engine_runs_recent ON engine_runs(engine_id, started_at DESC);
CREATE TABLE growth_signals(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites, industry_id text REFERENCES industry_registry,
  source_id uuid REFERENCES sources, source_url text NOT NULL, kind text NOT NULL CHECK (kind IN ('trend','announcement','competitor','job_feed','search_console')),
  topic text NOT NULL, topic_key text NOT NULL, observed_at timestamptz NOT NULL, expires_at timestamptz, payload jsonb NOT NULL,
  UNIQUE(site_id, kind, topic_key, source_url)
);
CREATE TABLE competitor_observations(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites, publisher text NOT NULL, feed_url text NOT NULL,
  observed_at timestamptz NOT NULL, sample_size int NOT NULL CHECK (sample_size >= 0),
  formats jsonb NOT NULL, cadence_per_week numeric, headline_patterns jsonb NOT NULL,
  limitations text NOT NULL DEFAULT 'Public feed metadata only; no text copied; engagement and revenue are not inferred.'
);
CREATE TABLE formats(
  id text PRIMARY KEY, name text NOT NULL, state text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','pilot','scaled','retired')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb, decided_at timestamptz, decided_by text
);
CREATE TABLE growth_experiments(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites, engine_id text REFERENCES engines,
  hypothesis text NOT NULL, metric text NOT NULL, started_at timestamptz, ended_at timestamptz, result jsonb,
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','running','concluded','abandoned'))
);

-- ---------------------------------------------------------------- job intelligence
CREATE TABLE job_records(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  employer text NOT NULL, employer_domain text NOT NULL, requisition_key text NOT NULL, apply_url text NOT NULL CHECK (apply_url ~* '^https://'),
  source_url text NOT NULL, source_sha256 text NOT NULL, checked_at timestamptz NOT NULL, expires_at timestamptz,
  state text NOT NULL CHECK (state IN ('candidate','verified','expired','blocked')), blocked_reason text,
  details jsonb NOT NULL,                              -- title, location, remote, employment_type, posted, closing, salary (only if sourced)
  submission_id uuid REFERENCES job_submissions,
  UNIQUE(site_id, employer_domain, requisition_key)
);
ALTER TABLE job_submissions ADD COLUMN job_record_id uuid REFERENCES job_records;

-- ---------------------------------------------------------------- distribution
CREATE TABLE distribution_accounts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  channel text NOT NULL CHECK (channel IN ('email','telegram','linkedin','facebook','instagram','pinterest','whatsapp_channel','reddit','x')),
  external_account text NOT NULL, enabled boolean NOT NULL DEFAULT false,
  capability jsonb NOT NULL,                           -- {api_send: bool, verified_terms_url, verified_at, notes}
  vault_ref text, approved_by text,
  UNIQUE(site_id, channel, external_account)
);
CREATE TABLE distribution_variants(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), revision_id uuid NOT NULL REFERENCES revisions, account_id uuid NOT NULL REFERENCES distribution_accounts,
  locale text NOT NULL, content_hash text NOT NULL,     -- = revision content_hash at creation; a newer revision invalidates it
  body jsonb NOT NULL, review_evidence jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(revision_id, account_id, locale)
);
CREATE TABLE distribution_deliveries(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), variant_id uuid NOT NULL UNIQUE REFERENCES distribution_variants,
  state text NOT NULL CHECK (state IN ('draft','reviewed','queued','sending','sent','retry','blocked','manual_required')),
  external_id text, attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3), last_error text,
  idempotency_key text UNIQUE NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- alerts, email outbox, off-site backups, resource samples
CREATE TABLE alerts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL, severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
  site_id uuid REFERENCES sites, message text NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb, dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(), acknowledged_at timestamptz, acknowledged_by text, notified_at timestamptz
);
CREATE UNIQUE INDEX alerts_open_dedupe ON alerts(dedupe_key) WHERE acknowledged_at IS NULL AND dedupe_key IS NOT NULL;
ALTER TABLE mail_queue DROP CONSTRAINT mail_queue_status_check;
ALTER TABLE mail_queue
  ADD CONSTRAINT mail_queue_status_check CHECK (status IN ('queued','sending','sent','retry','failed','suppressed','blocked','sent_manually')),
  ADD COLUMN attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  ADD COLUMN last_error text, ADD COLUMN sent_at timestamptz, ADD COLUMN message_id text,
  ADD COLUMN subscriber_id uuid REFERENCES subscribers, ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN idempotency_key text UNIQUE;
CREATE TABLE email_suppressions(email text PRIMARY KEY, reason text NOT NULL CHECK (reason IN ('unsubscribed','bounced','complaint','owner')), created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE offsite_backups(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), file text NOT NULL, destination text NOT NULL, sha256 text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(), verified_at timestamptz, restore_ok boolean, details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE resource_samples(at timestamptz PRIMARY KEY DEFAULT now(), load1 numeric, mem_free_mb int, disk_free_mb bigint, pressure boolean NOT NULL);

-- ---------------------------------------------------------------- release gate V5: expert review for high-stakes industries + original value
CREATE OR REPLACE FUNCTION v5_release_checks(p_revision uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE rev revisions%ROWTYPE; art articles%ROWTYPE; ind industry_registry%ROWTYPE; t text;
BEGIN
  SELECT * INTO rev FROM revisions WHERE id = p_revision; SELECT * INTO art FROM articles WHERE id = rev.article_id;
  IF art.industry_id IS NOT NULL THEN
    SELECT * INTO ind FROM industry_registry WHERE id = art.industry_id;
    IF ind.state IN ('paused','rejected') THEN RAISE EXCEPTION 'GATE:industry_paused'; END IF;
    IF ind.risk = 'restricted' THEN RAISE EXCEPTION 'GATE:restricted_industry_manual_only'; END IF;
    IF ind.risk = 'expert_review' AND rev.sensitive IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM expert_reviews e WHERE e.revision_id = rev.id AND e.approved AND e.content_hash = rev.content_hash) THEN
      RAISE EXCEPTION 'GATE:qualified_expert_review_required';
    END IF;
    IF EXISTS (SELECT 1 FROM industry_hubs h WHERE h.site_id = art.site_id AND h.industry_id = art.industry_id AND h.locale = art.locale AND h.state = 'paused') THEN
      RAISE EXCEPTION 'GATE:hub_paused';
    END IF;
  END IF;
  IF art.kind IN ('article','comparison','research') THEN
    t := rev.value_evidence->>'type';
    IF t IS NULL OR t NOT IN ('comparison','analysis','synthesis','first_hand') THEN RAISE EXCEPTION 'GATE:no_original_value_evidence'; END IF;
    IF t = 'first_hand' AND rev.test_evidence IS NULL THEN RAISE EXCEPTION 'GATE:first_hand_claim_without_evidence'; END IF;
  END IF;
END $$;
-- Hook into the existing gate without rewriting it: the guard on releases runs the V5 checks for every release insert.
CREATE OR REPLACE FUNCTION releases_v5_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM v5_release_checks(NEW.revision_id); RETURN NEW; END $$;
CREATE TRIGGER releases_v5_guard BEFORE INSERT ON releases FOR EACH ROW EXECUTE FUNCTION releases_v5_guard();

-- ---------------------------------------------------------------- public views for the site role (new data only via narrow views)

GRANT SELECT (visibility, template, branding, preview_token_hash) ON sites TO pubos_site;
GRANT INSERT (attempts, idempotency_key, subscriber_id) ON mail_queue TO pubos_site;

-- Demo/fixture content is never public in production: one switch, enforced in the public views.
INSERT INTO app_state(key, value) VALUES ('public_hide_demo', '{"hide": false}') ON CONFLICT (key) DO NOTHING;
CREATE OR REPLACE VIEW public_articles AS
SELECT a.id AS article_id, a.demo, a.site_id, a.locale, a.slug, a.category, a.kind, a.translation_group,
       r.id AS revision_id, r.title, r.summary, r.body, r.disclosure, r.has_affiliate, r.is_sponsored,
       rel.published_at, rel.canonical_url,
       (SELECT max(created_at) FROM corrections c WHERE c.article_id = a.id) AS last_corrected_at,
       to_tsvector('simple', r.title || ' ' || r.summary || ' ' || r.body) AS tsv,
       a.industry_id
FROM articles a
JOIN revisions r ON r.id = a.published_revision_id
JOIN releases rel ON rel.revision_id = r.id AND rel.status = 'published'
JOIN sites s ON s.id = a.site_id AND NOT s.paused
WHERE a.state <> 'archived' AND a.locale = ANY(s.enabled_locales)
  AND NOT (a.demo AND coalesce((SELECT (value->>'hide')::boolean FROM app_state WHERE key = 'public_hide_demo'), false));
CREATE OR REPLACE VIEW public_jobs AS
  SELECT id, site_id, is_demo, employer_name, employer_domain, title, location, apply_url, description, employment_type, remote, salary_text, valid_through, published_at
  FROM job_submissions WHERE status='published' AND valid_through >= current_date
    AND NOT (is_demo AND coalesce((SELECT (value->>'hide')::boolean FROM app_state WHERE key = 'public_hide_demo'), false));
GRANT SELECT ON app_state TO pubos_site;

CREATE VIEW public_hubs AS SELECT h.site_id, h.industry_id, h.locale, h.slug, h.state, i.name, h.editorial_scope,
  (SELECT count(*) FROM public_articles a WHERE a.site_id = h.site_id AND a.locale = h.locale AND a.industry_id = h.industry_id) AS published
  FROM industry_hubs h JOIN industry_registry i ON i.id = h.industry_id WHERE h.state IN ('noindex','indexable');
GRANT SELECT ON public_hubs TO pubos_site;
