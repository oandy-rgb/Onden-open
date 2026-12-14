-- 292: a tag's claim of a reserved role travels as a unit, and the role a note HAS is derived from replicated state (the slug precedent of migration 235).
-- Until now content_nodes.reserved_key was written in place (services/reservedTags.ts adoptReservedTag, a tag made with its role) with no stamp of its own, so
-- the claim never reached another device; made a plain unit, two devices that each claimed one role for a different tag (one claims tag X; the other renamed X,
-- made a new root tag Y with the role's name and claimed it) would each send a row holding the role, and every bundle after would be refused on
-- content_nodes_reserved_key_uq (bundle_unique_clash), for ever.
--
-- THE TWO COLUMNS (as 235 split a note's slug):
--   written_reserved_key  the role the write that claimed it gave (an adoption, a tag made with its role): the unit `reserved`, stamped by the stamp trigger,
--                         carried and merged like every unit. On the node that writes it is the role the write set (content_nodes_written_reserved, below).
--   reserved_key          the role the tag HAS, which every reader uses (site settings, pages, the guards that refuse deleting a system tag): a function of
--                         replicated state only (content_nodes_settle_reserved, below). The unique index content_nodes_reserved_key_uq stays, on this column.
-- THE RULE: among the live notes (deleted_at IS NULL, the rows the unique index counts) that claim one role, the one whose claim has the smallest stamp has it
-- (the stamp of the winning head of its `reserved` unit, or of its creation when the claim came with it; stamps are ordered alike on every node, hlc.ts
-- compareOps; of two equal stamps the smaller id); every other live claimant has none. A note in the trash keeps the role it claimed: the key survives the trash,
-- as it did before (spine/reservedTagKeys.ts; the index does not count the trash), so a guard still knows a trashed system tag. When the note that has a role
-- goes (deleted, deleted for good, or made again), the role moves to the next claim by the same rule, and back when it is restored: the owner's decision of
-- 2026-12-10.
--
-- WHEN IT IS WORKED OUT AGAIN (over the whole workspace: only claimants are read, a handful of rows):
--   - after every change bundle is written back (spine/stampedMerge/dbRows.ts storeMergedRows), on the node that takes it; a note the bundle brings back from the
--     trash shows no role while the bundle is written, so the unique index never stands in the way of a write;
--   - after every local write of an input (content_nodes_then_settle_reserved*, after the stamp triggers, so the claim this very write makes is read): a claim
--     (reserved_key written by the write path), a creation with a claim, a delete, a restore (a restored note that holds a role another live note has shows none
--     until the rule gives it: content_nodes_written_reserved), a permanent delete, a note made again under its id.
--
-- WHAT A SINGLE SERVER SEES: nothing changes. Every write there goes through the write path, which keeps written_reserved_key = reserved_key (the BEFORE trigger
-- copies it), and the unique index already keeps one live holder of a role, so the rule gives every role to the note that holds it. One difference: a trashed tag
-- that holds a role another live tag holds (only from before the role was a unit: migration 100 kept the key of trashed config tags) was refused on restore by the
-- unique index; now the restore is taken and the older claim has the role. The claim's stamp is housekeeping (adoptReservedTag writes it quiet, spine/stamps.ts
-- withQuietStamps): it does not move the tag's `updated_at`. Running it writes written_reserved_key of every note that holds a role (= its role; no other column,
-- no stamp: the stamp trigger does not watch the new column until it is replaced below).
--
-- WHAT THIS ADDS
--   content_nodes.written_reserved_key, filled from reserved_key; the unit `reserved` (stamp triggers of content_nodes; dbUnits.ts UNIT_SOURCES).
--   content_nodes_written_reserved()          (triggers content_nodes_written_reserved, _insert) BEFORE a write of reserved_key or deleted_at: the write path's role is the written one; a restore that would
--                                             meet another live holder shows none until the rule decides. Not while a snapshot or a bundle is taken
--                                             (sync_import_active), nor while the rule writes (onden.reserved_settle).
--   content_nodes_settle_reserved(uuid)       the rule above, for a workspace.
--   content_nodes_reserved_inputs_changed()   (triggers content_nodes_then_settle_reserved, _insert, _delete) after a local write of an input of a note that claims.
--   content_nodes_reserved_claims_idx         the claimants of a workspace (and the notes that show a role): what the rule reads.
--   sync_unit_fields('content_nodes')        names `reserved` too, so a delete's `seen` says what it held of the claim (a claim made with the
--                                             tag follows its creation and is held through it).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: run migration 254's three content_nodes stamp triggers again; then DROP the
-- five triggers this file adds (content_nodes_written_reserved, content_nodes_written_reserved_insert, content_nodes_then_settle_reserved,
-- content_nodes_then_settle_reserved_insert, content_nodes_then_settle_reserved_delete) BEFORE the functions they call, DROP FUNCTION content_nodes_written_reserved(),
-- content_nodes_reserved_inputs_changed() and content_nodes_settle_reserved(uuid), the index and the column; DELETE FROM sync_stamps WHERE table_name =
-- 'content_nodes' AND field = 'reserved' (and the same in sync_stamp_heads) removes the stamps (nothing else reads them).
-- Run 275's sync_unit_fields again (without 'reserved').
-- drill: no allowance needed. This migration writes only content_nodes.written_reserved_key, a new column; no title, body or role changes.
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on; counts only). The first line is the rows the UPDATE
-- below writes. The second: a role no writer gives today (@onden/markdown RESERVED_TAGS: workspace-config, page; migrations 114 and 135 cleared the old ones) would
-- be refused by every receiver (dbUnits.ts checkReservedKey), so every full resend that carries it would be refused for ever: must be 0.
--
--   SELECT 'notes that get written_reserved_key (= their role; nothing else is written)' AS part, count(*)::bigint AS n FROM content_nodes WHERE reserved_key IS NOT NULL
--   UNION ALL SELECT 'notes holding a role no writer gives (must be 0)', count(*) FROM content_nodes WHERE reserved_key IS NOT NULL AND reserved_key NOT IN ('workspace-config', 'page')
--   ;
--
-- And after it ran (must be 0):
--   SELECT count(*) FROM content_nodes WHERE written_reserved_key IS DISTINCT FROM reserved_key;

