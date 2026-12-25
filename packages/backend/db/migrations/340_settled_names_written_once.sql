-- 340: settling the names of the notes a bundle made writes each note once (test/stampedBundleScale.integration.test.ts "a bundle of 5,000 new notes").
--
-- WHY. content_nodes_settle_slugs (migration 314) first makes every note whose slug changes let go of it (`~<id>`), so none stands in another's way, then gives
-- each its slug in a statement of its own. A note a bundle has just made holds `~<id>` already (dbRows.ts storeTable), so an import of 5,000 notes wrote every one
-- of them twice, with every index of the table (the slug is indexed) and every trigger. It is ONE statement to the server, whose limit is 15 seconds: on a busy
-- machine the limit cut it off and the whole bundle was refused (public CI, wave 99).
--
-- WHAT. Migration 314's text, but: a note that has let go already is not written again, and the new slugs are given in one statement. Which slug a note gets is unchanged.
--
-- Rolling back: migration 314's content_nodes_settle_slugs again (without its last SELECT) and DELETE FROM schema_migrations WHERE version = '340_settled_names_written_once'.
-- No data changes either way.

CREATE OR REPLACE FUNCTION content_nodes_settle_slugs(p_ws uuid, p_ids uuid[], p_names text[]) RETURNS void AS $$
DECLARE r record; v_names text[]; v_want text; v_ids uuid[] := '{}'; v_wants text[] := '{}';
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
  -- (a note a bundle has just made has let go already)
  UPDATE content_nodes SET slug = '~' || id::text WHERE workspace_id = p_ws AND id = ANY(v_ids) AND slug IS DISTINCT FROM '~' || id::text;
  UPDATE content_nodes c SET slug = x.want FROM unnest(v_ids, v_wants) AS x(id, want) WHERE c.workspace_id = p_ws AND c.id = x.id;
  PERFORM set_config('onden.slug_settle', '', true);
END;
$$ LANGUAGE plpgsql;
