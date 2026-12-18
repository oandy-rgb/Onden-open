-- 311: two live tags of one name under one parent are a state the merge keeps, not one it refuses (issue #2562; spine/stampedMerge/README.md
-- 「跨列的唯一不由合併擋」). Until now the unique index content_nodes_class_tag_workspace_parent_title_uq (migration 039) refused the second row: two devices that
-- each made 「旅行」 under two ids before they exchanged — two people's (the maker is in a tag's derived id, issue #2553), or one person's device that made it
-- under a random id (its derived id taken by a trashed or renamed 「旅行」, or a device without its actor id) — had every bundle after refused
-- (bundle_unique_clash), for ever: the two nodes stopped exchanging.
--
-- THE RULE (the focus_sessions precedent of migration 236): the index goes; the same check stays for LOCAL writes only (content_nodes_tag_name_free below: a
-- person who makes, renames, moves or restores a tag onto a name a live sibling has is refused, 409 tag_name_conflict, as before), and lets a snapshot or a
-- bundle being taken through (sync_import_active). Both rows are kept, with every note tagged with either; which one is called what is a VIEW of the joined
-- rows, computed by every reader and never written (services/tagShownNames.ts, rules/names.ts resolveTagNames): the live tag whose creation stamp is the
-- earliest keeps the name, every other is shown as 「旅行 (2)」, 「旅行 (3)」… Nothing here writes a stamp, and nothing is sent.
--
-- WHAT A SINGLE SERVER SEES: nothing changes. The write path already asked first under the event lock (tagHierarchy.ts assertTagNameAvailable); the trigger is
-- the backstop the index was, with the same SQLSTATE (23505) and its own name (tagHierarchy.ts isTagNameConflict reads it). Two writers that race past the check
-- without the event lock could now both write; the result is the state a merge reaches, which every reader shows (the later one as 「name (2)」).
--
-- WHAT THIS ADDS
--   content_nodes_class_tag_parent_title_idx   the index the unique one was, not unique: the trigger's lookup and the written-name rule's.
--   content_nodes_tag_name_free()               (trigger content_nodes_tag_name_free) BEFORE a local write that makes a live tag or changes a live tag's title,
--                                               parent, type or life: refuses a name a live sibling has.
--   content_nodes_settle_slugs()                (migration 235's) the slug of a note that gives way is a function of the joined rows only (below).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place, only while no two live tags share a name under one parent (none can on a
-- node that never exchanged): DROP TRIGGER content_nodes_tag_name_free ON content_nodes; DROP FUNCTION content_nodes_tag_name_free(); DROP INDEX
-- content_nodes_class_tag_parent_title_idx; and migration 039's CREATE UNIQUE INDEX again; migration 235's content_nodes_settle_slugs again.
-- drill: no allowance needed. This migration writes no row.
--
-- Read-only preview for the production database (SELECT only; counts only; works with default_transaction_read_only = on). The first line: live tags that
-- share a name under one parent (must be 0 before, as the index held). The second: live notes whose slug is not the one they wrote, i.e. notes that gave way
-- to a received name, the only ones the new content_nodes_settle_slugs can give another slug the next time their group is settled (expected about 0: a
-- server that never took a bundle has none; nothing is rewritten by this migration itself).
--
--   SELECT 'live tags sharing a name under one parent (must be 0)' AS part, count(*)::bigint AS n FROM (SELECT 1 FROM content_nodes
--     WHERE node_type = 'class_tag' AND deleted_at IS NULL
--     GROUP BY workspace_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), title HAVING count(*) > 1) x
--   UNION ALL SELECT 'live notes whose slug is not their written slug (about 0)', count(*) FROM content_nodes
--     WHERE deleted_at IS NULL AND slug IS DISTINCT FROM written_slug;

DROP INDEX IF EXISTS content_nodes_class_tag_workspace_parent_title_uq;
CREATE INDEX IF NOT EXISTS content_nodes_class_tag_parent_title_idx
  ON content_nodes (workspace_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), title)
  WHERE node_type = 'class_tag' AND deleted_at IS NULL;

CREATE OR REPLACE FUNCTION content_nodes_tag_name_free() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NEW; END IF;
  -- a write that leaves a live tag's name and place as they were asks nothing (a merge may have left a sibling of its name: both stay, the view names them)
  IF TG_OP = 'UPDATE' AND OLD.node_type = 'class_tag' AND OLD.deleted_at IS NULL AND OLD.workspace_id = NEW.workspace_id
     AND OLD.title IS NOT DISTINCT FROM NEW.title AND OLD.parent_id IS NOT DISTINCT FROM NEW.parent_id THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM content_nodes o
              WHERE o.workspace_id = NEW.workspace_id AND o.node_type = 'class_tag' AND o.deleted_at IS NULL AND o.id <> NEW.id
                AND COALESCE(o.parent_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE(NEW.parent_id, '00000000-0000-0000-0000-000000000000'::uuid)
                AND o.title = NEW.title) THEN
    RAISE EXCEPTION 'a live tag of this name is under this parent already' USING ERRCODE = 'unique_violation', CONSTRAINT = 'content_nodes_tag_name_free';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER content_nodes_tag_name_free BEFORE INSERT OR UPDATE OF title, parent_id, node_type, deleted_at, workspace_id ON content_nodes FOR EACH ROW
  WHEN (NEW.node_type = 'class_tag' AND NEW.deleted_at IS NULL) EXECUTE FUNCTION content_nodes_tag_name_free();

-- THE SLUG OF A NOTE THAT GIVES WAY, as a function of the joined rows only (found by stampedTagSameNameApart: three tags 「旅行」 made apart all want `tag-旅行`).
-- Migration 235 gave every note but the earliest claim `<name>-<first eight of its id>`, and the whole id when that was taken, by a note's slug AS THIS NODE HELD
-- IT, in the order the loop met them: two notes of one group whose ids share their first eight characters, or a note whose `<name>-<eight>` another note had
-- written, ended with the eight on one node and the whole id on another, by the order the bundles came in. Now the short name is the note's when no live note
-- of the space WROTE it as its name (written_slug, a unit) and no other note of its group that gives way with the same eight has a smaller id; otherwise the
-- whole id. A group is also worked out again when a name `<name>-<eight>` it may take is settled (the note that wrote it may have come or gone).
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
        LEFT JOIN LATERAL (SELECT s.hlc_wall AS wall, s.hlc_counter AS counter, s.origin, s.seq FROM sync_stamps s
                            WHERE s.workspace_id = p_ws AND s.table_name = 'content_nodes' AND s.row_key = c.id::text AND s.field IN ('*', 'slug', 'deleted', 'space')
                            ORDER BY s.hlc_wall DESC, s.hlc_counter DESC, s.origin COLLATE "C" DESC, s.seq DESC LIMIT 1) cl ON true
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
