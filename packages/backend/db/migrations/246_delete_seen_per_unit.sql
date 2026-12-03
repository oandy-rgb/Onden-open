-- 246: a permanent delete says what it held of EACH unit of the row (issue #2212). Only replaces two functions: no table, index, trigger or row is added,
-- changed or deleted.
--
-- 1. sync_row_seen (what a delete's tombstone carries in `meta`, migrations 205 and 240) returns:
--      seen        a note: this node's progress (migration 240's sync_progress_seen: its own writes before this transaction, and of every other origin what it
--                  holds without a gap in every carried label). Any other table: nothing. It NO LONGER takes the row's largest number per origin: one number
--                  for the whole row says the deleter held writes it never held (a node can hold a later write of an origin to the title and not an earlier
--                  one to the body), and every node then ended that body write when the row was made again, with no conflict and no copy handed back.
--      seenByUnit  NEW. Per unit of the row other than `*` (field name), per origin, the highest number over the unit's stamp and other heads this node holds
--                  and what each of them had seen (`saw`; genesis names left out). Within one unit an origin's writes are a chain, so this is exact. The `saw`
--                  is what ends a value the deleter's write had replaced (the creation value a body edit overwrote does not come back as a head).
--      heads       unchanged (each field's own heads, as 205 wrote them).
--    The rule that reads it is ONE function, src/spine/stampedMerge/deleteSeen.ts deleteHadSeen: a write to unit U of origin O, number N, was seen by the delete
--    when N <= seen[O] or N <= seenByUnit[U][O]. Read there by store.ts droppedBySeen and the creation values a field follows, rows.ts fieldsOf, dbRows.ts
--    goneWithTheDelete (rows that hang on the note: `seen` only) and rules/trash.ts recoverLateEdits.
-- 2. sync_stamp_put_over (242's text word for word but for this): a creation made over a delete carries `seenByUnit` beside `seen` (an empty object when the
--    tombstone has none), as store.ts createRow does.
--
-- TOMBSTONES WRITTEN BEFORE THIS MIGRATION are not rewritten and not read differently: they have no `seenByUnit`, and their `seen` (the row's largest number per
-- origin, and for a note since 240 the progress too) is read by the same rule as before, as true of every unit of the row. That is exact for a tombstone written
-- by a node that had never taken another node's writes in a bundle: every write of every origin it names up to that number is its own (or a former id's of its
-- own, or a snapshot's, which is whole), so it held them all. The preview below counts the tombstones on the production database and shows that no bundle was
-- ever taken there. A node that HAS taken bundles under data shape 10 keeps the old reading for its old tombstones (the loss above can still happen for those);
-- data shape 11 (spine/syncDataShape.ts) refuses to exchange with a node of 10, so a node of 10 cannot misread a new tombstone.
--
-- Single server: a note's tombstone now carries less in `seen` and more in `seenByUnit`; nothing local reads either (droppedBySeen and the late-edit notices run
-- only on a merge, and a single server makes the same id again over its own tombstone, whose `seen` is its progress and covers its own writes).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run migration 240's sync_row_seen and 242's sync_stamp_put_over again;
-- tombstones written meanwhile keep their `seenByUnit` (nothing of 240 or 242 reads it) and a `seen` that is only the progress, which a node of data shape 10
-- would read as having seen LESS of the note's own units than the delete had: a write it held would come back beside the new creation as a conflict, never be
-- lost. (This header never spells the statement that defines a function: test/helpers/rerunMigration.ts finds the functions by that text.)
-- drill: no allowance needed. This migration writes no row of any table.
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on). Nothing is rewritten; these say how many old
-- tombstones there are and that they are exact (no bundle was ever taken: no other head anywhere, and no origin vouched for by a sender):
--
--   SELECT table_name, count(*) AS old_tombstones FROM sync_stamps WHERE field = '*' AND deleted AND meta ? 'seen' AND NOT meta ? 'seenByUnit' GROUP BY 1 ORDER BY 1;
--   SELECT count(*) AS creations_over_an_old_delete FROM sync_stamps WHERE field = '*' AND NOT deleted AND meta ? 'seen' AND NOT meta ? 'seenByUnit';
--   SELECT count(*) AS units_with_other_heads FROM (SELECT DISTINCT workspace_id, table_name, row_key, field FROM sync_stamp_heads) x;   -- expected 0
--   SELECT vouched_by, count(*) AS origins FROM sync_origins GROUP BY 1 ORDER BY 1;   -- which other origins this node holds anything of, and why

