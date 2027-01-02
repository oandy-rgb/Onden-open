// The live-editing rooms of this server: who may join which note, which room a note has, and how a room stores its text.
// A room is in memory only. It is made when the first person joins a note and closed a little after the last one leaves;
// nothing here is a second copy of a note that the note does not also have.
//
// Permissions are read again when a person joins and on every batch of typing (the right to edit, from the current policy);
// a caret only has to come from the editor the client id was issued to. Besides that the room re-checks everyone it holds every
// few seconds, and before it pushes text whenever the workspace's membership epoch moved since it last did (`recheckMembers`): the epoch
// moves in the transaction of every write that changes who can read or edit what, so text typed after such a write commits is not
// pushed to a person it took off the note.

import type { CollabFrame, CollabJoin } from "@onden/contract";
import { log } from "../../logger.js";
import { StatusError } from "../../statusError.js";
import { NODE_MARKDOWN_MAX } from "../../utils.js";
import { assertAuthority, AuthorityError, isPerson } from "../../spine/authority.js";
import { offerHeldTyping, offerTypingGate, type TypingRoom } from "../../spine/typingMarks.js";
import { credentialKey, resolveCurrentActor, type ActorIdentity } from "../../spine/currentActor.js";
import { canReadNode } from "../../services/readPolicy.js";
import { updateNode } from "../../services/nodeUpdate.js";
import { workspaceHead } from "../../services/sync/index.js";
import { getLiveNodeRow } from "../../services/nodeReads.js";
import { isTag } from "@onden/markdown/contract";
import { onBodyCommitted, type BodyCommit } from "../../services/bodyCommitted.js";
import { registerTypingSource } from "../../services/typingNow.js";
import { subscribeRealtime } from "../../services/realtime.js";
import type { ActorCtx } from "../../types.js";
import { ROOM_LIMITS } from "./limits.js";
import { createRoomEngine } from "./engine.js";
import { collabEngineKind } from "../../services/collabFlag.js";
import { onBeforePoolEnd } from "../../dbClose.js";
import { onDeviceRevoked } from "../../services/deviceRevoked.js";
import { assertDeviceMayCoedit } from "../../services/peerCollabGate.js";
import { withRequestDevice } from "../../requestContext.js";
import { afterCommit } from "../../spine/txHooks.js";
import { membershipEpochOf } from "../../db.js";
import { collabWork, Room, RoomClosedError, ROOM_TIMING, type CloseReason, type Person, type RoomStore, type RoomTiming } from "./room.js";



/** Timings of the registry; tests shorten them. */
const collabTiming = {
  /** A room with nobody in it closes after this. A reload (leave, then join) finds the room still there. */
  closeGraceMs: 15_000,
  /** A stream that dropped keeps its place this long; a reconnect inside it carries on, after it the editor is out. */
  reconnectGraceMs: 20_000,
  /** How often an open stream says it is there; the page answers each time (`editorAnswered`). */
  heartbeatMs: 15_000,
  /** An editor that answered before and has not for this long (two answers missed) is no longer shown to the others. */
  silentMs: 40_000,
  /** Members are checked against the note's permissions at most this often when text is pushed. */
  recheckMs: 2_000,
  /** An AI is shown in a room this long after its latest write (stopped, cut off and idle all end the same way). */
  writerShownMs: 20_000,
  flush: ROOM_TIMING as RoomTiming,
};

type Entry = { room: Room; workspaceId: string; recheckedAt: number; /** the membership epoch the members were last checked under */ checkedEpoch: string | null; /** the check of the members that is running, if one is */ checking: Promise<void> | null; emptyTimer: ReturnType<typeof setTimeout> | null; detach: Map<string, ReturnType<typeof setTimeout>>; silent: Map<string, ReturnType<typeof setTimeout>> };
const entries = new Map<string, Entry>();
const opening = new Map<string, Promise<Entry>>();
/** Rooms that closed with everything stored, newest last: an editor cut off from one can still hand back what it had. */
const retired: { key: string; room: Room }[] = [];
const RETIRED_ROOMS = 20;
/** Who is asking a room: a person, or one of the owner's devices asking as the owner (`peerNode`). One value, so no call can drop the device. */
export type Caller = ActorCtx & { peerNode?: string };

const keyOf = (workspaceId: string, noteId: string) => `${workspaceId}:${noteId}`;

// ── permissions ────────────────────────────────────────────────────────────

/** What this person may do in the note right now: edit it, only read it, or nothing (the note may not even exist for them).
 *  Reads the current policy; an ActorCtx held from before is not used as a grant. */
async function accessTo(identity: ActorIdentity, workspaceId: string, noteId: string): Promise<"edit" | "view" | null> {
  const current = await resolveCurrentActor({ id: identity.id, tokenScope: identity.tokenScope ? { tokenId: identity.tokenScope.tokenId } : undefined }, workspaceId);
  if (!(await canReadNode(current, noteId))) return null;
  // An agent works through suggestions, which a person decides on: in a room it only watches.
  if (!isPerson(current)) return "view";
  try {
    await assertAuthority(current, { kind: "node", nodeId: noteId, op: "write_node" });
    return "edit";
  } catch (error) {
    if (error instanceof AuthorityError) return "view";
    throw error;
  }
}

/** accessTo for a member the room holds: a person who is gone, or cannot be found, has no access (null); any other failure (the database) is thrown,
 *  so a fault is never read as "this person lost the note" and nobody is put out of a room by it. */
