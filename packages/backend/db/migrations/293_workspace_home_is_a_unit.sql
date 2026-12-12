-- 293: the workspace's home note is a unit that travels (A57 of docs/research/sync-stage1-remaining-2026-12-09.md; the guard is
-- test/carriedColumns.integration.test.ts, which reads every write of a carried column from the code). Until now a later write of it had no stamp of its own,
-- so no change bundle carried it and it never reached the person's other device: a home note chosen on the desktop stayed the desktop's.
--
-- THE UNIT (spine/stampedMerge/dbUnits.ts UNIT_SOURCES): workspaces.home = home_node_id (services/workspaceSettings.ts setHomeNode). Two devices that each
-- choose a home before they exchange keep two heads, as for the time zone; two that choose the SAME note are not in conflict.
--
-- NOT UNITS, by the same guard: workspaces.owner_actor_id stays each node's own (PER_NODE, with its guard). content_nodes.reserved_key is not this batch's:
-- migration 292 made the claim a unit (written_reserved_key) and the role shown derived from the claims, as for slugs.
--
-- WHAT CHANGES
--   1. the stamp triggers of workspaces watch home_node_id;
--   2. workspaces_home_node_id_fkey (ON DELETE SET NULL) is dropped, as migration 265 dropped the seven of the tables that travel: a home note deleted for good
--      on one device while the other chose it would otherwise hold two values under one stamp, or refuse the other's write. The column keeps the id its writer
--      wrote; a reader takes a note that is not here as no home (services/syncProjection.ts workspaceColumnsSql; the site's home, siteHome.ts, already looks the
--      id up among the site's pages).
--   3. sync_unit_fields('workspaces') names `home` (a field with no stamp of its own follows the row's creation, and a delete says what it held of it).
--
-- WHAT A SINGLE SERVER SEES: one stamp more for each change of the home note (a field with no stamp of its own follows its row's creation, so nothing is
-- written for the rows that exist: no row, no stamp, no event). A home note deleted for good is no longer emptied in the column: it reads as none.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run migration 199's two workspaces stamp triggers and 292's
-- sync_unit_fields again; empty the dangling homes (UPDATE workspaces w SET home_node_id = NULL WHERE home_node_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes n WHERE
-- n.id = w.home_node_id)) and ADD the key as schema.sql had it; DELETE FROM sync_stamps WHERE table_name = 'workspaces' AND field = 'home' (and the same in
-- sync_stamp_heads) removes the stamps.
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database (SELECT only; expected: 0 homes naming a note that is not here, the key held that):
--   SELECT count(*) FROM workspaces w WHERE w.home_node_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes n WHERE n.id = w.home_node_id);

-- 1. the stamp triggers
CREATE OR REPLACE TRIGGER workspaces_sync_stamp_insert AFTER INSERT ON workspaces FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('workspaces', 'id', 'id', 'time_zone=time_zone,day_start=day_start_hour,home=home_node_id', '', '', '');
CREATE OR REPLACE TRIGGER workspaces_sync_stamp_update AFTER UPDATE OF time_zone, day_start_hour, home_node_id ON workspaces FOR EACH ROW
  WHEN (OLD.time_zone IS DISTINCT FROM NEW.time_zone OR OLD.day_start_hour IS DISTINCT FROM NEW.day_start_hour OR OLD.home_node_id IS DISTINCT FROM NEW.home_node_id)
  EXECUTE FUNCTION sync_stamp_trigger('workspaces', 'id', 'id', 'time_zone=time_zone,day_start=day_start_hour,home=home_node_id', '', '', '');

-- 2. the home note's foreign key
ALTER TABLE workspaces DROP CONSTRAINT IF EXISTS workspaces_home_node_id_fkey;

-- 3. the unit `home` among the fields that follow a workspace's creation (292 sync_unit_fields, word for word but for 'home'): a delete's `seen` names what it
-- held of each unit (275 sync_row_held). Kept equal to dbUnits.ts UNIT_SOURCES `fields` (stampedDeleteSeen.integration.test.ts).
CREATE OR REPLACE FUNCTION sync_unit_fields(p_label text) RETURNS text[] AS $$
  SELECT CASE p_label
    WHEN 'workspaces' THEN ARRAY['time_zone', 'day_start', 'home']
    WHEN 'actors' THEN ARRAY['name', 'write']
    WHEN 'spaces' THEN ARRAY['name', 'kind', 'owner', 'deleted', 'sealing']
    WHEN 'space_members' THEN ARRAY['permission']
    WHEN 'content_nodes' THEN ARRAY['title', 'body', 'parent', 'sort', 'hidden', 'space', 'deleted', 'slug', 'color', 'type', 'presentation', 'reserved']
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
