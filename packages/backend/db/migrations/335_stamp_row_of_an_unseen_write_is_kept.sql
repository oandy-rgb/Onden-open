-- 335: a stamp write never takes the stamp row of a unit away from a write it has not seen (stampedMerge/README 「移除後再建立的掛著列」).
--
-- WHY. A unit's writes are its stamp row and the heads beside it; an upsert of the stamp row drops whatever sat there. Two functions did that to a write of
-- ANOTHER generation, which the write making the upsert cannot have seen: a value or a move written on a deleted generation by someone who did not know of the
-- delete, kept in the note's rescue list. It was then gone from this node's list, for good when no other node held it, and the nodes ended up unlike.
--   sync_stamp_replaced_copies_dropped (333): a row made again over its removal, when the removal had given the stamp row back to the earlier generation's value.
--   sync_stamp_put_beside (262): a top-level note moved to another space, its `parent` / `sort` stamp row holding the earlier generation's move.
--
-- WHAT. One function moves a unit's stamp row beside, sync_stamp_row_kept_as_head; the two above call it, and sync_stamp_put_over (333's text), which already
-- did the same inline, calls it too. No other function upserts over a stamp row (sync_genesis_pass only inserts where there is none).
--
-- WHAT IT DOES NOT CHANGE: tables and stored rows. A write already dropped is not brought back here, nor by the usual exchange (the node that dropped it counts
-- it as received): only a node that still holds it sending everything again brings it back.
--
-- Rolling back: sync_stamp_put_over and sync_stamp_replaced_copies_dropped from migration 333, sync_stamp_put_beside from migration 262 (CREATE OR REPLACE from
-- those files), DROP FUNCTION sync_stamp_row_kept_as_head, and DELETE FROM schema_migrations WHERE version = '335_stamp_row_of_an_unseen_write_is_kept'.

-- The stamp row of a unit, as a head beside whatever takes it. `p_value` is the row's column, for a stamp that kept no value of its own (migration 264: a row
-- that was not here keeps it on the stamp).
CREATE OR REPLACE FUNCTION sync_stamp_row_kept_as_head(p_ws uuid, p_table text, p_key text, p_field text, p_value text) RETURNS void AS $$
  INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, content_hash, hlc_wall, hlc_counter, author, device, deleted, saw, meta, value, valueless, parts, gen, gen_other)
  SELECT d.workspace_id, d.table_name, d.row_key, d.field, d.origin, d.seq,
         CASE WHEN d.origin = 'genesis' THEN sync_genesis_hash(CASE WHEN d.field = '*' THEN 'j:{}' ELSE sync_content_text(CASE WHEN d.kept_value ? 'text' THEN d.kept_value ->> 'text' ELSE p_value END) END) ELSE '' END,
         d.hlc_wall, d.hlc_counter, d.author, d.device, d.deleted, d.saw, d.meta,
         CASE WHEN d.field = '*' OR d.deleted OR d.kept_value ? 'none' THEN NULL WHEN d.kept_value ? 'text' THEN d.kept_value ->> 'text' ELSE p_value END,
         d.field <> '*' AND NOT d.deleted AND COALESCE(d.kept_value ? 'none', false), d.parts, d.gen, d.gen_other
    FROM sync_stamps d WHERE d.workspace_id = p_ws AND d.table_name = p_table AND d.row_key = p_key AND d.field = p_field
  ON CONFLICT DO NOTHING
$$ LANGUAGE sql;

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

