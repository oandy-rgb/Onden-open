// The registry of live-editing rooms (rooms.ts) seen from the people who ask it: who gets in and who is put out, what a request is
// answered, how long a room and an editor are kept, and how the room's saves are made. The database, the permission policy and the
// note store are stand-ins, so this runs without a database and can make each of them wait or fail; collabRooms.integration.test.ts,
// collabRoutes and collabPeerDoor hold the same rules against the real ones.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet } from "@codemirror/state";
import type { CollabFrame } from "@onden/contract";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { withTxHookScope } from "../../spine/txHooks.js";
import { StatusError } from "../../statusError.js";
import { currentDeviceId } from "../../requestContext.js";
import { announceBodyCommitted } from "../../services/bodyCommitted.js";
import { announceDeviceRevoked } from "../../services/deviceRevoked.js";
import { notifyMembershipChanged } from "../../services/realtime.js";
import { collabRooms, type Caller } from "./rooms.js";
import { collabWork } from "./room.js";
import { ROOM_LIMITS } from "./limits.js";
import { editOf, FOLLOWS } from "../../test/helpers/engineTyping.js";

/** What the stand-ins answer from. */
const world = vi.hoisted(() => ({
  access: new Map<string, "edit" | "view" | "suggest" | "agent">(), // per actor (or "actor/token"); absent: cannot read
  gone: new Set<string>(),
  notes: new Map<string, { markdown: string; tag?: boolean; readers?: Set<string> }>(),
  head: 100,
  epoch: "1",
  revokedDevices: new Set<string>(),
  dbDown: false,
  authorityDown: false,
  merged: null as string | null,
  saves: [] as { actor: string; note: string; markdown: string; base: string; changes: unknown; bodyDevice: string; device: string | undefined }[],
  saveError: null as Error | null,
  beforeRead: null as null | (() => Promise<void> | void),
  logs: [] as string[],
  looks: [] as string[],
  events: [] as string[],
}));

vi.mock("../../logger.js", () => ({ log: { warn: (_s: string, m: string) => world.logs.push(`warn ${m}`), error: (_s: string, m: string) => world.logs.push(`error ${m}`), info: () => {} } }));
vi.mock("../../db.js", () => ({ membershipEpochOf: async () => world.epoch }));
vi.mock("../../spine/currentActor.js", () => ({
  credentialKey: (actorId: string, tokenId?: string) => `${actorId}/${tokenId ?? ""}`,
  resolveCurrentActor: async (identity: { id: string; tokenScope?: { tokenId: string } }) => {
    if (world.dbDown) throw new Error("database away");
    if (world.gone.has(identity.id)) throw Object.assign(new Error("no such actor"), { name: "UnauthorizedError" });
    return { ...identity, name: identity.id };
  },
}));
const keyOfActor = (a: { id: string; tokenScope?: { tokenId: string } }) => (a.tokenScope ? `${a.id}/${a.tokenScope.tokenId}` : a.id);
vi.mock("../../services/readPolicy.js", () => ({
  canReadNode: async (actor: { id: string }, noteId: string) => {
    world.looks.push(keyOfActor(actor));
    await world.beforeRead?.();
    const readers = world.notes.get(noteId)?.readers;
    return world.access.has(keyOfActor(actor)) && (!readers || readers.has(actor.id));
  },
}));
vi.mock("../../spine/authority.js", () => {
  class AuthorityError extends Error {}
  return {
    AuthorityError,
    isPerson: (a: { id: string }) => world.access.get(keyOfActor(a)) !== "agent",
    assertAuthority: async (a: { id: string }, asked: { kind: string; nodeId: string; op: string }) => {
      if (world.authorityDown) throw new Error("database away");
      if (asked?.kind !== "node" || asked.op !== "write_node" || typeof asked.nodeId !== "string") throw new Error("asked for the wrong permission");
      const access = world.access.get(keyOfActor(a));
      if (access === "view" || access === "suggest") throw new AuthorityError("read only");
    },
  };
});
vi.mock("../../services/sync/index.js", () => ({ workspaceHead: async () => { world.events.push("head"); return String(world.head); } }));
vi.mock("../../services/nodeReads.js", () => ({
  getLiveNodeRow: async (actor: { id: string }, _ws: string, id: string) => {
    world.events.push("row");
    const note = world.notes.get(id);
    return note && world.access.has(keyOfActor(actor)) && (!note.readers || note.readers.has(actor.id)) ? { markdown: note.markdown, node_type: note.tag ? "class_tag" : "content" } : null;
  },
}));
vi.mock("../../services/peerCollabGate.js", () => ({
  // only for a device, and never the full check: that one spends the turn code the join itself spends
  assertDeviceMayCoedit: async ({ peerNode }: { peerNode: string }, { full }: { full: boolean }) => {
    if (!peerNode || full !== false) throw new Error("not the check for a device already known");
    if (world.revokedDevices.has(peerNode)) throw new StatusError(403, "device_removed");
  },
}));
vi.mock("../../services/nodeUpdate.js", () => ({
  updateNode: async (_ws: string, note: string, patch: { markdown: string }, ctx: { actor: { id: string }; baseMarkdown: string; bodyChange: { changes: unknown; device: string } }) => {
    if (world.saveError) throw world.saveError;
    world.saves.push({ actor: ctx.actor.id, note, markdown: patch.markdown, base: ctx.baseMarkdown, changes: ctx.bodyChange.changes, bodyDevice: ctx.bodyChange.device, device: currentDeviceId() });
    const stored = world.merged ?? patch.markdown;
    world.notes.get(note)!.markdown = stored;
    return { node: { markdown: stored }, eventId: String(++world.head) };
  },
}));

const WS = "w1";
const ann: Caller = { id: "ann", name: "Ann", role: "editor", type: "human" };
const bo: Caller = { id: "bo", name: "Bo", role: "editor", type: "human" };
const who = (id: string, extra: Partial<Caller> = {}): Caller => ({ id, name: id, role: "editor", type: "human", ...extra });
const DEFAULTS = { ...collabRooms.timing };
/** How a page that follows the room's engine joins. */
const HOW = { follows: FOLLOWS, admit: null };
let started = 1_000_000;

