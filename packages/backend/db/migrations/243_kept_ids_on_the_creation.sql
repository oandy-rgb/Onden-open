-- 243: an id a foreign key empties from a unit that follows its row's creation is kept on the creation's stamp, not on a copy of it; the row it names, when it is made
-- here again under that id, takes it back (stamped-sync, the merge core: src/spine/stampedMerge/README.md 「外鍵會清空的欄位」; issue #2157, the owner's decision on it,
-- and issue #1974 item 2, option 甲).
--
-- WHY. A unit with a foreign key that empties it (spine/stampedMerge/dbUnits.ts `clearedOnDelete`) keeps the id it names when the column cannot hold it (the row it names
-- is not on this node). Until now a unit that follows its row's creation got a stamp row of its own for that: a copy of the creation stamp (same origin and number, an
-- empty `saw`) carrying the id. Whether a node held that copy depended on whether the named row was on that node when the unit was stored: the node that wrote the row
-- (or holds the named note) had none, a node without the note had one, for ever (issue #2157: a focus record on a task the owner's node cannot read; README
-- 「接上傳輸前必須完成」 round 10, point 4: a parent deleted for good, its id made again). Two nodes holding the same writes held different stamps.
-- So the copy is never made: the id is kept on the row's `*` stamp (`kept_value` `{"refs": {<unit>: <the unit's text>}}`), which every node holding the row has alike.
-- `kept_value` is no part of what two nodes compare or send of a stamp (spine/snapshotSql.ts readStampsOf leaves it out for `*`; the digest never read it).
--
-- WHAT THIS ADDS / CHANGES
--   1. sync_kept_ref(ws, label, key, field, column, composite, named table): the text a unit that follows its creation keeps on `*` (NULL: none; the unit has a stamp
--      row of its own, which then says its value; or the row the id names is here, so the column is what to read). Every reader of a unit's value reads it over the column (spine/stampedMerge/dbUnits.ts unitTextsSql, readUnit; spine/snapshotTables.ts
--      keptRefColumnSql for what a bundle, a snapshot and the digest carry), so the value of the unit is the same on every node.
--   2. sync_kept_ref_put(ws, label, key, field, text): keep (or, text NULL, drop) that text on `*`. False when the row has no live `*` here.
--   3. sync_keep_emptied_id() (215) redefined: a unit with no stamp row of its own keeps the id with (2.), where 215 made the copy.
--   4. sync_restore_kept_ids() AFTER INSERT on the tables a kept id names (content_nodes, actors): every row of this node that keeps NEW's id, and is here with its column
--      empty, takes it back (the column; its kept id goes). An id on `*` counts only while the unit has no stamp row of its own, as (1.) reads it: a node that wrote
--      the unit since holds its value on that row, and the old id must not come back on that node alone. Whatever made the row (a person here, a bundle, a snapshot): the same rule on every node, so each node
--      works out the same result and no stamp is written (the stamp triggers stand aside for that one statement). `content_nodes.parent` is not taken back here:
--      a note put back under a note made again moves its subtree to that note's space and may change a published address (needs the owner's decision; README).
--   5. an index of the stamps that keep something, by workspace and label (4. looks there on every insert).
--   6. the copies already held: moved onto `*` (the stamp row goes). Production servers hold none (they never exchanged; a node filled from a snapshot of one neither).
--
-- WHAT A SINGLE SERVER SEES: nothing. A task line written from now on keeps one stamp row fewer for its paragraph row (7.); no route reads stamps. No route reads `kept_value`; a server that never took a bundle keeps no id (215: the trigger returns at once off an import, but for
-- a paragraph row whose note is gone, which goes with its note).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run 215's sync_keep_emptied_id again; DROP TRIGGER content_nodes_restore_kept_ids
-- ON content_nodes; DROP TRIGGER actors_restore_kept_ids ON actors; DROP TRIGGER sync_stamps_copy_of_creation_folded ON sync_stamps; DROP FUNCTION sync_stamp_copy_of_creation_folded(); DROP FUNCTION sync_restore_kept_ids(), sync_kept_ref_put(uuid, text, text, text, text),
-- sync_kept_ref(uuid, text, text, text, text, boolean, text); DROP INDEX sync_stamps_kept_idx. Ids moved by 6. stay on `*` (read by nothing once the readers are rolled back too).
-- drill: no allowance needed. 6. rewrites sync_stamps rows of ids kept by an exchange only; no note, title or body is touched.
--
-- Read-only preview for the production database (SELECT only; counts only):
--   SELECT 'copies of a creation stamp keeping an id (moved onto *)' AS part, count(*) FROM sync_stamps f JOIN sync_stamps s ON s.workspace_id = f.workspace_id
--      AND s.table_name = f.table_name AND s.row_key = f.row_key AND s.field = '*' AND NOT s.deleted AND s.origin = f.origin AND s.seq = f.seq
--    WHERE f.field <> '*' AND f.kept_value ? 'text' AND f.saw = '{}'::jsonb AND f.meta IS NULL AND NOT f.deleted;

CREATE OR REPLACE FUNCTION sync_kept_ref(p_ws uuid, p_label text, p_key text, p_field text, p_column text, p_composite boolean, p_names text) RETURNS text AS $$
  SELECT k.t FROM (
    SELECT s.kept_value -> 'refs' ->> p_field AS t FROM sync_stamps s
     WHERE s.workspace_id = p_ws AND s.table_name = p_label AND s.row_key = p_key AND s.field = '*' AND NOT s.deleted AND s.kept_value ? 'refs'
       AND NOT EXISTS (SELECT 1 FROM sync_stamps o WHERE o.workspace_id = p_ws AND o.table_name = p_label AND o.row_key = p_key AND o.field = p_field)) k
   CROSS JOIN LATERAL (SELECT (CASE WHEN p_composite THEN k.t::jsonb ->> p_column ELSE k.t END)::uuid AS id) n
   -- only while the row it names is not here: a row that is here and was not given back to the column is not hidden behind its id
   WHERE k.t IS NOT NULL
     AND NOT (p_names = 'content_nodes' AND EXISTS (SELECT 1 FROM content_nodes c WHERE c.id = n.id))
     AND NOT (p_names = 'actors' AND EXISTS (SELECT 1 FROM actors a WHERE a.id = n.id));
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION sync_kept_ref_put(p_ws uuid, p_label text, p_key text, p_field text, p_text text) RETURNS boolean AS $$
DECLARE v_kept jsonb;
BEGIN
  SELECT kept_value INTO v_kept FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_label AND row_key = p_key AND field = '*' AND NOT deleted;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_text IS NULL THEN
    IF v_kept IS NULL OR NOT COALESCE(v_kept -> 'refs' ? p_field, false) THEN RETURN true; END IF;
    v_kept := jsonb_set(v_kept, '{refs}', (v_kept -> 'refs') - p_field);
    IF v_kept -> 'refs' = '{}'::jsonb THEN v_kept := v_kept - 'refs'; END IF;
    IF v_kept = '{}'::jsonb THEN v_kept := NULL; END IF;
  ELSE
    v_kept := COALESCE(v_kept, '{}'::jsonb) || jsonb_build_object('refs', COALESCE(v_kept -> 'refs', '{}'::jsonb) || jsonb_build_object(p_field, p_text));
  END IF;
  UPDATE sync_stamps SET kept_value = v_kept WHERE workspace_id = p_ws AND table_name = p_label AND row_key = p_key AND field = '*' AND kept_value IS DISTINCT FROM v_kept;
  RETURN true;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sync_keep_emptied_id() RETURNS trigger AS $$
DECLARE e text; v_field text; v_col text; v_spec text; v_reft text; v_refc text; v_ref text; v_ws uuid; v_key text; v_gone boolean; v_old text; v_note uuid;
BEGIN
  v_ws := sync_column(OLD, TG_ARGV[2])::uuid;
  -- first what costs nothing: an emptying that IS stamped is a write of its own, so on the node that writes nothing is kept unless the row's stamps could not be
  -- written (its note is gone: one primary-key look-up). A person's「取消任務」 or a move to the top level returns here (review of PR #1853, round 10, point 1).
  IF NOT sync_import_active(v_ws) THEN
    IF TG_ARGV[3] = '' THEN RETURN NULL; END IF;
    -- the id taken first: sync_column is volatile, and a volatile call in the predicate is no index key (the scan stops at the first match, wherever it is)
    v_note := sync_column(OLD, TG_ARGV[3])::uuid;
    IF EXISTS (SELECT 1 FROM content_nodes c WHERE c.id = v_note) THEN RETURN NULL; END IF;
  END IF;
  v_key := sync_column(OLD, TG_ARGV[1]);
  FOREACH e IN ARRAY string_to_array(TG_ARGV[4], ',') LOOP
    v_field := split_part(e, ':', 1); v_col := split_part(e, ':', 2); v_spec := split_part(e, ':', 3); v_reft := split_part(e, ':', 4); v_refc := split_part(e, ':', 5);
    v_ref := sync_column(OLD, v_col);
    IF v_ref IS NULL OR sync_column(NEW, v_col) IS NOT NULL THEN CONTINUE; END IF;
    -- emptied by the foreign key (the row it names is gone), not written NULL by someone: one look-up on the named table's key, compared as its own type
    EXECUTE format('SELECT NOT EXISTS (SELECT 1 FROM %I WHERE %I = $1::%s)', v_reft, v_refc, (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = v_reft::regclass AND a.attname = v_refc))
      INTO STRICT v_gone USING v_ref;
    IF NOT v_gone THEN CONTINUE; END IF;
    v_old := sync_logged_value(OLD, v_field, v_spec);
    -- a unit with a stamp row of its own keeps the id there; one that follows its row's creation keeps it on `*` (no copy of the creation stamp: 243)
    IF EXISTS (SELECT 1 FROM sync_stamps WHERE workspace_id = v_ws AND table_name = TG_ARGV[0] AND row_key = v_key AND field = v_field) THEN
      UPDATE sync_stamps SET kept_value = jsonb_build_object('text', v_old)
       WHERE workspace_id = v_ws AND table_name = TG_ARGV[0] AND row_key = v_key AND field = v_field AND NOT deleted AND kept_value IS NULL;
    ELSE
      PERFORM sync_kept_ref_put(v_ws, TG_ARGV[0], v_key, v_field, v_old);
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- TG_ARGV[0]: the units whose column names a row of this table, 'table:label:field:column:spec' each, comma-separated (spec: the unit's columns, as the stamp trigger
-- names them; more than one is a composite whose text is the JSON object of its columns). Every such row is keyed by `id` and has `workspace_id`.
CREATE OR REPLACE FUNCTION sync_restore_kept_ids() RETURNS trigger AS $$
DECLARE e text; v_table text; v_label text; v_field text; v_col text; v_composite boolean; v_id text := NEW.id::text; v_ws uuid := NEW.workspace_id;
  v_setting text := 'onden.stamp_import_' || replace(NEW.workspace_id::text, '-', '_'); v_prev text; v_quiet boolean; r record; v_n int;
BEGIN
  -- nothing kept in this workspace by any of these units: one look-up on the partial index (the case of every insert on a server that never took a bundle)
  IF NOT EXISTS (SELECT 1 FROM sync_stamps s WHERE s.workspace_id = v_ws AND s.kept_value IS NOT NULL
                   AND s.table_name = ANY (SELECT split_part(x, ':', 2) FROM unnest(string_to_array(TG_ARGV[0], ',')) x)) THEN RETURN NULL; END IF;
  v_prev := current_setting(v_setting, true);
  v_quiet := sync_import_active(v_ws);
  FOREACH e IN ARRAY string_to_array(TG_ARGV[0], ',') LOOP
    v_table := split_part(e, ':', 1); v_label := split_part(e, ':', 2); v_field := split_part(e, ':', 3); v_col := split_part(e, ':', 4);
    v_composite := position('+' IN split_part(e, ':', 5)) > 0;
    FOR r IN SELECT s.row_key, s.field = '*' AS on_star FROM sync_stamps s
              WHERE s.workspace_id = v_ws AND s.table_name = v_label AND s.kept_value IS NOT NULL AND NOT s.deleted
                -- `*` keeps the unit's value only while the unit has no stamp row of its own (as sync_kept_ref reads it): once it has one, that row says the value
                AND ((s.field = '*' AND (CASE WHEN v_composite THEN ((s.kept_value -> 'refs' ->> v_field)::jsonb ->> v_col) ELSE s.kept_value -> 'refs' ->> v_field END) = v_id
                      AND NOT EXISTS (SELECT 1 FROM sync_stamps o WHERE o.workspace_id = v_ws AND o.table_name = v_label AND o.row_key = s.row_key AND o.field = v_field))
                  OR (s.field = v_field AND (CASE WHEN v_composite THEN ((s.kept_value ->> 'text')::jsonb ->> v_col) ELSE s.kept_value ->> 'text' END) = v_id)) LOOP
      -- the row is here with its column empty: it takes the id back, written by no one (the stamp triggers stand aside for this statement), as on every node
      IF NOT v_quiet THEN PERFORM set_config(v_setting, 'merge', true); END IF;
      EXECUTE format('UPDATE %I SET %I = $1::uuid WHERE id::text = $2 AND workspace_id = $3 AND %I IS NULL', v_table, v_col, v_col) USING v_id, r.row_key, v_ws;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF NOT v_quiet THEN PERFORM set_config(v_setting, COALESCE(v_prev, ''), true); END IF;
      -- a row that is not here (it went with its note) keeps what it kept: that is the record of its value
      IF v_n = 0 THEN CONTINUE; END IF;
      IF r.on_star THEN PERFORM sync_kept_ref_put(v_ws, v_label, r.row_key, v_field, NULL);
      ELSE UPDATE sync_stamps SET kept_value = NULL WHERE workspace_id = v_ws AND table_name = v_label AND row_key = r.row_key AND field = v_field;
      END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE INDEX IF NOT EXISTS sync_stamps_kept_idx ON sync_stamps (workspace_id, table_name) WHERE kept_value IS NOT NULL;

CREATE OR REPLACE TRIGGER content_nodes_restore_kept_ids AFTER INSERT ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_restore_kept_ids('focus_sessions:focus_sessions:session:task_id:task_id+started_at+ended_at+note+updated_at,block_nodes:block_nodes:task:task_id:task_id,block_nodes:block_nodes:detached:detached_note_id:detached_note_id+detached_tags,rss_subscriptions:rss_subscriptions:auto_tag:auto_tag_id:auto_tag_id,rss_subscriptions:rss_subscriptions:default_parent:default_parent_id:default_parent_id');
CREATE OR REPLACE TRIGGER actors_restore_kept_ids AFTER INSERT ON actors FOR EACH ROW
  EXECUTE FUNCTION sync_restore_kept_ids('spaces:spaces:owner:owner_actor_id:owner_actor_id');

-- 7. a field written in the transaction that made its row (a paragraph row linked to its task note in one transaction: README 「段落列與它的任務在同一個交易裡建立時…」)
-- is stamped by sync_stamp_put_over with the creation's own stamp and an empty `saw`: a copy of the creation stamp. The node that takes the row folds it into the
-- creation (the field follows `*`, storeUnit); so does the node that writes it now, the same rule on both sides. Only a local write (a merge writes what it decided);
-- not beside another head (then the stamp row carries the heads), and not a stamp that keeps a value or says something of its own (`meta`).
CREATE OR REPLACE FUNCTION sync_stamp_copy_of_creation_folded() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM sync_stamps c WHERE c.workspace_id = NEW.workspace_id AND c.table_name = NEW.table_name AND c.row_key = NEW.row_key AND c.field = '*'
               AND NOT c.deleted AND c.origin = NEW.origin AND c.seq = NEW.seq)
     AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads h WHERE h.workspace_id = NEW.workspace_id AND h.table_name = NEW.table_name AND h.row_key = NEW.row_key AND h.field = NEW.field) THEN
    DELETE FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = NEW.field;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER sync_stamps_copy_of_creation_folded AFTER INSERT OR UPDATE ON sync_stamps FOR EACH ROW
  WHEN (NEW.field <> '*' AND NEW.saw = '{}'::jsonb AND NEW.meta IS NULL AND NOT NEW.deleted AND NEW.kept_value IS NULL)
  EXECUTE FUNCTION sync_stamp_copy_of_creation_folded();

-- 6. the copies already held, moved onto `*`
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT f.workspace_id, f.table_name, f.row_key, f.field, f.kept_value ->> 'text' AS t FROM sync_stamps f
             JOIN sync_stamps s ON s.workspace_id = f.workspace_id AND s.table_name = f.table_name AND s.row_key = f.row_key AND s.field = '*' AND NOT s.deleted
                               AND s.origin = f.origin AND s.seq = f.seq
            WHERE f.field <> '*' AND f.kept_value ? 'text' AND f.saw = '{}'::jsonb AND f.meta IS NULL AND NOT f.deleted
              AND (f.table_name, f.field) IN (('content_nodes', 'parent'), ('spaces', 'owner'), ('block_nodes', 'task'), ('block_nodes', 'detached'),
                                               ('rss_subscriptions', 'auto_tag'), ('rss_subscriptions', 'default_parent'), ('focus_sessions', 'session'))
              AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads h WHERE h.workspace_id = f.workspace_id AND h.table_name = f.table_name AND h.row_key = f.row_key AND h.field = f.field) LOOP
    DELETE FROM sync_stamps WHERE workspace_id = r.workspace_id AND table_name = r.table_name AND row_key = r.row_key AND field = r.field;
    PERFORM sync_kept_ref_put(r.workspace_id, r.table_name, r.row_key, r.field, r.t);
  END LOOP;
END $$;