CREATE OR REPLACE FUNCTION sync_stamp_put_beside(p_ws uuid, p_key text, p_field text, s jsonb, p_old text) RETURNS void AS $$
DECLARE d record; h record; v_saw jsonb := '{}'::jsonb; v_meta jsonb; v_gen int; v_stamped boolean;
BEGIN
  IF sync_import_active(p_ws) THEN RETURN; END IF;
  v_gen := GREATEST(1, (sync_row_life(p_ws, 'content_nodes', p_key) + 1) / 2);
  SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = 'content_nodes' AND row_key = p_key AND field = p_field;
  v_stamped := FOUND;
  IF v_stamped AND d.origin = s->>'origin' AND d.seq = (s->>'seq')::bigint THEN RETURN; END IF; -- this transaction wrote the unit already
  -- another generation's write (a deleted generation's, in its rescue): kept as a head, and not one this write has seen
  IF v_stamped AND d.gen <> v_gen THEN
    PERFORM sync_stamp_row_kept_as_head(p_ws, 'content_nodes', p_key, p_field, p_old);
    v_stamped := false;
  END IF;
  IF v_stamped THEN
    IF d.origin = 'genesis' THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash(sync_content_text(p_old)), 0);
    ELSE v_saw := sync_saw_merge(d.saw, jsonb_build_object(d.origin, d.seq)); END IF;
  ELSE
    SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = 'content_nodes' AND row_key = p_key AND field = '*';
    IF FOUND AND d.origin = 'genesis' THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash(sync_content_text(p_old)), 0);
    ELSIF FOUND AND NOT (d.origin = s->>'origin' AND d.seq = (s->>'seq')::bigint) AND NOT d.deleted AND d.gen = v_gen THEN v_saw := jsonb_build_object(d.origin, d.seq); END IF;
    FOR h IN SELECT * FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = 'content_nodes' AND row_key = p_key AND field = '*' AND origin <> 'genesis'
                AND NOT deleted AND gen = v_gen LOOP
      IF NOT (h.origin = s->>'origin' AND h.seq = (s->>'seq')::bigint) THEN v_saw := sync_saw_merge(v_saw, jsonb_build_object(h.origin, h.seq)); END IF;
    END LOOP;
  END IF;
  -- the heads this `saw` covers are gone on every node that takes the stamp (covers: a genesis head by its name, any other by seq <= saw[origin]): gone here too
  DELETE FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = 'content_nodes' AND x.row_key = p_key AND x.field = p_field
     AND x.gen = GREATEST(1, (sync_row_life(p_ws, 'content_nodes', p_key) + 1) / 2)
     AND CASE WHEN x.origin = 'genesis' THEN v_saw ? ('genesis:' || x.content_hash) ELSE x.seq <= COALESCE((v_saw->>x.origin)::bigint, -1) END;
  IF p_field = 'parent' THEN v_meta := jsonb_build_object('from', p_old); END IF;
  INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta)
  VALUES (p_ws, 'content_nodes', p_key, p_field, s->>'origin', (s->>'seq')::bigint, (s->>'wall')::bigint, (s->>'counter')::int,
          s->>'author', NULLIF(s->>'device', '')::uuid, false, v_saw, v_meta)
  ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET
    origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall, hlc_counter = EXCLUDED.hlc_counter,
    author = EXCLUDED.author, device = EXCLUDED.device, deleted = EXCLUDED.deleted, saw = EXCLUDED.saw, meta = EXCLUDED.meta;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sync_stamp_replaced_copies_dropped() RETURNS trigger AS $$