beforeEach(() => {
  // every test starts later than the last, so nothing counted by the second or the ten seconds carries over
  started += 100_000;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: started });
  collabWork.clear();
  world.access = new Map([["ann", "edit"], ["bo", "edit"], ["vi", "view"], ["sue", "suggest"], ["bot", "agent"]]);
  world.notes = new Map([["n", { markdown: "hello" }], ["m", { markdown: "other" }]]);
  world.gone.clear(); world.revokedDevices.clear();
  world.dbDown = false; world.authorityDown = false; world.merged = null; world.saveError = null; world.beforeRead = null; world.epoch = "1"; world.head = 100;
  world.saves.length = world.logs.length = world.looks.length = world.events.length = 0;
  collabRooms.timing.flush = { idleFlushMs: 600_000, maxFlushMs: 600_000 };
});
afterEach(async () => {
  collabRooms.stopListening();
  collabRooms.closeAll();
  await collabRooms.reactionsSettled();
  Object.assign(collabRooms.timing, DEFAULTS);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const sink = () => {
  const frames: CollabFrame[] = [];
  return { frames, push: (f: CollabFrame) => { frames.push(f); }, of: <K extends CollabFrame["kind"]>(kind: K) => frames.filter((f): f is Extract<CollabFrame, { kind: K }> => f.kind === kind) };
};
/** Joins the note's room and keeps the stream open (no leave timer left running). */
async function enter(actor: Caller, note = "n", options: Parameters<typeof collabRooms.join>[4] = HOW) {
  const s = sink();
  const joined = await collabRooms.join(actor, WS, note, s.push, options);
  const held = collabRooms.member(actor, WS, note, joined.client_id);
  collabRooms.attach(held, joined.client_id, null, s.push);
  s.frames.length = 0;
  return { ...joined, ...s, actor, note };
}
const room = (note = "n") => collabRooms.roomOf(WS, note)!;
type In = Awaited<ReturnType<typeof enter>>;
/** What the editor `clientId` sends to put `text` at `at` of the room's text. */
const batch = (clientId: string, at: number, text: string, note = "n") => [{ changes: editOf(room(note).engine, clientId, ChangeSet.of({ from: at, insert: text }, room(note).text.length)) }];
const type = (m: In, at: number, text: string, key?: string) => collabRooms.submit(m.actor, WS, m.note, m.client_id, room(m.note).engine.version, batch(m.client_id, at, text, m.note), key);
const refusal = (status: number, message: string) => expect.objectContaining({ status, message });
/** Makes `actor` over their share of the server's time for this second. */
const spend = (actor = "ann") => collabWork.charge(actor, ROOM_LIMITS.workMsPerSecond);

describe("who may be in a note's room", () => {
  it("joining says what the person may do and hands over the text", async () => {
    const a = await enter(ann);
    expect(a).toMatchObject({ doc: "hello", version: 0, can_edit: true, participants: [{ name: "Ann", can_edit: true }] });
    expect(a).toMatchObject({ engine: "eg-walker", history: { base: "hello", edits: [] } });
    for (const id of ["vi", "sue", "bot"]) expect((await enter(who(id))).can_edit, id).toBe(false);
  });

  it("a person who cannot read the note, a note that is not there, and a tag are all 404", async () => {
    world.notes.set("t", { markdown: "about", tag: true });
    await expect(enter(who("stranger"))).rejects.toEqual(refusal(404, "note not found"));
    await expect(enter(ann, "nowhere")).rejects.toEqual(refusal(404, "note not found"));
    await expect(enter(ann, "t")).rejects.toEqual(refusal(404, "note not found"));
    expect(collabRooms.roomOf(WS, "t")).toBeNull();
    // also when the note already has its room, whose text nothing else would be asked for
    await enter(ann);
    await expect(enter(who("stranger"))).rejects.toEqual(refusal(404, "note not found"));
    expect(room().size).toBe(1);
  });

  it("a fault while asking is a fault, not a refusal", async () => {
    world.dbDown = true;
    await expect(enter(ann)).rejects.toThrow("database away");
    world.dbDown = false;
    world.authorityDown = true;
    await expect(enter(ann)).rejects.toThrow("database away"); // not "may only watch"
  });

  it("the event head is read before the note, so the text holds every save up to it", async () => {
    await enter(ann);
    expect(world.events).toEqual(["head", "row"]);
  });

  it("people who join together, and after, are in one room", async () => {
    const [a, b] = await Promise.all([collabRooms.join(ann, WS, "n", () => {}, HOW), collabRooms.join(bo, WS, "n", () => {}, HOW)]);
    expect(room().size).toBe(2);
    expect([a.client_id, b.client_id]).toEqual(room().memberIds());
    await enter(who("vi"));
    expect(room().size).toBe(3);
  });

  it("a person has so many editors over all notes, closed rooms not counted", async () => {
    const notes = Array.from({ length: 7 }, (_, i) => `k${i}`);
    for (const n of notes) world.notes.set(n, { markdown: "" });
    collabRooms.timing.reconnectGraceMs = 1_000_000; // these editors open no stream and must not be put out meanwhile
    for (let i = 0; i < ROOM_LIMITS.editorsPerPerson; i++) {
      if (i % 15 === 14) await tick(10_000);
      await collabRooms.join(ann, WS, notes[Math.floor(i / 5)]!, () => {}, HOW);
    }
    await expect(collabRooms.join(ann, WS, notes[6]!, () => {}, HOW)).rejects.toEqual(refusal(409, "room_full"));
    await expect(collabRooms.join(bo, WS, notes[6]!, () => {}, HOW)).resolves.toBeDefined();
    room(notes[0]).close("gone");
    await expect(collabRooms.join(ann, WS, notes[6]!, () => {}, HOW)).resolves.toBeDefined();
  });

  it("a server keeps so many rooms: one more note is refused, a note that has its room is not", async () => {
    for (let i = 0; i < ROOM_LIMITS.rooms; i++) {
      world.notes.set(`r${i}`, { markdown: "" });
      world.access.set(`p${i}`, "edit");
      await collabRooms.join(who(`p${i}`), WS, `r${i}`, () => {}, HOW);
    }
    await expect(collabRooms.join(ann, WS, "n", () => {}, HOW)).rejects.toEqual(refusal(409, "room_full"));
    await expect(collabRooms.join(ann, WS, "r0", () => {}, HOW)).resolves.toBeDefined();
  });

  it("rooms still being opened count towards how many a server keeps", async () => {
    for (let i = 0; i <= ROOM_LIMITS.rooms; i++) { world.notes.set(`r${i}`, { markdown: "" }); world.access.set(`p${i}`, "edit"); }
    const all = await Promise.allSettled(Array.from({ length: ROOM_LIMITS.rooms + 1 }, (_, i) => collabRooms.join(who(`p${i}`), WS, `r${i}`, () => {}, HOW)));
    expect(all.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason)).toEqual([refusal(409, "room_full")]);
  });

  it("a note with no text yet opens empty", async () => {
    world.notes.set("blank", { markdown: null as unknown as string });
    expect((await enter(ann, "blank")).doc).toBe("");
  });

  it("a room with no seat left answers that it is full", async () => {
    for (let i = 0; i < ROOM_LIMITS.members; i++) { world.access.set(`p${i}`, "edit"); await collabRooms.join(who(`p${i}`), WS, "n", () => {}, HOW); }
    await expect(collabRooms.join(ann, WS, "n", () => {}, HOW)).rejects.toEqual(refusal(409, "room_full"));
  });

  it("joining is counted by the ten seconds", async () => {
    for (let i = 0; i < ROOM_LIMITS.joinsPerTenSeconds; i++) {
      const j = await collabRooms.join(ann, WS, "n", () => {}, HOW);
      collabRooms.leave(WS, "n", j.client_id);
    }
    await tick(9_999);
    await expect(collabRooms.join(ann, WS, "n", () => {}, HOW)).rejects.toEqual(refusal(409, "room_full"));
    await tick(1);
    await expect(collabRooms.join(ann, WS, "n", () => {}, HOW)).resolves.toBeDefined();
  });

  it("someone whose share of the second is spent does not get in, also when it ran out while the note was being read", async () => {
    spend();
    await expect(enter(ann)).rejects.toEqual(refusal(409, "room_full"));
    collabWork.clear();
    world.beforeRead = () => spend();
    await expect(enter(ann)).rejects.toEqual(refusal(409, "room_full"));
    expect(world.events).toEqual(["head", "row"]);
    expect(room().size).toBe(0);
  });

  it("a room that ends while someone is joining it answers that it has closed", async () => {
    await enter(bo);
    const ending = room();
    vi.spyOn(ending, "join").mockImplementationOnce((...args) => { ending.close("gone"); return ending.join(...args); });
    await expect(enter(ann)).rejects.toEqual(refusal(409, "room_closed"));
  });

  it("a room lets in only pages that say they follow its engine", async () => {
    await expect(enter(ann, "n", { admit: null })).rejects.toEqual(refusal(409, "collab_engine"));
    await expect(enter(ann, "n", { follows: ["ot"], admit: null })).rejects.toEqual(refusal(409, "collab_engine"));
    const a = await enter(ann);
    expect(a).toMatchObject({ engine: "eg-walker", history: { base: "hello", edits: [] } });
  });

  it("an editor the last check refuses is out again, and the join fails with that reason", async () => {
    const no = new StatusError(409, "turn_code");
    const s = sink();
    await expect(collabRooms.join(ann, WS, "n", s.push, { follows: FOLLOWS, admit: async () => { throw no; } })).rejects.toBe(no);
    expect(room().size).toBe(0);
    expect(s.of("closed")).toEqual([{ kind: "closed", reason: "removed" }]);
    let admitted = 0;
    await enter(ann, "n", { follows: FOLLOWS, admit: async () => { admitted++; } });
    expect([admitted, room().size]).toEqual([1, 1]);
  });

  it("a room that ends, or an editor put out, while the last check waits is not handed to the page", async () => {
    // (the join itself: going on to open a stream would be refused anyway)
    const join = (admit: () => Promise<void>) => collabRooms.join(ann, WS, "n", () => {}, { follows: FOLLOWS, admit });
    await expect(join(async () => { room().close("gone"); })).rejects.toEqual(refusal(409, "room_closed"));
    await expect(join(async () => { room().remove(room().memberIds()[0]!); })).rejects.toEqual(refusal(409, "room_closed"));
  });

  it("a device is looked at again once it is in: one removed meanwhile does not stay", async () => {
    const device = who("ann", { peerNode: "d1" });
    world.beforeRead = () => { world.revokedDevices.add("d1"); };
    await expect(enter(device)).rejects.toEqual(refusal(403, "device_removed"));
    expect(room().size).toBe(0);
  });
});

describe("a client id is its opener's", () => {
  it("another person, or the same person on another device, is refused; an unknown one is told the room is closed", async () => {
    const a = await enter(ann);
    expect(collabRooms.member(ann, WS, "n", a.client_id)).toMatchObject({ canEdit: true, person: { actorId: "ann" } });
    expect(() => collabRooms.member(bo, WS, "n", a.client_id)).toThrow("forbidden");
    expect(() => collabRooms.member({ ...ann, peerNode: "d1" }, WS, "n", a.client_id)).toThrow(refusal(403, "forbidden"));
    expect(() => collabRooms.member(ann, WS, "n", "c99-none")).toThrow(refusal(409, "room_closed"));
    expect(() => collabRooms.member(ann, WS, "m", a.client_id)).toThrow(refusal(409, "room_closed"));
    room().close("gone");
    expect(() => collabRooms.member(ann, WS, "n", a.client_id)).toThrow(refusal(409, "room_closed"));
  });

  it("someone who cannot read the note learns only that there is no note", async () => {
    const a = await enter(ann);
    for (const stranger of [who("stranger"), who("ann-gone")]) {
      world.gone.add("ann-gone");
      await expect(collabRooms.memberOrRefuse(stranger, WS, "n", a.client_id)).rejects.toEqual(refusal(404, "note not found"));
    }
    await expect(collabRooms.memberOrRefuse(bo, WS, "n", a.client_id)).rejects.toEqual(refusal(403, "forbidden"));
  });
});

describe("leaving, streams and the grace periods", () => {
  it("an editor who never opens a stream is out after the grace period", async () => {
    await collabRooms.join(ann, WS, "n", () => {}, HOW);
    await tick(DEFAULTS.reconnectGraceMs - 1);
    expect(room().size).toBe(1);
    await tick(1);
    expect(room().size).toBe(0);
  });

  it("an editor whose stream dropped keeps its place for a while, and keeps it by coming back", async () => {
    const a = await enter(ann);
    await tick(DEFAULTS.reconnectGraceMs * 2);
    expect(room().size).toBe(1); // an open stream has no timer
    collabRooms.dropped(WS, "n", a.client_id, () => {}); // not the current stream: nothing happens
    await tick(DEFAULTS.reconnectGraceMs);
    expect(room().size).toBe(1);
    const held = collabRooms.member(ann, WS, "n", a.client_id);
    const { live } = collabRooms.attach(held, a.client_id, null, a.push);
    collabRooms.dropped(WS, "n", a.client_id, live);
    await tick(DEFAULTS.reconnectGraceMs - 1);
    const again = collabRooms.attach(held, a.client_id, null, a.push);
    await tick(DEFAULTS.reconnectGraceMs);
    expect(room().size).toBe(1);
    collabRooms.dropped(WS, "n", a.client_id, again.live);
    await tick(DEFAULTS.reconnectGraceMs - 1);
    expect(room().size).toBe(1);
    await tick(1);
    expect(room().size).toBe(0);
  });

  it("a drop or a leave for an editor or a room that is not there does nothing", async () => {
    const a = await enter(ann);
    collabRooms.dropped(WS, "m", a.client_id, a.push);
    collabRooms.dropped(WS, "n", "nobody", a.push);
    collabRooms.leave(WS, "m", a.client_id);
    expect(room().size).toBe(1);
    room().close("gone");
    collabRooms.dropped(WS, "n", a.client_id, a.push);
  });

  it("asking to leave: out at once, fine to repeat, and nobody can do it for someone else", async () => {
    const a = await enter(ann);
    await expect(collabRooms.leaveAsMember(bo, WS, "n", a.client_id)).rejects.toEqual(refusal(403, "forbidden"));
    await expect(collabRooms.leaveAsMember(who("stranger"), WS, "n", a.client_id)).rejects.toEqual(refusal(404, "note not found"));
    expect(room().size).toBe(1);
    expect(await collabRooms.leaveAsMember(ann, WS, "n", a.client_id)).toEqual({ left: true });
    expect(room().size).toBe(0);
    expect(await collabRooms.leaveAsMember(ann, WS, "n", a.client_id)).toEqual({ left: true });
  });

  it("a stream that comes back is sent what it missed, what is stored, who is here and their carets, in that order", async () => {
    const a = await enter(ann), b = await enter(bo);
    await type(a, 5, "!");
    await room().flush();
    await type(a, 6, "?");
    await collabRooms.cursor(bo, WS, "n", { client_id: b.client_id, version: 2, anchor: 1, head: 1 });
    const s = sink();
    const held = collabRooms.member(bo, WS, "n", b.client_id);
    expect(collabRooms.attach(held, b.client_id, 0, s.push).state).toBe("ok");
    expect(s.frames.map((f) => f.kind)).toEqual(["updates", "saved", "participants", "cursors"]);
    expect(s.of("updates")[0]).toMatchObject({ from: 0, updates: [{ client_id: a.client_id }, { client_id: a.client_id }] });
    expect(s.of("saved")[0]!.version).toBe(1);
    const fresh = sink();
    collabRooms.attach(collabRooms.member(ann, WS, "n", a.client_id), a.client_id, 2, fresh.push);
    expect(fresh.frames.map((f) => f.kind)).toEqual(["saved", "participants", "cursors"]);
  });

  it("with nothing stored and no carets, only who is here; and `behind` when the room cannot replay or the editor is gone", async () => {
    const a = await enter(ann);
    const held = collabRooms.member(ann, WS, "n", a.client_id);
    const s = sink();
    expect(collabRooms.attach(held, a.client_id, null, s.push).state).toBe("ok");
    expect(s.frames.map((f) => f.kind)).toEqual(["participants"]);
    s.frames.length = 0;
    expect(collabRooms.attach(held, a.client_id, 7, s.push).state).toBe("behind");
    expect(collabRooms.attach(held, "nobody", null, s.push).state).toBe("behind");
    collabWork.clear();
    spend(); // exactly the share
    expect(collabRooms.attach(held, a.client_id, null, s.push).state).toBe("behind");
    collabWork.clear();
    collabRooms.leave(WS, "n", a.client_id);
    expect(collabRooms.attach(held, a.client_id, null, s.push).state).toBe("behind");
    held.room.close("gone");
    expect(collabRooms.attach(held, a.client_id, null, s.push).state).toBe("behind");
    expect(s.frames).toEqual([]);
  });

  it("a stream that names no version is sent no typing over again, and opening it is charged to its person", async () => {
    const a = await enter(ann);
    await type(a, 0, "x");
    collabWork.clear();
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 7));
    const s = sink();
    collabRooms.attach(collabRooms.member(ann, WS, "n", a.client_id), a.client_id, null, s.push);
    expect(s.frames.map((f) => f.kind)).toEqual(["participants"]);
    expect(collabWork.spentBy("ann")).toBe(7);
  });

  it("a stream is opened only for someone who may still be where they are", async () => {
    const a = await enter(ann), v = await enter(who("vi")), b = await enter(bo);
    await expect(collabRooms.admitStream(ann, WS, "n", a.client_id)).resolves.toMatchObject({ canEdit: true });
    await expect(collabRooms.admitStream(who("vi"), WS, "n", v.client_id)).resolves.toMatchObject({ canEdit: false });
    world.access.set("bo", "view");
    await expect(collabRooms.admitStream(bo, WS, "n", b.client_id)).rejects.toEqual(refusal(403, "read_only"));
    world.access.delete("ann");
    await expect(collabRooms.admitStream(ann, WS, "n", a.client_id)).rejects.toEqual(refusal(404, "note not found"));
    expect(room().memberIds()).toEqual([v.client_id]);
    expect(a.of("closed")).toEqual([{ kind: "closed", reason: "removed" }]);
  });

  // #3641: the fault is read as "cannot read the note" (404) and the editor is put out. accessOfMember and realtime-collab §8 say a
  // fault never does that.
  itFailsBecause(/note not found/)("FINDING #3641: a stream that cannot be checked because of a fault reports the fault and puts nobody out", async () => {
    const a = await enter(ann);
    const { room: held } = collabRooms.member(ann, WS, "n", a.client_id);
    world.dbDown = true;
    await expect(collabRooms.admitStream(ann, WS, "n", a.client_id)).rejects.toThrow("database away");
    expect(held.size).toBe(1);
  });

  it("opening streams is counted by the ten seconds, apart from joining", async () => {
    const a = await enter(ann);
    for (let i = 0; i < ROOM_LIMITS.streamsPerTenSeconds; i++) await collabRooms.admitStream(ann, WS, "n", a.client_id);
    await expect(collabRooms.admitStream(ann, WS, "n", a.client_id)).rejects.toEqual(refusal(409, "collab_behind"));
    await tick(10_000);
    await expect(collabRooms.admitStream(ann, WS, "n", a.client_id)).resolves.toBeDefined();
  });
});

