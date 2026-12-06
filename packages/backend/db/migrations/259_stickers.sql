-- 259: a person's stickers, one row per sticker, travelling between their devices by change bundle (proposal docs/architecture/proposals/stickers-2026-12-06.md
-- §1, §2; the owner's decisions of 2026-12-06 on its §8.2: each person has their own, a later rename or move wins without a conflict, deleting moves a sticker
-- to "recently deleted" and nothing empties that by itself).
--
-- THE TABLE. A sticker is a small piece of a handwriting page (content: @onden/markdown sticker.ts StickerContent), written once when it is saved and never
-- changed: to change one, a person places it, edits it and saves a new one. Its name, its set (a text column: there is no set table; an empty set is none),
-- whether it is a favourite and whether it is in "recently deleted" change. It belongs to one person (actor_id, ON DELETE CASCADE like actor_prefs):
-- nobody else reads or writes it (services/stickers.ts). No foreign key here is ON DELETE SET NULL (a guard reads the catalog: test/stickers.integration.test.ts),
-- so the permanent-delete redesign's batches 4 and 5 never have to touch this table.
--
-- THE UNITS (spine/stampedMerge/dbUnits.ts UNIT_SOURCES, the shared sync_stamp_trigger; no trigger function of its own, so the permanent-delete redesign's batch 3
-- gives this table its generations by changing the shared trigger):
--   *        the row; its creation carries content, source, origin, author, licence and created_at
--   name     name
--   set      set_name
--   fav      favourite
--   deleted  deleted_at (the state, 'true' / 'false'; the time follows the unit that won: dbRows.ts DERIVED_WITH)
-- Two devices that each write the same unit keep the later write and nothing else (`conflicts: "later-wins"`). A temporary session never writes a sticker
-- (services/stickers.ts refuses it); the triggers' WHEN keeps one of its rows from ever being stamped anyway, as for every personal table (migration 236).
--
-- WHAT A SINGLE SERVER SEES: a new empty table. No existing row is read or written.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DROP TABLE stickers (its triggers go with it); run migration 253's
-- sync_carried_labels() again; DELETE FROM sync_stamps WHERE table_name = 'stickers' (and the same in sync_stamp_heads).
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database: none needed (a new table; no row is written).

CREATE TABLE IF NOT EXISTS stickers (
  id           uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id     uuid NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  name         text NOT NULL DEFAULT '',
  set_name     text NOT NULL DEFAULT '',
  content      jsonb NOT NULL,
  source       text NOT NULL DEFAULT 'drawn',
  origin       jsonb,
  author       text NOT NULL DEFAULT '',
  licence      text NOT NULL DEFAULT '',
  favourite    boolean NOT NULL DEFAULT false,
  deleted_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stickers_content_object_chk CHECK (jsonb_typeof(content) = 'object')
);
CREATE INDEX IF NOT EXISTS stickers_actor_idx ON stickers (actor_id, deleted_at);

CREATE OR REPLACE TRIGGER stickers_sync_stamp_insert AFTER INSERT ON stickers FOR EACH ROW WHEN (NOT sync_actor_is_session(NEW.actor_id::text))
  EXECUTE FUNCTION sync_stamp_trigger('stickers', 'id', 'workspace_id', 'name=name,set=set_name,fav=favourite,deleted=deleted_at', '');
CREATE OR REPLACE TRIGGER stickers_sync_stamp_update AFTER UPDATE ON stickers FOR EACH ROW
  WHEN (NOT sync_actor_is_session(NEW.actor_id::text) AND (OLD.name IS DISTINCT FROM NEW.name OR OLD.set_name IS DISTINCT FROM NEW.set_name
     OR OLD.favourite IS DISTINCT FROM NEW.favourite OR (OLD.deleted_at IS NULL) IS DISTINCT FROM (NEW.deleted_at IS NULL)))
  EXECUTE FUNCTION sync_stamp_trigger('stickers', 'id', 'workspace_id', 'name=name,set=set_name,fav=favourite,deleted=deleted_at', '');
CREATE OR REPLACE TRIGGER stickers_sync_stamp_delete AFTER DELETE ON stickers FOR EACH ROW WHEN (NOT sync_actor_is_session(OLD.actor_id::text))
  EXECUTE FUNCTION sync_stamp_trigger('stickers', 'id', 'workspace_id', 'name=name,set=set_name,fav=favourite,deleted=deleted_at', '');

-- every statement that writes it tells listeners which rows (migration 257)
CREATE OR REPLACE TRIGGER stickers_rows_changed_insert AFTER INSERT ON stickers REFERENCING NEW TABLE AS onden_new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION onden_rows_changed('id');
CREATE OR REPLACE TRIGGER stickers_rows_changed_update AFTER UPDATE ON stickers REFERENCING OLD TABLE AS onden_old_rows NEW TABLE AS onden_new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION onden_rows_changed('id');
CREATE OR REPLACE TRIGGER stickers_rows_changed_delete AFTER DELETE ON stickers REFERENCING OLD TABLE AS onden_old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION onden_rows_changed('id');

-- the labels a change bundle carries (215 sync_carried_labels, for a restored server's renewal), in the order of dbUnits.ts CARRIED_LABELS
CREATE OR REPLACE FUNCTION sync_carried_labels() RETURNS text[] AS $$
  SELECT ARRAY['workspaces', 'actors', 'spaces', 'space_members', 'content_nodes', 'node_attributes', 'node_tags', 'node_edges', 'note_pointers', 'node_positions', 'note_anchor_places', 'block_anchors', 'block_nodes', 'block_node_tags', 'function_refs', 'rss_subscriptions', 'rss_mutes', 'rss_seen', 'external_calendars', 'actor_module_settings', 'ai_edit_suggestions', 'ai_edit_suggestion_items', 'actor_prefs', 'review_states', 'focus_sessions', 'block_link_bindings', 'stickers', 'content_nodes.tag_schema', 'spaces.capabilities', 'function_refs.config', 'workspaces.modules_off', 'workspaces.modules_confirmed']::text[];
$$ LANGUAGE sql IMMUTABLE;
