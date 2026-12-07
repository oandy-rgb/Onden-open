-- 233: the owner's own devices that exchange with each other (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.3, §6.1; batch 8, pairing and
-- joining). Adds one table and its indexes, and DELETES one kind of row (below: an owner-only space nobody ever used). No other existing row is read,
-- changed or deleted.
--
-- WHAT THIS ADDS
--   sync_peers   one row per other node this node exchanges with. `peer_role` says what the OTHER side is:
--                  'device'  a row on the centre, one per device the owner admitted (services/peerAdmission.ts): the device's node id, the SHA-256 of its
--                            credential (the credential itself is never stored here), when the credential was first used (NULL: never, and then the device
--                            may collect a new one), the cut of the last snapshot handed to it before it joined, and the cut it joined at.
--                  'hub'     the one row on a device: its centre (services/peerJoin.ts): the centre's address, which is the only one this device calls, and
--                            the credential it calls with.
--                The columns batch 9 and 10 write (turn codes, a suspected copy, the last success and refusal, back-off) are made here so the table is one
--                interface; this batch writes none of them. The turn codes (§3.7): on the centre `turn` is the SHA-256 of the code the device last brought
--                back and `turn_pending` the code given and not brought back yet, AS IT IS (a lost answer gets the same code again); on the device `turn` is the
--                code it holds. `clone_suspected_at`: when the centre saw a code that was neither (two copies of the device, or one rolled back); every step
--                is refused until the owner chose which copy stays, which clears it.
--                `scope` is only 'all' (assumption A1 of the proposal). `workspace_id` has no foreign key: on a device the row is written
--                before the join, while the database still holds its own empty workspace, and names the centre's workspace, which the join brings.
--                Node-local: never in a snapshot or a bundle (src/spine/syncClasses.json); what a node holds of another stays in sync_origins.
--
-- WHAT THIS DELETES (owner's decision, 2026-11-28; a data-deleting step: run the preview below on the production database first)
--   The space 「受限」 migration 094 made for notes behind the old tag access policies, where it was made with nobody in it and nothing was ever put in it.
--   A database migrated from nothing (the desktop app, the browser version, a server that did not start from db/schema.sql) has one: at 094 there was no owner
--   to make its member, and its notes were the seed's, gone since. Nobody can read it, so a copy of the workspace for the owner's own device would leave it out,
--   and the own-node transport refuses to join then (assumption A1). A space is deleted only when ALL of these hold, else it is not touched:
--     * it is 094's: shared, not the default, named 「受限」, no owner, not deleted;
--     * nobody ever wrote it: every stamp of it and of its capabilities is the genesis stamp, and it has no other head;
--     * it holds nothing and nothing names it:
--         - no row names it in a column of its own: no member, no note (by space_id or written_space_id), no function reference, feed, AI session, AI
--           suggestion, restore job, replicated operation or migration log line, and no event is about it (target);
--         - its id is in no JSON or text value that can hold a space id: a stamp's meta or kept value, a note's tag schema, collection views or
--           presentation, an attribute value, a function reference's config, an AI suggestion's payload, a published snapshot, a person's preferences or
--           module settings, an event's payload or its transaction meta (the values migration 201 rewrote space ids in, and the stamps, events and
--           snapshots it left as they were).
--   What the tests hold: peerPairing.integration.test.ts fails when the database has a column named space_id or *_space_id that the first list does not
--   look at, and checks that a member, a note, a later write and an id in a person's preferences each keep the space. The JSON and text list is not
--   checked against the database: a column added later that holds space ids inside its values is not looked at unless it is added here.
--   The row goes by an ordinary DELETE, so its stamp trigger leaves the tombstone every node understands. Workspaces whose 「受限」 has anything are unchanged.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward; a deleted space is not made again in place). In place, for the table only:
-- DROP TABLE sync_peers CASCADE (only sync_peer_requests, migration 234, points at it; nothing reads either while ONDEN_PEER_TRANSPORT is off).
-- drill: allows spaces
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on; counts only):
--
--   SELECT 'sync_peers rows this migration adds' AS part, 0::bigint AS rows
--   UNION ALL SELECT 'the table exists already', count(*) FROM pg_class WHERE relname = 'sync_peers'
--   UNION ALL SELECT 'empty owner-only spaces 「受限」 this migration deletes', count(*) FROM spaces s
--    WHERE s.kind = 'shared' AND NOT s.is_default AND s.name = '受限' AND s.owner_actor_id IS NULL AND s.deleted_at IS NULL
--      AND NOT EXISTS (SELECT 1 FROM sync_stamps x WHERE x.workspace_id = s.workspace_id AND (x.table_name = 'spaces' OR x.table_name LIKE 'spaces.%') AND x.row_key LIKE s.id::text || '%' AND x.origin <> 'genesis')
--      AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = s.workspace_id AND (x.table_name = 'spaces' OR x.table_name LIKE 'spaces.%') AND x.row_key LIKE s.id::text || '%')
--      AND NOT EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM content_nodes x WHERE x.space_id = s.id OR x.written_space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM function_refs x WHERE x.holder_space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM rss_subscriptions x WHERE x.space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM agent_sessions x WHERE x.space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM ai_edit_suggestions x WHERE x.space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM backup_restore_jobs x WHERE x.space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM ds_ops x WHERE x.space_id = s.id::text)
--      AND NOT EXISTS (SELECT 1 FROM owner_member_migration_log x WHERE x.space_id = s.id)
--      AND NOT EXISTS (SELECT 1 FROM domain_events x WHERE x.workspace_id = s.workspace_id AND x.target_type = 'space' AND x.target_id = s.id::text)
--      AND NOT EXISTS (SELECT 1 FROM sync_stamps x WHERE x.workspace_id = s.workspace_id AND (x.meta::text LIKE '%' || s.id::text || '%' OR x.kept_value::text LIKE '%' || s.id::text || '%'))
--      AND NOT EXISTS (SELECT 1 FROM content_nodes x WHERE x.workspace_id = s.workspace_id AND (x.tag_schema::text LIKE '%' || s.id::text || '%' OR x.collection_views::text LIKE '%' || s.id::text || '%' OR x.presentation::text LIKE '%' || s.id::text || '%'))
--      AND NOT EXISTS (SELECT 1 FROM node_attributes x WHERE x.workspace_id = s.workspace_id AND x.value::text LIKE '%' || s.id::text || '%')
--      AND NOT EXISTS (SELECT 1 FROM function_refs x WHERE x.workspace_id = s.workspace_id AND x.config::text LIKE '%' || s.id::text || '%')
--      AND NOT EXISTS (SELECT 1 FROM ai_suggestions x WHERE x.workspace_id = s.workspace_id AND x.payload::text LIKE '%' || s.id::text || '%')
--      AND NOT EXISTS (SELECT 1 FROM publish_snapshots x WHERE x.workspace_id = s.workspace_id AND x.payload::text LIKE '%' || s.id::text || '%')
--      AND NOT EXISTS (SELECT 1 FROM actor_prefs x WHERE x.value::text LIKE '%' || s.id::text || '%')
--      AND NOT EXISTS (SELECT 1 FROM actor_module_settings x WHERE x.settings::text LIKE '%' || s.id::text || '%')
--      AND NOT EXISTS (SELECT 1 FROM domain_events x WHERE x.workspace_id = s.workspace_id AND (x.payload::text LIKE '%' || s.id::text || '%' OR x.tx_meta::text LIKE '%' || s.id::text || '%'))
--   UNION ALL SELECT 'spaces named 「受限」 it keeps', count(*) FROM spaces WHERE name = '受限' AND kind = 'shared' AND deleted_at IS NULL
--   ;
--   (the last line counts every live 「受限」; it keeps the ones the line before does not count)

