-- 296: the creation of a row that hangs on notes, where its key does not name them, says which notes it hangs on (`meta.on`), and travels with it (issue
-- #2550; docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.4, §2.11 `Unit`: a hanging row is a set of units of its note, judged by that
-- note's deletes). Data shape 35 (spine/syncDataShape.ts).
--
-- WHY. sync_hung_notes names a row's notes from its key (a tag: `<note>/<tag>`) or, where the key is the row's own id (a pointer, a block's tag, a reference,
-- a review card, a suggestion), from the product row. A node that holds such a row only as stamps (it took it while its note was dead there: that note's
-- rescue; or from a node that held it so: a bundle carries no values of a row its sender does not hold) could not name its notes, so a later delete of the
-- note that HELD the row (stampedMerge/rows.ts nowOf, `deaths`) never reached it: it kept a row every other node had ended, and a full resend from it stored
-- the row again elsewhere (stampedDbVsModel seed 105041; stampedSawThreeNodes seeds 455544, 497995, 712514 through a third node). Which notes a row hangs on
-- is part of what the row is: the creation says it, as the core files such a row under its note (store.ts isChildField), and every node reads the same.
--
-- WHAT CHANGES
--   sync_notes_said_by_creation(label)  new: whether a row of this label carries its notes on its creation (the tables whose key is the row's own id and whose
--                                        rows do not go with their note: note_pointers, block_node_tags, function_refs, ai_edit_suggestions,
--                                        ai_edit_suggestion_items, review_states; the same tables as sync_hung_notes reads from the row, less block_nodes and
--                                        block_anchors, which go whole with their note and keep their own rule).
--   sync_stamp_gen_fill()               migration 262's, plus: a `*` creation this transaction writes of such a row gets `meta.on`, the notes the row hangs on as
--                                        sync_hung_notes says them (first, then other: the slots of dbUnits.ts `hangsOn`, for a pointer its parent and its target;
--                                        null where it names none). A merge's or a snapshot's stamp keeps what its writer said, as its generation does.
--   sync_held_notes(ws, table, key)     new: the notes a row hangs on as this node can say them: sync_hung_notes (the key, or the product row) and, where that
--                                        says nothing, what a creation of the row held here says (`meta.on`). Read by the merge where it looks for the rows a
--                                        delete of a note judges (stampedMerge/dbRows.ts rowsHangingOn, hungGensOf, readWhatHangsOnOwnPurge).
--   existing creations                  every `*` creation (stamp or head) of a row of those tables whose product row is here gets `meta.on` (the backfill below),
--                                        so what this node sends says it. A row held only as stamps before this migration cannot be named here and stays as it
--                                        was (no node has exchanged in production: the transport switch is off).
--
-- WHAT IT DOES NOT CHANGE: sync_hung_notes and sync_write_gen (the generation a stamp is written in) are as they were; no product row; no stamp but the
-- creations above (their `meta` only). The door (spine/stampedImport.ts hungOnProblem) refuses `meta.on` in another form or on another stamp.
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on): exactly the creations the backfill gives
-- `meta.on` (a creation, stamp or head, of those tables, without `meta.on`, whose product row is here: sync_hung_notes of migration 262 names its notes), by table.
-- preview:begin
-- BEGIN READ ONLY;
-- SELECT table_name, count(*) AS creations_to_fill FROM (
--     SELECT workspace_id, table_name, row_key, meta FROM sync_stamps WHERE field = '*' AND NOT deleted
--     UNION ALL SELECT workspace_id, table_name, row_key, meta FROM sync_stamp_heads WHERE field = '*' AND NOT deleted) x
--  WHERE table_name IN ('note_pointers', 'block_node_tags', 'function_refs', 'ai_edit_suggestions', 'ai_edit_suggestion_items', 'review_states')
--    AND NOT COALESCE(meta ? 'on', false) AND sync_hung_notes(workspace_id, table_name, row_key) IS NOT NULL
--  GROUP BY 1 ORDER BY 1;
-- ROLLBACK;
-- preview:end
--
-- Rolling back in place (the merge is the only reader): run migration 262's sync_stamp_gen_fill again; UPDATE sync_stamps / sync_stamp_heads
--   SET meta = NULLIF(meta - 'on', '{}'::jsonb) WHERE field = '*' AND meta ? 'on'; DROP FUNCTION sync_held_notes(uuid, text, text);
--   DROP FUNCTION sync_notes_said_by_creation(text); DELETE FROM schema_migrations WHERE version = '296_hanging_rows_keep_their_notes'.
-- The data shape before 35 must come back with it.
-- drill: no allowance needed. This migration changes no product row.

