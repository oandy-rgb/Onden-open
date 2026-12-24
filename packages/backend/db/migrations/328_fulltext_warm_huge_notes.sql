-- 328: saving a huge note with very many different words no longer takes minutes. No table, column, index or stored row is added,
-- changed or deleted: six functions and four triggers (content_nodes, node_attributes) and nothing else.
--
-- WHY. In a text index (content_nodes_pgroonga_idx, node_attributes_pdf_text_pgroonga_idx) a word that had been indexed ONCE and is
-- then indexed again, in ascending order among many such words, costs time quadratic in their number: 20,000 sorted words made a
-- one-line edit take 5 to 17 seconds, and other saves waited (docs/architecture/proposals/fulltext-index-huge-note-2026-12-24.md).
-- Groonga's words do not roll back with the transaction, so before the real write a trigger writes the text's words itself (every
-- one TWICE, in DESCENDING order) into a throwaway row inside a subtransaction, and rolls that back. The real write then finds them
-- already indexed. Once is not enough: for a new note the real write would then be the second time a word is seen. It rests on
-- Groonga behaviour that is not documented: src/test/fulltextWarm.integration.test.ts measures it.
--
-- SEARCH STAYS THE SAME, on two conditions the words are chosen by. When no whole word or phrase matches, the index looks for words
-- that START with the query, and a taken-back row still counts as a match there until VACUUM. So the throwaway row may hold (1) only
-- words the real row puts in the SAME column (a title's "1" written into the body column made a search for 1 stop finding the body's
-- 100), and (2) no two words side by side (they would be a phrase no note holds).
--
-- WHY A TRIGGER. content_nodes is written by about forty statements (editing, import, sync apply, restore, move, rename). A trigger
-- is the one owner that all of them pass, so no writer has to know about the index.
--
-- THE THROWAWAY ROW is a soft-deleted 'system' content note with a fresh id, so no unique index, version check or tag rule applies
-- to it, and the subtransaction takes back the row and everything its triggers wrote. It runs only:
--   * with the pgroonga index present (not on PGlite or a server without pgroonga);
--   * on a new text above 12,000 bytes, or a change that makes a text more than 12,000 bytes longer (the triggers' WHEN, so an
--     ordinary note, and an ordinary save of a huge one, pay nothing);
--   * with more than 3,000 different words that are not Chinese, Japanese or Korean (those are indexed two characters at a time and
--     showed no such cost). Unwarmed, 3,000 sorted words cost about 0.13 s, 8,000 about 1 s and 20,000 about 17 s.
-- A failure of the warming is a warning and the save goes on as it did before this migration. A cancel or statement timeout is not caught.
--
-- THE LAST STATEMENTS warm the huge texts already stored (each is a write that is rolled back), so that their first change is not slow.
--
-- KNOWN LIMITS (each costs what it did before this migration, once): a text replaced by other words of about the same length, or grown
-- by under 12,000 bytes, is not warmed, so the next save pays for its new words; a database restored from a dump rebuilds the index,
-- and the first change of a huge note there is slow. That one slow write also grew the index files by about 1.5 GB for 6,000 sorted
-- words (measured in review of the pull request), which a warmed write did not.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place:
--   DROP TRIGGER content_nodes_fulltext_warm_insert ON content_nodes; DROP TRIGGER content_nodes_fulltext_warm_update ON content_nodes;
--   DROP TRIGGER node_attributes_fulltext_warm_insert ON node_attributes; DROP TRIGGER node_attributes_fulltext_warm_update ON node_attributes;
--   DROP FUNCTION content_nodes_fulltext_warm(); DROP FUNCTION node_attributes_fulltext_warm(); DROP FUNCTION fulltext_warm_note(content_nodes);
--   DROP FUNCTION fulltext_warm_pdf_text(node_attributes); DROP FUNCTION fulltext_scratch_note(content_nodes, text); DROP FUNCTION fulltext_warm_words(text);
--   DELETE FROM schema_migrations WHERE version = '328_fulltext_warm_huge_notes';
-- after which an older backend starts on this database again.
-- drill: no allowance needed. This migration leaves no written row in any table.
-- What to write first, or NULL when the text has too few different words to matter. Plain plpgsql: pgroonga_tokenize exists only
-- where PGroonga does, and the callers return before this.
CREATE OR REPLACE FUNCTION fulltext_warm_words(value text) RETURNS text AS $$
DECLARE
  chunks text;