CREATE TABLE IF NOT EXISTS sync_peers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  peer_role text NOT NULL CHECK (peer_role IN ('device', 'hub')),
  peer_node text NOT NULL,
  own_node_at_pairing text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('desktop', 'browser', 'server')),
  hub_url text,
  credential_hash text UNIQUE,
  credential_used_at timestamptz,
  credential text,
  served_cut bigint,
  joined_cut bigint,
  joined_from text,
  turn text,
  turn_pending text,
  clone_suspected_at timestamptz,
  scope text NOT NULL DEFAULT 'all' CHECK (scope = 'all'),
  last_success_at timestamptz,
  last_attempt_at timestamptz,
  last_refusal_code text,
  last_refusal_at timestamptz,
  last_peer_have jsonb,
  revoked_at timestamptz,
  next_try_at timestamptz,
  failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, peer_role, peer_node),
  -- a centre's row holds a hash and never the credential; a device's row holds the credential and the address, never a hash
  CHECK (peer_role <> 'device' OR (credential IS NULL AND hub_url IS NULL AND credential_hash IS NOT NULL)),
  CHECK (peer_role <> 'hub' OR (credential IS NOT NULL AND hub_url IS NOT NULL AND credential_hash IS NULL))
);

-- a device has one centre
CREATE UNIQUE INDEX IF NOT EXISTS sync_peers_one_hub ON sync_peers (peer_role) WHERE peer_role = 'hub';

