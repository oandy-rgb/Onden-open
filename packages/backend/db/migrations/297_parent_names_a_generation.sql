-- 297: a note's parent names a generation of that note (issue #2547; first written as 276, renumbered in merge order after 296; the owner's decision of 2026-12-09, which replaces Q4 甲 of migration 265 for the note's parent).
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.4, §8 Q4; spine/stampedMerge/README.md 「指向別列的欄位」.)
--
-- THE CASE. B, offline, makes note K under note P. A deletes P for good and makes it again under the same id (a day's note opened again). Migration 265 kept K's
-- column as written (P) and read it when it was read: a P that is here is K's parent, so wherever the new P was, K was under it (Q4 甲). The owner's rule now:
-- the P made again is a NEW GENERATION, and K's parent named the one that ended. K stays at the top of its space on every node, whatever arrived first, as a
-- row that hangs on two notes stops showing when either is made again (migration 262 `gen_other`), and K's address does not change because someone made a note
-- again (the 2026-11-23 rule).
--
-- THE RULE (one place: sync_parent_shown). A write of K's parent (its own `parent` stamp, or K's creation when the field follows it) belongs to the generation
-- of P it named: the writer's generation of P, carried on the stamp's meta as `parent_gen` (left out when it is 1, as every write made before this migration
-- and every genesis stamp is read). K shows P as its parent unless that generation has ended here (P's life ≥ 2 · parent_gen; the life as
-- stampedMerge/life.ts lifeOfRow reads it). An ended generation never comes back, so once K shows none it shows none until K's parent is written again.
--
-- WHAT CHANGES
--   content_nodes.written_parent_id   NEW. The parent a write named: what the `parent` unit says (dbUnits.ts UNIT_SOURCES), carried and stamped, the same on
--                                     every node. parent_id stays what every reader reads (the parent K shows): written_parent_id, or none once the generation
--                                     it named has ended. As written_space_id / space_id (218) and written_slug / slug (235).
--   content_nodes_written_parent()    BEFORE INSERT OR UPDATE OF parent_id, written_parent_id, space_id: a write made here (no merge or snapshot running) that
--                                     sets parent_id names that parent (written_parent_id := parent_id), so every product path keeps writing parent_id; one that
--                                     moves a note showing no parent to another space names none (the person placed it at the top of that space).
--   sync_stamp_put_over               273's, and the meta of a note's creation and of its `parent` writes says `parent_gen` (above).
--   sync_parent_named_gen(ws, note)   the generation of its parent the winning write of a note's parent named.
--   sync_parent_shown(ws, note)       the parent a note shows (the rule above).
--   content_nodes_show_parents(ws, ids)  sets parent_id to sync_parent_shown for the notes `ids` and every note whose written parent is one of `ids`; returns
--                                     the notes whose parent_id changed. The merge calls it once every table is in (dbRows.ts storeMergedRows), before the
--                                     spaces follow the tree; triggers stand aside (it is no write anybody made: nothing is stamped or logged).
--   the three stamp triggers of content_nodes   `parent` is the column written_parent_id (the place logged in the structure lines stays parent_id: what shows).
--   content_nodes_written_touch (295's function and trigger)   its counting `parent` is written_parent_id; a write that changes the parent shown is no touch.
--   content_nodes_sync_stamp_parent_again   a note that shows none (its generation ended) put here under the same id again: the column written_parent_id does not
--                                     change, so this trigger stamps the `parent` write (sync_stamp_parent_named_again), which names the generation alive now.
--
-- WHAT A SINGLE SERVER SEES: nothing. A permanent delete takes the whole subtree (services/nodeTrash.ts), so no note here names a generation that ended here;
-- a day's note opened again on one node gets back no notes (there are none). The copy below writes the column once per note with a parent and stamps nothing.
-- The data shape (36): a stamp's meta may say `parent_gen` (a node without this migration keeps it as it came and reads K under the new P: the transport is not open,
-- and a snapshot or bundle between such nodes is refused by the data shape, spine/syncDataShape.ts).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run 273's sync_stamp_put_over, 295's three stamp triggers and 295's content_nodes_written_touch (function and trigger) again,
-- DROP TRIGGER content_nodes_written_parent ON content_nodes; DROP TRIGGER content_nodes_sync_stamp_parent_again ON content_nodes;
-- DROP FUNCTION sync_stamp_parent_named_again(), content_nodes_written_parent(), content_nodes_show_parents(uuid, uuid[]),
-- sync_parent_shown(uuid, text), sync_parent_named_gen(uuid, text); UPDATE content_nodes SET parent_id = written_parent_id WHERE parent_id IS DISTINCT FROM
-- written_parent_id (triggers standing aside); ALTER TABLE content_nodes DROP COLUMN written_parent_id; DELETE FROM schema_migrations WHERE version = '297_parent_names_a_generation'.
-- drill: no allowance needed. The copy writes only the new column; no title or body is touched.
--
-- Read-only preview for the production database (SELECT only; expected: the second count 0, no note names a generation that ended):
--   SELECT 'notes with a parent' AS part, count(*) FROM content_nodes WHERE parent_id IS NOT NULL
--   UNION ALL SELECT 'notes whose parent''s generation ended', count(*) FROM content_nodes c
--    WHERE c.parent_id IS NOT NULL AND sync_row_life(c.workspace_id, 'content_nodes', c.parent_id::text) >= 2;