BEGIN
  -- The words are asked of the index's own tokenizer: a word it would not make from this text must not reach it (below). Asking it
  -- for the whole of a 2,000,000 character note costs seconds, so it is asked for each DIFFERENT chunk once: cut at blanks and at
  -- Chinese, Japanese and Korean characters and punctuation, where its words end anyway.
  -- The second cut, at ASCII punctuation, is on the different chunks only: "word," and "word." are one word to ask about.
  SELECT string_agg(piece, E'\n') INTO chunks
    FROM (SELECT DISTINCT piece
            FROM (SELECT DISTINCT chunk
                    FROM regexp_split_to_table(value, E'[\\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff01-\uff0f\uff1a-\uff20\uff66-\uff9f]+') AS chunk) AS each_chunk,
                 regexp_split_to_table(chunk, E'[!-/:-@\\[-`{-~]+') AS piece) AS each_piece;
  RETURN (
    -- Each word twice, each time followed by U+E000 (a private-use character no text searches for): no two words stand side by side.
    SELECT CASE WHEN count(*) > 3000 THEN string_agg(w || E' \ue000 ' || w || E' \ue000', E'\n' ORDER BY w COLLATE "C" DESC) END
      FROM (SELECT DISTINCT token ->> 'value' AS w
              FROM unnest(pgroonga_tokenize(chunks, 'tokenizer', 'TokenBigram', 'normalizer', 'NormalizerAuto')) AS token) AS each_word
     -- letters and digits of the alphabets; symbols and the two-character CJK words are left alone
     WHERE w ~ E'^[0-9a-z\u00df-\u00f6\u00f8-\u024f\u0370-\u03ff\u0400-\u04ff]+$');
END;
$$ LANGUAGE plpgsql;

-- `note` turned into the throwaway row that holds `words`.
CREATE OR REPLACE FUNCTION fulltext_scratch_note(note content_nodes, words text) RETURNS content_nodes AS $$
BEGIN
  note.id := gen_random_uuid();
  note.title := '';
  note.markdown := words;
  note.source_type := 'system';
  note.node_type := 'content';
  note.slug := 'fulltext-warm-' || note.id;
  note.written_slug := note.slug;
  note.deleted_at := clock_timestamp();
  note.deleted_by_event_id := NULL;
  note.trashed_with := NULL;
  note.parent_id := NULL;
  note.written_parent_id := NULL;
  note.written_space_id := note.space_id;
  note.reserved_key := NULL;
  note.written_reserved_key := NULL;
  note.tag_schema := NULL;
  note.collection_views := NULL;
  RETURN note;
END;
$$ LANGUAGE plpgsql;

-- content_nodes_pgroonga_idx (title, markdown). Only the body: a title has no thousands of words.
CREATE OR REPLACE FUNCTION fulltext_warm_note(note content_nodes) RETURNS void AS $$
DECLARE
  words text;
  scratch content_nodes;
BEGIN
  IF to_regclass('content_nodes_pgroonga_idx') IS NULL THEN RETURN; END IF;
  words := fulltext_warm_words(note.markdown);
  IF words IS NULL THEN RETURN; END IF;
  scratch := fulltext_scratch_note(note, words);
  BEGIN
    PERFORM set_config('onden.fulltext_warming', 'on', true);
    INSERT INTO content_nodes VALUES (scratch.*);
    -- Take the row back. The setting above goes back with it.
    RAISE EXCEPTION USING ERRCODE = 'ON328';
  EXCEPTION
    WHEN SQLSTATE 'ON328' THEN NULL;
    WHEN OTHERS THEN RAISE WARNING 'fulltext_warm_failed: % (%)', SQLERRM, SQLSTATE;
  END;
END;
$$ LANGUAGE plpgsql;

-- node_attributes_pdf_text_pgroonga_idx (pdf_text_plain(value)): an attribute needs a note, so a throwaway note holds the throwaway attribute.
CREATE OR REPLACE FUNCTION fulltext_warm_pdf_text(attribute node_attributes) RETURNS void AS $$
DECLARE
  words text;
  scratch content_nodes;
