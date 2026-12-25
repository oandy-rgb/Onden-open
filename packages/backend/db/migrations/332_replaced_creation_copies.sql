-- 332: a copy of a creation's value goes with its creation (issue #2756; stampedMerge/README 「照抄建立的標記跟著那一次建立」).
--
-- A field that follows its row's creation has no stamp of its own. A node that does not hold the row keeps the creation's values as copies on field stamps (the
-- creation's origin and number, an empty `saw`). Once a later write of `*` had seen that creation — the row made again, or removed — the copy is nobody's
-- value: the merge never shows it (rows.ts `staleCreation`) and writes the unit back without it; a local write of `*` left it, so this drops it there. Left behind, it was sent without its creation and the door
-- refused the whole package ("one write says it wrote 1 parts and the package holds 2"); beside a row made again, it also named the old value as the field's.
-- Copies a database already holds are not removed here (deleting data needs the owner's word, docs/agents/migrations.md rule 4): the next write of `*` takes them.

CREATE OR REPLACE FUNCTION sync_stamp_replaced_copies_dropped() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NULL; END IF; -- a merge writes what it decided
  WITH star AS (
    SELECT saw, gen, gen_other FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = '*'
    UNION ALL
    SELECT saw, gen, gen_other FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND table_name = NEW.table_name AND row_key = NEW.row_key AND field = '*'
  ), heads AS (
    DELETE FROM sync_stamp_heads c WHERE c.workspace_id = NEW.workspace_id AND c.table_name = NEW.table_name AND c.row_key = NEW.row_key AND c.field NOT IN ('*', '*dismissed')
      AND c.saw = '{}'::jsonb AND c.meta IS NULL AND NOT c.deleted AND c.origin <> 'genesis'
      AND EXISTS (SELECT 1 FROM star s WHERE s.gen = c.gen AND s.gen_other IS NOT DISTINCT FROM c.gen_other AND (s.saw ->> c.origin)::bigint >= c.seq)
  )
  -- a stamp row with a head beside it that stays is kept: the heads are stored and sent with it
  DELETE FROM sync_stamps c WHERE c.workspace_id = NEW.workspace_id AND c.table_name = NEW.table_name AND c.row_key = NEW.row_key AND c.field NOT IN ('*', '*dismissed')
    AND c.saw = '{}'::jsonb AND c.meta IS NULL AND NOT c.deleted AND c.origin <> 'genesis'
    AND EXISTS (SELECT 1 FROM star s WHERE s.gen = c.gen AND s.gen_other IS NOT DISTINCT FROM c.gen_other AND (s.saw ->> c.origin)::bigint >= c.seq)
    AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads h WHERE h.workspace_id = c.workspace_id AND h.table_name = c.table_name AND h.row_key = c.row_key AND h.field = c.field
      AND NOT (h.saw = '{}'::jsonb AND h.meta IS NULL AND NOT h.deleted AND h.origin <> 'genesis'
        AND EXISTS (SELECT 1 FROM star s WHERE s.gen = h.gen AND s.gen_other IS NOT DISTINCT FROM h.gen_other AND (s.saw ->> h.origin)::bigint >= h.seq)));
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
-- a `*` that has seen nothing (a row made for the first time) replaces nothing: it costs nothing
CREATE OR REPLACE TRIGGER sync_stamps_replaced_copies_dropped
  AFTER INSERT OR UPDATE OF origin, seq, saw ON sync_stamps FOR EACH ROW
  WHEN (NEW.field = '*' AND NEW.saw <> '{}'::jsonb)
  EXECUTE FUNCTION sync_stamp_replaced_copies_dropped();
