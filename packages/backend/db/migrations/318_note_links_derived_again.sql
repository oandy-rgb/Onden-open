-- 318: every live note whose text holds a `[[link]]`, or that has wikilink edges out, has its links worked out again from its text, once, at the next
-- start (services/wikilinkEdges.ts deriveStaleNoteLinks). Notes stored before every write derived its links (an import, a backup restore, a note made by
-- an older version) kept a link index that the start-up pass of migration 146 filled without the edges: their `[[links]]` showed in the text, but no
-- backlink and no edge of the published site's graph followed them (2026-11-20: a site of 60 notes published with no edge at all).
--
-- WHAT IT DOES: marks those notes' note_link_index rows stale. A stale row only means "read this note's text" (migration 146): relinkTarget reads the text
-- of a stale note until the start-up pass derives it, so nothing reads wrong links in between. The pass then writes what a save of each note writes
-- (syncWikilinkEdges) and the links into it (relinkTarget). A note in the trash is not marked: it keeps the edges it has (services/backupLinks.ts).
--
-- No row of any other table is written here; node_edges and note_link_index are derived (spine/syncClasses.json), no stamp watches them, no version is made.
-- Running it again only marks the same rows again.
-- drill: no allowance needed. This migration rewrites no note.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place there is nothing to undo: a stale row is one the pass derives again.

UPDATE note_link_index i SET stale = true
  FROM content_nodes n
 WHERE n.id = i.note_id AND n.deleted_at IS NULL AND NOT i.stale
   -- the text the note shows (services/shownBody.ts), which is what the pass reads: a link only one of two heads holds is there
   AND (strpos(COALESCE((SELECT sb.markdown FROM note_shown_bodies sb WHERE sb.node_id = n.id), n.markdown), '[[') > 0
        OR EXISTS (SELECT 1 FROM node_edges e WHERE e.workspace_id = n.workspace_id AND e.source_node_id = n.id AND e.origin = 'wikilink'));
