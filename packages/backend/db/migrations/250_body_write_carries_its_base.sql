-- 250: a note's body write says what it was written FROM. The stamp of a `body` unit (content_nodes.markdown) carries `meta.base`: the SHA-256 hex of the text
-- the write was made from, the same base the writer's own event records in domain_events.base_hash (migration 162: the editor's merge base when the save named
-- one, else the text it replaced). A node that takes the write by change bundle records that base on its event (spine/receivedEvents.ts), instead of "not known"
-- (own-node transport proposal §2.12.5, batch 4b; stampedMerge/README 「接上傳輸前必須完成」).
--
--   sync_body_base_meta(ws, key, s, old)   the `meta` of a body write: {"base": <hex>}, or {"base": null} for a write its event says has no base (a note's first
--                                          version). The base is the transaction setting onden.body_base_<note id>, which the event of the write set (db.ts
--                                          insertEvent: the base it recorded, 'none' for no base); without one (a write made before its event, or with none) the
--                                          hash of the text the row held before, the base migration 162 names for a write that names none.
--                                          NULL when this transaction already wrote the unit: sync_stamp_put_over then keeps the first write's meta, so the base
--                                          is the text before the transaction.
--   sync_stamp_put_row                     migration 240's text, but a `body` write passes that meta to sync_stamp_put_over (which keeps `quiet` beside it).
--
-- Only a write of the body itself carries it: a creation's text travels with its `*` (a first version has no base), and a merge or a snapshot stands the
-- trigger aside (sync_import_active) and keeps the meta it took. A body stamp written before this migration has no base; a receiver records "not known" for it,
-- as before. The meta is part of the write (stampedMerge/unit.ts Cell.meta): it travels as it is and is never compared, so nothing merges differently.
-- The shape of replicated data changes (what a body stamp's `meta` says): spine/syncDataShape.ts SYNC_DATA_SHAPE_VERSION.
--
-- WHAT A SINGLE SERVER SEES: nothing. The base is one more key in the stamp row of each later body save (64 characters); no table, no read, no event changes.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run migration 240's sync_stamp_put_row again, then
-- DROP FUNCTION sync_body_base_meta(uuid, text, jsonb, text). The bases already written stay in the stamps' meta and say nothing to an older reader.
-- drill: no allowance needed. This migration writes no row of any table.
--
-- Nothing to preview on the production database: only functions change, no existing row is rewritten (a stamp written before keeps its meta).

CREATE OR REPLACE FUNCTION sync_body_base_meta(p_ws uuid, p_key text, s jsonb, p_old_text text) RETURNS jsonb AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM sync_stamps WHERE workspace_id = p_ws AND table_name = 'content_nodes' AND row_key = p_key AND field = 'body'
                              AND origin = s->>'origin' AND seq = (s->>'seq')::bigint)
    THEN NULL
    ELSE (SELECT jsonb_build_object('base', CASE WHEN b.v = 'none' THEN NULL
                                                  ELSE COALESCE(b.v, encode(sha256(convert_to(COALESCE(p_old_text, ''), 'UTF8')), 'hex')) END)
            FROM (SELECT NULLIF(current_setting('onden.body_base_' || replace(p_key, '-', '_'), true), '') AS v) b)
  END;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION sync_stamp_put_row(p_ws uuid, p_table text, p_key text, p_field text, p_deleted boolean, s jsonb, p_old_row anyelement, p_column text) RETURNS void AS $$
DECLARE
  v_old text;
  v_known boolean := false;
  v_meta jsonb;
BEGIN
  IF (p_table = 'content_nodes' AND p_field = 'parent') OR sync_unit_at_genesis(p_ws, p_table, p_key, p_field)
     OR (COALESCE(s->>'system', '') = 'true'
         AND EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = p_ws AND x.table_name = p_table AND x.row_key = p_key AND x.field = p_field)) THEN
    v_old := sync_logged_value(p_old_row, p_field, p_column); v_known := true;
  END IF;
  IF p_table = 'content_nodes' AND p_field = 'body' THEN
    v_meta := sync_body_base_meta(p_ws, p_key, s, sync_logged_value(p_old_row, p_field, p_column));
  END IF;
  PERFORM sync_stamp_put_over(p_ws, p_table, p_key, p_field, p_deleted, s, v_old, v_known, v_meta);
END;
$$ LANGUAGE plpgsql;