describe("how long a room lives", () => {
  it("an empty room closes after a while, not before; someone coming back keeps it", async () => {
    const a = await enter(ann);
    const first = room();
    collabRooms.leave(WS, "n", a.client_id);
    await tick(DEFAULTS.closeGraceMs - 1);
    expect(first.isClosed).toBe(false);
    const again = await enter(ann);
    await tick(DEFAULTS.closeGraceMs * 2);
    expect(room()).toBe(first);
    expect(first.isClosed).toBe(false);
    collabRooms.leave(WS, "n", again.client_id);
    await tick(DEFAULTS.closeGraceMs);
    expect(first.isClosed).toBe(true);
    expect(collabRooms.entryOf(WS, "n")).toBeNull();
  });

  it("the wait starts over each time the room empties", async () => {
    const a = await enter(ann);
    const first = room();
    collabRooms.leave(WS, "n", a.client_id);
    await tick(10_000);
    const b = await enter(ann);
    await tick(2_000);
    collabRooms.leave(WS, "n", b.client_id);
    await tick(DEFAULTS.closeGraceMs - 1); // long past the first wait
    expect(first.isClosed).toBe(false);
    await tick(1);
    expect(first.isClosed).toBe(true);
  });

  it("a room that emptied while typing waits to be stored does not close with it", async () => {
    const a = await enter(ann);
    await type(a, 5, "!");
    collabRooms.leave(WS, "n", a.client_id);
    await tick();
    expect(world.notes.get("n")!.markdown).toBe("hello!");
  });

  it("an empty room left behind by an unannounced save is replaced by one from the note; one that is still right is kept", async () => {
    const a = await enter(ann);
    const first = room();
    collabRooms.leave(WS, "n", a.client_id);
    await enter(ann);
    expect(room()).toBe(first);
    collabRooms.leave(WS, "n", room().memberIds()[0]!);
    world.notes.get("n")!.markdown = "changed behind its back";
    expect((await enter(ann)).doc).toBe("changed behind its back");
    expect(first.isClosed).toBe(true);
    // the replaced room can still tell an editor of its own what it took
    expect(await collabRooms.handBack(ann, WS, "n", a.client_id, 0, [])).toEqual({ stored: true });
  });

  it("with someone in it, or typing waiting, a room is not replaced", async () => {
    await enter(ann);
    const first = room();
    world.notes.get("n")!.markdown = "changed behind its back";
    expect((await enter(bo)).doc).toBe("hello");
    expect(room()).toBe(first);
    // and one nobody is in, but whose typing is not stored yet
    const m = await enter(ann, "m");
    await type(m, 0, "> ");
    const other = room("m");
    world.saveError = new Error("slow");
    vi.spyOn(other, "flush").mockImplementation(async () => {});
    collabRooms.leave(WS, "m", m.client_id);
    world.notes.get("m")!.markdown = "changed";
    expect((await enter(bo, "m")).doc).toBe("> other");
  });

  it("a note taken away between being asked for and being read is 404, also for an empty room", async () => {
    const a = await enter(ann);
    collabRooms.leave(WS, "n", a.client_id);
    world.notes.delete("n");
    await expect(enter(ann)).rejects.toEqual(refusal(404, "note not found"));
  });

  it("a note trashed ends its room once that commits, and says it is gone", async () => {
    const a = await enter(ann), other = await enter(bo, "m");
    await expect(withTxHookScope(async () => { collabRooms.closeNotes(WS, ["n"]); throw new Error("rolled back"); })).rejects.toThrow();
    await withTxHookScope(async () => {
      collabRooms.closeNotes(WS, ["never-opened", "n"]);
      expect(a.of("closed")).toEqual([]);
    });
    expect(a.of("closed")).toEqual([{ kind: "closed", reason: "gone" }]);
    expect(other.of("closed")).toEqual([]);
  });

  it("once a device's removal commits, its editors leave every room of its workspace; the person's other editors stay", async () => {
    const device = who("ann", { peerNode: "d1" });
    collabRooms.listen();
    const d = await enter(device), dm = await enter(device, "m"), here = await enter(ann), otherDevice = await enter(who("ann", { peerNode: "d2" }));
    announceDeviceRevoked("another-workspace", "d1");
    expect(room().size).toBe(3);
    await expect(withTxHookScope(async () => { announceDeviceRevoked(WS, "d1"); throw new Error("rolled back"); })).rejects.toThrow();
    await withTxHookScope(async () => {
      announceDeviceRevoked(WS, "d1");
      expect(d.of("closed")).toEqual([]);
    });
    expect([d.of("closed"), dm.of("closed")]).toEqual([[{ kind: "closed", reason: "removed" }], [{ kind: "closed", reason: "removed" }]]);
    expect(room().memberIds()).toEqual([here.client_id, otherDevice.client_id]);
  });
});

