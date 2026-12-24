-- 321 (main ends at 320): where the vectors of the model bekko-embedding-v1-a25m live.
--
-- node_embeddings (049) holds the model before it (multilingual-e5-small), and a server keeps searching with that one
-- until every note has a vector of the new model (services/embeddings.ts). Both exist at once, and vectors of two
-- models must never be compared: a table each keeps them apart, the approximate index included (one index over both
-- would walk from one model's vectors to the other's). The old table is not changed. An older server still refuses to
-- start on a database that has this migration (db.ts DatabaseNewerThanCodeError): going back to one means
-- scripts/rollback.sh, which restores the backup taken before the upgrade, old vectors included.
--
-- Same shape as 049, and like it a derived projection of content_nodes: nothing here is user content.

CREATE TABLE IF NOT EXISTS node_embeddings_bekko (
  node_id      uuid PRIMARY KEY REFERENCES content_nodes(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  model        text NOT NULL,
  content_hash text NOT NULL,
  embedding    vector(384) NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS node_embeddings_bekko_hnsw
  ON node_embeddings_bekko USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS node_embeddings_bekko_ws ON node_embeddings_bekko (workspace_id);
