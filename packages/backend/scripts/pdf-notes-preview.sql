-- PDF notes: what converting them to the page-list shape would touch. READ-ONLY, counts and byte totals only:
-- no titles, no text, no ids, no file names. Run it BEFORE anyone is asked to approve the conversion
-- (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md, section 5; step 0 of section 8).
--
--   psql "$DATABASE_URL" -f packages/backend/scripts/pdf-notes-preview.sql
--
-- Needs PostgreSQL 16 or later (pg_input_is_valid, so a stored value that is not JSON is counted, not fatal).
--
-- Output: one table with the columns  k | item | live | trashed.
--   k        the number of the proposal's section 5 table (01 … 12) and a sub-line.
--   live     rows of notes that are in use (content_nodes.deleted_at IS NULL).
--   trashed  rows of notes that are in the trash (deleted_at set; they can come back, so the conversion has to cover them).
--   Which side a row falls on is decided by the thing counted: the PDF note itself, except lines 05.10, 05.11 and 12.1 to 12.2, which
--   count the child notes and use the child's own state, and 06.x, which use the state of the PDF note that is pointed at.
--   A value of NULL means "the database cannot say", never zero.
--
-- What the database CANNOT count, and what stands in for it:
--   03.1  How many pages the PDFs have in all: the server holds no PDF reader, only the browser knows. 03.2 and 03.3 give the pages that
--         carry something (strokes, text boxes, pictures), which is what the conversion moves.
--   02.10 Whether `unitsFrom` still matches the older fields: the fingerprint is a hash computed in TypeScript (inkPages.ts
--         legacyFingerprint). The SQL counts the notes that have both (it cannot tell which agree); 02.9 (units without unitsFrom) are
--         certainly stale. The conversion itself skips a mismatch and reports it.
--   02.12 Whether a `requires` name is one this version understands (TypeScript list): the SQL counts every non-empty `requires`.
--   06.3  Embeds are not stored as edges. The count is a title match on `![[title` (lower-case, followed by ]] | # ^), so a link by
--         slug or alias is missed and two notes with the same title are counted for both. The notes that embed include notes in the
--         trash. It compares every PDF note's title with the full text of every note of its workspace: on a large site, time it first.
--   10.2 / 10.3  "A person wrote in it" is judged by the text, not by whether a save exists: a rename leaves the text as extracted
--         (10.2); a person's save that changed the text makes it 10.3; a system job's rewrite of the text (the block-id tidy) does not.
--         The rule is spelled out above the body_saves query below.
--   09.x  Only the database is read. A file that is in the media catalog (media_files, migration 344) but gone from the disk is checked by the operator against a
--         file-name list; this script only says how many notes name an upload row that does not exist.
-- Strokes (02.3) include strokes that were erased (erasing marks them in `erased`, it does not remove them).

BEGIN READ ONLY;

