-- 253: a person's "seen" mark on a feed article (rss_seen) travels by change bundle, keyed by (feed, the article's guid, person) instead of the article row
-- (proposal docs/architecture/proposals/rss-seen-sync-2026-12-03.md, way 乙; the owner's decisions of 2026-12-03 on its section 6).
--
-- WHY. A mark hung on an article row (staging_id, a foreign key with ON DELETE CASCADE). Articles (rss_staging) are derived: each node fetches its own, and an
-- article fetched before migration 201 has a random id, different on every node. So a mark that reached a node before its article could not be made there, and
-- nothing made it when the article came: two nodes showed one article read and unread (own-node transport §6 row 5; A6 refused a join for it). (feed, guid) is
-- what the fetch itself calls "the same article" (rss_staging's unique key), the same on every node whatever the article's id, so a mark keyed by it needs no
-- article row at all: it is made when it arrives, and the article shows it whenever this node fetches it (modules/rss/items.ts seenSql).
--
-- WHAT THIS DOES
--   1. rss_seen gets subscription_id, guid and workspace_id, filled once from the article each mark names (one UPDATE ... FROM; no article id changes).
--   2. Its key becomes (subscription_id, actor_id, guid); the foreign key to the article goes, one to the feed comes (a feed removed takes its marks, as before
--      through its articles); staging_id goes: the article row a mark named is found by (feed, guid) from now on, so the column says nothing the two do not.
--   3. Stamp triggers: one unit, `seen` = seen + seen_at (a mark is one write: a "seen" with the time of an "unread again" is a state nobody wrote). A temporary
--      session's marks are never stamped (sync_actor_is_session, as 236's three tables). Its units keep only the later write when two nodes contradict each other
--      (spine/stampedMerge/dbUnits.ts `conflicts: "later-wins"`; the owner's decision 2: the later wins, no conflict is kept or shown).
--   4. sync_carried_labels() names rss_seen (after rss_mutes, the order of dbUnits.ts CARRIED_LABELS), and the marks already here get genesis stamps.
-- Not here: a mark of a space with shared "seen" on (spaces.capabilities shared_seen) is the article row's own seen_at, which does not travel (the owner's decision 1:
-- a later batch; the docs say "共用已讀還不同步"). A mark whose article this node never gets stays (it shows nothing: no
-- article row to show it on); nothing here deletes marks for that, and no such delete travels. Taking them back is left to the local cleanup of the
-- permanent-delete redesign (its §2.8 and §2.12: local, after causal stability, never a replicated delete; the owner's decision of 2026-12-03 on PR #2343).
--
-- WHAT A SINGLE SERVER SEES: nothing changes in what it shows or refuses. Marks are read and written by (feed, guid) instead of the article id; each article has one
-- (feed, guid) and the other way round (rss_staging's unique key), so every read answers the same. It writes stamps for marks from now on, as for every stamped table.
--
-- DESTRUCTIVE PART: the column rss_seen.staging_id is dropped (docs/agents/migrations.md rule 4: the owner agrees before this runs on a production server). Nothing
-- is lost: each mark keeps the (feed, guid) of the article it named, and the article is still found by it. The preview below counts every row this touches.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: ADD COLUMN staging_id uuid, fill it from rss_staging by (subscription_id,
-- guid), DELETE the marks it cannot fill, put back PRIMARY KEY (staging_id, actor_id) and the foreign key ON DELETE CASCADE; DROP the triggers this file adds and
-- the three columns; run 237's sync_carried_labels() again; DELETE FROM sync_stamps WHERE table_name = 'rss_seen'.
-- drill: no allowance needed. This migration writes no title or body: three columns of rss_seen, and genesis stamps.
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on; counts only). The owner reads these before it runs.
--
--   SELECT 'marks that get (feed, guid, workspace) and a genesis stamp' AS part, count(*)::bigint AS n FROM rss_seen
--   UNION ALL SELECT 'marks whose article is not there (the foreign key says 0; the migration stops if not)', count(*) FROM rss_seen rs WHERE NOT EXISTS (SELECT 1 FROM rss_staging st WHERE st.id = rs.staging_id)
--   UNION ALL SELECT 'two marks of one person on one (feed, guid) (rss_staging''s unique key says 0; the new key stops the migration if not)', count(*) FROM (
--     SELECT st.subscription_id, st.guid, rs.actor_id FROM rss_seen rs JOIN rss_staging st ON st.id = rs.staging_id GROUP BY 1, 2, 3 HAVING count(*) > 1) d
--   UNION ALL SELECT 'feeds whose articles have marks', count(DISTINCT st.subscription_id) FROM rss_seen rs JOIN rss_staging st ON st.id = rs.staging_id
--   UNION ALL SELECT 'the longest guid of a marked article, in bytes (part of the new key)', COALESCE(max(octet_length(st.guid)), 0) FROM rss_seen rs JOIN rss_staging st ON st.id = rs.staging_id
--   UNION ALL SELECT 'marks of temporary sessions (no stamp, never sent)', count(*) FROM rss_seen rs JOIN actors a ON a.id::text = rs.actor_id WHERE a.type = 'session'
--   ;

-- 1. what a mark is filed under, from the article it names ---------------------------------------------------------------------------------------------
ALTER TABLE rss_seen ADD COLUMN IF NOT EXISTS subscription_id uuid;
ALTER TABLE rss_seen ADD COLUMN IF NOT EXISTS guid text;
ALTER TABLE rss_seen ADD COLUMN IF NOT EXISTS workspace_id uuid;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'rss_seen' AND column_name = 'staging_id') THEN
    UPDATE rss_seen rs SET subscription_id = st.subscription_id, guid = st.guid, workspace_id = st.workspace_id
      FROM rss_staging st WHERE st.id = rs.staging_id AND rs.guid IS NULL;
  END IF;
END $$;
-- (a mark whose article is not there would stay NULL and stop the migration here: the foreign key it had says there is none)
ALTER TABLE rss_seen ALTER COLUMN subscription_id SET NOT NULL;
ALTER TABLE rss_seen ALTER COLUMN guid SET NOT NULL;
ALTER TABLE rss_seen ALTER COLUMN workspace_id SET NOT NULL;

-- 2. the key: (feed, person, guid); a feed's marks go with it -----------------------------------------------------------------------------------------------
ALTER TABLE rss_seen DROP CONSTRAINT IF EXISTS rss_seen_pkey;
ALTER TABLE rss_seen DROP COLUMN IF EXISTS staging_id; -- its foreign key to the article goes with it
ALTER TABLE rss_seen ADD CONSTRAINT rss_seen_pkey PRIMARY KEY (subscription_id, actor_id, guid);
ALTER TABLE rss_seen DROP CONSTRAINT IF EXISTS rss_seen_subscription_id_fkey;
ALTER TABLE rss_seen ADD CONSTRAINT rss_seen_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES rss_subscriptions(id) ON DELETE CASCADE;
ALTER TABLE rss_seen DROP CONSTRAINT IF EXISTS rss_seen_workspace_id_fkey;
ALTER TABLE rss_seen ADD CONSTRAINT rss_seen_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

-- 3. the stamp triggers (key subscription_id/actor_id/guid: every part but the last is 36 characters, sync_key in 194) ---------------------------------------
CREATE OR REPLACE TRIGGER rss_seen_sync_stamp_insert AFTER INSERT ON rss_seen FOR EACH ROW WHEN (NOT sync_actor_is_session(NEW.actor_id))
  EXECUTE FUNCTION sync_stamp_trigger('rss_seen', 'subscription_id,actor_id,guid', 'workspace_id', 'seen=seen+seen_at', '');
CREATE OR REPLACE TRIGGER rss_seen_sync_stamp_update AFTER UPDATE ON rss_seen FOR EACH ROW
  WHEN (NOT sync_actor_is_session(NEW.actor_id) AND (OLD.seen IS DISTINCT FROM NEW.seen OR OLD.seen_at IS DISTINCT FROM NEW.seen_at))
  EXECUTE FUNCTION sync_stamp_trigger('rss_seen', 'subscription_id,actor_id,guid', 'workspace_id', 'seen=seen+seen_at', '');
CREATE OR REPLACE TRIGGER rss_seen_sync_stamp_delete AFTER DELETE ON rss_seen FOR EACH ROW WHEN (NOT sync_actor_is_session(OLD.actor_id))
  EXECUTE FUNCTION sync_stamp_trigger('rss_seen', 'subscription_id,actor_id,guid', 'workspace_id', 'seen=seen+seen_at', '');

-- 4. the labels a change bundle carries (215 sync_carried_labels, for a restored server's renewal), in the order of dbUnits.ts CARRIED_LABELS
CREATE OR REPLACE FUNCTION sync_carried_labels() RETURNS text[] AS $$
  SELECT ARRAY['workspaces', 'actors', 'spaces', 'space_members', 'content_nodes', 'node_attributes', 'node_tags', 'node_edges', 'note_pointers', 'node_positions', 'note_anchor_places', 'block_anchors', 'block_nodes', 'block_node_tags', 'function_refs', 'rss_subscriptions', 'rss_mutes', 'rss_seen', 'external_calendars', 'actor_module_settings', 'ai_edit_suggestions', 'ai_edit_suggestion_items', 'actor_prefs', 'review_states', 'focus_sessions', 'block_link_bindings', 'content_nodes.tag_schema', 'spaces.capabilities', 'function_refs.config', 'workspaces.modules_off', 'workspaces.modules_confirmed']::text[];
$$ LANGUAGE sql IMMUTABLE;

-- 5. the marks already here: genesis stamps, the same on every node (202's pass reads the triggers above)
SELECT * FROM sync_genesis_pass();
