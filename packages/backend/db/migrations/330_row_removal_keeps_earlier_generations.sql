-- 330: removing a row that hangs on a note ends only the generation of the note it is in (issue #3285; seed 829740 of stampedDbVsModel).
--
-- WHY. A note deleted for good and made again under its id is a new generation, and a write of a row hanging on it (an attribute, a tag, a position) that the
-- delete had not held stays as that earlier generation's rescue. sync_stamp_row_deleted (migration 303), removing such a row while its note is here, deleted the
-- stamps and heads of its fields of EVERY generation: removing the attribute on the new note also removed what another node had written on the old one, for good.
-- A row of its own already kept them (the branch below it): the two are one rule, so they are one branch now. A removal ends the generation its write is made in
-- (sync_write_gen: a row's own life, or its note's, and for a row on two notes the pair); of each unit the first write of another generation takes the stamp row.
--
-- sync_stamp_attribute_trigger (migration 223) had its own copy of the removal, with the same fault, and it is the one an attribute takes: its DELETE branch now
-- calls sync_stamp_row_deleted, so a removed row's stamps are ended in one place. It passes no notes (an attribute a purge takes is deleted as before, and the
-- purge stores the earlier generations back); during a merge it now leaves the stamps to the merge, as every other hanging row's trigger does.
--
-- WHAT IT DOES NOT CHANGE: the local clean-up of a note this node deletes for good (case 2: the purge stores the earlier generations back, dbRows.ts
-- keepWhatHangsOnOwnPurge); a merge; any product row or stored stamp. What was already deleted before this migration does not come back from this node.
--
-- Rolling back: migration 303's sync_stamp_row_deleted and migration 223's sync_stamp_attribute_trigger again (CREATE OR REPLACE from those files) and DELETE FROM schema_migrations
-- WHERE version = '330_row_removal_keeps_earlier_generations'. No data changes either way.

CREATE OR REPLACE FUNCTION sync_stamp_row_deleted(p_ws uuid, p_table text, p_key text, p_notes uuid[] DEFAULT NULL) RETURNS void AS $$
DECLARE v_seen jsonb; v_gen int; v_other int; f record; h record; v_keys text[] := sync_json_labels_of(p_table);
BEGIN
  IF sync_hangs_on_notes(p_table) > 0 THEN
    -- 1. a merge: what of a row that hangs on notes stays is the merge's (dbRows.ts)
    IF sync_import_active(p_ws) THEN RETURN; END IF;
    -- 2. this node deleted a note it hangs on for good: the local clean-up (every write of it here, the delete held)
    IF EXISTS (SELECT 1 FROM unnest(COALESCE(p_notes, '{}'::uuid[])) n WHERE n IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes c WHERE c.id = n)) THEN
      DELETE FROM sync_stamps WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key;
      DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key;
      RETURN;
    END IF;
  END IF;
  -- 3. a delete: `*` a tombstone with what the deleter held; the stamps of its fields and of its JSON columns' keys (labels `<table>.<column>`) of the generation
  -- it ends gone. Writes of other generations are not this delete's to end (they are those generations' rescue).
  v_seen := sync_row_seen(p_ws, p_table, p_key); -- before the fields' stamps go
  SELECT w.gen, w.gen_other INTO v_gen, v_other FROM sync_write_gen(p_ws, p_table, p_key, '*', true) w;
  DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key AND field NOT IN ('*', '*dismissed')
     AND gen = v_gen AND (v_other IS NULL OR gen_other IS NOT DISTINCT FROM v_other);
  FOR f IN DELETE FROM sync_stamps WHERE workspace_id = p_ws AND (table_name = p_table OR table_name = ANY(v_keys)) AND row_key = p_key AND field NOT IN ('*', '*dismissed')
              AND gen = v_gen AND (v_other IS NULL OR gen_other IS NOT DISTINCT FROM v_other) RETURNING table_name, field LOOP
    -- the unit's writes of other generations: the first of them in winner order takes the stamp row, with its value
    SELECT * INTO h FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = f.table_name AND row_key = p_key AND field = f.field
     ORDER BY (origin = 'genesis'), hlc_wall DESC, hlc_counter DESC, origin DESC, seq DESC LIMIT 1;
    IF FOUND THEN
      DELETE FROM sync_stamp_heads WHERE workspace_id = p_ws AND table_name = f.table_name AND row_key = p_key AND field = f.field AND origin = h.origin AND seq = h.seq;
      INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, kept_value, parts, gen, gen_other)
      VALUES (p_ws, f.table_name, p_key, f.field, h.origin, h.seq, h.hlc_wall, h.hlc_counter, h.author, h.device, h.deleted, h.saw, h.meta,
              CASE WHEN h.deleted THEN NULL WHEN h.valueless THEN '{"none": true}'::jsonb ELSE jsonb_build_object('text', h.value) END, h.parts, h.gen, h.gen_other);
    END IF;
  END LOOP;
  PERFORM sync_stamp_put_over(p_ws, p_table, p_key, '*', true, sync_stamp_current(p_ws), NULL, false, v_seen);
END;
$$ LANGUAGE plpgsql;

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
    IF NOT (value_changed OR OLD.value_type IS DISTINCT FROM NEW.value_type OR OLD.is_inheritable IS DISTINCT FROM NEW.is_inheritable) THEN
      RETURN NULL;
    END IF;
  END IF;
  s := sync_stamp_current(ws);
  IF op = 'INSERT' THEN
    PERFORM sync_stamp_put_over(ws, 'node_attributes', rkey, '*', false, s, NULL, false);
    IF attr = '_canvas_sections' THEN
      PERFORM sync_structure_put(ws, 'node_attributes', rkey, 'sections', NULL, NEW.value, s, false);
    END IF;
  ELSIF op = 'DELETE' THEN
    PERFORM sync_stamp_row_deleted(ws, 'node_attributes', rkey); -- the one place a removed row's stamps are ended
    IF attr = '_canvas_sections' THEN
      PERFORM sync_structure_put(ws, 'node_attributes', rkey, 'sections', OLD.value, NULL, s, false);
    END IF;
  ELSE
    IF value_changed THEN PERFORM sync_stamp_put_row(ws, 'node_attributes', rkey, 'value', false, s, OLD, 'value'); END IF;
    IF OLD.value_type IS DISTINCT FROM NEW.value_type THEN PERFORM sync_stamp_put_row(ws, 'node_attributes', rkey, 'type', false, s, OLD, 'value_type'); END IF;
    IF OLD.is_inheritable IS DISTINCT FROM NEW.is_inheritable THEN PERFORM sync_stamp_put_row(ws, 'node_attributes', rkey, 'inheritable', false, s, OLD, 'is_inheritable'); END IF;
    IF value_changed AND attr = '_canvas_sections' THEN
      PERFORM sync_structure_put(ws, 'node_attributes', rkey, 'sections', OLD.value, NEW.value, s, false);
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
