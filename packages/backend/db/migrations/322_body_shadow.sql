-- 322: the shadow mode of the Eg-walker route, step 2 batches 1 and 2 (docs/architecture/proposals/eg-walker-step2-2026-12-20.md §3 and §4)
--
-- WHY
--   Before the merge people see is ever changed, run the replay (services/bodyReplay) beside it on this server's own saves and count how often the two agree,
--   and check that every row of the edit log (migration 307) still turns its parent's text into its version's. Nothing a person sees changes.
--
-- WHAT THIS ADDS (both this node's own observations: never synced, exported or backed up; no text, no edit, only keys, hashes, codes and counts)
--   body_shadow_edit_checks   one row per row of note_body_edits that has been checked, with what the check found (services/bodyShadow/checkLog.ts).
--                             Cascades from the edit: a note deleted for good takes its marks with its edits.
--   body_shadow_merges        one row per save that merged two writers' texts (services/nodeUpdate.ts). `outcome` NULL: waiting to be replayed by the
--                             background job (services/bodyShadow/merges.ts); else `computed` or the reason it could not be. Cascades from the note (and so from its workspace).
--   body_shadow_record_merge  the save's one statement: an error in it is caught in its own block and leaves the save as it was; it waits at most 200 ms for
--                             a lock (a cancelled statement is the one error no block catches: it would fail the save).
--
-- WHAT THIS CONVERTS: nothing. TIME: DDL only.
--
-- Read-only preview: nothing to preview (two empty tables).
--
-- Rolling back in place (nothing else reads them):
--   DROP FUNCTION IF EXISTS body_shadow_record_merge(uuid, text, text, text, boolean);
--   DROP TABLE IF EXISTS body_shadow_merges; DROP TABLE IF EXISTS body_shadow_edit_checks;
--   DELETE FROM schema_migrations WHERE version = '322_body_shadow';

CREATE TABLE IF NOT EXISTS body_shadow_edit_checks (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  note_id uuid NOT NULL,
  version_key text NOT NULL,
  -- ok: an `exact` edit gives its version's text; not_exact: a `merged` edit fits its parent (its result is not the version's text, so no more can be
  -- checked); unfit: it does not fit its parent; mismatch: an `exact` edit gives another text; error: it could not be checked. NULL: being checked.
  outcome text CHECK (outcome IN ('ok', 'not_exact', 'unfit', 'mismatch', 'error')),
  -- counted before the row is read, so a row that takes the process down with it is not read for ever
  attempts smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, version_key),
  FOREIGN KEY (note_id, version_key) REFERENCES note_body_edits (note_id, version_key) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS body_shadow_edit_checks_workspace_idx ON body_shadow_edit_checks (workspace_id);

CREATE TABLE IF NOT EXISTS body_shadow_merges (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- the one foreign key: a note goes with its workspace, and these rows with the note (a second key on the workspace would be checked in every merged save)
  note_id uuid NOT NULL REFERENCES content_nodes(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  -- the version this save made (NULL: the merge stored nothing)
  writer_key text,
  -- the text the writer said it started from, the text the server held, and whether the merge people see (甲) found lines both had changed
  base_hash text NOT NULL,
  head_hash text NOT NULL,
  jia_conflict boolean NOT NULL,
  attempts smallint NOT NULL DEFAULT 0,
  outcome text,
  -- filled when `computed`: the two results' hashes; whether both branches touched one paragraph (NULL: the text is too long to cut into paragraphs);
  -- whether each result left a code fence or $$ block open when neither input did (NULL: an input already had one open);
  -- how the edits of the two branches were made (typed only if all of them were)
  jia_hash text,
  yi_hash text,
  same boolean,
  same_block boolean,
  jia_unpaired boolean,
  yi_unpaired boolean,
  source text,
  UNIQUE (note_id, writer_key)
);
CREATE INDEX IF NOT EXISTS body_shadow_merges_waiting_idx ON body_shadow_merges (id) WHERE outcome IS NULL;

-- Called inside a save, so it must neither fail it nor hold it. Its errors are caught here, a lock waited for longer than lock_timeout included (55P03);
-- a cancelled statement (statement_timeout, 57014) is not caught by OTHERS, which is why the wait is kept far under it.
CREATE OR REPLACE FUNCTION body_shadow_record_merge(p_note uuid, p_writer text, p_base_hash text, p_head_hash text, p_conflict boolean) RETURNS void AS $$
DECLARE
  added bigint;
BEGIN
  -- a merge that stored nothing, from a text this note already has a merge from, is the same old text sent again
  IF p_writer IS NULL THEN -- nested: an IF holding a subquery runs it as a statement even when the first test is false
    IF EXISTS (SELECT 1 FROM body_shadow_merges WHERE note_id = p_note AND base_hash = p_base_hash) THEN
      RETURN;
    END IF;
  END IF;
  INSERT INTO body_shadow_merges (note_id, writer_key, base_hash, head_hash, jia_conflict, outcome)
  VALUES (p_note, p_writer, p_base_hash, p_head_hash, p_conflict, CASE WHEN p_writer IS NULL THEN 'not_saved' END)
  ON CONFLICT (note_id, writer_key) DO NOTHING
  RETURNING id INTO added;
  -- the ceiling of the waiting merges (the browser-only version has no job that takes them): the last 10,000 ids or so, swept every hundredth merge
  -- so that the other saves run no second statement
  IF added % 100 = 0 THEN
    DELETE FROM body_shadow_merges WHERE outcome IS NULL AND id <= added - 10000;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'body_shadow_merge_not_recorded: % (%) on note %', SQLERRM, SQLSTATE, p_note;
END;
$$ LANGUAGE plpgsql SET lock_timeout = '200ms';
