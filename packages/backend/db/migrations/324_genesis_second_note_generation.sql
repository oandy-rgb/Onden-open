-- 324: a genesis stamp of a row that hangs on two notes says the second note's generation too
--
-- WHY
--   Migration 262's sync_stamp_gen_fill gave a genesis stamp `gen` 1 and left `gen_other` empty, and its backfill filled only the stamps that were there then. A genesis
--   pass run afterwards (the browser version runs sync_genesis_pass when it is built: browser/nodeIdentity.ts) wrote a note's tag without it, so every file made to take
--   the notes to another device was refused whole (`join_stamp_shape`).
--
-- WHAT THIS ADDS: that branch of migration 296's sync_stamp_gen_fill now fills `gen_other` with 1 on a table that hangs on two notes.
-- WHAT THIS CONVERTS: the genesis stamps and heads of those tables that have none get 1 (what migration 262 gave the ones it found). No product row changes.
-- TIME: one pass over sync_stamps and sync_stamp_heads.
--
-- Rolling back in place: run migration 296's sync_stamp_gen_fill again and DELETE FROM schema_migrations WHERE version = '324_genesis_second_note_generation'; the filled
--   numbers stay, and are what the earlier code expects.
-- drill: no allowance needed.

CREATE OR REPLACE FUNCTION sync_stamp_gen_fill() RETURNS trigger AS $$
DECLARE
  s jsonb;
  own boolean;
  w record;
  notes uuid[];
BEGIN
  IF NEW.origin = 'genesis' THEN
    NEW.gen := COALESCE(NEW.gen, 1);
    IF sync_hangs_on_notes(NEW.table_name) = 2 THEN NEW.gen_other := COALESCE(NEW.gen_other, 1); END IF;
    RETURN NEW;
  END IF;
  s := NULLIF(current_setting(sync_stamp_setting(NEW.workspace_id), true), '')::jsonb;
  own := s IS NOT NULL AND NEW.origin = s->>'origin' AND NEW.seq = (s->>'seq')::bigint AND NOT sync_import_active(NEW.workspace_id);
  -- the same write stored again (a unit this transaction wrote twice, the count of parts filled at COMMIT): the generation it was given
  IF TG_OP = 'UPDATE' AND NEW.origin = OLD.origin AND NEW.seq = OLD.seq AND (own OR NEW.gen IS NULL) THEN
    NEW.gen := OLD.gen; NEW.gen_other := OLD.gen_other;
    IF own AND NEW.field = '*' AND NOT NEW.deleted AND OLD.meta ? 'on' AND NOT COALESCE(NEW.meta ? 'on', false) THEN NEW.meta := COALESCE(NEW.meta, '{}'::jsonb) || jsonb_build_object('on', OLD.meta -> 'on'); END IF;
    RETURN NEW;
  END IF;
  IF NOT own AND NEW.gen IS NOT NULL THEN RETURN NEW; END IF; -- a merge, a snapshot: what the writer said
  w := sync_write_gen(NEW.workspace_id, NEW.table_name, NEW.row_key, NEW.field, NEW.deleted);
  NEW.gen := w.gen; NEW.gen_other := w.gen_other;
  -- a creation of a row whose key does not name its notes says them, so a node that holds it only as stamps can name them too
  IF own AND NEW.field = '*' AND NOT NEW.deleted AND sync_notes_said_by_creation(NEW.table_name) THEN
    notes := sync_hung_notes(NEW.workspace_id, NEW.table_name, NEW.row_key);
    IF notes IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(notes) n WHERE n IS NOT NULL) THEN
      NEW.meta := COALESCE(NEW.meta, '{}'::jsonb) || jsonb_build_object('on', to_jsonb(notes));
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

UPDATE sync_stamps SET gen_other = 1 WHERE origin = 'genesis' AND gen_other IS NULL AND sync_hangs_on_notes(table_name) = 2;
UPDATE sync_stamp_heads SET gen_other = 1 WHERE origin = 'genesis' AND gen_other IS NULL AND sync_hangs_on_notes(table_name) = 2;
