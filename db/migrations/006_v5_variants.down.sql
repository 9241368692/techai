SET search_path = publishing, public;
ALTER TABLE articles DROP COLUMN IF EXISTS format;
ALTER TABLE sites DROP COLUMN IF EXISTS weekly_capacity;
DROP TABLE IF EXISTS site_feeds, content_variants;
