-- 306: a note's `touched` keeps the earlier of two touches that had not seen each other beside the later one; a system write beside it is not refused (issue #2633).
-- (spine/stampedMerge/unit.ts keptHeads; docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.1, §2.11.)
--
-- THE CASE. B and C each touch a note (migration 295: `touched`, later-wins), neither having seen the other's touch; A takes both and showed only C's, the later,
-- dropping B's. C deletes the note for good, its delete holding only its own touch. A → C: C's rescue list should hold B's touch (a write the delete had not held),
-- as the merge core's model says (store.ts: a table's conflict rule is a VIEW, the store keeps every head), but A had nothing left to send. Whether C listed it
-- depended on which way B's touch travelled.
--
-- WHAT CHANGES. The merge (spine/stampedMerge: rows.ts, dbUnits.ts storeUnit and readUnit, unit.ts mergeUnit) now stores every head of a unit named later-wins
-- on its own (dbUnits.ts `conflicts: { touched: "later-wins" }`): the loser stays in sync_stamp_heads, the column and `updated_at` show the winner as before, and
-- the loser is no conflict (spine/noteConflicts.ts reads what the unit shows). This function is migration 297's (the newest body) with one condition more: a
-- system or AI write that touches a note is not refused (ON001) for a `touched` head beside the winner; it has seen that head and replaces it, as any write does.
-- A table that is later-wins whole (rss_seen, stickers) still keeps only the winner, so nothing changes for it here.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run 297's sync_stamp_put_over again; DELETE FROM schema_migrations
-- WHERE version = '306_touched_loser_is_no_conflict'. No data changes either way (a `touched` head kept is a head like any other to the old function).
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database: none needed (it changes no row: one function).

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
  -- a system job does not resolve a conflict nobody has looked at (unit.ts conflictsOf): a head whose content differs from the winner's. A note's `touched` keeps
  -- the earlier of two touches beside the later and shows the later (306): that is no conflict, nothing waits on it
  IF COALESCE(s->>'system', '') = 'true' AND NOT v_again AND NOT (p_table = 'content_nodes' AND p_field = 'touched')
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
  -- 297: a note's creation and its `parent` writes say which generation of the parent they named, when it is not the first (the rule: sync_parent_named_gen)
  IF p_table = 'content_nodes' AND p_field IN ('*', 'parent') AND NOT p_deleted THEN
    v_meta := NULLIF(COALESCE(v_meta, '{}'::jsonb) - 'parent_gen' || COALESCE((SELECT jsonb_build_object('parent_gen', g) FROM (SELECT sync_note_gen(p_ws, c.written_parent_id) AS g
                FROM content_nodes c WHERE c.workspace_id = p_ws AND c.id = sync_uuid_or_null(p_key) AND c.written_parent_id IS NOT NULL) x WHERE g > 1), '{}'::jsonb), '{}'::jsonb);
  END IF;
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
