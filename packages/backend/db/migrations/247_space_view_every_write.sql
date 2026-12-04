-- 247: the view of a space's deletion is worked out again on every write here that takes a note into or out of a space whose deletion is written, and a note in the
-- trash keeps such a space shown as well as a live one does; a change of the view moves the membership epoch (own-node transport, batch 7, items 26 and 27:
-- docs/architecture/proposals/own-node-transport-2026-11-22.md §4.2; src/spine/stampedMerge/README.md 「空間的刪除：寫下的與顯示的」).
--
-- WHY.
--   26. Migration 218 worked the view out after a merge and, by a trigger, when an UPDATE here took a live note OUT of such a space. Not when a note came in, was
--       restored, or went for good (DELETE). And a change the trigger made moved no epoch: a client (the phone's mirror) kept showing the space as it was (it reloads
--       its spaces when the epoch moves: frontend lib/spaces.ts noteMembershipEpoch) until something else moved the epoch.
--   27. A merge could bring a note that is in the trash into a space whose deletion is written (another node trashed it there without seeing the deletion). The view
--       counted live notes only, so the space was shown deleted with the note inside: every read reaches only live spaces (spine/spaceAccess.ts), so the note could not be
--       opened, restored, deleted for good or moved anywhere: the owner's data was stuck. The same happened here when a person trashed the last live note of a kept space.
--       Locally a space is never deleted with a note in its trash (services/spaces.ts deleteSpace makes the person choose: delete them for good, or move them to the
--       personal space), so a note in the trash of such a space, like a live one, came by a write the deleter had not seen.
--
-- WHAT THIS CHANGES
--   1. spaces_show_deleted(ws, ids) (218): a space is shown deleted when its deletion is written and NO note is in it, live or in the trash (tags are in no space's
--      count, as before). While one is, the space is shown: its notes in the trash are listed in the trash and can be opened, restored, deleted for good, or taken
--      along by deleting the space again (which asks what to do with them, as for any space). Unchanged: one definition, called by the merge
--      (src/spine/stampedMerge/dbRows.ts showSpaceDeletions, which moves the epoch itself) and by the triggers below.
--   2. spaces_show_deleted_again(ws, ids): (1.), and the workspace's membership epoch moves when it changed a space; not while a snapshot or a merge is written.
--      content_nodes_space_view() replaces content_nodes_left_kept_space() (218): AFTER INSERT, AFTER UPDATE and AFTER DELETE of content_nodes, once per statement,
--      for every space whose deletion is written that a note of the statement was in or is in now (its space or whether it is a tag changed, or it was made or went
--      for good): the view is worked out again for those spaces and, when it changed, the workspace's membership epoch moves, in the same transaction. Whether a note
--      is in the trash no longer counts (1.), so a trash or a restore changes nothing. Stands aside while a snapshot or a merge is written (sync_import_active), as 218.
--      It first looks up the spaces whose deletion is written, in workspaces no snapshot or merge is writing (a partial index, spaces_written_deleted_idx), and
--      returns before it reads the statement's rows when there is none: a bundle of thousands of notes must not pay for a join of its rows on every statement
--      (measured: stampedBundleScale "5,000 new notes" timed out on Postgres with the join, and takes as long as without the trigger with this order).
--      The epoch is moved in SQL, so no realtime tick of it is sent from here: the write that changed the view records its own event, whose tick makes the client sync,
--      and that sync carries the new epoch.
--   3. the spaces already held are worked out again once under (1.), and where that changes one the workspace's epoch moves.
--
-- WHAT A SINGLE SERVER SEES: nothing, unless a space it shows deleted holds a note in its trash. That only a merge makes (a server that never took a bundle holds
-- none, unless a person trashed the last live note of a space a merge had kept): that space is shown again and its notes in the trash can be reached. The preview
-- below counts them.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run 218's spaces_show_deleted and content_nodes_left_kept_space again,
-- CREATE its trigger content_nodes_left_kept_space_update again; DROP TRIGGER content_nodes_space_view_insert, content_nodes_space_view_update,
-- content_nodes_space_view_delete ON content_nodes; DROP FUNCTION content_nodes_space_view(), spaces_show_deleted_again(uuid, uuid[]); DROP INDEX spaces_written_deleted_idx. The view (spaces.deleted_at) is then worked out by 218's rule at the next
-- merge. Nothing a person wrote is touched: spaces.written_deleted_at, the stamps and the notes stay as they are.
-- drill: no allowance needed. (3.) writes spaces.deleted_at, the view, only.
--
-- Read-only preview for the production database (SELECT only; counts only):
--   SELECT 'spaces shown deleted that a note in the trash shows again' AS part, count(*) FROM spaces s
--    WHERE s.written_deleted_at IS NOT NULL AND s.deleted_at IS NOT NULL
--      AND EXISTS (SELECT 1 FROM content_nodes c WHERE c.workspace_id = s.workspace_id AND c.space_id = s.id AND c.node_type <> 'class_tag')
--   UNION ALL
--   SELECT 'notes in the trash of those spaces (reachable again)', count(*) FROM content_nodes c JOIN spaces s ON s.id = c.space_id
--    WHERE s.written_deleted_at IS NOT NULL AND s.deleted_at IS NOT NULL AND c.node_type <> 'class_tag';
--   UNION ALL
--   SELECT 'spaces shown deleted with no deletion written (3. would show them again; 218 leaves none)', count(*) FROM spaces
--    WHERE deleted_at IS NOT NULL AND written_deleted_at IS NULL;
--   -- expected on a server that never took a bundle: 0, 0 and 0.

