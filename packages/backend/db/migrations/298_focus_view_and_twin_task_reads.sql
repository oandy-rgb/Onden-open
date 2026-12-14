-- 298: one running focus record per person, judged by the view of decision 4.4; and two task lines devices made for one paragraph read as one task (below) (docs/architecture/proposals/distributed-ready-2026-11-12.md §4.4;
-- spine/stampedMerge/rules/focus.ts; item A60 of docs/research/sync-stage1-remaining-2026-12-09.md).
--
-- WHAT CHANGES
--   focus_sessions_one_running()   the line behind modules/tasks/focus.ts's 409 focus_running (migration 236). It refused a record with no end while ANY
--                                  record of the person had none. A merge keeps two such records when two devices each began one (4.4: both stay, the
--                                  earlier counts as ended when the next began), and the data keeps the earlier one's end empty: after the later one was
--                                  ended, that empty end made every new start fail, though the view shows nothing running. It now refuses only while a
--                                  record of the person runs in the view: no end, and no record of the person began after it (by start, then id, the
--                                  order rules/focus.ts sorts by).
-- WHY IT IS SAFE
--   Replaces one function; no data is read or written. On a node that never took a merge a person has at most one record with no end, and it is the last
--   to begin (a start while it runs was refused), so the answer is the same as before. A merge still never meets the trigger (sync_import_active).
CREATE OR REPLACE FUNCTION focus_sessions_one_running() RETURNS trigger AS $$
BEGIN
  IF sync_import_active(NEW.workspace_id) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM focus_sessions f WHERE f.actor_id = NEW.actor_id AND f.ended_at IS NULL AND f.id <> NEW.id
               AND NOT EXISTS (SELECT 1 FROM focus_sessions g WHERE g.actor_id = f.actor_id AND (g.started_at, g.id) > (f.started_at, f.id))) THEN
    RAISE EXCEPTION 'a person has one running focus record' USING ERRCODE = 'unique_violation', CONSTRAINT = 'focus_sessions_one_running';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Two task lines two devices made for one paragraph (item A43 of docs/research/sync-stage1-remaining-2026-12-09.md; the owner's (a), 2026-11-22) are READ as
-- one task: both tasks stay as they are and travel as they are; what is read of the kept one is, field by field, the later write of the two. Which tasks are a
-- pair is this node's own answer from replicated state (services/tasksStore.ts refreshTwinPairs), kept as `_twin_shown_in` on the twin task, source `derived`:
-- never stamped, never carried. The same pattern as a note's slug and a tag's reserved role.
-- WHAT IS NEW (three read functions and the index they look this node's answers up by; nothing is written, no data changes)
--   task_twins_of(ws, task)                  the twin tasks this node reads with `task` (NULL: none, almost every task)
--   task_field_shown(ws, task, twins, key)   field `key` of `task` read with `twins`: of their rows, the one whose winning write (the `value` unit's winner,
--                                            else the row's creation) is the later in the winners' order (migration 273's ORDER BY); none when the later write
--                                            removed the field (the row's tombstone). services/tasksStore.ts TASK_JOIN_SQL reads every field but status and
--                                            done-at through it for a task with twins
--   review_state_shown(ws, block, actor)     a person's review state on a paragraph card read with the cards of its task's twins: the row whose `progress`
--                                            was written later; NULL when the card has no twin (the caller reads its own row: modules/review)
-- this node's answers, looked up by the task a twin is read with (task_twins_of; services/tasksStore.ts TASK_JOIN_SQL): only those rows
CREATE INDEX IF NOT EXISTS node_attributes_twin_shown_idx ON node_attributes (value, node_id) WHERE key = '_twin_shown_in' AND source = 'derived';
CREATE OR REPLACE FUNCTION task_twins_of(p_ws uuid, p_task uuid) RETURNS uuid[] AS $$
  SELECT array_agg(x.node_id ORDER BY x.node_id) FROM node_attributes x
   WHERE x.workspace_id = p_ws AND x.key = '_twin_shown_in' AND x.source = 'derived' AND x.value = p_task::text
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION task_field_shown(p_ws uuid, p_task uuid, p_twins uuid[], p_key text) RETURNS text AS $$
  SELECT c.value FROM (
    SELECT a.value, st.origin, st.hlc_wall, st.hlc_counter, st.seq FROM node_attributes a
      LEFT JOIN LATERAL (SELECT s.origin, s.hlc_wall, s.hlc_counter, s.seq FROM sync_stamps s
                          WHERE s.workspace_id = p_ws AND s.table_name = 'node_attributes' AND s.row_key = a.node_id::text || '/' || a.key
                            AND s.field IN ('value', '*') AND NOT s.deleted ORDER BY (s.field = 'value') DESC LIMIT 1) st ON true
     WHERE a.node_id = ANY(array_append(p_twins, p_task)) AND a.key = p_key
    UNION ALL
    SELECT NULL, s.origin, s.hlc_wall, s.hlc_counter, s.seq FROM sync_stamps s
     WHERE s.workspace_id = p_ws AND s.table_name = 'node_attributes' AND s.field = '*' AND s.deleted
       AND s.row_key = ANY(SELECT n::text || '/' || p_key FROM unnest(array_append(p_twins, p_task)) n)) c
  ORDER BY COALESCE(c.origin = 'genesis', true), c.hlc_wall DESC NULLS LAST, c.hlc_counter DESC, c.origin DESC, c.seq DESC LIMIT 1
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION review_state_shown(p_ws uuid, p_block uuid, p_actor text) RETURNS text AS $$
  WITH twins AS (
    SELECT tb.id FROM block_nodes kb CROSS JOIN LATERAL unnest(task_twins_of(p_ws, kb.task_id)) AS t(id)
      JOIN block_nodes tb ON tb.workspace_id = p_ws AND tb.task_id = t.id
     WHERE kb.id = p_block AND kb.task_id IS NOT NULL)
  SELECT c.state FROM (
    SELECT r.state, st.origin, st.hlc_wall, st.hlc_counter, st.seq FROM review_states r
      LEFT JOIN LATERAL (SELECT s.origin, s.hlc_wall, s.hlc_counter, s.seq FROM sync_stamps s
                          WHERE s.workspace_id = p_ws AND s.table_name = 'review_states' AND s.row_key = r.id::text
                            AND s.field IN ('progress', '*') AND NOT s.deleted ORDER BY (s.field = 'progress') DESC LIMIT 1) st ON true
     WHERE r.workspace_id = p_ws AND r.actor_id = p_actor AND (r.block_id = p_block OR r.block_id IN (SELECT id FROM twins))) c
   WHERE EXISTS (SELECT 1 FROM twins)
  ORDER BY COALESCE(c.origin = 'genesis', true), c.hlc_wall DESC NULLS LAST, c.hlc_counter DESC, c.origin DESC, c.seq DESC LIMIT 1
$$ LANGUAGE sql STABLE;
