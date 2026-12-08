-- 264: a row of its own keeps the values of its writes on its stamps when this node does not hold the row
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.1, §7 batch 4: W7, W8, and the writes of an earlier generation its delete had not held).
--
-- WHAT CHANGES
--   sync_stamp_may_keep_value(label, field)   was: only the tables whose rows go with their note and the units a foreign key empties may keep a value on their
--                                              stamp (migrations 215, 236). Now also every unit of a row of its own (sync_hangs_on_notes = 0: a note, a space, a
--                                              person, a feed…), but not a key of its JSON columns (a label `table.column`, sync_row_table differs from it: a key's
--                                              stamps keep no value, of any row; dbUnits.ts mayKeepValue). Such a row that is not on this node (deleted for good) is not
--                                              all gone: the writes its delete had not held are its rescue list (§2.5 option 1, the owner's Q1), and they keep their
--                                              values on their stamps, on every node alike (the product row, which held the winners, is gone). The same holds for the
--                                              writes of an earlier generation of a row made again under its id. Rows that hang on notes keep the old rule here:
--                                              what of them is a rescue is the next step of batch 4.
--   The CHECK sync_stamps_kept_value_where (migration 215) reads the function, so it follows without being written again.
--   sync_stamp_put_over                         a local write that moves a stamp of another generation beside it (migration 262) moves the value that stamp KEPT
--                                              with it, not the column's (the column holds the new generation's value); and the write has seen its own
--                                              generation's creation, as a write over a field that follows its creation has (262 gave it an empty saw).
--
-- WHAT IT DOES NOT CHANGE: no row of any table is written; a stamp that kept no value keeps none. Only the server writes stamps from bundles, and it took none
-- (the transport switch is off), so no node holds a rescue whose value was dropped before this migration. The data shape number goes up with it
-- (spine/syncDataShape.ts 18): a node of shape 17 would send a rescue without its value and refuse one with it.
--
-- Read-only preview (SELECT only): the function's answer for one table of each kind, before and after.
--   SELECT sync_stamp_may_keep_value('content_nodes', 'title') AS note_title, sync_stamp_may_keep_value('node_tags', '*') AS tag_row,
--          sync_stamp_may_keep_value('content_nodes.tag_schema', 'key:x') AS json_key;
--   -- before: false, false, false; after: true, false, false.
--
-- Rolling back in place (the sync layer is the only reader): run migration 262's sync_stamp_put_over and migration 236's sync_stamp_may_keep_value again, after
--   UPDATE sync_stamps SET kept_value = NULL WHERE kept_value ? 'text' AND sync_hangs_on_notes(table_name) = 0 AND NOT sync_stamp_may_keep_value(table_name, field);
-- (that drops the rescued values a bundle brought), then DELETE FROM schema_migrations WHERE version = '264_values_without_their_row'.

CREATE OR REPLACE FUNCTION sync_stamp_may_keep_value(p_label text, p_field text) RETURNS boolean AS $$
  SELECT (sync_hangs_on_notes(p_label) = 0 AND sync_row_table(p_label) = p_label)
      OR p_label IN ('block_anchors', 'block_nodes', 'note_anchor_places')
      OR (p_label, p_field) IN (('content_nodes', 'parent'), ('spaces', 'owner'), ('rss_subscriptions', 'auto_tag'), ('rss_subscriptions', 'default_parent'),
                                ('focus_sessions', 'session'));
$$ LANGUAGE sql IMMUTABLE;

-- sync_stamp_put_over: migration 262's, but a write of another generation that it moves beside the new one keeps the value its stamp row KEPT (a row of its own
-- that was not on this node keeps its writes' values there, above), not the column's: the column is the new generation's. Found by stampedBundle.integration
-- ("after both wrote without exchanging"): a rescue taken while a note was gone, then the note made again here and trashed, was moved with a NULL and the
-- other node refused it as the same write with other content. And such a write has seen its own generation's creation(s), as a write over a field that
-- follows its creation has (262 left its saw empty: it looked like a creation's value, and a node that took it dropped it). Everything else as in 262.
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
  v_quiet boolean := p_field <> '*' AND COALESCE(current_setting('onden.stamp_quiet', true), '') = 'on'; -- this write is housekeeping: it does not count for `updated_at`
BEGIN
  IF sync_import_active(p_ws) THEN RETURN; END IF;
  v_mine := (sync_write_gen(p_ws, p_table, p_key, p_field, p_deleted)).gen;
  SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field;
  IF FOUND AND d.gen <> v_mine AND NOT (d.origin = v_origin AND d.seq = v_seq) THEN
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
                   AND x.gen = v_mine
                   AND (x.deleted IS DISTINCT FROM v_win_deleted
                        OR (p_field <> '*' AND NOT x.deleted AND (NOT p_old_known OR x.value IS DISTINCT FROM p_old)))) THEN
    RAISE EXCEPTION 'sync_unit_in_conflict' USING ERRCODE = 'ON001';
  END IF;
  -- a write by this node has seen every head the unit had in its generation: they are replaced
  FOR h IN DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field AND gen = v_mine RETURNING * LOOP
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
  IF p_table = 'content_nodes' AND NOT p_deleted AND NOT v_quiet AND p_field NOT IN ('*', 'sort', 'slug') THEN PERFORM sync_touch_updated_at(p_ws, p_key); END IF;
END;
$$ LANGUAGE plpgsql;
