-- Rollback of 001_core: removes ONLY the publishing schema. Nothing outside it is touched.
DROP SCHEMA IF EXISTS publishing CASCADE;
