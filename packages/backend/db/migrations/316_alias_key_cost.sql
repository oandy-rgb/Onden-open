-- JSON decoding, exception handling and per-element NFC normalization are
-- much costlier than a scalar comparison. With stale statistics after import,
-- PostgreSQL 18 otherwise parses all aliases instead of using the GIN index.
-- Planner metadata only. To reverse: ALTER FUNCTION alias_index_keys(text) COST 100;
ALTER FUNCTION alias_index_keys(text) COST 1000;
