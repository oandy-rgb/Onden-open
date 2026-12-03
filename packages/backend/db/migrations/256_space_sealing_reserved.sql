-- 256: a space's sealing, the place a sealed (end-to-end encrypted) personal space will need, reserved and refused today
-- (docs/architecture/proposals/encrypted-personal-space-reserve-2026-12-03.md §1.1, batch A; the code: src/spine/spaceSealing.ts).
--
-- WHAT THIS ADDS
--   spaces.sealing   text NOT NULL DEFAULT 'none', CHECK (sealing = 'none'): how the space's values are written. Only 'none' (the centre can read them)
--                    exists; a scheme name comes with the batch that encrypts, which drops this CHECK. Fixed by the space's creation: nothing writes it after.
--   the unit `sealing` in the stamp triggers of spaces (migration 218's three triggers with one field more; src/spine/stampedMerge/dbUnits.ts UNIT_SOURCES):
--                    a creation carries it like every other unit. The update trigger watches it too, so a write of it after the creation (which the CHECK rules
--                    out today) would be stamped and refused by every receiver (spaceSealing.ts spaceSealingProblem), never sent unstamped.
--   With the outer `sealing` of bundles, snapshot pages and backups (spaceSealing.ts), SYNC_DATA_SHAPE_VERSION becomes 11 (src/spine/syncDataShape.ts).
--
-- WHAT A SINGLE SERVER SEES: nothing. Every space reads 'none'; no route reads or writes the column. ADD COLUMN with a constant default writes no row and
-- fires no trigger (the default is kept in the catalogue), so no stamp, no event, no outbox job. The index that keeps one personal space per person is not
-- changed here (proposal §1.1: it changes with the first space that can be sealed).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run migration 218's three stamp triggers of spaces again, then
-- ALTER TABLE spaces DROP COLUMN sealing; DELETE FROM sync_stamps WHERE table_name = 'spaces' AND field = 'sealing' (and the same in sync_stamp_heads)
-- removes any stamp of it (none can exist: the CHECK allows no write of it after a creation).
-- drill: no allowance needed. No existing row is written.

ALTER TABLE spaces ADD COLUMN IF NOT EXISTS sealing text NOT NULL DEFAULT 'none';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'spaces_sealing_reserved' AND conrelid = 'spaces'::regclass) THEN
    ALTER TABLE spaces ADD CONSTRAINT spaces_sealing_reserved CHECK (sealing = 'none');
  END IF;
END $$;

CREATE OR REPLACE TRIGGER spaces_sync_stamp_insert AFTER INSERT ON spaces FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('spaces', 'id', 'workspace_id', 'name=name,kind=kind,owner=owner_actor_id,deleted=written_deleted_at,sealing=sealing', '', '', '');
CREATE OR REPLACE TRIGGER spaces_sync_stamp_update AFTER UPDATE OF name, kind, owner_actor_id, deleted_at, written_deleted_at, sealing ON spaces FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.owner_actor_id IS DISTINCT FROM NEW.owner_actor_id
        OR (OLD.written_deleted_at IS NULL) IS DISTINCT FROM (NEW.written_deleted_at IS NULL) OR OLD.sealing IS DISTINCT FROM NEW.sealing)
  EXECUTE FUNCTION sync_stamp_trigger('spaces', 'id', 'workspace_id', 'name=name,kind=kind,owner=owner_actor_id,deleted=written_deleted_at,sealing=sealing', '', '', '');
CREATE OR REPLACE TRIGGER spaces_sync_stamp_delete AFTER DELETE ON spaces FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('spaces', 'id', 'workspace_id', 'name=name,kind=kind,owner=owner_actor_id,deleted=written_deleted_at,sealing=sealing', '', '', '');