CREATE OR REPLACE FUNCTION sync_notes_said_by_creation(p_label text) RETURNS boolean AS $$
  SELECT p_label IN ('note_pointers', 'block_node_tags', 'function_refs', 'ai_edit_suggestions', 'ai_edit_suggestion_items', 'review_states');
$$ LANGUAGE sql IMMUTABLE;

-- Migration 262's sync_stamp_gen_fill, with `meta.on` on a creation of this transaction's own write of a row whose creation says its notes.
CREATE OR REPLACE FUNCTION sync_stamp_gen_fill() RETURNS trigger AS $$
DECLARE
  s jsonb;
  own boolean;
  w record;
  notes uuid[];
BEGIN
  IF NEW.origin = 'genesis' THEN NEW.gen := COALESCE(NEW.gen, 1); RETURN NEW; END IF;
  s := NULLIF(current_setting(sync_stamp_setting(NEW.workspace_id), true), '')::jsonb;
  own := s IS NOT NULL AND NEW.origin = s->>'origin' AND NEW.seq = (s->>'seq')::bigint AND NOT sync_import_active(NEW.workspace_id);
  -- the same write stored again (a unit this transaction wrote twice, the count of parts filled at COMMIT): the generation it was given
  IF TG_OP = 'UPDATE' AND NEW.origin = OLD.origin AND NEW.seq = OLD.seq AND (own OR NEW.gen IS NULL) THEN
    NEW.gen := OLD.gen; NEW.gen_other := OLD.gen_other;
    IF own AND NEW.field = '*' AND NOT NEW.deleted AND OLD.meta ? 'on' AND NOT COALESCE(NEW.meta ? 'on', false) THEN NEW.meta := COALESCE(NEW.meta, '{}'::jsonb) || jsonb_build_object('on', OLD.meta -> 'on'); END IF;
    RETURN NEW;
  END IF;
  IF NOT own AND NEW.gen IS NOT NULL THEN RETURN NEW; END IF; -- a merge, a snapshot: what the writer said
  w := sync_write_gen(NEW.workspace_id, NEW.table_name, NEW.row_key, NEW.field, NEW.deleted);
  NEW.gen := w.gen; NEW.gen_other := w.gen_other;
  -- a creation of a row whose key does not name its notes says them, so a node that holds it only as stamps can name them too
  IF own AND NEW.field = '*' AND NOT NEW.deleted AND sync_notes_said_by_creation(NEW.table_name) THEN
    notes := sync_hung_notes(NEW.workspace_id, NEW.table_name, NEW.row_key);
    IF notes IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(notes) n WHERE n IS NOT NULL) THEN
      NEW.meta := COALESCE(NEW.meta, '{}'::jsonb) || jsonb_build_object('on', to_jsonb(notes));
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sync_held_notes(p_ws uuid, p_table text, p_key text) RETURNS uuid[] AS $$
  SELECT COALESCE(sync_hung_notes(p_ws, p_table, p_key),
    (SELECT ARRAY(SELECT sync_uuid_or_null(e.v) FROM jsonb_array_elements_text(c.meta -> 'on') WITH ORDINALITY AS e(v, i) ORDER BY e.i)
       FROM (SELECT meta FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND NOT deleted AND meta ? 'on'
             UNION ALL SELECT meta FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND NOT deleted AND meta ? 'on') c
      LIMIT 1));
$$ LANGUAGE sql STABLE;

-- the creations already here (the header)
UPDATE sync_stamps s SET meta = COALESCE(s.meta, '{}'::jsonb) || jsonb_build_object('on', to_jsonb(n.notes))
  FROM (SELECT x.workspace_id, x.table_name, x.row_key, sync_hung_notes(x.workspace_id, x.table_name, x.row_key) AS notes FROM sync_stamps x
         WHERE x.field = '*' AND NOT x.deleted AND sync_notes_said_by_creation(x.table_name)) n
 WHERE s.workspace_id = n.workspace_id AND s.table_name = n.table_name AND s.row_key = n.row_key AND s.field = '*' AND NOT s.deleted AND n.notes IS NOT NULL
   AND NOT COALESCE(s.meta ? 'on', false);
UPDATE sync_stamp_heads s SET meta = COALESCE(s.meta, '{}'::jsonb) || jsonb_build_object('on', to_jsonb(n.notes))
  FROM (SELECT DISTINCT x.workspace_id, x.table_name, x.row_key, sync_hung_notes(x.workspace_id, x.table_name, x.row_key) AS notes FROM sync_stamp_heads x
         WHERE x.field = '*' AND NOT x.deleted AND sync_notes_said_by_creation(x.table_name)) n
 WHERE s.workspace_id = n.workspace_id AND s.table_name = n.table_name AND s.row_key = n.row_key AND s.field = '*' AND NOT s.deleted AND n.notes IS NOT NULL
   AND NOT COALESCE(s.meta ? 'on', false);
