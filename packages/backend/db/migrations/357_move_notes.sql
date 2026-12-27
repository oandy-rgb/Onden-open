-- 357: what a merge did not do as one side had it (note_body_edits.move_notes, note_shown_bodies.move_notes)
-- (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.4; services/noteMerge/moveClash.ts, services/moveNotes.ts)
--
-- WHY
--   Two devices that dragged one paragraph to different places are merged without asking: whoever dragged it last keeps their place. Everybody who reads the
--   note is told once. The merge says it where its answer is kept: with the view of a note's two versions, and with the version a save makes of it.
--
-- WHAT THIS CHANGES
--   note_body_edits.move_notes     jsonb, null for none: [{key, kind, preview}] (spine/bodyEditMoves.ts MoveNote). Travels with the version.
--   note_shown_bodies.move_notes   the same, of the merge the note shows now. Derived, as the row is.
--   an index over the versions that have some, so that the list with every sync answer reads those rows only.
--
-- WHAT THIS CONVERTS: nothing. No row is rewritten.
-- TIME: DDL, and one scan of note_body_edits for the index.
--
-- Rolling back in place: DROP INDEX note_body_edits_move_notes_idx; ALTER TABLE note_body_edits DROP COLUMN move_notes; ALTER TABLE note_shown_bodies
--   DROP COLUMN move_notes; then remove this migration's row (version '357_move_notes') from schema_migrations.

ALTER TABLE note_body_edits ADD COLUMN IF NOT EXISTS move_notes jsonb;
ALTER TABLE note_shown_bodies ADD COLUMN IF NOT EXISTS move_notes jsonb;
CREATE INDEX IF NOT EXISTS note_body_edits_move_notes_idx ON note_body_edits (workspace_id, note_id) WHERE move_notes IS NOT NULL;