DECLARE r record; w record; v_saw jsonb; v_kept boolean; v_remade boolean := false;
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NULL; END IF; -- a merge writes what it decided
  -- (OLD is there on an update only)
  IF TG_OP = 'UPDATE' THEN
    v_remade := OLD.deleted AND NOT NEW.deleted AND OLD.gen = NEW.gen AND OLD.gen_other IS NOT DISTINCT FROM NEW.gen_other AND sync_hangs_on_notes(NEW.table_name) > 0;
  END IF;
  -- 1. a row made again over its removal writes its values
  IF v_remade THEN
    FOR r IN
      WITH tombstones AS (
        SELECT COALESCE(OLD.meta -> 'seen', '{}'::jsonb) AS seen
        UNION ALL SELECT COALESCE(x.meta -> 'seen', '{}'::jsonb) FROM sync_stamp_heads x WHERE x.workspace_id = NEW.workspace_id AND x.table_name = NEW.table_name
          AND x.row_key = NEW.row_key AND x.field = '*' AND x.deleted AND x.gen = NEW.gen AND x.gen_other IS NOT DISTINCT FROM NEW.gen_other
      ), seen AS (
        SELECT e.key AS field, e.value AS saw FROM tombstones t, jsonb_each(t.seen) e
      ), held AS (
        SELECT field FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key
        UNION SELECT field FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key
      )
      -- a field of the row's own columns (a key of a JSON column is stamped by its own trigger and named `<label>:<key>`)
      SELECT f.field FROM (SELECT field FROM seen UNION SELECT field FROM held) f WHERE f.field NOT IN ('*', '*dismissed') AND strpos(f.field, ':') = 0
    LOOP
      SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) INTO v_saw FROM (
        SELECT e.key AS k, max(e.value::text::bigint) AS v FROM (
          SELECT COALESCE(OLD.meta -> 'seen' -> r.field, '{}'::jsonb) AS saw
          UNION ALL SELECT COALESCE(x.meta -> 'seen' -> r.field, '{}'::jsonb) FROM sync_stamp_heads x WHERE x.workspace_id = NEW.workspace_id AND x.table_name = NEW.table_name
            AND x.row_key = NEW.row_key AND x.field = '*' AND x.deleted AND x.gen = NEW.gen AND x.gen_other IS NOT DISTINCT FROM NEW.gen_other
        ) s, jsonb_each(s.saw) e GROUP BY e.key) m;
      -- and the creations the new `*` has seen (sync_stamp_put_over decided which: those the removals had): the values they gave go with them, also a copy of
      -- one that arrives from elsewhere later. A later write of the same node has a higher number, so it is not covered by its creation's
      FOR w IN SELECT origin, seq, content_hash FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = '*'
                 AND NOT deleted AND gen = NEW.gen AND gen_other IS NOT DISTINCT FROM NEW.gen_other AND origin <> 'genesis' AND NOT (origin = NEW.origin AND seq = NEW.seq)
                 AND sync_saw_holds(NEW.saw, origin, seq, content_hash) LOOP
        v_saw := sync_saw_merge(v_saw, jsonb_build_object(w.origin, w.seq));
      END LOOP;
      v_kept := false;
      -- the writes of the field's generation this node holds: its stamp row (its value is kept on it, the row not having been here), then the other heads
      FOR w IN SELECT true AS own, origin, seq, NULL::text AS content_hash FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name
                  AND row_key = NEW.row_key AND field = r.field AND gen = NEW.gen AND gen_other IS NOT DISTINCT FROM NEW.gen_other AND NOT (origin = NEW.origin AND seq = NEW.seq)
               UNION ALL SELECT false, origin, seq, content_hash FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name
                  AND row_key = NEW.row_key AND field = r.field AND gen = NEW.gen AND gen_other IS NOT DISTINCT FROM NEW.gen_other LOOP
        IF sync_saw_holds(v_saw, w.origin, w.seq, w.content_hash) THEN
          DELETE FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = r.field
            AND origin = w.origin AND seq = w.seq AND NOT w.own;
        ELSE
          v_kept := true;
        END IF;
      END LOOP;
      CONTINUE WHEN v_saw = '{}'::jsonb AND NOT v_kept; -- nothing was seen and nothing stands beside the new value: it follows the creation
      -- the stamp row taken below is kept unless this write has seen it, and it has seen only writes of its own generation
      PERFORM sync_stamp_row_kept_as_head(NEW.workspace_id, NEW.table_name, NEW.row_key, r.field, NULL)
        FROM sync_stamps c WHERE c.workspace_id = NEW.workspace_id AND c.table_name = NEW.table_name AND c.row_key = NEW.row_key AND c.field = r.field
          AND NOT (c.origin = NEW.origin AND c.seq = NEW.seq)
          AND NOT (c.gen = NEW.gen AND c.gen_other IS NOT DISTINCT FROM NEW.gen_other AND sync_saw_holds(v_saw, c.origin, c.seq, NULL));
      INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw)
      VALUES (NEW.workspace_id, NEW.table_name, NEW.row_key, r.field, NEW.origin, NEW.seq, NEW.hlc_wall, NEW.hlc_counter, NEW.author, NEW.device, false, v_saw)
      ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET
        origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall, hlc_counter = EXCLUDED.hlc_counter, author = EXCLUDED.author,
        device = EXCLUDED.device, deleted = false, saw = EXCLUDED.saw, meta = NULL, kept_value = NULL;
    END LOOP;
  END IF;
  -- 2. the copies of a creation this write replaces (332)
  WITH star AS (
    SELECT saw, gen, gen_other FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = '*'
    UNION ALL
    SELECT saw, gen, gen_other FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = '*'
  ), heads AS (
    DELETE FROM sync_stamp_heads c WHERE c.workspace_id = NEW.workspace_id AND c.table_name = NEW.table_name AND c.row_key = NEW.row_key AND c.field NOT IN ('*', '*dismissed')
      AND c.saw = '{}'::jsonb AND c.meta IS NULL AND NOT c.deleted AND c.origin <> 'genesis'
      AND EXISTS (SELECT 1 FROM star s WHERE s.gen = c.gen AND s.gen_other IS NOT DISTINCT FROM c.gen_other AND (s.saw ->> c.origin)::bigint >= c.seq)
  )
  -- a stamp row with a head beside it that stays is kept: the heads are stored and sent with it
  DELETE FROM sync_stamps c WHERE c.workspace_id = NEW.workspace_id AND c.table_name = NEW.table_name AND c.row_key = NEW.row_key AND c.field NOT IN ('*', '*dismissed')
    AND c.saw = '{}'::jsonb AND c.meta IS NULL AND NOT c.deleted AND c.origin <> 'genesis'
    AND EXISTS (SELECT 1 FROM star s WHERE s.gen = c.gen AND s.gen_other IS NOT DISTINCT FROM c.gen_other AND (s.saw ->> c.origin)::bigint >= c.seq)
    AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads h WHERE h.workspace_id = c.workspace_id AND h.table_name = c.table_name AND h.row_key = c.row_key AND h.field = c.field
      AND NOT (h.saw = '{}'::jsonb AND h.meta IS NULL AND NOT h.deleted AND h.origin <> 'genesis'
        AND EXISTS (SELECT 1 FROM star s WHERE s.gen = h.gen AND s.gen_other IS NOT DISTINCT FROM h.gen_other AND (s.saw ->> h.origin)::bigint >= h.seq)));
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
