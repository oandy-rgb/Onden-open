-- 286: a note made here again takes back the notes that name it through the domain operation, not a trigger (A3 of
-- docs/research/sync-stage1-remaining-2026-12-09.md; the open item of permanent-delete redesign batch 5 in spine/stampedMerge/README.md).
--
-- WHY. Migration 265's content_nodes_children_follow (AFTER INSERT on content_nodes, a local write only) moved the subtree of notes naming a note made again
-- into its space with a bare UPDATE: no permission was asked (the maker may have no right to take those notes out of their space), no event was recorded
-- (another device's mirror and the local history missed the move), and membership_epoch did not move (who can read those notes changed). The move is now
-- services/spaces.ts namingNotesFollow, called by the creation (services/noteCreate.ts createNote) under the maker's current permissions: a NODE_SPACE_CHANGED
-- per note, chained to the creation, and the epoch. A creation path that does not call it and makes a note that notes name in another space is refused at
-- COMMIT by content_nodes_check_space (a note is in its parent's space), as before migration 265: never a move nobody was asked about.
--
-- WHAT A SINGLE SERVER SEES: nothing until a note is made again under an id that notes still name, which only happens after another device's notes arrived
-- under a note deleted for good here (a permanent delete here takes the whole subtree).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run step 5 of migration 265 again (the function and its trigger).
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database: none needed (it changes no row: one trigger and its function go).

DROP TRIGGER IF EXISTS content_nodes_children_follow ON content_nodes;
DROP FUNCTION IF EXISTS content_nodes_children_follow();
