-- 325: a save of a note's body ends only the versions whose words were in front of the writer (spine/stampedMerge/README.md 「一次存檔結束哪些版本」).
--
-- THE DEFECT. A note whose body holds two versions that do not combine shows one of them ('needs-decision', 'conflict': note_shown_bodies). A person changed
-- another paragraph and saved; the save replaced every head, so the words only the other version had were in the note's text on no device and nothing said so.
--
-- THE RULE. A write of a note's body replaces a head beside the winner only when every line of that head, in order, is in the text the note showed or in the
-- text being saved. A view that merged the heads cleanly (kind 'merged') holds them all. Every other head stays, so the note keeps asking. The person's
-- decision (keep the shown version: spine/noteConflicts.ts keepShownVersions) sets `onden.stamp_resolve` and replaces them all.
-- The stamps are the same kind as before (no new key, no new meaning of `saw` or `meta`): spine/syncDataShape.ts does not change, and a node without this
-- migration merges what it is sent in the same way. It still replaces every head with its own saves.
--
--   sync_words_in(version, text)            every line of `version` that is not blank, in order, is a line of `text` (ends of lines trimmed). The same as
--                                           src/test/helpers/bodySaveModel.ts wordsIn (src/test/saveKeepsUndecidedVersion.integration.test.ts compares them).
--   sync_body_unshown(ws, key, old, gen, …) the heads a save of note `key` keeps, as [{"origin", "seq", "hash"}], one per text (of copies, the largest
--                                           stamp). `old`: the stored body before the save, which is what the note showed unless note_shown_bodies holds
--                                           a 'conflict' view.
--   sync_stamp_put_over                     migration 306's text, plus: those heads stay; one that the write's `saw` would reach is written again under
--                                           this node's next number (above). The note's projection row is dropped when a head stays.
--   sync_stamp_put_row                      migration 250's text, but the old body is read for every body write over a unit with another head.
--
-- Also two CHECK constraints (NOT VALID, so no row is read): a stamp or head whose `saw` names its own number or a later one of its node is refused.
--
-- WHAT A SINGLE SERVER SEES: nothing. A note has another head only after two nodes wrote it apart.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). The older code would refuse to start on this database anyway
-- (db.ts DatabaseNewerThanCodeError). It must not be run against these functions by force: its 「保留這台顯示的版本」 sets no `onden.stamp_resolve`, so it would
-- answer that it chose and leave a version whose words the kept one does not hold. In place: run 306's sync_stamp_put_over and 250's sync_stamp_put_row again,
-- then DROP FUNCTION sync_body_unshown(uuid, text, text, int, int), sync_words_in(text, text). Heads kept meanwhile are ordinary heads to the old functions.
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database: none needed (functions only). Versions already ended by a save are not brought back by this.

-- A write never says it saw itself or a later write of its own node: a receiver refuses the whole package that holds one, every unrelated note with it. The
-- database refuses it where it is made instead. NOT VALID: rows from before are not read again (none can hold this: the door has refused them).
ALTER TABLE sync_stamps DROP CONSTRAINT IF EXISTS sync_stamps_saw_not_self;
ALTER TABLE sync_stamps ADD CONSTRAINT sync_stamps_saw_not_self CHECK (origin = 'genesis' OR NOT saw ? origin OR (saw ->> origin)::bigint < seq) NOT VALID;
ALTER TABLE sync_stamp_heads DROP CONSTRAINT IF EXISTS sync_stamp_heads_saw_not_self;
ALTER TABLE sync_stamp_heads ADD CONSTRAINT sync_stamp_heads_saw_not_self CHECK (origin = 'genesis' OR NOT saw ? origin OR (saw ->> origin)::bigint < seq) NOT VALID;

CREATE OR REPLACE FUNCTION sync_words_in(p_version text, p_text text) RETURNS boolean AS $$
DECLARE
  hay text[];
  line text;
  at int := 1;
  found_at int;
BEGIN
  IF p_version IS NOT DISTINCT FROM p_text THEN RETURN true; END IF;
  SELECT array_agg(rtrim(l, E' \t\r') ORDER BY n) INTO hay FROM regexp_split_to_table(COALESCE(p_text, ''), E'\n') WITH ORDINALITY AS t(l, n);
  FOR line IN SELECT rtrim(l, E' \t\r') FROM regexp_split_to_table(COALESCE(p_version, ''), E'\n') WITH ORDINALITY AS t(l, n) ORDER BY n LOOP
    CONTINUE WHEN line = '';
    found_at := array_position(hay, line, at);
    IF found_at IS NULL THEN RETURN false; END IF;
    at := found_at + 1;
  END LOOP;
  RETURN true;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION sync_body_unshown(p_ws uuid, p_key text, p_old text, p_gen int, p_gen_other int) RETURNS jsonb AS $$