async function accessOfMember(person: Person, workspaceId: string, noteId: string): Promise<"edit" | "view" | null> {
  try {
    // a device also has to stand as it did when it came in (removed, a second person in the workspace, …)
    if (person.peerNode) await assertDeviceMayCoedit({ workspaceId, peerNode: person.peerNode }, { full: false });
    return await accessTo({ id: person.actorId, tokenScope: person.tokenId ? { tokenId: person.tokenId } : undefined }, workspaceId, noteId);
  } catch (error) {
    if (error instanceof StatusError || (error as { name?: string }).name === "UnauthorizedError") return null;
    throw error;
  }
}

// ── storing ────────────────────────────────────────────────────────────────

function storeFor(workspaceId: string, noteId: string): RoomStore {
  return {
    async write({ author, base, text, changes, typing }) {
      // The author may have lost the note since they typed: then this throws and the room ends (their editor keeps the text).
      const actor = await resolveCurrentActor({ id: author.actorId, tokenScope: author.tokenId ? { tokenId: author.tokenId } : undefined }, workspaceId);
      const save = () => updateNode(workspaceId, noteId, { markdown: text }, {
        actor, baseMarkdown: base, bodyChange: { changes: changes.toJSON(), device: "collab-room" }, typing,
      });
      // a device's typing names that device on the event; a flush may run inside another request, so it is set here
      const saved = await (author.peerNode ? withRequestDevice(author.peerNode, save) : save());
      return { markdown: String(saved.node.markdown ?? text), eventId: saved.eventId };
    },
  };
}

/** The text the note shows (services/nodeReads getLiveNodeRow: read as this person, live notes only) and the newest domain event it
 *  already includes. The event head is read BEFORE the row (services/sync workspaceHead), so the row holds at least every write up to
 *  it: a write after the head that the row already shows also reaches the room as a notice, and the room finds it has that text.
 *  A tag's description is not edited here. */
async function loadSource(actor: ActorCtx, workspaceId: string, noteId: string): Promise<{ markdown: string; latestEventId: string } | null> {
  const latestEventId = await workspaceHead(workspaceId);
  const row = await getLiveNodeRow(actor, workspaceId, noteId);
  if (!row || isTag(row)) return null;
  return { markdown: row.markdown ?? "", latestEventId };
}

// ── the registry ───────────────────────────────────────────────────────────

// Someone may save what their editor shows while the room still waits to store it: that version holds the room's typing too.
offerHeldTyping((workspaceId, noteId, markdown) => entries.get(keyOf(workspaceId, noteId))?.room.writesIn(markdown) ?? []);

// ── the gate of a save that carries typing ─────────────────────────────────

/** The delivery under way for a note (the last in line), and the writers whose deliveries are. */
const gates = new Map<string, { done: Promise<unknown>; writers: string[] }>();

/** A delivery's turn at the note (spine/typingMarks.ts withTypingGate): one at a time, no room opening meanwhile, the writer's batches turned away. */
async function typingGate<T>(workspaceId: string, noteId: string, writer: string, actorId: string, run: (room: TypingRoom | null) => Promise<T>): Promise<T> {
  const key = keyOf(workspaceId, noteId);
  const held = gates.get(key) ?? { done: Promise.resolve(), writers: [] };
  gates.set(key, held);
  held.writers.push(writer);
  const turn = held.done.then(async () => run(await typingRoom(workspaceId, noteId, actorId)));
  held.done = turn.catch(() => {});
  try {
    return await turn;
  } finally {
    held.writers.splice(held.writers.indexOf(writer), 1);
    if (held.writers.length === 0) gates.delete(key);
  }
}
offerTypingGate(typingGate);

const gated = (workspaceId: string, noteId: string, writer: string): boolean => gates.get(keyOf(workspaceId, noteId))?.writers.includes(writer) ?? false;

/** What a delivery may do with the note's open room: null when there is none, or the person may not type in it (the save then refuses them). */
async function typingRoom(workspaceId: string, noteId: string, actorId: string): Promise<TypingRoom | null> {
  await opening.get(keyOf(workspaceId, noteId))?.catch(() => {});
  const room = entries.get(keyOf(workspaceId, noteId))?.room;
  if (!room || room.isClosed || (await accessTo({ id: actorId, tokenScope: undefined }, workspaceId, noteId).catch(() => null)) !== "edit") return null;
  const own = (writer: string) => room.authorOf(writer)?.actorId === actorId;
  return {
    epoch: room.madeAs,
    async seal(writers) { for (const writer of writers) if (own(writer)) await room.seal(writer); },
    flush: () => room.flush(),
    deliver: async (writer, version, edits) => (own(writer) ? room.deliver(writer, version, edits) : "not_here"),
  };
}

