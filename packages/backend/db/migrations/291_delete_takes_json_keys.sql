-- 291 (after 274, whose sync_stamp_row_deleted it builds on, and 275, whose per-unit `seen` it follows): a row deleted on this node takes the stamps of its JSON
-- columns' keys with it, as it takes its other fields', and no removal of each key is stamped besides (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md
-- §2.8: the local clean-up is storing exactly what nothing ended; spine/stampedMerge/README.md 「本機清理只清被結束的」). One place settles a deleted row's stamps:
-- sync_stamp_row_deleted (migration 273's header says so; this makes it true of the JSON columns too).
--
-- WHY. A key of a JSON column (function_refs.config, content_nodes.tag_schema, spaces.capabilities, workspaces.modules_off / modules_confirmed) is a unit of its row
-- under a label of its own (`<table>.<column>`, spine/stampedMerge/dbUnits.ts JSON_SOURCES). The delete's `seen` names those keys (sync_row_held reads every label of
-- the row: `<label>:<key>`), so a node that takes the delete ends them and drops their stamps (dbRescue.ts unendedOfRow, dbRows.ts storeTable). The delete's own
-- clean-up (case 3 below) cleared only the stamps under the table's own label, so the deleting node, and every node that joined from its snapshot, kept them:
-- their stamps differed from a node that had taken the delete, and the next bundle naming the row dropped them without reporting a store (a full resend changed
-- both nodes; test/stampedDeleteJsonKeys.integration.test.ts, and the write-route sweep's rescue world, whose views earlier routes removed).
-- Besides, each JSON column's AFTER DELETE trigger stamped a removal of every key the row had. Whether that came before or after the row's tombstone depended on
-- the triggers' names (they fire in name order): function_refs_config_stamp_delete and spaces_capabilities_stamp_delete before the row's, so the delete held the
-- removals (and kept them, above); content_nodes_tag_schema_stamp_delete after it, so a note deleted for good left a removal of each key of its tag schema that
-- the delete had not held: a write nobody made (W24), kept on every node as a stamp of a row that is gone.
--
-- WHAT CHANGES
--   sync_stamp_row_deleted(ws, table, key, notes)  migration 274's, but case 3 (a delete that is not a merge's nor a note's purge taking the row) clears the
--                                              stamps and heads of every label of the row (its table's and its JSON columns', `<table>.<column>`, the same labels
--                                              case 2 takes; content_nodes.collection_views, frozen since migration 188 and carried by snapshots only, among them),
--                                              not only its table's: a row that hangs on notes all of them, a row of its own those of the generation the delete ends
--                                              (a key of a JSON column has no other generation's writes to keep: dbRows.ts keeps only the shown generation's of a
--                                              key). Cases 1 and 2 are as before (case 2 already took every label).
--   sync_stamp_json_trigger()                  migration 199's, but on DELETE it stamps nothing: the row's delete settles its keys' stamps (above). The lines a
--                                              column logs to structure_log (spaces.capabilities, `capability:<key>`) are written as before, under the same stamp.
--
-- WHAT IT DOES NOT CHANGE: no row of any table is written by the migration (two functions are replaced); no stamp under a table's own label; the merge
-- (dbRows.ts); which triggers exist and what they call; an INSERT or UPDATE of a JSON column. Key stamps a delete left before this migration stay: the ones it did not hold (a deleted note's tag
-- schema removals) every node holds alike; the ones it held go on a node when a bundle that names the row arrives, through the merge, as before. The data
-- shape stays 24 (what travels is the same form).
--
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database: none needed (it changes no row: two functions are replaced).
--
-- Rolling back in place (the sync layer is the only reader): run migration 274's sync_stamp_row_deleted and migration 199's sync_stamp_json_trigger again, then
-- DELETE FROM schema_migrations WHERE version = '291_delete_takes_json_keys'.

CREATE OR REPLACE FUNCTION sync_stamp_row_deleted(p_ws uuid, p_table text, p_key text, p_notes uuid[] DEFAULT NULL) RETURNS void AS $$
DECLARE v_seen jsonb; v_gen int; f record; h record;
BEGIN
  IF sync_hangs_on_notes(p_table) > 0 THEN
    -- 1. a merge: what of a row that hangs on notes stays is the merge's (dbRows.ts)
    IF sync_import_active(p_ws) THEN RETURN; END IF;
    -- 2. this node deleted a note it hangs on for good: the local clean-up (every write of it here, the delete held)
    IF EXISTS (SELECT 1 FROM unnest(COALESCE(p_notes, '{}'::uuid[])) n WHERE n IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes c WHERE c.id = n)) THEN
      DELETE FROM sync_stamps WHERE workspace_id = p_ws AND (table_name = p_table OR sync_row_table(table_name) = p_table) AND row_key = p_key;
      DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND (table_name = p_table OR sync_row_table(table_name) = p_table) AND row_key = p_key;
      RETURN;
    END IF;
  END IF;
  -- 3. a delete: `*` a tombstone with what the deleter held, the fields' stamps of the generation it ends gone, its JSON columns' keys among them
  v_seen := sync_row_seen(p_ws, p_table, p_key); -- before the fields' stamps go
  IF sync_hangs_on_notes(p_table) > 0 THEN
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed');
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed');
    -- its JSON columns' keys (labels `<table>.<column>`)
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name <> p_table AND sync_row_table(table_name) = p_table AND row_key = p_key;
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name <> p_table AND sync_row_table(table_name) = p_table AND row_key = p_key;
  ELSE
    v_gen := GREATEST(1, (sync_row_life(p_ws, p_table, p_key) + 1) / 2);
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed') AND COALESCE(gen, v_gen) = v_gen;
    FOR f IN DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed') AND COALESCE(gen, v_gen) = v_gen RETURNING field LOOP
      -- the field's writes of other generations (its rescue): the first of them in winner order takes the stamp row, with its value
      SELECT * INTO h FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = f.field
       ORDER BY (origin = 'genesis'), hlc_wall DESC, hlc_counter DESC, origin DESC, seq DESC LIMIT 1;
      IF FOUND THEN
        DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = f.field AND origin = h.origin AND seq = h.seq;
        INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, kept_value, parts, gen, gen_other)
        VALUES (p_ws, p_table, p_key, f.field, h.origin, h.seq, h.hlc_wall, h.hlc_counter, h.author, h.device, h.deleted, h.saw, h.meta,
                CASE WHEN h.deleted THEN NULL WHEN h.valueless THEN '{"none": true}'::jsonb ELSE jsonb_build_object('text', h.value) END, h.parts, h.gen, h.gen_other);
      END IF;
    END LOOP;
    -- its JSON columns' keys of that generation (labels `<table>.<column>`)
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name <> p_table AND sync_row_table(table_name) = p_table AND row_key = p_key AND COALESCE(gen, v_gen) = v_gen;
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name <> p_table AND sync_row_table(table_name) = p_table AND row_key = p_key AND COALESCE(gen, v_gen) = v_gen;
  END IF;
  PERFORM sync_stamp_put_over(p_ws, p_table, p_key, '*', true, sync_stamp_current(p_ws), NULL, false, v_seen);
