-- 336: a row's `updated_at` counts only the writes of the generation the row is in (test/stampedUpdatedAtGeneration.integration.test.ts).
--
-- WHY. sync_updated_at_wall (migrations 232, 235) took the newest counting stamp of a row whatever generation it was written in. A write made in a note's earlier
-- generation that its permanent delete had not seen is kept beside the note made again (its rescue) and is no edit of the note as it is. The merge asks for the
-- function only when a write of the shown generation comes in (dbRows.ts storeTable `counts`), so whether such a kept write moved `updated_at` followed the order the
-- bundles came in: a node that took it alone left the column, a node that took it together with the note made again counted it. Two nodes with the same stamps
-- showed different times (public CI, PROPS_SEED=1549546375 of stampedBundleTwoProcess: "A and B: digest"). Migration 314 is the same rule for a note's name.
--
-- WHAT. sync_updated_at_wall reads the stamps of the generation a write of the row is made in now (sync_write_gen, migration 262, the one place that says it: a row's
-- own life, or the lives of the one or two notes it hangs on). sync_touch_row_updated_at (migration 295) looks for the stamp of `touched` in the same generation.
-- Nothing else of either changes.
--
-- WHAT IT DOES NOT CHANGE: no stored value is rewritten (the value a kept write took the place of is not stored anywhere); such a row's `updated_at` follows
-- the rule again at its next counting write. The shape of the data stays 42: what travels and what the merge decides are the same, `updated_at` is worked out on each node.
--
-- Rolling back: migration 235's sync_updated_at_wall and migration 295's sync_touch_row_updated_at again (CREATE OR REPLACE from those files) and DELETE FROM
-- schema_migrations WHERE version = '336_updated_at_of_its_generation'. No data changes either way.

CREATE OR REPLACE FUNCTION sync_updated_at_wall(p_ws uuid, p_table text, p_key text) RETURNS bigint AS $$
  WITH l AS (SELECT CASE p_table WHEN 'content_nodes' THEN ARRAY['content_nodes', 'content_nodes.tag_schema'] WHEN 'function_refs' THEN ARRAY['function_refs', 'function_refs.config']
                                  ELSE ARRAY[p_table] END AS labels),
       here AS MATERIALIZED (SELECT gen, gen_other FROM sync_write_gen(p_ws, p_table, p_key, '', false))
  SELECT max(w) FROM (
    SELECT s.hlc_wall AS w FROM sync_stamps s, l, here h WHERE s.workspace_id = p_ws AND s.table_name = ANY(l.labels) AND s.row_key = p_key AND s.origin <> 'genesis' AND s.field NOT IN ('*', 'sort', 'slug')
       AND COALESCE(s.meta->>'quiet', '') <> 'true' AND s.gen = h.gen AND s.gen_other IS NOT DISTINCT FROM h.gen_other
    UNION ALL SELECT s.hlc_wall FROM sync_stamp_heads s, l, here h WHERE s.workspace_id = p_ws AND s.table_name = ANY(l.labels) AND s.row_key = p_key AND s.origin <> 'genesis' AND s.field NOT IN ('*', 'sort', 'slug')
       AND COALESCE(s.meta->>'quiet', '') <> 'true' AND s.gen = h.gen AND s.gen_other IS NOT DISTINCT FROM h.gen_other) x
$$ LANGUAGE sql STABLE;

-- Migration 295's function, with the generation of the stamp of `touched`.
CREATE OR REPLACE FUNCTION sync_touch_row_updated_at(p_ws uuid, p_table text, p_key text, p_else timestamptz DEFAULT NULL) RETURNS void AS $$
DECLARE v_wall bigint := sync_updated_at_wall(p_ws, p_table, p_key); v_at timestamptz; v_touched timestamptz;
BEGIN
  v_at := CASE WHEN v_wall IS NOT NULL AND v_wall > 0 THEN to_timestamp(v_wall / 1000.0) ELSE p_else END;
  IF p_table = 'content_nodes' AND v_wall IS NOT NULL AND v_wall > 0 THEN
    SELECT n.touched_at INTO v_touched FROM content_nodes n
     WHERE n.id = p_key::uuid AND n.workspace_id = p_ws
       AND EXISTS (SELECT 1 FROM sync_stamps st WHERE st.workspace_id = p_ws AND st.table_name = 'content_nodes' AND st.row_key = p_key AND st.field = 'touched'
                      AND st.hlc_wall = v_wall AND st.origin <> 'genesis' AND COALESCE(st.meta->>'quiet', '') <> 'true' AND st.gen = sync_note_gen(p_ws, p_key::uuid));
    IF v_touched IS NOT NULL THEN v_at := v_touched; END IF;
  END IF;
  IF v_at IS NULL THEN RETURN; END IF;
  -- this write of the column is the rule's own: the triggers that read a write of it stand aside (else a row with no counting stamp would be put back and forth for ever)
  PERFORM set_config('onden.updated_at_touch', 'on', true);
  IF p_table IN ('content_nodes', 'function_refs', 'block_nodes') THEN
    EXECUTE format('UPDATE %I SET updated_at = $3 WHERE id = $2::uuid AND workspace_id = $1 AND updated_at IS DISTINCT FROM $3', p_table) USING p_ws, p_key, v_at;
  ELSIF p_table = 'node_attributes' THEN
    UPDATE node_attributes SET updated_at = v_at WHERE node_id = split_part(p_key, '/', 1)::uuid AND key = substr(p_key, 38) AND workspace_id = p_ws AND updated_at IS DISTINCT FROM v_at;
  ELSIF p_table = 'node_positions' THEN
    UPDATE node_positions SET updated_at = v_at WHERE node_id = split_part(p_key, '/', 1)::uuid AND surface = substr(p_key, 38) AND workspace_id = p_ws AND updated_at IS DISTINCT FROM v_at;
  ELSIF p_table = 'actor_module_settings' THEN -- "<actor id>/<tag id>"; the workspace is the tag's
    UPDATE actor_module_settings SET updated_at = v_at WHERE tag_id = right(p_key, 36)::uuid AND actor_id = left(p_key, length(p_key) - 37) AND updated_at IS DISTINCT FROM v_at;
  END IF;
  PERFORM set_config('onden.updated_at_touch', '', true);
END;
$$ LANGUAGE plpgsql;
