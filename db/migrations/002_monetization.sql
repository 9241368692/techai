-- Publishing OS V2 :: 002 monetization engine (25 methods)
SET search_path TO publishing, public;


-- ---------------------------------------------------------------- seed B01..B12 (logical agent roles)
INSERT INTO agents(agent_id,slug,name,mission,permissions,monetization_methods) VALUES
('B01','publishing-director','Publishing Director','Prioritize editorial backlog, allocate budget, resolve dependencies.',ARRAY['tasks.create','tasks.read','budget.read','budget.reserve','sources.read','monetization.read','monetization.write:sponsorship','monetization.write:membership','monetization.write:licensing'],ARRAY['M15','M17','M18','M21','M25']),
('B02','trend-research','Trend Research','Find timely topics using official announcements, RSS and permitted sources.',ARRAY['tasks.read','sources.write','feeds.fetch','budget.reserve'],ARRAY[]::text[]),
('B03','seo-research','SEO Research','Cluster search intent, detect cannibalization, plan internal links.',ARRAY['tasks.read','sources.read','briefs.write','budget.reserve'],ARRAY[]::text[]),
('B04','fact-checker','Fact Checker','Verify each material claim against primary sources and independent corroboration where needed.',ARRAY['tasks.read','sources.read','claims.write','claims.verify','budget.reserve'],ARRAY[]::text[]),
('B05','article-writer','Article Writer','Write original useful articles with analysis and source attribution; localize rather than mechanically translate.',ARRAY['tasks.read','sources.read','claims.write','drafts.write','budget.reserve','monetization.write:product'],ARRAY['M22','M23','M24']),
('B06','creative-designer','Creative Designer','Produce licensed or original editorial images and accessible alt text.',ARRAY['tasks.read','assets.write','budget.reserve'],ARRAY[]::text[]),
('B07','editorial-auditor','Editorial Auditor','Independently score drafts and enforce hard blocks.',ARRAY['tasks.read','sources.read','claims.read','reviews.write','monetization.write:jobs','monetization.read'],ARRAY['M16','M20']),
('B08','cms-publisher','CMS Publisher','Publish only approved immutable revisions via scoped CMS credentials.',ARRAY['tasks.read','release.publish','outbox.process'],ARRAY[]::text[]),
('B09','discover-specialist','Discover Specialist','Audit mobile experience, image previews, titles and structured data.',ARRAY['tasks.read','site.audit'],ARRAY[]::text[]),
('B10','ad-monetization','Ad Monetization','Monitor approved ad placements, RPM and invalid traffic.',ARRAY['tasks.read','metrics.read','monetization.read','monetization.write:ad','revenue.import'],ARRAY['M01','M02','M03','M04','M05','M06','M07','M08']),
('B11','affiliate-revenue','Affiliate Revenue','Find relevant approved programs and maintain disclosures and links.',ARRAY['tasks.read','links.check','monetization.read','monetization.write:affiliate','monetization.write:b2b_lead','revenue.import'],ARRAY['M09','M10','M11','M12','M13','M14','M19']),
('B12','analytics-growth','Analytics & Growth','Import analytics, compare cohorts and propose content improvements.',ARRAY['tasks.read','metrics.write','metrics.read','revenue.import'],ARRAY[]::text[]);

CREATE TABLE monetization_methods(
  id text PRIMARY KEY CHECK (id ~ '^M(0[1-9]|1[0-9]|2[0-5])$'),
  name text NOT NULL,
  owner_agent text NOT NULL REFERENCES agents,
  family text NOT NULL CHECK (family IN ('ad','newsletter','affiliate','b2b_lead','sponsorship','jobs','membership','product','licensing')),
  phase int NOT NULL,
  gate text NOT NULL,
  needs_external_account boolean NOT NULL,
  needs_contract boolean NOT NULL DEFAULT false,
  takes_fee boolean NOT NULL DEFAULT false      -- revenue share / transaction fee => must be disclosed + approved
);

