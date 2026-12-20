-- 317: an upload that a permanent delete left without an owner is never claimed again
-- (services/purgedContent.ts forgetUnreferencedMedia, services/mediaOwners.ts claimUploadedMedia)
--
-- WHY
--   media_uploads.node_id is empty for two different files: an upload no note has been saved with yet, which the first save that names it claims
--   (migrations 095 and 107), and a file whose owning note was deleted for good while another note still names it and no note of the owner's space could
--   take it over. The data could not tell them apart, so the second kind was claimed by the next save of any note that names its address, in any space:
--   the note and every reader of its space got a file they never had, and a handwriting page taken down from the public site could be shown again.
--
-- WHAT THIS CHANGES
--   media_uploads.released_at   when a permanent delete released the file (null: never). claimUploadedMedia skips a released file for good. Nothing reads it
--                               but that claim; the read rule is unchanged: a file with no owner is read by its uploader alone (services/mediaAccess.ts).
--
-- WHAT THIS CONVERTS: nothing. The column starts empty on every row; no row is written. Files released before this migration stay as they are.
-- TIME: DDL only (a nullable column without a default).
--
-- Rolling back in place: ALTER TABLE media_uploads DROP COLUMN released_at, then remove this migration's row
--   (version '317_media_released') from schema_migrations.

ALTER TABLE media_uploads ADD COLUMN IF NOT EXISTS released_at timestamptz;
