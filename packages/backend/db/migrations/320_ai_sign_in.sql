-- 320 (main ends at 319): an AI program connects by signing in (OAuth 2.1 authorization code with PKCE, and the
-- device flow), instead of a pasted connection code. docs/architecture/proposals/ai-sign-in-2026-12-23.md.
--
-- WHAT A CONNECTION MAY DO lives only in agent_tokens (actor, access, tools, expiry, revocation; re-checked at every
-- write by spine/currentActor.ts). A sign-in makes one ordinary agent_tokens row; the tables here hold only how its
-- secret is handed over and renewed, and grant nothing.
--
--   oauth_clients          programs that registered themselves (dynamic registration). Their name is their own claim.
--   oauth_requests         one attempt to connect, waiting for the owner's answer and then for the program to collect.
--   agent_token_sign_ins   for a token made by sign-in: when its present access secret stops, and the refresh secret.
--
-- Node-local like agent_tokens (spine/syncClasses.json): not synced, not backed up. Secrets are stored as SHA-256 only.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client_name text NOT NULL CHECK (char_length(client_name) BETWEEN 1 AND 80),
  redirect_uris text[] NOT NULL,
  registered_address text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS oauth_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('code', 'device')),
  client_id text NOT NULL,
  client_name text NOT NULL,
  client_site text,
  redirect_uri text,
  state text,
  code_challenge text,
  asked_access text NOT NULL CHECK (asked_access IN ('read', 'write')),
  requester_address text NOT NULL,
  user_code_hash text UNIQUE,
  secret_hash text UNIQUE,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'allowed', 'refused', 'used')),
  token_id uuid REFERENCES agent_tokens(id) ON DELETE CASCADE,
  last_polled_at timestamptz,
  owner_opened_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agent_token_sign_ins (
  token_id uuid PRIMARY KEY REFERENCES agent_tokens(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  refresh_family_hash text UNIQUE,
  refresh_hash text,
  previous_refresh_hash text,
  rotated_at timestamptz NOT NULL DEFAULT now()
);
