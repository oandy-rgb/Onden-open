// Who may see which domain events (docs/architecture/spaces.md). One rule for
// every reader of the event log — the event feed, bootstrap, cascade previews:
//
//   * an event about a note (a task or a canvas is a note too): whoever can
//     read that note — and, for a pointer's events (POINTER_PARENT_EVENTS),
//     the note it is placed under too: a pointer may sit in another space than
//     its note, and its event names that parent;
//   * an event about a tag definition or one of its views: every member (tag
//     definitions are global);
//   * an event about a space: that space's members;
//   * an event about a person's own data (PERSONAL_TARGETS: a sticker): only
//     the actor who caused it, not even the workspace owner (each person has
//     their own stickers, proposals/stickers-2026-12-06.md §8.3; the payload
//     carries names);
//   * any other event (workspace settings, members, tokens, agent tool calls,
//     edges, outbox effects, reviews of other events): the workspace owner and
//     the actor who caused it — but the actor only while the event names no
//     note they cannot read (NOTE_REF_PAYLOAD_KEYS in the payload, the ids in
//     tx_meta.args.ids of a tool call). A member removed from a space, or whose
//     note was moved away, keeps no event that names that note; a note in the
//     trash they could read still counts as readable;
//   * a delegated token: only events about notes it can read (live ones; for a
//     pointer's events the parent must be one of those too).
//
// Events carry no space of their own, so the rule reads the target: the note's
// current readability, or the space id. A note moved out of a reader's spaces
// takes its history with it.

import { q } from "../db.js";
import { db } from "../dbKysely.js";
import { isWorkspaceOwner } from "../spine/authority.js";
import { hiddenTagIds } from "../spine/spaceScope.js";
import type { ActorCtx } from "../types.js";
import { NODE_TARGET_TYPES } from "./eventTargets.js";
import { readableTrashedNodeIds } from "./readPolicy.js";

/** Target types whose target_id is a note: the note's readers see the event. */
const NOTE_TARGETS: readonly string[] = NODE_TARGET_TYPES;
/** Target types about global tag definitions: every member sees the event. */
const TAG_DEFINITION_TARGETS: readonly string[] = ["tag", "collection_view"];
/** Target types about one person's own data: only the actor who caused the event sees it. */
const PERSONAL_TARGETS: readonly string[] = ["sticker"];

/** Who the reader is, for event visibility. Build it with eventAudience(). */
export type EventAudience = {
  /** Live notes the reader can read, tasks included (readableNodeIdSet, from the caller's snapshot). */
  readable: ReadonlySet<string>;
  /** The reader's own actor id: events about personal data (PERSONAL_TARGETS) show only to the actor who caused them. Null for a token or an anonymous reader. */
  self: string | null;
  /** Events not about a note: "all" for the owner, "none" for a token or an
   *  anonymous reader, otherwise tag-definition events, events about the
   *  reader's spaces and the reader's own events. */
  others: "all" | "none" | {
    actorId: string;
    spaceIds: string[];
    /** Every note of the workspace (trashed ones too) the reader cannot read.
     *  An event of theirs that names one of these is hidden. */
    unreadableNoteIds: ReadonlySet<string>;
    /** Tag definitions the reader may not know the name of (spine/spaceScope.ts tagScopeSql: only a temporary session has any), so the events about
     *  them are hidden too; a view of a tag (`collection_view`) is hidden from a reader who has any. Empty for everyone else. */
    hiddenTagIds?: ReadonlySet<string>;
  };
};

/** Payload keys that hold a note id, in events that are not themselves about a
 *  note (EDGE_CREATED, FOCUS_*, AGENT_SESSION_STARTED). */
const NOTE_REF_PAYLOAD_KEYS: readonly string[] = ["source_node_id", "target_node_id", "task_id", "node_id"];