-- ds_ops is the old distributed-sync trial's table, and migration 258 drops it. The condition below names it, so a rerun of this file on a database where it is
-- gone (the tests do that) gets an empty stand-in with the same column for the length of its transaction; where the table exists nothing is made. migrate() runs a file
-- once, by name, and 233 always runs before 258, so no database that ever applied this file goes through the stand-in.
DO $$
BEGIN
  IF to_regclass('ds_ops') IS NULL THEN
    CREATE TEMP TABLE ds_ops (space_id text) ON COMMIT DROP;
  END IF;
END $$;

-- The empty owner-only space nobody ever used (WHAT THIS DELETES above; the same conditions as the preview).
DELETE FROM spaces s
 WHERE s.kind = 'shared' AND NOT s.is_default AND s.name = '受限' AND s.owner_actor_id IS NULL AND s.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM sync_stamps x WHERE x.workspace_id = s.workspace_id AND (x.table_name = 'spaces' OR x.table_name LIKE 'spaces.%') AND x.row_key LIKE s.id::text || '%' AND x.origin <> 'genesis')
   AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = s.workspace_id AND (x.table_name = 'spaces' OR x.table_name LIKE 'spaces.%') AND x.row_key LIKE s.id::text || '%')
   AND NOT EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM content_nodes x WHERE x.space_id = s.id OR x.written_space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM function_refs x WHERE x.holder_space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM rss_subscriptions x WHERE x.space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM agent_sessions x WHERE x.space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM ai_edit_suggestions x WHERE x.space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM backup_restore_jobs x WHERE x.space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM ds_ops x WHERE x.space_id = s.id::text)
   AND NOT EXISTS (SELECT 1 FROM owner_member_migration_log x WHERE x.space_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM domain_events x WHERE x.workspace_id = s.workspace_id AND x.target_type = 'space' AND x.target_id = s.id::text)
   AND NOT EXISTS (SELECT 1 FROM sync_stamps x WHERE x.workspace_id = s.workspace_id AND (x.meta::text LIKE '%' || s.id::text || '%' OR x.kept_value::text LIKE '%' || s.id::text || '%'))
   AND NOT EXISTS (SELECT 1 FROM content_nodes x WHERE x.workspace_id = s.workspace_id AND (x.tag_schema::text LIKE '%' || s.id::text || '%' OR x.collection_views::text LIKE '%' || s.id::text || '%' OR x.presentation::text LIKE '%' || s.id::text || '%'))
   AND NOT EXISTS (SELECT 1 FROM node_attributes x WHERE x.workspace_id = s.workspace_id AND x.value::text LIKE '%' || s.id::text || '%')
   AND NOT EXISTS (SELECT 1 FROM function_refs x WHERE x.workspace_id = s.workspace_id AND x.config::text LIKE '%' || s.id::text || '%')
   AND NOT EXISTS (SELECT 1 FROM ai_suggestions x WHERE x.workspace_id = s.workspace_id AND x.payload::text LIKE '%' || s.id::text || '%')
   AND NOT EXISTS (SELECT 1 FROM publish_snapshots x WHERE x.workspace_id = s.workspace_id AND x.payload::text LIKE '%' || s.id::text || '%')
   AND NOT EXISTS (SELECT 1 FROM actor_prefs x WHERE x.value::text LIKE '%' || s.id::text || '%')
   AND NOT EXISTS (SELECT 1 FROM actor_module_settings x WHERE x.settings::text LIKE '%' || s.id::text || '%')
   AND NOT EXISTS (SELECT 1 FROM domain_events x WHERE x.workspace_id = s.workspace_id AND (x.payload::text LIKE '%' || s.id::text || '%' OR x.tx_meta::text LIKE '%' || s.id::text || '%'));
