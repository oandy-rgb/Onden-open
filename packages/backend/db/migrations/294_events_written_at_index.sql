-- 294: indexes on the time a change was WRITTEN (services/history/bodyEvents.ts EVENT_WRITTEN_AT_SQL), which "the workspace at a moment" cuts by
-- (services/history/pointInTime.ts noteStatesAt): a change taken from another node was there at T when it was written before T, however late it arrived. Cut by
-- that time, its CTEs could use no index (the ones of domain_events are on created_at, the arrival), and the whole workspace at a moment read every event.
--
-- THE FUNCTION event_written_at(tx_meta, created_at): tx_meta.written_at when it is there, created_at otherwise. A text-to-timestamptz cast is STABLE (it reads
-- TimeZone and DateStyle), so the expression itself cannot be indexed; it is IMMUTABLE here because the one writer of written_at
-- (spine/receivedEvents.ts appendReceivedEvents) writes an ISO 8601 time in UTC with its `Z` (Date.toISOString), which every TimeZone and DateStyle read alike.
-- A writer of written_at in any other form breaks this index: write it with toISOString.
-- A cut by the written time calls the function (bodyEvents.ts EVENT_WRITTEN_AT_CUT_SQL), so the planner matches the indexes; a time only shown keeps the
-- expression, which costs less per row where no index serves it.
--
-- MEASURED (PGlite, 1,000 notes, 201,025 events over 60 days, one in ten received, T = 30 days ago, ANALYZE, median of 7): the whole workspace at T read
-- 213-275 ms cut by the written time with no index, 173-198 ms with these two (one note: 5-8 ms either way; cut by the arrival, as before the written time,
-- 95-112 ms, without the received texts). One index on (workspace_id, written time) alone scanned every event before T for each cut; the kind of event first
-- lets a note's life and the notes born after T read only their kinds. What is left is the saves of the notes without versions, a kind most events are.
--
-- WHAT A SINGLE SERVER SEES: two indexes more on domain_events (built once, now; every event after adds an entry to the first, a received one to the
-- second too). No row changes.
--
-- Rolling back: DROP INDEX domain_events_written_at_idx, domain_events_received_written_at_idx; the function stays harmless (migrations only go forward; restore the pre-upgrade backup otherwise).
-- drill: no allowance needed. This migration writes no row.

CREATE OR REPLACE FUNCTION event_written_at(p_tx_meta jsonb, p_created_at timestamptz) RETURNS timestamptz AS $$
  SELECT coalesce((p_tx_meta->>'written_at')::timestamptz, p_created_at);
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;

-- the cuts of a kind of event (a note's life, its saves, the notes born after T) by the written time
CREATE INDEX IF NOT EXISTS domain_events_written_at_idx ON domain_events (workspace_id, event_type, event_written_at(tx_meta, created_at));
-- the received changes by the written time (spine/receivedEvents.ts receivedEventSql, word for word, so the planner proves the predicate)
CREATE INDEX IF NOT EXISTS domain_events_received_written_at_idx ON domain_events (workspace_id, event_written_at(tx_meta, created_at))
  WHERE coalesce((tx_meta->>'received')::boolean, false);
