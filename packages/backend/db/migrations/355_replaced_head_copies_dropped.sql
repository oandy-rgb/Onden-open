-- 355: a write of a row's `*` that replaces a creation head takes that creation's copies with it, so a node never stores a copy whose creation it has not (#3357 row 246).
-- sync_stamp_put_over writes the new `*` first and takes the replaced heads after. The trigger on the write (335, 338) ran in between, saw the replaced creation still
-- standing and kept its copies; nothing looked again. The node's next change bundle was then refused whole ("one write says it wrote 1 parts and the package holds 2").
-- The function is 335's text with that one more step, for rows that hang on notes.
--
-- DELETES DATA (docs/agents/migrations.md rule 4; the owner said yes, 2026-12-27: https://github.com/oandy-rgb/Onden/pull/3716#issuecomment-8115216757): for the databases already holding such copies, the same one-off as 338, with the same definition of a replaced copy
-- (sync_stamp_is_replaced_copy): rows of sync_stamps and sync_stamp_heads only, stamps of copies nobody's value; no column of any note, value, tag, card or pointer
-- changes. To go back: restore the backup taken before the upgrade (scripts/upgrade.sh rollback; docs/agents/deploy.md「回滾」).

CREATE OR REPLACE FUNCTION sync_stamp_put_over(p_ws uuid, p_table text, p_key text, p_field text, p_deleted boolean, s jsonb, p_old text, p_old_known boolean, p_meta jsonb DEFAULT NULL) RETURNS void AS $$
DECLARE
  v_origin text := s->>'origin';
  v_seq bigint := (s->>'seq')::bigint;
  d record;
  h record;
  v_saw jsonb := '{}'::jsonb;
  v_meta jsonb;
  v_remade boolean := false; -- this write makes a hanging row again over its removal (333): it has seen only what the removals had
  v_again boolean := false;
  v_win_deleted boolean := false;
  v_gen int;
  v_mine int; -- the generation this write is made in (sync_write_gen): it replaces only the heads of that generation
  v_mine_other int; -- and, for a row that hangs on two notes, the second note's: a generation is the pair
  v_quiet boolean := p_field <> '*' AND COALESCE(current_setting('onden.stamp_quiet', true), '') = 'on'; -- this write is housekeeping: it does not count for `updated_at`
  v_stay jsonb := '[]'::jsonb; -- the heads of a note's body this write does not end: [{"origin", "seq", "hash"}]
  v_covered jsonb;
  v_next bigint;
  v_node text;
BEGIN
  IF sync_import_active(p_ws) THEN RETURN; END IF;
  SELECT w.gen, w.gen_other INTO v_mine, v_mine_other FROM sync_write_gen(p_ws, p_table, p_key, p_field, p_deleted) w;
  SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field;
  IF FOUND AND (d.gen <> v_mine OR (v_mine_other IS NOT NULL AND d.gen_other IS DISTINCT FROM v_mine_other)) AND NOT (d.origin = v_origin AND d.seq = v_seq) THEN
    -- the unit's write of another generation (a delete under a row made again: its life event, which every node keeps) is no head this write replaces: it stays,
    -- beside it, as the core keeps it (unit.ts covers: a write covers only writes of its own generation)
    PERFORM sync_stamp_row_kept_as_head(p_ws, p_table, p_key, p_field, p_old);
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
    v_remade := p_field = '*' AND NOT p_deleted AND d.deleted AND sync_hangs_on_notes(p_table) > 0;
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
  -- a save of a note's body ends only the versions whose words were in front of the writer (325)
  IF p_table = 'content_nodes' AND p_field = 'body' AND NOT p_deleted AND COALESCE(current_setting('onden.stamp_resolve', true), '') <> 'on' THEN
    v_stay := sync_body_unshown(p_ws, p_key, p_old, v_mine, v_mine_other);
  END IF;
  -- a write by this node has seen every other head the unit had in its generation: they are replaced (taken out below, once the write is stored)
  FOR h IN SELECT * FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field AND gen = v_mine
                AND (v_mine_other IS NULL OR gen_other IS NOT DISTINCT FROM v_mine_other)
                AND NOT v_stay @> jsonb_build_array(jsonb_build_object('origin', origin, 'seq', seq, 'hash', content_hash)) ORDER BY deleted DESC LOOP
    -- the removals first; a creation none of them had seen was never in front of the person (the row was not there): it stays (333)
    CONTINUE WHEN v_remade AND NOT h.deleted AND NOT sync_saw_holds(v_saw, h.origin, h.seq, h.content_hash);
    IF h.origin = 'genesis' THEN v_saw := sync_saw_merge(v_saw, jsonb_build_object('genesis:' || h.content_hash, 0));
    -- a head numbered above this write: one this same transaction wrote again (below) and now ends. No other node has its name; what it says it replaced counts
    ELSIF h.origin = v_origin AND h.seq > v_seq THEN v_saw := sync_saw_merge(v_saw, h.saw);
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
     AND (v_mine_other IS NULL OR gen_other IS NOT DISTINCT FROM v_mine_other)
     AND NOT v_stay @> jsonb_build_array(jsonb_build_object('origin', origin, 'seq', seq, 'hash', content_hash))
     AND NOT (v_remade AND NOT deleted AND NOT sync_saw_holds(v_saw, origin, seq, content_hash));
  -- 355: a head of `*` just taken out was still a creation when the trigger on the new `*` looked for replaced copies, so it kept the copies of that one
  IF p_field = '*' AND sync_hangs_on_notes(p_table) > 0 THEN PERFORM sync_replaced_copies_drop(p_ws, p_table, p_key); END IF;
  IF jsonb_array_length(v_stay) > 0 THEN
    -- what the note showed is no longer what these heads make: the caller works it out again (services/shownBody.ts). The row hangs on a head, so it goes first
    DELETE FROM note_shown_bodies WHERE workspace_id = p_ws AND node_id = sync_uuid_or_null(p_key);
    -- `saw` is one number per origin, so a write that replaced a later write of a kept head's origin would be read, here and by every other node, as having
    -- seen the kept one too. Such a head is written again, unchanged but for its name (a new number of this node, above everything replaced) and a `saw`
    -- that says it replaces its old self. Writing one again replaces its old name, which can reach another kept head the same way: until none is left
    v_covered := v_saw;
    LOOP
      SELECT x.* INTO h FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = p_field AND x.origin <> 'genesis'
          AND v_stay @> jsonb_build_array(jsonb_build_object('origin', x.origin, 'seq', x.seq, 'hash', x.content_hash))
          AND x.seq <= COALESCE((v_covered ->> x.origin)::bigint, -1)
        ORDER BY x.origin COLLATE "C", x.seq LIMIT 1;
      EXIT WHEN NOT FOUND;
      SELECT c.node_id INTO v_node FROM sync_lock_clock(p_ws) c;
      UPDATE sync_clock SET next_seq = next_seq + 1 WHERE workspace_id = p_ws RETURNING next_seq - 1 INTO v_next;
      v_covered := sync_saw_merge(v_covered, sync_saw_merge(h.saw, jsonb_build_object(h.origin, h.seq)));
      UPDATE sync_stamp_heads SET origin = v_node, seq = v_next, saw = sync_saw_merge(h.saw, jsonb_build_object(h.origin, h.seq)), parts = 1
        WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field AND origin = h.origin AND seq = h.seq AND content_hash = h.content_hash;
    END LOOP;
  END IF;
  IF p_table = 'content_nodes' AND NOT p_deleted AND NOT v_quiet AND p_field NOT IN ('*', 'sort', 'slug') THEN PERFORM sync_touch_updated_at(p_ws, p_key); END IF;
END;
$$ LANGUAGE plpgsql;

-- every row that holds what could be a copy, once (as in 338)
SELECT sum(sync_replaced_copies_drop(r.workspace_id, r.table_name, r.row_key)) FROM (
  SELECT workspace_id, table_name, row_key FROM sync_stamps WHERE field NOT IN ('*', '*dismissed') AND saw = '{}'::jsonb AND meta IS NULL AND NOT deleted AND origin <> 'genesis'
  UNION
  SELECT workspace_id, table_name, row_key FROM sync_stamp_heads WHERE field NOT IN ('*', '*dismissed') AND saw = '{}'::jsonb AND meta IS NULL AND NOT deleted AND origin <> 'genesis'
) r;