DECLARE
  v_kind text;
  v_view text;
  v_new text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = 'content_nodes' AND row_key = p_key AND field = 'body') THEN
    RETURN '[]'::jsonb;
  END IF;
  SELECT kind, markdown INTO v_kind, v_view FROM note_shown_bodies WHERE workspace_id = p_ws AND node_id = sync_uuid_or_null(p_key);
  IF v_kind = 'merged' THEN RETURN '[]'::jsonb; END IF;
  IF v_kind IS DISTINCT FROM 'conflict' THEN v_view := p_old; END IF;
  SELECT markdown INTO v_new FROM content_nodes WHERE workspace_id = p_ws AND id = sync_uuid_or_null(p_key);
  -- one head per text, the one with the largest stamp (the order the merge core ranks by): two nodes that each wrote a kept head again hold two names of one
  -- version, and kept apart each would be written again in turn, the copies growing with every exchange
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('origin', y.origin, 'seq', y.seq, 'hash', y.content_hash))
    FROM (SELECT DISTINCT ON (x.value) x.origin, x.seq, x.content_hash, x.value
            FROM sync_stamp_heads x
           WHERE x.workspace_id = p_ws AND x.table_name = 'content_nodes' AND x.row_key = p_key AND x.field = 'body' AND NOT x.deleted AND NOT x.valueless
             AND x.value IS NOT NULL AND x.gen = p_gen AND (p_gen_other IS NULL OR x.gen_other IS NOT DISTINCT FROM p_gen_other)
           ORDER BY x.value, x.hlc_wall DESC, x.hlc_counter DESC, x.origin COLLATE "C" DESC, x.seq DESC) y
   WHERE NOT sync_words_in(y.value, v_view) AND NOT sync_words_in(y.value, v_new)), '[]'::jsonb);
END;
$$ LANGUAGE plpgsql STABLE;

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
  -- a save of a note's body ends only the versions whose words were in front of the writer (325)
  IF p_table = 'content_nodes' AND p_field = 'body' AND NOT p_deleted AND COALESCE(current_setting('onden.stamp_resolve', true), '') <> 'on' THEN
    v_stay := sync_body_unshown(p_ws, p_key, p_old, v_mine, v_mine_other);
  END IF;
  -- a write by this node has seen every other head the unit had in its generation: they are replaced (taken out below, once the write is stored)
  FOR h IN SELECT * FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field AND gen = v_mine
                AND (v_mine_other IS NULL OR gen_other IS NOT DISTINCT FROM v_mine_other)
                AND NOT v_stay @> jsonb_build_array(jsonb_build_object('origin', origin, 'seq', seq, 'hash', content_hash)) LOOP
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
     AND NOT v_stay @> jsonb_build_array(jsonb_build_object('origin', origin, 'seq', seq, 'hash', content_hash));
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

CREATE OR REPLACE FUNCTION sync_stamp_put_row(p_ws uuid, p_table text, p_key text, p_field text, p_deleted boolean, s jsonb, p_old_row anyelement, p_column text) RETURNS void AS $$
DECLARE
  v_old text;
  v_known boolean := false;
  v_meta jsonb;
BEGIN
  IF (p_table = 'content_nodes' AND p_field = 'parent') OR sync_unit_at_genesis(p_ws, p_table, p_key, p_field)
     OR (COALESCE(s->>'system', '') = 'true'
         AND EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = p_field))
     -- what the note showed before a save, where it showed its stored text (325)
     OR (p_table = 'content_nodes' AND p_field = 'body'
         AND EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = p_field)) THEN
    v_old := sync_logged_value(p_old_row, p_field, p_column); v_known := true;
  END IF;
  IF p_table = 'content_nodes' AND p_field = 'body' THEN
    v_meta := sync_body_base_meta(p_ws, p_key, s, sync_logged_value(p_old_row, p_field, p_column));
  END IF;
  PERFORM sync_stamp_put_over(p_ws, p_table, p_key, p_field, p_deleted, s, v_old, v_known, v_meta);
END;
$$ LANGUAGE plpgsql;
