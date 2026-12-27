// The events a node writes to ITS OWN log when it takes another node's change bundle (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.12.5,
// batch 4b). The log is node-local (spine/syncClasses.json: domain_events), so these rows are this node's record that a change came in: its clients read
// them (/api/sync's delta, History, the day page), and nothing sends them anywhere. What each received change records is services/receivedEvents.ts
// (the map from a unit to an event, the same kinds a local write of it records); HOW it is recorded is decided here, once, for every received event:
//   received: true      tx_meta: the change was made on another node (History and undo tell it from a local one by this)
//   written_at          tx_meta: when it was WRITTEN, the wall clock of its stamp (not when it arrived); readers that show a time prefer it
//   origin              tx_meta: the node that wrote it
//   inverse_patch       NO_INVERSE_PATCH on a body change: "undo this one" is refused (restore.ts), a person restores a version instead (a new local write)
//   base_hash           the writer's base when its body write carried one (`meta.base`, migration 250) and the text stored is that write's; otherwise not known
//                       here: none is recorded and tx_meta says base_unknown, never this node's previous body (db.ts EventOptions.baseHash)
//   actor               the stamp's author when this node holds that actor (a person or an AI agent of this workspace); otherwise UNKNOWN_AUTHOR as the system
//   device              the stamp's device (a uuid), not the request's
// It mints nothing: a merge stands the version triggers aside (migration 220 note_version_exempt 'import'), so no note version is linked to these events.
import { isUuid } from "@onden/markdown";
import { appendEvents, type EventToAppend } from "../db.js";
import { db } from "../dbKysely.js";
import type { Stamp } from "./stampedMerge/index.js";
import { NO_INVERSE_PATCH } from "./inversePatch.js";

/** Whether the domain_events row `alias` (SQL) was taken from another node: the one test of the mark `received` above, for every reader that leaves a
 *  received event out. Which readers do, and why, is test/receivedEventReaders.integration.test.ts RECEIVED_EVENT_READERS. */
export const receivedEventSql = (alias: string): string => `coalesce((${alias}.tx_meta->>'received')::boolean, false)`;
/** receivedEventSql over the alias `e`, as a constant a hand-written SQL text may hold (the guard be-sql-interpolation reads constants as safe). */
export const RECEIVED_EVENT_E_SQL = receivedEventSql("e");

/** The same test over an event's tx_meta as read (an object, or absent). */
export const isReceivedEvent = (txMeta: unknown): boolean => (txMeta as { received?: unknown } | null | undefined)?.received === true;

/** actor_id of a received event whose author this node does not hold (a temporary session's, whose row never leaves its node; a write outside the roots).
 *  Not uuid-shaped, so the actor check of migration 071 lets it through, like the other signatures that name no actor row. */
const UNKNOWN_AUTHOR = "another-device";

/** One event of a received change: what services/receivedEvents.ts decided it records, and the stamp of the write it records (the latest when several). */
export type ReceivedEvent = {
  type: string;
  targetType: string;
  targetId: string;
  payload: Record<string, unknown>;
  stamp: Stamp;
  /** A body event whose writer's base is known (services/receivedEvents.ts decides when): the SHA-256 hex of the text it was made from, or null for none (a
   *  first version). Absent: not known. */
  writerBase?: { base: string | null };
  /** A body save whose stamp says it only rewrote a tag's name: nobody's word on the text (harness/noteSkills.ts). */
  tagRewrite?: boolean;
};

/** Append `events` (in the bundle's transaction, after its rows and their derivation), each marked as received. Returns how many were written. */
export async function appendReceivedEvents(workspaceId: string, events: readonly ReceivedEvent[]): Promise<number> {
  if (events.length === 0) return 0;
  const authors = [...new Set(events.map((e) => e.stamp.author).filter((a): a is string => !!a && isUuid(a)))];
  const held = new Map(authors.length === 0 ? [] : (await db.selectFrom("actors").select(["id", "type"]).where("workspace_id", "=", workspaceId)
    .where("id", "in", authors).execute()).map((a) => [a.id, a.type] as const));
  // one lock for the batch (db.ts appendEvents), not one an event
  return (await appendEvents(workspaceId, events.map((e): EventToAppend => {
    const kind = e.stamp.author ? held.get(e.stamp.author) : undefined;
    // a person or an AI agent this node holds is named; a session never leaves its node, so it is no one here
    const [actorType, actorId] = kind === "human" ? ["user", e.stamp.author!] as const : kind === "agent" ? ["ai_agent", e.stamp.author!] as const : ["system", UNKNOWN_AUTHOR] as const;
    const body = typeof e.payload.body_hash === "string";
    return {
      eventType: e.type, targetType: e.targetType, targetId: e.targetId, payload: e.payload, actorType, actorId,
      options: {
        txMeta: {
          received: true, written_at: new Date(e.stamp.wall).toISOString(), origin: e.stamp.origin,
          ...(body ? { inverse_patch: NO_INVERSE_PATCH, ...(e.writerBase ? {} : { base_unknown: true }) } : {}),
          ...(body && e.tagRewrite ? { tag_rewrite: true } : {}),
        },
        // a known base is recorded as the writer recorded it; an unknown one as none (baseHash null: never this node's previous body)
        ...(body ? (e.writerBase?.base ? { baseHash: e.writerBase.base } : { baseHash: null }) : {}),
        deviceId: e.stamp.device && isUuid(e.stamp.device) ? e.stamp.device : null,
      },
    };
  }))).length;
}