CREATE TABLE monetization_activation(
  site_id uuid NOT NULL REFERENCES sites,
  method_id text NOT NULL REFERENCES monetization_methods,
  state text NOT NULL DEFAULT 'disabled' CHECK (state IN ('disabled','evaluating','eligible','approved','active','paused','rejected')),
  terms_url text, terms_version text, terms_date date,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  fee_disclosure text, fee_acknowledged_by text,
  credentials_ref text,                          -- vault secret name; never the secret itself
  approved_by text, approved_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(site_id, method_id)
);
CREATE TABLE activation_history(
  id bigserial PRIMARY KEY,
  site_id uuid NOT NULL, method_id text NOT NULL,
  from_state text, to_state text NOT NULL, actor text NOT NULL, note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER activation_history_append_only BEFORE UPDATE OR DELETE ON activation_history FOR EACH ROW EXECUTE FUNCTION block_mutation();

CREATE TABLE contracts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  method_id text NOT NULL REFERENCES monetization_methods,
  org_id uuid,
  title text NOT NULL,
  terms_version text NOT NULL,
  document_ref text NOT NULL,                    -- reference to the signed agreement held by the owner
  signed_at timestamptz,
  approved_by text,
  value_inr numeric(14,2) CHECK (value_inr IS NULL OR value_inr >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Legal activation gate. Core checks live in the database so no code path can skip them.
CREATE FUNCTION activation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m monetization_methods%ROWTYPE; st sites%ROWTYPE; ks jsonb; ok boolean;
BEGIN
  SELECT * INTO m FROM monetization_methods WHERE id = NEW.method_id;
  SELECT * INTO st FROM sites WHERE id = NEW.site_id;
  IF TG_OP = 'UPDATE' AND OLD.state = NEW.state THEN NEW.updated_at := now(); RETURN NEW; END IF;
  ok := CASE
    WHEN TG_OP = 'INSERT' THEN NEW.state = 'disabled'
    WHEN OLD.state = 'disabled'   THEN NEW.state IN ('evaluating','rejected')
    WHEN OLD.state = 'evaluating' THEN NEW.state IN ('eligible','rejected','disabled')
    WHEN OLD.state = 'eligible'   THEN NEW.state IN ('approved','rejected','evaluating')
    WHEN OLD.state = 'approved'   THEN NEW.state IN ('active','paused','rejected','evaluating')
    WHEN OLD.state = 'active'     THEN NEW.state IN ('paused','rejected')
    WHEN OLD.state = 'paused'     THEN NEW.state IN ('active','rejected','evaluating')
    WHEN OLD.state = 'rejected'   THEN NEW.state IN ('evaluating','disabled')
    ELSE false END;
  IF NOT ok THEN RAISE EXCEPTION 'ACT:illegal_transition % -> %', coalesce(OLD.state,'(new)'), NEW.state; END IF;

  IF NEW.state IN ('eligible','approved','active') THEN
    IF NEW.terms_url IS NULL OR NEW.terms_version IS NULL OR NEW.terms_date IS NULL THEN RAISE EXCEPTION 'ACT:terms_missing'; END IF;
    IF NEW.evidence IS NULL OR NEW.evidence = '{}'::jsonb OR NOT (NEW.evidence ? 'eligibility_notes') THEN RAISE EXCEPTION 'ACT:eligibility_evidence_missing'; END IF;
  END IF;
  IF NEW.state IN ('approved','active') THEN
    IF NEW.approved_by IS NULL OR NEW.approved_by NOT LIKE 'owner:%' OR NEW.approved_at IS NULL THEN RAISE EXCEPTION 'ACT:owner_approval_missing'; END IF;
    IF m.takes_fee AND (NEW.fee_disclosure IS NULL OR length(trim(NEW.fee_disclosure)) = 0 OR NEW.fee_acknowledged_by IS NULL OR NEW.fee_acknowledged_by NOT LIKE 'owner:%') THEN
      RAISE EXCEPTION 'ACT:fee_disclosure_not_acknowledged';
    END IF;
  END IF;
  IF NEW.state = 'active' THEN
    SELECT value INTO ks FROM app_state WHERE key = 'kill_switch';
    IF (ks->>'active')::boolean THEN RAISE EXCEPTION 'ACT:kill_switch_active'; END IF;
    IF st.paused THEN RAISE EXCEPTION 'ACT:site_paused'; END IF;
    IF m.needs_external_account AND (NEW.credentials_ref IS NULL OR NEW.credentials_ref = '') THEN RAISE EXCEPTION 'ACT:credentials_missing'; END IF;
    IF m.needs_contract AND NOT EXISTS (SELECT 1 FROM contracts c WHERE c.site_id = NEW.site_id AND c.method_id = NEW.method_id AND c.signed_at IS NOT NULL AND c.approved_by LIKE 'owner:%') THEN
      RAISE EXCEPTION 'ACT:signed_contract_missing';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER activation_gate BEFORE INSERT OR UPDATE ON monetization_activation FOR EACH ROW EXECUTE FUNCTION activation_guard();

-- Kill switch / site pause forces every active method to paused (revenue paths stop immediately).
CREATE FUNCTION pause_all_active(p_site uuid, p_actor text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int := 0; r record;
BEGIN
  FOR r IN SELECT site_id, method_id FROM monetization_activation WHERE state = 'active' AND (p_site IS NULL OR site_id = p_site) LOOP
    UPDATE monetization_activation SET state = 'paused' WHERE site_id = r.site_id AND method_id = r.method_id;
    INSERT INTO activation_history(site_id, method_id, from_state, to_state, actor, note) VALUES (r.site_id, r.method_id, 'active', 'paused', p_actor, 'emergency pause');
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ---------------------------------------------------------------- revenue ledger
CREATE TABLE revenue_entries(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  method_id text NOT NULL REFERENCES monetization_methods,
  provider text NOT NULL,
  external_key text NOT NULL,
  article_id uuid REFERENCES articles,
  locale text,
  currency char(3) NOT NULL,
  gross numeric(18,4) NOT NULL,
  fees numeric(18,4) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  refunds numeric(18,4) NOT NULL DEFAULT 0 CHECK (refunds >= 0),
  withholding numeric(18,4) NOT NULL DEFAULT 0 CHECK (withholding >= 0),
  fx_inr numeric(18,8) NOT NULL CHECK (fx_inr > 0),
  fx_source text,
  status text NOT NULL CHECK (status IN ('estimated','final','paid','void')),
  earned_on date NOT NULL,
  paid_on date,
  is_demo boolean NOT NULL DEFAULT false,
  net_inr numeric(18,4) GENERATED ALWAYS AS (round((gross - fees - refunds - withholding) * fx_inr, 4)) STORED,
  gross_inr numeric(18,4) GENERATED ALWAYS AS (round(gross * fx_inr, 4)) STORED,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(site_id, provider, external_key),
  CHECK ((currency = 'INR' AND fx_inr = 1) OR (currency <> 'INR' AND fx_source IS NOT NULL AND length(fx_source) > 0)),
  CHECK (status <> 'paid' OR paid_on IS NOT NULL)
);
CREATE INDEX revenue_site_day ON revenue_entries(site_id, earned_on);

CREATE FUNCTION revenue_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT state INTO st FROM monetization_activation WHERE site_id = NEW.site_id AND method_id = NEW.method_id;
    IF NOT NEW.is_demo AND coalesce(st,'disabled') NOT IN ('approved','active','paused') THEN
      RAISE EXCEPTION 'REV:method_not_authorized (state=%)', coalesce(st,'disabled');
    END IF;
    IF NEW.article_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM articles WHERE id = NEW.article_id AND site_id = NEW.site_id) THEN
      RAISE EXCEPTION 'REV:article_not_in_site';
    END IF;
  ELSE
    IF OLD.status IN ('final','paid') AND NEW.status = 'estimated' THEN RAISE EXCEPTION 'REV:cannot_downgrade_final'; END IF;
    IF OLD.status = 'paid' AND NEW.status NOT IN ('paid','void') THEN RAISE EXCEPTION 'REV:paid_is_terminal'; END IF;
    IF (NEW.site_id, NEW.provider, NEW.external_key, NEW.earned_on) IS DISTINCT FROM (OLD.site_id, OLD.provider, OLD.external_key, OLD.earned_on) THEN RAISE EXCEPTION 'REV:identity_immutable'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER revenue_gate BEFORE INSERT OR UPDATE ON revenue_entries FOR EACH ROW EXECUTE FUNCTION revenue_guard();
CREATE TRIGGER revenue_no_delete BEFORE DELETE ON revenue_entries FOR EACH ROW EXECUTE FUNCTION block_mutation();

CREATE TABLE payouts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  provider text NOT NULL,
  period_start date NOT NULL, period_end date NOT NULL,
  currency char(3) NOT NULL,
  received numeric(18,4) NOT NULL CHECK (received >= 0),
  paid_on date NOT NULL,
  reference text NOT NULL,
  expected_net numeric(18,4),
  difference numeric(18,4),
  reconciled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(site_id, provider, reference)
);

-- ---------------------------------------------------------------- CRM + sponsorship (M04 M15 M16 M17 M18)
CREATE TABLE crm_orgs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, kind text NOT NULL DEFAULT 'advertiser' CHECK (kind IN ('advertiser','sponsor','partner','licensee','employer','recipient','issuer')),
  website text, contact_name text, contact_email text, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE contracts ADD CONSTRAINT fk_contract_org FOREIGN KEY(org_id) REFERENCES crm_orgs;
CREATE TABLE crm_inquiries(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  org_id uuid REFERENCES crm_orgs,
  name text NOT NULL, email text NOT NULL, company text, message text NOT NULL,
  interest text NOT NULL DEFAULT 'general',
  source text NOT NULL DEFAULT 'public_form' CHECK (source IN ('public_form','manual')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','quoted','won','lost','spam')),
  notes text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sponsorship_orders(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  method_id text NOT NULL REFERENCES monetization_methods CHECK (method_id IN ('M15','M16','M17','M18')),
  contract_id uuid REFERENCES contracts,
  org_id uuid REFERENCES crm_orgs,
  article_id uuid REFERENCES articles,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','agreed','in_production','in_review','delivered','cancelled')),
  label_text text NOT NULL DEFAULT '',
  independent_verdict_attested boolean NOT NULL DEFAULT false,   -- M16: payment never buys a verdict
  issuer_verified_by text, issuer_evidence jsonb,                -- M17: verify issuer + claims
  deliverables jsonb NOT NULL DEFAULT '[]'::jsonb,
  delivered_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION sponsorship_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('in_production','in_review','delivered') THEN
    IF NEW.method_id IN ('M15','M16','M18') AND NEW.contract_id IS NULL THEN RAISE EXCEPTION 'SPN:signed_contract_required'; END IF;
    IF NEW.contract_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contracts WHERE id = NEW.contract_id AND signed_at IS NOT NULL AND approved_by LIKE 'owner:%') THEN RAISE EXCEPTION 'SPN:contract_not_signed_or_approved'; END IF;
    IF NEW.method_id IN ('M15','M16','M17') AND length(trim(NEW.label_text)) = 0 THEN RAISE EXCEPTION 'SPN:paid_label_required'; END IF;
    IF NEW.method_id = 'M16' AND NOT NEW.independent_verdict_attested THEN RAISE EXCEPTION 'SPN:independent_verdict_attestation_required'; END IF;
    IF NEW.method_id = 'M17' AND (NEW.issuer_verified_by IS NULL OR NEW.issuer_evidence IS NULL) THEN RAISE EXCEPTION 'SPN:issuer_verification_required'; END IF;
  END IF;
  IF NEW.status = 'delivered' AND NEW.method_id IN ('M15','M16','M17') THEN
    IF NEW.article_id IS NULL THEN RAISE EXCEPTION 'SPN:article_required'; END IF;
    IF NOT EXISTS (SELECT 1 FROM releases r JOIN revisions v ON v.id = r.revision_id WHERE v.article_id = NEW.article_id AND r.status = 'published' AND v.is_sponsored) THEN
      RAISE EXCEPTION 'SPN:published_labeled_article_required';
    END IF;
    NEW.delivered_at := coalesce(NEW.delivered_at, now());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sponsorship_gate BEFORE INSERT OR UPDATE ON sponsorship_orders FOR EACH ROW EXECUTE FUNCTION sponsorship_guard();

-- ---------------------------------------------------------------- ads (M01..M07)
CREATE TABLE ad_creatives(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites, org_id uuid REFERENCES crm_orgs,
  name text NOT NULL, image_uri text NOT NULL, click_url text NOT NULL, alt_text text NOT NULL,
  label_text text NOT NULL DEFAULT 'Advertisement',
  approved_by text, approved_at timestamptz,
  valid_from date, valid_to date
);
CREATE TABLE ad_placements(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  method_id text NOT NULL REFERENCES monetization_methods,
  slot_key text NOT NULL,
  format text NOT NULL CHECK (format IN ('display','native','banner','video','anchor','interstitial')),
  position text NOT NULL CHECK (position IN ('header','in_article','sidebar','footer','anchor_bottom')),
  network text NOT NULL,
  reserved_height_px int NOT NULL CHECK (reserved_height_px BETWEEN 50 AND 600),   -- CLS protection
  creative_id uuid REFERENCES ad_creatives,
  enabled boolean NOT NULL DEFAULT false,
  UNIQUE(site_id, slot_key)
);
CREATE FUNCTION placement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF NEW.format = 'interstitial' AND NEW.network = 'custom' THEN RAISE EXCEPTION 'AD:custom_interstitials_forbidden'; END IF;
  IF NEW.enabled THEN
    SELECT state INTO st FROM monetization_activation WHERE site_id = NEW.site_id AND method_id = NEW.method_id;
    IF coalesce(st,'disabled') <> 'active' THEN RAISE EXCEPTION 'AD:method_not_active'; END IF;
    IF NEW.method_id = 'M04' AND NOT EXISTS (SELECT 1 FROM ad_creatives WHERE id = NEW.creative_id AND approved_by LIKE 'owner:%') THEN RAISE EXCEPTION 'AD:approved_creative_required'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER placement_gate BEFORE INSERT OR UPDATE ON ad_placements FOR EACH ROW EXECUTE FUNCTION placement_guard();

-- ---------------------------------------------------------------- affiliate / CPA / B2B (M09..M14, M19)
CREATE TABLE affiliate_programs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid REFERENCES sites,
  method_id text NOT NULL REFERENCES monetization_methods,
  name text NOT NULL,
  network text,
  approved boolean NOT NULL DEFAULT false,
  approved_by text,
  terms_url text,
  commission_note text,
  UNIQUE(site_id, name)
);
CREATE TABLE affiliate_links(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id uuid NOT NULL REFERENCES affiliate_programs,
  article_id uuid REFERENCES articles,
  label text NOT NULL,
  url text NOT NULL CHECK (url ~* '^https://'),
  rel text NOT NULL DEFAULT 'sponsored nofollow noopener' CHECK (rel LIKE '%sponsored%'),
  status text NOT NULL DEFAULT 'unchecked' CHECK (status IN ('unchecked','ok','broken','blocked')),
  http_status int, last_checked_at timestamptz,
  active boolean NOT NULL DEFAULT false
);
CREATE FUNCTION affiliate_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p affiliate_programs%ROWTYPE; st text;
BEGIN
  IF NEW.active THEN
    SELECT * INTO p FROM affiliate_programs WHERE id = NEW.program_id;
    IF NOT p.approved OR p.approved_by IS NULL OR p.approved_by NOT LIKE 'owner:%' THEN RAISE EXCEPTION 'AFF:program_not_approved'; END IF;
    SELECT state INTO st FROM monetization_activation WHERE site_id = p.site_id AND method_id = p.method_id;
    IF coalesce(st,'disabled') <> 'active' THEN RAISE EXCEPTION 'AFF:method_not_active'; END IF;
    IF NEW.status IN ('broken','blocked') THEN RAISE EXCEPTION 'AFF:link_unhealthy'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aff_link_gate BEFORE INSERT OR UPDATE ON affiliate_links FOR EACH ROW EXECUTE FUNCTION affiliate_link_guard();
CREATE TABLE affiliate_link_checks(
  id bigserial PRIMARY KEY, link_id uuid NOT NULL REFERENCES affiliate_links ON DELETE CASCADE,
  http_status int, ok boolean NOT NULL, detail text, checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE b2b_leads(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  name text NOT NULL, email text NOT NULL, company text, need text NOT NULL,
  consent_given boolean NOT NULL CHECK (consent_given),
  consent_text text NOT NULL, consent_version text NOT NULL, consent_at timestamptz NOT NULL DEFAULT now(),
  recipient_org_id uuid REFERENCES crm_orgs,
  recipient_approved_by text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','qualified','shared','rejected','erased')),
  shared_at timestamptz
);
CREATE FUNCTION lead_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'shared' THEN
    IF NEW.recipient_org_id IS NULL OR NEW.recipient_approved_by IS NULL OR NEW.recipient_approved_by NOT LIKE 'owner:%' THEN RAISE EXCEPTION 'LEAD:approved_recipient_required'; END IF;
    IF NOT NEW.consent_given THEN RAISE EXCEPTION 'LEAD:consent_required'; END IF;
    NEW.shared_at := coalesce(NEW.shared_at, now());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_gate BEFORE INSERT OR UPDATE ON b2b_leads FOR EACH ROW EXECUTE FUNCTION lead_guard();

-- ---------------------------------------------------------------- newsletter (M08), jobs (M20)
CREATE TABLE subscribers(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  email text NOT NULL, locale text NOT NULL DEFAULT 'en',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','unsubscribed')),
  confirm_token_hash text NOT NULL, unsub_token_hash text NOT NULL,
  consent_text text NOT NULL, consent_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz, unsubscribed_at timestamptz,
  UNIQUE(site_id, email)
);
CREATE TABLE newsletter_issues(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  subject text NOT NULL, body text NOT NULL,
  sponsor_order_id uuid REFERENCES sponsorship_orders,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','exported','sent')),
  approved_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE job_submissions(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites,
  employer_name text NOT NULL, employer_domain text NOT NULL, contact_email text NOT NULL,
  title text NOT NULL, location text NOT NULL, apply_url text NOT NULL CHECK (apply_url ~* '^https://'),
  description text NOT NULL,
  applicant_fee boolean NOT NULL DEFAULT false CHECK (NOT applicant_fee),   -- fake/fee jobs are rejected by constraint
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','verifying','verified','rejected','published')),
  verification jsonb NOT NULL DEFAULT '{}'::jsonb, verified_by text,
  article_id uuid REFERENCES articles, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('verified','published') THEN
    IF NEW.verified_by IS NULL OR NOT (NEW.verification ?& ARRAY['employer_domain_checked','apply_url_matches_domain','no_applicant_fee','listing_confirmed_at_source']) THEN RAISE EXCEPTION 'JOB:verification_incomplete'; END IF;
    IF (NEW.verification->>'apply_url_matches_domain') <> 'true' OR (NEW.verification->>'no_applicant_fee') <> 'true' OR (NEW.verification->>'employer_domain_checked') <> 'true' OR (NEW.verification->>'listing_confirmed_at_source') <> 'true' THEN RAISE EXCEPTION 'JOB:verification_failed'; END IF;
  END IF;
  IF NEW.status = 'published' AND NEW.article_id IS NULL THEN RAISE EXCEPTION 'JOB:article_required'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_gate BEFORE INSERT OR UPDATE ON job_submissions FOR EACH ROW EXECUTE FUNCTION job_guard();

-- ---------------------------------------------------------------- membership (M21), products (M22/23/24), licensing (M25)
CREATE TABLE membership_plans(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  name text NOT NULL, price_inr numeric(12,2) NOT NULL CHECK (price_inr >= 0), interval text NOT NULL CHECK (interval IN ('month','year')),
  entitlements text[] NOT NULL DEFAULT '{}', cancellation_terms text NOT NULL, active boolean NOT NULL DEFAULT false,
  UNIQUE(site_id, name)
);
CREATE TABLE members(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  plan_id uuid NOT NULL REFERENCES membership_plans, email text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','cancelled','expired')),
  payment_mode text NOT NULL CHECK (payment_mode IN ('sandbox','manual')),   -- never collects card data
  payment_ref text, started_at timestamptz, cancelled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE products(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  method_id text NOT NULL REFERENCES monetization_methods CHECK (method_id IN ('M22','M23','M24')),
  slug text NOT NULL, title text NOT NULL, description text NOT NULL,
  price_inr numeric(12,2) NOT NULL CHECK (price_inr >= 0),
  license_terms text NOT NULL DEFAULT '', refund_terms text NOT NULL DEFAULT '',
  originality_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  learning_claims jsonb NOT NULL DEFAULT '[]'::jsonb,
  preview_text text, file_sha256 text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','approved','published','archived')),
  approved_by text, UNIQUE(site_id, slug)
);
CREATE FUNCTION product_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF NEW.status IN ('approved','published') THEN
    IF NEW.approved_by IS NULL OR NEW.approved_by NOT LIKE 'owner:%' THEN RAISE EXCEPTION 'PRD:owner_approval_required'; END IF;
    IF NOT (NEW.originality_evidence ? 'original_work_attestation') THEN RAISE EXCEPTION 'PRD:originality_evidence_required'; END IF;
    IF NEW.method_id IN ('M22','M23') AND length(trim(NEW.license_terms)) = 0 THEN RAISE EXCEPTION 'PRD:license_terms_required'; END IF;
    IF length(trim(NEW.refund_terms)) = 0 THEN RAISE EXCEPTION 'PRD:refund_terms_required'; END IF;
    IF NEW.method_id = 'M22' AND (NEW.preview_text IS NULL OR length(NEW.preview_text) < 50) THEN RAISE EXCEPTION 'PRD:preview_required'; END IF;
    IF NEW.method_id IN ('M22','M23') AND NEW.file_sha256 IS NULL THEN RAISE EXCEPTION 'PRD:delivery_file_required'; END IF;
    IF NEW.method_id = 'M24' AND jsonb_array_length(NEW.learning_claims) = 0 THEN RAISE EXCEPTION 'PRD:learning_claims_required'; END IF;
  END IF;
  IF NEW.status = 'published' THEN
    SELECT state INTO st FROM monetization_activation WHERE site_id = NEW.site_id AND method_id = NEW.method_id;
    IF coalesce(st,'disabled') <> 'active' THEN RAISE EXCEPTION 'PRD:method_not_active'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_gate BEFORE INSERT OR UPDATE ON products FOR EACH ROW EXECUTE FUNCTION product_guard();
CREATE TABLE course_modules(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid NOT NULL REFERENCES products ON DELETE CASCADE,
  position int NOT NULL, title text NOT NULL, content text NOT NULL, UNIQUE(product_id, position)
);
CREATE TABLE orders(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  product_id uuid NOT NULL REFERENCES products, buyer_email text NOT NULL,
  amount_inr numeric(12,2) NOT NULL CHECK (amount_inr >= 0),
  payment_mode text NOT NULL CHECK (payment_mode IN ('sandbox','manual')), payment_ref text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','fulfilled','refunded','cancelled')),
  download_token_hash text, token_expires_at timestamptz, downloads int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), fulfilled_at timestamptz
);
CREATE TABLE rights_ledger(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  article_id uuid REFERENCES articles, asset_id uuid REFERENCES assets,
  rights_holder text NOT NULL, origin text NOT NULL CHECK (origin IN ('original','licensed_in','commissioned','public_domain')),
  proof_ref text NOT NULL, can_sublicense boolean NOT NULL DEFAULT false, notes text
);
CREATE TABLE license_grants(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites,
  rights_id uuid NOT NULL REFERENCES rights_ledger, licensee_org_id uuid NOT NULL REFERENCES crm_orgs,
  contract_id uuid REFERENCES contracts, scope text NOT NULL, starts_on date NOT NULL, ends_on date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expired','revoked'))
);
CREATE FUNCTION license_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r rights_ledger%ROWTYPE;
BEGIN
  IF NEW.status = 'active' THEN
    SELECT * INTO r FROM rights_ledger WHERE id = NEW.rights_id;
    IF r.origin = 'licensed_in' AND NOT r.can_sublicense THEN RAISE EXCEPTION 'LIC:cannot_sublicense_licensed_in_work'; END IF;
    IF NEW.contract_id IS NULL OR NOT EXISTS (SELECT 1 FROM contracts WHERE id = NEW.contract_id AND signed_at IS NOT NULL AND approved_by LIKE 'owner:%') THEN RAISE EXCEPTION 'LIC:signed_license_agreement_required'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER license_gate BEFORE INSERT OR UPDATE ON license_grants FOR EACH ROW EXECUTE FUNCTION license_guard();

-- ---------------------------------------------------------------- seed the 25 methods (mirrors monetization_registry.json)
INSERT INTO monetization_methods(id,name,owner_agent,family,phase,gate,needs_external_account,needs_contract,takes_fee) VALUES
('M01','Display ads','B10','ad',1,'Approved AdSense account; impressions and finalized earnings',true,false,true),
('M02','Programmatic ads','B10','ad',2,'Approved network; check exclusivity and revenue share',true,false,true),
('M03','Native ads','B10','ad',2,'Clearly labeled recommendations; network approval',true,false,true),
('M04','Direct banner ads','B10','ad',2,'Signed advertiser agreement and approved creative',false,true,false),
('M05','Video ads','B10','ad',2,'Licensed video inventory and approved player',true,false,true),
('M06','Sticky ads','B10','ad',2,'Network-approved anchor format; accessibility',true,false,true),
('M07','Interstitial ads','B10','ad',2,'Only permitted network-managed formats; no obstructive custom popups',true,false,true),
('M08','Newsletter ads','B10','newsletter',2,'Opt-in subscribers and sponsor approval',false,true,false),
('M09','Hosting affiliate','B11','affiliate',1,'Approved hosting program; tracked disclosed links',true,false,false),
('M10','AI tools affiliate','B11','affiliate',1,'Approved AI vendor program; truthful comparisons',true,false,false),
('M11','E-commerce affiliate','B11','affiliate',1,'Approved retailer program; price freshness',true,false,false),
('M12','SaaS affiliate','B11','affiliate',1,'Approved software program; conversion reporting',true,false,false),
('M13','Course affiliate','B11','affiliate',1,'Approved education program; no false outcomes',true,false,false),
('M14','CPA marketing','B11','affiliate',2,'Approved offer; valid voluntary conversions',true,false,false),
('M15','Sponsored articles','B01','sponsorship',3,'Signed agreement; clear paid label and independent review',false,true,false),
('M16','Sponsored reviews','B07','sponsorship',3,'Disclose payment; never sell positive verdicts',false,true,false),
('M17','Press releases','B01','sponsorship',3,'Label supplied material; verify issuer and claims',false,false,false),
('M18','Brand partnerships','B01','sponsorship',3,'Founder-approved contract and deliverables',false,true,false),
('M19','B2B leads','B11','b2b_lead',3,'Explicit consent and approved recipient; no personal data resale',false,false,false),
('M20','Paid jobs','B07','jobs',3,'Verify employer and listing; no applicant fees or fake jobs',false,false,false),
('M21','Premium membership','B01','membership',3,'Entitlements, cancellation and approved payment provider',true,false,true),
('M22','Research reports','B05','product',3,'Original evidence, preview and delivery rights',false,false,false),
('M23','Digital products','B05','product',3,'Original licensed files, fulfillment and refund terms',false,false,false),
('M24','Online courses','B05','product',3,'Original curriculum and truthful learning claims',false,false,false),
('M25','Content licensing','B01','licensing',3,'Rights ledger and signed license agreement',false,true,false);
