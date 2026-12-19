-- 307: the edit log of a note's text, one row per version of its body (note_body_edits)
-- (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2 and §4 batch 1; the owner's answers of 2026-12-13, §7: UTF-16 positions, one row per
-- version, writes from outside the editor stored too and marked as worked out, the parent found by the hash of its text for now).
--
-- WHY
--   Step 1 of the route the owner chose on 2026-11-15 (body-history-merge-2026-11-14.md §9): before the transport is switched on, start keeping how each
--   version of a note's text was made, so a later merge (Eg-walker) has the edits to replay. The merge stays what it is; nothing reads this table yet,
--   and it is not carried (spine/syncClasses.json: separate, not carried yet), so the data shape does not change.
--
-- WHAT THIS ADDS
--   note_body_edits        (note_id, version_key) → the version this edit MADE (a body version, foreign key ON DELETE CASCADE: a note deleted for good
--                           takes its versions and so its edits with it, on every node; no clean-up of its own), `parent_keys` the version(s) it was made on,
--                           `parent_by`, `source`, `lands`, and `ops` [[pos, del, ins], …] in UTF-16 code units of the parent's text (services/bodyEdits.ts).
--                           `gen` is its version's generation (migration 266), filled by note_body_edit_gen_fill; an edit naming another is refused (OD266).
--   sync_clock.body_edit_misses   this node's count of body versions it minted (updated, restored, set aside) and recorded no edit for, checked at COMMIT
--                           (note_body_edit_check): counted, never refused (the edit log must not fail a save), 0 on every production path
--                           (services/bodyEdits.ts countBodyEditMisses; the tests assert it, the server logs it at boot). A version made when the note was
--                           created, or the first one of a note this node holds (a note received without its history, a tag's first description), has
--                           its whole text and needs no edit; a received or merged version is minted elsewhere (note_version_exempt).
--
--   note_body_edits_record(workspace, note, stored hash, candidates)   the usual save's edit in one statement (services/bodyEdits.ts recordBodyEdits): this
--                           transaction's one body version without an edit, its text the one stored, gets the edit of the first candidate (a text the
--                           writer may have started from: its hash and the edit worked out from it) that is a version of the note; 'done', or 'none' (no
--                           such version), or 'general' (anything else: the program's general path decides), or 'failed' (an error, caught in the
--                           function's own block, so the save goes on; the commit check counts the version).
--
-- WHAT THIS CONVERTS: nothing. Versions made before this migration have no edit (the log starts now); no row of another table is written.
-- TIME: DDL only.
--
-- Read-only preview: nothing to preview (an empty table and a column of zeros).
--
-- Rolling back in place (nothing reads the table):
--   DROP TRIGGER IF EXISTS note_versions_have_body_edit ON note_versions; DROP FUNCTION IF EXISTS note_body_edit_check();
--   DROP TABLE IF EXISTS note_body_edits; DROP FUNCTION IF EXISTS note_body_edit_gen_fill();
--   ALTER TABLE sync_clock DROP COLUMN IF EXISTS body_edit_misses; DELETE FROM schema_migrations WHERE version = '307_note_body_edits';

CREATE TABLE IF NOT EXISTS note_body_edits (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  note_id uuid NOT NULL,
  -- only a body version has an edit (a drawing's versions do not): the constant lets the foreign key name note_versions' key
  unit text NOT NULL DEFAULT 'body' CHECK (unit = 'body'),
  version_key text NOT NULL,
  gen integer NOT NULL DEFAULT 0,
  parent_keys text[] NOT NULL,
  -- editor: the writer named the version (batch 2); hash: the version holding the text the writer started from; latest: that text was no version,
  -- so the note's latest version, and the ops from its text
  parent_by text NOT NULL CHECK (parent_by IN ('editor', 'hash', 'latest')),
  source text NOT NULL CHECK (source IN ('typed', 'derived', 'system')),
  lands text NOT NULL CHECK (lands IN ('exact', 'merged')),
  ops jsonb NOT NULL,
  PRIMARY KEY (note_id, version_key),
  FOREIGN KEY (note_id, unit, version_key) REFERENCES note_versions (note_id, unit, version_key) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS note_body_edits_workspace_idx ON note_body_edits (workspace_id);

-- An edit is of its version's generation: filled from the version (one rule, migration 266's), and one that names another is refused.
CREATE OR REPLACE FUNCTION note_body_edit_gen_fill() RETURNS trigger AS $$
DECLARE v_gen int;
BEGIN
  SELECT v.gen INTO v_gen FROM note_versions v WHERE v.note_id = NEW.note_id AND v.unit = NEW.unit AND v.version_key = NEW.version_key;
  IF v_gen IS NULL THEN RETURN NEW; END IF; -- no such version: the foreign key refuses it
  IF NEW.gen IS NULL OR NEW.gen = 0 THEN
    NEW.gen := v_gen;
  ELSIF NEW.gen <> v_gen THEN
    RAISE EXCEPTION 'an edit of generation % of a version of generation % is not stored', NEW.gen, v_gen USING ERRCODE = 'OD266';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS note_body_edits_gen_fill ON note_body_edits;
CREATE TRIGGER note_body_edits_gen_fill BEFORE INSERT ON note_body_edits FOR EACH ROW EXECUTE FUNCTION note_body_edit_gen_fill();

ALTER TABLE sync_clock ADD COLUMN IF NOT EXISTS body_edit_misses bigint NOT NULL DEFAULT 0;

-- At COMMIT: a body version this node minted in an ordinary root write (not when the note was created) has its edit. Counted otherwise, with a
-- WARNING naming the note (the version still stands: the save is not refused).
CREATE OR REPLACE FUNCTION note_body_edit_check() RETURNS trigger AS $$
DECLARE s jsonb;
BEGIN
  IF note_version_exempt(NEW.workspace_id) IS NOT NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = NEW.note_id AND v.unit = NEW.unit AND v.version_key = NEW.version_key) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM note_body_edits e WHERE e.note_id = NEW.note_id AND e.version_key = NEW.version_key) THEN RETURN NULL; END IF;
  -- the first version of the note this node holds (none of this generation from before this transaction: a note received without its history, a tag's
  -- first description) holds its whole text and is where a replay starts, as a `created` one is
  s := NULLIF(current_setting(sync_stamp_setting(NEW.workspace_id), true), '')::jsonb;
  IF NOT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = NEW.note_id AND v.unit = 'body' AND v.gen = NEW.gen AND v.kind <> 'set_aside'
                   AND NOT EXISTS (SELECT 1 FROM note_version_positions p WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key
                                      AND p.origin = s->>'origin' AND p.seq = (s->>'seq')::bigint)) THEN RETURN NULL; END IF;
  UPDATE sync_clock SET body_edit_misses = body_edit_misses + 1 WHERE workspace_id = NEW.workspace_id;
  RAISE WARNING 'note_body_edit_missing: version % of note % has no edit (services/bodyEdits.ts recordBodyEdits)', NEW.version_key, NEW.note_id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET enable_seqscan = off;