/** Events about a note that also name the parent a pointer of it sits under
 *  (payload.parent_id, services/pointers.ts). A pointer may sit in another
 *  space than its note, so the parent can be a note this reader cannot read:
 *  then the event is hidden, as the pointer row is (sync/rows.ts readablePointer).
 *  The owner reads every note, so no parent is hidden from them — not one in the
 *  trash or deleted for good either (`readable` holds live notes only). A member
 *  loses only parents in their unreadable list. A token, whose rule is "notes it
 *  can read" (live ones, as for the event's own note), needs the parent live and
 *  readable to it. */
const POINTER_PARENT_EVENTS: readonly string[] = ["POINTER_CREATED", "POINTER_DELETED"];

const sqlList = (types: readonly string[]) => `(${types.map((t) => `'${t}'`).join(",")})`;

/** The audience for `actor`; `readable` is the caller's readableNodeIdSet
 *  (all the reader's live notes, not only the ones a response carries). */
export async function eventAudience(actor: ActorCtx | null, workspaceId: string, readable: ReadonlySet<string>): Promise<EventAudience> {
  if (!actor || actor.tokenScope) return { readable, self: null, others: "none" };
  if (await isWorkspaceOwner(actor)) return { readable, self: actor.id, others: "all" };
  const spaces = await q<{ id: string }>(
    `SELECT m.space_id::text AS id FROM space_members m JOIN spaces s ON s.id = m.space_id
      WHERE s.workspace_id = $1 AND s.deleted_at IS NULL AND m.actor_id::text = $2`,
    [workspaceId, actor.id],
  );
  const trashed = await readableTrashedNodeIds(actor, workspaceId);
  const allNotes = await db.selectFrom("content_nodes").select("id").where("workspace_id", "=", workspaceId).execute();
  const unreadableNoteIds = new Set(allNotes.map((r) => r.id).filter((id) => !readable.has(id) && !trashed.has(id)));
  return { readable, self: actor.id, others: { actorId: actor.id, spaceIds: spaces.rows.map((r) => r.id), unreadableNoteIds, hiddenTagIds: await hiddenTagIds(actor, workspaceId) } };
}

/** The rule as a SQL predicate over an event row aliased `alias` (pushes its
 *  params), so it binds before any LIMIT. target_id is stored as text. */
export function eventVisibleSql(alias: string, audience: EventAudience, params: unknown[]): string {
  const p = (value: unknown) => `$${params.push(value)}`;
  const readable = p([...audience.readable]);
  // A member's unreadable notes: bound once, used by the pointer-parent rule and by their own events below.
  const unreadable = typeof audience.others === "object" ? p([...audience.others.unreadableNoteIds]) : null;
  // The pointer's parent (see POINTER_PARENT_EVENTS): any for the owner; for a member, none of their
  // unreadable notes; for a token, none (the top level) or a readable one.
  const parentKnown = audience.others === "all" ? null
    : unreadable ? `NOT ${alias}.payload->>'parent_id' = ANY(${unreadable}::text[])`
    : `${alias}.payload->>'parent_id' = ANY(${readable}::text[])`;
  const pointerParent = parentKnown === null ? ""
    : ` AND (NOT ${alias}.event_type = ANY(ARRAY[${POINTER_PARENT_EVENTS.map((t) => `'${t}'`).join(",")}]) OR ${alias}.payload->>'parent_id' IS NULL OR ${parentKnown})`;
  const note = `(${alias}.target_type IN ${sqlList(NOTE_TARGETS)} AND ${alias}.target_id = ANY(${readable}::text[])${pointerParent})`;
  if (audience.others === "none") return note;
  const personal = `(${alias}.target_type IN ${sqlList(PERSONAL_TARGETS)} AND ${alias}.actor_id::text = ${p(audience.self)})`;
  const other = `${alias}.target_type NOT IN ${sqlList([...NOTE_TARGETS, ...PERSONAL_TARGETS])}`;
  if (audience.others === "all") return `(${note} OR ${personal} OR ${other})`;
  const { actorId, spaceIds } = audience.others;
  const hiddenTagIds = audience.others.hiddenTagIds ?? new Set<string>();
  return `(${note}
    OR ${personal}
    OR (${alias}.target_type IN ${sqlList(TAG_DEFINITION_TARGETS)}
        AND ${hiddenTagIds.size === 0 ? "true" : `${alias}.target_type = 'tag' AND NOT ${alias}.target_id = ANY(${p([...hiddenTagIds])}::text[])`})
    OR (${alias}.target_type = 'space' AND ${alias}.target_id = ANY(${p(spaceIds)}::text[]))
    OR (${other} AND ${alias}.actor_id::text = ${p(actorId)} AND ${namesNoUnreadableNoteSql(alias, unreadable!)}))`;
}

