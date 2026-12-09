SET search_path TO publishing, public;
DROP VIEW IF EXISTS public_method_config, public_corrections, public_translations, public_affiliate_hosts;
DROP FUNCTION IF EXISTS aggregate_first_party(date);
DROP TABLE IF EXISTS mail_queue, site_hits CASCADE;
REVOKE ALL ON ALL TABLES IN SCHEMA publishing FROM pubos_site;
REVOKE USAGE ON SCHEMA publishing FROM pubos_site;
