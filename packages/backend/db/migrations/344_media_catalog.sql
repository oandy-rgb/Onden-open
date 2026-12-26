-- 344: one catalog of the media files this workspace holds (docs/architecture/proposals/attachment-replication-2026-12-13.md, batch 1:
-- §2.2, §2.3, §6.1, §11). Nothing leaves the node yet: no bundle item, no snapshot layer, no peer route (that is batches 2-3).
-- SYNC_DATA_SHAPE_VERSION is unchanged.
--
-- WHAT THIS ADDS
--   media_files      one row per stored upload, import or restored file: its name (the identity every note, site and link uses), the
--                    target space, the sha-256 and size of the bytes as stored, the extension, who stored it and how. Written by the
--                    node that wrote the bytes, in the transaction that records them (services/mediaCatalog.ts recordMediaFile); the hash of
--                    a file from before this migration is filled in later by a background pass that reads the file (services/
--                    mediaHashBackfill.ts) — never here: a migration does not read the media directory (proposal §11 batch 1).
--                    released_at (was media_uploads.released_at, migration 317): a permanent delete left the file with no owner; no later
--                    save claims it (services/mediaOwners.ts claimUploadedMedia).
--   media_claims     the first note saved with a reference to an upload (was media_uploads.node_id). Append-only: a note deleted for good
--                    no longer rewrites it (no foreign key, no ON DELETE SET NULL). Who owns a file now is computed
--                    (services/mediaOwners.ts mediaUpload, proposal §2.3). The hand-over a permanent delete makes to a note of the
--                    same space (services/purgedContent.ts forgetUnreferencedMedia) is one more row.
--   generated_media  a file the server made itself (a published handwriting page `ink-<sha256>.svg`) and the note it belongs to. Not in the
--                    catalog and never carried (proposal §2.2): the node that publishes makes it again. Never claimed or handed over.
--                    The row outlives its note (ON DELETE SET NULL, not CASCADE): the file can stay after a permanent delete, kept by a stored
--                    snapshot that still names it, and a file with no row would be readable by any signed-in member (the rule for files from
--                    before 090). With no note it is its publisher's alone.
--   media_held       THIS node's record of which catalog files it holds whole, checked against their hash (node-local).
--
-- WHAT THIS CONVERTS: every media_uploads row goes to the tables above — an `ink-*.svg` name to generated_media (node_id as it is), any
-- other to media_files (origin 'upload', released_at as it is) with its node_id as the one claim. imported_media stays as it is (the
-- node-local index "this person imported these bytes before", proposal §2.2); each of its files also gets a catalog row (origin 'import').
--
-- WHAT THIS REMOVES: the table media_uploads (proposal §2.2 「media_uploads 的去向」, §10 answered 2026-12-13) — only when every row could
-- be moved. A name outside the media-id grammar (@onden/markdown isMediaId; no upload since 090 writes one and no read route serves it)
-- cannot be catalogued. If there is any such row, nothing is deleted or rewritten: the whole table is renamed to media_uploads_unmoved,
-- which no code reads or writes.
--
-- READ-ONLY PREVIEW (before upgrading; a database at 317 or later):
--   BEGIN READ ONLY;
--   SELECT count(*) AS uploads,
--          count(*) FILTER (WHERE starts_with(filename, 'ink-')) AS generated_pages,
--          count(*) FILTER (WHERE NOT starts_with(filename, 'ink-')
--                             AND filename !~ '^[A-Za-z0-9_-]([A-Za-z0-9._-]*[A-Za-z0-9_-])?$') AS unmovable_names,  -- > 0: table kept
--          count(*) FILTER (WHERE node_id IS NULL AND released_at IS NULL) AS unclaimed,
--          count(*) FILTER (WHERE released_at IS NOT NULL) AS released
--     FROM media_uploads;
--   SELECT count(DISTINCT filename) AS imported_files FROM imported_media;
--   ROLLBACK;
--
-- ROLLING BACK: restore the backup taken before the upgrade (older code refuses a database that has this migration, and needs
-- media_uploads). Writes made after the upgrade are lost with it.
-- TIME: one pass over media_uploads and imported_media; no file is read.

