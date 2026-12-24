// What became of the place (order_key) an event left a note in, asked by the undo of that event and by its preview.
//
// The key text alone cannot say it: an undo that finds the key it puts back taken writes a substitute (services/orderKeys.ts
// keyForRestore), a later move into an empty group gets the same key again, and a respace rewrites a whole group. So the
// event log is read instead.

import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { receivedEventSql } from "../../spine/receivedEvents.js";
import type { EventRow } from "../restoreContract.js";

/** Whether a respace rewrote the keys of one of these sibling groups (live notes under that parent; null = the top level)
 *  in an event after `eventId` (services/orderKeys.ts respaceIfTooLong records it). A place recorded before that is a key of
 *  the old numbering. */
async function groupRespacedSince(workspaceId: string, eventId: string, parentIds: Array<string | null>): Promise<boolean> {
  const named = parentIds.filter((id): id is string => id !== null);
  const result = await sql<{ found: number }>`
    SELECT 1 AS found FROM domain_events
     WHERE workspace_id = ${workspaceId} AND id > ${eventId} AND event_type = 'NODE_UPDATED'
       AND payload->'order_respaced'->>'table' = 'content_nodes'
       AND ((payload->'order_respaced'->>'parent_id') = ANY (${named}::text[])
            OR (${parentIds.includes(null)}::boolean AND payload->'order_respaced'->>'parent_id' IS NULL))
     LIMIT 1`.execute(db);
  return result.rows.length > 0;
}

/** The event with its recorded old place taken out when the sibling group's keys were all rewritten after it (a respace,
 *  services/orderKeys.ts): the old key no longer belongs to the group's current keys, and writing it back would put the note at
 *  a position no one chose. Same answer as an event from before migration 200 (which recorded an integer): the place is not
 *  restored, and an event that only moved the note says "a later edit already took this change back". */
export async function withoutStalePlace(row: EventRow, current: { parent_id: string | null }): Promise<EventRow> {
  const prev = row.tx_meta?.prev_field_values as Record<string, unknown> | undefined;
  if (typeof prev?.order_key !== "string") return row;
  const parents = [current.parent_id, ...("parent_id" in prev ? [prev.parent_id as string | null] : [])];
  if (!await groupRespacedSince(row.workspace_id, String(row.id), parents)) return row;
  const { order_key: _stale, ...rest } = prev;
  return { ...row, tx_meta: { ...row.tx_meta, prev_field_values: rest } };
}

/** A write of the note's place. A change taken from another device names no key (`after` null): only which parts of the note it wrote. */
type PlaceWrite = { id: string; undoes: string | null; before: string | null; after: string | null };

/**
 * Whether the note, now on `currentKey`, is still where event `row` left it: every later move or reorder of it was undone
 * again, newest first, and the key is the one the last of those undos wrote (a substitute included). False means somebody
 * may have placed it again: a later move that still stands (a redo is one, also onto the same key), a move or reorder taken
 * from another device (no undo here takes it back, also on the same key or of the parent alone), or a key no event of this
 * log wrote, also when a later move was made on top of it and undone.
 */
export async function stillWhereLeft(row: EventRow, currentKey: unknown): Promise<boolean> {
  // A save may send the key and parent the note already has: that placed nothing.
  const later = (await sql<PlaceWrite>`
    SELECT id::text, tx_meta->>'restored_from' AS undoes, tx_meta->'prev_field_values'->>'order_key' AS before,
           payload->>'order_key' AS after
      FROM domain_events
     WHERE workspace_id = ${row.workspace_id} AND target_id = ${row.target_id} AND id > ${row.id}::bigint
       AND ((payload->>'order_key' IS NOT NULL
             AND ((tx_meta->'prev_field_values'->>'order_key') IS DISTINCT FROM (payload->>'order_key')
                  OR (tx_meta->'prev_field_values'->'parent_id' IS NOT NULL
                      AND (tx_meta->'prev_field_values'->>'parent_id') IS DISTINCT FROM (payload->>'parent_id'))))
            OR (${sql.raw(receivedEventSql("domain_events"))} AND payload->'fields' ?| ARRAY['parent', 'sort']))
     ORDER BY domain_events.id`.execute(db)).rows;
  // The writes still standing, oldest (`row` itself) first; `key` is the key that stands for that write's place now.
  const standing = [{ id: String(row.id), before: null as string | null, key: row.payload.order_key }];
  for (const write of later) {
    const top = standing.at(-1)!;
    const below = standing.at(-2);
    // An undo of the newest standing write takes it back, when that write had started from the place below it.
    if (below && write.undoes === top.id && top.before === below.key) {
      standing.pop();
      below.key = write.after;
    } else {
      standing.push({ id: write.id, before: write.before, key: write.after });
    }
  }
  return standing.length === 1 && standing[0]!.key === currentKey;
}
