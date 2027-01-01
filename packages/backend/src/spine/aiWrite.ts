// WHERE an AI's change takes effect directly (issue #3863). The owner sets it per space, on the AI's membership
// (space_members.ai_write_mode, read by currentActor.ts into TokenScope.directSpaceIds); mutate() asks here with the space of
// what was written, not of who asked. WHICH kinds of write it may make at all is aiDirectEvents.ts AI_DIRECT_EVENTS.
//
// The rule, for an agent that came with a token:
//   every note the write touches is in a space it writes directly; a write that touches two (a move, both ends of a link)
//   takes the stricter one; a write whose space cannot be told is refused, as a suggestion would be the only thing left.
// Asked before the change (where the notes are) and again after it (where they ended up, or the note just made). A refusal
// rolls the whole transaction back, the event included.
//
// A direct write that leaves a note fetching something from outside that it did not before is not made either: the same
// two asks compare what the notes hold (OutsideContentReader).

import { isUuid } from "@onden/markdown";
import { getWorkspaceId } from "../db.js";
import { db } from "../dbKysely.js";
import type { ActorCtx } from "../types.js";
import type { Authority } from "./authority.js";
import { resolveCurrentActor } from "./currentActor.js";
import { spacesOfNotes } from "./spaceScope.js";
import { aiScope, OutsideContentError, ScopeError, SUGGEST_MODE_EVENTS, suggestOnlyError } from "./toolScope.js";

/** What a write names. `targetId` is absent while a create does not know its id yet. */
type WrittenTarget = { eventType: string; targetType?: string; targetId?: string; payload?: Record<string, unknown> };

/** Is `spaceId` a space this actor writes directly? True for anyone who is not an AI with a token. */
export function writesDirectlyIn(actor: ActorCtx, spaceId: string | null): boolean {
  const scope = aiScope(actor);
  return !scope || (spaceId !== null && (scope.directSpaceIds?.includes(spaceId) ?? false));
}

/** One write's memory between its two asks: what the written notes held before it that a person must look at. */
type HeldOutside = { workspaceId: string; had: Set<string>; marked?: string };
/** What the notes `noteIds` hold that an AI's direct write may not bring about: `fetched`, what they make a browser fetch
 *  from outside Onden (may only shrink), one entry per note and address; `marked`, their `{{skill}}` and `{{memory}}` blocks
 *  (may not change at all), one entry per block. Spine does not read what a note shows or its properties:
 *  services/outsideContentRead.ts answers, and registers itself here. */
type OutsideContentReader = (workspaceId: string, noteIds: readonly string[]) => Promise<{ fetched: string[]; marked: string[] }>;
let outsideContent: OutsideContentReader | null = null;
export function registerOutsideContentReader(reader: OutsideContentReader): void {
  outsideContent = reader;
}

/** For ROUTING only (a tool choosing between writing and suggesting), never an authorization: mutate() judges the write again
 *  under its lock. The same question for the space note `nodeId` is in, so that the two agree: the identity is read again, as it
 *  is there. An identity that already only suggests is not widened by that read. */
export async function writesNoteDirectly(actor: ActorCtx, nodeId: string): Promise<boolean> {
  const scope = aiScope(actor);
  if (!scope) return true;
  if (scope.writeMode === "suggest") return false;
  const [space] = await spacesOfNotes([nodeId]);
  return writesDirectlyIn(await resolveCurrentActor(actor, await getWorkspaceId()), space ?? null);
}

async function written(authority: Authority, target: WrittenTarget): Promise<{ notes: string[]; spaces: (string | null)[] }> {
  const notes: string[] = [];
  const spaces: string[] = [];
  if (authority.kind === "node" || authority.kind === "retained_node" || authority.kind === "tag_membership") notes.push(authority.nodeId);
  if (authority.kind === "space" || authority.kind === "space_write") spaces.push(authority.spaceId);
  if (target.targetType === "node" && target.targetId) notes.push(target.targetId);
  for (const key of ["source_node_id", "target_node_id"]) {
    const end = target.payload?.[key];
    if (typeof end === "string") notes.push(end);
  }
  if (target.targetType === "edge" && target.targetId && isUuid(target.targetId)) {
    const edge = await db.selectFrom("node_edges").select(["source_node_id", "target_node_id"]).where("id", "=", target.targetId).executeTakeFirst();
    if (edge) notes.push(edge.source_node_id, edge.target_node_id);
  }
  return { notes, spaces: [...spaces, ...await spacesOfNotes(notes)] };
}

/** Throws `suggest_only` unless every space this write touches is one the AI writes directly. `done`: the change is made, so a
 *  write that names no space at all is refused now. Call inside the write's transaction, after assertWriteModeAllows.
 *  `held`, the same for the two asks of one write: after it, anything the notes fetch from outside that they did not
 *  before, or a `{{skill}}` or `{{memory}}` block added, removed or reworded, throws OutsideContentError. */
export async function assertWritesDirectly(actor: ActorCtx, authority: Authority, target: WrittenTarget, done: boolean, held?: HeldOutside): Promise<void> {
  if (!aiScope(actor) || SUGGEST_MODE_EVENTS.includes(target.eventType)) return;
  // A tag is in no space. Making one from a note's text belongs to that note's write, which is checked here itself.
  if (target.eventType === "TAG_CREATED") return;
  // The publish mark is not judged here: its one writer (services/attributeChange.ts storeAttributeState) keeps it a person's,
  // and lets through only the 「不發布」 a new note takes from where it is made.
  if (authority.kind === "irreversible") throw new ScopeError("suggest_only", "An AI never deletes for good.");
  const { notes, spaces } = await written(authority, target);
  if ((done && !spaces.length) || spaces.some((space) => !writesDirectlyIn(actor, space))) throw suggestOnlyError(actor, target.eventType);
  if (!held) return;
  if (!outsideContent) throw new Error("no outside-content reader is registered (services/outsideContentRead.ts)");
  const ids = [...new Set(notes.filter((id) => isUuid(id)))];
  const now = ids.length ? await outsideContent(held.workspaceId, ids) : { fetched: [], marked: [] };
  const marked = JSON.stringify([...now.marked].sort());
  if (!done) {
    for (const item of now.fetched) held.had.add(item);
    held.marked = marked;
  } else if (now.fetched.some((item) => !held.had.has(item)) || marked !== held.marked) throw new OutsideContentError();
}
