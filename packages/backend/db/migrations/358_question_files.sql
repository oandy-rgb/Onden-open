-- 358: files a person adds to a question in the info panel's AI tab (question_files, agent_sessions.question_file_ids)
-- (docs/agents/decisions-ai-collaboration.md 「提問附檔」; services/questionFiles.ts)
--
-- WHY
--   A question could carry one picture and nothing else. A PDF or a text file belongs to the conversation, not to the note: it is kept here, for the person
--   who added it and the AI that answers them, until they clear that conversation. It is not a media file, so no address serves it.
--
-- WHAT THIS CHANGES
--   question_files                     one row per file: whose conversation (workspace, note, person), its name, the text of its pages, and a PDF's bytes.
--   agent_sessions.question_file_ids   the files added with that question.
--   Purging the note, removing the person or the workspace removes the rows (ON DELETE CASCADE). Never synced, never in an app backup.
--
-- WHAT THIS CONVERTS: nothing. No row is rewritten.
-- TIME: DDL only.
--
-- Rolling back in place: ALTER TABLE agent_sessions DROP COLUMN question_file_ids; DROP TABLE question_files; then remove this migration's row (version
--   '358_question_files') from schema_migrations. The files people added go with it.

CREATE TABLE IF NOT EXISTS question_files (
  id           uuid PRIMARY KEY,           -- chosen by the app: sending the same file again after a lost reply keeps one
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  node_id      uuid NOT NULL REFERENCES content_nodes(id) ON DELETE CASCADE,
  actor_id     uuid NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  name         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('pdf', 'text')),
  pages        text[] NOT NULL,            -- the text of each page ('' for a scanned one); a text file is cut into pages
  pdf          bytea,                      -- a PDF's bytes, to draw a page from; NULL for a text file
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'pdf') = (pdf IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS question_files_conversation_idx ON question_files (workspace_id, node_id, actor_id);
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS question_file_ids uuid[] NOT NULL DEFAULT '{}';
