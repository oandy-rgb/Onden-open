-- 350: the check that a note is in its parent's space reads by index (test/snapshotParentReadCost.integration.test.ts).
--
-- WHY. content_nodes_check_space (migration 093) runs at COMMIT once for every note written. A connection keeps the plans of its three look-ups from when it first
-- made them: made while content_nodes was small, or by statistics that saw it empty (a device joining from a snapshot), they read the whole table, and go on
-- doing so as it grows. A join of 2,000 notes, most under another note, read 19.8 million rows of content_nodes, 16 times what 500 notes read.
--
-- WHAT. Migration 093's text, with sequential scans priced out inside the function: its look-ups are by `id` and by `parent_id`, both indexed
-- (content_nodes_pkey, content_nodes_parent_idx). What it refuses is unchanged.
--
-- Rolling back: ALTER FUNCTION content_nodes_check_space() RESET enable_seqscan; DELETE FROM schema_migrations WHERE version = '350_space_check_by_index'.
-- No data changes either way.

CREATE OR REPLACE FUNCTION content_nodes_check_space() RETURNS trigger
LANGUAGE plpgsql SET enable_seqscan = off AS $$
DECLARE
  cur record;
  bad uuid;
BEGIN
  SELECT id, parent_id, space_id, node_type INTO cur FROM content_nodes WHERE id = NEW.id;
  IF NOT FOUND OR cur.node_type = 'class_tag' THEN RETURN NULL; END IF;
  IF cur.parent_id IS NOT NULL THEN
    SELECT p.id INTO bad FROM content_nodes p
     WHERE p.id = cur.parent_id AND p.node_type <> 'class_tag' AND p.space_id IS DISTINCT FROM cur.space_id;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'node % is in a different space than its parent %', cur.id, bad
        USING ERRCODE = 'check_violation', CONSTRAINT = 'content_nodes_space_matches_parent';
    END IF;
  END IF;
  SELECT c.id INTO bad FROM content_nodes c
   WHERE c.parent_id = cur.id AND c.node_type <> 'class_tag' AND c.space_id IS DISTINCT FROM cur.space_id
   LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'node % is in a different space than its parent %', bad, cur.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'content_nodes_space_matches_parent';
  END IF;
  RETURN NULL;
END $$;
