-- 303: a row deleted on this node finds the stamps of its JSON columns' keys by their labels, so the lookup takes the primary key (transport proposal
-- docs/architecture/proposals/own-node-transport-2026-11-22.md, the list before §6, item 6; spine/stampedMerge/README.md 「接上傳輸前必須完成」).
--
-- THE COST. sync_stamp_row_deleted (migration 291) looked for those stamps with `table_name <> p_table AND sync_row_table(table_name) = p_table AND row_key = p_key`:
-- a function of the column, so the primary key (workspace_id, table_name, row_key, field) could not be used and every deleted row read every stamp of its
-- workspace (EXPLAIN on a real Postgres: a sequential scan of 85,431 stamps, 10 ms, per deleted note). Deleting a space's notes for good in batches
-- (services/nodeTrash.ts purgeSpaceDeletedBatch) then cost more per batch the larger the workspace was: about 2.7 s a batch of 100 notes at 5,000 notes.
--
-- WHAT CHANGES. sync_json_labels_of(table): the labels `<table>.<column>` of the table's JSON columns: those a merge carries (sync_carried_labels) and those
-- a JSON trigger stamps on this node (pg_trigger; content_nodes.collection_views is stamped but not carried). sync_stamp_row_deleted is migration 291's with
-- `table_name = ANY(<those labels>)` for the predicate on sync_row_table: the same rows (a label is a JSON key's exactly when its table part is the row's table
-- and it is not the table itself, and every such label is one of those), found by the key. Nothing else of it changes.
-- THE PREMISE: every JSON key's label held in sync_stamps / sync_stamp_heads is carried or has a trigger now. A JSON column whose trigger is dropped later
-- leaves its old labels out, and a deleted row would no longer take those stamps with it: test/spacePurgeBatches.integration.test.ts checks the premise.
--
-- Rolling back: migration 291's function again (CREATE OR REPLACE from that file) and DROP FUNCTION sync_json_labels_of(text); DELETE FROM schema_migrations
-- WHERE version = '303_row_delete_finds_json_keys_by_label'. No data changes either way.

CREATE OR REPLACE FUNCTION sync_json_labels_of(p_table text) RETURNS text[] AS $$
  SELECT COALESCE(array_agg(DISTINCT l ORDER BY l), '{}'::text[]) FROM (
    SELECT l FROM unnest(sync_carried_labels()) l
    UNION
    SELECT split_part(encode(tgargs, 'escape'), '\000', 1) FROM pg_trigger WHERE tgfoid = 'sync_stamp_json_trigger'::regproc) x(l)
   WHERE sync_row_table(l) = p_table AND l <> p_table;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION sync_stamp_row_deleted(p_ws uuid, p_table text, p_key text, p_notes uuid[] DEFAULT NULL) RETURNS void AS $$
DECLARE v_seen jsonb; v_gen int; f record; h record; v_keys text[] := sync_json_labels_of(p_table);
BEGIN
  IF sync_hangs_on_notes(p_table) > 0 THEN
    -- 1. a merge: what of a row that hangs on notes stays is the merge's (dbRows.ts)
    IF sync_import_active(p_ws) THEN RETURN; END IF;
    -- 2. this node deleted a note it hangs on for good: the local clean-up (every write of it here, the delete held)
    IF EXISTS (SELECT 1 FROM unnest(COALESCE(p_notes, '{}'::uuid[])) n WHERE n IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes c WHERE c.id = n)) THEN
      DELETE FROM sync_stamps WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key;
      DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key;
      RETURN;
    END IF;
  END IF;
  -- 3. a delete: `*` a tombstone with what the deleter held, the fields' stamps of the generation it ends gone, its JSON columns' keys among them
  v_seen := sync_row_seen(p_ws, p_table, p_key); -- before the fields' stamps go
  IF sync_hangs_on_notes(p_table) > 0 THEN
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed');
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed');
    -- its JSON columns' keys (labels `<table>.<column>`)
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = ANY(v_keys) AND row_key = p_key;
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = ANY(v_keys) AND row_key = p_key;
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
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = ANY(v_keys) AND row_key = p_key AND COALESCE(gen, v_gen) = v_gen;
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = ANY(v_keys) AND row_key = p_key AND COALESCE(gen, v_gen) = v_gen;
  END IF;
  PERFORM sync_stamp_put_over(p_ws, p_table, p_key, '*', true, sync_stamp_current(p_ws), NULL, false, v_seen);
END;
$$ LANGUAGE plpgsql;