-- (1) What a delete of row (p_table, p_key) had seen, for its tombstone's `meta`. Runs BEFORE the row's field stamps go (the stamp triggers call it first).
CREATE OR REPLACE FUNCTION sync_row_seen(p_ws uuid, p_table text, p_key text) RETURNS jsonb AS $$
  WITH w AS (
    SELECT field, origin, seq, saw FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND origin <> 'genesis'
    UNION ALL SELECT field, origin, seq, saw FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND origin <> 'genesis'),
  u AS (SELECT DISTINCT field, origin, seq FROM w),
  held AS (
    SELECT field, origin, seq FROM u WHERE field <> '*'
    UNION ALL SELECT w.field, k.key, k.value::text::bigint FROM w CROSS JOIN LATERAL jsonb_each(w.saw) k WHERE w.field <> '*' AND k.key NOT LIKE 'genesis%'),
  by_unit AS (SELECT field, jsonb_object_agg(origin, m) AS s FROM (SELECT field, origin, max(seq) AS m FROM held GROUP BY field, origin) x GROUP BY field)
  SELECT jsonb_build_object(
    'seen', CASE WHEN p_table = 'content_nodes' THEN sync_progress_seen(p_ws, NULLIF(current_setting(sync_stamp_setting(p_ws), true), '')::jsonb) ELSE '{}'::jsonb END,
    'seenByUnit', COALESCE((SELECT jsonb_object_agg(field, s) FROM by_unit), '{}'::jsonb),
    'heads', COALESCE((SELECT jsonb_object_agg(field, hs) FROM (SELECT field, jsonb_agg(jsonb_build_array(origin, seq) ORDER BY origin, seq) AS hs FROM u GROUP BY field) y), '{}'::jsonb));
$$ LANGUAGE sql STABLE;

-- (2) Migration 242's sync_stamp_put_over, with a creation over a delete carrying `seenByUnit` beside `seen`; everything else as it was.
CREATE OR REPLACE FUNCTION sync_stamp_put_over(p_ws uuid, p_table text, p_key text, p_field text, p_deleted boolean, s jsonb, p_old text, p_old_known boolean, p_meta jsonb DEFAULT NULL) RETURNS void AS $$
DECLARE
  v_origin text := s->>'origin';
  v_seq bigint := (s->>'seq')::bigint;
  d record;
  h record;
  v_saw jsonb := '{}'::jsonb;
  v_meta jsonb;
  v_again boolean := false;
  v_prev_seen jsonb;
  v_prev_by_unit jsonb;
  v_win_deleted boolean := false;
  v_quiet boolean := p_field <> '*' AND COALESCE(current_setting('onden.stamp_quiet', true), '') = 'on'; -- this write is housekeeping: it does not count for `updated_at`
