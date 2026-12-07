-- 262: every stamp says which generation of its row it was written in (`gen`), and a row that hangs on a second note says that note's too (`gen_other`)
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.2, §2.4, §2.11, §4, §7 batch 3; owner's Q10, 2026-12-07).
--
-- WHAT A GENERATION IS
--   A row's life is a number that only grows: 0 never made, odd alive, even permanently deleted; its generation is ceil(life / 2). In the database a row's life is
--   read from its `*` stamp and `*` heads: a creation of generation g is life 2g − 1, a permanent delete of generation g is life 2g, and the row's life is the
--   largest (sync_row_life). The pure core says the same (stampedMerge/life.ts lifeOfRow).
--   Two kinds of row (sync_hangs_on_notes):
--     a row of its own (a note, a space, a person, a feed…)  its `*` is its life: a creation from an even life (or 0) starts the next generation, a permanent
--                                                            delete ends the one it is in. Every write to it carries the generation the row is in.
--     a row that hangs on notes (a tag on a note, an attribute, a card, a link, a paragraph…: every table whose foreign key to content_nodes cascades)
--                                                            has no generation of its own (the owner's Q10, point 1): its presence is a value in its note's
--                                                            generation (a removal is a tombstone, adding it back is "there", the later wins), and every write
--                                                            to it carries the generation its note was in. A row that hangs on two notes (a link, a note's tag,
--                                                            a pointer, a paragraph's tag) carries the second note's in `gen_other` (Q10, point 2): it shows only
--                                                            while both notes are in those generations, so a link never joins a note made again under the same id.
--
-- WHAT THIS ADDS
--   sync_stamps.gen, sync_stamp_heads.gen               integer ≥ 1, NOT NULL. The generation the write was made in (above). A received write keeps what its
--                                                        writer said (a change bundle and a snapshot carry it; the door checks it, spine/stampedImport.ts).
--   sync_stamps.gen_other, sync_stamp_heads.gen_other   integer ≥ 1 on the rows of a table that hangs on two notes, NULL on every other.
--   sync_row_table(label)                                the row table a label names (a key of a JSON column is a unit of its row: function_refs.config → function_refs).
--   sync_hangs_on_notes(table)                           how many notes a row of the table hangs on: 0, 1 or 2 (a fixed list; a guard test compares it with the
--                                                        cascading foreign keys in the catalog, stampGenerations.integration.test.ts).
--   sync_hung_notes(workspace, table, row key)           those notes, in that order (from the key, or from the row while it is here; NULL when neither says).
--   sync_row_life(workspace, table, row key)             the row's life (above): the one place SQL reads whether a row is alive from its `*`.
--   sync_note_gen(workspace, note)                       the generation a note is in now (1 when it has no `*` yet).
--   sync_stamp_gen_fill()                                BEFORE INSERT OR UPDATE on both tables: a stamp of this transaction's own write (the setting
--                                                        sync_stamp_current keeps, and no merge running) gets its generation by the rules above; a stamp
--                                                        written again under the same (origin, seq) keeps the one it has; a stamp a merge or a snapshot
--                                                        writes keeps what it was given; genesis is generation 1. The stamp functions never name the
--                                                        columns, so the rule is in this one place.
--   sync_stamp_put_over, sync_stamp_put_beside           as migrations 242 and 240 left them, less two things that generations replace: a creation no longer
--                                                        carries what the delete under it had seen (`meta.seen`: a write of an earlier generation never shows in
--                                                        a later one), and nothing is said of a holder's re-send (`meta.resent`: no node sends one again).
--                                                        A field that follows its row's creation has seen the creations of the row's current generation only.
--                                                        A write replaces only the heads of its own generation: a delete under a row made again stays beside the
--                                                        new creation (its generation's life event, which the core keeps too: unit.ts covers).

-- WHAT THIS CONVERTS (§4; the data of a server that is already running)
--   a row of its own   `*` a permanent delete → generation 1 (life 2); `*` a creation → 1, or 2 when it carries `meta.seen` (made again over a delete: life 3;
--                      the key is taken off it); every other stamp of the row (the keys of its JSON columns included) → the row's generation now.
--   a hanging row      every stamp (the keys of function_refs.config included) → its notes' generations now; where the row is gone and its key does not name the note, 1 (on a node that never made a
--                      note again, every note is in generation 1).
--   a re-send head     (`meta.resent`) is deleted: no node sends one again. It only exists on a node that took bundles, which this migration refuses (below).
--   A delete written after a note was made again (life 4 and up) reads as generation 1: the old form did not say how many times a row had been made. On the
--   production server no row was ever made again (§4: 0); a node where one was is told so by the preview (query 2).
--   A node that holds any write of another node (a stamp that is not genesis, not this node's own id and not an id it had before a restore) is NOT converted:
--   which generation another node's write was in is that node's to say. It joins again from a snapshot (the migration stops with a plain reason, OD262).
--
-- Read-only preview for the production database (SELECT only; run it BEFORE upgrading). stampGenerations.integration.test.ts runs exactly this text and compares
-- it with what the migration writes. Expected on production (§4): tombstones by table content_nodes 1, function_refs 7, node_attributes 4, node_edges 2,
-- node_tags 2; made again 0; resent heads 0; others' writes 0. The sizes say how long the backfill takes.
-- preview:begin
-- BEGIN READ ONLY;
-- SELECT table_name, count(*) AS tombstones FROM sync_stamps WHERE field = '*' AND deleted GROUP BY 1 ORDER BY 1;
-- SELECT count(*) AS made_again FROM sync_stamps WHERE field = '*' AND NOT deleted AND meta ? 'seen'
--    AND table_name IN ('workspaces', 'actors', 'spaces', 'space_members', 'content_nodes', 'rss_subscriptions', 'rss_mutes', 'rss_seen', 'external_calendars',
--                       'actor_prefs', 'focus_sessions');
-- SELECT (SELECT count(*) FROM sync_stamps) AS stamps, (SELECT count(*) FROM sync_stamp_heads) AS heads,
--        (SELECT count(*) FROM sync_stamp_heads WHERE meta ? 'resent') AS resent_heads,
--        pg_size_pretty(pg_total_relation_size('sync_stamps')) AS stamps_size, pg_size_pretty(pg_total_relation_size('sync_stamp_heads')) AS heads_size;
-- SELECT count(*) AS others_writes FROM (SELECT DISTINCT workspace_id, origin FROM sync_stamps UNION SELECT DISTINCT workspace_id, origin FROM sync_stamp_heads) s
--  WHERE s.origin <> 'genesis' AND s.origin IS DISTINCT FROM (SELECT node_id FROM sync_node LIMIT 1)
--    AND NOT EXISTS (SELECT 1 FROM sync_origins o WHERE o.workspace_id = s.workspace_id AND o.origin = s.origin AND o.vouched_by = 'self-restore');
-- ROLLBACK;
-- preview:end
--
-- WHAT IT DOES NOT CHANGE: no row of a product table is written; what a unit shows on this node stays as it is. The data shape number goes up with it
-- (spine/syncDataShape.ts): a node of the previous shape sends stamps without a generation, which this one refuses.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward), then make sure the next deploy runs this file again:
--   DELETE FROM schema_migrations WHERE version = '262_stamp_generations';
-- In place, before any bundle was taken under it (the sync layer is the only reader of the columns; the functions below go back to migrations 240 and 242):
--   DROP TRIGGER IF EXISTS sync_stamps_gen_fill ON sync_stamps; DROP TRIGGER IF EXISTS sync_stamp_heads_gen_fill ON sync_stamp_heads;
--   DROP FUNCTION IF EXISTS sync_stamp_gen_fill(), sync_write_gen(uuid, text, text, text, boolean), sync_note_gen(uuid, uuid), sync_row_life(uuid, text, text), sync_hung_notes(uuid, text, text), sync_hangs_on_notes(text), sync_row_table(text), sync_uuid_or_null(text);
--   ALTER TABLE sync_stamps DROP COLUMN IF EXISTS gen, DROP COLUMN IF EXISTS gen_other; ALTER TABLE sync_stamp_heads DROP COLUMN IF EXISTS gen, DROP COLUMN IF EXISTS gen_other;
--   then run migration 240's sync_stamp_put_beside and migration 242's sync_stamp_put_over again, and DELETE FROM schema_migrations as above.
--   The in-place steps do NOT put back what the conversion took off: the `meta.seen` of a creation made again over a delete, and the re-send heads it deleted. On
--   the production server both are 0 (the preview's `made_again` and `resent_heads`); on a node where the preview counted any, restore the backup instead.
--
-- KNOWN LIMIT (no code path reaches it today): a permanent delete and a creation of the same row in ONE transaction (one origin and seq) write one `*` stamp: the
-- trigger keeps the generation the stamp was first given (the same write stored again), so the creation carries the delete's generation and the tombstone is
-- replaced. Batch 6's "put back that day's daily note" may come close; it must make the row again in a transaction of its own (or this rule must learn it).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM (SELECT DISTINCT workspace_id, origin FROM sync_stamps UNION SELECT DISTINCT workspace_id, origin FROM sync_stamp_heads) s
              WHERE s.origin <> 'genesis' AND s.origin IS DISTINCT FROM (SELECT node_id FROM sync_node LIMIT 1)
                AND NOT EXISTS (SELECT 1 FROM sync_origins o WHERE o.workspace_id = s.workspace_id AND o.origin = s.origin AND o.vouched_by = 'self-restore')) THEN
    RAISE EXCEPTION 'migration 262: this node holds writes of another device; which generation of its row each was written in cannot be worked out here. Join again from a snapshot.'
      USING ERRCODE = 'OD262';
  END IF;
END $$;

ALTER TABLE sync_stamps ADD COLUMN IF NOT EXISTS gen integer, ADD COLUMN IF NOT EXISTS gen_other integer;
ALTER TABLE sync_stamp_heads ADD COLUMN IF NOT EXISTS gen integer, ADD COLUMN IF NOT EXISTS gen_other integer;

CREATE OR REPLACE FUNCTION sync_uuid_or_null(p text) RETURNS uuid AS $$
  SELECT CASE WHEN p ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN p::uuid END;
$$ LANGUAGE sql IMMUTABLE;

-- The row table a stamp label names: the label itself, or for a key of a JSON column (`content_nodes.tag_schema`, `function_refs.config`, `spaces.capabilities`,
-- `workspaces.modules_off`, `workspaces.modules_confirmed`: migrations 199 and 201) the table of its row. A key's row key is its row's, so a key is written in the
-- generation of its row, by the rules of that row's kind (stampedMerge/dbUnits.ts jsonSourceOf says the same on the TypeScript side).
CREATE OR REPLACE FUNCTION sync_row_table(p_label text) RETURNS text AS $$
  SELECT split_part(p_label, '.', 1);
$$ LANGUAGE sql IMMUTABLE;

-- The tables whose rows hang on notes (a foreign key to content_nodes that cascades, directly or through block_nodes / ai_edit_suggestions), and on how many; a
-- label of a JSON column counts as its row's table (function_refs.config hangs on what its reference hangs on).
-- function_refs hangs on its holder note or the note of its holder paragraph; one held by a space hangs on none and is in generation 1 for good.
CREATE OR REPLACE FUNCTION sync_hangs_on_notes(p_table text) RETURNS int AS $$
  SELECT CASE sync_row_table(p_table)
    WHEN 'node_tags' THEN 2 WHEN 'node_edges' THEN 2 WHEN 'note_pointers' THEN 2 WHEN 'block_node_tags' THEN 2
    WHEN 'node_attributes' THEN 1 WHEN 'node_positions' THEN 1 WHEN 'note_anchor_places' THEN 1 WHEN 'block_anchors' THEN 1 WHEN 'block_nodes' THEN 1
    WHEN 'function_refs' THEN 1 WHEN 'actor_module_settings' THEN 1 WHEN 'ai_edit_suggestions' THEN 1 WHEN 'ai_edit_suggestion_items' THEN 1
    WHEN 'review_states' THEN 1 WHEN 'block_link_bindings' THEN 1
    ELSE 0 END;
$$ LANGUAGE sql IMMUTABLE;

-- The notes a row hangs on, in the order sync_hangs_on_notes counts them. Read from the row key where it names them (a key is its columns joined with '/', every
-- part but the last a uuid: migration 194 sync_key), else from the row while it is here; NULL when neither says (the row is gone).
CREATE OR REPLACE FUNCTION sync_hung_notes(p_ws uuid, p_table text, p_key text) RETURNS uuid[] AS $$
DECLARE a uuid := sync_uuid_or_null(substr(p_key, 1, 36)); b uuid := sync_uuid_or_null(substr(p_key, 38, 36)); r uuid[];
BEGIN
  CASE sync_row_table(p_table)
    WHEN 'node_attributes', 'node_positions', 'note_anchor_places', 'block_link_bindings' THEN r := ARRAY[a];
    WHEN 'node_tags', 'node_edges' THEN r := ARRAY[a, b];
    WHEN 'actor_module_settings' THEN r := ARRAY[b];
    WHEN 'note_pointers' THEN SELECT ARRAY[p.parent_id, p.target_id] INTO r FROM note_pointers p WHERE p.id = a;
    WHEN 'block_node_tags' THEN SELECT ARRAY[n.note_id, b] INTO r FROM block_nodes n WHERE n.id = a;
    WHEN 'block_nodes' THEN SELECT ARRAY[n.note_id] INTO r FROM block_nodes n WHERE n.id = a;
    WHEN 'block_anchors' THEN SELECT ARRAY[x.note_id] INTO r FROM block_anchors x WHERE x.workspace_id = p_ws AND x.anchor_id = p_key;
    WHEN 'function_refs' THEN
      SELECT ARRAY[COALESCE(f.holder_node_id, (SELECT n.note_id FROM block_nodes n WHERE n.id = f.holder_block_id))] INTO r FROM function_refs f WHERE f.id = a;
    WHEN 'ai_edit_suggestions' THEN SELECT ARRAY[x.node_id] INTO r FROM ai_edit_suggestions x WHERE x.id = a;
    WHEN 'ai_edit_suggestion_items' THEN
      SELECT ARRAY[x.node_id] INTO r FROM ai_edit_suggestion_items i JOIN ai_edit_suggestions x ON x.id = i.suggestion_id WHERE i.id = a;
    WHEN 'review_states' THEN
      SELECT ARRAY[COALESCE(x.node_id, (SELECT n.note_id FROM block_nodes n WHERE n.id = x.block_id))] INTO r FROM review_states x WHERE x.id = a;
    ELSE r := NULL;
  END CASE;
  RETURN r;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION sync_row_life(p_ws uuid, p_table text, p_key text) RETURNS int AS $$
  SELECT COALESCE(max(2 * x.gen - CASE WHEN x.deleted THEN 0 ELSE 1 END), 0)::int FROM (
    SELECT gen, deleted FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND gen IS NOT NULL
    UNION ALL SELECT gen, deleted FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND gen IS NOT NULL) x;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION sync_note_gen(p_ws uuid, p_note uuid) RETURNS int AS $$
  SELECT GREATEST(1, (sync_row_life(p_ws, 'content_nodes', p_note::text) + 1) / 2);
$$ LANGUAGE sql STABLE;

-- the conversion (before the trigger: a merge-free statement writes no setting, but the rules below read the columns this fills)
-- 1. the life events of rows of their own
UPDATE sync_stamps SET gen = CASE WHEN NOT deleted AND meta ? 'seen' THEN 2 ELSE 1 END,
       meta = CASE WHEN NOT deleted AND meta ? 'seen' THEN NULLIF(meta - 'seen', '{}'::jsonb) ELSE meta END
 WHERE field = '*' AND sync_hangs_on_notes(table_name) = 0;
UPDATE sync_stamp_heads SET gen = CASE WHEN NOT deleted AND meta ? 'seen' THEN 2 ELSE 1 END,
       meta = CASE WHEN NOT deleted AND meta ? 'seen' THEN NULLIF(meta - 'seen', '{}'::jsonb) ELSE meta END
 WHERE field = '*' AND sync_hangs_on_notes(table_name) = 0;
DELETE FROM sync_stamp_heads WHERE meta ? 'resent';
-- 2. each such row's generation, once per row (a temporary table, then one UPDATE per stamp table: no per-stamp lookup)
CREATE TEMP TABLE sync_262_row_gen AS
  SELECT workspace_id, table_name, row_key, GREATEST(1, (max(2 * gen - CASE WHEN deleted THEN 0 ELSE 1 END) + 1) / 2)::int AS gen
    FROM (SELECT workspace_id, table_name, row_key, gen, deleted FROM sync_stamps WHERE field = '*' AND gen IS NOT NULL
          UNION ALL SELECT workspace_id, table_name, row_key, gen, deleted FROM sync_stamp_heads WHERE field = '*' AND gen IS NOT NULL) e
   GROUP BY 1, 2, 3;
CREATE INDEX ON sync_262_row_gen (workspace_id, table_name, row_key);
-- 3. the notes each hanging row hangs on, once per row
CREATE TEMP TABLE sync_262_hung AS
  SELECT k.workspace_id, k.table_name, k.row_key, sync_hung_notes(k.workspace_id, k.table_name, k.row_key) AS notes
    FROM (SELECT DISTINCT workspace_id, table_name, row_key FROM sync_stamps WHERE sync_hangs_on_notes(table_name) > 0) k;
CREATE TEMP TABLE sync_262_hung_gen AS
  SELECT h.workspace_id, h.table_name, h.row_key,
         COALESCE(n1.gen, 1) AS gen, CASE WHEN sync_hangs_on_notes(h.table_name) = 2 THEN COALESCE(n2.gen, 1) END AS gen_other
    FROM sync_262_hung h
    LEFT JOIN sync_262_row_gen n1 ON n1.workspace_id = h.workspace_id AND n1.table_name = 'content_nodes' AND n1.row_key = (h.notes)[1]::text
    LEFT JOIN sync_262_row_gen n2 ON n2.workspace_id = h.workspace_id AND n2.table_name = 'content_nodes' AND n2.row_key = (h.notes)[2]::text;
CREATE INDEX ON sync_262_hung_gen (workspace_id, table_name, row_key);
UPDATE sync_stamps s SET gen = g.gen, gen_other = g.gen_other FROM sync_262_hung_gen g
 WHERE s.workspace_id = g.workspace_id AND s.table_name = g.table_name AND s.row_key = g.row_key;
UPDATE sync_stamp_heads s SET gen = g.gen, gen_other = g.gen_other FROM sync_262_hung_gen g
 WHERE s.workspace_id = g.workspace_id AND s.table_name = g.table_name AND s.row_key = g.row_key;
-- 4. every other stamp of a row of its own, the keys of its JSON columns included (`content_nodes.tag_schema` is a unit of the content_nodes row of the same key):
--    the row's generation; whatever is left (a row whose `*` is not here, a hanging head without a stamp row): 1
UPDATE sync_stamps s SET gen = r.gen FROM sync_262_row_gen r
 WHERE s.gen IS NULL AND s.workspace_id = r.workspace_id AND r.table_name = sync_row_table(s.table_name) AND s.row_key = r.row_key;
UPDATE sync_stamp_heads s SET gen = r.gen FROM sync_262_row_gen r
 WHERE s.gen IS NULL AND s.workspace_id = r.workspace_id AND r.table_name = sync_row_table(s.table_name) AND s.row_key = r.row_key;
UPDATE sync_stamps SET gen = 1 WHERE gen IS NULL;
UPDATE sync_stamp_heads SET gen = 1 WHERE gen IS NULL;
UPDATE sync_stamp_heads SET gen_other = 1 WHERE gen_other IS NULL AND sync_hangs_on_notes(table_name) = 2;
UPDATE sync_stamps SET gen_other = 1 WHERE gen_other IS NULL AND sync_hangs_on_notes(table_name) = 2;
DROP TABLE sync_262_hung_gen, sync_262_hung, sync_262_row_gen;

ALTER TABLE sync_stamps ALTER COLUMN gen SET NOT NULL;
ALTER TABLE sync_stamp_heads ALTER COLUMN gen SET NOT NULL;
ALTER TABLE sync_stamps DROP CONSTRAINT IF EXISTS sync_stamps_gen_positive;
ALTER TABLE sync_stamps ADD CONSTRAINT sync_stamps_gen_positive CHECK (gen >= 1 AND (gen_other IS NULL OR gen_other >= 1));
ALTER TABLE sync_stamp_heads DROP CONSTRAINT IF EXISTS sync_stamp_heads_gen_positive;
ALTER TABLE sync_stamp_heads ADD CONSTRAINT sync_stamp_heads_gen_positive CHECK (gen >= 1 AND (gen_other IS NULL OR gen_other >= 1));

-- The generation a write of this node to (table, row, field) is made in (the rules in the header), and the second note's for a row that hangs on two. One place:
-- the trigger below fills the columns with it, and sync_stamp_put_over reads it to know which heads its write replaces (only those of its own generation).
CREATE OR REPLACE FUNCTION sync_write_gen(p_ws uuid, p_table text, p_key text, p_field text, p_deleted boolean, OUT gen int, OUT gen_other int) AS $$
DECLARE
  k int := sync_hangs_on_notes(p_table);
  notes uuid[];
  life int;
BEGIN
  IF k > 0 THEN
    notes := sync_hung_notes(p_ws, p_table, p_key);
    IF notes IS NOT NULL AND notes[1] IS NOT NULL THEN
      gen := sync_note_gen(p_ws, notes[1]);
      gen_other := CASE WHEN k = 2 THEN sync_note_gen(p_ws, notes[2]) END;
      RETURN;
    END IF;
    -- the row is gone and its key does not name its note (its tombstone, written by the cascade): the generation of its `*`, which it was made in
    SELECT x.gen, x.gen_other INTO gen, gen_other FROM sync_stamps x WHERE x.workspace_id = p_ws AND x.table_name = sync_row_table(p_table) AND x.row_key = p_key AND x.field = '*';
    gen := COALESCE(gen, 1);
    gen_other := CASE WHEN k = 2 THEN COALESCE(gen_other, 1) END;
    RETURN;
  END IF;
  life := sync_row_life(p_ws, sync_row_table(p_table), p_key); -- a key of a JSON column: its row's life (its field is never '*')
  IF p_field = '*' AND NOT p_deleted AND life % 2 = 0 THEN gen := life / 2 + 1; -- made: the next generation after a delete, or the first
  ELSE gen := GREATEST(1, (life + 1) / 2); END IF;                                -- anything else: the generation the row is in
  gen_other := NULL;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION sync_stamp_gen_fill() RETURNS trigger AS $$
DECLARE
  s jsonb;
  own boolean;
  w record;
BEGIN
  IF NEW.origin = 'genesis' THEN NEW.gen := COALESCE(NEW.gen, 1); RETURN NEW; END IF;
  s := NULLIF(current_setting(sync_stamp_setting(NEW.workspace_id), true), '')::jsonb;
  own := s IS NOT NULL AND NEW.origin = s->>'origin' AND NEW.seq = (s->>'seq')::bigint AND NOT sync_import_active(NEW.workspace_id);
  -- the same write stored again (a unit this transaction wrote twice, the count of parts filled at COMMIT): the generation it was given
  IF TG_OP = 'UPDATE' AND NEW.origin = OLD.origin AND NEW.seq = OLD.seq AND (own OR NEW.gen IS NULL) THEN
    NEW.gen := OLD.gen; NEW.gen_other := OLD.gen_other; RETURN NEW;
  END IF;
  IF NOT own AND NEW.gen IS NOT NULL THEN RETURN NEW; END IF; -- a merge, a snapshot: what the writer said
  w := sync_write_gen(NEW.workspace_id, NEW.table_name, NEW.row_key, NEW.field, NEW.deleted);
  NEW.gen := w.gen; NEW.gen_other := w.gen_other;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER sync_stamps_gen_fill BEFORE INSERT OR UPDATE ON sync_stamps FOR EACH ROW EXECUTE FUNCTION sync_stamp_gen_fill();
CREATE OR REPLACE TRIGGER sync_stamp_heads_gen_fill BEFORE INSERT OR UPDATE ON sync_stamp_heads FOR EACH ROW EXECUTE FUNCTION sync_stamp_gen_fill();

-- Migration 242's sync_stamp_put_over, less the creation's `meta.seen` and the re-send: a field that follows its row's creation has seen the creations of the
-- row's current generation only (the core's creationValues, store.ts). Everything else as it was.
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
            d.hlc_wall, d.hlc_counter, d.author, d.device, d.deleted, d.saw, d.meta, CASE WHEN p_field = '*' OR d.deleted THEN NULL ELSE p_old END, false, d.parts, d.gen, d.gen_other)
    ON CONFLICT DO NOTHING;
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

-- Migration 240's sync_stamp_put_beside, with the same reading of the creations a field follows. Everything else as it was.
CREATE OR REPLACE FUNCTION sync_stamp_put_beside(p_ws uuid, p_key text, p_field text, s jsonb, p_old text) RETURNS void AS $$
DECLARE d record; h record; v_saw jsonb := '{}'::jsonb; v_meta jsonb; v_gen int;
BEGIN
  IF sync_import_active(p_ws) THEN RETURN; END IF;
  SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = 'content_nodes' AND row_key = p_key AND field = p_field;
  IF FOUND THEN
    IF d.origin = s->>'origin' AND d.seq = (s->>'seq')::bigint THEN RETURN; END IF; -- this transaction wrote the unit already
    IF d.origin = 'genesis' THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash(sync_content_text(p_old)), 0);
    ELSE v_saw := sync_saw_merge(d.saw, jsonb_build_object(d.origin, d.seq)); END IF;
  ELSE
    v_gen := GREATEST(1, (sync_row_life(p_ws, 'content_nodes', p_key) + 1) / 2);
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
