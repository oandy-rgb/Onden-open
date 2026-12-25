-- 351: which notes a shortcut joined is kept after the shortcut is removed (issue #3241).
--
-- WHY. The removal of a shortcut travels as its stamps, whose row key is the shortcut's own id. A reader who may not read its parent or target is not sent the
-- shortcut while it is there; once it was gone nothing on the node said which notes it joined, so the removal (ids, who, when) was sent to that reader.
--
-- WHAT. note_pointer_ends: one row per shortcut id this node has held, with its parent and target; a trigger on note_pointers writes it and nothing deletes it
-- with the shortcut. Node-local: never carried, never merged. The scope rule for a gone row reads it (spine/snapshotTables.ts goneOutOfScopeSql). The
-- shortcuts there now are filled in. One removed before this migration has no row here and its removal is judged as before.
--
-- Rolling back: DROP TRIGGER note_pointers_keep_ends ON note_pointers; DROP FUNCTION note_pointer_keep_ends(); DROP TABLE note_pointer_ends; and
-- DELETE FROM schema_migrations WHERE version = '351_shortcut_ends_outlive_it'. No user data changes either way.

CREATE TABLE IF NOT EXISTS note_pointer_ends (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id text NOT NULL,
  parent_id uuid,
  target_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, id)
);

CREATE OR REPLACE FUNCTION note_pointer_keep_ends() RETURNS trigger AS $$
BEGIN
  INSERT INTO note_pointer_ends (workspace_id, id, parent_id, target_id) VALUES (NEW.workspace_id, NEW.id::text, NEW.parent_id, NEW.target_id)
    ON CONFLICT (workspace_id, id) DO UPDATE SET parent_id = EXCLUDED.parent_id, target_id = EXCLUDED.target_id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER note_pointers_keep_ends AFTER INSERT OR UPDATE OF parent_id, target_id ON note_pointers
  FOR EACH ROW EXECUTE FUNCTION note_pointer_keep_ends();

INSERT INTO note_pointer_ends (workspace_id, id, parent_id, target_id)
  SELECT workspace_id, id::text, parent_id, target_id FROM note_pointers
  ON CONFLICT (workspace_id, id) DO NOTHING;