BEGIN
  IF sync_import_active(p_ws) THEN RETURN; END IF;
  SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field;
  IF FOUND THEN
    v_win_deleted := d.deleted;
    v_prev_seen := d.meta -> 'seen'; -- what a delete of this row had seen, carried by a creation that covers it
    v_prev_by_unit := d.meta -> 'seenByUnit'; -- and what it held of each unit of the row (absent on a tombstone written before this migration: read as nothing)
    IF d.origin = v_origin AND d.seq = v_seq THEN
      v_again := true; v_saw := d.saw; v_meta := d.meta; -- this transaction wrote the unit already: it has not seen itself
    ELSIF d.origin = 'genesis' THEN
      IF p_field = '*' THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash('j:{}'), 0);
      ELSIF p_old_known THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash(sync_content_text(p_old)), 0); END IF;
    ELSE
      v_saw := sync_saw_merge(d.saw, jsonb_build_object(d.origin, d.seq));
    END IF;
  ELSIF p_field <> '*' THEN
    -- no stamp of its own: the field was written together with its row and follows its creation
    SELECT * INTO d FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*';
    IF FOUND AND NOT (d.origin = v_origin AND d.seq = v_seq) THEN
      IF d.origin = 'genesis' THEN
        IF p_old_known THEN v_saw := jsonb_build_object('genesis:' || sync_genesis_hash(sync_content_text(p_old)), 0); END IF;
      ELSE
        -- what the creation gives a field has no saw of its own (the creation's saw speaks about the creation unit, README "跟著 `*` 的欄位"), only its stamp:
        -- the same state sawOf of the core is given (src/test/stampSaw.integration.test.ts compares the two)
        v_saw := jsonb_build_object(d.origin, d.seq);
      END IF;
    END IF;
    -- the row's creation can have other heads (two nodes made the same derived id): the field follows each of them, so a person's write has seen all of them.
    -- They are the creation's heads, not this field's: they stay. A holder's re-send (meta.resent) is no creation: nothing follows it, so it is not seen here
    -- (dbUnits.ts readUnit and rows.ts fieldsOf skip isResent the same way; stampSaw.integration.test.ts compares the two).
    FOR h IN SELECT * FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = '*' AND origin <> 'genesis'
                AND COALESCE(meta->>'resent', '') <> 'true' LOOP
      IF NOT (h.origin = v_origin AND h.seq = v_seq) THEN v_saw := sync_saw_merge(v_saw, jsonb_build_object(h.origin, h.seq)); END IF;
    END LOOP;
  END IF;
  -- a system job does not resolve a conflict nobody has looked at: its write has seen only the head the unit shows, and a `saw` cannot say that. A conflict is a
  -- head whose content differs from the winner's (unit.ts conflictsOf): a tombstone against a value, or another value; a head without its value is none. Where the
  -- write does not know the field's old value, every head with a value counts. A holder's re-send (meta.resent) is a copy of a creation that says nothing of its own:
  -- never one (unit.ts conflictsOf skips isResent the same way).
  IF COALESCE(s->>'system', '') = 'true' AND NOT v_again
     AND EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = p_field AND NOT x.valueless
                   AND COALESCE(x.meta->>'resent', '') <> 'true'
                   AND (x.deleted IS DISTINCT FROM v_win_deleted
                        OR (p_field <> '*' AND NOT x.deleted AND (NOT p_old_known OR x.value IS DISTINCT FROM p_old)))) THEN
    RAISE EXCEPTION 'sync_unit_in_conflict' USING ERRCODE = 'ON001';
  END IF;
  -- a write by this node has seen every head the unit had: they are replaced
  FOR h IN DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND field = p_field RETURNING * LOOP
    IF h.origin = 'genesis' THEN v_saw := sync_saw_merge(v_saw, jsonb_build_object('genesis:' || h.content_hash, 0));
    ELSIF NOT (h.origin = v_origin AND h.seq = v_seq) THEN v_saw := sync_saw_merge(v_saw, sync_saw_merge(h.saw, jsonb_build_object(h.origin, h.seq)));
    END IF;
  END LOOP;
  IF p_meta IS NOT NULL THEN v_meta := p_meta;
  ELSIF NOT v_again AND p_table = 'content_nodes' AND p_field = 'parent' AND p_old_known THEN v_meta := jsonb_build_object('from', p_old);
  ELSIF NOT v_again AND p_field = '*' AND NOT p_deleted AND v_prev_seen IS NOT NULL THEN
    v_meta := jsonb_build_object('seen', v_prev_seen, 'seenByUnit', COALESCE(v_prev_by_unit, '{}'::jsonb)); END IF;
  IF v_quiet THEN v_meta := COALESCE(v_meta, '{}'::jsonb) || '{"quiet": true}'::jsonb;
  ELSIF v_meta ? 'quiet' THEN v_meta := NULLIF(v_meta - 'quiet', '{}'::jsonb); END IF;
  INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta)
  VALUES (p_ws, p_table, p_key, p_field, v_origin, v_seq, (s->>'wall')::bigint, (s->>'counter')::int,
          s->>'author', NULLIF(s->>'device', '')::uuid, p_deleted, v_saw, v_meta)
  ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET
    origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall, hlc_counter = EXCLUDED.hlc_counter,
    author = EXCLUDED.author, device = EXCLUDED.device, deleted = EXCLUDED.deleted, saw = EXCLUDED.saw, meta = EXCLUDED.meta;
  IF p_table = 'content_nodes' AND NOT p_deleted AND NOT v_quiet AND p_field NOT IN ('*', 'sort', 'slug') THEN PERFORM sync_touch_updated_at(p_ws, p_key); END IF;
END;
$$ LANGUAGE plpgsql;
