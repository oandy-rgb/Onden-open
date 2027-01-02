// The live-editing room against a real database: who may join and type (edit, view, suggest, removed mid-session), that each
// person's typing is stored under their own name through the ordinary save, and that a save made by another path
// (an AI edit, a ticked task, a device without the room) reaches the room instead of being overwritten by it.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { ChangeSet } from "@codemirror/state";
import type { CollabFrame } from "@onden/contract";
import { bumpMembershipEpoch, pool, q, withTransaction } from "../db.js";
import { modulesContentCommitted } from "../spine/nodeHooks.js";
import { updateNode } from "../services/nodeUpdate.js";
import type { ActorCtx } from "../types.js";
import { StatusError } from "../statusError.js";
import { collabRooms } from "../modules/collab/rooms.js";
import { collabWork } from "../modules/collab/room.js";
import { ROOM_LIMITS } from "../modules/collab/limits.js";

const { accessTo, admitStream, attach: attachStream, closeAll: closeAllRooms, entryOf, member: memberRoom, dropped: streamDropped, listen: listenForBodyCommits, recheck: recheckMembers, roomOf, stopListening: stopListeningForBodyCommits, timing: collabTiming } = collabRooms;
import { persistActor } from "./helpers/persistActor.js";
import { createToken, revokeToken } from "../services/agentTokens.js";
import { trashNode } from "../services/nodeTrash.js";
import { registerModuleEffects } from "../modules/index.js";
import { collabModule } from "../modules/collab/index.js";
import { deleteWorkspaceActors } from "./helpers/setOwner.js";
import { seedQ } from "./helpers/seedQ.js";
import { countBodyEditMisses } from "../services/bodyEdits.js";
import { asSent, ENGINES, FOLLOWS, runsEngine } from "./helpers/engineTyping.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

/** Joins as a page that follows every engine, and types as the page of the room's engine does. */
const joinRoom = (...[actor, workspaceId, noteId, push, how]: Parameters<typeof collabRooms.join>) =>
  collabRooms.join(actor, workspaceId, noteId, push, { follows: FOLLOWS, ...how });
const submitTyping = (...[actor, workspaceId, noteId, client, version, updates, key]: Parameters<typeof collabRooms.submit>) =>
  collabRooms.submit(actor, workspaceId, noteId, client, version, asSent(roomOf(workspaceId, noteId)?.engine, client, version, updates) as typeof updates, key);

