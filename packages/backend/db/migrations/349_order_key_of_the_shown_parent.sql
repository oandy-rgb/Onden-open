-- 349: a note whose order key has heads of two generations shows the key written with the parent it shows (issue #2777;
-- test/stampedOtherGenerationsOrder.integration.test.ts).
--
-- A row's parent and order key are one place (spine/stampedMerge/rules/place.ts placedSort). dbUnits.ts shownGenerationFirst put the shown generation's heads
-- back in winner order when the unit also held a head of another generation, so a later reorder made under the parent a move left was stored first: its key was
-- in `order_key`, its stamp on the stamp row. Every node stored the same, and a merge that brings nothing new does not store the unit again, so the stored
-- rows are put right here, on every node by the same rule: a node that upgrades holds what a node that merges the same heads now stores.
--
-- WHAT THIS CHANGES, only for a note whose `sort` unit has heads of more than one generation and whose first head is not the one placedSort shows:
--   sync_stamps / sync_stamp_heads   the two heads change places (every column of each goes with it). No head is added or dropped.
--   content_nodes.order_key, order_stamp   the value and the time of the head now first. updated_at does not change; no write of this node is made (the
--               stamp triggers stand aside as for a merge).
--   domain_events   one NODE_UPDATED per changed note, by system `migration:349`: sync is sent by event, so without it a browser that holds the note keeps the
--               old order until the note next changes. Its row in node_event_meta is taken out again: who last edited the note and when stay as they were.
-- A copy of a write without its value (sync_stamp_heads.valueless, sync_stamps.kept_value) is left as it is: there is no key to put in the column.
-- The other key stays a head of the unit, so running the rule of before again (the previous release) loses nothing.
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place: delete the row from schema_migrations; the heads are all still there.
-- drill: no allowance needed. It writes order_key / order_stamp and which head of a unit is its stamp row, which no count, hash or structure the drill
-- compares reads, and an event only for a note it changes; the drill's data has no note with sort keys of two generations.
--
-- Read-only preview (SELECT only): the notes this changes.
--   WITH h AS (
--     SELECT workspace_id, row_key, origin, seq, hlc_wall, hlc_counter, saw, gen, kept_value IS NULL AS valued, true AS first FROM sync_stamps
--      WHERE table_name = 'content_nodes' AND field = 'sort'
--     UNION ALL SELECT workspace_id, row_key, origin, seq, hlc_wall, hlc_counter, saw, gen, NOT valueless, false FROM sync_stamp_heads
--      WHERE table_name = 'content_nodes' AND field = 'sort'
--   )
--   SELECT c.workspace_id, c.id FROM content_nodes c
--     JOIN h s ON s.workspace_id = c.workspace_id AND s.row_key = c.id::text AND s.first AND s.valued AND s.gen = sync_note_gen(c.workspace_id, c.id)
--     JOIN LATERAL (SELECT x.origin, x.seq FROM (
--                     SELECT origin, seq, gen, 1 AS rank, hlc_wall, hlc_counter, deleted FROM sync_stamps
--                      WHERE workspace_id = c.workspace_id AND table_name = 'content_nodes' AND row_key = c.id::text AND field = 'parent'
--                     UNION ALL SELECT origin, seq, gen, 2, hlc_wall, hlc_counter, deleted FROM sync_stamps
--                      WHERE workspace_id = c.workspace_id AND table_name = 'content_nodes' AND row_key = c.id::text AND field = '*'
--                     UNION ALL SELECT origin, seq, gen, 2, hlc_wall, hlc_counter, deleted FROM sync_stamp_heads
--                      WHERE workspace_id = c.workspace_id AND table_name = 'content_nodes' AND row_key = c.id::text AND field = '*') x
--                    WHERE x.gen = s.gen AND NOT x.deleted ORDER BY x.rank, x.hlc_wall DESC, x.hlc_counter DESC, x.origin COLLATE "C" DESC, x.seq DESC LIMIT 1) p
--       ON p.origin <> 'genesis'
--     JOIN LATERAL (SELECT y.origin, y.seq, y.valued FROM h y
--                    WHERE y.workspace_id = c.workspace_id AND y.row_key = c.id::text AND y.gen = s.gen AND y.origin <> 'genesis'
--                      AND ((y.origin = p.origin AND y.seq = p.seq) OR (y.saw ->> p.origin)::bigint >= p.seq)
--                    ORDER BY y.hlc_wall DESC, y.hlc_counter DESC, y.origin COLLATE "C" DESC, y.seq DESC LIMIT 1) t ON t.valued
--    WHERE (t.origin, t.seq) IS DISTINCT FROM (s.origin, s.seq)
--      AND EXISTS (SELECT 1 FROM h o WHERE o.workspace_id = c.workspace_id AND o.row_key = c.id::text AND o.gen <> s.gen);

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    WITH h AS (
      SELECT workspace_id, row_key, origin, seq, hlc_wall, hlc_counter, saw, gen, kept_value IS NULL AS valued, true AS first FROM sync_stamps
       WHERE table_name = 'content_nodes' AND field = 'sort'
      UNION ALL SELECT workspace_id, row_key, origin, seq, hlc_wall, hlc_counter, saw, gen, NOT valueless, false FROM sync_stamp_heads
       WHERE table_name = 'content_nodes' AND field = 'sort'
    )
    SELECT c.workspace_id AS ws, c.id, t.origin, t.seq FROM content_nodes c
      -- the first head, of the generation the note is in
      JOIN h s ON s.workspace_id = c.workspace_id AND s.row_key = c.id::text AND s.first AND s.valued AND s.gen = sync_note_gen(c.workspace_id, c.id)
      -- the write of the parent shown: its stamp row, else (a parent that follows the note's creation) the latest creation of the generation
      JOIN LATERAL (SELECT x.origin, x.seq FROM (
                      SELECT origin, seq, gen, 1 AS rank, hlc_wall, hlc_counter, deleted FROM sync_stamps
                       WHERE workspace_id = c.workspace_id AND table_name = 'content_nodes' AND row_key = c.id::text AND field = 'parent'
                      UNION ALL SELECT origin, seq, gen, 2, hlc_wall, hlc_counter, deleted FROM sync_stamps
                       WHERE workspace_id = c.workspace_id AND table_name = 'content_nodes' AND row_key = c.id::text AND field = '*'
                      UNION ALL SELECT origin, seq, gen, 2, hlc_wall, hlc_counter, deleted FROM sync_stamp_heads
                       WHERE workspace_id = c.workspace_id AND table_name = 'content_nodes' AND row_key = c.id::text AND field = '*') x
                     WHERE x.gen = s.gen AND NOT x.deleted ORDER BY x.rank, x.hlc_wall DESC, x.hlc_counter DESC, x.origin COLLATE "C" DESC, x.seq DESC LIMIT 1) p
        ON p.origin <> 'genesis'
      -- placedSort: the latest key that is that write or had seen it
      JOIN LATERAL (SELECT y.origin, y.seq, y.valued FROM h y
                     WHERE y.workspace_id = c.workspace_id AND y.row_key = c.id::text AND y.gen = s.gen AND y.origin <> 'genesis'
                       AND ((y.origin = p.origin AND y.seq = p.seq) OR (y.saw ->> p.origin)::bigint >= p.seq)
                     ORDER BY y.hlc_wall DESC, y.hlc_counter DESC, y.origin COLLATE "C" DESC, y.seq DESC LIMIT 1) t ON t.valued
     WHERE (t.origin, t.seq) IS DISTINCT FROM (s.origin, s.seq)
       AND EXISTS (SELECT 1 FROM h o WHERE o.workspace_id = c.workspace_id AND o.row_key = c.id::text AND o.gen <> s.gen)
  LOOP
    -- the stamp triggers stand aside, as for a merge (a workspace still joining has its own mode), and nothing takes a sequence number of this node
    PERFORM set_config('onden.stamp_import_' || replace(r.ws::text, '-', '_'),
      CASE WHEN EXISTS (SELECT 1 FROM sync_join j WHERE j.workspace_id = r.ws AND j.state = 'joining') THEN 'on' ELSE 'merge' END, true);
    PERFORM set_config(sync_stamp_setting(r.ws), '{"origin":"merge","seq":0,"wall":0,"counter":0,"author":null,"device":null}', true);

    WITH was AS (
      SELECT * FROM sync_stamps WHERE workspace_id = r.ws AND table_name = 'content_nodes' AND row_key = r.id::text AND field = 'sort'
    ), taken AS (
      DELETE FROM sync_stamp_heads WHERE workspace_id = r.ws AND table_name = 'content_nodes' AND row_key = r.id::text AND field = 'sort'
         AND origin = r.origin AND seq = r.seq RETURNING *
    ), put AS (
      INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, content_hash, hlc_wall, hlc_counter, author, device, deleted, saw, meta, value, valueless, parts, gen, gen_other)
      SELECT w.workspace_id, w.table_name, w.row_key, w.field, w.origin, w.seq, '', w.hlc_wall, w.hlc_counter, w.author, w.device, w.deleted, w.saw, w.meta, c.order_key, false, w.parts, w.gen, w.gen_other
        FROM was w JOIN content_nodes c ON c.id = r.id
    ), first AS (
      UPDATE sync_stamps s SET origin = t.origin, seq = t.seq, hlc_wall = t.hlc_wall, hlc_counter = t.hlc_counter, author = t.author, device = t.device,
             deleted = t.deleted, saw = t.saw, meta = t.meta, parts = t.parts, gen = t.gen, gen_other = t.gen_other
        FROM taken t WHERE s.workspace_id = t.workspace_id AND s.table_name = t.table_name AND s.row_key = t.row_key AND s.field = t.field
    )
    UPDATE content_nodes c SET order_key = t.value FROM taken t WHERE c.id = r.id;
    INSERT INTO domain_events (workspace_id, actor_type, actor_id, event_type, target_type, target_id, payload, tx_meta)
    VALUES (r.ws, 'system', 'migration:349', 'NODE_UPDATED', 'node', r.id::text, '{}'::jsonb,
            jsonb_build_object('ui_context', 'migration.order_key_of_the_shown_parent'));
    -- after the key: the trigger of order_key writes order_stamp from the current stamp, which is not this head's
    UPDATE content_nodes c SET order_stamp = lpad(s.hlc_wall::text, 15, '0') || lpad(s.hlc_counter::text, 6, '0')
      FROM sync_stamps s WHERE c.id = r.id AND s.workspace_id = r.ws AND s.table_name = 'content_nodes' AND s.row_key = r.id::text AND s.field = 'sort';

    PERFORM set_config('onden.stamp_import_' || replace(r.ws::text, '-', '_'), '', true);
    PERFORM set_config(sync_stamp_setting(r.ws), '', true);
  END LOOP;
  -- the events above are no edit of anyone: "last edited" stays with whoever edited the note
  DELETE FROM node_event_meta WHERE actor_id = 'migration:349';
END $$;
