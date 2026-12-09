-- Publishing OS V2 :: 001 core (standalone system)
-- Self-contained in schema "publishing".
CREATE SCHEMA IF NOT EXISTS publishing;
SET search_path TO publishing, public;

-- ---------------------------------------------------------------- state / flags
CREATE TABLE app_state(
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'system'
);
-- Global kill switch is ON by default: nothing publishes until the owner switches it off.
INSERT INTO app_state(key,value) VALUES
  ('kill_switch', '{"active": true, "reason": "initial: feature flag off by default"}'),
  ('feature_flag', '{"publishing_os_enabled": false}'),
  ('policy', '{"version": "pol-2026-12-v1", "min_score": 95}');

CREATE TABLE sites(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  domain text UNIQUE,
  default_locale text NOT NULL DEFAULT 'en',
  enabled_locales text[] NOT NULL DEFAULT ARRAY['en'],
  paused boolean NOT NULL DEFAULT true,
  policy_version text NOT NULL DEFAULT 'pol-2026-12-v1',
  publisher_identity jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (default_locale = ANY(enabled_locales))
);

-- A non-default locale may only be enabled after a named native-quality reviewer and the owner have signed it off.
CREATE TABLE locale_approvals(
  site_id uuid NOT NULL REFERENCES sites, locale text NOT NULL,
  native_reviewer text NOT NULL CHECK (length(trim(native_reviewer)) > 0),
  review_note text NOT NULL, approved_by text NOT NULL CHECK (approved_by LIKE 'owner:%'), approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(site_id, locale)
);
CREATE FUNCTION sites_locale_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l text;
BEGIN
  FOREACH l IN ARRAY NEW.enabled_locales LOOP
    IF l <> NEW.default_locale AND NOT EXISTS (SELECT 1 FROM locale_approvals WHERE site_id = NEW.id AND locale = l) THEN
      RAISE EXCEPTION 'LOCALE:native_review_required (%)', l;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER sites_locale_check BEFORE UPDATE OF enabled_locales ON sites FOR EACH ROW EXECUTE FUNCTION sites_locale_guard();

