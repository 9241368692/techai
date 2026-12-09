-- Publishing OS V5 :: 006 repurposed content variants + per-site feeds + publishing capacity
SET search_path = publishing, public;
CREATE TABLE content_variants(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), revision_id uuid NOT NULL REFERENCES revisions, content_hash text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('summary','carousel','script','infographic','linkedin_article','newsletter_blurb')),
  body jsonb NOT NULL, files text[] NOT NULL DEFAULT '{}', claim_refs uuid[] NOT NULL DEFAULT '{}',
  rights_note text NOT NULL DEFAULT 'Original work derived from an approved revision; no third-party media.',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(revision_id, kind)
);
CREATE TABLE site_feeds(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES sites, url text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('trends','competitor','jobs')), industry_hint text REFERENCES industry_registry,
  enabled boolean NOT NULL DEFAULT true, added_by text NOT NULL, UNIQUE(site_id, url, purpose)
);
ALTER TABLE sites ADD COLUMN weekly_capacity int NOT NULL DEFAULT 3 CHECK (weekly_capacity BETWEEN 0 AND 50);   -- V5 pilot: 2-3 useful articles/week per property
ALTER TABLE articles ADD COLUMN format text;
