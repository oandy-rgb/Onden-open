-- 275: what a permanent delete had seen is stored per field, the form the merge core keeps (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md
-- §2.6, §2.11 `purge`; §7 batch 4, its fourth part; spine/stampedMerge/life.ts `DeleteHeld`).
--
-- WHAT CHANGES
--   sync_unit_fields(label)               new: the fields of a carried row label that follow its creation (spine/stampedMerge/dbUnits.ts UNIT_SOURCES `fields`;
--                                          stampedDeleteSeen.integration.test.ts compares the two). A field without a write of its own in a generation shows its
--                                          creation's value, so a delete that held the creation held that value of each of these fields.
--   sync_row_held(ws, table, key, gen, gen_other, with_star)  new: what this node holds of one generation of a row, per unit: unit name (the field; a key of a JSON
--                                          column `<label>:<field>`, as dbUnits.ts unitName names it) → per origin the largest number among that unit's writes of the
--                                          generation and what they had seen, the creations of the generation counted in every field of sync_unit_fields (the `saw`
--                                          a write made on top of that unit would carry: unit.ts sawOf). `with_star`: the row's `*` is a unit too (a row that hangs on a
--                                          note is a set of units of that note, store.ts isChildField: its `*` is one of them).
--   sync_row_seen(ws, table, key)         the `meta` of a delete: `{"seen": {<unit>: {<origin>: n}}}` over the generation the row is in (was migration 240's: one
--                                          number per origin for the whole row, a note's widened by this node's progress, and `heads`; migration 270 added what the
--                                          row's stamps and heads had SEEN to that number: sync_row_held keeps it, per unit, as the `saw` of each write). One number per origin for the
--                                          whole row said more than was held (issue #2212: a later write of an origin held, an earlier one of another field not), so
--                                          a write could be missing from the rescue list; per unit it says exactly what was held, with the gaps §2.6 asks for.
--                                          A NOTE's delete also names the rows that hang on it, as units `child:<label>:<row>:<unit>` (§2.11 `Unit`; dbRows.ts
--                                          childFieldPrefix). The cascade takes those rows (and their stamps, migration 273 case 2) before this runs, so the purge
--                                          reads them first and hands them over in the transaction-local setting `onden.held_hanging` (dbRows.ts
--                                          holdWhatHangsOnOwnPurge): note id → its children's units. Migration 240's progress (sync_origins.have) is no longer read:
--                                          it covered the hanging rows by origin, and so ended what the node held as well as writes of a hanging row it did NOT hold
--                                          whenever a later write of the same origin had arrived (the reverse: the deleter's own clean-up kept, as rescue, rows it
--                                          held whose origin's progress waited behind a write withheld from its scope).
--   existing tombstones                   every `*` tombstone whose `meta.seen` is in the old form (one number per origin) gets the per-unit form: that number for
--                                          each field of sync_unit_fields and each unit its `heads` named; `heads` is dropped. Only this node's own writes are held
--                                          anywhere (migration 260 refuses a database that holds another device's), so every write such a delete could end is one
--                                          this node held when it deleted and has dropped since: none of them is left to judge, and nothing kept changes.
--   sync_progress_seen(ws, s)             no longer read (migration 240's). It stays defined: running an earlier migration again (test/helpers/rerunMigration.ts)
--                                          defines 240's and 270's sync_row_seen before this one's, and both bodies name it.
--
-- WHAT IT DOES NOT CHANGE: no product row; no stamp but the tombstones above (their `meta` only); the triggers that call sync_row_seen (sync_stamp_row_deleted,
-- the attribute trigger) are as they were. A genesis value of a field kept on its stamp row (sync_stamps, origin `genesis`) is not named: its text is in the row
-- that is gone by now, and migration 240 did not name it either (a genesis head, whose hash is stored, is). The data shape becomes 24 (spine/syncDataShape.ts):
-- the door refuses a delete's `seen` in the old form (stampedImport.ts deleteSeenProblem).
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on): how many tombstones the conversion rewrites, and
-- of which tables (stampedDeleteSeen.integration.test.ts runs the first on a server of this shape and compares it with what the migration converts).
-- preview:begin
-- BEGIN READ ONLY;
-- SELECT count(*) AS tombstones_to_convert FROM (SELECT meta FROM sync_stamps WHERE field = '*' AND deleted AND jsonb_typeof(meta -> 'seen') = 'object'
--   UNION ALL SELECT meta FROM sync_stamp_heads WHERE field = '*' AND deleted AND jsonb_typeof(meta -> 'seen') = 'object') x
--  WHERE EXISTS (SELECT 1 FROM jsonb_each(x.meta -> 'seen') e WHERE jsonb_typeof(e.value) = 'number');
-- SELECT table_name, count(*) AS tombstones FROM sync_stamps WHERE field = '*' AND deleted GROUP BY 1 ORDER BY 2 DESC;
-- ROLLBACK;
-- preview:end
--
-- Rolling back in place (the sync layer is the only reader): in one transaction,
--   1. run migration 270's sync_row_seen again (its sync_progress_seen is still there);
--   2. UPDATE sync_stamps / sync_stamp_heads SET meta = meta || jsonb_build_object('seen', <per origin the largest number over every unit of meta->'seen'>)
--      WHERE field = '*' AND deleted, for the tombstones whose `seen` is in the per-unit form (the old form says no less than it, so nothing held is lost);
--   3. DROP FUNCTION sync_row_held(uuid, text, text, int, int, boolean); DROP FUNCTION sync_unit_fields(text);
--   4. DELETE FROM schema_migrations WHERE version = '275_delete_seen_per_field';
-- A data shape of 23 must come back with it (a node of 24 refuses the old form, and a node of 23 reads the new one as no `seen`).

CREATE OR REPLACE FUNCTION sync_unit_fields(p_label text) RETURNS text[] AS $$
  SELECT CASE p_label
    WHEN 'workspaces' THEN ARRAY['time_zone', 'day_start']
    WHEN 'actors' THEN ARRAY['name', 'write']
    WHEN 'spaces' THEN ARRAY['name', 'kind', 'owner', 'deleted', 'sealing']
    WHEN 'space_members' THEN ARRAY['permission']
    WHEN 'content_nodes' THEN ARRAY['title', 'body', 'parent', 'sort', 'hidden', 'space', 'deleted', 'slug', 'color', 'type', 'presentation']
    WHEN 'node_attributes' THEN ARRAY['value', 'type', 'inheritable']
    WHEN 'node_edges' THEN ARRAY['status']
    WHEN 'note_pointers' THEN ARRAY['sort', 'prefix']
    WHEN 'node_positions' THEN ARRAY['position', 'look', 'sub_canvas']
    WHEN 'note_anchor_places' THEN ARRAY['places']
    WHEN 'block_anchors' THEN ARRAY['note']
    WHEN 'block_nodes' THEN ARRAY['note', 'anchor', 'ref', 'task', 'detached']
    WHEN 'function_refs' THEN ARRAY['function', 'instance', 'holder', 'space']
    WHEN 'rss_subscriptions' THEN ARRAY['title', 'url', 'space', 'interval', 'auto_tag', 'embed', 'dismiss', 'default_tags', 'default_parent', 'fulltext', 'voice', 'display']
    WHEN 'rss_mutes' THEN ARRAY['keyword', 'source', 'expires']
    WHEN 'rss_seen' THEN ARRAY['seen']
    WHEN 'external_calendars' THEN ARRAY['name', 'color', 'enabled']
    WHEN 'actor_module_settings' THEN ARRAY['settings']
    WHEN 'ai_edit_suggestion_items' THEN ARRAY['decision', 'accepted']
    WHEN 'actor_prefs' THEN ARRAY['value']
    WHEN 'review_states' THEN ARRAY['progress']
    WHEN 'focus_sessions' THEN ARRAY['session']
    WHEN 'block_link_bindings' THEN ARRAY['anchor']
    WHEN 'stickers' THEN ARRAY['name', 'set', 'fav', 'deleted']
    ELSE ARRAY[]::text[] END;
$$ LANGUAGE sql IMMUTABLE;

-- What this node holds of generation (gen, gen_other) of a row, per unit (the header). The writes are the unit's stamp row and heads of that generation; a genesis
-- head is named by its hash (unit.ts genesisName), a genesis `*` by the hash of `{}`; a genesis value on a field's stamp row is not named (the header).
CREATE OR REPLACE FUNCTION sync_row_held(p_ws uuid, p_table text, p_key text, p_gen int, p_gen_other int, p_with_star boolean) RETURNS jsonb AS $$
  WITH labels AS (SELECT l FROM unnest(sync_carried_labels()) l WHERE sync_row_table(l) = p_table UNION SELECT p_table),
  w AS (
    SELECT table_name, field, origin, seq, saw, deleted, NULL::text AS content_hash FROM sync_stamps
     WHERE workspace_id = p_ws AND table_name IN (SELECT l FROM labels) AND row_key = p_key AND field <> '*dismissed'
       AND gen = p_gen AND (p_gen_other IS NULL OR gen_other IS NOT DISTINCT FROM p_gen_other)
    UNION ALL
    SELECT table_name, field, origin, seq, saw, deleted, content_hash FROM sync_stamp_heads
     WHERE workspace_id = p_ws AND table_name IN (SELECT l FROM labels) AND row_key = p_key AND field <> '*dismissed'
       AND gen = p_gen AND (p_gen_other IS NULL OR gen_other IS NOT DISTINCT FROM p_gen_other)),
  named AS (
    SELECT CASE WHEN table_name = p_table THEN field ELSE table_name || ':' || field END AS unit, origin, seq, saw, deleted, field = '*' AND table_name = p_table AS star,
           CASE WHEN origin <> 'genesis' THEN origin
                WHEN content_hash IS NOT NULL AND content_hash <> '' THEN 'genesis:' || content_hash
                WHEN field = '*' THEN 'genesis:' || sync_genesis_hash('j:{}') END AS name
      FROM w),
  entries AS (
    -- each write of a unit, and what it had seen
    SELECT unit, name, CASE WHEN origin = 'genesis' THEN 0 ELSE seq END AS n FROM named WHERE name IS NOT NULL AND (p_with_star OR NOT star)
    UNION ALL
    SELECT x.unit, e.key, e.value::text::bigint FROM named x, jsonb_each(x.saw) e WHERE (p_with_star OR NOT x.star) AND jsonb_typeof(e.value) = 'number'
    UNION ALL
    -- a creation of the generation gives every field that follows it its value (store.ts creationValues: its stamp, an empty saw)
    SELECT f, c.name, c.seq FROM named c, unnest(sync_unit_fields(sync_row_table(p_table))) f WHERE c.star AND NOT c.deleted AND c.origin <> 'genesis'),
  per AS (SELECT unit, name, max(n) AS n FROM entries GROUP BY unit, name)
  SELECT COALESCE(jsonb_object_agg(unit, saw), '{}'::jsonb) FROM (SELECT unit, jsonb_object_agg(name, n) AS saw FROM per GROUP BY unit) y;
$$ LANGUAGE sql STABLE;

-- A delete's `meta`: what this node holds of the generation it ends, per unit, and for a note the units of the rows that hang on it as the purge handed them over.
CREATE OR REPLACE FUNCTION sync_row_seen(p_ws uuid, p_table text, p_key text) RETURNS jsonb AS $$
  SELECT jsonb_build_object('seen', sync_row_held(p_ws, p_table, p_key, g.gen, g.gen_other, false)
    || CASE WHEN p_table = 'content_nodes'
            THEN COALESCE(NULLIF(current_setting('onden.held_hanging', true), '')::jsonb -> p_key, '{}'::jsonb) ELSE '{}'::jsonb END)
    FROM sync_write_gen(p_ws, p_table, p_key, '*', true) g;
$$ LANGUAGE sql STABLE;

-- the tombstones in the old form (the header)
UPDATE sync_stamps s SET meta = (s.meta - 'heads') || jsonb_build_object('seen', (
    SELECT COALESCE(jsonb_object_agg(f, s.meta -> 'seen'), '{}'::jsonb) FROM (
      SELECT unnest(sync_unit_fields(sync_row_table(s.table_name))) AS f
      UNION SELECT k FROM jsonb_object_keys(COALESCE(s.meta -> 'heads', '{}'::jsonb)) k WHERE k NOT IN ('*', '*dismissed')) fs))
 WHERE s.field = '*' AND s.deleted AND jsonb_typeof(s.meta -> 'seen') = 'object'
   AND EXISTS (SELECT 1 FROM jsonb_each(s.meta -> 'seen') e WHERE jsonb_typeof(e.value) = 'number');
UPDATE sync_stamp_heads s SET meta = (s.meta - 'heads') || jsonb_build_object('seen', (
    SELECT COALESCE(jsonb_object_agg(f, s.meta -> 'seen'), '{}'::jsonb) FROM (
      SELECT unnest(sync_unit_fields(sync_row_table(s.table_name))) AS f
      UNION SELECT k FROM jsonb_object_keys(COALESCE(s.meta -> 'heads', '{}'::jsonb)) k WHERE k NOT IN ('*', '*dismissed')) fs))
 WHERE s.field = '*' AND s.deleted AND jsonb_typeof(s.meta -> 'seen') = 'object'
   AND EXISTS (SELECT 1 FROM jsonb_each(s.meta -> 'seen') e WHERE jsonb_typeof(e.value) = 'number');