async function entryFor(actor: ActorCtx, workspaceId: string, noteId: string): Promise<Entry> {
  const key = keyOf(workspaceId, noteId);
  // no room is made, or made anew, while a delivery is judged against what the note holds
  while (gates.has(key)) await gates.get(key)!.done;
  const existing = entries.get(key);
  if (existing && !existing.room.isClosed) {
    // A room nobody is in may have been left behind by a save that did not announce itself: start again from the note.
    if (existing.room.size > 0 || existing.room.hasPendingEdits()) return existing;
    const source = await loadSource(actor, workspaceId, noteId);
    if (!source) throw new StatusError(404, "note not found");
    if (existing.room.stored === source.markdown && !existing.room.isClosed) return existing;
    // nobody is in it and nothing waits: retired as an idle room, so what it took can still be told
    existing.room.close("idle");
  }
  const pending = opening.get(key);
  if (pending) return pending;
  if (entries.size + opening.size >= ROOM_LIMITS.rooms) throw new StatusError(409, "room_full");
  const made = (async () => {
    const source = await loadSource(actor, workspaceId, noteId);
    if (!source) throw new StatusError(404, "note not found");
    const engine = createRoomEngine(collabEngineKind(), source.markdown, { maxLength: NODE_MARKDOWN_MAX });
    const room = new Room(noteId, source.markdown, source.latestEventId, storeFor(workspaceId, noteId), collabTiming.flush, NODE_MARKDOWN_MAX, engine);
    const entry: Entry = { room, workspaceId, recheckedAt: 0, checkedEpoch: null, checking: null, emptyTimer: null, detach: new Map(), silent: new Map() };
    room.beforeMergedText = async () => {
      try { await recheckMembers(entry, noteId); }
      catch (error) {
        log.error("collab", "members could not be checked after a merged save", { noteId, err: error });
        throw error;
      }
    };
    room.onEmpty = () => {
      if (entry.emptyTimer) clearTimeout(entry.emptyTimer);
      entry.emptyTimer = setTimeout(() => { if (room.size === 0 && !room.hasPendingEdits()) room.close("idle"); }, collabTiming.closeGraceMs);
      entry.emptyTimer.unref?.();
    };
    room.onClosed = (reason) => {
      if (reason === "idle" && !room.hasPendingEdits()) {
        retired.push({ key, room });
        if (retired.length > RETIRED_ROOMS) retired.shift();
      }
      if (entry.emptyTimer) clearTimeout(entry.emptyTimer);
      for (const t of [...entry.detach.values(), ...entry.silent.values()]) clearTimeout(t);
      if (entries.get(key) === entry) entries.delete(key);
    };
    room.onStoreFailed = (error) => {
      // a person who lost the note is an ordinary end of a room; anything else (the database, a constraint) is a fault
      if (error instanceof AuthorityError || error instanceof StatusError) log.warn("collab", "a room's text was refused by the save and the room ended", { noteId, err: error });
      else log.error("collab", "a room could not store its text and ended", { noteId, err: error });
    };
    entries.set(key, entry);
    return entry;
  })().finally(() => { opening.delete(key); });
  opening.set(key, made);
  return made;
}

/** Puts `actor` in the note's room (making it if they are first). Throws 404 for a note they cannot read. A device is looked at again once its editor is
 *  in (one removed while the checks before that waited was not yet there to be put out), then `admit` runs: what the join spends (its turn code) is spent only
 *  when nothing about the note or the room can refuse it any more. An editor refused by either is out again. */
async function joinRoom(
  actor: Caller, workspaceId: string, noteId: string, push: (frame: CollabFrame) => void,
  /** `follows`: the engines this page can follow besides A (an older page says none). `admit`: see above. */
  how: { follows?: readonly string[]; admit: (() => Promise<void>) | null },
): Promise<CollabJoin> {
  const taken: { entry?: Entry } = {};
  try {
    return await enterRoom(actor, workspaceId, noteId, push, how, taken);
  } catch (error) {
    // a refused join stopped the empty room's timer: it is started again, or a room nobody is in would stay open
    const room = taken.entry?.room;
    if (room && !room.isClosed && room.size === 0) room.onEmpty();
    throw error;
  }
}

