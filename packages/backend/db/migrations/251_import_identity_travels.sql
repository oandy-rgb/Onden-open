-- 251: where an Obsidian import found a note (its identity) travels with the note. Own-node transport §2.12.5, batch 4b; stampedMerge/README 「接上傳輸前必須完成」.
--
-- WHY. A re-import finds the notes and folders it made before by their `_import_*` values (modules/importers/shared/identity.ts). Those were source 'derived' (no
-- unit: they never left the node) and the finder also asked for THIS node's NODE_CREATED event of the import (its tx_meta named the source). On a node that took
-- the notes by bundle or snapshot neither is there, so importing the same folder there again made every note a second time.
-- From now on every `_import_*` value the importer writes is source 'import', a stamped source (sync_attribute_source_stamped): stamped by the stamp trigger,
-- carried by a snapshot and a change bundle like a person's value. The finder reads the values only: the path (`_import_path`, `_import_folder_path`), the
-- source (`_import_source_id`) and its name (`_import_source_name`, new: the label the import list shows, which was read from the creation event).
--
-- WHAT THIS DOES
--   node_attributes_source_check            admits 'import'.
--   rows of an import's notes and folders   for each note or folder whose creation event is an import's (tx_meta ui_context 'import.obsidian' / 'import.obsidian.folder',
--                                           the rule the finder used), its `_import_*` values written by the importer become source 'import' (they were 'derived'); it
--                                           gets `_import_source_id` from that event (COALESCE(import_source_id, 'legacy'), as the finder matched it) and, when the event
--                                           names one, `_import_source_name`. `_import_retyped` (a local helper of the baseline's older hashes) stays 'derived'.
--                                           A value on a note whose creation was NOT an import's (a restored copy, a note made otherwise) is left 'derived': it was not
--                                           an identity before and is not one now. These run BEFORE the function below changes, so no stamp is written for them here.
--   sync_attribute_source_stamped           adds 'import' (spine/attributeSource.ts STAMPED_ATTRIBUTE_SOURCES is the TypeScript side; stampedAttributeSources.integration
--                                           compares the two and spine/snapshotTables.json's `where`).
--   sync_genesis_pass()                     run once: the rows that are now 'import' get their genesis stamp, as every stamped row has one (223 did the same).
--
-- WHAT A SINGLE SERVER SEES: nothing. The same notes and folders are found by the same re-import (the finder asks the same of the values that it asked of the
-- events); the import list shows the same sources with the same names.
-- The shape of replicated data changes (a node_attributes unit of source 'import'): spine/syncDataShape.ts SYNC_DATA_SHAPE_VERSION.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run migration 223's sync_attribute_source_stamped again; UPDATE node_attributes
-- SET source = 'derived' WHERE source = 'import'; DELETE the genesis stamps of those rows; restore the CHECK without 'import' (migration 067's list).
-- drill: no allowance needed. No title or body changes; only the source of system values (`_import_*`) and two new system values per imported note.
--
-- REWRITES EXISTING ROWS: the owner approves the numbers before this runs on the production database.
-- Read-only preview (SELECT only; counts only; test/importIdentityMigration.integration.test.ts runs it):
--   WITH made AS (SELECT DISTINCT ON (e.target_id) e.target_id::uuid AS node_id, e.workspace_id, e.tx_meta FROM domain_events e
--                  WHERE e.event_type = 'NODE_CREATED' AND e.tx_meta->>'ui_context' IN ('import.obsidian', 'import.obsidian.folder')
--                    AND e.target_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ORDER BY e.target_id, e.id)
--   SELECT 'values that become source import' AS part, count(*) AS n FROM node_attributes a JOIN made m ON m.node_id = a.node_id AND m.workspace_id = a.workspace_id
--     WHERE a.source = 'derived' AND a.key IN ('_import_path', '_import_folder_path', '_import_baseline', '_import_source_id', '_import_kept_off')
--   UNION ALL SELECT 'notes and folders that get _import_source_id', count(*) FROM made m JOIN content_nodes n ON n.id = m.node_id AND n.workspace_id = m.workspace_id
--     WHERE NOT EXISTS (SELECT 1 FROM node_attributes a WHERE a.node_id = m.node_id AND a.key = '_import_source_id')
--   UNION ALL SELECT 'notes and folders that get _import_source_name', count(*) FROM made m JOIN content_nodes n ON n.id = m.node_id AND n.workspace_id = m.workspace_id
--     WHERE m.tx_meta ? 'import_source_name' AND NOT EXISTS (SELECT 1 FROM node_attributes a WHERE a.node_id = m.node_id AND a.key = '_import_source_name')
--   UNION ALL SELECT '_import_ values left derived (not on an import''s creation)', count(*) FROM node_attributes a
--     WHERE a.source = 'derived' AND a.key IN ('_import_path', '_import_folder_path', '_import_baseline', '_import_source_id', '_import_kept_off')
--       AND NOT EXISTS (SELECT 1 FROM made m WHERE m.node_id = a.node_id AND m.workspace_id = a.workspace_id)
--   ;

ALTER TABLE node_attributes DROP CONSTRAINT IF EXISTS node_attributes_source_check;
ALTER TABLE node_attributes ADD CONSTRAINT node_attributes_source_check
  CHECK (source = ANY (ARRAY['ui'::text, 'markdown'::text, 'frontmatter'::text, 'dispatcher'::text, 'explicit'::text, 'derived'::text, 'import'::text]));

-- the first creation event of each note or folder an import made (the event the finder read)
CREATE TEMP TABLE import_made ON COMMIT DROP AS
  SELECT DISTINCT ON (e.target_id) e.target_id::uuid AS node_id, e.workspace_id, e.tx_meta
    FROM domain_events e
   WHERE e.event_type = 'NODE_CREATED' AND e.tx_meta->>'ui_context' IN ('import.obsidian', 'import.obsidian.folder')
     AND e.target_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   ORDER BY e.target_id, e.id;

UPDATE node_attributes a SET source = 'import'
  FROM import_made m
 WHERE m.node_id = a.node_id AND m.workspace_id = a.workspace_id AND a.source = 'derived'
   AND a.key IN ('_import_path', '_import_folder_path', '_import_baseline', '_import_source_id', '_import_kept_off');

-- the source the finder matched (the creation event's; 'legacy' when it named none), over whatever a re-import wrote last (always the same: it only matched that source)
INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, is_inheritable, source)
SELECT m.workspace_id, m.node_id, '_import_source_id', COALESCE(m.tx_meta->>'import_source_id', 'legacy'), 'text', false, 'import'
  FROM import_made m JOIN content_nodes n ON n.id = m.node_id AND n.workspace_id = m.workspace_id
ON CONFLICT (node_id, key) DO UPDATE SET value = EXCLUDED.value, source = 'import'
  WHERE node_attributes.value IS DISTINCT FROM EXCLUDED.value OR node_attributes.source IS DISTINCT FROM 'import';

INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, is_inheritable, source)
SELECT m.workspace_id, m.node_id, '_import_source_name', m.tx_meta->>'import_source_name', 'text', false, 'import'
  FROM import_made m JOIN content_nodes n ON n.id = m.node_id AND n.workspace_id = m.workspace_id
 WHERE m.tx_meta->>'import_source_name' IS NOT NULL
ON CONFLICT (node_id, key) DO NOTHING;

CREATE OR REPLACE FUNCTION sync_attribute_source_stamped(p_source text) RETURNS boolean AS $$
  SELECT p_source IN ('ui', 'explicit', 'dispatcher', 'markdown', 'frontmatter', 'import');
$$ LANGUAGE sql IMMUTABLE;

SELECT * FROM sync_genesis_pass();