DROP TRIGGER IF EXISTS note_versions_have_body_edit ON note_versions;
CREATE CONSTRAINT TRIGGER note_versions_have_body_edit AFTER INSERT ON note_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.unit = 'body' AND NEW.kind IN ('updated', 'restored', 'set_aside') AND NEW.version_key LIKE 's:%')
  EXECUTE FUNCTION note_body_edit_check();

-- The usual save's edit in one statement (see WHAT THIS ADDS). Its EXCEPTION block is a subtransaction: an error undoes only what it wrote.
-- `enable_seqscan = off` (here and on the commit check): every lookup names a key (the note, a version key, a content hash), so it takes the index
-- whatever the statistics say. Without it a table analyzed while small is read whole, on every save, and a plan cached then stays (PGlite has no
-- autovacuum): one save in a workspace grown by 2,000 notes read about 6,000 more rows of note_versions (versionCommitCost.integration.test.ts).
CREATE OR REPLACE FUNCTION note_body_edits_record(p_ws uuid, p_note uuid, p_stored_hash text, p_candidates jsonb) RETURNS text AS $$
DECLARE s jsonb; pos record; v record; one record; n int := 0; c jsonb; k text;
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
    SELECT nv.version_key INTO k FROM note_versions nv
     WHERE nv.note_id = p_note AND nv.content_hash = c->>'hash' AND nv.unit = 'body' AND nv.gen = one.gen AND nv.kind <> 'set_aside' AND nv.version_key <> one.version_key
     ORDER BY COALESCE(nv.clock_wall, 0) DESC, nv.clock_counter DESC NULLS LAST, nv.at DESC, nv.ordinal DESC LIMIT 1;
    IF k IS NOT NULL THEN
      INSERT INTO note_body_edits (workspace_id, note_id, version_key, gen, parent_keys, parent_by, source, lands, ops)
      VALUES (p_ws, p_note, one.version_key, one.gen, ARRAY[k], 'hash', c->>'source', c->>'lands', c->'ops');
      RETURN 'done';
    END IF;
  END LOOP;
  RETURN 'general';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'note_body_edit_not_recorded: % (%) on note %', SQLERRM, SQLSTATE, p_note;
  RETURN 'failed';
END;
$$ LANGUAGE plpgsql SET enable_seqscan = off;