async function enterRoom(
  actor: Caller, workspaceId: string, noteId: string, push: (frame: CollabFrame) => void,
  { follows = [], admit }: { follows?: readonly string[]; admit: (() => Promise<void>) | null },
  /** The room this join is at, for the caller to tend when it is refused. */
  taken: { entry?: Entry },
): Promise<CollabJoin> {
  // Joining hands over the whole text: a person may do it so many times in ten seconds, and not while their typing has used their share of the
  // server's time (both refused before anything is read for them; the editor goes on with ordinary saving).
  if (!openingAllowed(actor.id, "joins")) throw new StatusError(409, "room_full");
  if (!(await accessTo(actor, workspaceId, noteId))) throw new StatusError(404, "note not found");
  const open = [...entries.values()].reduce((n, e) => n + (e.room.isClosed ? 0 : e.room.editorsOf(actor.id)), 0);
  if (open >= ROOM_LIMITS.editorsPerPerson) throw new StatusError(409, "room_full");
  let entry = await entryFor(actor, workspaceId, noteId);
  taken.entry = entry;
  // (before anything below waits: an empty room's timer would end the room meanwhile)
  if (entry.emptyTimer) { clearTimeout(entry.emptyTimer); entry.emptyTimer = null; }
  // Engine B's joiner starts from a text the note holds and is told what of each writer's typing is in it: store what waits first. Not when an
  // author of it may no longer write: the store would be refused and end the room, which a join must not bring about. The joiner then gets the
  // room as it is, without `typing`.
  if (entry.room.engine.follows && entry.room.hasPendingEdits()
    && (await Promise.all(entry.room.pendingAuthors().map((author) => accessOfMember(author, workspaceId, noteId)))).every((access) => access === "edit")) {
    await entry.room.flush();
  }
  // Whatever waited above, the joiner may have lost the note, or the room may have ended (the store failed, its writers were put out): what they
  // are let do is read again, and the room taken, with nothing waited for between that and `join`.
  let access = await accessTo(actor, workspaceId, noteId);
  for (let tries = 0; access && entry.room.isClosed && tries < 3; tries++) {
    taken.entry = entry = await entryFor(actor, workspaceId, noteId);
    access = await accessTo(actor, workspaceId, noteId);
  }
  if (!access) throw new StatusError(404, "note not found");
  if (entry.emptyTimer) { clearTimeout(entry.emptyTimer); entry.emptyTimer = null; }
  // A page that knows only engine A is not let into another engine's room: it would read that room's updates as something else.
  const { follows: needed } = entry.room.engine;
  if (needed && !follows.includes(needed)) throw new StatusError(409, "collab_engine");
  let joined;
  // (asked again: joins that arrived together all passed the check above before any was counted)
  if (collabWork.spentBy(actor.id) >= ROOM_LIMITS.workMsPerSecond) throw new StatusError(409, "room_full");
  const started = performance.now();
  try {
    joined = entry.room.join({ actorId: actor.id, name: actor.name, tokenId: actor.tokenScope?.tokenId, ...(actor.peerNode ? { peerNode: actor.peerNode } : {}) }, access === "edit", push);
  } catch (error) {
    if (error instanceof RoomClosedError) throw new StatusError(409, "room_closed");
    throw error;
  } finally {
    collabWork.charge(actor.id, performance.now() - started, entry.room.engine.holdsDearSenders);
  }
  if (actor.peerNode || admit) {
    const clientId = joined.member.client_id;
    try {
      if (actor.peerNode) await assertDeviceMayCoedit({ workspaceId, peerNode: actor.peerNode }, { full: false });
      await admit?.();
      // the two above waited: the room may have closed, or this editor left it, meanwhile
      if (entry.room.isClosed || !entry.room.memberOf(clientId)) throw new StatusError(409, "room_closed");
    } catch (error) {
      entry.room.remove(clientId, "removed");
      throw error;
    }
  }
  // A person who joins and never opens the stream (the tab closed, the network went) is out after the grace period, like one whose stream dropped.
  scheduleLeave(entry, joined.member.client_id);
  return {
    client_id: joined.member.client_id, version: joined.version, doc: joined.doc, can_edit: access === "edit", participants: joined.participants,
    ...(needed ? { engine: needed, history: joined.history, ...(joined.typing ? { typing: joined.typing } : {}), ...(joined.typing_unstored ? { typing_unstored: joined.typing_unstored } : {}) } : {}),
  };
}

/** An editor normally joins once, then opens a stream. Reconnects do not consume new joins. */
const openings = new Map<string, { startedAt: number; joins: number; streams: number }>();
function openingAllowed(actorId: string, kind: "joins" | "streams", now = Date.now()): boolean {
  if (collabWork.spentBy(actorId, now) >= ROOM_LIMITS.workMsPerSecond) return false;
  let w = openings.get(actorId);
  if (!w || now - w.startedAt >= 10_000) {
    if (openings.size > 5_000) for (const [id, other] of openings) if (now - other.startedAt >= 10_000) openings.delete(id);
    w = { startedAt: now, joins: 0, streams: 0 };
    openings.set(actorId, w);
  }
  return ++w[kind] <= (kind === "joins" ? ROOM_LIMITS.joinsPerTenSeconds : ROOM_LIMITS.streamsPerTenSeconds);
}

function scheduleLeave(entry: Entry, clientId: string): void {
  const old = entry.detach.get(clientId);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => { entry.detach.delete(clientId); entry.room.leave(clientId); }, collabTiming.reconnectGraceMs);
  timer.unref?.();
  entry.detach.set(clientId, timer);
}

/** The editor answered a heartbeat. From its first answer on the others see it only while answers keep coming: a network that vanishes, or a
 *  proxy that holds its side of a stream open, closes nothing this server could notice. It stays a member, so a page that was asleep or out of
 *  reach comes back as the editor it was, with nothing to type again, unless the room was full and the same person needed its place meanwhile
 *  (room.ts removeGoneEditorOf). An editor that never answered (a page loaded before pages did) is judged by its stream alone. */
function editorAnswered(entry: Entry, clientId: string): void {
  entry.room.setShown(clientId, true);
  clearTimeout(entry.silent.get(clientId));
  const timer = setTimeout(() => { entry.silent.delete(clientId); entry.room.setShown(clientId, false); }, collabTiming.silentMs);
  timer.unref?.();
  entry.silent.set(clientId, timer);
}

export type MemberInRoom = { entry: Entry; room: Room; person: { actorId: string; name: string }; canEdit: boolean };

/** The room and member a request is about, or a refusal. The person must be the one the client id was issued to. */
function memberRoom(actor: Caller, workspaceId: string, noteId: string, clientId: string): MemberInRoom {
  const entry = entries.get(keyOf(workspaceId, noteId));
  if (!entry || entry.room.isClosed) throw new StatusError(409, "room_closed");
  const member = entry.room.memberOf(clientId);
  if (!member) throw new StatusError(409, "room_closed");
  // an editor is its opener's alone: the owner's devices all act as the owner, so the device is part of who it is
  if (member.person.actorId !== actor.id || member.person.peerNode !== actor.peerNode) throw new StatusError(403, "forbidden");
  return { entry, room: entry.room, person: member.person, canEdit: member.canEdit };
}