END;
$$ LANGUAGE plpgsql;

-- A JSON column's units (migration 199), but a DELETE stamps nothing (the header): only its structure lines, as before.
CREATE OR REPLACE FUNCTION sync_stamp_json_trigger() RETURNS trigger AS $$
DECLARE
  o jsonb;
  n jsonb;
  ws uuid;
  rkey text;
  u record;
  s jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN o := sync_column_jsonb(OLD, TG_ARGV[3]); END IF;
  IF TG_OP <> 'DELETE' THEN n := sync_column_jsonb(NEW, TG_ARGV[3]); END IF;
  IF o IS NOT DISTINCT FROM n THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN ws := sync_workspace(OLD, TG_ARGV[2]); rkey := sync_column(OLD, TG_ARGV[1]);
  ELSE ws := sync_workspace(NEW, TG_ARGV[2]); rkey := sync_column(NEW, TG_ARGV[1]); END IF;
  IF ws IS NULL THEN RETURN NULL; END IF; -- the workspace is already gone
  IF TG_OP = 'DELETE' THEN
    IF TG_ARGV[6] <> '' THEN
      FOR u IN SELECT k, v FROM sync_json_units(o, TG_ARGV[4]) LOOP
        IF s IS NULL THEN s := sync_stamp_current(ws); END IF;
        PERFORM sync_structure_put(ws, TG_ARGV[6], rkey, TG_ARGV[7] || u.k, u.v::text, NULL, s, false);
      END LOOP;
    END IF;
    RETURN NULL;
  END IF;
  PERFORM sync_stamp_json_diff(ws, TG_ARGV[0], rkey, TG_ARGV[4], TG_ARGV[5], TG_ARGV[6], TG_ARGV[7], o, n);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