-- 1. the view: deleted only when no note at all is in the space
CREATE OR REPLACE FUNCTION spaces_show_deleted(p_ws uuid, p_ids uuid[]) RETURNS integer AS $$
DECLARE n integer;
BEGIN
  PERFORM set_config('onden.space_deleted_view', 'on', true);
  UPDATE spaces s SET deleted_at = v.shown
    FROM (SELECT x.id, CASE WHEN x.written_deleted_at IS NOT NULL AND NOT EXISTS (
                   SELECT 1 FROM content_nodes c WHERE c.workspace_id = x.workspace_id AND c.space_id = x.id AND c.node_type <> 'class_tag')
                 THEN x.written_deleted_at END AS shown
            FROM spaces x WHERE x.workspace_id = p_ws AND x.id = ANY(p_ids)) v
   WHERE s.id = v.id AND s.deleted_at IS DISTINCT FROM v.shown;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('onden.space_deleted_view', '', true);
  RETURN n;
END;
$$ LANGUAGE plpgsql;

-- 2. every write here that takes a note into or out of such a space: the view again, and the epoch when it changed
CREATE OR REPLACE FUNCTION spaces_show_deleted_again(p_ws uuid, p_ids uuid[]) RETURNS void AS $$
BEGIN
  IF NOT sync_import_active(p_ws) AND spaces_show_deleted(p_ws, p_ids) > 0 THEN
    UPDATE workspaces SET membership_epoch = membership_epoch + 1 WHERE id = p_ws;
  END IF;
END;
$$ LANGUAGE plpgsql;

-- the spaces whose deletion is written, looked up by every statement that writes notes (content_nodes_space_view): few, so a small partial index
CREATE INDEX IF NOT EXISTS spaces_written_deleted_idx ON spaces (id) WHERE written_deleted_at IS NOT NULL;

CREATE OR REPLACE FUNCTION content_nodes_space_view() RETURNS trigger AS $$
DECLARE
  v record;
  v_spaces uuid[];
BEGIN
  -- First, without reading the statement's rows: the spaces whose deletion is written, in workspaces not being written by a snapshot or a merge. Almost always none,
  -- and then the trigger is done before it reads the transition tables (a bundle of thousands of notes would otherwise read them on every statement).
  SELECT array_agg(s.id) INTO v_spaces FROM spaces s WHERE s.written_deleted_at IS NOT NULL AND NOT sync_import_active(s.workspace_id);
  IF v_spaces IS NULL THEN RETURN NULL; END IF;
  -- Then only the rows in one of those spaces, before or after (no join of the old and new rows: a write that leaves a note where it was works the view out again
  -- for nothing but its own space, which is cheap). Tags are not counted by the view; it decides that itself. One statement per event: each reads only the
  -- transition tables its event has.
  IF TG_OP = 'INSERT' THEN
    FOR v IN SELECT n.workspace_id AS ws, array_agg(DISTINCT n.space_id) AS ids FROM new_rows n WHERE n.space_id = ANY(v_spaces) GROUP BY n.workspace_id LOOP
      PERFORM spaces_show_deleted_again(v.ws, v.ids);
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR v IN SELECT o.workspace_id AS ws, array_agg(DISTINCT o.space_id) AS ids FROM old_rows o WHERE o.space_id = ANY(v_spaces) GROUP BY o.workspace_id LOOP
      PERFORM spaces_show_deleted_again(v.ws, v.ids);
    END LOOP;
  ELSE
    FOR v IN SELECT x.ws, array_agg(DISTINCT x.sp) AS ids
               FROM (SELECT o.workspace_id AS ws, o.space_id AS sp FROM old_rows o WHERE o.space_id = ANY(v_spaces)
                     UNION ALL SELECT n.workspace_id, n.space_id FROM new_rows n WHERE n.space_id = ANY(v_spaces)) x
              GROUP BY x.ws LOOP
      PERFORM spaces_show_deleted_again(v.ws, v.ids);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS content_nodes_left_kept_space_update ON content_nodes;
DROP FUNCTION IF EXISTS content_nodes_left_kept_space();
-- one trigger per event: a trigger with transition tables fires for one event only
CREATE OR REPLACE TRIGGER content_nodes_space_view_insert AFTER INSERT ON content_nodes
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION content_nodes_space_view();
CREATE OR REPLACE TRIGGER content_nodes_space_view_update AFTER UPDATE ON content_nodes
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION content_nodes_space_view();
CREATE OR REPLACE TRIGGER content_nodes_space_view_delete AFTER DELETE ON content_nodes
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION content_nodes_space_view();

-- 3. the spaces held: worked out again once under (1.)
DO $$
DECLARE w record;
BEGIN
  FOR w IN SELECT workspace_id AS ws, array_agg(id) AS ids FROM spaces WHERE written_deleted_at IS NOT NULL OR deleted_at IS NOT NULL GROUP BY workspace_id LOOP
    PERFORM spaces_show_deleted_again(w.ws, w.ids);
  END LOOP;
END $$;