describe("typing", () => {
  it("is answered with the room's version, and the same key with the same answer", async () => {
    const a = await enter(ann), b = await enter(bo);
    expect(await type(a, 5, "!", "k1")).toEqual({ version: 1 });
    await type(b, 0, "> ");
    expect(await type(a, 0, "nothing", "k1")).toEqual({ version: 1 });
    expect(room().text).toBe("> hello!");
  });

  it("from someone who may only watch is refused and they stay; from someone who lost the right to type they are out", async () => {
    const v = await enter(who("vi")), a = await enter(ann), b = await enter(bo);
    await expect(type(v, 0, "x")).rejects.toEqual(refusal(403, "read_only"));
    expect(room().size).toBe(3);
    world.access.set("ann", "view");
    await expect(type(a, 0, "x")).rejects.toEqual(refusal(403, "read_only"));
    expect(a.of("closed")).toEqual([{ kind: "closed", reason: "removed" }]);
    world.gone.add("bo");
    await expect(type(b, 0, "x")).rejects.toEqual(refusal(404, "note not found"));
    expect(room().memberIds()).toEqual([v.client_id]);
    expect(room().text).toBe("hello");
  });

  it("nobody can put another person out by naming their editor in a refused request", async () => {
    const a = await enter(ann);
    await expect(collabRooms.submit(who("sue"), WS, "n", a.client_id, 0, batch(a.client_id, 0, "x"), undefined)).rejects.toEqual(refusal(403, "read_only"));
    await expect(collabRooms.submit(bo, WS, "n", a.client_id, 0, batch(a.client_id, 0, "x"), undefined)).rejects.toEqual(refusal(403, "forbidden"));
    expect(room().size).toBe(1);
    await expect(collabRooms.submit(who("sue"), WS, "m", a.client_id, 0, [], undefined)).rejects.toEqual(refusal(403, "read_only"));
    // and naming it again and again does not use up what its owner may send
    for (let i = 0; i < ROOM_LIMITS.perSecond.updates; i++) await collabRooms.submit(bo, WS, "n", a.client_id, 0, [], undefined).catch(() => {});
    await expect(type(a, 0, "x")).resolves.toEqual({ version: 1 });
  });

  it("a watcher who has since been given the right to type must join again to use it", async () => {
    const v = await enter(who("vi"));
    world.access.set("vi", "edit");
    await expect(type(v, 0, "x")).rejects.toEqual(refusal(403, "read_only"));
    expect(room().text).toBe("hello");
  });

  it("a save that comes back merged with someone else's words shows them to the room", async () => {
    const a = await enter(ann);
    await type(a, 5, "!");
    world.merged = "hello! and theirs";
    await room().flush();
    expect(room().text).toBe("hello! and theirs");
    expect(a.of("updates").at(-1)!.updates[0]!.client_id).toBe("external");
  });

  it("a fault is a fault: nobody is put out", async () => {
    const a = await enter(ann);
    world.dbDown = true;
    await expect(type(a, 0, "x")).rejects.toThrow("database away");
    expect(room().size).toBe(1);
  });

  it("a status refusal from the permission check counts as no access", async () => {
    const a = await enter(ann);
    world.beforeRead = () => { throw new StatusError(403, "token_revoked"); };
    await expect(type(a, 0, "x")).rejects.toEqual(refusal(404, "note not found"));
    expect(room().size).toBe(0);
  });

  it("is refused as behind, before anything is read, past what a member may send in a second or once the share is spent", async () => {
    const a = await enter(ann);
    for (let i = 0; i < ROOM_LIMITS.perSecond.updates; i++) await collabRooms.submit(ann, WS, "n", a.client_id, 0, [], undefined);
    world.looks.length = 0;
    await expect(type(a, 0, "x")).rejects.toEqual(refusal(409, "collab_behind"));
    expect(world.looks).toEqual([]);
    await tick(1_000);
    await expect(type(a, 0, "x")).resolves.toBeDefined();
    spend();
    await expect(type(a, 0, "x")).rejects.toEqual(refusal(409, "collab_behind"));
  });

  it("a share that runs out while the checks wait is still refused as behind", async () => {
    const a = await enter(ann);
    world.beforeRead = () => spend();
    await expect(type(a, 0, "x")).rejects.toEqual(refusal(409, "collab_behind"));
    expect(room().text).toBe("hello");
  });

  it("an editor that left, or a room that ended, while the checks waited: room closed", async () => {
    const a = await enter(ann);
    let reads = 0;
    world.beforeRead = () => { if (++reads === 2) collabRooms.leave(WS, "n", a.client_id); };
    world.epoch = "2";
    await expect(type(a, 0, "x")).rejects.toEqual(refusal(409, "room_closed"));
    const b = await enter(ann);
    reads = 0;
    world.beforeRead = () => { if (++reads === 2) room().close("gone"); };
    world.epoch = "3";
    await expect(collabRooms.submit(ann, WS, "n", b.client_id, 0, [], undefined)).rejects.toEqual(refusal(409, "room_closed"));
  });

  it("says what was wrong: behind, ahead, too large, or changes that do not fit", async () => {
    const a = await enter(ann);
    const send = (version: number, changes: unknown) => {
      collabWork.clear(); // or a slow batch before would answer collab_behind for the wrong reason
      return collabRooms.submit(ann, WS, "n", a.client_id, version, [{ changes }], undefined);
    };
    await expect(send(9, [5])).rejects.toEqual(refusal(409, "collab_behind"));
    await expect(send(0, "nonsense")).rejects.toEqual(refusal(422, "collab_bad_changes"));
    await expect(send(0, { id: `${a.client_id}:1`, parents: [], ops: [[5, 0, "x".repeat(2_000_001)]] })).rejects.toEqual(refusal(422, "collab_too_large"));
    for (let i = 0; i <= ROOM_LIMITS.keptUpdates; i++) room().engine.external(ChangeSet.empty(5));
    await expect(send(0, { id: `${a.client_id}:1`, parents: [], ops: [[0, 0, "y"]] })).rejects.toEqual(refusal(409, "collab_behind"));
  });

  it("is stored as that person's own save: their base, the exact changes, and the device when a device typed it", async () => {
    const a = await enter(ann), d = await enter(who("bo", { peerNode: "d1" }));
    await type(a, 5, "!");
    await type(d, 0, "> ");
    await room().flush();
    expect(world.saves).toEqual([
      { actor: "ann", note: "n", markdown: "hello!", base: "hello", changes: [5, [0, "!"]], bodyDevice: "collab-room", device: undefined },
      { actor: "bo", note: "n", markdown: "> hello!", base: "hello!", changes: [[0, "> "], 6], bodyDevice: "collab-room", device: "d1" },
    ]);
  });

  it.each([
    ["the person may no longer write", "AuthorityError", "warn"], ["a status refusal", "StatusError", "warn"], ["the database fails", "Error", "error"],
  ])("a save that is refused ends the room and is logged by what it is: %s", async (_label, kind, level) => {
    const { AuthorityError } = await import("../../spine/authority.js");
    world.saveError = kind === "AuthorityError" ? new (AuthorityError as unknown as new (m: string) => Error)("no") : kind === "StatusError" ? new StatusError(409, "name_taken") : new Error("boom");
    const a = await enter(ann);
    await type(a, 5, "!");
    const first = room();
    await first.flush();
    expect(a.of("closed")).toEqual([{ kind: "closed", reason: "save_refused" }]);
    expect(world.logs.map((l) => l.split(" ")[0])).toEqual([level]);
    // a failed room is not one that can tell what it took
    expect(await collabRooms.handBack(ann, WS, "n", a.client_id, 0, [])).toEqual({ stored: false });
    expect(collabRooms.entryOf(WS, "n")).toBeNull();
  });
});

