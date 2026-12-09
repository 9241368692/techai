-- Publishing OS V2 :: 004 separate jobs site (e.g. workfromhomejobai) + structured job listings
SET search_path = publishing, public;
ALTER TABLE sites ADD COLUMN site_kind text NOT NULL DEFAULT 'blog' CHECK (site_kind IN ('blog','jobs'));
ALTER TABLE job_submissions
  ADD COLUMN employment_type text NOT NULL DEFAULT 'FULL_TIME' CHECK (employment_type IN ('FULL_TIME','PART_TIME','CONTRACTOR','TEMPORARY','INTERN','OTHER')),
  ADD COLUMN remote boolean NOT NULL DEFAULT true,
  ADD COLUMN salary_text text,
  ADD COLUMN valid_through date,
  ADD COLUMN published_at timestamptz,
  ADD COLUMN published_by text,
  ADD COLUMN is_demo boolean NOT NULL DEFAULT false;            -- staging demo listings; shown with a DEMO banner, refused in production by the seed script
-- 002 required a job article for 'published'. Listings on the jobs site are structured pages instead, so an owner publish
-- (enforced below) replaces the article requirement. All verification checks from 002 still apply unchanged.
CREATE OR REPLACE FUNCTION job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('verified','published') THEN
    IF NEW.verified_by IS NULL OR NOT (NEW.verification ?& ARRAY['employer_domain_checked','apply_url_matches_domain','no_applicant_fee','listing_confirmed_at_source']) THEN RAISE EXCEPTION 'JOB:verification_incomplete'; END IF;
    IF (NEW.verification->>'apply_url_matches_domain') <> 'true' OR (NEW.verification->>'no_applicant_fee') <> 'true' OR (NEW.verification->>'employer_domain_checked') <> 'true' OR (NEW.verification->>'listing_confirmed_at_source') <> 'true' THEN RAISE EXCEPTION 'JOB:verification_failed'; END IF;
  END IF;
  IF NEW.status = 'published' AND NEW.article_id IS NULL AND coalesce(NEW.published_by,'') NOT LIKE 'owner:%' THEN RAISE EXCEPTION 'JOB:article_or_owner_publish_required'; END IF;
  RETURN NEW;
END $$;
-- A listing becomes public only after (1) a real verification pass and (2) an explicit owner publish. Enforced here, not only in app code.
CREATE FUNCTION jobs_publish_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published' THEN
    IF OLD.status <> 'verified' THEN RAISE EXCEPTION 'JOB:not_verified'; END IF;
    IF coalesce(NEW.published_by,'') NOT LIKE 'owner:%' THEN RAISE EXCEPTION 'JOB:owner_required'; END IF;
    IF NOT coalesce((NEW.verification->>'listing_confirmed_at_source')::boolean,false) OR NOT coalesce((NEW.verification->>'no_applicant_fee')::boolean,false) THEN RAISE EXCEPTION 'JOB:verification_incomplete'; END IF;
    NEW.published_at := now();
    IF NEW.valid_through IS NULL THEN NEW.valid_through := current_date + 30; END IF;     -- listings expire; nothing stays up forever
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER jobs_publish_guard BEFORE UPDATE ON job_submissions FOR EACH ROW EXECUTE FUNCTION jobs_publish_guard();
CREATE VIEW public_jobs AS
  SELECT id, site_id, is_demo, employer_name, employer_domain, title, location, apply_url, description, employment_type, remote, salary_text, valid_through, published_at
  FROM job_submissions WHERE status='published' AND valid_through >= current_date;     -- no contact email, no verification internals
GRANT SELECT ON public_jobs TO pubos_site;
GRANT SELECT (site_kind) ON sites TO pubos_site;
GRANT INSERT (employment_type, remote, salary_text) ON job_submissions TO pubos_site;
