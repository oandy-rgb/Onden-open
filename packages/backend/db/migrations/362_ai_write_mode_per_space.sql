-- 362: what an AI may do is set per space (issue #3863, first batch). space_members.ai_write_mode says how an AI member's
-- changes to the notes of THAT space take effect: 'suggest' (each change waits for a person to accept it) or 'apply' (written
-- directly). A member who may not edit (permission 'view') reads only, whatever this says. It means nothing for a person.
--
-- WHAT NOBODY GAINS: every existing membership of an AI starts as 'suggest' (the column default), also for an AI that wrote
-- directly everywhere before; a person chooses 'apply' again space by space. actors.write_mode is no longer read by the write
-- check (spine/aiWrite.ts); the column stays.
--
-- THE UNIT: the two columns are ONE choice (只能看／建議／直接寫), so they travel as one unit: `permission` of space_members is
-- now the composite `permission+ai_write_mode` (spine/stampedMerge/dbUnits.ts; SYNC_DATA_SHAPE_VERSION 53, so a node of an
-- older shape is refused whole). A later choice wins whole, and no 'apply' is left behind 「只能看」. A backup made before this
-- has no column: its rows take the default, the stricter value.
--
-- THE UPGRADE writes no value and no stamp. A value worked out here from actors.write_mode would come from one node's copy of
-- it, which may still be waiting for a change made elsewhere: no order of stamps then says which node's answer a person meant.
-- The default is the same on every node and never widens what an AI may do.
--
-- Values of the old unit kept beside a winner (sync_stamp_heads, kept_value) are rewritten in the new form.
--
-- Rolling back: restore the pre-upgrade backup. In place: restore the three triggers from migration 199's form, turn the values
-- kept for space_members back into the permission alone, then ALTER TABLE space_members DROP COLUMN ai_write_mode.
--
-- Read-only preview for the production database (counts only):
--
--   SELECT 'AI memberships that wrote directly and will only suggest' AS part, count(*)::bigint AS n FROM space_members m
--     JOIN actors a ON a.id = m.actor_id WHERE a.type = 'agent' AND a.write_mode = 'apply' AND m.permission = 'edit';

ALTER TABLE space_members ADD COLUMN IF NOT EXISTS ai_write_mode text NOT NULL DEFAULT 'suggest' CHECK (ai_write_mode IN ('suggest', 'apply'));

-- the unit's old values (a permission alone) in the composite's form (sync_composite)
UPDATE sync_stamp_heads SET value = jsonb_build_object('permission', value, 'ai_write_mode', 'suggest')::text
 WHERE table_name = 'space_members' AND field = 'permission' AND value IS NOT NULL AND left(value, 1) <> '{';
UPDATE sync_stamp_heads SET content_hash = sync_genesis_hash(sync_content_text(value))
 WHERE table_name = 'space_members' AND field = 'permission' AND origin = 'genesis' AND value IS NOT NULL;
UPDATE sync_stamps SET kept_value = jsonb_build_object('text', jsonb_build_object('permission', kept_value ->> 'text', 'ai_write_mode', 'suggest')::text)
 WHERE table_name = 'space_members' AND field = 'permission' AND kept_value ->> 'text' IS NOT NULL AND left(kept_value ->> 'text', 1) <> '{';

CREATE OR REPLACE TRIGGER space_members_sync_stamp_insert AFTER INSERT ON space_members FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('space_members', 'space_id,actor_id', 'space:space_id', 'permission=permission+ai_write_mode', 'permission^permission', '', '');
CREATE OR REPLACE TRIGGER space_members_sync_stamp_update AFTER UPDATE OF permission, ai_write_mode ON space_members FOR EACH ROW
  WHEN (OLD.permission IS DISTINCT FROM NEW.permission OR OLD.ai_write_mode IS DISTINCT FROM NEW.ai_write_mode)
  EXECUTE FUNCTION sync_stamp_trigger('space_members', 'space_id,actor_id', 'space:space_id', 'permission=permission+ai_write_mode', 'permission^permission', '', '');
CREATE OR REPLACE TRIGGER space_members_sync_stamp_delete AFTER DELETE ON space_members FOR EACH ROW
  EXECUTE FUNCTION sync_stamp_trigger('space_members', 'space_id,actor_id', 'space:space_id', 'permission=permission+ai_write_mode', 'permission^permission', '', '');
