-- The names a paragraph's `{…}` said and the tags it carried when they last answered each other (services/blockNodes.ts carriedTags).
-- This node's own: no unit, carried by no snapshot or change bundle. Rows from before stay NULL, and their names are looked up again.
ALTER TABLE block_nodes ADD COLUMN IF NOT EXISTS tags_matched jsonb;
