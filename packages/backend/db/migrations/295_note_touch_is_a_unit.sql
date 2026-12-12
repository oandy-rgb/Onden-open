-- 295: a write that moves a note's `updated_at` without changing any other unit that counts leaves a stamp that travels (issue #2554; the owner's choice 乙,
-- 2026-12-09; issue #2020 found the gap). Until now such a write (a canvas saved with no title, services/canvasNodes.ts updateCanvas; a card moved on a note's board,
-- services/boardWrites.ts; a function reference changed on its tag, services/functionRefs.ts touchTag; a backup's restored note given its time back,
-- services/backupRestore.ts stampTimes; a statement that writes a unit's column with the value it had) moved the column on the node that wrote it and left no
-- stamp, so the node that took its other writes kept the time it had: two devices sorted "recently changed" differently.
--
-- THE UNIT (stamp trigger fields of content_nodes; spine/stampedMerge/dbUnits.ts UNIT_SOURCES):
--   touched  touched_at  the time such a write gave `updated_at`. It counts as an edit (sync_updated_at_wall is unchanged), and only the later of two touches is kept
--                        (dbUnits.ts `conflicts: { touched: "later-wins" }`): nobody has to judge which of two such times is right, and nothing waits on it.
--
-- WHO WRITES IT: nobody by name. content_nodes_written_touch (BEFORE UPDATE, every column, named to run after the other BEFORE triggers, which run in name order)
-- sets touched_at := the new `updated_at` when a statement moves `updated_at` and changes none of the units that count (the list below, the counting part of the
-- stamp trigger's fields; spine/stampedMerge/dbUnits.ts NOT_AN_EDIT_FIELDS says which do not count). So every writer, today's and tomorrow's, is routed by one rule at
-- the table, not per entry point. It stands aside while a snapshot or a merge is written (sync_import_active) and for the rule's own write of the column
-- (onden.updated_at_touch). A row made in the same transaction holds now() already, so a touch of it moves nothing and its creation carries the column.
-- One case moves the time by a microsecond: a statement that sets `updated_at` to exactly the value touched_at holds (only an explicit time can, as a backup restore
-- writing the same time twice) needs a change of touched_at for the stamp, so touched_at (and with it `updated_at`) is that time plus one microsecond.
--
-- WHAT THE NOTE'S `updated_at` IS (sync_touch_row_updated_at, redefined from migration 232, the newest body; no open PR redefines it): as before, the newest wall
-- time of the counting stamps; when the `touched` stamp is among the newest (its wall is that time), its value instead. On the node that writes, that is exactly the
-- value the statement wrote (as on main: µs, or the backup's time); on a node that takes the write, the same value from the carried unit.
--
-- WHAT A SINGLE SERVER SEES: the same `updated_at` after every write as before (one exception above, a microsecond), and one stamp more for each such write.
-- Existing rows: touched_at is NULL and nothing is rewritten; the column changes at a note's next touch.
-- The data shape changes (a unit is added): spine/syncDataShape.ts 34.
--
-- BUILT ON (sync/next in merge order; numbered 280 while the pull request was open, 295 when it was merged after 281–294): the three stamp triggers of
-- content_nodes are migration 292's (with `reserved`), one field more; sync_unit_fields is migration 293's, `touched` added to the note's fields (a delete's
-- `seen` names what it held of the unit, 275 sync_row_held). content_nodes_written_reserved (292, BEFORE UPDATE) sorts before content_nodes_written_touch, so the
-- role a write claims is set before the rule judges the write.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DROP TRIGGER content_nodes_written_touch ON content_nodes; DROP FUNCTION
-- content_nodes_written_touch(); run migration 292's three stamp triggers of content_nodes, migration 293's sync_unit_fields and migration 232's
-- sync_touch_row_updated_at again; DELETE FROM sync_stamps
-- WHERE table_name = 'content_nodes' AND field = 'touched' (and the same in sync_stamp_heads); ALTER TABLE content_nodes DROP COLUMN touched_at.
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database: none needed (it changes no row: a column added empty, a trigger, the stamp triggers and two functions).

ALTER TABLE content_nodes ADD COLUMN IF NOT EXISTS touched_at timestamptz;

-- TG_ARGV[0]: the note's units that count, as sync_stamp_trigger names them (its fields without `sort` and `slug`); TG_ARGV[1]: its JSON column whose keys count.
CREATE OR REPLACE FUNCTION content_nodes_written_touch() RETURNS trigger AS $$
BEGIN
  IF OLD.updated_at IS NOT DISTINCT FROM NEW.updated_at OR OLD.touched_at IS DISTINCT FROM NEW.touched_at
     OR sync_import_active(NEW.workspace_id) OR current_setting('onden.updated_at_touch', true) = 'on' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM sync_units_changed('content_nodes', OLD, NEW, TG_ARGV[0], TG_ARGV[1])) THEN RETURN NEW; END IF; -- its stamp sets the time
  NEW.touched_at := CASE WHEN NEW.updated_at IS DISTINCT FROM OLD.touched_at THEN NEW.updated_at ELSE NEW.updated_at + interval '1 microsecond' END;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER content_nodes_written_touch BEFORE UPDATE ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION content_nodes_written_touch('title=title,body=markdown,parent=parent_id,hidden=hidden,space=written_space_id,deleted=deleted_at,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'content_nodes.tag_schema=tag_schema=key:');

-- The unit `touched` in the stamp triggers of content_nodes: migration 292's three triggers with one field more.
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_insert AFTER INSERT ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_update AFTER UPDATE ON content_nodes FOR EACH ROW
  WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.markdown IS DISTINCT FROM NEW.markdown
     OR OLD.parent_id IS DISTINCT FROM NEW.parent_id OR OLD.order_key IS DISTINCT FROM NEW.order_key
     OR OLD.hidden IS DISTINCT FROM NEW.hidden OR OLD.space_id IS DISTINCT FROM NEW.space_id
     OR OLD.written_space_id IS DISTINCT FROM NEW.written_space_id
     OR (OLD.deleted_at IS NULL) IS DISTINCT FROM (NEW.deleted_at IS NULL)
     OR OLD.written_slug IS DISTINCT FROM NEW.written_slug
     OR OLD.tag_color IS DISTINCT FROM NEW.tag_color OR OLD.node_type IS DISTINCT FROM NEW.node_type
     OR OLD.presentation IS DISTINCT FROM NEW.presentation
     OR OLD.written_reserved_key IS DISTINCT FROM NEW.written_reserved_key OR OLD.touched_at IS DISTINCT FROM NEW.touched_at)
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_delete AFTER DELETE ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key,touched=touched_at',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');

