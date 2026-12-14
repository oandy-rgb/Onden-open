-- 310: the link look-up indexes hold a bounded key of each name, so no name, however long, can refuse a save; and a link's aliases are found by an index.
-- Only indexes and the two functions they are built on: no table, column, trigger or row is added, changed or deleted.
--
-- WHY.
--   1. note_link_index_lc_idx / note_link_index_slug_idx (migration 146) were GIN indexes on the whole link targets of a note's text. GIN refuses an entry over
--      2,712 bytes, so a note whose text links to a title of 2,800 bytes (700 four-byte characters) failed its whole save with "index row size 2816 exceeds
--      maximum 2712": a derived index blocked a write of the user's text. Now they key each target cut to its first 500 characters (link_index_keys: at most
--      2,000 bytes, as content_nodes_title_key_idx does, migration 241). The table keeps the whole targets; the look-up (services/wikilinkEdges.ts
--      indexRowsNaming) finds the rows by the cut keys and compares the whole targets after, and the exact link rule (linkMatchesNodeSql) decides as before.
--   2. the notes a `[[link]]` names by an alias (wikilinkEdges.ts linkCandidatesSql, every save of a note that holds a link) were found by reading every
--      `aliases` attribute of the workspace (node_attributes_key_idx answers `key = 'aliases'`, not the alias): the cost of a save grew with the notes that have
--      aliases, and an import of an Obsidian folder whose pages mostly have aliases with the square of its pages. node_attributes_alias_key_idx keys each
--      alias as the alias rule compares it (lower-cased in NFC; a JSON array element by element, a bare value whole), cut the same way.
-- Case, Unicode normalisation, spaces and the other rules of a link do not change: the keys only find candidates, and every candidate is checked by the same
-- exact rule as before. Equal names have equal keys, so every name the rule accepts is found.
-- alias_index_keys never raises, so the index refuses no row: an alias value that starts with `[` but is no JSON array has no key. A save with links no
-- longer reads such a value (the old full read raised on it at every save with a link in the workspace). Whether the value can be written is unchanged:
-- relinkTarget reads a note's aliases as JSON (wikilinkEdges.ts nodeAliasesSql), so an attribute write of it, which relinks its note, still fails
-- (test/wikilinkRelinkIndex.integration.test.ts pins it).
--
-- Cost: the two GIN indexes are rebuilt and one partial GIN index is built, in this migration's transaction (no CONCURRENTLY, docs/agents/migrations.md
-- rule 6). note_link_index has one row a note with a few keys each, and the alias index one entry an alias: about the cost of migration 241's indexes, a few
-- seconds for a hundred thousand notes. DROP INDEX takes an ACCESS EXCLUSIVE lock on note_link_index (no read or write of it until the migration commits)
-- and the alias index build a SHARE lock on node_attributes (reads go on, writes wait). Migrations run when the backend starts, before it serves requests
-- (server.ts calls db.ts migrate() before serve), so this backend serves nothing meanwhile; another process on the same database would wait (an old
-- backend still running during a deploy, psql).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: DROP INDEX note_link_index_lc_key_idx, note_link_index_slug_key_idx,
-- node_attributes_alias_key_idx; CREATE INDEX note_link_index_lc_idx / note_link_index_slug_idx as migration 146 (with fastupdate = off, 241);
-- DROP FUNCTION link_index_keys(text[]), alias_index_keys(text). A long link target then refuses its save again.
-- drill: no allowance needed. This migration writes no row of any table.
--
-- Read-only preview for the production database (SELECT only): how much the rebuild reads, and whether any key is already near the limit
-- (a row over 2,712 bytes cannot exist: its save failed):
--   SELECT count(*) AS rows, sum(cardinality(link_lc) + cardinality(link_slug)) AS keys,
--          max((SELECT max(octet_length(k)) FROM unnest(link_lc || link_slug) k)) AS longest_key_bytes,
--          pg_size_pretty(pg_relation_size('note_link_index_lc_idx') + pg_relation_size('note_link_index_slug_idx')) AS old_index_size
--     FROM note_link_index;
--   SELECT count(*) AS aliases_rows FROM node_attributes WHERE key = 'aliases';
-- After: the old two indexes gone and the three new ones present:
--   SELECT relname FROM pg_class WHERE relname IN ('note_link_index_lc_idx', 'note_link_index_slug_idx', 'note_link_index_lc_key_idx',
--     'note_link_index_slug_key_idx', 'node_attributes_alias_key_idx');

-- The key a link index entry is held by: each target cut to its first 500 characters (as content_nodes_title_key_idx cuts a title, migration 241).
CREATE OR REPLACE FUNCTION link_index_keys(p_keys text[]) RETURNS text[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT ARRAY(SELECT left(k, 500) FROM unnest(p_keys) k) $$;

-- The keys of an `aliases` attribute value, as linkMatchesNodeSql's alias rule reads it (wikilinkEdges.ts aliasNamedSql), cut like link_index_keys.
CREATE OR REPLACE FUNCTION alias_index_keys(p_value text) RETURNS text[]
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF p_value LIKE '[%' THEN
    RETURN ARRAY(SELECT left(lower(normalize(a, NFC)), 500) FROM jsonb_array_elements_text(p_value::jsonb) a);
  END IF;
  RETURN ARRAY[left(lower(normalize(p_value, NFC)), 500)];
EXCEPTION WHEN others THEN
  RETURN '{}'::text[];
END;
$$;

DROP INDEX IF EXISTS note_link_index_lc_idx;
DROP INDEX IF EXISTS note_link_index_slug_idx;
CREATE INDEX IF NOT EXISTS note_link_index_lc_key_idx ON note_link_index USING gin (link_index_keys(link_lc)) WITH (fastupdate = off);
CREATE INDEX IF NOT EXISTS note_link_index_slug_key_idx ON note_link_index USING gin (link_index_keys(link_slug)) WITH (fastupdate = off);
CREATE INDEX IF NOT EXISTS node_attributes_alias_key_idx ON node_attributes USING gin (alias_index_keys(value)) WITH (fastupdate = off) WHERE key = 'aliases';
