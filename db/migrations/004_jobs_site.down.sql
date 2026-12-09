SET search_path = publishing, public;
DROP VIEW IF EXISTS public_jobs;
DROP TRIGGER IF EXISTS jobs_publish_guard ON job_submissions;
DROP FUNCTION IF EXISTS jobs_publish_guard();
CREATE OR REPLACE FUNCTION job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('verified','published') THEN
    IF NEW.verified_by IS NULL OR NOT (NEW.verification ?& ARRAY['employer_domain_checked','apply_url_matches_domain','no_applicant_fee','listing_confirmed_at_source']) THEN RAISE EXCEPTION 'JOB:verification_incomplete'; END IF;
    IF (NEW.verification->>'apply_url_matches_domain') <> 'true' OR (NEW.verification->>'no_applicant_fee') <> 'true' OR (NEW.verification->>'employer_domain_checked') <> 'true' OR (NEW.verification->>'listing_confirmed_at_source') <> 'true' THEN RAISE EXCEPTION 'JOB:verification_failed'; END IF;
  END IF;
  IF NEW.status = 'published' AND NEW.article_id IS NULL THEN RAISE EXCEPTION 'JOB:article_required'; END IF;
  RETURN NEW;
END $$;
ALTER TABLE job_submissions DROP COLUMN IF EXISTS employment_type, DROP COLUMN IF EXISTS remote, DROP COLUMN IF EXISTS salary_text, DROP COLUMN IF EXISTS valid_through, DROP COLUMN IF EXISTS published_at, DROP COLUMN IF EXISTS published_by, DROP COLUMN IF EXISTS is_demo;
ALTER TABLE sites DROP COLUMN IF EXISTS site_kind;