-- Migration 232's function, with a note's `touched`: when its stamp is among the newest counting ones, the note's time is the value it carries.
CREATE OR REPLACE FUNCTION sync_touch_row_updated_at(p_ws uuid, p_table text, p_key text, p_else timestamptz DEFAULT NULL) RETURNS void AS $$
DECLARE v_wall bigint := sync_updated_at_wall(p_ws, p_table, p_key); v_at timestamptz; v_touched timestamptz;
BEGIN
  v_at := CASE WHEN v_wall IS NOT NULL AND v_wall > 0 THEN to_timestamp(v_wall / 1000.0) ELSE p_else END;
  IF p_table = 'content_nodes' AND v_wall IS NOT NULL AND v_wall > 0 THEN
    SELECT n.touched_at INTO v_touched FROM content_nodes n
     WHERE n.id = p_key::uuid AND n.workspace_id = p_ws
       AND EXISTS (SELECT 1 FROM sync_stamps st WHERE st.workspace_id = p_ws AND st.table_name = 'content_nodes' AND st.row_key = p_key AND st.field = 'touched'
                      AND st.hlc_wall = v_wall AND st.origin <> 'genesis' AND COALESCE(st.meta->>'quiet', '') <> 'true');
    IF v_touched IS NOT NULL THEN v_at := v_touched; END IF;
  END IF;
  IF v_at IS NULL THEN RETURN; END IF;
  -- this write of the column is the rule's own: the triggers that read a write of it stand aside (else a row with no counting stamp would be put back and forth for ever)
  PERFORM set_config('onden.updated_at_touch', 'on', true);
  IF p_table IN ('content_nodes', 'function_refs', 'block_nodes') THEN
    EXECUTE format('UPDATE %I SET updated_at = $3 WHERE id = $2::uuid AND workspace_id = $1 AND updated_at IS DISTINCT FROM $3', p_table) USING p_ws, p_key, v_at;
  ELSIF p_table = 'node_attributes' THEN
    UPDATE node_attributes SET updated_at = v_at WHERE node_id = split_part(p_key, '/', 1)::uuid AND key = substr(p_key, 38) AND workspace_id = p_ws AND updated_at IS DISTINCT FROM v_at;
  ELSIF p_table = 'node_positions' THEN
    UPDATE node_positions SET updated_at = v_at WHERE node_id = split_part(p_key, '/', 1)::uuid AND surface = substr(p_key, 38) AND workspace_id = p_ws AND updated_at IS DISTINCT FROM v_at;
  ELSIF p_table = 'actor_module_settings' THEN -- "<actor id>/<tag id>"; the workspace is the tag's
    UPDATE actor_module_settings SET updated_at = v_at WHERE tag_id = right(p_key, 36)::uuid AND actor_id = left(p_key, length(p_key) - 37) AND updated_at IS DISTINCT FROM v_at;
  END IF;
  PERFORM set_config('onden.updated_at_touch', '', true);
END;
$$ LANGUAGE plpgsql;

-- The unit `touched` among the fields that follow a note's creation (293 sync_unit_fields, word for word but for 'touched'): a delete's `seen` names what it held
-- of each unit (275 sync_row_held). Kept equal to dbUnits.ts UNIT_SOURCES `fields` (stampedDeleteSeen.integration.test.ts).
CREATE OR REPLACE FUNCTION sync_unit_fields(p_label text) RETURNS text[] AS $$
  SELECT CASE p_label
    WHEN 'workspaces' THEN ARRAY['time_zone', 'day_start', 'home']
    WHEN 'actors' THEN ARRAY['name', 'write']
    WHEN 'spaces' THEN ARRAY['name', 'kind', 'owner', 'deleted', 'sealing']
    WHEN 'space_members' THEN ARRAY['permission']
    WHEN 'content_nodes' THEN ARRAY['title', 'body', 'parent', 'sort', 'hidden', 'space', 'deleted', 'slug', 'color', 'type', 'presentation', 'reserved', 'touched']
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
