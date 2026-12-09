-- 273 (numbered 267 while it waited for review; after 272, whose sync_stamp_put_over it builds on): the local clean-up of a permanent delete clears only what the delete ended, and writes nothing
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.1, §2.4, §2.8; §7 batch 4: W24, "only `ended`", §9 point 9; the owner's Q10).
--
-- WHAT CHANGES
--   sync_stamp_may_keep_value(label, field)   every unit of a row of a table may keep its value on its stamp where its row is not on this node; a key of a JSON
--                                              column still never does (was: rows of their own, the rows that go with their note, the units a foreign key empties:
--                                              migrations 215, 236, 264; 265 took the units a foreign key empties out). A row that hangs on a note (a tag applied to
--                                              it, a value, a card) is that note's generation's value (the owner's Q10): when the note is deleted for good by a node
--                                              that had not seen it, it is the note's rescue (§2.5 option 1, 「子列的救回」) and keeps its value, on every node alike
--                                              (spine/stampedMerge/dbRows.ts keepWhatHangsOn writes it, before the cascade takes the row).
--   sync_hung_notes_of_row(table, row)        the notes a row hangs on, read from the row itself (the trigger's OLD): sync_hung_notes reads the key, or the row while
--                                              it is here, and a row deleted by a cascade is no longer here.
--   sync_stamp_row_deleted(ws, table, key, notes)  the ONE place a deleted row's stamps are settled (sync_stamp_trigger's DELETE branch calls it now, as the
--                                              statement triggers always did). Three cases:
--                                                1. a merge (sync_import_active) and a row that hangs on notes: nothing. What it keeps is the merge's to decide
--                                                   (dbRows.ts: the writes its notes' delete had held go, the others stay with their values). W24.
--                                                2. this node's own permanent delete of a note takes the row with it (a note it hangs on is no longer here): every
--                                                   stamp of the row goes and no tombstone is written (before, a tombstone under the delete's stamp was written for each
--                                                   such row, a write nobody made: W24). What of it the delete had not held (its `seen`) is written back after the
--                                                   delete by the purge itself, through the same merge a node that takes the delete runs (services/nodeTrash.ts →
--                                                   dbRows.ts keepWhatHangsOnOwnPurge), so both keep the same rescue.
--                                                3. any other delete: as before (`*` becomes a tombstone with what the deleter held), except that a row of its own keeps
--                                                   the writes of its OTHER generations (an earlier one's rescue): only the generation the delete ends is cleared (§9
--                                                   point 9). The first of a field's other-generation heads takes the stamp row, its value kept on it, as storeUnit
--                                                   stores the same cells on a node that takes the delete (dbRescue.ts unendedOfRow).
--   sync_stamp_trigger                         migration 205's, with its DELETE branch calling the function above, and one new branch: when the row's workspace
--                                              cannot be read (`ws IS NULL`: the workspace of a tag on a note, of a module setting on a tag, is read through the notes
--                                              they hang on, `via:`), which happens when a DELETE takes a row whose notes the same statement already took (a purge of
--                                              the note and its tag together, a purge of the tag). Before, the trigger returned and left every stamp of the row; now,
--                                              for a table that hangs on notes, it finds the workspace(s) that hold a stamp of the row and runs case 2 above there:
--                                              every stamp and head of the row, of its table and its JSON columns, goes. Any other table, or an INSERT/UPDATE with no
--                                              workspace, returns as before. Nothing else changes.
--   sync_stamp_put_over                         a row that hangs on two notes: a local write replaces only the heads of its own pair of generations (gen, gen_other).
--
-- WHAT IT DOES NOT CHANGE: no row of any table is written by the migration. A tombstone an earlier local purge left on a row that hung on the note stays, and
-- is NOT ended by that delete although it is under the delete's own stamp (rows.ts deleteHeld with `sameStamp = false` for a row that hangs on notes): it is a
-- write every node that holds it keeps alike (a paragraph's tag, whose paragraph row the cascade took first, still gets such a tombstone, see case 3). The rows that go with their note (block_nodes, block_anchors,
-- note_anchor_places: sync_rows_go_with_note) keep their own rule. The data shape stays 18: what travels is the same form (a stamp may say its value), only more
-- units use it.
--
-- Read-only preview (SELECT only):
--   SELECT sync_stamp_may_keep_value('node_attributes', 'value') AS value_of_an_attribute;  -- before: false; after: true
--   SELECT count(*) FROM sync_stamps WHERE field = '*' AND deleted AND sync_hangs_on_notes(table_name) > 0;  -- tombstones of earlier local purges (they stay)
--
-- Rolling back in place (the sync layer is the only reader). It DROPS the values kept for rows that hang on notes (the rescue of a note deleted for good by a
-- node that had not seen them: their tags, values, cards). Count them first (read-only):
--   SELECT count(*) FROM sync_stamps WHERE kept_value ? 'text' AND sync_hangs_on_notes(table_name) > 0
--     AND sync_row_table(table_name) NOT IN ('block_anchors', 'block_nodes', 'note_anchor_places');
-- Then, in one transaction, in this order:
--   1. run migration 265's sync_stamp_may_keep_value again (its rule must be back before the next step reads it);
--   2. UPDATE sync_stamps SET kept_value = NULL WHERE kept_value ? 'text' AND NOT sync_stamp_may_keep_value(table_name, field);
--   3. run migration 272's sync_stamp_put_over again;
--   4. DROP FUNCTION sync_stamp_row_deleted(uuid, text, text, uuid[]); then run migration 215's three-argument sync_stamp_row_deleted again;
--   5. run migration 205's sync_stamp_trigger again (its DELETE branch does the delete's steps itself);
--   6. DROP FUNCTION sync_hung_notes_of_row(text, jsonb); DELETE FROM schema_migrations WHERE version = '273_purge_clears_only_ended';

CREATE OR REPLACE FUNCTION sync_stamp_may_keep_value(p_label text, p_field text) RETURNS boolean AS $$
  SELECT sync_row_table(p_label) = p_label;
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION sync_hung_notes_of_row(p_table text, r jsonb) RETURNS uuid[] AS $$
  SELECT CASE sync_row_table(p_table)
    WHEN 'node_attributes' THEN ARRAY[(r->>'node_id')::uuid]
    WHEN 'node_positions' THEN ARRAY[(r->>'node_id')::uuid]
    WHEN 'ai_edit_suggestions' THEN ARRAY[(r->>'node_id')::uuid]
    WHEN 'node_tags' THEN ARRAY[(r->>'node_id')::uuid, (r->>'tag_id')::uuid]
    WHEN 'node_edges' THEN ARRAY[(r->>'source_node_id')::uuid, (r->>'target_node_id')::uuid]
    WHEN 'note_pointers' THEN ARRAY[(r->>'parent_id')::uuid, (r->>'target_id')::uuid]
    WHEN 'block_link_bindings' THEN ARRAY[(r->>'note_id')::uuid]
    WHEN 'actor_module_settings' THEN ARRAY[(r->>'tag_id')::uuid]
    WHEN 'block_node_tags' THEN ARRAY[(SELECT n.note_id FROM block_nodes n WHERE n.id = (r->>'block_node_id')::uuid), (r->>'tag_id')::uuid]
    WHEN 'review_states' THEN ARRAY[COALESCE((r->>'node_id')::uuid, (SELECT n.note_id FROM block_nodes n WHERE n.id = (r->>'block_id')::uuid))]
    WHEN 'function_refs' THEN ARRAY[COALESCE((r->>'holder_node_id')::uuid, (SELECT n.note_id FROM block_nodes n WHERE n.id = (r->>'holder_block_id')::uuid))]
    WHEN 'ai_edit_suggestion_items' THEN ARRAY[(SELECT x.node_id FROM ai_edit_suggestions x WHERE x.id = (r->>'suggestion_id')::uuid)]
    END;
$$ LANGUAGE sql STABLE;

-- (a fourth argument: the three-argument function of migration 215 goes, so the name has one function)
DROP FUNCTION IF EXISTS sync_stamp_row_deleted(uuid, text, text);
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
    DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field <> '*';
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field <> '*';
  ELSE
    v_gen := GREATEST(1, (sync_row_life(p_ws, p_table, p_key) + 1) / 2);
    DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field <> '*' AND COALESCE(gen, v_gen) = v_gen;
    FOR f IN DELETE FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field <> '*' AND COALESCE(gen, v_gen) = v_gen RETURNING field LOOP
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

-- sync_stamp_put_over: migration 272's (the heads it replaces are taken out only after the stamp row is written), but for a row that hangs on two notes (a link, a note's tag, a pointer) a generation is the pair of its notes' generations
-- (gen, gen_other; the owner's Q10, point 2): a local write replaces only the heads of its own pair, and a write of another pair (the first link to a note since
-- made again) stays beside it, as dbUnits.ts storeUnit orders them (shownGenerationFirst). Before, a new link replaced the old pair's `*` on the node that wrote it
-- and not on the others, and every full resend wrote it again. Everything else as in 272.
CREATE OR REPLACE FUNCTION sync_stamp_put_over(p_ws uuid, p_table text, p_key text, p_field text, p_deleted boolean, s jsonb, p_old text, p_old_known boolean, p_meta jsonb DEFAULT NULL) RETURNS void AS $$
DECLARE
  v_origin text := s->>'origin';
  v_seq bigint := (s->>'seq')::bigint;
  d record;
  h record;
  v_saw jsonb := '{}'::jsonb;
  v_meta jsonb;
  v_again boolean := false;
  v_win_deleted boolean := false;
  v_gen int;
  v_mine int; -- the generation this write is made in (sync_write_gen): it replaces only the heads of that generation
  v_mine_other int; -- and, for a row that hangs on two notes, the second note's: a generation is the pair
  v_quiet boolean := p_field <> '*' AND COALESCE(current_setting('onden.stamp_quiet', true), '') = 'on'; -- this write is housekeeping: it does not count for `updated_at`