CREATE TABLE IF NOT EXISTS media_files (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- @onden/markdown isMediaId; a generated page is never catalogued
  filename text NOT NULL CHECK (filename ~ '^[A-Za-z0-9_-]([A-Za-z0-9._-]*[A-Za-z0-9_-])?$' AND NOT starts_with(filename, 'ink-')),
  -- the space it was uploaded into; null: not known (older files, imports, restores)
  space_id uuid,
  -- of the bytes as stored (after an upload's re-encode); null until the background pass has read a file from before 304
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint CHECK (size_bytes >= 0),
  extension text NOT NULL CHECK (extension ~ '^\.[a-z0-9]+$'),
  uploader_actor_id text NOT NULL,  -- actors.id as text, like imported_media.actor_id
  -- how it came: an upload and a restored file are owned by the first note that claims them; an import by its oldest referencing note
  origin text NOT NULL CHECK (origin IN ('upload', 'import', 'restore')),
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,  -- a permanent delete left it with no owner: never claimed again
  PRIMARY KEY (workspace_id, filename),
  CHECK ((sha256 IS NULL) = (size_bytes IS NULL))
);
-- The file store is shared by every workspace on a node (services/mediaFiles.ts). A name is one file, and more than one workspace may
-- hold it: a backup of one restored into another here (services/backupRestore.ts). Its bytes go with the last record that names it.
CREATE INDEX IF NOT EXISTS media_files_filename_idx ON media_files (filename);
CREATE INDEX IF NOT EXISTS media_files_hash_pending_idx ON media_files (created_at) WHERE sha256 IS NULL;

CREATE TABLE IF NOT EXISTS media_claims (
  workspace_id uuid NOT NULL,
  filename text NOT NULL,
  node_id uuid NOT NULL,          -- no foreign key: a claim outlives its note (proposal §2.3)
  claim_order bigint GENERATED ALWAYS AS IDENTITY,  -- which claim came first on this node; batch 2 orders by the writing transaction's position
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, filename, node_id),
  FOREIGN KEY (workspace_id, filename) REFERENCES media_files (workspace_id, filename) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS media_claims_node_idx ON media_claims (workspace_id, node_id);

CREATE TABLE IF NOT EXISTS generated_media (
  filename text PRIMARY KEY CHECK (starts_with(filename, 'ink-')),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- null: the note was deleted for good (before 344: media_uploads.node_id set to NULL; since: this foreign key); its publisher alone
  -- reads the page. The row stays for as long as the file does — a file with no row would fall to the rule for files from before 090
  -- (any signed-in member reads it) — and goes with the file (services/media.ts removeMediaFiles).
  node_id uuid REFERENCES content_nodes(id) ON DELETE SET NULL,
  uploader_actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS generated_media_node_idx ON generated_media (workspace_id, node_id);

CREATE TABLE IF NOT EXISTS media_held (
  workspace_id uuid NOT NULL,
  filename text NOT NULL,
  held_at timestamptz NOT NULL DEFAULT now(),
  last_read_at timestamptz,
  PRIMARY KEY (workspace_id, filename),
  FOREIGN KEY (workspace_id, filename) REFERENCES media_files (workspace_id, filename) ON DELETE CASCADE
);

-- The rows of media_uploads, moved once: a second run (no table of that name is left) finds nothing to move.
DO $$
BEGIN
  IF to_regclass('media_uploads') IS NULL THEN RETURN; END IF;
  -- An upload: every row that is not a generated page. Its extension is the name's (an older name without one keeps '.bin', which no
  -- allowlist accepts, so nothing is served differently: the read route asks MIME by the name, not by this column).
  INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin, created_at, released_at)
  SELECT workspace_id, filename, coalesce(lower(substring(filename from '(\.[A-Za-z0-9]+)$')), '.bin'), uploader_actor_id, 'upload', created_at, released_at
    FROM media_uploads
   WHERE NOT starts_with(filename, 'ink-')
     AND filename ~ '^[A-Za-z0-9_-]([A-Za-z0-9._-]*[A-Za-z0-9_-])?$'
  ON CONFLICT DO NOTHING;

  INSERT INTO media_claims (workspace_id, filename, node_id, claimed_at)
  SELECT m.workspace_id, m.filename, m.node_id, m.created_at
    FROM media_uploads m JOIN media_files f ON f.workspace_id = m.workspace_id AND f.filename = m.filename
   WHERE m.node_id IS NOT NULL
   ORDER BY m.created_at, m.filename
  ON CONFLICT DO NOTHING;

  INSERT INTO generated_media (filename, workspace_id, node_id, uploader_actor_id, created_at)
  SELECT filename, workspace_id, node_id, uploader_actor_id, created_at
    FROM media_uploads
   WHERE starts_with(filename, 'ink-')
  ON CONFLICT DO NOTHING;

  IF EXISTS (SELECT 1 FROM media_uploads WHERE NOT starts_with(filename, 'ink-')
              AND filename !~ '^[A-Za-z0-9_-]([A-Za-z0-9._-]*[A-Za-z0-9_-])?$') THEN
    ALTER TABLE media_uploads RENAME TO media_uploads_unmoved;
  ELSE
    DROP TABLE media_uploads;
  END IF;
END $$;

-- An import: its importer is the uploader. A name already catalogued as an upload keeps that row.
INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin)
SELECT DISTINCT ON (workspace_id, filename) workspace_id, filename, extension, actor_id, 'import'
  FROM imported_media
 ORDER BY workspace_id, filename
ON CONFLICT DO NOTHING;

