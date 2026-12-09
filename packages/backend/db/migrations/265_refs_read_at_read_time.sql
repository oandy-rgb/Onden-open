-- 265: a column that names another row keeps the id its writer wrote; whether that row is here is read when the column is read
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.4, §7 batch 5; the owner's Q4, 甲; exchange property XS5 / XS7,
-- docs/architecture/proposals/sync-exchange-properties-2026-12-01.md).
--
-- WHY. Seven columns of the synced tables name another row with a foreign key that empties them when that row is deleted (ON DELETE SET NULL):
--   content_nodes.parent_id, block_nodes.task_id, block_nodes.detached_note_id, focus_sessions.task_id, rss_subscriptions.auto_tag_id,
--   rss_subscriptions.default_parent_id (the row they name: a note) and spaces.owner_actor_id (a person).
-- The emptying is no write: nobody stamps it, and a node that took the delete earlier or later than another held another value under one stamp. The
-- migrations 215, 224's neighbours, 243 kept the id beside the stamp (`kept_value`) and gave it back when the row was made again — on some nodes, by some
-- paths, and never for a note's parent (README 「接上傳輸前必須完成」). Without the foreign key there is nothing to keep: the column holds the id as written,
-- on every node, whatever arrived first, and a reader takes a row that is not here as none (a child note at the top, a task line without its task). A row
-- made again under the same id is read again at once: a day's note opened again gets back the notes another device made under it (Q4 甲). The
-- note's own tags, attributes and card places are of its old generation and do not come back (migration 262).
-- The other four ON DELETE SET NULL columns naming a note are on tables that do not travel (workspaces.home_node_id is no unit, publish_snapshots,
-- rss_staging, media_uploads): they keep their foreign keys.
--
-- WHAT THIS CHANGES
--   1. sync_keep_emptied_id (215, 236, 243) and its five triggers, sync_restore_kept_ids (243) and its two triggers, sync_kept_ref, sync_kept_ref_put and
--      their index go: nothing empties these columns any more, and nothing keeps or gives back an id.
--   2. the ids kept beside a stamp go back into the columns of the rows that are here with the column empty (no stamp is written: the stamp triggers stand
--      aside for that statement, as sync_restore_kept_ids did), and every kept id of these units goes (`kept_value -> 'refs'` on `*`, `kept_value` on the
--      unit's own stamp row). A value kept for a row that is not here (a paragraph row that went with its note) stays: it is that row's record.
--   3. the seven foreign keys are dropped (their indexes stay: the readers look the ids up).
--   4. content_nodes_at_top(parent) reads a parent that is not here as the top (it read only NULL and a tag): the triggers that place a note at the top and
--      stamp its space (215's neighbours, 218) treat a dangling parent as none, as every reader does.
--   5. content_nodes_children_follow, AFTER INSERT on content_nodes, a local write only: a note made here again under an id that notes still name gets them
--      back, and their subtree takes its space (content_nodes_check_space requires a note to be in its parent's space; a merge derives spaces itself,
--      spine/stampedMerge/dbRows.ts deriveNoteSpaces). space_id is no unit: nothing is stamped.
--   6. sync_stamp_may_keep_value (migration 264's) without its list of the units a foreign key emptied: each of them was a row of its own or went with its note,
--      so the list only repeated the rule; the answer is the same for every label and field, so no stamp the CHECK sync_stamps_kept_value_where let in is now
--      outside it. Migration 264's rule otherwise as it was: every unit of a row of its own, a row that goes with its note, never a key of a JSON column
--      (spine/stampedMerge/dbUnits.ts mayKeepValue, the same rule; stampedBundleSources.integration.test.ts compares them). Step 2 leaves a value kept for a
--      write of another generation than the row's (a rescue, migration 264) where it is.
--
-- WHAT A SINGLE SERVER SEES: nothing until a note is deleted for good. A permanent delete takes the whole subtree (services/nodeTrash.ts), so no child is
-- left naming it; a task deleted for good leaves its task line naming it, read as no task (services/blockTasks.ts reads through a join). Production holds
-- no kept id of a row that is here (1. finds none: a server that never took a bundle keeps one only for a paragraph row whose note went with it).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward), then make sure the next deploy runs this file again:
--   DELETE FROM schema_migrations WHERE version = '265_refs_read_at_read_time';
-- In place the foreign keys cannot come back while any column names a row that is not here (the ADD CONSTRAINT fails); empty those first:
--   UPDATE content_nodes c SET parent_id = NULL WHERE parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes p WHERE p.id = c.parent_id); (and
--   the same for the six others), then run 215's and 243's functions and triggers and 264's sync_stamp_may_keep_value again and ADD the seven constraints as schema.sql had them.
-- drill: no allowance needed. 1. writes only columns that were empty; no note title or body is touched.
--
-- Read-only preview for the production database (SELECT only; counts only; expected 0 and 0):
--   SELECT 'kept ids of rows that are here, given back' AS part, count(*) FROM sync_stamps s
--    WHERE (s.field = '*' AND s.kept_value ? 'refs') OR (s.kept_value ? 'text' AND (s.table_name, s.field) IN (('content_nodes', 'parent'), ('spaces', 'owner'),
--           ('block_nodes', 'task'), ('block_nodes', 'detached'), ('rss_subscriptions', 'auto_tag'), ('rss_subscriptions', 'default_parent'), ('focus_sessions', 'session')))
--   UNION ALL SELECT 'notes left naming a parent that is not here (none: the key held)', count(*) FROM content_nodes c
--    WHERE c.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes p WHERE p.id = c.parent_id);