-- ---------------------------------------------------------------- identity (founder + service accounts)
CREATE TABLE users(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  pw_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','agent')),
  agent_id text,
  totp_secret_enc text,
  totp_enabled boolean NOT NULL DEFAULT false,
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions(
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  csrf text NOT NULL,
  mfa_ok boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE TABLE totp_used(user_id uuid NOT NULL, step bigint NOT NULL, PRIMARY KEY(user_id, step)); -- replay protection
CREATE TABLE webhook_nonces(nonce text PRIMARY KEY, seen_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE vault_secrets(
  name text PRIMARY KEY,
  ciphertext text NOT NULL,           -- AES-256-GCM, key from file/env outside DB
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- agents B01..B12 (logical agent roles)
CREATE TABLE agents(
  agent_id text PRIMARY KEY CHECK (agent_id ~ '^B(0[1-9]|1[0-2])$'),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  mission text NOT NULL,
  permissions text[] NOT NULL,
  monetization_methods text[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  consecutive_qc_failures int NOT NULL DEFAULT 0,
  suspended boolean NOT NULL DEFAULT false
);

-- ---------------------------------------------------------------- content
CREATE TABLE articles(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  locale text NOT NULL,
  slug text NOT NULL,
  category text NOT NULL CHECK (category IN ('ai','technology','software','business','startups','jobs')),
  kind text NOT NULL DEFAULT 'article' CHECK (kind IN ('article','comparison','job','research','sponsored','press_release','page')),
  translation_group uuid,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','researching','drafting','review','approved','publishing','published','blocked','failed','archived')),
  demo boolean NOT NULL DEFAULT false,
  current_revision_id uuid,                -- newest revision (under review/approval)
  published_revision_id uuid,              -- what the public site shows; moves only on successful publish
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(site_id, locale, slug)
);
CREATE TABLE revisions(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id uuid NOT NULL REFERENCES articles,
  revision_no int NOT NULL,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  body text NOT NULL,                    -- sanitized HTML subset
  author_agent text NOT NULL,            -- who produced it (reviewer must differ)
  sensitive text CHECK (sensitive IN ('financial','medical','legal','allegation','job_unverified')),
  disclosure text NOT NULL DEFAULT '',   -- affiliate / sponsored / AI-assistance disclosure text
  has_affiliate boolean NOT NULL DEFAULT false,
  is_sponsored boolean NOT NULL DEFAULT false,
  test_evidence jsonb,                   -- required before any first-person testing/review claim
  content_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(article_id, revision_no)
);
ALTER TABLE articles ADD CONSTRAINT fk_current_rev FOREIGN KEY(current_revision_id) REFERENCES revisions DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE articles ADD CONSTRAINT fk_published_rev FOREIGN KEY(published_revision_id) REFERENCES revisions DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE sources(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  url text NOT NULL,
  title text,
  retrieved_at timestamptz NOT NULL,
  published_at timestamptz,
  rights_note text,
  content_sha256 text,
  excerpt text,                           -- fetched text (capped) used for claim support + plagiarism checks
  injection_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  UNIQUE(url, retrieved_at)
);
CREATE TABLE claims(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES revisions,
  claim text NOT NULL,
  material boolean NOT NULL DEFAULT true,
  verified boolean NOT NULL DEFAULT false,
  verified_by text,
  uncertainty text
);
CREATE TABLE claim_sources(
  claim_id uuid REFERENCES claims ON DELETE CASCADE,
  source_id uuid REFERENCES sources,
  PRIMARY KEY(claim_id, source_id)
);
CREATE TABLE assets(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES revisions,
  uri text NOT NULL,
  width int,
  height int,
  rights_note text NOT NULL CHECK (length(trim(rights_note)) > 0),
  alt_text text NOT NULL CHECK (length(trim(alt_text)) > 0),
  is_hero boolean NOT NULL DEFAULT false
);

CREATE TABLE reviews(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES revisions,
  reviewer text NOT NULL,
  kind text NOT NULL DEFAULT 'qc' CHECK (kind IN ('qc','owner')),
  decision text NOT NULL DEFAULT 'approve' CHECK (decision IN ('approve','reject')),
  score int NOT NULL CHECK (score BETWEEN 0 AND 100),
  subscores jsonb NOT NULL DEFAULT '{}'::jsonb,
  hard_block boolean NOT NULL,
  hard_blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
  policy_version text NOT NULL,
  content_hash text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- tasks / queue / DLQ
CREATE TABLE tasks(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  agent_id text NOT NULL REFERENCES agents,
  article_id uuid REFERENCES articles,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','researching','drafting','review','approved','publishing','published','blocked','failed','archived')),
  scope jsonb NOT NULL,
  attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  idempotency_key text UNIQUE NOT NULL,
  last_error text,
  dead_letter boolean NOT NULL DEFAULT false,
  run_after timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE task_results(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks,
  agent_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('completed','blocked','retry')),
  artifacts jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  cost_inr numeric(12,2) NOT NULL DEFAULT 0 CHECK (cost_inr = 0),
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  next_action text,
  model text,
  policy_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE schedules(
  name text PRIMARY KEY,
  every_seconds int NOT NULL,
  last_run_at timestamptz,
  enabled boolean NOT NULL DEFAULT true
);
INSERT INTO schedules(name,every_seconds) VALUES
  ('trends',21600),('editorial_queue',86400),('analytics',86400),('link_audit',604800),('content_refresh',2592000);

-- ---------------------------------------------------------------- INR 0 budget + zero-cost guard
CREATE TABLE budget_month(
  month date PRIMARY KEY,
  cap_inr numeric(12,2) NOT NULL DEFAULT 0 CHECK (cap_inr = 0),
  spent numeric(12,2) NOT NULL DEFAULT 0 CHECK (spent >= 0),
  reserved numeric(12,2) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  CHECK (spent + reserved <= cap_inr)
);
CREATE TABLE cost_ledger(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month date REFERENCES budget_month,
  task_id uuid REFERENCES tasks,
  provider text NOT NULL,
  units int NOT NULL DEFAULT 1,
  reserved_inr numeric(12,2) NOT NULL CHECK (reserved_inr = 0),
  actual_inr numeric(12,2) CHECK (actual_inr >= 0),
  state text NOT NULL CHECK (state IN ('reserved','settled','released','denied')),
  deny_reason text,
  provider_ref text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Provider allowlist. A provider may be called only with unexpired zero-cost evidence and quota left.
CREATE TABLE zero_cost_providers(
  provider text PRIMARY KEY,
  kind text NOT NULL,                       -- model | feed | analytics | cms | other
  evidence_url text NOT NULL,
  evidence_note text NOT NULL,
  evidence_verified_at timestamptz NOT NULL,
  evidence_expires_at timestamptz NOT NULL,
  approved_by text NOT NULL,
  quota_limit int NOT NULL CHECK (quota_limit >= 0),
  quota_period text NOT NULL CHECK (quota_period IN ('minute','day','month')),
  quota_used int NOT NULL DEFAULT 0 CHECK (quota_used >= 0),
  period_start timestamptz NOT NULL DEFAULT now(),
  circuit_open boolean NOT NULL DEFAULT false,
  failures int NOT NULL DEFAULT 0,
  CHECK (quota_used <= quota_limit)          -- DB-level guarantee: concurrency cannot exceed quota
);
-- Existing infrastructure costs are tracked SEPARATELY and never counted against the INR 0 incremental cap.
CREATE TABLE existing_costs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item text NOT NULL,
  monthly_inr numeric(12,2) NOT NULL CHECK (monthly_inr >= 0),
  allocated_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (allocated_pct BETWEEN 0 AND 100),
  note text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- releases / outbox / CMS
CREATE TABLE releases(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid UNIQUE NOT NULL REFERENCES revisions,
  review_id uuid NOT NULL REFERENCES reviews,
  owner_review_id uuid REFERENCES reviews,
  cms_id text,
  canonical_url text,
  status text NOT NULL CHECK (status IN ('approved','publishing','published','ambiguous','failed','withdrawn')),
  idempotency_key text UNIQUE NOT NULL,
  receipt jsonb,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE outbox(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  dedupe_key text UNIQUE,
  payload jsonb NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE TABLE corrections(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id uuid NOT NULL REFERENCES articles,
  from_revision_id uuid REFERENCES revisions,
  to_revision_id uuid REFERENCES revisions,
  note text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('correction','update','takedown')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- metrics + affiliate programs (spec)
CREATE TABLE daily_metrics(
  site_id uuid REFERENCES sites,
  day date,
  locale text,
  channel text,
  pageviews bigint CHECK (pageviews >= 0),     -- NULL = unavailable (never zero-filled)
  ad_inr numeric(14,2),
  affiliate_inr numeric(14,2),
  source text NOT NULL,
  is_demo boolean NOT NULL DEFAULT false,
  imported_at timestamptz DEFAULT now(),
  PRIMARY KEY(site_id, day, locale, channel, source)
);

-- ---------------------------------------------------------------- audit (append-only, SHA-256 hash chain)
CREATE TABLE audit_events(
  seq bigserial PRIMARY KEY,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  site_id uuid,
  actor text NOT NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash text,
  hash text,
  created_at timestamptz
);
CREATE FUNCTION audit_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(7013001);
  SELECT hash INTO prev FROM audit_events ORDER BY seq DESC LIMIT 1;
  NEW.prev_hash := coalesce(prev, 'GENESIS');
  NEW.created_at := clock_timestamp();
  NEW.hash := encode(sha256(convert_to(
    NEW.prev_hash || '|' || NEW.id::text || '|' || NEW.actor || '|' || NEW.action || '|' ||
    NEW.details::text || '|' || to_char(NEW.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US'), 'UTF8')), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER audit_chain_bi BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_chain();

CREATE FUNCTION block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% on % is not allowed (append-only)', TG_OP, TG_TABLE_NAME USING ERRCODE = '42501'; END $$;
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION block_mutation();
CREATE TRIGGER reviews_no_update BEFORE UPDATE OR DELETE ON reviews FOR EACH ROW EXECUTE FUNCTION block_mutation();
CREATE TRIGGER cost_deny_keep BEFORE DELETE ON cost_ledger FOR EACH ROW EXECUTE FUNCTION block_mutation();

-- Revisions are immutable: any edit is a new revision (and therefore invalidates prior approval).
CREATE FUNCTION revisions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'revisions cannot be deleted'; END IF;
  RAISE EXCEPTION 'revisions are immutable; create a new revision';
END $$;
CREATE TRIGGER revisions_no_change BEFORE UPDATE OR DELETE ON revisions FOR EACH ROW EXECUTE FUNCTION revisions_immutable();

-- Verified claims must have evidence; sources linked to a verified claim are checked at release.
CREATE FUNCTION claims_verify_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verified AND NOT EXISTS (SELECT 1 FROM claim_sources WHERE claim_id = NEW.id) THEN
    RAISE EXCEPTION 'claim % cannot be verified without a source', NEW.id;
  END IF;
  IF NEW.verified AND (NEW.verified_by IS NULL OR NEW.verified_by = '') THEN
    RAISE EXCEPTION 'verified claim needs verified_by';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claims_guard BEFORE UPDATE ON claims FOR EACH ROW EXECUTE FUNCTION claims_verify_guard();

-- ---------------------------------------------------------------- RELEASE GATE (single enforcement point)
-- Creates an approved release only if every gate passes. Raises with a stable code otherwise.
CREATE FUNCTION release_revision(p_revision uuid, p_review uuid, p_idem text, p_owner_review uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  rev revisions%ROWTYPE; art articles%ROWTYPE; st sites%ROWTYPE; rv reviews%ROWTYPE; ow reviews%ROWTYPE;
  ks jsonb; pol jsonb; existing uuid; rid uuid; min_score int;
BEGIN
  SELECT id INTO existing FROM releases WHERE idempotency_key = p_idem;
  IF existing IS NOT NULL THEN RETURN existing; END IF;

  SELECT value INTO ks FROM app_state WHERE key = 'kill_switch';
  IF (ks->>'active')::boolean THEN RAISE EXCEPTION 'GATE:kill_switch_active'; END IF;

  SELECT * INTO rev FROM revisions WHERE id = p_revision;
  IF NOT FOUND THEN RAISE EXCEPTION 'GATE:revision_not_found'; END IF;
  SELECT * INTO art FROM articles WHERE id = rev.article_id;
  SELECT * INTO st FROM sites WHERE id = art.site_id;
  IF st.paused THEN RAISE EXCEPTION 'GATE:site_paused'; END IF;
  IF NOT (art.locale = ANY(st.enabled_locales)) THEN RAISE EXCEPTION 'GATE:locale_not_enabled'; END IF;
  IF art.current_revision_id IS DISTINCT FROM rev.id THEN RAISE EXCEPTION 'GATE:stale_revision'; END IF;

  SELECT * INTO rv FROM reviews WHERE id = p_review;
  IF NOT FOUND OR rv.revision_id <> rev.id THEN RAISE EXCEPTION 'GATE:review_not_for_revision'; END IF;
  IF rv.kind <> 'qc' THEN RAISE EXCEPTION 'GATE:not_a_qc_review'; END IF;
  IF rv.content_hash <> rev.content_hash THEN RAISE EXCEPTION 'GATE:stale_hash'; END IF;
  IF rv.policy_version <> st.policy_version THEN RAISE EXCEPTION 'GATE:policy_version_mismatch'; END IF;
  SELECT coalesce((value->>'min_score')::int, 95) INTO min_score FROM app_state WHERE key = 'policy';
  IF rv.decision <> 'approve' THEN RAISE EXCEPTION 'GATE:review_rejected'; END IF;
  IF rv.hard_block THEN RAISE EXCEPTION 'GATE:hard_block'; END IF;
  IF rv.score < min_score THEN RAISE EXCEPTION 'GATE:score_below_threshold'; END IF;
  IF rv.reviewer = rev.author_agent THEN RAISE EXCEPTION 'GATE:self_review'; END IF;
  IF NOT EXISTS (SELECT 1 FROM agents WHERE agent_id = rv.reviewer AND slug = 'editorial-auditor' AND enabled AND NOT suspended) THEN
    RAISE EXCEPTION 'GATE:reviewer_not_independent_auditor';
  END IF;
  IF (rv.evidence->>'checks_run') IS NULL OR jsonb_typeof(rv.evidence->'checks_run') <> 'array' OR jsonb_array_length(rv.evidence->'checks_run') = 0 THEN
    RAISE EXCEPTION 'GATE:missing_review_evidence';
  END IF;

  -- evidence: every material claim verified with at least one source; article kinds need >=1 claim
  IF art.kind <> 'page' AND NOT EXISTS (SELECT 1 FROM claims WHERE revision_id = rev.id) THEN
    RAISE EXCEPTION 'GATE:no_claims_recorded';
  END IF;
  IF EXISTS (SELECT 1 FROM claims c WHERE c.revision_id = rev.id AND c.material AND NOT c.verified) THEN
    RAISE EXCEPTION 'GATE:unverified_material_claim';
  END IF;
  IF EXISTS (SELECT 1 FROM claims c WHERE c.revision_id = rev.id AND c.verified AND NOT EXISTS (SELECT 1 FROM claim_sources s WHERE s.claim_id = c.id)) THEN
    RAISE EXCEPTION 'GATE:claim_without_source';
  END IF;
  -- disclosures
  IF (rev.has_affiliate OR rev.is_sponsored) AND length(trim(rev.disclosure)) = 0 THEN RAISE EXCEPTION 'GATE:missing_disclosure'; END IF;
  IF art.kind = 'sponsored' AND NOT rev.is_sponsored THEN RAISE EXCEPTION 'GATE:sponsored_not_labeled'; END IF;
  -- sensitive topics always go to the owner
  IF rev.sensitive IS NOT NULL THEN
    IF p_owner_review IS NULL THEN RAISE EXCEPTION 'GATE:sensitive_requires_owner_review'; END IF;
    SELECT * INTO ow FROM reviews WHERE id = p_owner_review;
    IF NOT FOUND OR ow.kind <> 'owner' OR ow.decision <> 'approve' OR ow.revision_id <> rev.id OR ow.content_hash <> rev.content_hash OR ow.reviewer NOT LIKE 'owner:%' THEN
      RAISE EXCEPTION 'GATE:invalid_owner_review';
    END IF;
    IF rev.sensitive = 'job_unverified' THEN RAISE EXCEPTION 'GATE:unverified_job_never_published'; END IF;
  END IF;
  -- assets must be rights-cleared and have alt text (column constraints) - hero must be wide enough when present
  IF EXISTS (SELECT 1 FROM assets WHERE revision_id = rev.id AND is_hero AND coalesce(width,0) < 1200) THEN
    RAISE EXCEPTION 'GATE:hero_image_too_small';
  END IF;

  PERFORM set_config('publishing.gate', '1', true);
  INSERT INTO releases(revision_id, review_id, owner_review_id, status, idempotency_key)
    VALUES (rev.id, rv.id, p_owner_review, 'approved', p_idem) RETURNING id INTO rid;
  PERFORM set_config('publishing.gate', '', true);
  UPDATE articles SET state = 'approved' WHERE id = art.id;
  INSERT INTO outbox(event_type, dedupe_key, payload)
    VALUES ('release.publish', 'release:' || rid::text, jsonb_build_object('release_id', rid, 'revision_id', rev.id));
  RETURN rid;
END $$;

-- Blocking direct inserts into releases: only the gate function (running as caller) may insert via a session flag.
CREATE FUNCTION releases_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('publishing.gate', true), '') <> '1' THEN
    RAISE EXCEPTION 'releases must be created through release_revision()';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER releases_gate BEFORE INSERT ON releases FOR EACH ROW EXECUTE FUNCTION releases_guard();

-- ---------------------------------------------------------------- public read model (what the independent site may see)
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

CREATE VIEW public_assets AS
SELECT x.revision_id, x.uri, x.width, x.height, x.alt_text, x.rights_note, x.is_hero
FROM assets x JOIN public_articles p ON p.revision_id = x.revision_id;

CREATE VIEW public_sources AS
SELECT DISTINCT c.revision_id, s.url, s.title, s.retrieved_at, s.published_at
FROM claims c JOIN claim_sources cs ON cs.claim_id = c.id JOIN sources s ON s.id = cs.source_id
JOIN public_articles p ON p.revision_id = c.revision_id;