/** memberRoom for a request that may come from anyone: someone who cannot read the note is told so (404) before they learn whether
 *  it has a room or whose a client id is. Only the refusal pays for the permission check; a member's request stays cheap (members
 *  are checked again every few seconds, recheckMembers). */
async function memberRoomOrRefuse(actor: Caller, workspaceId: string, noteId: string, clientId: string): Promise<MemberInRoom> {
  try {
    return memberRoom(actor, workspaceId, noteId, clientId);
  } catch (error) {
    if (!(await accessTo(actor, workspaceId, noteId).catch(() => null))) throw new StatusError(404, "note not found");
    throw error;
  }
}

/** memberRoomOrRefuse for opening (or reopening) a stream: the stream replays what was typed since `since` the moment it opens, so the
 *  person's access is read first, not left to the next periodic check. One who lost the note is out of the room before anything is
 *  sent; one who joined to edit and may now only read is out too (as recheckMembers does), and rejoins to watch. */
async function admitStreamOrRefuse(actor: Caller, workspaceId: string, noteId: string, clientId: string): Promise<MemberInRoom> {
  if (!openingAllowed(actor.id, "streams")) throw new StatusError(409, "collab_behind");
  const held = await memberRoomOrRefuse(actor, workspaceId, noteId, clientId);
  const access = await accessTo(actor, workspaceId, noteId).catch(() => null);
  if (access && !(held.canEdit && access !== "edit")) return held;
  held.room.remove(clientId, "removed");
  if (!access) throw new StatusError(404, "note not found");
  throw new StatusError(403, "read_only");
}

/** A batch of typing from `clientId`. The permission to edit is read again here: a person taken off the note, or
 *  lowered to reading, is refused and leaves the room. */
async function submitTyping(
  actor: Caller, workspaceId: string, noteId: string, clientId: string,
  version: number, updates: { changes: unknown }[], key: string | undefined,
): Promise<{ version: number }> {
  // A member sending more than a member may is refused before anything is read for them (the answer tells a member nothing new).
  const known = entries.get(keyOf(workspaceId, noteId))?.room;
  if (known && !known.isClosed && known.memberOf(clientId)?.person.actorId === actor.id && !known.allow(clientId, "updates")) throw new StatusError(409, "collab_behind");
  // The permission comes first, before the room is looked at: a person who cannot read the note learns nothing about its room.
  const access = await accessTo(actor, workspaceId, noteId).catch((error) => {
    if (error instanceof StatusError) return null;
    // A person who no longer exists has no authority: the same as no access.
    if ((error as { name?: string }).name === "UnauthorizedError") return null;
    throw error;
  });
  if (access !== "edit") {
    // Joined to edit, no longer allowed: out of the room. Joined to watch: only this request is refused.
    const member = entries.get(keyOf(workspaceId, noteId))?.room.memberOf(clientId);
    if (member?.canEdit && member.person.actorId === actor.id) entries.get(keyOf(workspaceId, noteId))!.room.remove(clientId, "removed");
    if (!access) throw new StatusError(404, "note not found");
    throw new StatusError(403, "read_only");
  }
  if (gated(workspaceId, noteId, clientId)) throw new StatusError(409, "collab_behind");
  const held = memberRoom(actor, workspaceId, noteId, clientId);
  await recheckMembers(held.entry, noteId);
  // the checks above waited: the room may have closed, or this member left it, meanwhile
  if (held.room.isClosed || !held.room.memberOf(clientId)) throw new StatusError(409, "room_closed");
  // From here to the answer nothing waits: the person's share of the server's time is asked for, and what reading and placing takes is counted in it.
  if (collabWork.spentBy(actor.id) >= ROOM_LIMITS.workMsPerSecond) throw new StatusError(409, "collab_behind");
  let result;
  try {
    result = held.room.submit(clientId, version, updates.map((u) => u.changes), key);
  } catch (error) {
    if (error instanceof RoomClosedError) throw new StatusError(409, "room_closed");
    throw error;
  }
  if (result.ok) return { version: result.version };
  switch (result.reason) {
    case "too_old": case "ahead": case "not_a_member": throw new StatusError(409, "collab_behind");
    case "read_only": throw new StatusError(403, "read_only");
    case "too_large": throw new StatusError(422, "collab_too_large");
    default: throw new StatusError(422, "collab_bad_changes");
  }
}

/** For a request about an editor that may have left: the room that issued the client id (the open one, or one retired idle), after checking that the
 *  person may still edit the note and that the editor was theirs. Null when no room here knows it. */
async function authoredRoom(actor: Caller, workspaceId: string, noteId: string, clientId: string): Promise<Room | null> {
  if (!openingAllowed(actor.id, "streams")) throw new StatusError(409, "collab_behind");
  const access = await accessTo(actor, workspaceId, noteId);
  if (!access) throw new StatusError(404, "note not found");
  if (access !== "edit") throw new StatusError(403, "read_only");
  // (its delivery is under way: asked again shortly, the room then holds what it took)
  if (gated(workspaceId, noteId, clientId)) throw new StatusError(409, "collab_behind");
  const key = keyOf(workspaceId, noteId);
  const entry = entries.get(key);
  const room = entry?.room.authorOf(clientId) ? entry.room : retired.find((r) => r.key === key && r.room.authorOf(clientId))?.room;
  if (!room) return null;
  const author = room.authorOf(clientId)!;
  if (author.actorId !== actor.id || author.peerNode !== actor.peerNode) throw new StatusError(403, "forbidden");
  if (entry?.room === room) await recheckMembers(entry, noteId);
  return room;
}