-- 1. keeping and giving back ids
DROP TRIGGER IF EXISTS block_nodes_keep_emptied_id ON block_nodes;
DROP TRIGGER IF EXISTS content_nodes_keep_emptied_id ON content_nodes;
DROP TRIGGER IF EXISTS spaces_keep_emptied_id ON spaces;
DROP TRIGGER IF EXISTS rss_subscriptions_keep_emptied_id ON rss_subscriptions;
DROP TRIGGER IF EXISTS focus_sessions_keep_emptied_id ON focus_sessions;
DROP TRIGGER IF EXISTS content_nodes_restore_kept_ids ON content_nodes;
DROP TRIGGER IF EXISTS actors_restore_kept_ids ON actors;
DROP FUNCTION IF EXISTS sync_keep_emptied_id();
DROP FUNCTION IF EXISTS sync_restore_kept_ids();
DROP FUNCTION IF EXISTS sync_kept_ref_put(uuid, text, text, text, text);
DROP FUNCTION IF EXISTS sync_kept_ref(uuid, text, text, text, text, boolean, text);
DROP INDEX IF EXISTS sync_stamps_kept_idx;

-- 2. kept ids back into the columns. The stamp triggers stand aside for each workspace's writes (the merge's setting, as sync_restore_kept_ids set it:
-- only a node that took bundles holds a kept id of a row that is here, and it has a sync clock); then every kept id of these units goes.
DO $$
DECLARE u record; r record; v_id text;
BEGIN
  FOR u IN SELECT * FROM (VALUES
      ('content_nodes', 'parent', 'parent_id', false),
      ('spaces', 'owner', 'owner_actor_id', false),
      ('block_nodes', 'task', 'task_id', false),
      ('block_nodes', 'detached', 'detached_note_id', true),
      ('rss_subscriptions', 'auto_tag', 'auto_tag_id', false),
      ('rss_subscriptions', 'default_parent', 'default_parent_id', false),
      ('focus_sessions', 'session', 'task_id', true)) AS x(tbl, field, col, composite) LOOP
    FOR r IN SELECT s.workspace_id, s.row_key, s.field = '*' AS on_star,
                    CASE WHEN s.field = '*' THEN s.kept_value -> 'refs' ->> u.field ELSE s.kept_value ->> 'text' END AS t
               FROM sync_stamps s
              WHERE s.table_name = u.tbl AND NOT s.deleted
                AND ((s.field = '*' AND s.kept_value -> 'refs' ? u.field) OR (s.field = u.field AND s.kept_value ? 'text'))
                -- a write of another generation than the one the row is in keeps its value as that generation's rescue (migration 264): it is no emptied id of
                -- this row, and stays where it is. Rows that hang on notes keep no rescue (their stamps carry their note's generation): every one is looked at.
                AND (sync_hangs_on_notes(u.tbl) > 0 OR s.gen IS NULL OR s.gen = GREATEST(1, (sync_row_life(s.workspace_id, s.table_name, s.row_key) + 1) / 2)) LOOP
      v_id := CASE WHEN u.composite AND r.t IS NOT NULL THEN r.t::jsonb ->> u.col ELSE r.t END;
      IF v_id IS NOT NULL THEN
        PERFORM set_config('onden.stamp_import_' || replace(r.workspace_id::text, '-', '_'), 'merge', true);
        EXECUTE format('UPDATE %I SET %I = $1::uuid WHERE id::text = $2 AND workspace_id = $3 AND %I IS NULL', u.tbl, u.col, u.col) USING v_id, r.row_key, r.workspace_id;
        PERFORM set_config('onden.stamp_import_' || replace(r.workspace_id::text, '-', '_'), '', true);
      END IF;
      -- the unit's own stamp row of a row that is not here keeps its value: it is the record of that row (a paragraph row that went with its note)
      IF NOT r.on_star THEN
        EXECUTE format('UPDATE sync_stamps SET kept_value = NULL WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4
                          AND EXISTS (SELECT 1 FROM %I t WHERE t.id::text = $3 AND t.workspace_id = $1)', u.tbl) USING r.workspace_id, u.tbl, r.row_key, u.field;
      END IF;
    END LOOP;
  END LOOP;
  UPDATE sync_stamps SET kept_value = NULLIF(kept_value - 'refs', '{}'::jsonb) WHERE field = '*' AND kept_value ? 'refs';
END $$;

-- 3. the foreign keys
ALTER TABLE content_nodes DROP CONSTRAINT IF EXISTS content_nodes_parent_id_fkey;
ALTER TABLE block_nodes DROP CONSTRAINT IF EXISTS block_nodes_task_id_fkey;
ALTER TABLE block_nodes DROP CONSTRAINT IF EXISTS block_nodes_detached_note_id_fkey;
ALTER TABLE focus_sessions DROP CONSTRAINT IF EXISTS focus_sessions_task_id_fkey;
ALTER TABLE rss_subscriptions DROP CONSTRAINT IF EXISTS rss_subscriptions_auto_tag_fkey;
ALTER TABLE rss_subscriptions DROP CONSTRAINT IF EXISTS rss_subscriptions_default_parent_fkey;
ALTER TABLE spaces DROP CONSTRAINT IF EXISTS spaces_owner_actor_id_fkey;

-- 4. a parent that is not here is the top
CREATE OR REPLACE FUNCTION content_nodes_at_top(p_parent uuid) RETURNS boolean AS $$
  SELECT p_parent IS NULL OR NOT EXISTS (SELECT 1 FROM content_nodes p WHERE p.id = p_parent AND p.node_type <> 'class_tag');
$$ LANGUAGE sql STABLE;

-- 5. notes that name a note made here again follow its space
CREATE OR REPLACE FUNCTION content_nodes_children_follow() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NULL; END IF;
  WITH RECURSIVE sub(id) AS (
    SELECT c.id FROM content_nodes c WHERE c.parent_id = NEW.id AND c.node_type <> 'class_tag'
    UNION
    SELECT c.id FROM content_nodes c JOIN sub ON c.parent_id = sub.id WHERE c.node_type <> 'class_tag')
  UPDATE content_nodes SET space_id = NEW.space_id WHERE id IN (SELECT id FROM sub) AND space_id IS DISTINCT FROM NEW.space_id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER content_nodes_children_follow AFTER INSERT ON content_nodes FOR EACH ROW WHEN (NEW.node_type <> 'class_tag')
  EXECUTE FUNCTION content_nodes_children_follow();

-- 6. where a stamp may keep a value: migration 264's rule, without the emptied units (above)
CREATE OR REPLACE FUNCTION sync_stamp_may_keep_value(p_label text, p_field text) RETURNS boolean AS $$
  SELECT (sync_hangs_on_notes(p_label) = 0 AND sync_row_table(p_label) = p_label)
      OR p_label IN ('block_anchors', 'block_nodes', 'note_anchor_places');
$$ LANGUAGE sql IMMUTABLE;
