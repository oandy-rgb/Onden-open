-- 255: what a note SHOWS when its body unit holds more than one head: the heads merged as a view, stored as a derived projection (note_shown_bodies).
-- Decision docs/decisions/sync-merge-is-join.md point 4; services/shownBody.ts is the one writer and says the rule.
--
-- WHAT IT IS. The body unit (content_nodes.markdown = the winning head's value, the other heads in sync_stamp_heads) is what syncs, and it stays exactly as it
-- was: a set of heads. Two devices that changed different paragraphs of one note each hold both heads after an exchange; this table holds, for such a note
-- only, the text every node works out from those heads (services/shownBody.ts refreshShownBodies): the editor, search, links and the website read it in place of
-- content_nodes.markdown (shownMarkdownSql). It is never a write: no stamp, no event, no version, never read by a change bundle or a snapshot (spine/syncClasses.json
-- `derived`; guard shownBodyNeverTravels), and dropping every row and working them out again gives the same rows byte for byte.
--
--   node_id      the note (one row a note; the row goes with the note)
--   markdown     the text the note shows
--   kind         'merged'          the heads merged cleanly (not a conflict: the list of notes with two versions leaves it out)
--                'conflict'        a paragraph both sides changed: the newer side's text there, the other offered (a conflict)
--                'needs-decision'  no base both heads were written from is held: the newer head's text, unmerged (a conflict)
--   head_*       one of the other heads it was worked out from (a row of sync_stamp_heads). A write that ends the heads (a person's save, a person keeping one
--                version) deletes them, and the foreign key takes this row with them: the note then shows its one head again. A merge that changes the heads
--                works the row out again in the same transaction (services/receivedDerivation.ts).
--
-- WHAT A SINGLE SERVER SEES: nothing. A note gets a second head only from another node's change bundle; without one this table stays empty and every read is
-- the stored body (one look-up by primary key on an empty table).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DROP TABLE note_shown_bodies (nothing else refers to it; an older backend
-- reads content_nodes.markdown, the winning head, as before).
-- drill: no allowance needed. This migration writes no row of any table.
--
-- Nothing to preview on the production database: a new, empty table.

CREATE TABLE IF NOT EXISTS note_shown_bodies (
  node_id uuid PRIMARY KEY REFERENCES content_nodes (id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  markdown text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('merged', 'conflict', 'needs-decision')),
  head_table text NOT NULL DEFAULT 'content_nodes' CHECK (head_table = 'content_nodes'),
  head_row text NOT NULL,
  head_field text NOT NULL DEFAULT 'body' CHECK (head_field = 'body'),
  head_origin text NOT NULL,
  head_seq bigint NOT NULL,
  head_content_hash text NOT NULL,
  CHECK (head_row = node_id::text),
  FOREIGN KEY (workspace_id, head_table, head_row, head_field, head_origin, head_seq, head_content_hash)
    REFERENCES sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, content_hash) ON DELETE CASCADE
);
-- the foreign key's own columns: a merge or a save deletes heads often, and each delete looks here for the rows that go with it
CREATE INDEX IF NOT EXISTS note_shown_bodies_head_idx ON note_shown_bodies (workspace_id, head_table, head_row, head_field, head_origin, head_seq, head_content_hash);
