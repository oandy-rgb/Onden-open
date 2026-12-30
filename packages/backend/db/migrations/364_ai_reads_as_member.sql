-- 364: whether an AI may read a space is one fact: it is a member of it (issue #3922). The space switch `external_ai`
-- (「AI 可以讀」) is not read from this version on.
--
-- WHAT THIS DELETES: every membership of an AI (actors.type 'agent', except the built-in System account, which is stored as an
-- agent but is the native app's owner and reads as one; spine/spaceAccess.ts realAiSql) in a space whose `external_ai` is not on. Those AIs could not
-- read there; without this they would, as members. The owner gives it back by choosing the AI's permission in that space again.
-- The deletes are ordinary stamped writes, so a node that had the AI in such a space takes the removal too.
--
-- WHAT IS KEPT: the value of `external_ai` in spaces.capabilities stays as it is (rewriting it would be a write of every space's
-- switches, which could overwrite a change another node made to them).
--
-- Rolling back: restore the pre-upgrade backup (a removed membership cannot be worked out again in place).
--
-- Read-only preview for the production database (counts only):
--
--   SELECT 'AI memberships removed (spaces that did not let AI read)' AS part, count(*)::bigint AS n FROM space_members m
--     JOIN actors a ON a.id = m.actor_id JOIN spaces s ON s.id = m.space_id
--    WHERE a.type = 'agent' AND a.external_id IS DISTINCT FROM 'system' AND s.capabilities->>'external_ai' IS DISTINCT FROM 'true';

INSERT INTO space_members (space_id, actor_id, permission)
SELECT s.id, a.id, 'view' FROM spaces s JOIN actors a ON a.workspace_id = s.workspace_id AND a.type = 'agent'
   AND a.external_id IS DISTINCT FROM 'system'
 WHERE s.kind = 'shared' AND s.deleted_at IS NULL AND s.capabilities->>'external_ai' IS DISTINCT FROM 'true'
ON CONFLICT (space_id, actor_id) DO NOTHING;

DELETE FROM space_members m USING actors a, spaces s
 WHERE a.id = m.actor_id AND s.id = m.space_id AND a.type = 'agent' AND a.external_id IS DISTINCT FROM 'system'
   AND s.capabilities->>'external_ai' IS DISTINCT FROM 'true';