-- 1. the column, and the copy (only while no trigger watches it: on the first run)
ALTER TABLE content_nodes ADD COLUMN IF NOT EXISTS written_parent_id uuid;
UPDATE content_nodes SET written_parent_id = parent_id WHERE written_parent_id IS DISTINCT FROM parent_id
   AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'content_nodes_written_parent' AND tgrelid = 'content_nodes'::regclass);
CREATE INDEX IF NOT EXISTS content_nodes_written_parent_idx ON content_nodes (written_parent_id) WHERE written_parent_id IS NOT NULL;

-- 2. a write made here names the parent it sets
CREATE OR REPLACE FUNCTION content_nodes_written_parent() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.written_parent_id IS NULL THEN NEW.written_parent_id := NEW.parent_id; END IF;
  ELSIF NEW.written_parent_id IS NOT DISTINCT FROM OLD.written_parent_id
        AND (NEW.parent_id IS DISTINCT FROM OLD.parent_id
             -- a note that shows no parent (the generation its write named ended) placed at the top of another space: this write names no parent
             OR (NEW.parent_id IS NULL AND NEW.space_id IS DISTINCT FROM OLD.space_id)) THEN
    NEW.written_parent_id := NEW.parent_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER content_nodes_written_parent BEFORE INSERT OR UPDATE OF parent_id, written_parent_id, space_id ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION content_nodes_written_parent();

-- 3. the generation a note's parent write named: its own `parent` stamp of the note's current generation, else its creation (the field follows it); 1 when
-- the stamp does not say (every write before this migration, genesis)
CREATE OR REPLACE FUNCTION sync_parent_named_gen(p_ws uuid, p_note text) RETURNS int AS $$
  SELECT COALESCE(
    (SELECT COALESCE((s.meta ->> 'parent_gen')::int, 1) FROM sync_stamps s WHERE s.workspace_id = p_ws AND s.table_name = 'content_nodes' AND s.row_key = p_note
        AND s.field = 'parent' AND NOT s.deleted AND (s.gen IS NULL OR s.gen = GREATEST(1, (sync_row_life(p_ws, 'content_nodes', p_note) + 1) / 2))),
    (SELECT COALESCE((s.meta ->> 'parent_gen')::int, 1) FROM sync_stamps s WHERE s.workspace_id = p_ws AND s.table_name = 'content_nodes' AND s.row_key = p_note
        AND s.field = '*' AND NOT s.deleted),
    1);
$$ LANGUAGE sql STABLE;

-- 4. the parent a note shows: the one its write named, unless the generation it named has ended here (the one place of the rule)
CREATE OR REPLACE FUNCTION sync_parent_shown(p_ws uuid, p_note text) RETURNS uuid AS $$
  SELECT CASE WHEN c.written_parent_id IS NULL THEN NULL
              WHEN sync_row_life(p_ws, 'content_nodes', c.written_parent_id::text) >= 2 * sync_parent_named_gen(p_ws, p_note) THEN NULL
              ELSE c.written_parent_id END
    FROM content_nodes c WHERE c.workspace_id = p_ws AND c.id = sync_uuid_or_null(p_note);
$$ LANGUAGE sql STABLE;

-- 5. a merge shows the parents of the notes it bore on and of the notes that name them (triggers stand aside: the caller's merge setting is on)
CREATE OR REPLACE FUNCTION content_nodes_show_parents(p_ws uuid, p_ids uuid[]) RETURNS SETOF uuid AS $$
  UPDATE content_nodes c SET parent_id = s.shown
    FROM (SELECT k.id, sync_parent_shown(p_ws, k.id::text) AS shown FROM content_nodes k
           WHERE k.workspace_id = p_ws AND (k.id = ANY(p_ids) OR k.written_parent_id = ANY(p_ids))) s
   WHERE c.id = s.id AND c.parent_id IS DISTINCT FROM s.shown
  RETURNING c.id;
$$ LANGUAGE sql;

-- 6. a note's creation and its `parent` writes carry `parent_gen` (273's sync_stamp_put_over, the meta below)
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

