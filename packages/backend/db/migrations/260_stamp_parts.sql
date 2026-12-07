-- 260: every stamp says how many stamps its write wrote in all (`parts`), so a node can tell when it has received every part of one write
-- (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.8 「一個號碼收齊才算握有」, §2.11 `Dot.parts`, §7 batch 3; owner's Q9 (a), 2026-12-05).
--
-- WHAT THIS ADDS
--   sync_stamps.parts, sync_stamp_heads.parts   integer, NULL or ≥ 1. For a write of this node: how many stamps its transaction (one (origin, seq)) left, counted across
--                         every row and table at COMMIT. For a write of another node: what that node said (a change bundle or a snapshot carries it; the door
--                         refuses a stamp without one, and one whose (origin, seq) this node already holds with another count: spine/stampedImport.ts). Genesis
--                         stamps (origin 'genesis', seq 0) carry none: every node makes the same one for every value that was there before stamps, so they are no
--                         write anyone counts.
--   sync_stamp_parts_unset()   BEFORE INSERT OR UPDATE on sync_stamps: a stamp this transaction writes under its own stamp (the setting sync_stamp_current
--                         keeps) gets NULL, unless the statement sets `parts` itself; a genesis stamp always gets NULL. The stamp functions (sync_stamp_put_over, put_beside, …) never name the
--                         column, so a unit written again by a later transaction does not keep the count of the earlier one. On both tables, a stamp written
--                         without a count forgets which write was filled last (onden.stamp_parts_filled, below).
--   sync_stamp_parts_fill()    a DEFERRED constraint trigger on both tables: at COMMIT, every stamp of the transaction's own write gets the number of stamps of
--                         its (origin, seq) that are left (sync_stamps and sync_stamp_heads together). Deferred because the count is only known when the
--                         transaction's last write is in. One firing fills every stamp of that (origin, seq) and notes the write in the transaction's setting
--                         onden.stamp_parts_filled; the others see it there and read no table. A transaction of N stamps costs one count and N comparisons of a
--                         setting (stampParts.integration.test.ts counts the firings that read the tables: one per write; before, every firing asked the tables
--                         again, with a plan the function cached while the tables were small, and the commit read the table once per stamp). A stamp of an earlier write
--                         stored again without a count (a merge's copy of a creation's stamp for a field) takes the count its write's other stamps say; a stamp of
--                         no write of this transaction whose write says no count anywhere is refused (OD260): this node never counts another write from its own view.
--   indexes on (workspace_id, origin, seq): every stamp of one write (the commit-time count, the door).
--   sync_stamp_parts_held_clash(ws, said)   the door's look-up of the counts this node already holds for a package's writes (spine/stampedImport.ts).
--                         It and sync_stamp_parts_fill run with enable_seqscan off: they read the stamps of one write through the index above whatever the
--                         statistics say (a table that grew since its last analysis is planned as small, and a scan of all of it per write read every stamp).
--   sync_stamps_copy_of_creation_folded (migration 243) now watches every column but `parts`: filling a count is no write of the unit, so it folds nothing.
--
-- WHAT THIS CONVERTS (the data of a server that is already running)
--   Every stamp that is not genesis gets the number of stamps of its (origin, seq) the database holds now, counted once (a temporary table) and written to both
--   tables from that one count. On a node that holds only its own writes every such stamp is this node's own, so that is what its write left. A unit a later
--   write replaced is no longer counted: the earlier write's other stamps say fewer parts than it once wrote, which is what another node can still receive of it
--   (§2.8 「還沒解決」: what a sender no longer holds it cannot send; batch 7 settles how `acked` moves past it).
--   A node that holds ANY write of another node is not converted: a stamp that is not genesis, whose origin is neither this node's id (sync_node) nor an id this
--   node had before a restore (sync_origins 'self-restore', migration 213). That is a node that took bundles ('admitted'), a node that joined from another's snapshot
--   ('snapshot'), and a node that holds an origin another node brought. The number of parts of another node's write is that node's to say: counted here, two nodes
--   holding different parts of one write would say two numbers for it, and the merge refuses one write with two contents (stampedMerge/unit.ts sameWrite) for
--   good. Such a node has to join again from a snapshot (the migration stops with a plain reason, OD260). With ONDEN_PEER_TRANSPORT off no node joins another,
--   so a server and a desktop that never paired hold only their own writes (the read-only preview of §4 on the production server found no admitted origin).
--
-- Read-only preview for the production database (SELECT only; run it BEFORE upgrading): how many stamps this migration gives a count, of how many writes, how many
-- stamps of other nodes it holds (the migration stops unless 0), and the size of both tables with their indexes (the migration rewrites every row of both once
-- and builds an index on each while it holds them locked: about the time of copying them). stampParts.integration.test.ts runs exactly this text and
-- compares it with what the migration writes.
-- preview:begin
-- BEGIN READ ONLY;
-- SELECT (SELECT count(*) FROM sync_stamps WHERE origin <> 'genesis') + (SELECT count(*) FROM sync_stamp_heads WHERE origin <> 'genesis') AS stamps,
--        (SELECT count(*) FROM (SELECT workspace_id, origin, seq FROM sync_stamps WHERE origin <> 'genesis'
--                               UNION SELECT workspace_id, origin, seq FROM sync_stamp_heads WHERE origin <> 'genesis') w) AS writes,
--        (SELECT count(*) FROM (SELECT workspace_id, origin FROM sync_stamps UNION ALL SELECT workspace_id, origin FROM sync_stamp_heads) s
--          WHERE s.origin <> 'genesis' AND s.origin IS DISTINCT FROM (SELECT node_id FROM sync_node WHERE singleton)
--            AND NOT EXISTS (SELECT 1 FROM sync_origins o WHERE o.workspace_id = s.workspace_id AND o.origin = s.origin AND o.vouched_by = 'self-restore')) AS foreign_stamps,
--        pg_size_pretty(pg_total_relation_size('sync_stamps')) AS stamps_size, pg_size_pretty(pg_total_relation_size('sync_stamp_heads')) AS heads_size;
-- ROLLBACK;
-- preview:end
--
-- WHAT IT DOES NOT CHANGE: what a unit holds, which head is shown, what is merged or refused other than by the new door checks. No row of a product table is written.
-- The data shape number goes up with it (spine/syncDataShape.ts): a node of the previous shape sends stamps without `parts`, which this one refuses.
--
-- After it, on a large server: VACUUM (ANALYZE) sync_stamps, sync_stamp_heads; (the conversion leaves a dead version of every row; a migration runs in a
-- transaction, where VACUUM cannot). The migration itself runs ANALYZE so the new indexes are planned for.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place, nothing outside the sync layer reads the column:
--   DROP TRIGGER IF EXISTS sync_stamps_parts_unset ON sync_stamps; DROP TRIGGER IF EXISTS sync_stamps_parts_fill ON sync_stamps;
--   DROP TRIGGER IF EXISTS sync_stamp_heads_parts_fill ON sync_stamp_heads; DROP TRIGGER IF EXISTS sync_stamp_heads_parts_unset ON sync_stamp_heads;
--   DROP FUNCTION IF EXISTS sync_stamp_parts_unset(), sync_stamp_parts_fill(), sync_stamp_parts_forget_filled(), sync_stamp_parts_held_clash(uuid, jsonb);
--   DROP INDEX IF EXISTS sync_stamps_write_idx, sync_stamp_heads_write_idx;
--   ALTER TABLE sync_stamps DROP COLUMN IF EXISTS parts; ALTER TABLE sync_stamp_heads DROP COLUMN IF EXISTS parts;
--   DELETE FROM schema_migrations WHERE version = '260_stamp_parts';   (or the next deploy skips 260 and runs without the column)
--   and re-deploy the code of data shape 14 with it. 243's fold trigger may stay as it is: it watched every column before, and parts is gone.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM (SELECT workspace_id, origin FROM sync_stamps UNION ALL SELECT workspace_id, origin FROM sync_stamp_heads) s
              WHERE s.origin <> 'genesis' AND s.origin IS DISTINCT FROM (SELECT node_id FROM sync_node WHERE singleton)
                AND NOT EXISTS (SELECT 1 FROM sync_origins o WHERE o.workspace_id = s.workspace_id AND o.origin = s.origin AND o.vouched_by = 'self-restore')) THEN
    RAISE EXCEPTION 'migration 260: this node holds changes made on another device; how many parts their writes have cannot be worked out here. Join again from a snapshot.'
      USING ERRCODE = 'OD260';
  END IF;
