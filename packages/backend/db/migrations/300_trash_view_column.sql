-- 300: a note under a note in the trash is in the trash with it, as a view the reads know (rule 4.9 for a parent in the trash; item 24 of
-- docs/architecture/proposals/own-node-transport-2026-11-22.md §4.2; spine/stampedMerge/README.md 「4.9 在已刪除父層底下的筆記」).
--
-- THE CASE. The desktop, offline, makes note C under note P. The phone puts P in the trash. They exchange: on both, C is live and its parent is in the trash, so
-- whoever opens the trash sees P alone and C stays in every list, tree and search as an ordinary note. Rule 4.9 says C goes to the trash with P and comes back
-- with it. It is a VIEW, not a write: a "put in the trash" stamped by each node on its own would be a write nobody made (README 「為什麼不是寫入」).
--
-- WHAT CHANGES
--   content_nodes.trashed_with   NEW, node-local and derived, never a unit, never stamped: the note in the trash this live note is in the trash with (its nearest
--                                ancestor in the trash, in the tree the space follows: after the 4.10 cut), else none. deleted_at stays the deletion a person
--                                wrote (the `deleted` unit). Written by the merge (dbRows.ts showTrashView, after the spaces) and by a delete or a restore
--                                here (services/nodeTrash.ts trashLive, restoreLive), so it is a function of the rows on every node. The reads count it as in the trash:
--                                spine/nodeSql.ts liveNodeSql.
--
-- WHAT A SINGLE SERVER SEES: nothing. A delete here takes the whole live subtree by parent_id (services/nodeTrash.ts trashLive), and without a merge parent_id has
-- no loop; a note cannot be made or moved under a note in the trash. So no live note is under one; the column stays empty and no row is written. No copy is needed.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DROP INDEX content_nodes_trashed_with_idx; ALTER TABLE content_nodes DROP
-- COLUMN trashed_with; DELETE FROM schema_migrations WHERE version = '300_trash_view_column'. (The program of the version before reads deleted_at alone: such notes
-- show as live again, which is what they were before.)
-- drill: no allowance needed. Adds a column and an index; no title or body is touched.
--
-- Read-only preview for the production database (SELECT only; expected 0: a single server has no live note under a note in the trash):
--   SELECT count(*) FROM content_nodes c JOIN content_nodes p ON p.id = c.parent_id WHERE c.deleted_at IS NULL AND p.deleted_at IS NOT NULL;

ALTER TABLE content_nodes ADD COLUMN IF NOT EXISTS trashed_with uuid;
CREATE INDEX IF NOT EXISTS content_nodes_trashed_with_idx ON content_nodes (trashed_with) WHERE trashed_with IS NOT NULL;