-- 7. the stamp triggers: `parent` is the written parent (migration 295's three, the newest: `reserved` (292) and `touched` (295) stay; `parent` reads written_parent_id, and a write of
-- written_parent_id alone fires the update trigger)
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_insert AFTER INSERT ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=written_parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_update AFTER UPDATE ON content_nodes FOR EACH ROW
  WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.markdown IS DISTINCT FROM NEW.markdown
     OR OLD.parent_id IS DISTINCT FROM NEW.parent_id OR OLD.written_parent_id IS DISTINCT FROM NEW.written_parent_id OR OLD.order_key IS DISTINCT FROM NEW.order_key
     OR OLD.hidden IS DISTINCT FROM NEW.hidden OR OLD.space_id IS DISTINCT FROM NEW.space_id
     OR OLD.written_space_id IS DISTINCT FROM NEW.written_space_id
     OR (OLD.deleted_at IS NULL) IS DISTINCT FROM (NEW.deleted_at IS NULL)
     OR OLD.written_slug IS DISTINCT FROM NEW.written_slug
     OR OLD.tag_color IS DISTINCT FROM NEW.tag_color OR OLD.node_type IS DISTINCT FROM NEW.node_type
     OR OLD.presentation IS DISTINCT FROM NEW.presentation
     OR OLD.written_reserved_key IS DISTINCT FROM NEW.written_reserved_key OR OLD.touched_at IS DISTINCT FROM NEW.touched_at)
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=written_parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_delete AFTER DELETE ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=written_parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');

-- and the rule of migration 295 that turns a write moving updated_at and no counting unit into a touch (content_nodes_written_touch): its list of the note's
-- counting units names the unit `parent` by its column, written_parent_id now, as the stamp triggers above. Its function is 295's with one line more: a write
-- that changes the parent a note shows changes its `parent` unit too, though written_parent_id may stay (a note shown at the top put back under the same id
-- here, now of the generation alive: 8. stamps that `parent` write), so it is no touch. A local write that changes parent_id either names a new parent
-- (content_nodes_written_parent, 2.) or is that case: the shown parent is the written one or none.
CREATE OR REPLACE FUNCTION content_nodes_written_touch() RETURNS trigger AS $$
BEGIN
  IF OLD.updated_at IS NOT DISTINCT FROM NEW.updated_at OR OLD.touched_at IS DISTINCT FROM NEW.touched_at
     OR sync_import_active(NEW.workspace_id) OR current_setting('onden.updated_at_touch', true) = 'on' THEN RETURN NEW; END IF;
  IF OLD.parent_id IS DISTINCT FROM NEW.parent_id THEN RETURN NEW; END IF; -- a `parent` write (above): its stamp sets the time
  IF EXISTS (SELECT 1 FROM sync_units_changed('content_nodes', OLD, NEW, TG_ARGV[0], TG_ARGV[1])) THEN RETURN NEW; END IF; -- its stamp sets the time
  NEW.touched_at := CASE WHEN NEW.updated_at IS DISTINCT FROM OLD.touched_at THEN NEW.updated_at ELSE NEW.updated_at + interval '1 microsecond' END;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER content_nodes_written_touch BEFORE UPDATE ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION content_nodes_written_touch('title=title,body=markdown,parent=written_parent_id,hidden=hidden,space=written_space_id,deleted=deleted_at,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'content_nodes.tag_schema=tag_schema=key:');

-- 8. a note shown at the top whose write named a generation that ended, put under the same id again here (the generation alive now): a write of `parent` whose
-- column does not change (the id is the same), so the stamp trigger above does not see it; it is stamped here, and names the generation alive now (6.)
CREATE OR REPLACE FUNCTION sync_stamp_parent_named_again() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NULL; END IF;
  PERFORM sync_stamp_put_row(NEW.workspace_id, 'content_nodes', NEW.id::text, 'parent', false, sync_stamp_current(NEW.workspace_id), OLD, 'written_parent_id');
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_parent_again AFTER UPDATE OF parent_id ON content_nodes FOR EACH ROW
  WHEN (OLD.parent_id IS NULL AND NEW.parent_id IS NOT NULL AND OLD.written_parent_id IS NOT DISTINCT FROM NEW.written_parent_id AND NEW.written_parent_id = NEW.parent_id)
  EXECUTE FUNCTION sync_stamp_parent_named_again();