BEGIN
  IF sync_import_active(p_ws) THEN RETURN; END IF;
  SELECT w.gen, w.gen_other INTO v_mine, v_mine_other FROM sync_write_gen(p_ws, p_table, p_key, p_field, p_deleted) w;
  SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field;
  IF FOUND AND (d.gen <> v_mine OR (v_mine_other IS NOT NULL AND d.gen_other IS DISTINCT FROM v_mine_other)) AND NOT (d.origin = v_origin AND d.seq = v_seq) THEN
    -- the unit's write of another generation (a delete under a row made again: its life event, which every node keeps) is no head this write replaces: it stays,
    -- beside it, as the core keeps it (unit.ts covers: a write covers only writes of its own generation)
    INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, content_hash, hlc_wall, hlc_counter, author, device, deleted, saw, meta, value, valueless, parts, gen, gen_other)
    VALUES (d.workspace_id, d.table_name, d.row_key, d.field, d.origin, d.seq, CASE WHEN d.origin = 'genesis' THEN sync_genesis_hash(CASE WHEN p_field = '*' THEN 'j:{}' ELSE sync_content_text(p_old) END) ELSE '' END,
            d.hlc_wall, d.hlc_counter, d.author, d.device, d.deleted, d.saw, d.meta,
            -- its value: what its stamp row kept (a row of its own that was not here keeps it there, migration 264), else the column's
            CASE WHEN p_field = '*' OR d.deleted OR d.kept_value ? 'none' THEN NULL WHEN d.kept_value ? 'text' THEN d.kept_value ->> 'text' ELSE p_old END,
            p_field <> '*' AND NOT d.deleted AND COALESCE(d.kept_value ? 'none', false), d.parts, d.gen, d.gen_other)
    ON CONFLICT DO NOTHING;
    -- and the write has seen what its own generation's creation(s) gave the field, as when the field has no stamp of its own (below): an empty saw would make it
    -- look like a creation's value and be dropped once that creation is not a head (rows.ts looksLikeCreationValue)
    IF p_field <> '*' THEN
      v_gen := GREATEST(1, (sync_row_life(p_ws, p_table, p_key) + 1) / 2);
      FOR h IN SELECT origin, seq FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND NOT deleted AND gen = v_gen AND origin <> 'genesis'
               UNION ALL SELECT origin, seq FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND NOT deleted AND gen = v_gen AND origin <> 'genesis' LOOP
        IF NOT (h.origin = v_origin AND h.seq = v_seq) THEN v_saw := sync_saw_merge(v_saw, jsonb_build_object(h.origin, h.seq)); END IF;
      END LOOP;
    END IF;
  ELSIF FOUND THEN
    v_win_deleted := d.deleted;
    IF d.origin = v_origin AND d.seq = v_seq THEN
      v_again := true; v_saw := d.saw; v_meta := d.meta; -- this transaction wrote the unit already: it has not seen itself
    ELSIF d.origin = 'genesis' THEN
      IF p_field = '*' THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash('j:{}'), 0);
      ELSIF p_old_known THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash(sync_content_text(p_old)), 0); END IF;
    ELSE
      v_saw := sync_saw_merge(d.saw, jsonb_build_object(d.origin, d.seq));
    END IF;
  ELSIF p_field <> '*' THEN
    -- no stamp of its own: the field was written together with its row and follows its creation(s) of the row's current generation
    v_gen := GREATEST(1, (sync_row_life(p_ws, p_table, p_key) + 1) / 2);
    SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*';
    IF FOUND AND NOT (d.origin = v_origin AND d.seq = v_seq) AND NOT d.deleted AND d.gen = v_gen THEN
      IF d.origin = 'genesis' THEN
        IF p_old_known THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash(sync_content_text(p_old)), 0); END IF;
      ELSE
        -- what the creation gives a field has no saw of its own (README "跟著 `*` 的欄位"), only its stamp: the same state sawOf of the core is given
        v_saw := jsonb_build_object(d.origin, d.seq);
      END IF;
    END IF;
    FOR h IN SELECT * FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND origin <> 'genesis'
                AND NOT deleted AND gen = v_gen LOOP
      IF NOT (h.origin = v_origin AND h.seq = v_seq) THEN v_saw := sync_saw_merge(v_saw, jsonb_build_object(h.origin, h.seq)); END IF;
    END LOOP;
  END IF;
  -- a system job does not resolve a conflict nobody has looked at (unit.ts conflictsOf): a head whose content differs from the winner's
  IF COALESCE(s->>'system', '') = 'true' AND NOT v_again
     AND EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = p_field AND NOT x.valueless
                   AND x.gen = v_mine AND (v_mine_other IS NULL OR x.gen_other IS NOT DISTINCT FROM v_mine_other)
                   AND (x.deleted IS DISTINCT FROM v_win_deleted
                        OR (p_field <> '*' AND NOT x.deleted AND (NOT p_old_known OR x.value IS DISTINCT FROM p_old)))) THEN
    RAISE EXCEPTION 'sync_unit_in_conflict' USING ERRCODE = 'ON001';
  END IF;
  -- a write by this node has seen every head the unit had in its generation: they are replaced (taken out below, once the write is stored)
  FOR h IN SELECT * FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field AND gen = v_mine
                AND (v_mine_other IS NULL OR gen_other IS NOT DISTINCT FROM v_mine_other) LOOP
    IF h.origin = 'genesis' THEN v_saw := sync_saw_merge(v_saw, jsonb_build_object('genesis:' || h.content_hash, 0));
    ELSIF NOT (h.origin = v_origin AND h.seq = v_seq) THEN v_saw := sync_saw_merge(v_saw, sync_saw_merge(h.saw, jsonb_build_object(h.origin, h.seq)));
    END IF;
  END LOOP;
  IF p_meta IS NOT NULL THEN v_meta := p_meta;
  ELSIF NOT v_again AND p_table = 'content_nodes' AND p_field = 'parent' AND p_old_known THEN v_meta := jsonb_build_object('from', p_old); END IF;
  IF v_quiet THEN v_meta := COALESCE(v_meta, '{}'::jsonb) || '{"quiet": true}'::jsonb;
  ELSIF v_meta ? 'quiet' THEN v_meta := NULLIF(v_meta - 'quiet', '{}'::jsonb); END IF;
  INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta)
  VALUES (p_ws, p_table, p_key, p_field, v_origin, v_seq, (s->>'wall')::bigint, (s->>'counter')::int,
          s->>'author', NULLIF(s->>'device', '')::uuid, p_deleted, v_saw, v_meta)
  ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET
    origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall, hlc_counter = EXCLUDED.hlc_counter,
    author = EXCLUDED.author, device = EXCLUDED.device, deleted = EXCLUDED.deleted, saw = EXCLUDED.saw, meta = EXCLUDED.meta;
  -- only now: the generation trigger read the row's life with them (a delete of `*` takes out the creation of the generation it ends)
  DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field AND gen = v_mine
     AND (v_mine_other IS NULL OR gen_other IS NOT DISTINCT FROM v_mine_other);
  IF p_table = 'content_nodes' AND NOT p_deleted AND NOT v_quiet AND p_field NOT IN ('*', 'sort', 'slug') THEN PERFORM sync_touch_updated_at(p_ws, p_key); END IF;
