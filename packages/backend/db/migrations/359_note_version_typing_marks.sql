-- 359: whose typing a version of a note's text took in (note_versions.typing_marks)
-- (docs/architecture/proposals/offline-typing-one-record-2026-12-28.md §2, §3; spine/typingMarks.ts)
--
-- WHY
--   Typing done without a connection will be delivered later, perhaps twice and after a restart. Only the note's own history can say how much of each
--   editor's typing it already holds, on whichever node is asked.
--
-- WHAT THIS CHANGES
--   note_versions.typing_marks   jsonb, null for none: {to, of: [{writer, n, born, by, at}]}, what this version added. Travels with the version.
--   note_versions_typing_marks_idx   the versions of a note that carry any: what reading a note's marks looks at.
--
-- WHAT THIS CONVERTS: nothing. No row is rewritten; the versions held keep a null.
-- TIME: DDL, and one pass over note_versions to build the (empty) index.
--
-- Rolling back in place: ALTER TABLE note_versions DROP COLUMN typing_marks (its index goes with it), then remove this migration's row
--   (version '359_note_version_typing_marks') from schema_migrations.

ALTER TABLE note_versions ADD COLUMN IF NOT EXISTS typing_marks jsonb;
CREATE INDEX IF NOT EXISTS note_versions_typing_marks_idx ON note_versions (note_id) WHERE typing_marks IS NOT NULL;