END $$;

ALTER TABLE sync_stamps ADD COLUMN IF NOT EXISTS parts integer;
ALTER TABLE sync_stamp_heads ADD COLUMN IF NOT EXISTS parts integer;
ALTER TABLE sync_stamps DROP CONSTRAINT IF EXISTS sync_stamps_parts_positive;
ALTER TABLE sync_stamps ADD CONSTRAINT sync_stamps_parts_positive CHECK (parts IS NULL OR parts >= 1);
ALTER TABLE sync_stamp_heads DROP CONSTRAINT IF EXISTS sync_stamp_heads_parts_positive;
ALTER TABLE sync_stamp_heads ADD CONSTRAINT sync_stamp_heads_parts_positive CHECK (parts IS NULL OR parts >= 1);
-- filling a count is no write of the unit: 243's fold of a copy of a creation stamp watches every column but `parts` (the conversion below and every commit-time
-- fill update `parts` only; before, each such update ran the fold, and a fold during the conversion removed a stamp after it was counted)
CREATE OR REPLACE TRIGGER sync_stamps_copy_of_creation_folded
  AFTER INSERT OR UPDATE OF workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, kept_value ON sync_stamps FOR EACH ROW
  WHEN (NEW.field <> '*' AND NEW.saw = '{}'::jsonb AND NEW.meta IS NULL AND NOT NEW.deleted AND NEW.kept_value IS NULL)
  EXECUTE FUNCTION sync_stamp_copy_of_creation_folded();