END;
$$ LANGUAGE plpgsql;

-- migration 205's stamp trigger (rows with tracked fields), its DELETE branch now sync_stamp_row_deleted
CREATE OR REPLACE FUNCTION sync_stamp_trigger() RETURNS trigger AS $$
DECLARE
  tbl text := TG_ARGV[0];
  op text := TG_OP;
  mode text := COALESCE(TG_ARGV[6], '');
  ws uuid;
  key text;
  skey text;
  s jsonb;
  spec text;
  fld text;
  col text;
  kind text;
  ov text;
  nv text;
  cut int;
  filt text := COALESCE(TG_ARGV[7], '');
  keep boolean := true;
BEGIN
  IF mode = 'asdelete' THEN op := 'DELETE'; ELSIF mode = 'asinsert' THEN op := 'INSERT'; END IF;
  IF op = 'DELETE' THEN
    ws := sync_workspace(OLD, TG_ARGV[2]); key := sync_key(OLD, TG_ARGV[1]);
    skey := sync_key(OLD, COALESCE(NULLIF(TG_ARGV[5], ''), TG_ARGV[1]));
  ELSE
    ws := sync_workspace(NEW, TG_ARGV[2]); key := sync_key(NEW, TG_ARGV[1]);
    skey := sync_key(NEW, COALESCE(NULLIF(TG_ARGV[5], ''), TG_ARGV[1]));
  END IF;
  IF ws IS NULL THEN
    -- the notes this row belongs to (its workspace is read through them) are already gone: a purge took them in this statement. The local clean-up of the rows that
    -- hung on them (sync_stamp_row_deleted, case 2), in the workspace that holds the row's stamps
    IF op = 'DELETE' AND sync_hangs_on_notes(tbl) > 0 THEN
      FOR ws IN SELECT w.id FROM workspaces w WHERE EXISTS (SELECT 1 FROM sync_stamps x WHERE x.workspace_id = w.id AND x.table_name = tbl AND x.row_key = key) LOOP
        PERFORM sync_stamp_row_deleted(ws, tbl, key, sync_hung_notes_of_row(tbl, to_jsonb(OLD)));
      END LOOP;
    END IF;
    RETURN NULL;
  END IF;
  s := sync_stamp_current(ws);
  IF filt <> '' THEN
    IF op = 'DELETE' THEN keep := sync_column(OLD, split_part(filt, '=', 1)) IS NOT DISTINCT FROM split_part(filt, '=', 2);
    ELSE keep := sync_column(NEW, split_part(filt, '=', 1)) IS NOT DISTINCT FROM split_part(filt, '=', 2); END IF;
  END IF;

  IF op = 'INSERT' THEN
    PERFORM sync_stamp_put_over(ws, tbl, key, '*', false, s, NULL, false);
  ELSIF op = 'DELETE' THEN
    -- one place for a deleted row's stamps (below): a row that goes with the purge of a note it hangs on is the local clean-up, not a delete
    PERFORM sync_stamp_row_deleted(ws, tbl, key, sync_hung_notes_of_row(tbl, to_jsonb(OLD)));
  ELSE
    FOREACH spec IN ARRAY string_to_array(TG_ARGV[3], ',') LOOP
      fld := split_part(spec, '=', 1);
      col := split_part(spec, '=', 2);
      IF sync_column_changed(OLD, NEW, fld, col) THEN
        PERFORM sync_stamp_put_row(ws, tbl, key, fld, false, s, OLD, col);
      END IF;
    END LOOP;
  END IF;

  IF TG_ARGV[4] <> '' AND keep THEN
    FOREACH spec IN ARRAY string_to_array(TG_ARGV[4], ',') LOOP
      cut := least(NULLIF(position('=' IN spec), 0), NULLIF(position('~' IN spec), 0), NULLIF(position('@' IN spec), 0), NULLIF(position('^' IN spec), 0));
      fld := left(spec, cut - 1); kind := substr(spec, cut, 1); col := substr(spec, cut + 1);
      IF kind = '=' THEN
        -- A created row logs every field; a purged row logs only that it is gone (new value NULL).
        IF op = 'DELETE' THEN
          IF fld <> 'deleted' THEN CONTINUE; END IF;
          ov := sync_logged_value(OLD, fld, col); nv := NULL;
        ELSIF op = 'INSERT' THEN
          ov := NULL; nv := sync_logged_value(NEW, fld, col);
        ELSE
          IF NOT sync_column_changed(OLD, NEW, fld, col) THEN CONTINUE; END IF;
          ov := sync_logged_value(OLD, fld, col); nv := sync_logged_value(NEW, fld, col);
        END IF;
        PERFORM sync_structure_put(ws, tbl, skey, fld, ov, nv, s, false);
      ELSIF kind = '~' THEN
        IF op = 'UPDATE' THEN CONTINUE; END IF;
        IF op = 'DELETE' THEN ov := sync_column(OLD, col); nv := NULL; ELSE ov := NULL; nv := sync_column(NEW, col); END IF;
        PERFORM sync_structure_put(ws, tbl, skey, fld, ov, nv, s, false);
      ELSIF kind = '^' THEN
        IF op = 'DELETE' THEN ov := sync_column(OLD, col); nv := NULL;
        ELSIF op = 'INSERT' THEN ov := NULL; nv := sync_column(NEW, col);
        ELSE
          IF NOT sync_column_changed(OLD, NEW, fld, col) THEN CONTINUE; END IF;
          ov := sync_column(OLD, col); nv := sync_column(NEW, col);
        END IF;
        PERFORM sync_structure_put(ws, tbl, skey, fld, ov, nv, s, false);
      ELSE -- '@'
        IF op = 'DELETE' THEN ov := sync_composite(OLD, col); nv := NULL;
        ELSIF op = 'INSERT' THEN ov := NULL; nv := sync_composite(NEW, col);
        ELSE
          IF NOT sync_column_changed(OLD, NEW, fld, col) THEN CONTINUE; END IF;
          ov := sync_composite(OLD, col); nv := sync_composite(NEW, col);
        END IF;
        PERFORM sync_structure_put(ws, tbl, skey, fld, ov, nv, s, op = 'UPDATE');
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
