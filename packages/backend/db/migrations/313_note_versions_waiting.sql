-- 313 (was 312, 304, 300, then 249; renumbered twice on 2026-12-15: sync/next reached 311 (#2752 310, #2747 311), #2681 holds 304, #2688 307, batch 3 is 312): a change bundle carries a note's versions (docs/architecture/proposals/history-replication-2026-11-22.md §3.2–§3.4, batch 4; src/spine/historyLayer.ts,
-- src/spine/stampedImport.ts applyChangeBundle / applyHistoryContent). A drawing's earlier value travels as its manifest (the list of its chunks' hashes) in the
-- bundle, and its chunks are fetched by hash afterwards (§3.4: one value can be 30 MB, a bundle page is 4 MiB). Between the two, the version is KNOWN and its
-- content is NOT here; note_versions cannot hold it (migration 220's commit check refuses a version whose content is not stored), so it waits in a table of its own.
--
-- WHAT THIS ADDS
--   note_versions_waiting   one row per received drawing version whose chunks are not all here yet: the version as it travelled (its identity fields and its
--                           positions, `version`), its content hash and its manifest (`chunks`, 32 bytes per chunk hash, the same form as ink_manifests.chunks).
--                           When every chunk has arrived the row is moved into note_versions / note_version_positions / ink_manifests and deleted
--                           (spine/historyLayer.ts promoteWaitingVersions). A version that is waiting holds back the history number of every origin it travels
--                           from (§3.3: "the number never passes a version whose content is not here"): spine/historyLayer.ts waitingFloor reads the positions here.
--                           A note deleted for good takes its waiting versions with it (the cascade, like note_versions). Node-local in the sense of
--                           spine/syncClasses.json: never sent as it is; a node sends only versions whose content it holds.
--
--   note_versions_stop_waiting   a trigger: a version inserted into note_versions takes over its waiting copy's positions and removes the copy (the one way a
--                                waiting row goes, besides the cascade), so a version is never both waiting and stored.
--
--   note_versions_waiting.broken  a waiting version whose chunks are all here and make ANOTHER value than its manifest names (the manifest lied): kept, marked, and
--                                no longer waited for (it holds no history number back and is not asked for again); a later bundle that brings a manifest for it
--                                tries again. Never thrown: one bad manifest must not refuse every later bundle.
--   sync_inbox kind 'history'    a planned bundle's versions, one row per page that had any (spine/stampedInbox.ts writeInboxHistory): taken after every segment of
--                                rows, before what the node holds moves (spine/stampedImport.ts takeInbox).
--   sync_join.history_brought    { hash: true } of every content item the history part of the join brought so far (its `blobs` pages): a version of that part is
--                                stored only when its content came with the part, or this node already ties that content to the same note (spine/historyLayer.ts
--                                CONTENT CAME WITH IT; blobs is one table for the whole server, so "the content is here" says nothing about whose it is). Emptied when
--                                the history part is done, given up or taken again from another file.
--   sync_renew_node_id()         (213, last defined by 215) redefined: the id a restore retires (a `self-restore` row) is held in the history label too, up to the
--                                same last number (this node minted every version of that id it holds, each with its content). Without it a restored node's former
--                                id counted as 0 there, and the versions it minted under that id never left it (review of PR #2327, must-fix 4).
--
-- WHAT THIS DOES TO EXISTING ROWS
--   * every `self-restore` row of sync_origins without a history label gets one: the least number it holds over the carried labels it names (spine/stampedBundle.ts
--     heldOfFormer, what it says it holds of that id's rows; no transport has run on production, so those are still the numbers the restore wrote). Nothing else.
--   The history label's numbers of every other origin are not written: a node that joined before this batch starts them at 0 (§3.3), which is what a missing label
--   already reads as.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DROP TRIGGER note_versions_stop_waiting ON note_versions; DROP FUNCTION
-- note_versions_stop_waiting(); DROP TABLE note_versions_waiting; ALTER TABLE sync_join DROP COLUMN history_brought; put back 228's CHECK of sync_inbox.kind and 215's sync_renew_node_id; the history label on the
-- `self-restore` rows can stay (nothing of the older code reads it).
-- drill: no allowance needed. This migration writes no row of any table the drill compares.
--
-- Read-only preview for the production database (SELECT only; counts only; run it BEFORE upgrading):
-- preview:begin
-- BEGIN READ ONLY;
-- SELECT 'self-restore rows that get a history number' AS part, count(*)::bigint AS rows FROM sync_origins WHERE vouched_by = 'self-restore' AND NOT have ? 'note_versions';
-- ROLLBACK;
-- preview:end

CREATE TABLE IF NOT EXISTS note_versions_waiting (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  note_id uuid NOT NULL REFERENCES content_nodes(id) ON DELETE CASCADE,
  unit text NOT NULL CHECK (unit IN ('ink_data', 'board_ink', 'note_ink')),
  version_key text NOT NULL,
  -- sha256 of the whole value the chunks make (what note_versions.content_hash will say)
  content_hash text NOT NULL,
  -- the manifest: the chunk hashes in order, 32 bytes each (ink_manifests.chunks)
  chunks bytea NOT NULL CHECK (length(chunks) > 0 AND length(chunks) % 32 = 0),
  -- the version as it travelled (spine/historyLayer.ts WireVersion), positions included: a set that only grows while it waits
  version jsonb NOT NULL,
  broken boolean NOT NULL DEFAULT false,
  PRIMARY KEY (note_id, unit, version_key)
);
CREATE INDEX IF NOT EXISTS note_versions_waiting_workspace_idx ON note_versions_waiting (workspace_id);

-- A version stored (received whole, or moved here once its chunks arrived) is no longer waiting: its waiting copy goes in the same statement, whoever stored it
-- (spine/historyLayer.ts never deletes from this table itself).
CREATE OR REPLACE FUNCTION note_versions_stop_waiting() RETURNS trigger AS $$
BEGIN
  -- the positions it gathered while it waited stay with it (a set that only grows)
  INSERT INTO note_version_positions (workspace_id, note_id, unit, version_key, origin, seq)
  SELECT w.workspace_id, w.note_id, w.unit, w.version_key, p.value->>0, (p.value->>1)::bigint
    FROM note_versions_waiting w CROSS JOIN LATERAL jsonb_array_elements(w.version->'positions') AS p
   WHERE w.note_id = NEW.note_id AND w.unit = NEW.unit AND w.version_key = NEW.version_key
  ON CONFLICT DO NOTHING;
  DELETE FROM note_versions_waiting w WHERE w.note_id = NEW.note_id AND w.unit = NEW.unit AND w.version_key = NEW.version_key;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS note_versions_stop_waiting ON note_versions;
CREATE TRIGGER note_versions_stop_waiting AFTER INSERT ON note_versions FOR EACH ROW EXECUTE FUNCTION note_versions_stop_waiting();

ALTER TABLE sync_join ADD COLUMN IF NOT EXISTS history_brought jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE sync_inbox DROP CONSTRAINT IF EXISTS sync_inbox_kind_check;
ALTER TABLE sync_inbox ADD CONSTRAINT sync_inbox_kind_check CHECK (kind IN ('header', 'page', 'segment', 'history', 'outcome'));

UPDATE sync_origins o SET have = o.have || jsonb_build_object('note_versions',
    COALESCE((SELECT min(e.value::bigint) FROM jsonb_each_text(o.have) e WHERE e.key = ANY(sync_carried_labels())), 0))
 WHERE o.vouched_by = 'self-restore' AND NOT o.have ? 'note_versions';

CREATE OR REPLACE FUNCTION sync_renew_node_id() RETURNS TABLE (old_node_id text, new_node_id text, workspaces bigint, origins_added bigint) AS $$
DECLARE v_ws uuid; v_old text; v_new text; v_clocks bigint; v_origins bigint;
BEGIN
  -- every writer takes a workspace's event-append lock, then its clock row (spine/stamps.ts); a renewal takes all of them, in one order
  FOR v_ws IN SELECT c.workspace_id FROM sync_clock c ORDER BY c.workspace_id LOOP
    PERFORM 1 FROM sync_lock_clock(v_ws);
  END LOOP;
  SELECT t.before_id, t.after_id INTO v_old, v_new FROM sync_take_node_id() t;
  -- the old id's own writes, as an origin held up to the last number it gave (before the clock is renumbered below)
  IF v_old IS NOT NULL THEN
    -- held up to that number for every label a change bundle carries: the same shape as spine/stampedBundle.ts haveOfAll, from the one list
    -- spine/stampedMerge/dbUnits.ts CARRIED_LABELS, as sync_carried_labels() names them (restoreRenewsNodeId.guard.test.ts keeps the two equal); and in the
    -- history label (spine/historyLayer.ts HISTORY_LABEL, migration 313): every version this id minted is here, with its content
    INSERT INTO sync_origins (workspace_id, origin, vouched_by, have)
    SELECT c.workspace_id, v_old, 'self-restore', (SELECT jsonb_object_agg(l, c.next_seq - 1) FROM unnest(sync_carried_labels()) AS l) || jsonb_build_object('note_versions', c.next_seq - 1)
      FROM sync_clock c WHERE c.next_seq > 1;
    GET DIAGNOSTICS v_origins = ROW_COUNT;
  ELSE
    v_origins := 0;
  END IF;
  WITH top AS (
    SELECT s.workspace_id, s.hlc_wall, s.hlc_counter FROM sync_stamps s
    UNION ALL SELECT h.workspace_id, h.hlc_wall, h.hlc_counter FROM sync_stamp_heads h
  ), best AS (
    SELECT DISTINCT ON (workspace_id) workspace_id, hlc_wall, hlc_counter FROM top ORDER BY workspace_id, hlc_wall DESC, hlc_counter DESC
  )
  UPDATE sync_clock c SET next_seq = 1,
         hlc_wall = CASE WHEN b.hlc_wall IS NOT NULL AND (b.hlc_wall, b.hlc_counter) > (c.hlc_wall, c.hlc_counter) THEN b.hlc_wall ELSE c.hlc_wall END,
         hlc_counter = CASE WHEN b.hlc_wall IS NOT NULL AND (b.hlc_wall, b.hlc_counter) > (c.hlc_wall, c.hlc_counter) THEN b.hlc_counter ELSE c.hlc_counter END
    FROM sync_clock c2 LEFT JOIN best b ON b.workspace_id = c2.workspace_id
   WHERE c2.workspace_id = c.workspace_id;
  GET DIAGNOSTICS v_clocks = ROW_COUNT;
  RETURN QUERY SELECT v_old, v_new, v_clocks, v_origins;
END;
$$ LANGUAGE plpgsql;
