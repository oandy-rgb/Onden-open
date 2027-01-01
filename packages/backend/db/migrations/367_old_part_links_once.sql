-- 367: old part links `[[筆記#^id]]` are looked at once per install (#4006).
--
-- `content_nodes.anchor_form` (migration 180) is where the upgrade keeps its place, note by note:
--   0  may still carry `^id` marks (services/blockIdMigration.ts)
--   1  marks dealt with; old links not yet looked at       2  the same, marks left as written
--   3  done                                                 4  done, marks left as written
-- The job that rewrites old links (services/blockMarkerRepair.ts) takes notes in 1 or 2 and leaves them in 3 or 4, so a
-- note is looked at once; a note made from now on is born 3, so what a person types is never rewritten, and a fresh
-- install has nothing to do. An import or a restore that brings old links in puts those notes back in 1 or 2.
-- No row is changed here. Safe to run again.
ALTER TABLE content_nodes ALTER COLUMN anchor_form SET DEFAULT 3;
CREATE INDEX IF NOT EXISTS content_nodes_old_links_idx ON content_nodes (workspace_id) WHERE anchor_form IN (1, 2);
