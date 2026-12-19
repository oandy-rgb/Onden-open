-- 316: the usual save's edit is recorded in one statement also when the writer named the version it started from
-- (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §4 batch 2; services/bodyEdits.ts recordBodyEdits)
--
-- WHY
--   Migration 307's note_body_edits_record writes the usual save's edit in one statement: the transaction's one body version without an edit, its text the one
--   stored, gets the edit of the first candidate (a text the writer may have started from) that is a version of the note. A save that names the version it
--   started from (the editor's PATCH `based_on_version`, batch 2) left that path and went through the program's general one (a savepoint and about six
--   statements): batch 2 sends the name with every editor save, so every editor save paid for it (+5 statements and, measured by the same method as batch 1's
--   table, the edit log's share of a 5 KB save went from 2.6% to 7.4%, past the 5% the batch is held to).
--
-- WHAT THIS CHANGES
--   note_body_edits_record(workspace, note, stored hash, candidates)  the same function with the same arguments. A candidate may carry `version`: the version the
--                           writer named as the one that holds the candidate's text. The function takes it, with `parent_by = 'editor'`, when it is a version of this
--                           note, of the generation of the version being recorded, not a text set aside, not that version itself, and its content hash is the
--                           candidate's; when it is none of these the candidate is found by its hash as before. Exactly what the general path does for a named
--                           version (services/bodyEdits.ts writeBodyEdits), in the same order: the named version of the first candidate, then each candidate by its hash.
--                           A candidate without `version` (every caller before this migration, and every save that names nothing) behaves as before.
--
-- WHAT THIS CONVERTS: nothing. No table, no row. The function is replaced; a program that does not send `version` gets what 307's gave.
-- TIME: DDL only.
--
-- Rolling back in place: run 307_note_body_edits.sql's definition of note_body_edits_record again, then remove this migration's row
--   (version '316_note_body_edits_record_names_version') from schema_migrations.

CREATE OR REPLACE FUNCTION note_body_edits_record(p_ws uuid, p_note uuid, p_stored_hash text, p_candidates jsonb) RETURNS text AS $$
DECLARE s jsonb; pos record; v record; one record; n int := 0; c jsonb; k text; how text;
BEGIN
  s := NULLIF(current_setting(sync_stamp_setting(p_ws), true), '')::jsonb;
  IF s IS NULL THEN RETURN 'none'; END IF;
  -- every lookup below names a whole key (the transaction's positions of this note; a version by its primary key; an edit by its primary key;
  -- a parent by its content: note_versions_content_idx, then the note), so it reads the rows it names and no more, however long the note's history is
  FOR pos IN SELECT p.version_key FROM note_version_positions p
              WHERE p.note_id = p_note AND p.unit = 'body' AND p.origin = s->>'origin' AND p.seq = (s->>'seq')::bigint AND p.workspace_id = p_ws LOOP
    SELECT nv.version_key, nv.kind, nv.gen, nv.content_hash INTO v FROM note_versions nv
     WHERE nv.note_id = p_note AND nv.unit = 'body' AND nv.version_key = pos.version_key;
    CONTINUE WHEN NOT FOUND OR v.version_key NOT LIKE 's:%' OR v.kind NOT IN ('updated', 'restored', 'set_aside');
    CONTINUE WHEN EXISTS (SELECT 1 FROM note_body_edits e WHERE e.note_id = p_note AND e.version_key = pos.version_key);
    n := n + 1;
    IF n > 1 THEN RETURN 'general'; END IF;
    one := v;
  END LOOP;
  IF n = 0 THEN RETURN 'none'; END IF;
  IF one.kind = 'set_aside' OR one.content_hash IS DISTINCT FROM p_stored_hash THEN RETURN 'general'; END IF;
  FOR c IN SELECT x FROM jsonb_array_elements(p_candidates) x LOOP
    k := NULL; how := 'hash';
    IF c->>'version' IS NOT NULL THEN
      -- the version the writer named: a version of this note's text in this generation holding the candidate's text (a primary-key look-up)
      SELECT nv.version_key INTO k FROM note_versions nv
       WHERE nv.note_id = p_note AND nv.unit = 'body' AND nv.version_key = c->>'version' AND nv.gen = one.gen
         AND nv.content_hash = c->>'hash' AND nv.kind <> 'set_aside' AND nv.version_key <> one.version_key;
      IF k IS NOT NULL THEN how := 'editor'; END IF;
    END IF;
    IF k IS NULL THEN
      SELECT nv.version_key INTO k FROM note_versions nv
       WHERE nv.note_id = p_note AND nv.content_hash = c->>'hash' AND nv.unit = 'body' AND nv.gen = one.gen AND nv.kind <> 'set_aside' AND nv.version_key <> one.version_key
       ORDER BY COALESCE(nv.clock_wall, 0) DESC, nv.clock_counter DESC NULLS LAST, nv.at DESC, nv.ordinal DESC LIMIT 1;
    END IF;
    IF k IS NOT NULL THEN
      INSERT INTO note_body_edits (workspace_id, note_id, version_key, gen, parent_keys, parent_by, source, lands, ops)
      VALUES (p_ws, p_note, one.version_key, one.gen, ARRAY[k], how, c->>'source', c->>'lands', c->'ops');
      RETURN 'done';
    END IF;
  END LOOP;
  RETURN 'general';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'note_body_edit_not_recorded: % (%) on note %', SQLERRM, SQLSTATE, p_note;
  RETURN 'failed';
END;
$$ LANGUAGE plpgsql SET enable_seqscan = off;
