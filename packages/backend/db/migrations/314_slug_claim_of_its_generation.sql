-- 314: a note's claim to its name is the latest write of its creation, slug, deletion and space IN THE GENERATION IT IS IN, read from every head of those
-- units (issue #2767, point 1; test/stampedSlugClaimGeneration.integration.test.ts).
--
-- content_nodes_settle_slugs (migrations 235, 311) ranked the live notes of a space that want one name by the latest sync_stamps row of `*`, `slug`, `deleted`
-- and `space`, of any generation, and not the other heads (sync_stamp_heads). A unit's stamp row is its first head: one of the generation the row is in when the
-- unit has one, else a write of another generation kept beside it (the rescue of an earlier generation, a write of a later one waiting for its creation;
-- dbUnits.ts latestGenerationFirst). A field that follows the note's creation has no write of its own in that generation, so its stamp row was such a write: a
-- rename made in the note's first generation on a node whose clock was ahead made the note made again later look newer than a note made after it, and the note
-- that was first gave its name away. Since PR #2766 that stamp row is the same on every node (the slugs converged), but it is still a write the note's present
-- generation never made. Now the claim is the latest of every head (stamp rows and the other heads) of those four units whose generation is the note's
-- (sync_note_gen, migration 262): its creation when nothing else was written in it. A function of the heads a node holds, whatever order it stores them in.
-- spine/noteSlugs.ts claimOf (a move on this node) reads the same: the heads of the note's generation only.
--
-- WHAT THIS CHANGES
--   content_nodes_settle_slugs()   (migration 311's) the claim, above; nothing else of it.
--   every name two or more live notes of one space want is settled again once with the new claim, so a node that upgrades gives the same slugs as one that
--   settles a group later (on a single server that never took a bundle no such group exists: a local write takes a free slug).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: migration 311's content_nodes_settle_slugs again (the slugs it gave stay
-- until their group is settled again).
-- drill: no allowance needed. This migration writes only content_nodes.slug of live notes that share a written name in one space, which no count, hash or
-- structure the drill compares reads.
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on): the notes whose slug this migration changes
-- (n_new), worked out by the same rule as below; n_old: those migration 311's rule would change too (their group was not settled), n_by_new_claim: those
-- that change only because of the new claim. To list them, replace the last SELECT with
--   SELECT ws, id, slug AS slug_now, want_new AS slug_after_314, want_old AS slug_by_311 FROM decided WHERE slug IS DISTINCT FROM want_new ORDER BY ws, id;
-- (2026-12-15: 0 on the production server and on the test centre.)
--
--   WITH contested AS (
--     SELECT workspace_id AS ws, array_agg(DISTINCT written_slug) AS names FROM (
--       SELECT workspace_id, written_slug FROM content_nodes WHERE deleted_at IS NULL AND written_slug IS NOT NULL
--        GROUP BY workspace_id, COALESCE(space_id, '00000000-0000-0000-0000-000000000000'::uuid), written_slug HAVING count(*) > 1) d
--      GROUP BY workspace_id
--   ), vnames AS (
--     SELECT ws, n FROM contested, unnest(names) n
--     UNION SELECT ws, substring(n FROM '^(.+)-[0-9a-f]{8}$') FROM contested, unnest(names) n WHERE n ~ '.-[0-9a-f]{8}$'
--   ), ranked AS (
--     SELECT c.workspace_id AS ws, c.id, c.slug, c.written_slug AS w, COALESCE(c.space_id, '00000000-0000-0000-0000-000000000000'::uuid) AS space,
--            row_number() OVER (PARTITION BY c.workspace_id, COALESCE(c.space_id, '00000000-0000-0000-0000-000000000000'::uuid), c.written_slug
--                               ORDER BY COALESCE(nw.wall, 0), COALESCE(nw.counter, 0), nw.origin COLLATE "C" NULLS FIRST, COALESCE(nw.seq, 0), c.id::text COLLATE "C") AS rank_new,
--            row_number() OVER (PARTITION BY c.workspace_id, COALESCE(c.space_id, '00000000-0000-0000-0000-000000000000'::uuid), c.written_slug
--                               ORDER BY COALESCE(od.wall, 0), COALESCE(od.counter, 0), od.origin COLLATE "C" NULLS FIRST, COALESCE(od.seq, 0), c.id::text COLLATE "C") AS rank_old
--       FROM content_nodes c
--       JOIN vnames v ON v.ws = c.workspace_id AND v.n = c.written_slug
--       LEFT JOIN LATERAL (SELECT x.hlc_wall AS wall, x.hlc_counter AS counter, x.origin, x.seq FROM (
--                            SELECT s.hlc_wall, s.hlc_counter, s.origin, s.seq, s.gen FROM sync_stamps s
--                             WHERE s.workspace_id = c.workspace_id AND s.table_name = 'content_nodes' AND s.row_key = c.id::text AND s.field IN ('*', 'slug', 'deleted', 'space')
--                            UNION ALL
--                            SELECT s.hlc_wall, s.hlc_counter, s.origin, s.seq, s.gen FROM sync_stamp_heads s
--                             WHERE s.workspace_id = c.workspace_id AND s.table_name = 'content_nodes' AND s.row_key = c.id::text AND s.field IN ('*', 'slug', 'deleted', 'space')) x
--                           WHERE x.gen = sync_note_gen(c.workspace_id, c.id)
--                           ORDER BY x.hlc_wall DESC, x.hlc_counter DESC, x.origin COLLATE "C" DESC, x.seq DESC LIMIT 1) nw ON true
--       LEFT JOIN LATERAL (SELECT s.hlc_wall AS wall, s.hlc_counter AS counter, s.origin, s.seq FROM sync_stamps s
--                           WHERE s.workspace_id = c.workspace_id AND s.table_name = 'content_nodes' AND s.row_key = c.id::text AND s.field IN ('*', 'slug', 'deleted', 'space')
--                           ORDER BY s.hlc_wall DESC, s.hlc_counter DESC, s.origin COLLATE "C" DESC, s.seq DESC LIMIT 1) od ON true
--      WHERE c.deleted_at IS NULL
--   ), wants AS (
--     SELECT r.*, w || '-' || split_part(id::text, '-', 1) AS short FROM ranked r
--   ), decided AS (
--     SELECT x.ws, x.id, x.slug,
--            CASE WHEN x.rank_new = 1 THEN x.w
--                 WHEN NOT EXISTS (SELECT 1 FROM content_nodes o WHERE o.workspace_id = x.ws AND o.written_slug = x.short AND o.deleted_at IS NULL
--                                     AND COALESCE(o.space_id, '00000000-0000-0000-0000-000000000000'::uuid) = x.space)
--                  AND NOT EXISTS (SELECT 1 FROM wants y WHERE y.ws = x.ws AND y.space = x.space AND y.w = x.w AND y.rank_new > 1 AND y.short = x.short AND y.id::text COLLATE "C" < x.id::text COLLATE "C")
--                   THEN x.short
--                 ELSE x.w || '-' || x.id::text END AS want_new,
--            CASE WHEN x.rank_old = 1 THEN x.w
--                 WHEN NOT EXISTS (SELECT 1 FROM content_nodes o WHERE o.workspace_id = x.ws AND o.written_slug = x.short AND o.deleted_at IS NULL
--                                     AND COALESCE(o.space_id, '00000000-0000-0000-0000-000000000000'::uuid) = x.space)
--                  AND NOT EXISTS (SELECT 1 FROM wants y WHERE y.ws = x.ws AND y.space = x.space AND y.w = x.w AND y.rank_old > 1 AND y.short = x.short AND y.id::text COLLATE "C" < x.id::text COLLATE "C")
--                   THEN x.short
--                 ELSE x.w || '-' || x.id::text END AS want_old
--       FROM wants x
--   )
--   SELECT (SELECT count(*) FROM contested) AS workspaces_with_contested_names,
--          count(*) AS notes_in_settled_groups,
--          count(*) FILTER (WHERE slug IS DISTINCT FROM want_new) AS n_new,
--          count(*) FILTER (WHERE slug IS DISTINCT FROM want_old) AS n_old,
--          count(*) FILTER (WHERE slug IS DISTINCT FROM want_new AND slug IS NOT DISTINCT FROM want_old) AS n_by_new_claim
--     FROM decided;