WITH
-- One row per PDF note (a pdf_url attribute), live and trashed, with the attribute values this report reads.
pdf AS (
  SELECT c.id, c.workspace_id, c.parent_id, c.deleted_at IS NOT NULL AS trashed,
         c.markdown, c.title, u.value AS url,
         (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = 'ink_data')        AS ink,
         (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = 'note_ink')        AS note_ink,
         (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = 'page_text')       AS page_text,
         (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = 'page_images')     AS page_images,
         (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = 'pdf_annotations') AS old_annotations,
         (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = '_published')      AS published,
         (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = '_pinned')         AS pinned
    FROM content_nodes c
    JOIN node_attributes u ON u.node_id = c.id AND u.key = 'pdf_url'
),
-- Each stored JSON value is parsed once, and only when it is valid JSON.
f AS (
  SELECT p.*,
         (p.ink IS NOT NULL AND p.ink <> '') AS has_ink,
         CASE WHEN p.ink IS NOT NULL AND p.ink <> '' AND pg_input_is_valid(p.ink, 'jsonb') THEN p.ink::jsonb END AS j,
         CASE WHEN p.page_text   IS NOT NULL AND p.page_text   <> '' AND pg_input_is_valid(p.page_text,   'jsonb') THEN p.page_text::jsonb END   AS jtext,
         CASE WHEN p.page_images IS NOT NULL AND p.page_images <> '' AND pg_input_is_valid(p.page_images, 'jsonb') THEN p.page_images::jsonb END AS jimages,
         CASE WHEN p.old_annotations IS NOT NULL AND p.old_annotations <> '' AND pg_input_is_valid(p.old_annotations, 'jsonb') THEN p.old_annotations::jsonb END AS jold,
         (p.url LIKE '/api/media/%') AS local_url,
         regexp_replace(p.url, '^.*/', '') AS file_name
    FROM pdf p
),
g AS (
  SELECT f.*,
         (f.j IS NOT NULL AND jsonb_typeof(f.j) = 'object') AS ink_obj,
         coalesce((f.j IS NOT NULL AND jsonb_typeof(f.j) = 'object' AND (f.j ? 'pages' OR f.j ? 'units' OR f.j ? 'annotations') AND NOT f.j ? 'strokes'), false) AS is_envelope
    FROM f
),
-- 10.2 / 10.3: whether a person changed the text after the note was made, judged by content, not by the presence of a save. A save of
-- the title alone carries the same body hash as the save before it (services/nodeUpdate.ts hashes the body on a title change too), so it
-- does not count; a save whose body hash differs from the save before it does. The first save of the note (NODE_CREATED, version kind
-- 'created' or 'baseline') is the extracted text. A system job's rewrite of the text (system.block_id_migration and the other system
-- tidies: actor_type 'system', version author 'automatic') is not a person's text and does not count. A person's save with no earlier
-- save on record (an old note whose creation was never recorded) counts: nothing shows it kept the extracted text.
-- Both the version list (note_versions) and the event log are read, so a merged version from another device counts as well.
body_saves AS (
  SELECT x.note_id, x.person AND x.later AND x.hash IS DISTINCT FROM x.prev_hash AS person_changed_text
    FROM (SELECT e.target_id::uuid AS note_id, e.payload ->> 'body_hash' AS hash,
                 lag(e.payload ->> 'body_hash') OVER (PARTITION BY e.target_id ORDER BY e.id) AS prev_hash,
                 e.event_type <> 'NODE_CREATED' AS later,
                 e.actor_type <> 'system' AND coalesce(e.tx_meta ->> 'ui_context', '') NOT LIKE 'system.%' AS person
            FROM domain_events e JOIN g ON e.target_type = 'node' AND e.target_id = g.id::text
           WHERE e.payload ? 'body_hash') x
),
body_versions AS (
  SELECT x.note_id, x.person AND x.later AND x.hash IS DISTINCT FROM x.prev_hash AS person_changed_text
    FROM (SELECT v.note_id, v.content_hash AS hash,
                 -- The history's own order (services/history/storedVersions.ts VERSION_ORDER_ASC_SQL). Not ordinal alone: it is a version's
                 -- place inside its own transaction, 1 for nearly every save, and a tie let a rename come first and count as a person's text (#2644).
                 lag(v.content_hash) OVER (PARTITION BY v.note_id ORDER BY coalesce(v.clock_wall, floor(extract(epoch FROM v.at::timestamptz) * 1000)::bigint), coalesce(v.clock_counter, 0), v.ordinal, v.version_key) AS prev_hash,
                 v.kind NOT IN ('created', 'baseline') AS later,
                 v.author_kind <> 'automatic' AS person
            FROM note_versions v JOIN g ON v.note_id = g.id
           WHERE v.unit = 'body' AND v.kind <> 'set_aside') x
),
h AS (
  SELECT g.*,
         coalesce((g.is_envelope AND jsonb_typeof(g.j -> 'units' -> 'pages') = 'object'), false) AS has_units,
         coalesce((g.is_envelope AND jsonb_typeof(g.j -> 'unitsFrom') = 'string'), false) AS has_units_from,
         coalesce((g.is_envelope AND jsonb_typeof(g.j -> 'pages') = 'object' AND g.j -> 'pages' <> '{}'::jsonb), false) AS has_legacy_pages,
         coalesce((g.ink_obj AND jsonb_typeof(g.j -> 'requires') = 'array' AND jsonb_array_length(g.j -> 'requires') > 0), false) AS has_requires,
         EXISTS (SELECT 1 FROM ink_manifests m WHERE m.node_id = g.id) AS has_manifest,
         EXISTS (SELECT 1 FROM body_versions v WHERE v.note_id = g.id AND v.person_changed_text)
           OR EXISTS (SELECT 1 FROM body_saves e WHERE e.note_id = g.id AND e.person_changed_text) AS person_changed_text
    FROM g
),
-- Pages that carry ink: the page-unit form (`units.pages`) and the older per-page form (`pages`).
unit_pages AS (
  SELECT h.id, h.trashed,
         CASE WHEN jsonb_typeof(p.value #> '{doc,strokes}') = 'array' THEN jsonb_array_length(p.value #> '{doc,strokes}') ELSE 0 END AS strokes
    FROM h CROSS JOIN LATERAL jsonb_each(CASE WHEN h.has_units THEN h.j -> 'units' -> 'pages' ELSE '{}'::jsonb END) p
),
legacy_pages AS (
  SELECT h.id, h.trashed,
         CASE WHEN jsonb_typeof(p.value -> 'strokes') = 'array' THEN jsonb_array_length(p.value -> 'strokes') ELSE 0 END AS strokes
    FROM h CROSS JOIN LATERAL jsonb_each(CASE WHEN h.has_legacy_pages THEN h.j -> 'pages' ELSE '{}'::jsonb END) p
),
-- Highlight records of the envelope, by kind. Only fixed labels leave this query, never a stored string.
ann AS (
  SELECT h.id, h.trashed,
         CASE WHEN jsonb_typeof(a.value) <> 'object' THEN 'other'
              WHEN a.value ->> 'type' IS NULL THEN 'none'
              WHEN a.value ->> 'type' IN ('text', 'area', 'freetext', 'image', 'drawing', 'shape') THEN a.value ->> 'type'
              ELSE 'other' END AS kind
    FROM h CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN h.is_envelope AND jsonb_typeof(h.j -> 'annotations') = 'array' THEN h.j -> 'annotations' ELSE '[]'::jsonb END) a
),
-- Pages with text boxes / pictures: the keys of `pages` whose list is not empty.
text_pages AS (
  SELECT h.id, h.trashed FROM h CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(h.jtext -> 'pages') = 'object' THEN h.jtext -> 'pages' ELSE '{}'::jsonb END) p
   WHERE jsonb_typeof(p.value -> 'boxes') = 'array' AND jsonb_array_length(p.value -> 'boxes') > 0
),
image_pages AS (
  SELECT h.id, h.trashed FROM h CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(h.jimages -> 'pages') = 'object' THEN h.jimages -> 'pages' ELSE '{}'::jsonb END) p
   WHERE jsonb_typeof(p.value -> 'images') = 'array' AND jsonb_array_length(p.value -> 'images') > 0
),
-- Ink saves of these notes: the events, and the stored values they name (whole in blobs, or as chunks).
ink_events AS (
  SELECT h.trashed, e.payload ->> 'value_ref' AS value_ref, h.id
    FROM h JOIN domain_events e ON e.target_type = 'node' AND e.target_id = h.id::text AND e.event_type IN ('ATTRIBUTE_SET', 'ATTRIBUTE_DELETED') AND e.payload ->> 'key' = 'ink_data'
),
ink_values AS (
  SELECT DISTINCT i.id, i.trashed, i.value_ref FROM ink_events i WHERE i.value_ref IS NOT NULL
),
-- Notes under a PDF note, and the notes that point at one.
children AS (
  SELECT ch.id, ch.deleted_at IS NOT NULL AS trashed,
         EXISTS (SELECT 1 FROM node_attributes a WHERE a.node_id = ch.id AND a.key = 'pdf_page') AS has_pdf_page,
         EXISTS (SELECT 1 FROM node_edges x WHERE x.source_node_id = ch.id AND x.target_node_id = ch.parent_id AND x.edge_type = 'highlight_source') AS has_source_edge
    FROM content_nodes ch JOIN pdf ON pdf.id = ch.parent_id
),
incoming AS (
  SELECT h.id AS pdf_id, h.trashed, x.source_node_id
    FROM h JOIN node_edges x ON x.target_node_id = h.id AND x.edge_type = 'knowledge_link' AND x.status = 'active' AND x.source_node_id <> h.id
),
embeds AS (
  SELECT DISTINCT h.id AS pdf_id, h.trashed, s.id AS source_node_id
    FROM h JOIN content_nodes s ON s.workspace_id = h.workspace_id AND s.id <> h.id
     AND s.markdown ~* ('!\[\[' || regexp_replace(h.title, '([][\\.*+?^${}()|])', '\\\1', 'g') || '(\]\]|\||#|\^)')
),
shared_files AS (
  SELECT h.url, h.trashed, count(*) AS notes FROM h WHERE h.local_url GROUP BY h.url, h.trashed HAVING count(*) > 1
),
-- Every contribution as (side, line, text, amount); the amounts of one line are added up per side at the end.
m AS (
  SELECT h.trashed, v.k, v.item, v.n
    FROM h CROSS JOIN LATERAL (VALUES
      ('01',    'PDF notes (notes with a pdf_url)',                                                      1::bigint),
      ('02.1',  'with an ink_data value',                                                                 CASE WHEN h.has_ink THEN 1 ELSE 0 END),
      ('02.5',  'ink_data bytes in use (sum)',                                                            CASE WHEN h.has_ink THEN octet_length(h.ink) ELSE 0 END),
      ('02.7',  'notes whose ink history is stored as chunks (ink_manifests)',                            CASE WHEN h.has_manifest THEN 1 ELSE 0 END),
      ('02.8',  'envelopes with page-unit pages (units)',                                                 CASE WHEN h.has_units THEN 1 ELSE 0 END),
      ('02.9',  'units present, unitsFrom missing (certainly stale: read through the older fields)',       CASE WHEN h.has_units AND NOT h.has_units_from THEN 1 ELSE 0 END),
      ('02.10', 'units and unitsFrom both present (whether they agree: not decidable in SQL)',             CASE WHEN h.has_units AND h.has_units_from THEN 1 ELSE 0 END),
      ('02.11', 'no units, older per-page strokes or annotations only (needs the conversion of the older fields)', CASE WHEN h.is_envelope AND NOT h.has_units AND (h.has_legacy_pages OR jsonb_typeof(h.j -> 'annotations') = 'array' AND jsonb_array_length(h.j -> 'annotations') > 0) THEN 1 ELSE 0 END),
      ('02.12', 'a non-empty requires list (a newer format than this reader may know)',                     CASE WHEN h.has_requires THEN 1 ELSE 0 END),
      ('02.13', 'ink_data that is not valid JSON, or not a JSON object',                                   CASE WHEN h.has_ink AND NOT h.ink_obj THEN 1 ELSE 0 END),
      ('08.1',  'also has note_ink (the 手寫 tab''s strokes)',                                              CASE WHEN h.note_ink IS NOT NULL AND h.note_ink <> '' THEN 1 ELSE 0 END),
      ('08.2',  'also has a handwriting tab (function_refs layout handwriting)',                           CASE WHEN EXISTS (
                  SELECT 1 FROM function_refs r WHERE r.holder_node_id = h.id AND r.function_id = 'handwriting') THEN 1 ELSE 0 END),
      ('08.3',  'has ink_data that is not a PDF envelope (a handwriting page document)',                  CASE WHEN h.ink_obj AND NOT h.is_envelope THEN 1 ELSE 0 END),
      ('09.1',  'pdf_url names a file that has no media_files row',                                        CASE WHEN h.local_url AND NOT EXISTS (SELECT 1 FROM media_files mu WHERE mu.filename = h.file_name) THEN 1 ELSE 0 END),
      ('09.2',  'pdf_url is not a /api/media/ path of this site',                                         CASE WHEN NOT h.local_url THEN 1 ELSE 0 END),
      ('10.1',  'body not empty',                                                                         CASE WHEN h.markdown <> '' THEN 1 ELSE 0 END),
      ('10.2',  'body not empty and no person changed the text (still the extracted text)',             CASE WHEN h.markdown <> '' AND NOT h.person_changed_text THEN 1 ELSE 0 END),
      ('10.3',  'body not empty and a person changed the text (not moved, not hidden)',                 CASE WHEN h.markdown <> '' AND h.person_changed_text THEN 1 ELSE 0 END),
      ('10.4',  'body length 1 to 999 characters',                                                         CASE WHEN length(h.markdown) BETWEEN 1 AND 999 THEN 1 ELSE 0 END),
      ('10.5',  'body length 1,000 to 9,999 characters',                                                   CASE WHEN length(h.markdown) BETWEEN 1000 AND 9999 THEN 1 ELSE 0 END),
      ('10.6',  'body length 10,000 to 59,999 characters',                                                 CASE WHEN length(h.markdown) BETWEEN 10000 AND 59999 THEN 1 ELSE 0 END),
      ('10.7',  'body length 60,000 characters or more (the extraction cap is 60,000)',                    CASE WHEN length(h.markdown) >= 60000 THEN 1 ELSE 0 END),
      ('05.9',  'notes with the old pdf_annotations attribute filled (the conversion does not read it)',   CASE WHEN h.jold IS NOT NULL AND jsonb_typeof(h.jold) = 'array' AND jsonb_array_length(h.jold) > 0 THEN 1 ELSE 0 END),
      ('06.4',  'pinned (_pinned = true)',                                                                CASE WHEN h.pinned = 'true' THEN 1 ELSE 0 END),
      ('06.5',  'tags applied (node_tags rows)',                                                          (SELECT count(*) FROM node_tags t WHERE t.node_id = h.id)),
      ('07',    'published (_published = true)',                                                          CASE WHEN h.published = 'true' THEN 1 ELSE 0 END),
      ('12.0',  'notes with at least one child note',                                                     CASE WHEN EXISTS (SELECT 1 FROM content_nodes ch WHERE ch.parent_id = h.id) THEN 1 ELSE 0 END)
    ) AS v(k, item, n)
),
-- Lines counted from the page, record, event, child and link lists above: (side, line, amount).
gm AS (
  SELECT trashed, '02.2' AS k, count(*) FILTER (WHERE strokes > 0) AS n FROM unit_pages GROUP BY trashed
  UNION ALL SELECT trashed, '02.3', coalesce(sum(strokes), 0) FROM unit_pages GROUP BY trashed
  UNION ALL SELECT trashed, '02.4', count(*) FILTER (WHERE strokes > 0) FROM legacy_pages GROUP BY trashed
  UNION ALL SELECT trashed, '03.2', count(*) FROM text_pages GROUP BY trashed
  UNION ALL SELECT trashed, '03.3', count(*) FROM image_pages GROUP BY trashed
  UNION ALL SELECT trashed, '04.1', count(*) FROM ink_events GROUP BY trashed
  UNION ALL SELECT trashed, '04.2', count(*) FROM ink_values GROUP BY trashed
  UNION ALL SELECT v.trashed, '04.3', coalesce(sum(b.size_bytes), 0) FROM ink_values v JOIN blobs b ON b.hash = v.value_ref GROUP BY v.trashed
  UNION ALL SELECT v.trashed, '04.4', coalesce(sum(mf.size_bytes), 0) FROM ink_values v JOIN ink_manifests mf ON mf.node_id = v.id AND mf.hash = v.value_ref GROUP BY v.trashed
  UNION ALL SELECT h.trashed, '04.5', coalesce(sum(ck.size_bytes), 0) FROM h JOIN ink_chunks ck ON ck.node_id = h.id GROUP BY h.trashed
  UNION ALL SELECT trashed, CASE kind WHEN 'text' THEN '05.1' WHEN 'area' THEN '05.2' WHEN 'drawing' THEN '05.3' WHEN 'shape' THEN '05.4'
                                      WHEN 'freetext' THEN '05.5' WHEN 'image' THEN '05.6' WHEN 'none' THEN '05.7' ELSE '05.8' END, count(*) FROM ann GROUP BY trashed, kind
  UNION ALL SELECT trashed, '05.10', count(*) FROM children WHERE has_source_edge GROUP BY trashed
  UNION ALL SELECT trashed, '05.11', count(*) FROM children WHERE has_pdf_page GROUP BY trashed
  UNION ALL SELECT trashed, '06.1', count(*) FROM incoming GROUP BY trashed
  UNION ALL SELECT trashed, '06.2', count(DISTINCT source_node_id) FROM incoming GROUP BY trashed
  UNION ALL SELECT trashed, '06.3', count(*) FROM embeds GROUP BY trashed
  UNION ALL SELECT trashed, '11.1', count(*) FROM shared_files GROUP BY trashed
  UNION ALL SELECT trashed, '11.2', coalesce(sum(notes), 0) FROM shared_files GROUP BY trashed
  UNION ALL SELECT trashed, '12.1', count(*) FROM children GROUP BY trashed
  UNION ALL SELECT trashed, '12.2', count(*) FROM children WHERE NOT has_pdf_page AND NOT has_source_edge GROUP BY trashed
),
gl(k, item) AS (VALUES
  ('02.2',  'pages that carry ink (units)'),
  ('02.3',  'strokes in those pages (units; erased ones included)'),
  ('02.4',  'pages that carry ink (older per-page form; overlaps 02.2)'),
  ('03.2',  'pages with text boxes (page_text)'),
  ('03.3',  'pages with pictures (page_images)'),
  ('04.1',  'ink_data save events (set or removed)'),
  ('04.2',  'distinct saved ink values (note, value)'),
  ('04.3',  'bytes of those values stored whole (blobs)'),
  ('04.4',  'bytes of those values stored as chunks (whole size, ink_manifests)'),
  ('04.5',  'bytes of the chunk rows kept for these notes (ink_chunks)'),
  ('05.1',  'highlight records: text'),
  ('05.2',  'highlight records: area'),
  ('05.3',  'highlight records: drawing frame'),
  ('05.4',  'highlight records: shape'),
  ('05.5',  'highlight records: free text'),
  ('05.6',  'highlight records: image'),
  ('05.7',  'highlight records: no type written (older records)'),
  ('05.8',  'highlight records: a type this report does not know'),
  ('05.10', 'child notes with a highlight_source edge to their PDF note (child''s own state)'),
  ('05.11', 'child notes with a pdf_page attribute (child''s own state)'),
  ('06.1',  'link edges into PDF notes (knowledge_link, active; a ![[embed]] may make one too)'),
  ('06.2',  'other notes that link to a PDF note (distinct)'),
  ('06.3',  'other notes that embed a PDF note by title (a title match, see the header)'),
  ('11.1',  'files used by two or more notes on the same side'),
  ('11.2',  'notes that use a file another note on the same side also uses'),
  ('12.1',  'child notes of PDF notes (child''s own state)'),
  ('12.2',  'child notes that are not highlight children: no pdf_page, no highlight_source edge (child''s own state)')
),
-- One line about both sides at once, and one line that is a maximum, not a sum.
extra AS (
  SELECT '02.6' AS k, 'largest single ink_data value in bytes' AS item,
         (SELECT max(octet_length(h.ink)) FROM h WHERE h.has_ink AND NOT h.trashed) AS live,
         (SELECT max(octet_length(h.ink)) FROM h WHERE h.has_ink AND h.trashed) AS trashed
  UNION ALL
  SELECT '11.3', 'files shared by a note in use and a note in the trash (counted once, in the live column)',
         (SELECT count(*) FROM (SELECT h.url FROM h WHERE h.local_url GROUP BY h.url HAVING bool_or(NOT h.trashed) AND bool_or(h.trashed)) s), NULL
  UNION ALL
  SELECT '03.1', 'PDF pages in all: the server has no PDF reader and cannot say (see 03.2, 03.3 and the header)', NULL, NULL
)
SELECT k, item, live::bigint AS live, trashed::bigint AS trashed
  FROM (
    SELECT k, item, coalesce(sum(n) FILTER (WHERE NOT trashed), 0) AS live, coalesce(sum(n) FILTER (WHERE trashed), 0) AS trashed FROM m GROUP BY k, item
    UNION ALL
    SELECT gl.k, gl.item, coalesce(sum(gm.n) FILTER (WHERE NOT gm.trashed), 0), coalesce(sum(gm.n) FILTER (WHERE gm.trashed), 0)
      FROM gl LEFT JOIN gm ON gm.k = gl.k GROUP BY gl.k, gl.item
    UNION ALL
    SELECT k, item, live, trashed FROM extra
  ) r
 ORDER BY split_part(k, '.', 1)::int, nullif(split_part(k, '.', 2), '')::int NULLS FIRST;

ROLLBACK;