describe("checking who is still allowed", () => {
  it("is done when permissions have changed, else at most every so often", async () => {
    const a = await enter(ann), b = await enter(bo);
    await type(a, 0, "1");
    world.access.delete("bo");
    await type(a, 0, "2"); // nothing says permissions changed, and the last check is fresh
    expect(room().size).toBe(2);
    await tick(DEFAULTS.recheckMs);
    await type(a, 0, "3");
    expect(room().memberIds()).toEqual([a.client_id]);
    expect(b.of("updates")).toHaveLength(2);
    world.access.set("bo", "edit");
    const again = await enter(bo);
    world.access.delete("bo");
    world.epoch = "2";
    await type(a, 0, "4");
    expect(again.of("updates")).toEqual([]);
    expect(again.of("closed")).toHaveLength(1);
  });

  it("one who may now only read leaves if they joined to type; one who joined to watch stays", async () => {
    await enter(ann); await enter(who("vi"));
    world.access.set("ann", "view");
    const s = sink();
    collabRooms.attach(collabRooms.member(ann, WS, "n", room().memberIds()[0]!), room().memberIds()[0]!, null, s.push);
    await collabRooms.recheck(collabRooms.entryOf(WS, "n")!, "n");
    expect(room().participants().map((p) => p.name)).toEqual(["vi"]);
    expect(s.of("closed")).toEqual([{ kind: "closed", reason: "removed" }]);
  });

  it("looks once per credential: two tabs once, two tokens twice, a device as itself", async () => {
    world.access.set("ann/t1", "edit").set("ann/t2", "edit");
    await enter(ann); await enter(ann);
    await enter(who("ann", { tokenScope: { tokenId: "t1" } as never }));
    await enter(who("ann", { tokenScope: { tokenId: "t2" } as never }));
    await enter(who("ann", { peerNode: "d1" }));
    world.looks.length = 0;
    await collabRooms.recheck(collabRooms.entryOf(WS, "n")!, "n");
    expect(world.looks).toEqual(["ann", "ann/t1", "ann/t2", "ann"]);
    world.access.delete("ann/t2");
    world.revokedDevices.add("d1");
    world.epoch = "2";
    await collabRooms.recheck(collabRooms.entryOf(WS, "n")!, "n");
    expect(room().size).toBe(3);
  });

  it("each of a person's devices is looked at for itself", async () => {
    await enter(who("ann", { peerNode: "d1" }));
    await enter(who("ann", { peerNode: "d2" }));
    world.revokedDevices.add("d2");
    await collabRooms.recheck(collabRooms.entryOf(WS, "n")!, "n");
    world.epoch = "2";
    await collabRooms.recheck(collabRooms.entryOf(WS, "n")!, "n");
    expect(room().size).toBe(1);
  });

  it("whoever comes while a check is running waits for it, so nothing is pushed to someone it is about to put out", async () => {
    const a = await enter(ann), b = await enter(bo);
    const entry = collabRooms.entryOf(WS, "n")!;
    world.looks.length = 0; // (what the joins read)
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    world.access.delete("bo");
    world.beforeRead = () => gate;
    const first = collabRooms.recheck(entry, "n");
    await tick();
    let second = false;
    const other = collabRooms.recheck(entry, "n").then(() => { second = true; });
    await tick();
    expect(second).toBe(false);
    release();
    await Promise.all([first, other]);
    expect(room().memberIds()).toEqual([a.client_id]);
    expect(b.of("closed")).toHaveLength(1);
    expect(world.looks.filter((l) => l === "bo").length).toBe(1); // one check: not one for each who waited
  });

  it("a check that failed is made again by the next one", async () => {
    await enter(ann);
    const entry = collabRooms.entryOf(WS, "n")!;
    world.dbDown = true;
    const first = collabRooms.recheck(entry, "n"), second = collabRooms.recheck(entry, "n");
    await expect(first).rejects.toThrow("database away");
    await expect(second).rejects.toThrow("database away");
    world.dbDown = false;
    world.access.delete("ann");
    await collabRooms.recheck(entry, "n");
    expect(room().size).toBe(0);
  });

  it("is made as soon as a permission change is announced, once the server listens, and no longer after it stops", async () => {
    collabRooms.listen();
    collabRooms.listen(); // (asked twice, it listens once)
    await enter(ann); await enter(bo, "m");
    world.access.delete("bo");
    notifyMembershipChanged(2);
    await tick(1_000);
    await collabRooms.reactionsSettled();
    expect([room().size, room("m").size]).toEqual([1, 0]);
    collabRooms.stopListening();
    world.access.delete("ann");
    notifyMembershipChanged(3);
    await tick(1_000);
    await collabRooms.reactionsSettled();
    expect(room().size).toBe(1);
  });

  it("a check after a permission change that fails is logged and puts nobody out", async () => {
    collabRooms.listen();
    await enter(ann);
    world.dbDown = true;
    notifyMembershipChanged(2);
    await tick(1_000);
    await collabRooms.reactionsSettled();
    expect(room().size).toBe(1);
    expect(world.logs).toEqual(["error members could not be checked after a permission change"]);
  });
});