CREATE OR REPLACE FUNCTION content_nodes_settle_slugs(p_ws uuid, p_ids uuid[], p_names text[]) RETURNS void AS $$
DECLARE r record; v_names text[]; v_want text; v_ids uuid[] := '{}'; v_wants text[] := '{}'; i int;
BEGIN
  PERFORM set_config('onden.slug_settle', 'on', true);
  SELECT array_agg(DISTINCT n) INTO v_names FROM (SELECT unnest(COALESCE(p_names, '{}')) AS n
                                                  UNION SELECT written_slug FROM content_nodes WHERE workspace_id = p_ws AND id = ANY(COALESCE(p_ids, '{}'))) x WHERE n IS NOT NULL;
  -- the group a name `<name>-<eight>` is the short name of
  v_names := COALESCE(v_names, '{}') || ARRAY(SELECT substring(n FROM '^(.+)-[0-9a-f]{8}$') FROM unnest(COALESCE(v_names, '{}')) n WHERE n ~ '.-[0-9a-f]{8}$');
  -- a note in the trash has its name (no unique slug among the trash)
  UPDATE content_nodes SET slug = written_slug WHERE workspace_id = p_ws AND id = ANY(COALESCE(p_ids, '{}')) AND deleted_at IS NOT NULL AND slug IS DISTINCT FROM written_slug;
  FOR r IN
    WITH ranked AS (
      SELECT c.id, c.slug, c.written_slug AS w, COALESCE(c.space_id, '00000000-0000-0000-0000-000000000000'::uuid) AS space,
             row_number() OVER (PARTITION BY COALESCE(c.space_id, '00000000-0000-0000-0000-000000000000'::uuid), c.written_slug
                                ORDER BY COALESCE(cl.wall, 0), COALESCE(cl.counter, 0), cl.origin COLLATE "C" NULLS FIRST, COALESCE(cl.seq, 0), c.id::text COLLATE "C") AS rank
        FROM content_nodes c
        -- the claim: the latest head of the note's creation, slug, deletion and space of the generation it is in (the header)
        LEFT JOIN LATERAL (SELECT x.hlc_wall AS wall, x.hlc_counter AS counter, x.origin, x.seq FROM (
                             SELECT s.hlc_wall, s.hlc_counter, s.origin, s.seq, s.gen FROM sync_stamps s
                              WHERE s.workspace_id = p_ws AND s.table_name = 'content_nodes' AND s.row_key = c.id::text AND s.field IN ('*', 'slug', 'deleted', 'space')
                             UNION ALL
                             SELECT s.hlc_wall, s.hlc_counter, s.origin, s.seq, s.gen FROM sync_stamp_heads s
                              WHERE s.workspace_id = p_ws AND s.table_name = 'content_nodes' AND s.row_key = c.id::text AND s.field IN ('*', 'slug', 'deleted', 'space')) x
                            WHERE x.gen = sync_note_gen(p_ws, c.id)
                            ORDER BY x.hlc_wall DESC, x.hlc_counter DESC, x.origin COLLATE "C" DESC, x.seq DESC LIMIT 1) cl ON true
       WHERE c.workspace_id = p_ws AND c.written_slug = ANY(v_names) AND c.deleted_at IS NULL
    ), wants AS (
      SELECT ranked.*, w || '-' || split_part(id::text, '-', 1) AS short FROM ranked
    )
    SELECT x.id, x.slug, CASE
             WHEN x.rank = 1 THEN x.w
             WHEN NOT EXISTS (SELECT 1 FROM content_nodes o WHERE o.workspace_id = p_ws AND o.written_slug = x.short AND o.deleted_at IS NULL
                                 AND COALESCE(o.space_id, '00000000-0000-0000-0000-000000000000'::uuid) = x.space)
              AND NOT EXISTS (SELECT 1 FROM wants y WHERE y.space = x.space AND y.w = x.w AND y.rank > 1 AND y.short = x.short AND y.id::text COLLATE "C" < x.id::text COLLATE "C")
               THEN x.short
             ELSE x.w || '-' || x.id::text END AS want
      FROM wants x
  LOOP
    IF r.slug IS DISTINCT FROM r.want THEN v_ids := v_ids || r.id; v_wants := v_wants || r.want; END IF;
  END LOOP;
  IF cardinality(v_ids) = 0 THEN PERFORM set_config('onden.slug_settle', '', true); RETURN; END IF;
  -- every note that changes lets go of its slug first, so none of them stands in another's way (a slug is unique among the live notes of a space)
  UPDATE content_nodes SET slug = '~' || id::text WHERE workspace_id = p_ws AND id = ANY(v_ids);
  FOR i IN 1 .. cardinality(v_ids) LOOP
    UPDATE content_nodes SET slug = v_wants[i] WHERE workspace_id = p_ws AND id = v_ids[i];
  END LOOP;
  PERFORM set_config('onden.slug_settle', '', true);
END;
$$ LANGUAGE plpgsql;

-- every name more than one live note of a space wants, settled once with the claim above (per workspace)
SELECT content_nodes_settle_slugs(g.workspace_id, '{}', g.names)
  FROM (SELECT workspace_id, array_agg(DISTINCT written_slug) AS names FROM (
          SELECT workspace_id, written_slug FROM content_nodes WHERE deleted_at IS NULL AND written_slug IS NOT NULL
           GROUP BY workspace_id, COALESCE(space_id, '00000000-0000-0000-0000-000000000000'::uuid), written_slug HAVING count(*) > 1) d
         GROUP BY workspace_id) g;