/** What an editor that lost its room still had (Room.handBack): `stored` false when no room here can tell what it took. */
async function handBackTyping(
  actor: Caller, workspaceId: string, noteId: string, clientId: string, version: number, updates: { changes: unknown }[],
): Promise<{ stored: boolean }> {
  const room = await authoredRoom(actor, workspaceId, noteId, clientId);
  if (!room) return { stored: false };
  // (as sent: only the engine reads them; a list it cannot read or place answers `stored: false`)
  return { stored: await room.handBack(clientId, version, updates.map((u) => u.changes)) };
}

/** Ends an editor's part in the room and says what the note holds with all it sent (Room.seal). */
async function sealEditor(
  actor: Caller, workspaceId: string, noteId: string, clientId: string,
): Promise<{ sealed: true; markdown: string } | { sealed: false }> {
  const room = await authoredRoom(actor, workspaceId, noteId, clientId);
  if (!room) return { sealed: false };
  const entry = entries.get(keyOf(workspaceId, noteId));
  const timer = entry?.room === room ? entry.detach.get(clientId) : undefined;
  if (timer) { clearTimeout(timer); entry!.detach.delete(clientId); }
  const markdown = await room.seal(clientId);
  return markdown === null ? { sealed: false } : { sealed: true, markdown };
}

/** A removed device's editors leave every room once the removal commits: each stream is told and ends. Called inside the removal's transaction. */
function removeDeviceEditors(workspaceId: string, peerNode: string): void {
  // registered even with no room yet: one may be made, and the device put in it, before the removal commits
  afterCommit(() => {
    for (const entry of [...entries.values()]) {
      if (entry.workspaceId !== workspaceId) continue;
      for (const clientId of entry.room.memberIds()) if (entry.room.memberOf(clientId)?.person.peerNode === peerNode) entry.room.remove(clientId, "removed");
    }
  });
}

/** Members are checked against the note before text is pushed to them; one who lost the note is cut off. */
async function recheckMembers(entry: Entry, noteId: string): Promise<void> {
  for (;;) {
    // One check at a time, and everyone who is about to push waits for it: the members are "checked" only once it is over (a request that came while
    // it ran would otherwise push to a person the check was about to remove).
    if (entry.checking) { await entry.checking.catch(() => {}); continue; }
    const now = Date.now();
    // Read before the members are: a permission change that commits while they are being checked leaves the epoch ahead of this one, and the next push checks again.
    const epoch = await membershipEpochOf(entry.workspaceId);
    if (entry.checking) continue; // another request started the check while the epoch was read
    if (epoch === entry.checkedEpoch && now - entry.recheckedAt < collabTiming.recheckMs) return;
    const run = checkMembers(entry, noteId).then(() => { entry.recheckedAt = now; entry.checkedEpoch = epoch; }).finally(() => { if (entry.checking === run) entry.checking = null; });
    entry.checking = run;
    await run;
    return;
  }
}

async function checkMembers(entry: Entry, noteId: string): Promise<void> {
  const seen = new Map<string, "edit" | "view" | null>();
  for (const clientId of entry.room.memberIds()) {
    const who = entry.room.memberOf(clientId);
    if (!who) continue;
    // One look per credential: two tokens of one actor may differ (one revoked), so the actor alone is not the key.
    // (and a device is looked at as itself, not as the owner it types for)
    const key = `${credentialKey(who.person.actorId, who.person.tokenId)}/${who.person.peerNode ?? ""}`;
    if (!seen.has(key)) seen.set(key, await accessOfMember(who.person, entry.workspaceId, noteId));
    const access = seen.get(key);
    if (!access || (who.canEdit && access !== "edit")) entry.room.remove(clientId, "removed");
  }
}

/** A stream of `clientId` ended without a leave: it keeps its place for a short while. */
function streamDropped(workspaceId: string, noteId: string, clientId: string, push: (frame: CollabFrame) => void): void {
  const entry = entries.get(keyOf(workspaceId, noteId));
  if (!entry || entry.room.isClosed || !entry.room.memberOf(clientId)) return;
  // Only the stream that is still the member's current one lets go: after a reconnect the old connection closes late.
  if (!entry.room.detach(clientId, push)) return;
  scheduleLeave(entry, clientId);
}

/** A stream of `clientId` opened (or came back): frames after `since` are sent first, then the live ones. */
function attachStream(held: MemberInRoom, clientId: string, since: number | null, push: (frame: CollabFrame) => void, end: (() => void) | null = null): { state: "ok" | "behind"; live: (frame: CollabFrame) => void } {
  const live = (frame: CollabFrame) => push(frame);
  const actorId = held.person.actorId;
  // Permission checks awaited I/O. Check again synchronously before materializing any replay.
  if (held.room.isClosed || !held.room.memberOf(clientId) || collabWork.spentBy(actorId) >= ROOM_LIMITS.workMsPerSecond) {
    return { state: "behind", live };
  }
  const started = performance.now();
  try {
    const missed = since === null ? [] : held.room.engine.since(since);
    if (!missed || !held.room.attach(clientId, live, end)) return { state: "behind", live };
    const timer = held.entry.detach.get(clientId);
    if (timer) { clearTimeout(timer); held.entry.detach.delete(clientId); }
    if (missed.length) push({ kind: "updates", from: since!, updates: missed.map(u => ({ client_id: u.clientID, changes: u.wire })) });
    // Last-Event-ID covers edits only. A save may have completed while this stream was down.
    if (held.room.storedVersion > 0) push({ kind: "saved", version: held.room.storedVersion });
    push({ kind: "participants", participants: held.room.participants() });
    const cursors = held.room.cursors();
    if (cursors.length > 0) push({ kind: "cursors", cursors });
    return { state: "ok", live };
  } finally {
    collabWork.charge(actorId, performance.now() - started, held.room.engine.holdsDearSenders);
  }
}

