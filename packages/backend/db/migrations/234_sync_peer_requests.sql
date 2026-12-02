-- 234: a device's request to be admitted, waiting for the owner to confirm it on a signed-in page (docs/architecture/proposals/own-node-transport-2026-11-22.md
-- §3.1, §3.8; batch 8). Adds only: one table and its indexes. No existing row is read, changed or deleted.
--
-- WHAT THIS ADDS
--   sync_peer_requests   one row per request (services/peerAdmission.ts). `id` is the request id the device shows in its QR code. The device's secret S is
--                        never stored, only its SHA-256 (`secret_hash`): the request id alone collects nothing. A request is good for 10 minutes by the
--                        database's clock (`expires_at`); it is confirmed once (`confirmed_at`, `confirmed_by`, and `peer_id` the sync_peers row the
--                        confirmation made). `from_address` is the address the request came from, for the limit of requests per address.
--                        `wrong_codes`: how many times the owner typed six digits that are not the ones the device shows. From the third
--                        (`wrong_codes >= 3`) the request is voided: `expires_at` is left as it was, and every reader asks `wrong_codes` (the
--                        confirmation and collect answer `peer_request_voided`, and it no longer counts as open toward the 3 open requests), so the
--                        digits cannot be guessed.
--                        Node-local (src/spine/syncClasses.json). An expired row stays (a few small rows: at most 5 per address in 10 minutes); clearing
--                        them is the device list's (batch 10), with an authority a temporary session cannot reach.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DROP TABLE sync_peer_requests (nothing reads it while ONDEN_PEER_TRANSPORT
-- is off).
-- drill: no allowance needed. This migration writes no row of any table the drill compares.
--
-- Read-only preview for the production database (SELECT only; works with default_transaction_read_only = on; counts only):
--
--   SELECT 'sync_peer_requests rows this migration adds' AS part, 0::bigint AS rows
--   UNION ALL SELECT 'the table exists already', count(*) FROM pg_class WHERE relname = 'sync_peer_requests'
--   ;

CREATE TABLE IF NOT EXISTS sync_peer_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  node text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('desktop', 'browser', 'server')),
  secret_hash text NOT NULL,
  from_address text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  wrong_codes integer NOT NULL DEFAULT 0,
  confirmed_at timestamptz,
  confirmed_by uuid REFERENCES actors(id) ON DELETE SET NULL,
  peer_id uuid REFERENCES sync_peers(id) ON DELETE SET NULL
);

-- the open-request count and the per-address limit read by this
CREATE INDEX IF NOT EXISTS sync_peer_requests_expires_idx ON sync_peer_requests (workspace_id, expires_at);
