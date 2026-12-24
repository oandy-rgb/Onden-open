-- 323: the shadow mode of the Eg-walker route, step 2 batch 3: the view of two heads (docs/architecture/proposals/eg-walker-step2-2026-12-20.md §2 item 2)
--
-- WHY
--   A note two devices changed apart shows its heads merged (services/shownBody.ts). That merge is compared with the replay as a save's merge is (322).
--
-- WHAT THIS ADDS (this node's own observation, as 322: never synced, exported or backed up; no text, only keys, hashes, codes and counts)
--   body_shadow_merges.heads     NULL: a save's merge (322). Else the merge of the heads a view was made of, `[{"o": origin, "s": seq, "h": text hash}]`,
--                                taken when the view was worked out, because a later save ends the heads before the background pass reads them.
--                                `base_hash` is then the base the heads name, `head_hash` the newest head's text, `jia_hash` the view's text; `writer_key` NULL.
--                                Heads that name different bases are not merged by the view (`needs-decision`): `jia_hash` NULL and `base_hash` ''. They are
--                                replayed all the same and counted as `not_merged`, never as same or different.
--   body_shadow_record_heads     the view's one statement: an error in it is caught in its own block and leaves the receive as it was; it waits at most 200 ms for a lock. The same heads
--                                again write nothing.
--
-- WHAT THIS CONVERTS: nothing. TIME: DDL only.
--
-- Read-only preview: nothing to preview (a nullable column).
--
-- Rolling back in place (nothing else reads them):
--   DROP FUNCTION IF EXISTS body_shadow_record_heads(uuid, jsonb, text, text, boolean, text);
--   DELETE FROM body_shadow_merges WHERE heads IS NOT NULL; DROP INDEX IF EXISTS body_shadow_merges_heads_idx;
--   ALTER TABLE body_shadow_merges DROP COLUMN IF EXISTS heads;
--   DELETE FROM schema_migrations WHERE version = '323_body_shadow_heads';

ALTER TABLE body_shadow_merges ADD COLUMN IF NOT EXISTS heads jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS body_shadow_merges_heads_idx ON body_shadow_merges (note_id, md5(heads::text)) WHERE heads IS NOT NULL;

CREATE OR REPLACE FUNCTION body_shadow_record_heads(p_note uuid, p_heads jsonb, p_base_hash text, p_head_hash text, p_conflict boolean, p_jia_hash text) RETURNS void AS $$
DECLARE
  added bigint;
BEGIN
  INSERT INTO body_shadow_merges (note_id, heads, base_hash, head_hash, jia_conflict, jia_hash)
  VALUES (p_note, p_heads, COALESCE(p_base_hash, ''), p_head_hash, p_conflict, p_jia_hash)
  ON CONFLICT (note_id, md5(heads::text)) WHERE heads IS NOT NULL
  DO NOTHING
  RETURNING id INTO added;
  -- the same ceiling on the waiting merges as a save's record has (322)
  IF added % 100 = 0 THEN
    DELETE FROM body_shadow_merges WHERE outcome IS NULL AND id <= added - 10000;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'body_shadow_heads_not_recorded: % (%) on note %', SQLERRM, SQLSTATE, p_note;
END;
$$ LANGUAGE plpgsql SET lock_timeout = '200ms';