-- the conversion: every write's stamps, counted once over both tables, and that one count written to both
DROP TABLE IF EXISTS pg_temp.stamp_parts_260;
CREATE TEMPORARY TABLE stamp_parts_260 AS
  SELECT workspace_id, origin, seq, count(*)::int AS n FROM (
    SELECT workspace_id, origin, seq FROM sync_stamps WHERE origin <> 'genesis'
    UNION ALL
    SELECT workspace_id, origin, seq FROM sync_stamp_heads WHERE origin <> 'genesis') every_stamp
   GROUP BY 1, 2, 3;
UPDATE sync_stamps s SET parts = c.n FROM stamp_parts_260 c
 WHERE s.workspace_id = c.workspace_id AND s.origin = c.origin AND s.seq = c.seq AND s.parts IS NULL;
UPDATE sync_stamp_heads h SET parts = c.n FROM stamp_parts_260 c
 WHERE h.workspace_id = c.workspace_id AND h.origin = c.origin AND h.seq = c.seq AND h.parts IS NULL;
DROP TABLE stamp_parts_260;

-- built after the conversion (one build each instead of an entry per updated row): every stamp of one write, counted and filled at COMMIT (sync_stamp_parts_fill)
-- and looked up at the door (spine/stampedImport.ts storedPartsClash)
CREATE INDEX IF NOT EXISTS sync_stamps_write_idx ON sync_stamps (workspace_id, origin, seq);
CREATE INDEX IF NOT EXISTS sync_stamp_heads_write_idx ON sync_stamp_heads (workspace_id, origin, seq);
ANALYZE sync_stamps;
ANALYZE sync_stamp_heads;

CREATE OR REPLACE FUNCTION sync_stamp_parts_unset() RETURNS trigger AS $$
DECLARE s jsonb := NULLIF(current_setting(sync_stamp_setting(NEW.workspace_id), true), '')::jsonb;
BEGIN
  IF NEW.origin = 'genesis' THEN
    -- a unit put back to its value from before stamps (sync_genesis_pass, a merge's genesis winner) is no one's write: it carries no count
    NEW.parts := NULL;
  ELSIF s IS NOT NULL AND NEW.origin = s->>'origin' AND NEW.seq = (s->>'seq')::bigint
        AND NOT (TG_OP = 'UPDATE' AND NEW.parts IS DISTINCT FROM OLD.parts) THEN -- (not when the statement set the count itself: sync_stamp_parts_fill)
    NEW.parts := NULL;
  END IF;
  -- a stamp without a count after a fill (a statement ran the deferred checks early, SET CONSTRAINTS ALL IMMEDIATE, and the transaction wrote more): the next
  -- firing of sync_stamp_parts_fill counts again
  IF NEW.parts IS NULL AND NEW.origin <> 'genesis' THEN PERFORM set_config('onden.stamp_parts_filled', '', true); END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER sync_stamps_parts_unset BEFORE INSERT OR UPDATE ON sync_stamps FOR EACH ROW EXECUTE FUNCTION sync_stamp_parts_unset();
-- a head is written with the count it is given (a merge) or none (sync_stamp_parts_fill counts it): only the forgetting
CREATE OR REPLACE FUNCTION sync_stamp_parts_forget_filled() RETURNS trigger AS $$
BEGIN
  PERFORM set_config('onden.stamp_parts_filled', '', true);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER sync_stamp_heads_parts_unset BEFORE INSERT OR UPDATE ON sync_stamp_heads FOR EACH ROW
  WHEN (NEW.parts IS NULL AND NEW.origin <> 'genesis') EXECUTE FUNCTION sync_stamp_parts_forget_filled();

-- SET enable_seqscan = off: every statement of it reads the stamps of one write through sync_stamps_write_idx and sync_stamp_heads_write_idx, never a
-- whole table. Its plans are cached on the connection, and the planner takes a sequential scan of a table it thinks is small (the desktop and the browser
-- have no autovacuum, a server is between two analyses), which read every stamp of the database at the COMMIT of every save (versionCommitCost.integration.test.ts,
-- one ordinary save). The setting holds only while the function runs.
CREATE OR REPLACE FUNCTION sync_stamp_parts_fill() RETURNS trigger AS $$
DECLARE
  n int;
  s jsonb;
  own boolean;
  this_write text := NEW.workspace_id::text || ' ' || NEW.origin || ' ' || NEW.seq::text;
BEGIN
  -- filled by an earlier firing of this transaction for the same write, and no stamp without a count written since (sync_stamp_parts_unset forgets it): nothing
  -- to read. The firings of one write come one after another (a local transaction has one stamp), so the last write filled is enough to remember
  IF current_setting('onden.stamp_parts_filled', true) = this_write THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS NULL)
     AND NOT EXISTS (SELECT 1 FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS NULL) THEN
    RETURN NULL; -- the stamp is gone, or filled
  END IF;
  s := NULLIF(current_setting(sync_stamp_setting(NEW.workspace_id), true), '')::jsonb;
  own := s IS NOT NULL AND NEW.origin = s->>'origin' AND NEW.seq = (s->>'seq')::bigint;
  IF own THEN
    -- this transaction's write: what it left. Every stamp of it, not only those without a count: a statement that ran the deferred checks early
    -- (SET CONSTRAINTS ALL IMMEDIATE) filled the ones in by then, and the transaction wrote more after it
    SELECT (SELECT count(*) FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq)
         + (SELECT count(*) FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq) INTO n;
    UPDATE sync_stamps SET parts = n WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS DISTINCT FROM n;
    UPDATE sync_stamp_heads SET parts = n WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS DISTINCT FROM n;
  ELSE
    -- a write of an earlier transaction or of another node, stored again without its count (a copy of a creation's stamp a merge keeps for a field with a head
    -- beside it: dbUnits.ts storeUnit, migration 243): the count its other stamps say
    SELECT parts INTO n FROM sync_stamps WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS NOT NULL LIMIT 1;
    IF n IS NULL THEN SELECT parts INTO n FROM sync_stamp_heads WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS NOT NULL LIMIT 1; END IF;
    -- none says one: counting what this node holds would write this node's view of another write as that write's count, which another node holding other parts
    -- of it would contradict (the reason the conversion refuses a node with writes of others). Nothing stores such a stamp today; if something does, it is a bug
    IF n IS NULL THEN
      RAISE EXCEPTION 'a stamp of the write %:% was stored without its count of parts, and no other stamp of that write says one', NEW.origin, NEW.seq
        USING ERRCODE = 'OD260';
    END IF;
    UPDATE sync_stamps SET parts = n WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS NULL;
    UPDATE sync_stamp_heads SET parts = n WHERE workspace_id = NEW.workspace_id AND origin = NEW.origin AND seq = NEW.seq AND parts IS NULL;
  END IF;
  PERFORM set_config('onden.stamp_parts_filled', this_write, true);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET enable_seqscan = off;