BEGIN
  IF to_regclass('node_attributes_pdf_text_pgroonga_idx') IS NULL THEN RETURN; END IF;
  words := fulltext_warm_words(pdf_text_plain(attribute.value));
  IF words IS NULL THEN RETURN; END IF;
  SELECT made.* INTO scratch FROM content_nodes n, LATERAL fulltext_scratch_note(n, '') AS made WHERE n.id = attribute.node_id;
  IF NOT FOUND THEN RETURN; END IF;
  attribute.id := gen_random_uuid();
  attribute.node_id := scratch.id;
  attribute.value := json_build_object('warm', words)::text;
  BEGIN
    PERFORM set_config('onden.fulltext_warming', 'on', true);
    INSERT INTO content_nodes VALUES (scratch.*);
    INSERT INTO node_attributes VALUES (attribute.*);
    RAISE EXCEPTION USING ERRCODE = 'ON328';
  EXCEPTION
    WHEN SQLSTATE 'ON328' THEN NULL;
    WHEN OTHERS THEN RAISE WARNING 'fulltext_warm_failed: % (%)', SQLERRM, SQLSTATE;
  END;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION content_nodes_fulltext_warm() RETURNS trigger AS $$
BEGIN
  IF current_setting('onden.fulltext_warming', true) IS DISTINCT FROM 'on' THEN
    -- INSERT … ON CONFLICT DO UPDATE runs this before it knows the row is there: that write is the UPDATE trigger's to judge.
    IF TG_OP = 'INSERT' THEN
      IF EXISTS (SELECT 1 FROM content_nodes WHERE id = NEW.id) THEN RETURN NEW; END IF;
    END IF;
    PERFORM fulltext_warm_note(NEW);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION node_attributes_fulltext_warm() RETURNS trigger AS $$
BEGIN
  IF current_setting('onden.fulltext_warming', true) IS DISTINCT FROM 'on' THEN
    -- INSERT … ON CONFLICT DO UPDATE runs this before it knows the row is there: that write is the UPDATE trigger's to judge.
    IF TG_OP = 'INSERT' THEN
      IF EXISTS (SELECT 1 FROM node_attributes WHERE node_id = NEW.node_id AND key = NEW.key) THEN RETURN NEW; END IF;
    END IF;
    PERFORM fulltext_warm_pdf_text(NEW);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- UPDATE: only when the text grows by more than the gate, that is when very many new words can have arrived. A word is slow once, the
-- second time it is indexed; after smaller additions the few new ones cost little, and an ordinary save of a huge note pays nothing.
-- BEFORE triggers run in name order: content_nodes_written_touch stays last (its guard), and nothing between changes a body or a PDF text.
CREATE OR REPLACE TRIGGER content_nodes_fulltext_warm_insert BEFORE INSERT ON content_nodes FOR EACH ROW
  WHEN (octet_length(NEW.markdown) > 12000)
  EXECUTE FUNCTION content_nodes_fulltext_warm();
CREATE OR REPLACE TRIGGER content_nodes_fulltext_warm_update BEFORE UPDATE OF markdown ON content_nodes FOR EACH ROW
  WHEN (octet_length(NEW.markdown) - octet_length(OLD.markdown) > 12000)
  EXECUTE FUNCTION content_nodes_fulltext_warm();
CREATE OR REPLACE TRIGGER node_attributes_fulltext_warm_insert BEFORE INSERT ON node_attributes FOR EACH ROW
  WHEN (NEW.key = 'pdf_text' AND octet_length(NEW.value) > 12000)
  EXECUTE FUNCTION node_attributes_fulltext_warm();
CREATE OR REPLACE TRIGGER node_attributes_fulltext_warm_update BEFORE UPDATE OF value ON node_attributes FOR EACH ROW
  WHEN (NEW.key = 'pdf_text' AND octet_length(NEW.value) - octet_length(OLD.value) > 12000)
  EXECUTE FUNCTION node_attributes_fulltext_warm();

SELECT fulltext_warm_note(n) FROM content_nodes n WHERE octet_length(n.markdown) > 12000;
SELECT fulltext_warm_pdf_text(a) FROM node_attributes a WHERE a.key = 'pdf_text' AND octet_length(a.value) > 12000;
