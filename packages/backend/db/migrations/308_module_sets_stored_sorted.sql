-- 308: a workspace's two module sets (modules_off, modules_confirmed) written before migration 209 are stored sorted now, as every write since 209 stores them.
--
-- THE CASE (the owner's first join of a device against a copy of production, 2026-12-14: join_digest_mismatch "workspaces (rows, +0)"). Migration 209 made the
-- two sets sorted and without repeats on every write (BEFORE INSERT OR UPDATE trigger workspaces_sets_sorted) and left an existing array as it was, reasoning that
-- every node holding it got it from the same snapshot in the same order. Not so: a snapshot carries the array as the source stores it, and the joining node's
-- INSERT runs that same BEFORE trigger, which sorts it. Production's modules_confirmed was ["rss", "website", "ai"] (migration 159 appended "ai"), the device stored
-- ["ai", "rss", "website"], the digests differed and the join was refused at its end. Any node still holding an unsorted set differs that way from every node that
-- copied it.
--
-- WHAT THIS DOES. Rewrites, in place, each workspace whose set is not stored the way sync_set_sorted (209) gives it; the BEFORE trigger sorts it. The elements stay
-- the same, so the stamp trigger (sync_stamp_json_trigger, set shape: one unit per element) stamps nothing and writes no structure log line; nothing else reads the
-- order. Run again, it changes nothing.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). The old order means nothing to any code, so leaving the sorted sets is safe.
-- drill: no allowance needed (no COUNTS/STRUCTURE row reads the module sets).
--
-- Read-only preview for the production database (the workspaces this rewrites):
--   SELECT count(*) FROM workspaces WHERE modules_off IS DISTINCT FROM sync_set_sorted(modules_off) OR modules_confirmed IS DISTINCT FROM sync_set_sorted(modules_confirmed)
--   ;

UPDATE workspaces SET modules_off = sync_set_sorted(modules_off), modules_confirmed = sync_set_sorted(modules_confirmed)
 WHERE modules_off IS DISTINCT FROM sync_set_sorted(modules_off) OR modules_confirmed IS DISTINCT FROM sync_set_sorted(modules_confirmed);
