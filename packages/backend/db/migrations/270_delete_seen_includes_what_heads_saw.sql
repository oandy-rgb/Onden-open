-- 270: what a permanent delete had seen includes what the writes it held had seen (issue #2536; docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md
-- §2.6, §2.11 `purge`; spine/stampedMerge/life.ts `DeleteHeld`, unit.ts `sawOf`). Only replaces one function: no table, index, trigger or row changes.
--
-- WHAT CHANGES
--   sync_row_seen(ws, table, key)   a delete's `meta.seen` (one number per origin for the whole row) was, per origin, the largest of the row's own stamps and heads
--                                    and, for a note, this node's progress (migration 240). It left out what those writes had SEEN. The model says what a delete
--                                    held of a field is the `saw` a write made on top of the field's heads would carry (unit.ts sawOf: each head's stamp AND its
--                                    `saw`), so a write a head had replaced is held too. Without the `saw`s, a write the deleter held only through a later head
--                                    (it took the later write; the earlier one is no head any more) was held only if the deleter's progress of its origin covered
--                                    it, and progress stops below a write withheld from the deleter's scope (stampedBundle.ts upTo). A node that held the earlier
--                                    write and not the later one then judged it not held: since migration 264 it keeps it, value and all, as the row's rescue, and
--                                    the nodes that dropped it never take it again (stampedSawThreeNodes seed 883142: A's body edit, C's edit over it, B deleting
--                                    with progress of A below A's edit). Now each origin's number is also the largest that any of those writes had seen.
--                                    `heads` is unchanged. Every table's delete uses this function (migration 215's sync_stamp_row_deleted), so every table follows.
--
-- WHAT IT DOES NOT CHANGE: tombstones already written keep their `seen` (none came from a bundle: the transport switch is off, so no node holds a write another
-- node's delete should have ended). The data shape stays 18: a wider `seen` is what the shape already says a delete's `seen` is (what its node held), and a reader
-- of either form judges a write by the same rule (rows.ts deleteHeld, dbRescue.ts perField).
--
-- Read-only preview (SELECT only): nothing is rewritten; how many tombstones exist, none of which change.
--   SELECT count(*) AS tombstones FROM sync_stamps WHERE field = '*' AND deleted;
--
-- Rolling back in place (the sync layer is the only reader): run migration 240's sync_row_seen again, then
--   DELETE FROM schema_migrations WHERE version = '270_delete_seen_includes_what_heads_saw'.
-- Tombstones written meanwhile keep their wider `seen` (true of what their node held).
-- drill: no allowance needed. This migration writes no row of any table.

-- Migration 240's sync_row_seen, with what the row's stamps and heads had seen (`saws`) in each origin's number.
CREATE OR REPLACE FUNCTION sync_row_seen(p_ws uuid, p_table text, p_key text) RETURNS jsonb AS $$
  WITH u AS (
    SELECT field, origin, seq FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND origin <> 'genesis'
    UNION SELECT field, origin, seq FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key AND origin <> 'genesis'),
  saws AS (
    SELECT e.key AS origin, e.value::text::bigint AS seq
      FROM (SELECT saw FROM sync_stamps WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key
            UNION ALL SELECT saw FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = p_table AND row_key = p_key) x,
           jsonb_each(x.saw) e
     WHERE jsonb_typeof(e.value) = 'number'),
  progress AS (
    SELECT key AS origin, value::text::bigint AS seq FROM jsonb_each(CASE WHEN p_table = 'content_nodes'
      THEN sync_progress_seen(p_ws, NULLIF(current_setting(sync_stamp_setting(p_ws), true), '')::jsonb) ELSE '{}'::jsonb END)),
  seen AS (SELECT origin, seq FROM u UNION ALL SELECT origin, seq FROM saws UNION ALL SELECT origin, seq FROM progress)
  SELECT jsonb_build_object(
    'seen', COALESCE((SELECT jsonb_object_agg(origin, m) FROM (SELECT origin, max(seq) AS m FROM seen GROUP BY origin) x), '{}'::jsonb),
    'heads', COALESCE((SELECT jsonb_object_agg(field, hs) FROM (SELECT field, jsonb_agg(jsonb_build_array(origin, seq) ORDER BY origin, seq) AS hs FROM u GROUP BY field) y), '{}'::jsonb));
$$ LANGUAGE sql STABLE;
