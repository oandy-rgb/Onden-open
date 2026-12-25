-- 337: the stamp of an attribute write or removal names the source that made it (`meta.source`), so a choice between two versions of a note's text can decide the attributes
-- that only follow it (two devices change one `stage:`, the person keeps a body, the attribute stays in two versions and every later system or AI write of it is
-- refused). The row's `source` names only the winner's version; each head now says its own.
--
-- WHAT IT CHANGES  sync_attribute_source_from_text, new: the sources whose value a note's text computed (spine/attributeSource.ts TEXT_ATTRIBUTE_SOURCES is the
--                  TypeScript side). sync_stamp_attribute_trigger, redefined: the stamp of a write carries {"source": the row's source}, and a row whose source
--                  changes stamps its value though the value is the same (the old stamp's meta is never rewritten: other devices may hold that write). The
--                  stamp of a removal carries the source the writer named in the transaction setting `onden.removal_source` (none named: none said). Nothing
--                  else of the trigger's behaviour changes, and no row is written by this migration. sync_stamp_heads_note_idx, new: the heads of one note,
--                  whose row_key is `<note id>` or `<note id>/<key>` (the primary key cannot find the latter; every save of a note asks: spine/noteConflicts.ts). Stamps from before name no source and count as a person's: a
--                  conflict among them is listed for the person, not decided by the text. A source a node does not know counts the same way.
-- Older nodes keep `meta` as it came and compare it only as part of the write's identity: merging does not read it, so the data shape is unchanged.
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: re-run the previous definition of sync_stamp_attribute_trigger; the marks stay, unread.
-- drill: no allowance needed. This migration writes no row.

CREATE INDEX IF NOT EXISTS sync_stamp_heads_note_idx ON sync_stamp_heads (workspace_id, table_name, (split_part(row_key, '/', 1)));

CREATE OR REPLACE FUNCTION sync_attribute_source_from_text(p_source text) RETURNS boolean AS $$
  SELECT p_source IN ('markdown', 'frontmatter');
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION sync_stamp_attribute_trigger() RETURNS trigger AS $$
DECLARE
  old_kept boolean := false;
  new_kept boolean := false;
  op text;
  ws uuid;
  rkey text;
  attr text;
  s jsonb;
  value_changed boolean := false;
  v_meta jsonb; -- {"source": …}: which source wrote this value (337)
  v_old text;
  v_known boolean := false;
  source_changed boolean := false; -- another source wrote it: a write of its own, though the value is the same
  v_removed_by text; -- which source removed the row, when the writer named it (337)
BEGIN
  IF TG_OP <> 'INSERT' THEN old_kept := sync_attribute_source_stamped(OLD.source); END IF;
  IF TG_OP <> 'DELETE' THEN new_kept := sync_attribute_source_stamped(NEW.source); END IF;
  IF NOT old_kept AND NOT new_kept THEN RETURN NULL; END IF;
  -- what this change is to the stamps: a source flip counts as made / removed
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND old_kept AND NOT new_kept) THEN op := 'DELETE';
  ELSIF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NOT old_kept AND new_kept) THEN op := 'INSERT';
  ELSE op := 'UPDATE'; END IF;
  IF op = 'DELETE' THEN
    ws := OLD.workspace_id; rkey := OLD.node_id::text || '/' || OLD.key; attr := OLD.key;
  ELSE
    ws := NEW.workspace_id; rkey := NEW.node_id::text || '/' || NEW.key; attr := NEW.key;
  END IF;
  IF op = 'UPDATE' THEN
    value_changed := OLD.value IS DISTINCT FROM NEW.value;
    source_changed := OLD.source IS DISTINCT FROM NEW.source;
    IF NOT (value_changed OR source_changed OR OLD.value_type IS DISTINCT FROM NEW.value_type OR OLD.is_inheritable IS DISTINCT FROM NEW.is_inheritable) THEN
      RETURN NULL;
    END IF;
  END IF;
  s := sync_stamp_current(ws);
  IF op <> 'DELETE' THEN v_meta := jsonb_build_object('source', NEW.source); END IF;
  IF op = 'INSERT' THEN
    PERFORM sync_stamp_put_over(ws, 'node_attributes', rkey, '*', false, s, NULL, false, v_meta);
    IF attr = '_canvas_sections' THEN
      PERFORM sync_structure_put(ws, 'node_attributes', rkey, 'sections', NULL, NEW.value, s, false);
    END IF;
  ELSIF op = 'DELETE' THEN
    PERFORM sync_stamp_row_deleted(ws, 'node_attributes', rkey); -- the one place a removed row's stamps are ended
    -- the removal says its source as a write does: for a delete the writer's `onden.removal_source` (unnamed: nobody can tell, so no text decides it),
    -- for a row that stops being stamped the source it now has
    v_removed_by := CASE WHEN TG_OP = 'DELETE' THEN NULLIF(current_setting('onden.removal_source', true), '') ELSE NEW.source END;
    IF v_removed_by IS NOT NULL THEN
      UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('source', v_removed_by)
       WHERE workspace_id = ws AND table_name = 'node_attributes' AND row_key = rkey AND field = '*' AND deleted AND origin = s->>'origin' AND seq = (s->>'seq')::bigint;
    END IF;
    IF attr = '_canvas_sections' THEN
      PERFORM sync_structure_put(ws, 'node_attributes', rkey, 'sections', OLD.value, NULL, s, false);
    END IF;
  ELSE
    IF value_changed OR source_changed THEN
      -- as sync_stamp_put_row reads the old value, with the mark
      IF sync_unit_at_genesis(ws, 'node_attributes', rkey, 'value')
         OR (COALESCE(s->>'system', '') = 'true' AND EXISTS (SELECT 1 FROM sync_stamp_heads x WHERE x.workspace_id = ws AND x.table_name = 'node_attributes' AND x.row_key = rkey AND x.field = 'value')) THEN
        v_old := OLD.value; v_known := true;
      END IF;
      PERFORM sync_stamp_put_over(ws, 'node_attributes', rkey, 'value', false, s, v_old, v_known, v_meta);
    END IF;
    IF OLD.value_type IS DISTINCT FROM NEW.value_type THEN PERFORM sync_stamp_put_row(ws, 'node_attributes', rkey, 'type', false, s, OLD, 'value_type'); END IF;
    IF OLD.is_inheritable IS DISTINCT FROM NEW.is_inheritable THEN PERFORM sync_stamp_put_row(ws, 'node_attributes', rkey, 'inheritable', false, s, OLD, 'is_inheritable'); END IF;
    IF value_changed AND attr = '_canvas_sections' THEN
      PERFORM sync_structure_put(ws, 'node_attributes', rkey, 'sections', OLD.value, NEW.value, s, false);
    END IF;
  END IF;
  -- a stamp this same transaction put before the source changed again (the row's creation) says the source the row ends with
  IF op <> 'DELETE' THEN
    UPDATE sync_stamps SET meta = jsonb_set(meta, '{source}', to_jsonb(NEW.source)) WHERE workspace_id = ws AND table_name = 'node_attributes' AND row_key = rkey
       AND field IN ('value', '*') AND origin = s->>'origin' AND seq = (s->>'seq')::bigint AND meta->>'source' <> NEW.source;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
