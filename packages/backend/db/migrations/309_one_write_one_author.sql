-- 309: one write (origin, seq) names one author and device in every stamp and head of it: repair the writes a root left split.
--
-- THE CASE (production, 2026-11-23; found when a device's join failed with join_stamp_conflict, "one stamp number with two different contents"). A transaction
-- wrote before its root (spine/stamps.ts stampTransaction): the stamp trigger made the transaction's stamp itself (sync_allocate_stamp: no author, no device),
-- and the root then kept that stamp's number and clock and named its author only for what it wrote from there on. So one write held stamps with the author and
-- device and stamps with neither. The writer was deleting a task that was a line of a note: modules/tasks/placement.ts takeLineOut cut the line's task link and
-- retired its anchor before the note's save (block_nodes `task` and the note's note_anchor_places `*` said nobody; the body, the anchors'
-- `places` and the task's `deleted` said the person). #2370 (2026-12-04) moved those writes into the save; stampTransaction now also names the root's author
-- on the stamps the transaction wrote before it, so the split cannot be made again. This repairs what was made before.
--
-- WHAT THIS REWRITES (existing data): sync_stamps.author / device and sync_stamp_heads.author / device, and only of a write (workspace, origin, seq) whose
-- stamps and heads all say ONE clock reading (hlc_wall, hlc_counter), whose named ones (author or device set) all say ONE (author, device), and whose other
-- ones say neither. Those others get the named (author, device). Nothing else of a stamp changes (its count of parts, generation, kept value, saw, meta: the
-- user triggers of the two tables are off for the two statements, so nothing is recounted or folded).
-- LEFT EXACTLY AS IT IS, and listed by the preview with the reason: a write whose stamps say two clock readings, or two different named (author, device)s, or a
-- named author with no device beside one with a device (each a different fault; the join keeps refusing it, and the snapshot source now refuses it first:
-- services/stampedSnapshot.ts `snapshot_stamp_conflict`). RAISE NOTICE says how many writes were repaired and how many were left.
-- NOT REWRITTEN, on purpose: structure_log (append-only by trigger, never sent anywhere: 190), domain_events (the event names its actor already).
--
-- Every node runs this on its own data: a device that holds a split write of the centre (it cannot have joined with it: the join refuses it) repairs it the
-- same way, to the same values. A write repaired here is the same write to every node that holds it.
-- One case it cannot see: a node holding ONLY the unnamed parts of a split write sees no split there (one content) and keeps them unnamed, while a node holding
-- the named parts too repairs them, so the two would then disagree on that write. It cannot happen in practice: a node gets another's parts by a join (refused
-- whole while the split stands: join_stamp_conflict, and now snapshot_stamp_conflict before it), and change bundles only flow between nodes that joined
-- (ONDEN_PEER_TRANSPORT, off on the server). A bundle's door compares a write's count of parts, not its author (bundle_stamp_clash), so if it ever happened the
-- split would stay on the node holding the named parts' counterpart; the check of every seq (STAMP_NUMBER_CLASH_SQL) on that node would show it.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: nothing to undo that matters (the authors set here were the write's own);
-- DELETE FROM schema_migrations WHERE version = '309_one_write_one_author'. Which writes were repaired is in the upgrade's log (one NOTICE each, below);
-- which of their stamps and heads said nobody before is in the pre-upgrade backup.
-- drill: no allowance needed. No note's text, title or id changes.
--
-- Read-only preview for the production database (SELECT only: workspace, origin, seq, the clock, how many stamps say nobody, the author and device they would
-- get; never a title or text). `verdict` = repair | left: <reason>. src/test/oneWriteOneAuthorMigration.integration.test.ts runs this exact text and checks it
-- against what the migration does.
--
--   WITH parts AS (
--     SELECT workspace_id, origin, seq, hlc_wall, hlc_counter, author, device FROM sync_stamps
--     UNION ALL SELECT workspace_id, origin, seq, hlc_wall, hlc_counter, author, device FROM sync_stamp_heads
--   ), split AS (
--     SELECT workspace_id, origin, seq,
--            count(DISTINCT concat_ws('/', hlc_wall, hlc_counter)) AS clocks,
--            count(DISTINCT concat_ws('/', COALESCE(author, '~'), COALESCE(device::text, '~'))) FILTER (WHERE author IS NOT NULL OR device IS NOT NULL) AS named,
--            count(*) FILTER (WHERE author IS NULL AND device IS NULL) AS nobody,
--            count(*) AS stamps,
--            min(author) FILTER (WHERE author IS NOT NULL OR device IS NOT NULL) AS author,
--            min(device::text) FILTER (WHERE author IS NOT NULL OR device IS NOT NULL) AS device,
--            min(hlc_wall) AS hlc_wall
--       FROM parts GROUP BY workspace_id, origin, seq
--     HAVING count(DISTINCT md5(concat_ws('/', hlc_wall, hlc_counter, COALESCE(author, '~'), COALESCE(device::text, '~')))) > 1
--   )
--   SELECT workspace_id, origin, seq, hlc_wall, to_timestamp(hlc_wall / 1000.0) AS written_at, stamps, nobody,
--          CASE WHEN clocks > 1 THEN 'left: two clock readings'
--               WHEN named > 1 THEN 'left: two named authors or devices'
--               WHEN nobody = 0 THEN 'left: no stamp says nobody'
--               ELSE 'repair' END AS verdict,
--          author, device
--     FROM split ORDER BY workspace_id, origin, seq
--

