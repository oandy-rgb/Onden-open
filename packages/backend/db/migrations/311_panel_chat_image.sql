-- Only the current question carries image data. endSession discards it on every terminal path.
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS question_jpeg text;