ALTER TABLE content_nodes ADD COLUMN IF NOT EXISTS written_reserved_key text;
-- (only while no trigger watches the new column, i.e. on the first run, as 235 did for written_slug)
UPDATE content_nodes SET written_reserved_key = reserved_key WHERE written_reserved_key IS DISTINCT FROM reserved_key
   AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'content_nodes_written_reserved' AND tgrelid = 'content_nodes'::regclass);

-- the notes the rule reads: every claimant, and every note that shows a role (a handful per workspace)
CREATE INDEX IF NOT EXISTS content_nodes_reserved_claims_idx ON content_nodes (workspace_id) WHERE reserved_key IS NOT NULL OR written_reserved_key IS NOT NULL;

CREATE OR REPLACE FUNCTION content_nodes_written_reserved() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) OR current_setting('onden.reserved_settle', true) = 'on' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' OR NEW.reserved_key IS DISTINCT FROM OLD.reserved_key THEN NEW.written_reserved_key := NEW.reserved_key; END IF;
  -- a note brought back from the trash keeps its claim, but another live note may have the role now: it shows none until the rule, after this write, decides
  -- (the unique index counts live notes only)
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL AND NEW.reserved_key IS NOT NULL
     AND EXISTS (SELECT 1 FROM content_nodes o WHERE o.workspace_id = NEW.workspace_id AND o.reserved_key = NEW.reserved_key AND o.deleted_at IS NULL AND o.id <> NEW.id) THEN
    NEW.reserved_key := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
-- (only rows that hold a role, or are given or lose one, run it: a delete or restore of any other note does not)
CREATE OR REPLACE TRIGGER content_nodes_written_reserved_insert BEFORE INSERT ON content_nodes FOR EACH ROW
  WHEN (NEW.reserved_key IS NOT NULL OR NEW.written_reserved_key IS NOT NULL) EXECUTE FUNCTION content_nodes_written_reserved();
CREATE OR REPLACE TRIGGER content_nodes_written_reserved BEFORE UPDATE OF reserved_key, deleted_at ON content_nodes FOR EACH ROW
  WHEN (OLD.reserved_key IS DISTINCT FROM NEW.reserved_key OR NEW.reserved_key IS NOT NULL) EXECUTE FUNCTION content_nodes_written_reserved();