function leaveRoom(workspaceId: string, noteId: string, clientId: string): void {
  const entry = entries.get(keyOf(workspaceId, noteId));
  if (!entry) return;
  const timer = entry.detach.get(clientId);
  if (timer) { clearTimeout(timer); entry.detach.delete(clientId); }
  entry.room.leave(clientId);
}

/** A leave request: the editor's own, or nothing to do because the room or the editor is gone already. */
async function leaveAsMember(actor: Caller, workspaceId: string, noteId: string, clientId: string): Promise<{ left: true }> {
  try { await memberRoomOrRefuse(actor, workspaceId, noteId, clientId); } catch (error) {
    if (error instanceof StatusError && error.status === 409) return { left: true };
    throw error;
  }
  leaveRoom(workspaceId, noteId, clientId);
  return { left: true };
}

/** Where the editor's caret is; `placed` false when the room drops the hint (too many, or it cannot be placed). Without a position it is the
 *  editor's answer to a heartbeat (`editorAnswered`). */
async function moveCursor(
  actor: Caller, workspaceId: string, noteId: string, at: { client_id: string } | { client_id: string; version: number; anchor: number; head: number },
): Promise<{ placed: boolean }> {
  const held = await memberRoomOrRefuse(actor, workspaceId, noteId, at.client_id);
  if (!("version" in at)) { editorAnswered(held.entry, at.client_id); return { placed: false }; }
  if (!held.room.allow(at.client_id, "cursor")) return { placed: false };
  return { placed: held.room.setCursor(at.client_id, at.version, at.anchor, at.head) };
}

// ── a save made somewhere else ─────────────────────────────────────────────

let stopListening: (() => void) | null = null;

/** What the rooms started on an event and nobody waits for (taking in a save made outside a room, checking members after a permission change): each
 *  reads the database, so closing it (and a test that moves the process to another database) waits for them first. */
const reactions = new Set<Promise<unknown>>();
function reacting(work: Promise<unknown>): void {
  reactions.add(work);
  void work.finally(() => reactions.delete(work));
}
/** Every reaction the rooms started is over (those started meanwhile too). */
async function reactionsSettled(): Promise<void> {
  while (reactions.size > 0) await Promise.allSettled([...reactions]);
}

/** Started once when the routes are mounted (only with the experiment on). */
function listenForBodyCommits(): void {
  listenForMembershipChanges();
  registerTypingSource(roomTyping);
  stopRevocations ??= onDeviceRevoked(removeDeviceEditors);
  if (stopListening) return;
  stopListening = onBodyCommitted((commit: BodyCommit) => {
    const entry = entries.get(keyOf(commit.workspaceId, commit.nodeId));
    if (!entry || entry.room.isClosed) return;
    const hint = commit.bodyChange && commit.previousMarkdown !== null ? { json: commit.bodyChange.changes, before: commit.previousMarkdown } : undefined;
    // the members are checked before the text is pushed to them, as before typing is: the save may follow a permission change by no time at all
    reacting(recheckMembers(entry, commit.nodeId).then(() => entry.room.external(commit.markdown, commit.eventId, hint, commit.byAi && { ...commit.byAi, showMs: collabTiming.writerShownMs, before: commit.previousMarkdown })).catch((error) => {
      log.error("collab", "a save made outside the room could not be taken into it", { err: error });
      entry.room.close("replaced");
    }));
  });
}

const roomTyping = (workspaceId: string, noteId: string) => entries.get(keyOf(workspaceId, noteId))?.room.typing() ?? [];

function stopListeningForBodyCommits(): void {
  stopListening?.(); stopListening = null;
  stopMembership?.(); stopMembership = null;
  stopRevocations?.(); stopRevocations = null;
}

let stopMembership: (() => void) | null = null;
let stopRevocations: (() => void) | null = null;

/** A permission change committed (the membership epoch moved, services/realtime.ts): every room checks its members now, so a person
 *  taken off a note stops receiving its text within the tick's coalescing window instead of at the next periodic check. */
function listenForMembershipChanges(): void {
  if (stopMembership) return;
  stopMembership = subscribeRealtime((tick) => {
    if (tick.kind !== "membership_changed") return;
    for (const entry of [...entries.values()]) {
      if (entry.room.isClosed) continue;
      entry.recheckedAt = 0;
      reacting(recheckMembers(entry, entry.room.noteId).catch((error) => log.error("collab", "members could not be checked after a permission change", { err: error })));
    }
  });
}

