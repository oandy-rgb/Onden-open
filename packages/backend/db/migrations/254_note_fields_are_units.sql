-- 254: a note's tag color, kind and presentation are units that travel (own-node transport §2.12.4, item N11; the owner's choice 乙, 2026-12-03, issue #2301):
-- until now they were written with the note's creation and carried by it, but a later write of them (a tag's color, a page design, a note turned into a tag)
-- had no stamp of its own, so no change bundle carried it and it never reached the person's other device.
--
-- THE UNITS (stamp trigger fields of content_nodes; spine/stampedMerge/dbUnits.ts UNIT_SOURCES):
--   color         tag_color      a tag's color (services/tagIdentity.ts applyTagIdentity, and the undo of a TAG_UPDATED)
--   type          node_type      what the note is (a note, a canvas, a tag): an edit of a note (services/nodeUpdate.ts), the repair of a config tag (services/siteConfig.ts)
--   presentation  presentation   the note's page design (services/nodeUpdate.ts, services/siteConfig.ts)
-- Two devices that each write one of them before they exchange keep two heads for a person to choose, as for a title; two that write the SAME value
-- are not in conflict (same content: stampedMerge/unit.ts sameContent).
--
-- NOT UNITS, by the same decision (the guard test/carriedTables.integration.test.ts reads every write of a carried column from the code):
--   source_type   written only when a note is made (manual / rss / ai / system): nothing in the product changes it after that, so the save refuses a change
--                 (services/nodeUpdate.ts) and the creation carries it.
--   node_attributes.source   which path wrote an attribute's value decides only which write may replace it on the device that writes, it is not content
--                 (the derived list of the guard; the known limit is in spine/stampedMerge/README.md).
--
-- WHAT A SINGLE SERVER SEES: one stamp more for each such write (the trigger fires only when one of the columns changes; a field with no stamp of its own
-- follows its row's creation, so nothing is written for the notes that exist: no row, no stamp, no event). A stamp of these fields counts as an edit for
-- `updated_at` (sync_updated_at_wall is unchanged: every write path of them already moved `updated_at`, but the repair of a config tag, a hidden system note).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run migration 235's three stamp triggers of content_nodes again;
-- DELETE FROM sync_stamps WHERE table_name = 'content_nodes' AND field IN ('color', 'type', 'presentation') (and the same in sync_stamp_heads) removes the stamps.
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database: none needed (it changes no row: the three triggers only, and stamps are written by later writes).

CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_insert AFTER INSERT ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_update AFTER UPDATE ON content_nodes FOR EACH ROW
  WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.markdown IS DISTINCT FROM NEW.markdown
     OR OLD.parent_id IS DISTINCT FROM NEW.parent_id OR OLD.order_key IS DISTINCT FROM NEW.order_key
     OR OLD.hidden IS DISTINCT FROM NEW.hidden OR OLD.space_id IS DISTINCT FROM NEW.space_id
     OR OLD.written_space_id IS DISTINCT FROM NEW.written_space_id
     OR (OLD.deleted_at IS NULL) IS DISTINCT FROM (NEW.deleted_at IS NULL)
     OR OLD.written_slug IS DISTINCT FROM NEW.written_slug
     OR OLD.tag_color IS DISTINCT FROM NEW.tag_color OR OLD.node_type IS DISTINCT FROM NEW.node_type
     OR OLD.presentation IS DISTINCT FROM NEW.presentation)
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_delete AFTER DELETE ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
