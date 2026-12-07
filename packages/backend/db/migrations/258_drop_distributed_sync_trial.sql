-- 258: removes the old distributed-sync trial's eight tables (migrations 173 and 174). The code that used them (src/distributedSync/) is gone in the same change;
-- it was off unless ONDEN_DISTRIBUTED_SYNC=1 was set, nothing in the server called it, and no release ever turned it on, so the tables are expected to hold no rows.
-- THE MIGRATION REFUSES IF ANY OF THEM HOLDS A ROW: it raises before dropping anything, the transaction rolls back, the tables and rows stay, and the server does not start.
--
-- WHAT THIS DELETES (DESTRUCTIVE: the tables, which must be empty: the DO block below refuses otherwise; the owner agreed to the removal:
--   https://github.com/oandy-rgb/Onden/pull/2383#issuecomment-7433093472)
--   ds_ops, ds_peers, ds_node, ds_captured_events, ds_capture_cursor, ds_projection_failures, ds_rejections, ds_unsupported,
--   and the function ds_ops_append_only() with ds_ops's two triggers (dropped with the table).
--   No other table points at them (no foreign key, either way). Migration 233 still names ds_ops in a condition: it runs before this file on every database,
--   and where the table is already gone (a test that runs 233 again) 233 makes an empty stand-in for the length of its transaction.
--
-- Read-only check for the production database BEFORE deploying (SELECT only; works with default_transaction_read_only = on; counts only).
-- Every number must be 0; with any other number stop and ask the owner:
--
--   SELECT 'ds_ops' AS table_name, count(*) AS rows FROM ds_ops
--   UNION ALL SELECT 'ds_peers', count(*) FROM ds_peers
--   UNION ALL SELECT 'ds_node', count(*) FROM ds_node
--   UNION ALL SELECT 'ds_captured_events', count(*) FROM ds_captured_events
--   UNION ALL SELECT 'ds_capture_cursor', count(*) FROM ds_capture_cursor
--   UNION ALL SELECT 'ds_projection_failures', count(*) FROM ds_projection_failures
--   UNION ALL SELECT 'ds_rejections', count(*) FROM ds_rejections
--   UNION ALL SELECT 'ds_unsupported', count(*) FROM ds_unsupported;
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). The tables are empty (the check above refuses otherwise), so nothing is lost; the definitions are in migrations 173 and 174.
-- drill: no allowance needed. No note, title or user content is touched.

DO $$
DECLARE t text; n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['ds_ops','ds_peers','ds_node','ds_captured_events','ds_capture_cursor','ds_projection_failures','ds_rejections','ds_unsupported'] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM %I', t) INTO n;
      IF n > 0 THEN RAISE EXCEPTION '258 refuses to drop %: it holds % row(s). Ask the owner before upgrading.', t, n; END IF;
    END IF;
  END LOOP;
END $$;

DROP TABLE IF EXISTS ds_ops;
DROP TABLE IF EXISTS ds_peers;
DROP TABLE IF EXISTS ds_node;
DROP TABLE IF EXISTS ds_captured_events;
DROP TABLE IF EXISTS ds_capture_cursor;
DROP TABLE IF EXISTS ds_projection_failures;
DROP TABLE IF EXISTS ds_rejections;
DROP TABLE IF EXISTS ds_unsupported;
DROP FUNCTION IF EXISTS ds_ops_append_only();