DROP TRIGGER IF EXISTS sync_stamps_parts_fill ON sync_stamps;
CREATE CONSTRAINT TRIGGER sync_stamps_parts_fill AFTER INSERT OR UPDATE ON sync_stamps DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.parts IS NULL AND NEW.origin <> 'genesis') EXECUTE FUNCTION sync_stamp_parts_fill();
DROP TRIGGER IF EXISTS sync_stamp_heads_parts_fill ON sync_stamp_heads;
CREATE CONSTRAINT TRIGGER sync_stamp_heads_parts_fill AFTER INSERT OR UPDATE ON sync_stamp_heads DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.parts IS NULL AND NEW.origin <> 'genesis') EXECUTE FUNCTION sync_stamp_parts_fill();

-- the door's look-up (spine/stampedImport.ts storedPartsClash): of the writes a package says a count for (`p_said`: [{origin, seq, parts}]), the first this
-- node already holds with another count. SET enable_seqscan = off for the reason of sync_stamp_parts_fill: a node joining from a snapshot checks every page
-- against the stamps of the pages before it, in a table with no statistics yet, and a sequential scan for each write of a page read every stamp written so
-- far (versionCommitCost.integration.test.ts, 2,000 notes joined: 150,000 rows more than 500 notes four times over)
CREATE OR REPLACE FUNCTION sync_stamp_parts_held_clash(p_ws uuid, p_said jsonb) RETURNS TABLE (write_origin text, write_seq bigint, said int, held int) AS $$
  SELECT x.origin, x.seq, x.parts, h.parts
    FROM jsonb_to_recordset(p_said) AS x(origin text, seq bigint, parts int)
    CROSS JOIN LATERAL (
      (SELECT s.parts FROM sync_stamps s WHERE s.workspace_id = p_ws AND s.origin = x.origin AND s.seq = x.seq AND s.parts IS NOT NULL LIMIT 1)
      UNION ALL
      (SELECT s.parts FROM sync_stamp_heads s WHERE s.workspace_id = p_ws AND s.origin = x.origin AND s.seq = x.seq AND s.parts IS NOT NULL LIMIT 1)) h
   WHERE h.parts <> x.parts
   LIMIT 1
$$ LANGUAGE sql STABLE SET enable_seqscan = off;
