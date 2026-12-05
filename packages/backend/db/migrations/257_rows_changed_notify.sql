-- 257: every statement that writes a synced table tells listeners which rows it touched, on the channel `onden_rows`
-- (docs/architecture/proposals/frontend-state-model-2026-11-30.md §4 步 2; the reader: src/services/rowsChanged.ts).
--
-- WHAT THIS ADDS
--   onden_rows_changed()  a statement-level trigger function. Its arguments name the columns whose values say which rows (or notes) a
--                         statement touched; it reads them from the statement's transition tables and sends ONE notification per statement:
--                           {"kind":"<table>","op":"insert"|"update"|"delete","ids":["…",…]}
--                         and, when that text would pass 7900 bytes (pg_notify refuses 8000), {"kind":"<table>","op":"…","all":true} instead.
--                         A statement that touched no row sends nothing.
--   three triggers per table (<table>_rows_changed_insert / _update / _delete; a trigger with transition tables names one event), on the
--                         tables whose rows travel between devices: spine/syncClasses.json, class "stamped" and wired. Which column names the
--                         rows is chosen per table below (a task's own row also names its note: content_nodes.parent_id, block_nodes.note_id).
--                         rowsChangedNotify.integration.test.ts checks that every such table has the three triggers.
--
-- WHY A TRIGGER: a local write, a received bundle, a joined snapshot, a cascade and a quiet tidy-up write all pass through these tables, so one
-- mechanism sees all of them; nothing in the write paths (spine/mutate.ts, the bundle and snapshot code, the stamp triggers) changes. NOTIFY is
-- transactional: listeners hear it only after the transaction commits, never after a rollback, and Postgres folds identical notifications of one
-- transaction into one.
--
-- WHAT A SINGLE SERVER SEES: one pg_notify per writing statement on these tables (a statement that touched no row sends none). Postgres
-- queues a notification until every listener has read it and serializes the commits of transactions that notified (a short global lock
-- at commit); one listening connection per server reads them at once. No existing row is written, no column or stamp is added, no existing
-- trigger is changed.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place, nothing depends on it:
--   DO $$ DECLARE t text; BEGIN FOR t IN SELECT tgrelid::regclass::text FROM pg_trigger WHERE tgname LIKE '%\_rows\_changed\_insert' LOOP
--     EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_rows_changed_insert', t);
--     EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_rows_changed_update', t);
--     EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_rows_changed_delete', t); END LOOP; END $$;
--   DROP FUNCTION IF EXISTS onden_rows_changed();
-- drill: no allowance needed. No existing row is written.

CREATE OR REPLACE FUNCTION onden_rows_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text;
  parts text[] := '{}';
  ids json;
  payload text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF TG_OP <> 'DELETE' THEN parts := parts || format('SELECT %I::text AS id FROM onden_new_rows', col); END IF;
    IF TG_OP <> 'INSERT' THEN parts := parts || format('SELECT %I::text AS id FROM onden_old_rows', col); END IF;
  END LOOP;
  EXECUTE format('SELECT json_agg(DISTINCT id ORDER BY id) FROM (%s) touched WHERE id IS NOT NULL', array_to_string(parts, ' UNION ALL '))
    INTO ids;
  IF ids IS NULL THEN RETURN NULL; END IF;
  payload := json_build_object('kind', TG_TABLE_NAME, 'op', lower(TG_OP), 'ids', ids)::text;
  IF octet_length(payload) > 7900 THEN
    payload := json_build_object('kind', TG_TABLE_NAME, 'op', lower(TG_OP), 'all', true)::text;
  END IF;
  PERFORM pg_notify('onden_rows', payload);
  RETURN NULL;
END $$;

DO $$
DECLARE
  watched record;
  args text;
BEGIN
  FOR watched IN SELECT * FROM (VALUES
    ('content_nodes',            ARRAY['id', 'parent_id']),
    ('node_attributes',          ARRAY['node_id']),
    ('node_tags',                ARRAY['node_id', 'tag_id']),
    ('node_edges',               ARRAY['source_node_id', 'target_node_id']),
    ('note_pointers',            ARRAY['parent_id', 'target_id']),
    ('node_positions',           ARRAY['node_id']),
    ('spaces',                   ARRAY['id']),
    ('space_members',            ARRAY['space_id']),
    ('function_refs',            ARRAY['holder_node_id']),
    ('block_anchors',            ARRAY['note_id']),
    ('note_anchor_places',       ARRAY['note_id']),
    ('block_link_bindings',      ARRAY['note_id']),
    ('focus_sessions',           ARRAY['task_id']),
    ('review_states',            ARRAY['node_id']),
    ('actor_prefs',              ARRAY['actor_id']),
    ('actor_module_settings',    ARRAY['actor_id']),
    ('rss_mutes',                ARRAY['subscription_id']),
    ('rss_seen',                 ARRAY['subscription_id']),
    ('rss_subscriptions',        ARRAY['id']),
    ('external_calendars',       ARRAY['id']),
    ('workspaces',               ARRAY['id']),
    ('ai_edit_suggestions',      ARRAY['node_id']),
    ('ai_edit_suggestion_items', ARRAY['suggestion_id']),
    ('block_nodes',              ARRAY['note_id', 'task_id']),
    ('actors',                   ARRAY['id']),
    ('block_node_tags',          ARRAY['block_node_id'])
  ) AS w(tbl, cols) LOOP
    args := array_to_string(ARRAY(SELECT quote_literal(c) FROM unnest(watched.cols) AS c), ', ');
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER INSERT ON %I REFERENCING NEW TABLE AS onden_new_rows '
                   'FOR EACH STATEMENT EXECUTE FUNCTION onden_rows_changed(%s)', watched.tbl || '_rows_changed_insert', watched.tbl, args);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER UPDATE ON %I REFERENCING OLD TABLE AS onden_old_rows NEW TABLE AS onden_new_rows '
                   'FOR EACH STATEMENT EXECUTE FUNCTION onden_rows_changed(%s)', watched.tbl || '_rows_changed_update', watched.tbl, args);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER DELETE ON %I REFERENCING OLD TABLE AS onden_old_rows '
                   'FOR EACH STATEMENT EXECUTE FUNCTION onden_rows_changed(%s)', watched.tbl || '_rows_changed_delete', watched.tbl, args);
  END LOOP;
END $$;
