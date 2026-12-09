-- Rollback of 002: monetization objects only (agents seed rows remain until 001 is rolled back).
SET search_path TO publishing, public;
DROP TABLE IF EXISTS license_grants, rights_ledger, orders, course_modules, products, members, membership_plans,
  job_submissions, newsletter_issues, subscribers, b2b_leads, affiliate_link_checks, affiliate_links, affiliate_programs,
  ad_placements, ad_creatives, sponsorship_orders, crm_inquiries, payouts, revenue_entries, contracts, crm_orgs,
  activation_history, monetization_activation, monetization_methods CASCADE;
DROP FUNCTION IF EXISTS pause_all_active(uuid,text), activation_guard(), revenue_guard(), sponsorship_guard(), placement_guard(),
  affiliate_link_guard(), lead_guard(), job_guard(), product_guard(), license_guard() CASCADE;
DELETE FROM agents WHERE agent_id LIKE 'B%';