-- The one rule (header), for every note of the workspace that claims a role or shows one. In the caller's transaction; the writes are no person's
-- (onden.reserved_settle): they write reserved_key only, which no stamp trigger watches.
CREATE OR REPLACE FUNCTION content_nodes_settle_reserved(p_ws uuid) RETURNS void AS $$
DECLARE v_clear uuid[]; v_ids uuid[]; v_wants text[];
BEGIN
  WITH claim AS (
    SELECT c.id, c.reserved_key AS shown, c.written_reserved_key AS w, c.deleted_at IS NULL AS live,
           row_number() OVER (PARTITION BY c.written_reserved_key, c.deleted_at IS NULL
                              ORDER BY COALESCE(cl.wall, 0), COALESCE(cl.counter, 0), cl.origin COLLATE "C" NULLS FIRST, COALESCE(cl.seq, 0), c.id::text COLLATE "C") AS rank
      FROM content_nodes c
      -- the claim's stamp: the winning head of the unit `reserved` (its stamp row), or the creation's when the claim came with it (the field follows `*`). A stamp
      -- of the unit from another generation of the row is no claim of this one (a note made again under its id: its earlier generation's writes stay on their stamps)
      LEFT JOIN LATERAL (SELECT s.hlc_wall AS wall, s.hlc_counter AS counter, s.origin, s.seq FROM sync_stamps s
                          WHERE s.workspace_id = p_ws AND s.table_name = 'content_nodes' AND s.row_key = c.id::text
                            AND (s.field = '*' OR (s.field = 'reserved' AND COALESCE(s.gen, 1) = COALESCE(
                                  (SELECT g.gen FROM sync_stamps g WHERE g.workspace_id = p_ws AND g.table_name = 'content_nodes' AND g.row_key = c.id::text AND g.field = '*'), 1)))
                          ORDER BY (s.field = 'reserved') DESC LIMIT 1) cl ON true
     WHERE c.workspace_id = p_ws AND (c.reserved_key IS NOT NULL OR c.written_reserved_key IS NOT NULL)
  ), wanted AS (
    SELECT id, shown, CASE WHEN w IS NULL THEN NULL WHEN NOT live OR rank = 1 THEN w END AS want FROM claim
  )
  SELECT array_agg(id ORDER BY id) FILTER (WHERE shown IS NOT NULL AND shown IS DISTINCT FROM want),
         array_agg(id ORDER BY id) FILTER (WHERE want IS NOT NULL AND shown IS DISTINCT FROM want),
         array_agg(want ORDER BY id) FILTER (WHERE want IS NOT NULL AND shown IS DISTINCT FROM want)
    INTO v_clear, v_ids, v_wants FROM wanted;
  IF v_clear IS NULL AND v_ids IS NULL THEN RETURN; END IF;
  PERFORM set_config('onden.reserved_settle', 'on', true);
  -- every note that changes lets go of its role first, so none of them stands in another's way (a role is unique among the live notes)
  UPDATE content_nodes SET reserved_key = NULL WHERE workspace_id = p_ws AND id = ANY(COALESCE(v_clear, '{}'));
  UPDATE content_nodes c SET reserved_key = v.want FROM unnest(COALESCE(v_ids, '{}'), COALESCE(v_wants, '{}')) AS v(id, want) WHERE c.workspace_id = p_ws AND c.id = v.id;
  PERFORM set_config('onden.reserved_settle', '', true);
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION content_nodes_reserved_inputs_changed() RETURNS trigger AS $$
DECLARE v_ws uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.workspace_id ELSE NEW.workspace_id END;
BEGIN
  IF sync_import_active(v_ws) OR current_setting('onden.reserved_settle', true) = 'on' THEN RETURN NULL; END IF;
  PERFORM content_nodes_settle_reserved(v_ws);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
-- named to run AFTER the stamp triggers of content_nodes (AFTER row triggers run in name order: `then` after `sync_stamp_*`), so the rule reads the claim this
-- very write makes. Only notes that claim a role, before or after the write, fire them.
CREATE OR REPLACE TRIGGER content_nodes_then_settle_reserved AFTER UPDATE OF reserved_key, written_reserved_key, deleted_at ON content_nodes FOR EACH ROW
  WHEN (OLD.written_reserved_key IS NOT NULL OR NEW.written_reserved_key IS NOT NULL) EXECUTE FUNCTION content_nodes_reserved_inputs_changed();
CREATE OR REPLACE TRIGGER content_nodes_then_settle_reserved_insert AFTER INSERT ON content_nodes FOR EACH ROW
  WHEN (NEW.written_reserved_key IS NOT NULL) EXECUTE FUNCTION content_nodes_reserved_inputs_changed();
CREATE OR REPLACE TRIGGER content_nodes_then_settle_reserved_delete AFTER DELETE ON content_nodes FOR EACH ROW
  WHEN (OLD.written_reserved_key IS NOT NULL AND OLD.deleted_at IS NULL) EXECUTE FUNCTION content_nodes_reserved_inputs_changed();

-- The unit `reserved` (written_reserved_key) in the stamp triggers of content_nodes: migration 254's three triggers with one field more.
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_insert AFTER INSERT ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_update AFTER UPDATE ON content_nodes FOR EACH ROW
  WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.markdown IS DISTINCT FROM NEW.markdown
     OR OLD.parent_id IS DISTINCT FROM NEW.parent_id OR OLD.order_key IS DISTINCT FROM NEW.order_key
     OR OLD.hidden IS DISTINCT FROM NEW.hidden OR OLD.space_id IS DISTINCT FROM NEW.space_id
     OR OLD.written_space_id IS DISTINCT FROM NEW.written_space_id
     OR (OLD.deleted_at IS NULL) IS DISTINCT FROM (NEW.deleted_at IS NULL)
     OR OLD.written_slug IS DISTINCT FROM NEW.written_slug
     OR OLD.tag_color IS DISTINCT FROM NEW.tag_color OR OLD.node_type IS DISTINCT FROM NEW.node_type
     OR OLD.presentation IS DISTINCT FROM NEW.presentation
     OR OLD.written_reserved_key IS DISTINCT FROM NEW.written_reserved_key)
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');
CREATE OR REPLACE TRIGGER content_nodes_sync_stamp_delete AFTER DELETE ON content_nodes FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('content_nodes', 'id', 'workspace_id',
    'title=title,body=markdown,parent=parent_id,sort=order_key,hidden=hidden,space=written_space_id,deleted=deleted_at,slug=written_slug,color=tag_color,type=node_type,presentation=presentation,reserved=written_reserved_key',
    'parent=parent_id,sort=order_key,space=space_id,deleted=deleted_at');

