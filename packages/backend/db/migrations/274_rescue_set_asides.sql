-- 274 (after 273, whose sync_stamp_row_deleted it builds on): what a person set aside of a row's rescue (「不要了」, 「存成新筆記」) is stored and carried as the row's `*dismissed` unit
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.5 option 1, §2.11 `dismiss`, `recover`; §7 batch 4: 「救回接上產品（後半）」).
--
-- WHAT CHANGES
--   sync_stamp_row_deleted(ws, table, key, notes)  migration 273's, but a delete's clean-up never takes the row's `*dismissed` (case 3): like `*`, it is the row's
--                                              own record, not a field of the generation the delete ends. Every set-aside a node holds stays and travels with the
--                                              row's stamps (data shape 23), so a set-aside made on one node ends the same writes on every node (life.ts isEnded).
--
-- WHAT IT DOES NOT CHANGE: no row of any table is written. A `*dismissed` unit is a stamp row with heads, no value (sync_stamps.kept_value NULL, heads' value
-- NULL), as `*` is; nothing wrote one before this migration (spine/stampedMerge/dbDismiss.ts setAsideRescue is the one writer).
--
-- Read-only preview (SELECT only):
--   SELECT count(*) FROM sync_stamps WHERE field = '*dismissed';  -- 0 before any set-aside
--
-- Rolling back in place (the sync layer is the only reader): run migration 273's sync_stamp_row_deleted again, after
--   DELETE FROM sync_stamp_heads WHERE field = '*dismissed'; DELETE FROM sync_stamps WHERE field = '*dismissed';
-- then DELETE FROM schema_migrations WHERE version = '274_rescue_set_asides';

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
  -- 3. a delete: `*` a tombstone with what the deleter held, the fields' stamps of the generation it ends gone
  v_seen := sync_row_seen(p_ws, p_table, p_key); -- before the fields' stamps go
  IF sync_hangs_on_notes(p_table) > 0 THEN
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed');
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field NOT IN ('*', '*dismissed');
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
  END IF;
  PERFORM sync_stamp_put_over(p_ws, p_table, p_key, '*', true, sync_stamp_current(p_ws), NULL, false, v_seen);
END;
$$ LANGUAGE plpgsql;