/** A note's text was changed by a change taken from another node (a change bundle; modules/collab/index.ts): no save of this server announced
 *  it, so its room reads the note again once that commits and takes the text as a save made outside it. Called inside the receiving transaction.
 *  The note is read as a person in the room who can read it now (the one who took the bundle, the workspace's owner, may not be in the note's
 *  space). When nobody in the room can, nothing is read: the members are checked (those who lost the note leave), and what the room still has to
 *  store meets the note's text in the ordinary save's merge. */
function rereadRoomOfNote(workspaceId: string, noteId: string): void {
  if (!entries.has(keyOf(workspaceId, noteId))) return;
  afterCommit(() => {
    const entry = entries.get(keyOf(workspaceId, noteId));
    if (!entry || entry.room.isClosed) return;
    reacting((async () => {
      await recheckMembers(entry, noteId);
      const tried = new Set<string>();
      for (const clientId of entry.room.memberIds()) {
        const who = entry.room.memberOf(clientId)?.person;
        const key = who ? credentialKey(who.actorId, who.tokenId) : "";
        if (!who || tried.has(key)) continue;
        tried.add(key);
        const reader = await resolveCurrentActor({ id: who.actorId, tokenScope: who.tokenId ? { tokenId: who.tokenId } : undefined }, workspaceId).catch(() => null);
        const source = reader ? await loadSource(reader, workspaceId, noteId) : null;
        if (source) { await entry.room.reread(source.markdown, source.latestEventId); return; }
        // (the members were checked above, before anything is read for them: the bundle may have taken the note from some of them)
      }
      entry.recheckedAt = 0;
      await recheckMembers(entry, noteId);
    })().catch((error) => {
      log.error("collab", "a text taken from another node could not be taken into the note's room", { err: error });
      entry.room.close("replaced");
    }));
  });
}

/** The notes left the live set (trashed here or by a change bundle): their rooms end once the trash commits, saying why. Called
 *  inside the trash's transaction. What a room had not stored yet is not written: the note is in the trash, and the editors keep the text. */
function closeRoomsOfNotes(workspaceId: string, noteIds: readonly string[]): void {
  if (entries.size === 0) return;
  afterCommit(() => { for (const noteId of noteIds) entries.get(keyOf(workspaceId, noteId))?.room.close("gone"); });
}

/** For tests and shutdown: closes every room (unstored typing stays in the editors). */
function closeAllRooms(reason: CloseReason = "idle"): void {
  for (const entry of [...entries.values()]) entry.room.close(reason);
  entries.clear();
  retired.length = 0;
  openings.clear();
  collabWork.clear();
}

function entryOf(workspaceId: string, noteId: string): Entry | null {
  return entries.get(keyOf(workspaceId, noteId)) ?? null;
}

/** Server shutdown: store what each room holds (people's editors keep their text either way). */
async function flushAllRooms(): Promise<void> {
  await Promise.all([...entries.values()].map((e) => e.room.flush().catch((error) => { log.error("collab", "a room could not store its text at shutdown", { err: error }); })));
}

function roomOf(workspaceId: string, noteId: string): Room | null {
  return entries.get(keyOf(workspaceId, noteId))?.room ?? null;
}

/** Closing the database (dbClose.ts): nothing hears a save any more, what the rooms hold is stored, then every room closes
 *  (its editors are told and keep their text). */
onBeforePoolEnd("collab-rooms", {
  pending: () => entries.size + reactions.size,
  drain: async () => { stopListeningForBodyCommits(); await reactionsSettled(); await flushAllRooms(); closeAllRooms(); },
});

/** How long a stop signal waits for the rooms to store. */
const STOP_STORE_LIMIT_MS = 5_000;
let stopSignalHooked = false;
/** A stop signal stores what the rooms hold first, then ends the process (their editors keep the text either way). The server has no
 *  shutdown hook of its own, so nothing else ends the pool on this path; hooked once, when the routes are mounted. */
function storeOnStopSignal(): void {
  if (stopSignalHooked) return;
  stopSignalHooked = true;
  process.once("SIGTERM", () => {
    // not for ever: a database that does not answer must not keep the process from stopping (the editors keep their text either way)
    const limit = new Promise<void>((resolve) => { setTimeout(resolve, STOP_STORE_LIMIT_MS).unref?.(); });
    void Promise.race([flushAllRooms(), limit]).finally(() => { closeAllRooms(); process.exit(0); });
  });
}

/** The live-editing rooms of this server: the one face of this file (routes.ts, stream.ts, the module's index and the tests use it). */
export const collabRooms = {
  /** Timings; tests shorten them. */
  timing: collabTiming,
  accessTo,
  join: joinRoom,
  member: memberRoom,
  memberOrRefuse: memberRoomOrRefuse,
  admitStream: admitStreamOrRefuse,
  submit: submitTyping,
  handBack: handBackTyping,
  seal: sealEditor,
  recheck: recheckMembers,
  /** Every reaction the rooms started on an event is over: what a caller that is about to close or move the database waits for. */
  reactionsSettled,
  attach: attachStream,
  dropped: streamDropped,
  leave: leaveRoom,
  leaveAsMember,
  cursor: moveCursor,
  listen: listenForBodyCommits,
  stopListening: stopListeningForBodyCommits,
  closeNotes: closeRoomsOfNotes,
  rereadNote: rereadRoomOfNote,
  closeAll: closeAllRooms,
  flushAll: flushAllRooms,
  storeOnStopSignal,
  entryOf,
  roomOf,
};
