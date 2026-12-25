-- 334: a removal of a row that replaces an earlier removal of it has seen what that one had (issue #2566; stampedMerge/README 「移除後再建立的掛著列」).
--
-- WHY. A removal of a row that hangs on notes drops the stamps of its fields and keeps what it had seen of each on the `*` tombstone (`meta.seen`, migration
-- 275). A node that still holds such a value when the tombstone arrives drops it by that record (rows.ts `mergeRow`, `removed`). A later removal of the same row
-- on another node that had taken the first one replaces it: the merge keeps only the later tombstone (it has seen the earlier), and the later one said only
-- what its own node held — not the values the first had removed. A third node that had a value the first removal saw, and got only the later tombstone, kept
-- that value for ever beside the removal, and sent it back to the node that had never held it (stampedRemadeRowSeen「before that removal reaches the third」).
--
-- WHAT. sync_stamp_row_deleted (migration 330's text) joins into its `meta.seen` the `meta.seen` of every removal of the same generation it replaces, unit by
-- unit (largest number per origin). The core model needs no change: there a removal writes a removal of every unit, so a later removal of a unit has seen the
-- earlier one's write and with it everything that one had (helpers/stampedDbVsModel.ts applyLocalStep).
--
-- WHAT IT DOES NOT CHANGE: a merge (it writes what it decided); a removal of a row of its own (its delete ends the generation; nothing of it is left to replace);
-- tombstones already stored. A value already kept beside a later removal stays until someone changes it.
--
-- Rolling back: migration 330's sync_stamp_row_deleted again (CREATE OR REPLACE from that file) and DELETE FROM schema_migrations WHERE version =
-- '334_removal_keeps_what_it_replaced_had_seen'. No data changes either way.

CREATE OR REPLACE FUNCTION sync_stamp_row_deleted(p_ws uuid, p_table text, p_key text, p_notes uuid[] DEFAULT NULL) RETURNS void AS $$
DECLARE v_seen jsonb; v_gen int; v_other int; f record; h record; t record; e record; v_keys text[] := sync_json_labels_of(p_table);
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
  -- 3. a delete: `*` a tombstone with what the deleter held; the stamps of its fields and of its JSON columns' keys (labels `<table>.<column>`) of the generation
  -- it ends gone. Writes of other generations are not this delete's to end (they are those generations' rescue).
  v_seen := sync_row_seen(p_ws, p_table, p_key); -- before the fields' stamps go
  SELECT w.gen, w.gen_other INTO v_gen, v_other FROM sync_write_gen(p_ws, p_table, p_key, '*', true) w;
  -- the removals of this generation it replaces: what they had seen of each unit it has seen too (their writes are gone here; a node that held one of them
  -- learns that it is gone from this tombstone, the only one it may ever see) (334)
  IF sync_hangs_on_notes(p_table) > 0 THEN
    FOR t IN SELECT x.meta -> 'seen' AS seen FROM sync_stamps x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = '*'
                AND x.deleted AND x.gen = v_gen AND (v_other IS NULL OR x.gen_other IS NOT DISTINCT FROM v_other) AND jsonb_typeof(x.meta -> 'seen') = 'object'
             UNION ALL SELECT x.meta -> 'seen' FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = '*'
                AND x.deleted AND x.gen = v_gen AND (v_other IS NULL OR x.gen_other IS NOT DISTINCT FROM v_other) AND jsonb_typeof(x.meta -> 'seen') = 'object' LOOP
      v_seen := COALESCE(v_seen, '{}'::jsonb) || jsonb_build_object('seen', CASE WHEN jsonb_typeof(v_seen -> 'seen') = 'object' THEN v_seen -> 'seen' ELSE '{}'::jsonb END);
      FOR e IN SELECT x.key, x.value FROM jsonb_each(t.seen) x LOOP
        v_seen := jsonb_set(v_seen, ARRAY['seen', e.key], sync_saw_merge(COALESCE(v_seen -> 'seen' -> e.key, '{}'::jsonb), e.value));
      END LOOP;
    END LOOP;
  END IF;
  DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key AND field NOT IN ('*', '*dismissed')
     AND gen = v_gen AND (v_other IS NULL OR gen_other IS NOT DISTINCT FROM v_other);
  FOR f IN DELETE FROM sync_stamps WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key AND field NOT IN ('*', '*dismissed')
              AND gen = v_gen AND (v_other IS NULL OR gen_other IS NOT DISTINCT FROM v_other) RETURNING table_name, field LOOP
    -- the unit's writes of other generations: the first of them in winner order takes the stamp row, with its value
    SELECT * INTO h FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = f.table_name AND row_key = p_key AND field = f.field
     ORDER BY (origin = 'genesis'), hlc_wall DESC, hlc_counter DESC, origin DESC, seq DESC LIMIT 1;
    IF FOUND THEN
      DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = f.table_name AND row_key = p_key AND field = f.field AND origin = h.origin AND seq = h.seq;
      INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, kept_value, parts, gen, gen_other)
      VALUES (p_ws, f.table_name, p_key, f.field, h.origin, h.seq, h.hlc_wall, h.hlc_counter, h.author, h.device, h.deleted, h.saw, h.meta,
              CASE WHEN h.deleted THEN NULL WHEN h.valueless THEN '{"none": true}'::jsonb ELSE jsonb_build_object('text', h.value) END, h.parts, h.gen, h.gen_other);
    END IF;
  END LOOP;
  PERFORM sync_stamp_put_over(p_ws, p_table, p_key, '*', true, sync_stamp_current(p_ws), NULL, false, v_seen);
END;
$$ LANGUAGE plpgsql;
