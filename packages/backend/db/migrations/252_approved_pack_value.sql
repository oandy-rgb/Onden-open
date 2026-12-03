-- 252: a tag installed by an approved tag pack says so itself. Own-node transport §2.12.5, batch 4b; stampedMerge/README 「接上傳輸前必須完成」.
--
-- WHY. An approved pack is installed by an outbox effect that may run again (at least once). A retry that finds a tag of the pack's name asks whether an
-- approval made it (then the earlier run succeeded: converge) or a person did (a real clash: fail). It asked THIS node's events (TAG_IMPORTED with
-- payload.via_approval), which never leave the node; a node that took the tag from the one that installed it would call its own retry a clash.
-- From now on the install writes `_pack_via_approval` = 'true' on the tag (services/tagPacks.ts APPROVED_PACK_KEY), source 'dispatcher' (an approved
-- automation's write), in the install's transaction: a stamped value, carried with the tag; the retry reads it.
--
-- WHAT THIS DOES: every tag (live or in the trash) that has a TAG_IMPORTED event with payload.via_approval = true gets the value. The row is written with
-- the stamp trigger of node_attributes inserts turned off for that one statement, then given its genesis stamp by sync_genesis_pass() (as 223 and 251 did for
-- rows that became units): every node that ran this migration holds the same row with the same genesis stamp, instead of each minting a write of its own.
--
-- WHAT A SINGLE SERVER SEES: nothing. The retry converges for the same tags as before.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DELETE FROM node_attributes WHERE key = '_pack_via_approval' (and their
-- genesis stamps); the older code reads the events again.
-- drill: no allowance needed. No title or body changes; one system value per tag an approved pack installed.
--
-- REWRITES EXISTING DATA (adds rows): the owner approves the number before this runs on the production database.
-- Read-only preview (SELECT only; counts only; test/approvedPackTravels.integration.test.ts runs it):
--   SELECT 'tags that get _pack_via_approval' AS part, count(DISTINCT n.id) AS n FROM content_nodes n JOIN domain_events e
--       ON e.workspace_id = n.workspace_id AND e.target_id = n.id::text AND e.event_type = 'TAG_IMPORTED' AND e.payload->>'via_approval' = 'true'
--     WHERE NOT EXISTS (SELECT 1 FROM node_attributes a WHERE a.node_id = n.id AND a.key = '_pack_via_approval')
--   ;

ALTER TABLE node_attributes DISABLE TRIGGER node_attributes_sync_stamp_insert;
INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, is_inheritable, source)
SELECT DISTINCT n.workspace_id, n.id, '_pack_via_approval', 'true', 'text', false, 'dispatcher'
  FROM content_nodes n JOIN domain_events e
    ON e.workspace_id = n.workspace_id AND e.target_id = n.id::text AND e.event_type = 'TAG_IMPORTED' AND e.payload->>'via_approval' = 'true'
ON CONFLICT (node_id, key) DO NOTHING;
ALTER TABLE node_attributes ENABLE TRIGGER node_attributes_sync_stamp_insert;

SELECT * FROM sync_genesis_pass();
