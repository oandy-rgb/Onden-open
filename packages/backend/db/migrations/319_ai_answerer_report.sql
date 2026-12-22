-- 319 (main ends at 318): who answers for an AI role, for the one line in Settings › AI.
--
-- The answerer program (packages/ai-answerer) says how it runs on every poll and claim (routes/mcpSessions.ts):
--   managed   it launched the AI tool itself, locked to Onden's tools: which tool, on which computer
--   external  an AI it cannot launch or watch drives it step by step: the service name the owner passed (--name)
-- INFORMATIONAL, NOT A SECURITY CONTROL: whoever holds the role's connection code can say anything here. Nothing reads
-- these columns to allow or refuse anything; Settings only words them.
--
-- agent_runners: the last report (answerer_*), and the owner's own name for the external service, which wins over the
-- reported one when set. agent_sessions.answered_by_mode: the mode of the answerer that claimed the session (data only,
-- not shown per answer: the owner decided against a per-answer badge, 2026-12-10). Neither table is synced
-- (stampedSnapshotNeverCarried.integration.test.ts), so no stamp or trigger work. Diagnostic: no event for a report.
ALTER TABLE agent_runners
  ADD COLUMN IF NOT EXISTS answerer_mode text CHECK (answerer_mode IN ('managed', 'external')),
  ADD COLUMN IF NOT EXISTS answerer_tool text CHECK (char_length(answerer_tool) <= 80),
  ADD COLUMN IF NOT EXISTS answerer_host text CHECK (char_length(answerer_host) <= 80),
  ADD COLUMN IF NOT EXISTS answerer_name text CHECK (char_length(answerer_name) <= 80),
  ADD COLUMN IF NOT EXISTS answerer_reported_at timestamptz,
  ADD COLUMN IF NOT EXISTS external_service_name text CHECK (char_length(external_service_name) <= 80);

ALTER TABLE agent_sessions
  ADD COLUMN IF NOT EXISTS answered_by_mode text CHECK (answered_by_mode IN ('managed', 'external'));
