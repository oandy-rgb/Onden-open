-- 338: the copies of a creation's value that a database already holds are removed (issue #2756; decided by the owner, PR #3204).
--
-- DELETES DATA (docs/agents/migrations.md rule 4; the owner said yes, 2026-12-25): rows of sync_stamps and sync_stamp_heads only, the stamps of copies nobody's
-- value: no column of any note, value, tag, card or pointer changes. The value such a copy kept (`kept_value` / `value`) is never shown by the merge (stampedMerge/
-- rows.ts `staleCreation`) and was what made a node's change bundle be refused whole ("one write says it wrote 1 parts and the package holds 2"). 332 dropped such
-- copies only on the next write of `*`; this runs the same rule once over every row.
--
-- What a replaced copy is, in one place (sync_stamp_is_replaced_copy): a field's stamp or head with an empty `saw`, no `meta`, not a removal, not genesis, that a
-- `*` of its row and of its own generation(s) has seen (`saw` covers it). The trigger uses the same function from now on (its step 1 is 335's text). Three kinds
-- that 332's own condition would also take are kept (when in doubt, keep):
--   a key of a JSON column (`<label>:<key>`): only more careful, no behaviour changes, since such keys have no `*` under their table name and neither rule reached them.
--   the body of a note: its heads are what a note with two versions shows.
--   a copy whose creation is still a live `*` of the row. NOT the same as 332/333 inside the trigger: sync_stamp_put_over writes the new `*` before it takes the
--   replaced `*` head, so that creation still looks live here and its copy stays (seen by writing the stamp tables directly; no product path was found to reach it).
--
-- The merge has the same rule for a row that hangs on notes, also while the row is not shown (the first half of stampedMerge/rows.ts `copyEnded`, data shape 43;
-- its second half, a copy ending with a creation that a delete of the note held, is in the merge only). Both are needed:
-- this migration alone leaves a node that removes a value unable to name the copies cleared here, and that rule alone leaves the copies a database already holds.
--
-- To go back: migrations only go forward, and the removed stamps cannot be made again from what stays. Restore the backup taken before the upgrade
-- (scripts/upgrade.sh rollback; docs/agents/deploy.md「回滾」); an older image refuses to start on a database that has this migration. The trigger's earlier text
-- is in 335 (run its CREATE OR REPLACE of that function again; it does not bring the removed rows back).

CREATE OR REPLACE FUNCTION sync_stamp_is_replaced_copy(p_ws uuid, p_table text, p_key text, p_field text, p_origin text, p_seq bigint, p_saw jsonb, p_meta jsonb,
    p_deleted boolean, p_gen int, p_gen_other int) RETURNS boolean AS $$
  SELECT p_field NOT IN ('*', '*dismissed') AND strpos(p_field, ':') = 0 AND NOT (p_table = 'content_nodes' AND p_field = 'body')
    AND p_saw = '{}'::jsonb AND p_meta IS NULL AND NOT p_deleted AND p_origin <> 'genesis'
    AND EXISTS (
      SELECT 1 FROM (
        SELECT saw, gen, gen_other FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*'
        UNION ALL SELECT saw, gen, gen_other FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*') s
       WHERE s.gen = p_gen AND s.gen_other IS NOT DISTINCT FROM p_gen_other AND (s.saw ->> p_origin)::bigint >= p_seq)
    AND NOT EXISTS (
      SELECT 1 FROM (
        SELECT origin, seq, deleted FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*'
        UNION ALL SELECT origin, seq, deleted FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*') c
       WHERE c.origin = p_origin AND c.seq = p_seq AND NOT c.deleted)
$$ LANGUAGE sql STABLE;

-- Drop the replaced copies of one row; returns how many stamps and heads went.
CREATE OR REPLACE FUNCTION sync_replaced_copies_drop(p_ws uuid, p_table text, p_key text) RETURNS int AS $$
DECLARE v_heads int; v_stamps int;
BEGIN
  DELETE FROM sync_stamp_heads c WHERE c.workspace_id = p_ws AND c.table_name = p_table AND c.row_key = p_key
    AND sync_stamp_is_replaced_copy(p_ws, p_table, p_key, c.field, c.origin, c.seq, c.saw, c.meta, c.deleted, c.gen, c.gen_other);
  GET DIAGNOSTICS v_heads = ROW_COUNT;
  -- a stamp row with a head beside it that stays is kept: the heads are stored and sent with it (the replaced heads went above, so any head left stays)
  DELETE FROM sync_stamps c WHERE c.workspace_id = p_ws AND c.table_name = p_table AND c.row_key = p_key
    AND sync_stamp_is_replaced_copy(p_ws, p_table, p_key, c.field, c.origin, c.seq, c.saw, c.meta, c.deleted, c.gen, c.gen_other)
    AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads h WHERE h.workspace_id = p_ws AND h.table_name = p_table AND h.row_key = p_key AND h.field = c.field);
  GET DIAGNOSTICS v_stamps = ROW_COUNT;
  RETURN v_heads + v_stamps;
END;
$$ LANGUAGE plpgsql;

-- 335's trigger function, with its step 2 calling the function above
CREATE OR REPLACE FUNCTION sync_stamp_replaced_copies_dropped() RETURNS trigger AS $$
DECLARE r record; w record; v_saw jsonb; v_kept boolean; v_remade boolean := false;
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NULL; END IF; -- a merge writes what it decided
  -- (OLD is there on an update only)
  IF TG_OP = 'UPDATE' THEN
    v_remade := OLD.deleted AND NOT NEW.deleted AND OLD.gen = NEW.gen AND OLD.gen_other IS NOT DISTINCT FROM NEW.gen_other AND sync_hangs_on_notes(NEW.table_name) > 0;
  END IF;
  -- 1. a row made again over its removal writes its values
  IF v_remade THEN
    FOR r IN
      WITH tombstones AS (
        SELECT COALESCE(OLD.meta -> 'seen', '{}'::jsonb) AS seen
        UNION ALL SELECT COALESCE(x.meta -> 'seen', '{}'::jsonb) FROM sync_stamp_heads x WHERE x.workspace_id = NEW.workspace_id AND x.table_name = NEW.table_name
          AND x.row_key = NEW.row_key AND x.field = '*' AND x.deleted AND x.gen = NEW.gen AND x.gen_other IS NOT DISTINCT FROM NEW.gen_other
      ), seen AS (
        SELECT e.key AS field, e.value AS saw FROM tombstones t, jsonb_each(t.seen) e
      ), held AS (
        SELECT field FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key
        UNION SELECT field FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key
      )
      -- a field of the row's own columns (a key of a JSON column is stamped by its own trigger and named `<label>:<key>`)
      SELECT f.field FROM (SELECT field FROM seen UNION SELECT field FROM held) f WHERE f.field NOT IN ('*', '*dismissed') AND strpos(f.field, ':') = 0
    LOOP
      SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) INTO v_saw FROM (
        SELECT e.key AS k, max(e.value::text::bigint) AS v FROM (
          SELECT COALESCE(OLD.meta -> 'seen' -> r.field, '{}'::jsonb) AS saw
          UNION ALL SELECT COALESCE(x.meta -> 'seen' -> r.field, '{}'::jsonb) FROM sync_stamp_heads x WHERE x.workspace_id = NEW.workspace_id AND x.table_name = NEW.table_name
            AND x.row_key = NEW.row_key AND x.field = '*' AND x.deleted AND x.gen = NEW.gen AND x.gen_other IS NOT DISTINCT FROM NEW.gen_other
        ) s, jsonb_each(s.saw) e GROUP BY e.key) m;
      -- and the creations the new `*` has seen (sync_stamp_put_over decided which: those the removals had): the values they gave go with them, also a copy of
      -- one that arrives from elsewhere later. A later write of the same node has a higher number, so it is not covered by its creation's
      FOR w IN SELECT origin, seq, content_hash FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = '*'
                 AND NOT deleted AND gen = NEW.gen AND gen_other IS NOT DISTINCT FROM NEW.gen_other AND origin <> 'genesis' AND NOT (origin = NEW.origin AND seq = NEW.seq)
                 AND sync_saw_holds(NEW.saw, origin, seq, content_hash) LOOP
        v_saw := sync_saw_merge(v_saw, jsonb_build_object(w.origin, w.seq));
      END LOOP;
      v_kept := false;
      -- the writes of the field's generation this node holds: its stamp row (its value is kept on it, the row not having been here), then the other heads
      FOR w IN SELECT true AS own, origin, seq, NULL::text AS content_hash FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name
                  AND row_key = NEW.row_key AND field = r.field AND gen = NEW.gen AND gen_other IS NOT DISTINCT FROM NEW.gen_other AND NOT (origin = NEW.origin AND seq = NEW.seq)
               UNION ALL SELECT false, origin, seq, content_hash FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name
                  AND row_key = NEW.row_key AND field = r.field AND gen = NEW.gen AND gen_other IS NOT DISTINCT FROM NEW.gen_other LOOP
        IF sync_saw_holds(v_saw, w.origin, w.seq, w.content_hash) THEN
          DELETE FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = r.field
            AND origin = w.origin AND seq = w.seq AND NOT w.own;
        ELSE
          v_kept := true;
        END IF;
      END LOOP;
      CONTINUE WHEN v_saw = '{}'::jsonb AND NOT v_kept; -- nothing was seen and nothing stands beside the new value: it follows the creation
      -- the stamp row taken below is kept unless this write has seen it, and it has seen only writes of its own generation
      PERFORM sync_stamp_row_kept_as_head(NEW.workspace_id, NEW.table_name, NEW.row_key, r.field, NULL)
        FROM sync_stamps c WHERE c.workspace_id = NEW.workspace_id AND c.table_name = NEW.table_name AND c.row_key = NEW.row_key AND c.field = r.field
          AND NOT (c.origin = NEW.origin AND c.seq = NEW.seq)
          AND NOT (c.gen = NEW.gen AND c.gen_other IS NOT DISTINCT FROM NEW.gen_other AND sync_saw_holds(v_saw, c.origin, c.seq, NULL));
      INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw)
      VALUES (NEW.workspace_id, NEW.table_name, NEW.row_key, r.field, NEW.origin, NEW.seq, NEW.hlc_wall, NEW.hlc_counter, NEW.author, NEW.device, false, v_saw)
      ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET
        origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall, hlc_counter = EXCLUDED.hlc_counter, author = EXCLUDED.author,
        device = EXCLUDED.device, deleted = false, saw = EXCLUDED.saw, meta = NULL, kept_value = NULL;
    END LOOP;
  END IF;
  -- 2. the copies of a creation this write replaces (332, the one definition of them above)
  PERFORM sync_replaced_copies_drop(NEW.workspace_id, NEW.table_name, NEW.row_key);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- every row that holds what could be a copy, once
SELECT sum(sync_replaced_copies_drop(r.workspace_id, r.table_name, r.row_key)) FROM (
  SELECT workspace_id, table_name, row_key FROM sync_stamps WHERE field NOT IN ('*', '*dismissed') AND saw = '{}'::jsonb AND meta IS NULL AND NOT deleted AND origin <> 'genesis'
  UNION
  SELECT workspace_id, table_name, row_key FROM sync_stamp_heads WHERE field NOT IN ('*', '*dismissed') AND saw = '{}'::jsonb AND meta IS NULL AND NOT deleted AND origin <> 'genesis'
) r;