describe("saves made outside the room", () => {
  const commit = (markdown: string, extra: Partial<Parameters<typeof announceBodyCommitted>[0]> = {}) =>
    announceBodyCommitted({ workspaceId: WS, nodeId: "n", markdown, previousMarkdown: "hello", bodyChange: null, eventId: "500", ...extra } as Parameters<typeof announceBodyCommitted>[0]);

  it("reach the room once it listens, after the members are checked, placed by the save's own changes", async () => {
    collabRooms.listen();
    collabRooms.listen(); // (asked twice, it listens once: stopping once stops it)
    const a = await enter(ann), b = await enter(bo);
    await collabRooms.cursor(ann, WS, "n", { client_id: a.client_id, version: 0, anchor: 5, head: 5 });
    world.access.delete("bo");
    world.epoch = "2";
    commit("hellohello", { bodyChange: { changes: ChangeSet.of({ from: 0, insert: "hello" }, 5).toJSON() } as never });
    await collabRooms.reactionsSettled();
    expect(room().text).toBe("hellohello");
    expect(room().cursors()[0]!.anchor).toBe(10);
    expect(b.of("updates")).toEqual([]);
    commit("nothing for this note", { nodeId: "m", eventId: "501" });
    expect(world.logs).toEqual([]);
    collabRooms.stopListening();
    commit("not heard", { eventId: "502" });
    await collabRooms.reactionsSettled();
    expect(room().text).toBe("hellohello");
  });

  it("a save with no changes to go by is still taken", async () => {
    collabRooms.listen();
    await enter(ann);
    commit("hello there", { previousMarkdown: null, bodyChange: { changes: [] } as never });
    await collabRooms.reactionsSettled();
    expect(room().text).toBe("hello there");
  });

  it("one that cannot be taken in ends the room rather than showing text that may be wrong", async () => {
    collabRooms.listen();
    const a = await enter(ann);
    world.dbDown = true;
    world.epoch = "2";
    commit("new");
    await collabRooms.reactionsSettled();
    expect(a.of("closed")).toEqual([{ kind: "closed", reason: "replaced" }]);
    expect(world.logs).toContain("error a save made outside the room could not be taken into it");
  });

  it("a text taken from another node is read again, as someone in the room who can read it", async () => {
    await enter(who("vi"));
    await enter(ann);
    world.notes.get("n")!.markdown = "from the other node";
    world.notes.get("n")!.readers = new Set(["ann"]);
    world.epoch = "2";
    world.head = 900;
    collabRooms.rereadNote(WS, "n");
    await collabRooms.reactionsSettled();
    expect(room().text).toBe("from the other node");
    expect(room().participants().map((p) => p.name)).toEqual(["Ann"]);
  });

  it("is read with the token a member came with, when that is who is in the room", async () => {
    world.access.set("ann/t1", "edit");
    world.access.delete("ann");
    await enter(who("ann", { tokenScope: { tokenId: "t1" } as never }));
    world.notes.get("n")!.markdown = "for the token";
    world.looks.length = 0;
    world.epoch = "2";
    collabRooms.rereadNote(WS, "n");
    await collabRooms.reactionsSettled();
    expect(room().text).toBe("for the token");
    expect(world.looks).toEqual(["ann/t1"]);
  });

  it("is read for one who is still there when the first cannot be looked up, and not at all when nobody can read it", async () => {
    await enter(who("vi"));
    await enter(ann);
    const entry = collabRooms.entryOf(WS, "n")!;
    entry.recheckedAt = Date.now();
    entry.checkedEpoch = "1";
    world.notes.get("n")!.markdown = "newer";
    world.gone.add("vi");
    collabRooms.rereadNote(WS, "n");
    await collabRooms.reactionsSettled();
    expect(room().text).toBe("newer");
    // nobody can read it any more: nothing is read, and everyone who lost it is out
    world.notes.get("n")!.markdown = "secret";
    world.notes.get("n")!.readers = new Set();
    world.events.length = 0;
    collabRooms.rereadNote(WS, "n");
    await collabRooms.reactionsSettled();
    expect(room().size).toBe(0);
    expect(room().text).toBe("newer");
  });

  it("the members are checked again when the read finds nothing, though the last check was fresh", async () => {
    await enter(ann);
    const entry = collabRooms.entryOf(WS, "n")!;
    entry.recheckedAt = Date.now();
    entry.checkedEpoch = "1";
    world.notes.set("n", { markdown: "hello", tag: true });
    world.access.delete("ann");
    collabRooms.rereadNote(WS, "n");
    await collabRooms.reactionsSettled();
    expect(room().size).toBe(0);
  });

  it("a reread for a note with no room does nothing; one that fails ends the room", async () => {
    collabRooms.rereadNote(WS, "n");
    expect(world.events).toEqual([]);
    const a = await enter(ann);
    world.dbDown = true;
    world.epoch = "2";
    collabRooms.rereadNote(WS, "n");
    await collabRooms.reactionsSettled();
    expect(a.of("closed")).toEqual([{ kind: "closed", reason: "replaced" }]);
    expect(world.logs).toContain("error a text taken from another node could not be taken into the note's room");
  });

  it("merged text that comes back from a store is shown only after the members are checked, and not if that cannot be done", async () => {
    await enter(ann);
    const first = room();
    world.epoch = "2";
    world.beforeRead = () => { throw new Error("database away"); };
    await expect(first.beforeMergedText()).rejects.toThrow("database away");
    expect(world.logs).toEqual(["error members could not be checked after a merged save"]);
    world.beforeRead = null;
    world.access.delete("ann");
    await first.beforeMergedText();
    expect(first.size).toBe(0);
  });
});