DO $$
DECLARE
  n_repaired bigint;
  n_left bigint;
  n_stamps bigint;
  n_heads bigint;
  fixed record;
BEGIN
  CREATE TEMP TABLE m309_split ON COMMIT DROP AS
  WITH parts AS (
    SELECT workspace_id, origin, seq, hlc_wall, hlc_counter, author, device FROM sync_stamps
    UNION ALL SELECT workspace_id, origin, seq, hlc_wall, hlc_counter, author, device FROM sync_stamp_heads
  ), split AS (
    SELECT workspace_id, origin, seq,
           count(DISTINCT concat_ws('/', hlc_wall, hlc_counter)) AS clocks,
           count(DISTINCT concat_ws('/', COALESCE(author, '~'), COALESCE(device::text, '~'))) FILTER (WHERE author IS NOT NULL OR device IS NOT NULL) AS named,
           count(*) FILTER (WHERE author IS NULL AND device IS NULL) AS nobody,
           min(author) FILTER (WHERE author IS NOT NULL OR device IS NOT NULL) AS author,
           min(device::text) FILTER (WHERE author IS NOT NULL OR device IS NOT NULL) AS device
      FROM parts GROUP BY workspace_id, origin, seq
    HAVING count(DISTINCT md5(concat_ws('/', hlc_wall, hlc_counter, COALESCE(author, '~'), COALESCE(device::text, '~')))) > 1
  )
  SELECT workspace_id, origin, seq, author, device::uuid AS device, (clocks = 1 AND named = 1 AND nobody > 0) AS repair FROM split;

  SELECT count(*) FILTER (WHERE repair), count(*) FILTER (WHERE NOT repair) INTO n_repaired, n_left FROM m309_split;
  -- each write it repairs, named, so the upgrade's log says which stamps said nobody before (the in-place record of what changed: ids only, no content)
  FOR fixed IN SELECT workspace_id, origin, seq, author, device FROM m309_split WHERE repair ORDER BY workspace_id, origin, seq LOOP
    RAISE NOTICE '309: repairing write %:% of workspace %: its stamps and heads that named nobody get author % device %',
      fixed.origin, fixed.seq, fixed.workspace_id, fixed.author, fixed.device;
  END LOOP;
  n_stamps := 0;
  n_heads := 0;
  IF n_repaired > 0 THEN
    -- the user triggers stand aside for these two statements only: the change is of who wrote, which no count, generation or fold reads
    ALTER TABLE sync_stamps DISABLE TRIGGER USER;
    ALTER TABLE sync_stamp_heads DISABLE TRIGGER USER;
    UPDATE sync_stamps s SET author = w.author, device = w.device
      FROM m309_split w
     WHERE w.repair AND s.workspace_id = w.workspace_id AND s.origin = w.origin AND s.seq = w.seq AND s.author IS NULL AND s.device IS NULL;
    GET DIAGNOSTICS n_stamps = ROW_COUNT;
    UPDATE sync_stamp_heads h SET author = w.author, device = w.device
      FROM m309_split w
     WHERE w.repair AND h.workspace_id = w.workspace_id AND h.origin = w.origin AND h.seq = w.seq AND h.author IS NULL AND h.device IS NULL;
    GET DIAGNOSTICS n_heads = ROW_COUNT;
    ALTER TABLE sync_stamps ENABLE TRIGGER USER;
    ALTER TABLE sync_stamp_heads ENABLE TRIGGER USER;
  END IF;
  RAISE NOTICE '309: % write(s) given one author and device (% stamp(s), % head(s)); % split write(s) left as they are (listed by the preview)',
    n_repaired, n_stamps, n_heads, n_left;
END $$;