-- The unit `reserved` among the fields that follow a note's creation (275 sync_unit_fields, word for word but for 'reserved'): a delete's `seen` names what it held
-- of each unit (275 sync_row_held), and a claim that came with the creation is held through it. Kept equal to dbUnits.ts UNIT_SOURCES `fields`
-- (stampedDeleteSeen.integration.test.ts).
CREATE OR REPLACE FUNCTION sync_unit_fields(p_label text) RETURNS text[] AS $$
  SELECT CASE p_label
    WHEN 'workspaces' THEN ARRAY['time_zone', 'day_start']
    WHEN 'actors' THEN ARRAY['name', 'write']
    WHEN 'spaces' THEN ARRAY['name', 'kind', 'owner', 'deleted', 'sealing']
    WHEN 'space_members' THEN ARRAY['permission']
    WHEN 'content_nodes' THEN ARRAY['title', 'body', 'parent', 'sort', 'hidden', 'space', 'deleted', 'slug', 'color', 'type', 'presentation', 'reserved']
    WHEN 'node_attributes' THEN ARRAY['value', 'type', 'inheritable']
    WHEN 'node_edges' THEN ARRAY['status']
    WHEN 'note_pointers' THEN ARRAY['sort', 'prefix']
    WHEN 'node_positions' THEN ARRAY['position', 'look', 'sub_canvas']
    WHEN 'note_anchor_places' THEN ARRAY['places']
    WHEN 'block_anchors' THEN ARRAY['note']
    WHEN 'block_nodes' THEN ARRAY['note', 'anchor', 'ref', 'task', 'detached']
    WHEN 'function_refs' THEN ARRAY['function', 'instance', 'holder', 'space']
    WHEN 'rss_subscriptions' THEN ARRAY['title', 'url', 'space', 'interval', 'auto_tag', 'embed', 'dismiss', 'default_tags', 'default_parent', 'fulltext', 'voice', 'display']
    WHEN 'rss_mutes' THEN ARRAY['keyword', 'source', 'expires']
    WHEN 'rss_seen' THEN ARRAY['seen']
    WHEN 'external_calendars' THEN ARRAY['name', 'color', 'enabled']
    WHEN 'actor_module_settings' THEN ARRAY['settings']
    WHEN 'ai_edit_suggestion_items' THEN ARRAY['decision', 'accepted']
    WHEN 'actor_prefs' THEN ARRAY['value']
    WHEN 'review_states' THEN ARRAY['progress']
    WHEN 'focus_sessions' THEN ARRAY['session']
    WHEN 'block_link_bindings' THEN ARRAY['anchor']
    WHEN 'stickers' THEN ARRAY['name', 'set', 'fav', 'deleted']
    ELSE ARRAY[]::text[] END;
$$ LANGUAGE sql IMMUTABLE;