describe("carets", () => {
  it("are placed for their editor, dropped past the second's limit, and refused to strangers", async () => {
    const a = await enter(ann), b = await enter(bo);
    const at = { client_id: a.client_id, version: 0, anchor: 1, head: 2 };
    expect(await collabRooms.cursor(ann, WS, "n", at)).toEqual({ placed: true });
    expect(b.of("cursors")).toHaveLength(1);
    expect(await collabRooms.cursor(ann, WS, "n", { ...at, anchor: 99 })).toEqual({ placed: false });
    for (let i = 2; i < ROOM_LIMITS.perSecond.cursor; i++) await collabRooms.cursor(ann, WS, "n", at);
    expect(await collabRooms.cursor(ann, WS, "n", at)).toEqual({ placed: false });
    await expect(collabRooms.cursor(bo, WS, "n", at)).rejects.toEqual(refusal(403, "forbidden"));
  });
});

describe("an editor that has left asks what the note holds", () => {
  const give = (actor: Caller, clientId: string, at: number, text: string) =>
    collabRooms.handBack(actor, WS, "n", clientId, room().engine.version, batch(clientId, at, text));

  it("hands back what it had and is told it is stored; only its own, only if it may still type", async () => {
    const a = await enter(ann);
    collabRooms.leave(WS, "n", a.client_id);
    const changes = batch(a.client_id, 5, "!");
    await expect(collabRooms.handBack(bo, WS, "n", a.client_id, 0, changes)).rejects.toEqual(refusal(403, "forbidden"));
    await expect(collabRooms.handBack({ ...ann, peerNode: "d1" }, WS, "n", a.client_id, 0, changes)).rejects.toEqual(refusal(403, "forbidden"));
    await expect(collabRooms.handBack(who("vi"), WS, "n", a.client_id, 0, changes)).rejects.toEqual(refusal(403, "read_only"));
    await expect(collabRooms.handBack(who("stranger"), WS, "n", a.client_id, 0, changes)).rejects.toEqual(refusal(404, "note not found"));
    expect(await give(ann, a.client_id, 5, "!")).toEqual({ stored: true });
    expect(world.notes.get("n")!.markdown).toBe("hello!");
    expect(await give(ann, "c9-none", 0, "x")).toEqual({ stored: false });
    expect(await collabRooms.handBack(ann, WS, "m", a.client_id, 0, [])).toEqual({ stored: false });
  });

  it("a room that closed idle can still tell, while it is among the last twenty", async () => {
    const a = await enter(ann);
    collabRooms.leave(WS, "n", a.client_id);
    await tick(DEFAULTS.closeGraceMs);
    expect(collabRooms.entryOf(WS, "n")).toBeNull();
    expect(await collabRooms.handBack(ann, WS, "n", a.client_id, 0, [])).toEqual({ stored: true });
    for (let i = 0; i < 20; i++) {
      world.notes.set(`x${i}`, { markdown: "" });
      world.access.set(`p${i}`, "edit");
      await collabRooms.join(who(`p${i}`), WS, `x${i}`, () => {}, HOW);
      room(`x${i}`).close("idle");
      if (i === 18) expect(await collabRooms.handBack(ann, WS, "n", a.client_id, 0, [])).toEqual({ stored: true });
    }
    expect(await collabRooms.handBack(ann, WS, "n", a.client_id, 0, [])).toEqual({ stored: false });
  });

  it("only the note's own old rooms are asked, and rooms that ended another way do not push them out", async () => {
    const a = await enter(ann);
    collabRooms.leave(WS, "n", a.client_id);
    room().close("idle");
    expect(await collabRooms.handBack(ann, WS, "m", a.client_id, 0, [])).toEqual({ stored: false });
    expect(await collabRooms.handBack(ann, WS, "n", "c0", 0, [])).toEqual({ stored: false });
    await tick(10_000);
    for (let i = 0; i < 20; i++) {
      world.notes.set(`g${i}`, { markdown: "" });
      world.access.set(`p${i}`, "edit");
      await collabRooms.join(who(`p${i}`), WS, `g${i}`, () => {}, HOW);
      room(`g${i}`).close("gone");
    }
    expect(await collabRooms.handBack(ann, WS, "n", a.client_id, 0, [])).toEqual({ stored: true });
  });

  it("the room for the same note that opened since does not hide the one that knows the editor", async () => {
    const a = await enter(ann);
    collabRooms.leave(WS, "n", a.client_id);
    room().close("idle");
    await enter(bo);
    expect(await collabRooms.handBack(ann, WS, "n", a.client_id, 0, [])).toEqual({ stored: true });
  });

  it("an open room checks its members before taking it", async () => {
    const a = await enter(ann), b = await enter(bo);
    collabRooms.leave(WS, "n", a.client_id);
    world.access.delete("bo");
    world.epoch = "2";
    await give(ann, a.client_id, 5, "!");
    expect(b.of("updates")).toEqual([]);
    expect(b.of("closed")).toHaveLength(1);
  });

  it("asking is counted like opening a stream", async () => {
    for (let i = 0; i < ROOM_LIMITS.streamsPerTenSeconds; i++) await collabRooms.handBack(ann, WS, "n", "c0", 0, []);
    await expect(collabRooms.handBack(ann, WS, "n", "c0", 0, [])).rejects.toEqual(refusal(409, "collab_behind"));
  });

  it("sealing takes its place at once and says what the note holds", async () => {
    const a = await enter(ann);
    await collabRooms.join(ann, WS, "n", () => {}, HOW);
    const waiting = room().memberIds()[1]!; // (no stream: its leave is pending)
    await type(a, 5, "!");
    expect(await collabRooms.seal(ann, WS, "n", waiting)).toEqual({ sealed: true, markdown: "hello!" });
    expect(await collabRooms.seal(ann, WS, "n", a.client_id)).toEqual({ sealed: true, markdown: "hello!" });
    expect(room().size).toBe(0);
    expect(await collabRooms.seal(ann, WS, "n", "c0")).toEqual({ sealed: false });
    await expect(collabRooms.seal(bo, WS, "n", a.client_id)).rejects.toEqual(refusal(403, "forbidden"));
  });

  it("sealing a room that cannot store says it cannot say", async () => {
    const a = await enter(ann);
    await type(a, 5, "!");
    world.saveError = new Error("boom");
    expect(await collabRooms.seal(ann, WS, "n", a.client_id)).toEqual({ sealed: false });
  });
});