/** The event names no note in `unreadable` (a $n text[] param): neither in its
 *  payload keys nor in the ids a tool call recorded. */
function namesNoUnreadableNoteSql(alias: string, unreadable: string): string {
  const payloadRefs = `ARRAY[${NOTE_REF_PAYLOAD_KEYS.map((key) => `${alias}.payload->>'${key}'`).join(", ")}]`;
  const argIds = `jsonb_each(CASE WHEN jsonb_typeof(${alias}.tx_meta->'args'->'ids') = 'object' THEN ${alias}.tx_meta->'args'->'ids' ELSE '{}'::jsonb END) kv,
        LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(kv.value) = 'array' THEN kv.value ELSE jsonb_build_array(kv.value) END) a(ref)`;
  return `NOT (${payloadRefs} && ${unreadable}::text[]
    OR EXISTS (SELECT 1 FROM ${argIds} WHERE a.ref = ANY(${unreadable}::text[])))`;
}

/** The ids a row's payload and recorded tool arguments name. */
function namedIds(row: { payload?: Record<string, unknown> | null; tx_meta?: unknown }): string[] {
  const ids: string[] = [];
  for (const key of NOTE_REF_PAYLOAD_KEYS) {
    const id = row.payload?.[key];
    if (typeof id === "string") ids.push(id);
  }
  const args = (row.tx_meta as { args?: { ids?: unknown } } | null | undefined)?.args?.ids;
  if (args && typeof args === "object") {
    for (const value of Object.values(args)) {
      for (const v of Array.isArray(value) ? value : [value]) if (typeof v === "string") ids.push(v);
    }
  }
  return ids;
}

/** A pointer event's parent is one the reader may know (see POINTER_PARENT_EVENTS); true for any other event. */
function pointerParentKnown(row: { event_type: string; payload?: Record<string, unknown> | null }, audience: EventAudience): boolean {
  if (!POINTER_PARENT_EVENTS.includes(row.event_type) || audience.others === "all") return true;
  const parentId = row.payload?.parent_id;
  if (typeof parentId !== "string") return true;
  return typeof audience.others === "object" ? !audience.others.unreadableNoteIds.has(parentId) : audience.readable.has(parentId);
}

/** The same rule for one event row already loaded (select payload and tx_meta). */
export function eventVisible(
  row: { target_type: string; target_id: string; event_type: string; actor_id?: string | null; payload?: Record<string, unknown> | null; tx_meta?: unknown },
  audience: EventAudience,
): boolean {
  if (NOTE_TARGETS.includes(row.target_type)) return audience.readable.has(row.target_id) && pointerParentKnown(row, audience);
  if (audience.others === "none") return false;
  if (PERSONAL_TARGETS.includes(row.target_type)) return audience.self !== null && row.actor_id === audience.self;
  if (audience.others === "all") return true;
  if (TAG_DEFINITION_TARGETS.includes(row.target_type)) {
    const hiddenTagIds = audience.others.hiddenTagIds ?? new Set<string>();
    return hiddenTagIds.size === 0 || (row.target_type === "tag" && !hiddenTagIds.has(row.target_id));
  }
  if (row.target_type === "space") return audience.others.spaceIds.includes(row.target_id);
  if (row.actor_id !== audience.others.actorId) return false;
  const { unreadableNoteIds } = audience.others;
  return !namedIds(row).some((id) => unreadableNoteIds.has(id));
}
