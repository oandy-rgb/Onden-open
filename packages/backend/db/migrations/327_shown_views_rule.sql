-- 327: which merge rule the stored views of this node were last all worked out again under (services/receivedDerivation.ts recomputeShownViewsOnce)
--
-- WHY. A build that changes the rule of the view of two heads works every stored view out again at start. Without a note of having done it, every later
-- start would do the whole pass again (about 11 ms a note with two heads, measured 2026-12-24, ahead of the bundles waiting to be taken in).
--
--   sync_node.shown_views_rule   the body merge rule of the last pass that left no note behind; NULL: no pass yet. This node's own: never synced.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: ALTER TABLE sync_node DROP COLUMN shown_views_rule.
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview: nothing to preview (a nullable column on a one-row table).

ALTER TABLE sync_node ADD COLUMN IF NOT EXISTS shown_views_rule integer;