describe("stopping the server", () => {
  it("stores what every room holds; a room that cannot is logged and does not stop the others", async () => {
    const a = await enter(ann), b = await enter(bo, "m");
    await type(a, 0, "1");
    await type(b, 0, "2");
    vi.spyOn(room(), "flush").mockRejectedValueOnce(new Error("boom"));
    await collabRooms.flushAll();
    expect(world.notes.get("m")!.markdown).toBe("2other");
    expect(world.logs).toContain("error a room could not store its text at shutdown");
  });

  it.each([["the database answers", false], ["the database does not answer", true]])("a stop signal stores then exits, within a limit: %s", async (_label, hangs) => {
    let stop!: () => void;
    const once = vi.spyOn(process, "once").mockImplementation(((event: string, listener: () => void) => { if (event === "SIGTERM") stop = listener; return process; }) as never);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    vi.resetModules();
    const fresh = (await import("./rooms.js")).collabRooms; // the signal is hooked once in a process
    fresh.storeOnStopSignal();
    fresh.storeOnStopSignal();
    expect(once.mock.calls.filter(([e]) => e === "SIGTERM")).toHaveLength(1);
    fresh.timing.flush = { idleFlushMs: 600_000, maxFlushMs: 600_000 };
    const s = sink();
    const j = await fresh.join(ann, WS, "n", s.push, HOW);
    await fresh.submit(ann, WS, "n", j.client_id, 0, [{ changes: { id: `${j.client_id}:1`, parents: [], ops: [[5, 0, "!"]] } }], undefined);
    if (hangs) vi.spyOn(fresh.roomOf(WS, "n")!, "flush").mockImplementation(() => new Promise(() => {}));
    stop();
    await tick(4_999);
    expect(exit.mock.calls.length).toBe(hangs ? 0 : 1);
    await tick(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(s.of("closed")).toHaveLength(1);
    expect(world.notes.get("n")!.markdown).toBe(hangs ? "hello" : "hello!");
  });

  it("closing the database stores what the rooms hold and closes every room", async () => {
    vi.resetModules();
    const fresh = (await import("./rooms.js")).collabRooms; // a server of its own: closing happens once in a process
    const { closeDatabase } = await import("../../dbClose.js");
    fresh.timing.flush = { idleFlushMs: 600_000, maxFlushMs: 600_000 };
    const s = sink();
    const j = await fresh.join(ann, WS, "n", s.push, HOW);
    await fresh.submit(ann, WS, "n", j.client_id, 0, [{ changes: { id: `${j.client_id}:1`, parents: [], ops: [[0, 0, "1"]] } }], undefined);
    vi.useRealTimers();
    await closeDatabase(async () => {});
    expect(world.notes.get("n")!.markdown).toBe("1hello");
    expect(s.of("closed")).toEqual([{ kind: "closed", reason: "idle" }]);
    expect(fresh.entryOf(WS, "n")).toBeNull();
  });
});
