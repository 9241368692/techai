-- Proposed additive migration; run after schema.sql only on fresh staging or adapt to existing migrations.
SET search_path TO publishing, public;
CREATE TABLE industry_registry(id text PRIMARY KEY, name text NOT NULL, risk text NOT NULL, state text NOT NULL, evidence jsonb NOT NULL DEFAULT '[]');
CREATE TABLE industry_hubs(site_id uuid REFERENCES sites, industry_id text REFERENCES industry_registry, locale text NOT NULL, slug text NOT NULL, state text NOT NULL DEFAULT 'candidate', PRIMARY KEY(site_id,industry_id,locale), UNIQUE(site_id,locale,slug));
ALTER TABLE articles ADD COLUMN industry_id text REFERENCES industry_registry;
CREATE TABLE industry_opportunities(id uuid PRIMARY KEY, industry_id text REFERENCES industry_registry, locale text NOT NULL, topic text NOT NULL, score numeric CHECK(score BETWEEN 0 AND 100), evidence jsonb NOT NULL, created_at timestamptz DEFAULT now());
CREATE TABLE industry_metrics(site_id uuid REFERENCES sites, industry_id text REFERENCES industry_registry, day date, locale text, country text, device text, source text, pageviews bigint CHECK(pageviews>=0), ad_inr numeric, attribution_note text, PRIMARY KEY(site_id,industry_id,day,locale,country,device,source));
CREATE TABLE expert_reviews(id uuid PRIMARY KEY, revision_id uuid REFERENCES revisions, reviewer_id text NOT NULL, qualification_evidence text NOT NULL, jurisdiction text NOT NULL, approved boolean NOT NULL, content_hash text NOT NULL, reviewed_at timestamptz DEFAULT now());
-- Enforce expert review and tenant scope in release transaction; do not trust client-supplied risk or score.
