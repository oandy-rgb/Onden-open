-- 266: every version of a note says which generation of the note it was made in (`note_versions.gen`)
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §5 「#1988 合進去之後要改什麼」 point 2, §7 batch 6).
--
-- WHY
--   A note deleted for good takes its versions with it (the cascade of migration 220), and made again under the same id it is a new generation (migration 262).
--   A version made on another node before that node heard of the delete is a version of the EARLIER generation: stored here under the same note id it would show as
--   an earlier version of the new note, a text the new note never had. The generation tells the two apart.
--
-- WHAT THIS ADDS
--   note_versions.gen              integer ≥ 1, NOT NULL (default 0, which the trigger below replaces): the note's generation (sync_note_gen, migration 262) when the version was made.
--   note_version_gen_fill()        BEFORE INSERT on note_versions, the one place the rule is:
--                                    a version with no generation (the column's default 0, or NULL) is this node's own (spine/noteVersions.ts recordVersion, spine/importedHistory.ts, the version
--                                    functions of migration 231): it gets the generation its note is in now;
--                                    a version that names one (a version another node made, carried by the history layer of a snapshot or a bundle) is stored only
--                                    when that is the generation its note is in here. Any other is refused (OD266): an earlier generation's version never becomes
--                                    one of the new note. The history layer that receives versions leaves such a version out first (its `skipped`, the same as a
--                                    version of a note deleted for good); this check is what holds whatever path writes the row.
--   The version's key does not change: a `s:` key names the write that made it, so two generations never mint the same one (§2.9).
--
-- WHAT THIS CONVERTS: every version stored now is of the generation its note is in now (the cascade took the versions of every earlier one), so each gets
--   sync_note_gen of its note, once per note (a temporary table, then one UPDATE). No other table is written; nothing that is shown changes.
-- TIME: one pass over note_versions; on production (a few thousand versions) under a second. The data shape of replicated data does not change for this column
--   (note_versions is not carried yet: spine/syncClasses.json); SYNC_DATA_SHAPE_VERSION 20 is for the refusal of a system note's permanent delete (services/nodeTrash.ts).
--
-- Read-only preview (SELECT only; run it BEFORE upgrading): how many versions, and of how many notes, the pass writes.
-- preview:begin
-- BEGIN READ ONLY;
-- SELECT count(*) AS versions, count(DISTINCT note_id) AS notes FROM note_versions;
-- ROLLBACK;
-- preview:end
--
-- Rolling back in place (nothing reads the column but the trigger):
--   DROP TRIGGER IF EXISTS note_versions_gen_fill ON note_versions; DROP FUNCTION IF EXISTS note_version_gen_fill();
--   ALTER TABLE note_versions DROP COLUMN IF EXISTS gen;
--   DELETE FROM schema_migrations WHERE version = '266_note_version_generations';

ALTER TABLE note_versions ADD COLUMN IF NOT EXISTS gen integer;

CREATE TEMP TABLE sync_266_note_gen AS
  SELECT v.workspace_id, v.note_id, sync_note_gen(v.workspace_id, v.note_id) AS gen
    FROM (SELECT DISTINCT workspace_id, note_id FROM note_versions WHERE gen IS NULL) v;
UPDATE note_versions v SET gen = g.gen FROM sync_266_note_gen g WHERE v.workspace_id = g.workspace_id AND v.note_id = g.note_id AND v.gen IS NULL;
DROP TABLE sync_266_note_gen;

ALTER TABLE note_versions ALTER COLUMN gen SET NOT NULL;
ALTER TABLE note_versions ALTER COLUMN gen SET DEFAULT 0;
ALTER TABLE note_versions DROP CONSTRAINT IF EXISTS note_versions_gen_positive;
ALTER TABLE note_versions ADD CONSTRAINT note_versions_gen_positive CHECK (gen >= 1);

CREATE OR REPLACE FUNCTION note_version_gen_fill() RETURNS trigger AS $$
DECLARE
  now_gen int := sync_note_gen(NEW.workspace_id, NEW.note_id);
BEGIN
  IF NEW.gen IS NULL OR NEW.gen = 0 THEN
    NEW.gen := now_gen;
  ELSIF NEW.gen <> now_gen THEN
    RAISE EXCEPTION 'a version of generation % of a note that is in generation % here is not stored', NEW.gen, now_gen USING ERRCODE = 'OD266';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS note_versions_gen_fill ON note_versions;
CREATE TRIGGER note_versions_gen_fill BEFORE INSERT ON note_versions FOR EACH ROW EXECUTE FUNCTION note_version_gen_fill();