describe.skipIf(!isTestDb).each(ENGINES)("live-editing room (DB), engine %s", (kind) => {
  runsEngine(kind);
  let ws = "";
  let owner: ActorCtx, ann: ActorCtx, bo: ActorCtx, reader: ActorCtx, suggester: ActorCtx, stranger: ActorCtx;
  // People the tests take off the note: the file's tests run in any order, so each of these is used by one test only.
  let leaver1: ActorCtx, leaver2: ActorCtx, leaver3: ActorCtx, leaver4: ActorCtx, leaver5: ActorCtx, leaver6: ActorCtx, leaver7: ActorCtx, leaver8: ActorCtx, leaver9: ActorCtx;
  const notes: string[] = [];

  const newNote = async (markdown: string) => {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content','Room note',$2,$3) RETURNING id::text`, [ws, randomUUID(), markdown])).rows[0]!.id;
    notes.push(id);
    return id;
  };
  const insert = (len: number, at: number, text: string) => ({ changes: ChangeSet.of({ from: at, insert: text }, len).toJSON() });
  const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  const authorsOf = async (id: string) => (await q<{ name: string }>(
    `SELECT a.name FROM domain_events e JOIN actors a ON a.id::text = e.actor_id::text
      WHERE e.target_id = $1 AND e.event_type = 'NODE_UPDATED' ORDER BY e.id`, [id])).rows.map((r) => r.name);

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Collab rooms', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(ws, { id: "", name: "owner", role: "admin", type: "human" });
    ann = await persistActor(ws, { id: "", name: "ann", role: "editor", type: "human" });
    bo = await persistActor(ws, { id: "", name: "bo", role: "editor", type: "human" });
    reader = await persistActor(ws, { id: "", name: "reader", role: "viewer", type: "human" });
    suggester = await persistActor(ws, { id: "", name: "suggester", role: "editor", type: "human" });
    await q(`UPDATE space_members SET permission = 'suggest' WHERE actor_id = $1`, [suggester.id]);
    leaver1 = await persistActor(ws, { id: "", name: "leaver1", role: "editor", type: "human" });
    leaver2 = await persistActor(ws, { id: "", name: "leaver2", role: "viewer", type: "human" });
    leaver3 = await persistActor(ws, { id: "", name: "leaver3", role: "editor", type: "human" });
    leaver4 = await persistActor(ws, { id: "", name: "leaver4", role: "viewer", type: "human" });
    leaver5 = await persistActor(ws, { id: "", name: "leaver5", role: "viewer", type: "human" });
    leaver6 = await persistActor(ws, { id: "", name: "leaver6", role: "viewer", type: "human" });
    leaver7 = await persistActor(ws, { id: "", name: "leaver7", role: "viewer", type: "human" });
    leaver8 = await persistActor(ws, { id: "", name: "leaver8", role: "viewer", type: "human" });
    leaver9 = await persistActor(ws, { id: "", name: "leaver9", role: "viewer", type: "human" });
    stranger = await persistActor(ws, { id: "", name: "stranger", role: "editor", type: "human" });
    await q(`DELETE FROM space_members WHERE actor_id = $1 AND space_id IN (SELECT id FROM spaces WHERE workspace_id = $2 AND is_default)`, [stranger.id, ws]);
    collabTiming.flush = { idleFlushMs: 600_000, maxFlushMs: 600_000 };
    // A slow machine lets the periodic check of the members come due between two lines of a test: those that need it ask for it.
    collabTiming.recheckMs = 600_000;
    listenForBodyCommits();
    registerModuleEffects(collabModule); // its trash hook (spine/nodeHooks)
  });
  afterEach(() => { closeAllRooms(); });
  afterAll(async () => {
    stopListeningForBodyCommits();
    if (ws) {
      await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
      await deleteWorkspaceActors(ws);
    }
  });

  it("who may do what: edit, only view, a suggestion-only member only views, a person without the note gets nothing", async () => {
    const id = await newNote("hello");
    expect(await accessTo(ann, ws, id)).toBe("edit");
    expect(await accessTo(reader, ws, id)).toBe("view");
    expect(await accessTo(suggester, ws, id)).toBe("view");
    expect(await accessTo(stranger, ws, id)).toBeNull();
    await expect(joinRoom(stranger, ws, id, () => {}, { admit: null })).rejects.toMatchObject({ status: 404 });
    const joined = await joinRoom(reader, ws, id, () => {}, { admit: null });
    expect(joined.can_edit).toBe(false);
    expect(joined.doc).toBe("hello");
    // A reader's typing is refused, and the note is untouched.
    await expect(submitTyping(reader, ws, id, joined.client_id, joined.version, [insert(5, 5, "!")], undefined)).rejects.toMatchObject({ status: 403 });
    expect(roomOf(ws, id)!.text).toBe("hello");
  });

  it("a client id belongs to the person it was issued to", async () => {
    const id = await newNote("hello");
    const annJoin = await joinRoom(ann, ws, id, () => {}, { admit: null });
    await expect(submitTyping(bo, ws, id, annJoin.client_id, annJoin.version, [insert(5, 5, "!")], undefined)).rejects.toBeInstanceOf(StatusError);
    expect(roomOf(ws, id)!.text).toBe("hello");
  });

  it("each person's typing is stored as their own save of the note, and the note ends with the room's text", async () => {
    const id = await newNote("one two");
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null }), b = await joinRoom(bo, ws, id, () => {}, { admit: null });
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(7, 0, "A: ")], "k1");
    await submitTyping(bo, ws, id, b.client_id, b.version, [insert(7, 7, " (bo)")], "k2");
    await roomOf(ws, id)!.flush();
    expect(await bodyOf(id)).toBe("A: one two (bo)");
    expect(roomOf(ws, id)!.text).toBe("A: one two (bo)");
    expect(await authorsOf(id)).toEqual(["ann", "bo"]);
  });

  it("the room's saves are ordinary saves: one version of the note for each, under each author, and no save that missed its version", async () => {
    const id = await newNote("one two");
    const versions = async () => (await q<{ kind: string }>(
      `SELECT kind FROM note_versions WHERE note_id = $1 AND unit = 'body' ORDER BY version_key`, [id])).rows.map((r) => r.kind);
    const misses = async () => (await q<{ n: string }>(`SELECT version_misses::text AS n FROM sync_clock WHERE workspace_id = $1`, [ws])).rows[0]?.n ?? "0";
    const missesBefore = await misses();
    const before = (await versions()).length;
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null }), b = await joinRoom(bo, ws, id, () => {}, { admit: null });
    // ann, then bo, then ann again: three runs of typing, three saves.
    let v = (await submitTyping(ann, ws, id, a.client_id, a.version, [insert(7, 0, "A ")], undefined)).version;
    v = (await submitTyping(bo, ws, id, b.client_id, v, [insert(9, 9, " B")], undefined)).version;
    await submitTyping(ann, ws, id, a.client_id, v, [insert(11, 11, " A")], undefined);
    await roomOf(ws, id)!.flush();
    expect(await bodyOf(id)).toBe("A one two B A");
    expect(await authorsOf(id)).toEqual(["ann", "bo", "ann"]);
    expect((await versions()).slice(before)).toEqual(["updated", "updated", "updated"]);
    // Storing again with nothing new typed writes nothing and mints nothing.
    await roomOf(ws, id)!.flush();
    expect((await versions()).length).toBe(before + 3);
    expect(await misses()).toBe(missesBefore);
  });

  // The edit log (services/bodyEdits.ts, Eg-walker step 1) is not told that rooms exist: a room's save is a save with a ChangeSet
  // (docs/architecture/realtime-collab.md §15, choice A). Each of its versions gets its row, recorded as typed, based on the room's last save.
  it("the room's saves are in the edit log: a typed, exact edit for each save after the note's first version, based on the save before it, and none missed", async () => {
    const id = await newNote("one two");
    const edits = async () => (await q<{ version_key: string; parent_keys: string[]; source: string; lands: string }>(
      `SELECT e.version_key, e.parent_keys, e.source, e.lands FROM note_body_edits e JOIN note_versions v ON v.note_id = e.note_id AND v.unit = e.unit AND v.version_key = e.version_key
        WHERE e.note_id = $1 ORDER BY v.clock_wall, v.clock_counter`, [id])).rows;
    const missesBefore = await countBodyEditMisses(ws);
    const before = (await edits()).length;
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null }), b = await joinRoom(bo, ws, id, () => {}, { admit: null });
    let v = (await submitTyping(ann, ws, id, a.client_id, a.version, [insert(7, 0, "A ")], undefined)).version;
    v = (await submitTyping(bo, ws, id, b.client_id, v, [insert(9, 9, " B")], undefined)).version;
    await submitTyping(ann, ws, id, a.client_id, v, [insert(11, 11, " A")], undefined);
    await roomOf(ws, id)!.flush();
    expect(await bodyOf(id)).toBe("A one two B A");
    const versions = (await q<{ version_key: string }>(
      `SELECT version_key FROM note_versions WHERE note_id = $1 AND unit = 'body' ORDER BY clock_wall, clock_counter`, [id])).rows.map((r) => r.version_key);
    // This note had no version before the room (the helper seeds it without one), so the room's first save is the note's first version
    // here: a replay starts from its text, and it has no edit by rule (bodyEdits.ts), which the miss count below confirms is not a miss.
    expect(versions.length).toBe(3);
    const made = (await edits()).slice(before);
    expect(made.map((e) => [e.version_key, e.parent_keys, e.source, e.lands])).toEqual([
      [versions[1], [versions[0]], "typed", "exact"],
      [versions[2], [versions[1]], "typed", "exact"],
    ]);
    expect(await countBodyEditMisses(ws)).toBe(missesBefore);
  });

  it("a note moved to the trash ends its room at once, saying why; what was not stored is not written into the trashed note", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    const a = await joinRoom(ann, ws, id, (f) => frames.push(f), { admit: null });
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined);
    await trashNode(owner, ws, id);
    expect(frames.some((f) => f.kind === "closed" && f.reason === "gone")).toBe(true);
    expect(roomOf(ws, id)).toBeNull();
    expect(await bodyOf(id)).toBe("hello");
    // The room cannot be opened again on a note in the trash.
    await expect(joinRoom(ann, ws, id, () => {}, { admit: null })).rejects.toMatchObject({ status: 404 });
  });

  it("a batch sent twice (the answer was lost) is applied once", async () => {
    const id = await newNote("abc");
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    const first = await submitTyping(ann, ws, id, a.client_id, a.version, [insert(3, 3, "d")], "same");
    const again = await submitTyping(ann, ws, id, a.client_id, a.version, [insert(3, 3, "d")], "same");
    expect(again).toEqual(first);
    expect(roomOf(ws, id)!.text).toBe("abcd");
  });

  const leaveDefaultSpace = (who: ActorCtx) => q(
    `DELETE FROM space_members WHERE actor_id = $1 AND space_id IN (SELECT id FROM spaces WHERE workspace_id = $2 AND is_default)`, [who.id, ws]);

  it("a person taken off the note is refused on their next message and leaves the room; what they typed and the room stored stays", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    const b = await joinRoom(leaver1, ws, id, (f) => frames.push(f), { admit: null });
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    await submitTyping(leaver1, ws, id, b.client_id, b.version, [insert(5, 5, "!")], undefined);
    await roomOf(ws, id)!.flush(); // stored while they could still write
    await leaveDefaultSpace(leaver1);
    // Not able to read the note any more: told so (404) before anything about the room.
    await expect(submitTyping(leaver1, ws, id, b.client_id, b.version + 1, [insert(6, 6, "?")], undefined)).rejects.toMatchObject({ status: 404 });
    expect(frames.some((f) => f.kind === "closed" && f.reason === "removed")).toBe(true);
    expect(roomOf(ws, id)!.participants().map((p) => p.name)).toEqual(["ann"]);
    await submitTyping(ann, ws, id, a.client_id, a.version + 1, [insert(6, 0, ">")], undefined);
    await roomOf(ws, id)!.flush();
    expect(await bodyOf(id)).toBe(">hello!");
  });

  it("typing a person made and lost the note before it was stored cannot be stored under their name: the room ends, and every editor keeps the text", async () => {
    const id = await newNote("hello");
    const annFrames: CollabFrame[] = [];
    const b = await joinRoom(leaver3, ws, id, () => {}, { admit: null });
    await joinRoom(ann, ws, id, (f) => annFrames.push(f), { admit: null });
    await submitTyping(leaver3, ws, id, b.client_id, b.version, [insert(5, 5, "!")], undefined);
    await leaveDefaultSpace(leaver3);
    await roomOf(ws, id)!.flush();
    expect(annFrames.some((f) => f.kind === "closed" && f.reason === "save_refused")).toBe(true);
    expect(await bodyOf(id)).toBe("hello"); // nothing was written as anyone else
    expect(await authorsOf(id)).toEqual([]);
  });

  it("a person removed from the note is cut off from what is pushed even if they never type again", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    await joinRoom(leaver2, ws, id, (f) => frames.push(f), { admit: null });
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    await leaveDefaultSpace(leaver2);
    const saved = collabTiming.recheckMs;
    collabTiming.recheckMs = 0;
    try { await recheckMembers(entryOf(ws, id)!, id); } finally { collabTiming.recheckMs = saved; }
    expect(frames.some((f) => f.kind === "closed" && f.reason === "removed")).toBe(true);
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined);
    expect(frames.filter((f) => f.kind === "updates")).toEqual([]);
  });

  // One actor with two tokens in one room: a revoked token is judged on its own, whichever of the two the check meets first.
  it.each([["the revoked token joined first", true], ["the revoked token joined second", false]])("two tokens of one actor: revoking one closes only its stream (%s)", async (_label, revokedFirst) => {
    const id = await newNote("hello");
    const actor = await persistActor(ws, { id: "", name: "two tokens", role: "editor", type: "agent" });
    const [revoked, kept] = [await createToken(actor.id, { allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null }), await createToken(actor.id, { allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })];
    const as = (token: { id: string }): ActorCtx => ({ ...actor, tokenScope: { tokenId: token.id } } as ActorCtx);
    const revokedFrames: CollabFrame[] = [], keptFrames: CollabFrame[] = [];
    const joins = [() => joinRoom(as(revoked), ws, id, (f) => revokedFrames.push(f), { admit: null }), () => joinRoom(as(kept), ws, id, (f) => keptFrames.push(f), { admit: null })];
    for (const join of revokedFirst ? joins : [...joins].reverse()) await join();
    await revokeToken(actor.id, revoked.id);
    const saved = collabTiming.recheckMs;
    collabTiming.recheckMs = 0;
    try { await recheckMembers(entryOf(ws, id)!, id); } finally { collabTiming.recheckMs = saved; }
    expect(revokedFrames.some((f) => f.kind === "closed" && f.reason === "removed")).toBe(true);
    expect(keptFrames.some((f) => f.kind === "closed")).toBe(false);
  });

  it("a text taken from another node is read with the actor's valid token when the other one is revoked", async () => {
    const id = await newNote("hello");
    const actor = await persistActor(ws, { id: "", name: "two tokens, one gone", role: "editor", type: "agent" });
    const [revoked, kept] = [await createToken(actor.id, { allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null }), await createToken(actor.id, { allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })];
    const frames: CollabFrame[] = [];
    await joinRoom({ ...actor, tokenScope: { tokenId: revoked.id } } as ActorCtx, ws, id, () => {}, { admit: null });
    await joinRoom({ ...actor, tokenScope: { tokenId: kept.id } } as ActorCtx, ws, id, (f) => frames.push(f), { admit: null });
    await recheckMembers(entryOf(ws, id)!, id); // looked at just now: the next look is not due, so the revoked member is still listed
    await revokeToken(actor.id, revoked.id);
    await seedQ(`UPDATE content_nodes SET markdown = 'from another node' WHERE id = $1`, [id]);
    collabRooms.rereadNote(ws, id);
    await collabRooms.reactionsSettled();
    expect(roomOf(ws, id)!.text).toBe("from another node");
  });

  it("a permission change is acted on when it commits, not at the next periodic check: the person removed gets no more text", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    await joinRoom(leaver5, ws, id, (f) => frames.push(f), { admit: null });
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined); // the periodic check ran just now
    await leaveDefaultSpace(leaver5);
    await bumpMembershipEpoch(ws); // what every permission change does
    await expect.poll(() => frames.some((f) => f.kind === "closed" && f.reason === "removed"), { timeout: 2_000 }).toBe(true);
    const before = frames.filter((f) => f.kind === "updates").length;
    await submitTyping(ann, ws, id, a.client_id, a.version + 1, [insert(6, 6, "?")], undefined);
    expect(frames.filter((f) => f.kind === "updates").length).toBe(before);
  });

  it("a person removed while their stream was down is refused when it reopens, before the room replays what was typed since", async () => {
    const id = await newNote("hello");
    const w = await joinRoom(leaver4, ws, id, () => {}, { admit: null });
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    // Ann's first typing runs the room's periodic check while leaver4 may still read; the next one falls inside its interval.
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined);
    await leaveDefaultSpace(leaver4);
    await submitTyping(ann, ws, id, a.client_id, a.version + 1, [insert(6, 6, " secret")], undefined);
    // (the row was deleted under the room, which no write of the product does: one that takes a person off a note moves the membership epoch, next test)
    expect(roomOf(ws, id)!.participants().map((p) => p.name).sort()).toEqual(["ann", "leaver4"]); // not yet noticed
    // A reconnect within the grace period, with Last-Event-ID = the version they last saw: no replay, out of the room.
    await expect(admitStream(leaver4, ws, id, w.client_id)).rejects.toMatchObject({ status: 404 });
    expect(roomOf(ws, id)!.participants().map((p) => p.name)).toEqual(["ann"]);
    // Someone still allowed reopens as before.
    await expect(admitStream(ann, ws, id, a.client_id)).resolves.toMatchObject({ canEdit: true });
  });

  it("text typed right after a permission change committed is not pushed to the person it took off the note (no wait for a tick or the periodic check)", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    const w = await joinRoom(leaver6, ws, id, () => {}, { admit: null });
    attachStream(memberRoom(leaver6, ws, id, w.client_id), w.client_id, 0, (f) => { frames.push(f); });
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined); // the periodic check ran just now
    const before = frames.filter((f) => f.kind === "updates").length;
    // the permission change, as a write of the product commits it: the row and the epoch in one transaction
    await withTransaction(async () => { await leaveDefaultSpace(leaver6); await bumpMembershipEpoch(ws); });
    // the very next typing, in the same turn the change returned
    await submitTyping(ann, ws, id, a.client_id, a.version + 1, [insert(6, 6, " secret")], undefined);
    expect(frames.filter((f) => f.kind === "updates").length).toBe(before);
    expect(JSON.stringify(frames)).not.toContain("secret");
    expect(frames.some((f) => f.kind === "closed" && f.reason === "removed")).toBe(true);
    expect(roomOf(ws, id)!.participants().map((p) => p.name)).toEqual(["ann"]);
  });

  it("two people typing at the same moment right after a permission change: neither's text is pushed to the person it took off the note", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    const w = await joinRoom(leaver7, ws, id, () => {}, { admit: null });
    attachStream(memberRoom(leaver7, ws, id, w.client_id), w.client_id, 0, (f) => { frames.push(f); });
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    const b = await joinRoom(bo, ws, id, () => {}, { admit: null });
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined); // the periodic check ran just now
    await withTransaction(async () => { await leaveDefaultSpace(leaver7); await bumpMembershipEpoch(ws); });
    // both at once: the second request arrives while the first one's check of the members is still reading the database
    await Promise.all([
      submitTyping(ann, ws, id, a.client_id, a.version + 1, [insert(6, 6, " AAA")], undefined),
      submitTyping(bo, ws, id, b.client_id, b.version + 1, [insert(6, 0, "BBB ")], undefined),
    ]);
    expect(roomOf(ws, id)!.text).toContain("AAA");
    expect(roomOf(ws, id)!.text).toContain("BBB");
    expect(JSON.stringify(frames)).not.toContain("AAA");
    expect(JSON.stringify(frames)).not.toContain("BBB");
    expect(frames.some((f) => f.kind === "closed" && f.reason === "removed")).toBe(true);
  });

  it("a save made by another path right after a permission change is not pushed to the person the change took off the note", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    const w = await joinRoom(leaver8, ws, id, () => {}, { admit: null });
    attachStream(memberRoom(leaver8, ws, id, w.client_id), w.client_id, 0, (f) => { frames.push(f); });
    const annFrames: CollabFrame[] = [];
    const a = await joinRoom(ann, ws, id, (f) => annFrames.push(f), { admit: null });
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined); // the periodic check ran just now
    await roomOf(ws, id)!.flush();
    await withTransaction(async () => { await leaveDefaultSpace(leaver8); await bumpMembershipEpoch(ws); });
    // nobody types: the next text comes from a save outside the room (an AI edit, a ticked task, a device without the room)
    await updateNode(ws, id, { markdown: "hello! outside-secret" }, { actor: owner });
    await collabRooms.reactionsSettled();
    expect(roomOf(ws, id)!.text).toBe("hello! outside-secret");
    expect(JSON.stringify(annFrames)).toContain("outside-secret"); // the people still on the note get it
    expect(JSON.stringify(frames)).not.toContain("outside-secret");
    expect(frames.some((f) => f.kind === "closed" && f.reason === "removed")).toBe(true);
    expect(roomOf(ws, id)!.participants().map((p) => p.name)).toEqual(["ann"]);
  });

  it("a text taken from another node right after a permission change is not pushed to the person the change took off the note", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    const w = await joinRoom(leaver9, ws, id, () => {}, { admit: null });
    attachStream(memberRoom(leaver9, ws, id, w.client_id), w.client_id, 0, (f) => { frames.push(f); });
    const annFrames: CollabFrame[] = [];
    const a = await joinRoom(ann, ws, id, (f) => annFrames.push(f), { admit: null });
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined);
    await roomOf(ws, id)!.flush();
    // one bundle takes the person off the note and changes the note's text (the row, the epoch, then the content hooks, in one transaction)
    await withTransaction(async () => {
      await leaveDefaultSpace(leaver9);
      await bumpMembershipEpoch(ws);
      await q(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, "hello! received-secret"]);
      await modulesContentCommitted({ workspaceId: ws, nodeId: id, text: "Room note", markdown: "hello! received-secret", actor: stranger }, { received: true });
    });
    await collabRooms.reactionsSettled();
    expect(roomOf(ws, id)!.text).toBe("hello! received-secret");
    expect(JSON.stringify(annFrames)).toContain("received-secret");
    expect(JSON.stringify(frames)).not.toContain("received-secret");
    expect(frames.some((f) => f.kind === "closed" && f.reason === "removed")).toBe(true);
  });

  it("a database fault while the members are checked puts nobody out of the room: the check fails, and the next one runs", async () => {
    const id = await newNote("hello");
    const frames: CollabFrame[] = [];
    await joinRoom(reader, ws, id, (f) => frames.push(f), { admit: null });
    const a = await joinRoom(ann, ws, id, (f) => frames.push(f), { admit: null });
    const entry = entryOf(ws, id)!;
    entry.recheckedAt = 0; // the periodic check is due
    // the epoch is read, then the first read for a member fails as a lost connection does
    const real = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    let calls = 0;
    const spy = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => (++calls === 2 ? Promise.reject(new Error("connection terminated")) : real(...args))) as never);
    try {
      await expect(recheckMembers(entry, id)).rejects.toThrow("connection terminated");
    } finally { spy.mockRestore(); }
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(roomOf(ws, id)!.participants().map((p) => p.name).sort()).toEqual(["ann", "reader"]);
    expect(frames.some((f) => f.kind === "closed")).toBe(false);
    // the check was not counted as done: the next push runs it, and typing goes on
    await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "!")], undefined);
    expect(roomOf(ws, id)!.text).toBe("hello!");
    expect(roomOf(ws, id)!.participants().map((p) => p.name).sort()).toEqual(["ann", "reader"]);
  });

  it("typing that arrives together is counted one batch after another: once the person's share of the server's time is spent the rest is refused, placed nowhere", async () => {
    const id = await newNote("hello");
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    // Twenty batches arrive together. Charge the actor after the first accepted batch to model the
    // per-person share being spent. The rest must be refused without relying on machine speed.
    let placed = 0;
    const room = roomOf(ws, id)!;
    const submit = room.submit.bind(room);
    room.submit = ((...args: Parameters<typeof submit>) => {
      const result = submit(...args);
      if (result.ok && ++placed === 1) collabWork.charge(ann.id, ROOM_LIMITS.workMsPerSecond);
      return result;
    }) as typeof room.submit;
    const sent = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, "x")], undefined)));
    const accepted = sent.filter((r) => r.status === "fulfilled").length;
    const refused = sent.filter((r) => r.status === "rejected" && (r.reason as StatusError).message === "collab_behind").length;
    expect(accepted).toBe(1);
    expect(refused).toBe(19);
    expect(roomOf(ws, id)!.text).toBe("hellox");
    // and they cannot join another room meanwhile
    const other = await newNote("other");
    await expect(joinRoom(ann, ws, other, () => {}, { admit: null })).rejects.toMatchObject({ status: 409 });
    // someone else is not held back
    const b = await joinRoom(bo, ws, id, () => {}, { admit: null });
    await submitTyping(bo, ws, id, b.client_id, b.version, [insert(6, 0, ">")], undefined);
    expect(roomOf(ws, id)!.text).toBe(">hellox");
  });

  it("a person may join only so many times in ten seconds (each join hands over the whole text); others still join", async () => {
    const id = await newNote("hello");
    const leave = collabRooms.leave;
    for (let n = 0; n < ROOM_LIMITS.joinsPerTenSeconds; n++) {
      const j = await joinRoom(ann, ws, id, () => {}, { admit: null });
      leave(ws, id, j.client_id);
    }
    await expect(joinRoom(ann, ws, id, () => {}, { admit: null })).rejects.toMatchObject({ status: 409 });
    expect((await joinRoom(bo, ws, id, () => {}, { admit: null })).doc).toBe("hello");
  });

  it("a member sending more typing than a member may in a second is refused before the note's permissions are read for them", async () => {
    const id = await newNote("hello");
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    const sent = await Promise.allSettled(Array.from({ length: 60 }, () => submitTyping(ann, ws, id, a.client_id, 999, [insert(5, 5, "!")], undefined)));
    const behind = sent.filter((r) => r.status === "rejected" && (r.reason as StatusError).message === "collab_behind").length;
    expect(behind).toBe(60); // (a version the room has not reached is refused the same way; none was placed)
    expect(roomOf(ws, id)!.text).toBe("hello");
  });

  it("replays the durable version even when the last event id already covers every edit", async () => {
    const id = await newNote("hello");
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    await submitTyping(ann, ws, id, a.client_id, 0, [insert(5, 5, "!")], undefined);
    await roomOf(ws, id)!.flush();
    const frames: CollabFrame[] = [];
    attachStream(await admitStream(ann, ws, id, a.client_id), a.client_id, 1, frame => frames.push(frame));
    expect(frames).toContainEqual({ kind: "saved", version: 1 });
    expect(frames.some(frame => frame.kind === "updates")).toBe(false);
  });

  it("charges replay to the reconnecting person and checks again after admission", async () => {
    const id = await newNote("hello");
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    const b = await joinRoom(bo, ws, id, () => {}, { admit: null });
    await submitTyping(ann, ws, id, a.client_id, 0, [insert(5, 5, "!")], undefined);
    const held = await admitStream(bo, ws, id, b.client_id);
    collabWork.clear();
    const received: CollabFrame[] = [];
    const opened = attachStream(held, b.client_id, 0, frame => received.push(frame));
    expect(opened.state).toBe("ok");
    expect(received[0]).toMatchObject({ kind: "updates", from: 0 });
    expect(collabWork.spentBy(bo.id)).toBeGreaterThan(0);
    expect(collabWork.spentBy(ann.id)).toBe(0);
    collabWork.charge(bo.id, ROOM_LIMITS.workMsPerSecond);
    const unexpected = vi.fn();
    expect(attachStream(held, b.client_id, 0, unexpected).state).toBe("behind");
    expect(unexpected).not.toHaveBeenCalled();
    await expect(admitStream(bo, ws, id, b.client_id)).rejects.toMatchObject({ status: 409 });
    expect(held.room.detach(b.client_id, opened.live)).toBe(true);
  });

  it("counts stream opens across editors without using up another person's share", async () => {
    const id = await newNote("hello");
    const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
    const other = await joinRoom(ann, ws, id, () => {}, { admit: null });
    const b = await joinRoom(bo, ws, id, () => {}, { admit: null });
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      for (let i = 0; i < ROOM_LIMITS.streamsPerTenSeconds; i++) await admitStream(ann, ws, id, a.client_id);
      await expect(admitStream(ann, ws, id, other.client_id)).rejects.toMatchObject({ status: 409 });
      await expect(admitStream(bo, ws, id, b.client_id)).resolves.toMatchObject({ canEdit: true });
      now.mockReturnValue(Date.now() + 10_001);
      await expect(admitStream(ann, ws, id, other.client_id)).resolves.toMatchObject({ canEdit: true });
    } finally { now.mockRestore(); }
  });

  it("a stream that closes late, after the editor reconnected, does not silence the new stream or get the person removed", async () => {
    const id = await newNote("hello");
    const saved = collabTiming.reconnectGraceMs;
    collabTiming.reconnectGraceMs = 60;
    try {
      const joined = await joinRoom(ann, ws, id, () => {}, { admit: null });
      const other = await joinRoom(bo, ws, id, () => {}, { admit: null });
      attachStream(memberRoom(bo, ws, id, other.client_id), other.client_id, 0, () => {}); // bo has a stream
      const held = memberRoom(ann, ws, id, joined.client_id);
      const oldFrames: CollabFrame[] = [], newFrames: CollabFrame[] = [];
      const old = attachStream(held, joined.client_id, 0, (f) => { oldFrames.push(f); });
      const fresh = attachStream(held, joined.client_id, 0, (f) => { newFrames.push(f); }); // the phone reconnected
      streamDropped(ws, id, joined.client_id, old.live); // the old connection is noticed dead only now
      await new Promise((r) => setTimeout(r, 150));
      expect(roomOf(ws, id)!.participants().map((p) => p.name).sort()).toEqual(["ann", "bo"]); // still here
      await submitTyping(bo, ws, id, other.client_id, other.version, [insert(5, 5, "!")], undefined);
      expect(newFrames.some((f) => f.kind === "updates")).toBe(true); // the new stream still gets text
      streamDropped(ws, id, joined.client_id, fresh.live); // the current one dropping does start the clock
      await new Promise((r) => setTimeout(r, 150));
      expect(roomOf(ws, id)!.participants().map((p) => p.name)).toEqual(["bo"]);
    } finally { collabTiming.reconnectGraceMs = saved; }
  });

  it("a person who joins and never opens a stream is out after the grace period", async () => {
    const id = await newNote("hello");
    const saved = collabTiming.reconnectGraceMs;
    collabTiming.reconnectGraceMs = 60;
    try {
      await joinRoom(ann, ws, id, () => {}, { admit: null });
      expect(roomOf(ws, id)!.size).toBe(1);
      await new Promise((r) => setTimeout(r, 150));
      expect(roomOf(ws, id)!.size).toBe(0);
    } finally { collabTiming.reconnectGraceMs = saved; }
  });

  describe("a save made by another path while the room is open", () => {
    it("reaches the people in the room, and the room's next store builds on it instead of overwriting it", async () => {
      const id = await newNote("- [ ] buy milk\n\nnotes");
      const frames: CollabFrame[] = [];
      const a = await joinRoom(ann, ws, id, (f) => frames.push(f), { admit: null });
      await submitTyping(ann, ws, id, a.client_id, a.version, [insert(21, 21, " and more")], undefined);
      // The task is ticked from another path (the AI, the tasks module, a device without the room).
      await updateNode(ws, id, { markdown: "- [x] buy milk\n\nnotes" }, { actor: owner });
      await new Promise((r) => setTimeout(r, 50)); // the notice runs after the commit
      expect(roomOf(ws, id)!.text).toBe("- [x] buy milk\n\nnotes and more");
      expect(frames.some((f) => f.kind === "updates" && f.updates.some((u) => u.client_id === "external"))).toBe(true);
      await roomOf(ws, id)!.flush();
      expect(await bodyOf(id)).toBe("- [x] buy milk\n\nnotes and more");
      // History reads: the owner's tick, then ann's words, in that order, each under its own name.
      expect(await authorsOf(id)).toEqual(["owner", "ann"]);
    });

    it("a text taken from another node (no save of this server announces it) reaches the room once it commits, and what was typed stays", async () => {
      const id = await newNote("line one\n\nline two");
      const frames: CollabFrame[] = [];
      const a = await joinRoom(ann, ws, id, (f) => frames.push(f), { admit: null });
      await submitTyping(ann, ws, id, a.client_id, a.version, [insert(18, 18, " typed")], undefined);
      // what the taking of a change bundle does for a note whose text changed (services/receivedDerivation.ts): the row, then the content hooks of
      // the modules that hear received changes, in one transaction; no applyBodyChange, so services/bodyCommitted.ts says nothing
      await withTransaction(async () => {
        await q(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, "line one, received\n\nline two"]);
        // the hooks' actor there is the workspace's owner, who may not be in the note's space: `stranger` stands for one who cannot read the note
        await modulesContentCommitted({ workspaceId: ws, nodeId: id, text: "Room note", markdown: "line one, received\n\nline two", actor: stranger }, { received: true });
      });
      await collabRooms.reactionsSettled();
      expect(roomOf(ws, id)?.isClosed).toBe(false); // read as a person in the room, not as the one who took the bundle
      expect(frames.some((f) => f.kind === "closed")).toBe(false);
      expect(roomOf(ws, id)!.text).toBe("line one, received\n\nline two typed");
      expect(frames.some((f) => f.kind === "updates" && f.updates.some((u) => u.client_id === "external"))).toBe(true);
      await roomOf(ws, id)!.flush();
      expect(await bodyOf(id)).toBe("line one, received\n\nline two typed");
    });

    it("a save from a device that is not in the room, made after the room stored, is also taken", async () => {
      const id = await newNote("alpha");
      const a = await joinRoom(ann, ws, id, () => {}, { admit: null });
      await submitTyping(ann, ws, id, a.client_id, a.version, [insert(5, 5, " beta")], undefined);
      await roomOf(ws, id)!.flush();
      await updateNode(ws, id, { markdown: "alpha beta gamma" }, { actor: owner });
      await new Promise((r) => setTimeout(r, 50));
      expect(roomOf(ws, id)!.text).toBe("alpha beta gamma");
      await submitTyping(ann, ws, id, a.client_id, a.version + 2, [insert(16, 0, "> ")], undefined).catch(() => {});
      await roomOf(ws, id)!.flush();
      expect(await bodyOf(id)).toBe(roomOf(ws, id)!.text);
    });
  });
});
