// The live-editing room (room.ts) seen from the people in it: who is told what, when typing is stored, what is left alone once
// the room is closed, and the limits at their edge. Fake store and timers, no database. room.test.ts holds the ordinary flows.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet } from "@codemirror/state";
import type { CollabFrame } from "@onden/contract";
import { collabWork, Room, wireOf, type Person, type RoomStore, type RoomTiming } from "./room.js";
import { createRoomEngine, sectionsOf } from "./engine.js";
import { ROOM_LIMITS } from "./limits.js";
import { closeDatabase } from "../../dbClose.js";

type Write = { author: Person; base: string; text: string };
const SLOW: RoomTiming = { idleFlushMs: 60_000, maxFlushMs: 60_000 };

/** A room over a note that is just a string. `hold()` keeps the next saves waiting until it is called back. */
function make(initial = "hello world", opts: { timing?: RoomTiming; eventId?: string | null; engine?: "ot" | "eg-walker" } = {}) {
  const note = { body: initial, event: 100, writes: [] as Write[], fail: false, gate: null as null | Promise<void>, answer: null as null | ((text: string) => { markdown: string; eventId: string | null }) };
  const store: RoomStore = {
    async write({ author, base, text }) {
      note.writes.push({ author, base, text });
      if (note.gate) await note.gate;
      if (note.fail) throw new Error("refused");
      if (note.answer) return note.answer(text);
      note.body = text;
      return { markdown: text, eventId: String(++note.event) };
    },
  };
  const room = new Room("n", initial, opts.eventId === undefined ? "100" : opts.eventId, store, opts.timing ?? SLOW, undefined,
    createRoomEngine(opts.engine ?? "ot", initial, { maxLength: Number.MAX_SAFE_INTEGER }));
  return { room, note };
}
function hold(note: { gate: null | Promise<void> }) {
  let release!: () => void;
  note.gate = new Promise<void>((r) => { release = r; });
  return () => { note.gate = null; release(); };
}
function join(room: Room, actorId: string, extra: Partial<Person> = {}, canEdit = true) {
  const frames: CollabFrame[] = [];
  const joined = room.join({ actorId, name: actorId, tokenId: undefined, ...extra }, canEdit, (f) => { frames.push(f); });
  const of = <K extends CollabFrame["kind"]>(kind: K) => frames.filter((f): f is Extract<CollabFrame, { kind: K }> => f.kind === kind);
  return { id: joined.member.client_id, slot: joined.member.slot, joined, frames, of };
}
const change = (room: Room, at: number, text: string, remove = 0) => ChangeSet.of({ from: at, to: at + remove, insert: text }, room.text.length);
const type = (room: Room, id: string, at: number, text: string, remove = 0, key?: string) => {
  collabWork.clear(); // these tests are not about the share of the server's time, except where they say so
  return room.submit(id, room.engine.version, [change(room, at, text, remove)], key);
};
/** Lets a save that nobody is waiting for run to its end. */
const settle = () => new Promise((r) => setImmediate(r));

beforeEach(() => { collabWork.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("who is in the room", () => {
  it("everyone already there is told who came, with their name, colour and whether they type; and who is left when one goes", () => {
    const { room } = make();
    const ann = join(room, "ann");
    const bo = join(room, "bo", {}, false);
    expect(ann.of("participants").at(-1)!.participants).toEqual([
      { client_id: ann.id, name: "ann", slot: 0, can_edit: true }, { client_id: bo.id, name: "bo", slot: 1, can_edit: false }]);
    expect(bo.of("participants")).toEqual([]); // the one who came has the list in the answer
    expect(bo.joined.participants).toHaveLength(2);
    expect(room.size).toBe(2);
    expect(room.memberOf(bo.id)).toEqual({ person: { actorId: "bo", name: "bo" }, canEdit: false });
    expect(room.memberIds()).toEqual([ann.id, bo.id]);
    room.leave(bo.id);
    expect(ann.of("participants").at(-1)!.participants.map((p) => p.name)).toEqual(["ann"]);
    expect(room.memberOf(bo.id)).toBeNull();
    expect(room.authorOf(bo.id)).toEqual({ actorId: "bo", name: "bo" }); // still known, for what that editor hands back
    expect(room.authorOf("nobody")).toBeNull();
  });

  it("six people have six colours; a colour freed is given out again; a seventh shares one", () => {
    const { room } = make();
    const six = Array.from({ length: ROOM_LIMITS.colours }, (_, i) => join(room, `p${i}`));
    expect(six.map((m) => m.slot)).toEqual([0, 1, 2, 3, 4, 5]);
    room.leave(six[0]!.id);
    expect(join(room, "new").slot).toBe(0);
    const seventh = join(room, "seventh"), eighth = join(room, "eighth");
    expect([seventh.slot, eighth.slot]).toEqual([0, 1]); // spread, not all on one
    const { room: other } = make();
    const a = join(other, "a"), b = join(other, "b");
    other.leave(a.id);
    expect(join(other, "c").slot).not.toBe(b.slot); // the freed colour, not the one still in use
  });

  it("one person may have only so many editors in a room, whatever others do", () => {
    const { room } = make();
    join(room, "other");
    for (let i = 0; i < ROOM_LIMITS.editorsPerPersonInRoom; i++) join(room, "ann");
    expect(room.editorsOf("ann")).toBe(ROOM_LIMITS.editorsPerPersonInRoom);
    expect(room.editorsOf("other")).toBe(1);
    expect(() => join(room, "ann")).toThrow("room_full");
    expect(() => join(room, "bo")).not.toThrow();
  });

  it("a full person gets the place of an editor that is gone on the same device, never one that is there, another person's or another device's", () => {
    const { room } = make();
    const enter = (actorId: string, peerNode?: string) => room.join({ actorId, name: actorId, tokenId: undefined, ...(peerNode ? { peerNode } : {}) }, true, () => {}).member.client_id;
    const drop = (clientId: string) => { const push = () => {}; room.attach(clientId, push); room.detach(clientId, push); };
    const other = enter("bo"), laptop = enter("ann", "laptop");
    drop(other); drop(laptop);
    const mine = Array.from({ length: ROOM_LIMITS.editorsPerPersonInRoom - 1 }, () => enter("ann", "phone"));
    // five places of ann's are taken (one of them another device's, gone): the phone has none of its own gone
    expect(() => enter("ann", "phone")).toThrow("room_full");
    drop(mine[1]!);
    room.setShown(mine[2]!, false); // silent: the next place given up, after the one whose stream ended
    const first = enter("ann", "phone");
    expect([room.memberOf(mine[1]!), room.memberOf(mine[2]!) === null]).toEqual([null, false]);
    enter("ann", "phone");
    expect(room.memberOf(mine[2]!)).toBeNull();
    expect([other, laptop, mine[0]!, first].map((id) => room.memberOf(id) === null)).toEqual([false, false, false, false]);
    // one that came back holds its place again
    const push = () => {};
    drop(mine[0]!); room.attach(mine[0]!, push);
    expect(() => enter("ann", "phone")).toThrow("room_full");
  });

  it("putting someone out tells them why, tells the others who is left, and putting out nobody tells nobody anything", () => {
    const { room } = make();
    const ann = join(room, "ann"), bo = join(room, "bo");
    const before = ann.frames.length;
    room.remove("nobody");
    expect(ann.frames).toHaveLength(before);
    room.remove(bo.id);
    expect(bo.of("closed")).toEqual([{ kind: "closed", reason: "removed" }]);
    expect(ann.of("participants").at(-1)!.participants.map((p) => p.name)).toEqual(["ann"]);
    expect(room.size).toBe(1);
  });

  it("an editor that opens a new stream ends the one before, and only that one", () => {
    const { room } = make();
    const ann = join(room, "ann");
    expect(room.attach("nobody", () => {})).toBe(false);
    const first = vi.fn(), second = vi.fn();
    expect(room.attach(ann.id, () => {}, first)).toBe(true);
    room.attach(ann.id, () => {}, first); // the same stream again is not ended by itself
    expect(first).not.toHaveBeenCalled();
    room.attach(ann.id, () => {}, second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });
});

describe("when typing is stored", () => {
  it("as soon as the last person leaves or is put out, not at the next timer; never because one of several left", async () => {
    for (const how of ["leave", "remove"] as const) {
      const { room, note } = make();
      const ann = join(room, "ann"), bo = join(room, "bo");
      type(room, ann.id, 0, "A ");
      expect(room.hasPendingEdits()).toBe(true);
      room[how](bo.id);
      await settle();
      expect(note.writes, how).toEqual([]);
      room[how](ann.id);
      await settle();
      expect(note.body, how).toBe("A hello world");
    }
  });

  it("a little after typing stops, each pause starting over, and at the latest so long after it began however it goes on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { room, note } = make("", { timing: { idleFlushMs: 1_000, maxFlushMs: 5_000 } });
    const ann = join(room, "ann");
    type(room, ann.id, 0, "a");
    await vi.advanceTimersByTimeAsync(800);
    type(room, ann.id, 1, "b");
    await vi.advanceTimersByTimeAsync(800); // 1600: more than a second since the first, not since the last
    expect(note.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(note.body).toBe("ab");

    // typing that never stops: stored at the limit, counted from the first letter after the last store
    for (let i = 0; i < 6; i++) { type(room, ann.id, room.text.length, "c"); await vi.advanceTimersByTimeAsync(800); }
    type(room, ann.id, room.text.length, "d"); // at 4800: the pause after it would end at 5800
    expect(note.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(note.writes).toHaveLength(2);
    expect(note.body).toBe("abccccccd");
  });

  it("a store asked for by hand starts the timers over: none left from before fires early", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { room, note } = make("", { timing: { idleFlushMs: 1_000, maxFlushMs: 5_000 } });
    const ann = join(room, "ann");
    type(room, ann.id, 0, "a");
    await vi.advanceTimersByTimeAsync(100);
    await room.flush();
    await vi.advanceTimersByTimeAsync(4_800); // 4900: just before the first letter's latest time
    type(room, ann.id, 1, "b");
    await vi.advanceTimersByTimeAsync(600); // 5500: past it
    expect(note.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(note.body).toBe("ab");
  });

  it("typing then taking it back stores nothing: the note's history gets no empty save", async () => {
    const { room, note } = make();
    const ann = join(room, "ann");
    type(room, ann.id, 0, "x");
    type(room, ann.id, 0, "", 1);
    await room.flush();
    expect(note.writes).toEqual([]);
    expect(room.hasPendingEdits()).toBe(false);
    expect(ann.of("saved").at(-1)!.version).toBe(2);
    expect(room.storedVersion).toBe(2);
  });

  it("the owner's typing and a device's are two saves, though one person", async () => {
    const { room, note } = make();
    const here = join(room, "ann"), device = join(room, "ann", { peerNode: "d1" });
    type(room, here.id, 0, "1");
    type(room, device.id, 0, "2");
    await room.flush();
    expect(note.writes.map((w) => w.author.peerNode)).toEqual([undefined, "d1"]);
  });

  it("a stretch that has reached exactly what one may be kept as still takes the next typing", async () => {
    const { room, note } = make("a\n".repeat(20_000));
    const ann = join(room, "ann");
    // three batches in places of their own, together exactly the sections a stretch may be kept as
    const many = (from: number, n: number) => ChangeSet.of(Array.from({ length: n }, (_, i) => ({ from: from + i * 4, insert: "x" })), room.text.length);
    for (const [from, n] of [[0, 2_500], [30_000, 2_499], [44_001, 1]] as const) {
      collabWork.clear();
      expect(room.submit(ann.id, room.engine.version, [many(from, n)]).ok).toBe(true);
    }
    const whole = room.engine.since(0)!.slice(1).reduce((all, u) => all.compose(u.changes), room.engine.since(0)![0]!.changes);
    expect(sectionsOf(whole)).toBe(ROOM_LIMITS.segmentSections);
    type(room, ann.id, 0, "z");
    await room.flush();
    expect(note.writes).toHaveLength(1);
  });

  it("a stretch past that is stored without waiting to be asked", async () => {
    const { room, note } = make("a\n".repeat(20_000));
    const ann = join(room, "ann");
    const n = ROOM_LIMITS.batchSections / 2 - 1;
    for (let k = 0; k < 4; k++) {
      collabWork.clear();
      expect(room.submit(ann.id, room.engine.version, [ChangeSet.of(Array.from({ length: n }, (_, i) => ({ from: k * 11_000 + 1 + i * 4, insert: "x" })), room.text.length)]).ok).toBe(true);
    }
    await settle();
    expect(note.writes.length).toBeGreaterThan(0);
  });

  it("with exactly as much not stored as the room holds, typing is still taken; past it, it waits and the room stores", async () => {
    const { room, note } = make("a\n".repeat(100_000));
    const release = hold(note);
    const two = [join(room, "ann"), join(room, "bo")];
    const n = ROOM_LIMITS.batchSections / 2; // inserts from the very start: 5,000 sections a batch
    const batches = ROOM_LIMITS.pendingSections / ROOM_LIMITS.batchSections;
    for (let k = 0; k < batches; k++) {
      collabWork.clear();
      // two authors in turn: each batch stays its own stretch
      expect(room.submit(two[k % 2]!.id, room.engine.version, [ChangeSet.of(Array.from({ length: n }, (_, i) => ({ from: i * 4, insert: "x" })), room.text.length)]).ok, `batch ${k}`).toBe(true);
    }
    expect(type(room, two[0]!.id, 0, "at the limit")).toMatchObject({ ok: true });
    expect(type(room, two[0]!.id, 0, "past it")).toEqual({ ok: false, reason: "too_old" });
    release();
    await room.flush();
    expect(note.body).toBe(room.text);
    expect(type(room, two[0]!.id, 0, "again")).toMatchObject({ ok: true });
  });

  it("closing the database stores what open rooms hold, and is not held up by an empty room or a failed one", async () => {
    const idle = make(), typed = make(), failed = make(), closed = make();
    join(idle.room, "a");
    const f = join(failed.room, "b");
    failed.note.fail = true;
    type(failed.room, f.id, 0, "lost ");
    await failed.room.flush();
    type(closed.room, join(closed.room, "c").id, 0, "kept in the editor ");
    closed.room.close("gone");
    type(typed.room, join(typed.room, "d").id, 0, "stored ");
    const ended = vi.fn(async () => {});
    await closeDatabase(ended);
    expect(ended).toHaveBeenCalled();
    expect(typed.note.body).toBe("stored hello world");
    expect(closed.note.writes).toEqual([]);
    idle.room.close(); typed.room.close();
  });
});

describe("a room made without an engine of its own", () => {
  it("holds a note to the longest it was told", () => {
    const room = new Room("n", "abc", "1", { write: async ({ text }) => ({ markdown: text, eventId: "2" }) }, SLOW, 4);
    const ann = join(room, "ann");
    expect(type(room, ann.id, 3, "de")).toEqual({ ok: false, reason: "too_large" });
    expect(type(room, ann.id, 3, "d")).toMatchObject({ ok: true });
    room.close();
  });
});

describe("saved: how far the editors are told the note holds the room's text", () => {
  it("a save from elsewhere that holds the first of two people's typing says so for that far only", async () => {
    const { room, note } = make("abc");
    const ann = join(room, "ann"), bo = join(room, "bo");
    type(room, ann.id, 3, "d");
    type(room, bo.id, 4, "e");
    await room.external("abcd", "101");
    expect(ann.of("saved")).toEqual([{ kind: "saved", version: 1 }]);
    expect(room.hasPendingEdits()).toBe(true);
    await room.flush();
    expect(note.writes).toEqual([{ author: { actorId: "bo", name: "bo" }, base: "abcd", text: "abcde" }]);
  });

  it("an outside change with nothing waiting is told as saved; with typing waiting it is not", async () => {
    const { room } = make("abc");
    const ann = join(room, "ann");
    await room.external("abc!", "101");
    expect(ann.of("saved")).toEqual([{ kind: "saved", version: 1 }]);
    type(room, ann.id, 0, ">");
    await room.external("abc!?", "102");
    expect(ann.of("saved")).toHaveLength(1);
    expect(room.text).toBe(">abc!?");
  });

  it("the same text from elsewhere is no change: nothing is told and no version is made", async () => {
    const { room } = make("abc");
    const ann = join(room, "ann");
    await room.external("abc", "101");
    expect(room.engine.version).toBe(0);
    expect(ann.frames).toEqual([]);
  });
});

describe("saves made elsewhere: which are taken", () => {
  it("a notice no newer than what the room knows is ignored; a fresh read at that same point is taken; an older read is not", async () => {
    const { room } = make("abc");
    await room.external("seen already", "100");
    await room.external("older", "99");
    expect(room.text).toBe("abc");
    await room.reread("older read", "99");
    expect(room.text).toBe("abc");
    await room.reread("read now", "100");
    expect(room.text).toBe("read now");
    await room.reread("read later", "102");
    await room.external("older than that", "101");
    expect(room.text).toBe("read later");
  });

  it("a room that knows of no save yet takes the first it hears of", async () => {
    const a = make("abc", { eventId: null }), b = make("abc", { eventId: null });
    await a.room.external("told", "1");
    await b.room.reread("read", "1");
    expect([a.room.text, b.room.text]).toEqual(["told", "read"]);
  });

  it("a save that changed nothing does not make the room forget what it knows", async () => {
    const { room, note } = make("abc");
    note.answer = (text) => ({ markdown: text, eventId: null });
    type(room, join(room, "ann").id, 3, "d");
    await room.flush();
    await room.external("an old notice", "99");
    expect(room.text).toBe("abcd");
  });

  it("is taken after a store in flight is done, never in the middle of it", async () => {
    const { room, note } = make("abc");
    const ann = join(room, "ann");
    type(room, ann.id, 3, "d");
    const release = hold(note);
    const stored = room.flush();
    const read = room.reread("an older read", "100"); // older than the save the store is making
    release();
    await Promise.all([stored, read]);
    expect([room.text, room.stored, note.body]).toEqual(["abcd", "abcd", "abcd"]);
  });

  it.each(["external", "reread"] as const)("a closed room takes nothing (%s), also one that closed while it waited for a store", async (how) => {
    const { room, note } = make("abc");
    const ann = join(room, "ann");
    type(room, ann.id, 3, "d");
    const release = hold(note);
    const stored = room.flush();
    const taken = room[how]("from elsewhere", "500");
    room.close("gone");
    release();
    await Promise.all([stored, taken]);
    await room[how]("from elsewhere", "501");
    expect(room.stored).toBe("abcd");
    expect(room.text).toBe("abcd");
  });

  it("the changes the other editor made say where the text went, when they fit the text they were made on", async () => {
    // "abab" from "ab" can be read as "ab" added in front or after: only the save's own changes say which
    const hinted = make("ab"), stale = make("ab"), plain = make("ab");
    const json = ChangeSet.of({ from: 0, insert: "ab" }, 2).toJSON();
    for (const { room } of [hinted, stale, plain]) {
      const ann = join(room, "ann");
      room.setCursor(ann.id, 0, 2, 2);
    }
    await hinted.room.external("abab", "101", { json, before: "ab" });
    await stale.room.external("abab", "101", { json, before: "xy" });
    await plain.room.external("abab", "101");
    expect(hinted.room.cursors()[0]!.anchor).toBe(4);
    expect(stale.room.cursors()[0]!.anchor).toBe(plain.room.cursors()[0]!.anchor);
    expect(plain.room.cursors()[0]!.anchor).toBe(2);
  });
});

describe("a store that meets another writer's text", () => {
  const merging = () => {
    const made = make("abc");
    made.note.answer = (text) => ({ markdown: text + " elsewhere", eventId: "200" });
    const ann = join(made.room, "ann");
    type(made.room, ann.id, 0, ">");
    return { ...made, ann };
  };

  it("when the people cannot be checked first, the room ends without showing anyone the merged words", async () => {
    const { room, ann } = merging();
    room.beforeMergedText = async () => { throw new Error("database away"); };
    await room.flush();
    expect(ann.of("closed")).toEqual([{ kind: "closed", reason: "replaced" }]);
    expect(ann.of("updates").flatMap((f) => f.updates.map((u) => u.client_id))).toEqual([ann.id]);
  });

  it("a room that closed during that check takes the merged words no more", async () => {
    const { room } = merging();
    room.beforeMergedText = async () => { room.close("gone"); };
    await room.flush();
    expect(room.text).toBe(">abc");
  });

  it("an ordinary store does not depend on that check", async () => {
    const { room } = make("abc");
    room.beforeMergedText = async () => { throw new Error("database away"); };
    type(room, join(room, "ann").id, 0, ">");
    await room.flush();
    expect(room.isClosed).toBe(false);
  });
});

describe("a room that has ended", () => {
  it("tells everyone once why, takes nobody and nothing more, and says which way it ended", () => {
    const { room } = make();
    const ann = join(room, "ann");
    const ended = vi.fn();
    room.onClosed = ended;
    expect(room.isClosed).toBe(false);
    room.close("gone");
    room.close("replaced");
    expect(ann.of("closed")).toEqual([{ kind: "closed", reason: "gone" }]);
    expect(ended.mock.calls).toEqual([["gone"]]);
    expect(room.size).toBe(0);
    for (const act of [() => join(room, "bo"), () => room.submit(ann.id, 0, [])]) {
      expect(act).toThrow(expect.objectContaining({ status: 409, message: "room_closed", reason: "gone" }));
    }
    expect(room.setCursor(ann.id, 0, 0, 0)).toBe(false);
  });

  it("closed for good, it stores nothing later by itself", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { room, note } = make("", { timing: { idleFlushMs: 1_000, maxFlushMs: 5_000 } });
    type(room, join(room, "ann").id, 0, "a");
    room.close();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(note.writes).toEqual([]);
  });

  it("closed while a store is under way, what had not been sent to the note is not written afterwards", async () => {
    const { room, note } = make("abc");
    const ann = join(room, "ann"), bo = join(room, "bo");
    type(room, ann.id, 0, "1");
    type(room, bo.id, 0, "2");
    const release = hold(note);
    const stored = room.flush();
    room.close("gone");
    release();
    await stored;
    expect(note.writes).toHaveLength(1);
  });

  it("says it is empty only when nobody is in it and nothing waits, and not once it has ended", async () => {
    const { room } = make("abc");
    const empty = vi.fn();
    room.onEmpty = empty;
    const ann = join(room, "ann");
    type(room, ann.id, 0, "1");
    await room.flush();
    expect(empty).not.toHaveBeenCalled();
    room.close("gone");
    await room.flush();
    expect(empty).not.toHaveBeenCalled();
  });
});

describe("an editor put out for good (seal)", () => {
  it("is told the text the note holds with all it had sent, and nothing from it is taken afterwards", async () => {
    const { room, note } = make("abc");
    const ann = join(room, "ann"), bo = join(room, "bo");
    type(room, ann.id, 3, " mine");
    expect(await room.seal(ann.id)).toBe("abc mine");
    expect(note.body).toBe("abc mine");
    expect(bo.of("participants").at(-1)!.participants.map((p) => p.name)).toEqual(["bo"]);
    expect(await room.handBack(ann.id, room.engine.version, [change(room, 0, "late")])).toBe(false); // though it would fit
    expect(room.text).toBe("abc mine");
    expect(await room.seal(ann.id)).toBe("abc mine"); // asked again, the answer having been lost
  });

  it("can still be answered by a room that closed idle, and not by one that could not store", async () => {
    const idle = make("abc"), broken = make("abc");
    const a = join(idle.room, "ann"), b = join(broken.room, "bo");
    idle.room.close();
    expect(await idle.room.seal(a.id)).toBe("abc");
    broken.note.fail = true;
    type(broken.room, b.id, 0, "x");
    expect(await broken.room.seal(b.id)).toBeNull();
  });

  it("an empty hand-back is answered even when the editor's version is one the room never had", async () => {
    const { room } = make("abc");
    expect(await room.handBack(join(room, "ann").id, 99, [])).toBe(true);
  });
});

describe("a batch sent again", () => {
  it("gets the first answer, for the last two hundred batches", () => {
    const { room } = make("");
    const ann = join(room, "ann");
    const send = (i: number) => type(room, ann.id, i, "x", 0, `k${i}`);
    for (let i = 0; i < 200; i++) send(i);
    expect(room.submit(ann.id, 0, [ChangeSet.of({ from: 0, insert: "x" }, 0)], "k0")).toEqual({ ok: true, repeated: true, version: 1 });
    send(200);
    expect(room.submit(ann.id, 0, [ChangeSet.of({ from: 0, insert: "x" }, 0)], "k0")).not.toHaveProperty("repeated");
    expect(room.text).toBe("x".repeat(201)); // forgotten, it is still not typed twice
  });
});

describe("carets", () => {
  it("are shown to the others, not back to their owner", () => {
    const { room } = make();
    const ann = join(room, "ann"), bo = join(room, "bo");
    expect(room.setCursor(ann.id, 0, 1, 2)).toBe(true);
    expect(bo.of("cursors").at(-1)!.cursors).toEqual([{ client_id: ann.id, version: 0, anchor: 1, head: 2 }]);
    expect(ann.of("cursors")).toEqual([]);
  });

  it("must lie within the text the editor saw, either end, the very end included", () => {
    const { room } = make("hello");
    const ann = join(room, "ann");
    type(room, ann.id, 5, " world");
    expect(room.setCursor(ann.id, 0, 5, 5)).toBe(true);
    expect(room.setCursor(ann.id, 0, 6, 0)).toBe(false);
    expect(room.setCursor(ann.id, 0, 0, 6)).toBe(false);
    expect(room.setCursor(ann.id, 1, 11, 11)).toBe(true);
    expect(room.setCursor(ann.id, 2, 0, 0)).toBe(false); // a version the room has not reached
    expect(room.setCursor("nobody", 1, 0, 0)).toBe(false);
  });

  it("stay put when someone else types or saves right where they are, and move with text put before them", async () => {
    const { room } = make("hello");
    const ann = join(room, "ann"), bo = join(room, "bo");
    room.setCursor(ann.id, 0, 5, 5);
    type(room, bo.id, 5, "!");
    expect(room.cursors()[0]).toMatchObject({ anchor: 5, head: 5 });
    await room.external("> hello!", "101");
    expect(room.cursors()[0]).toMatchObject({ anchor: 7, head: 7 });
  });
});

describe("how much one person may ask", () => {
  it("the frames that carry typing have an event id to reconnect from; the others have none", () => {
    const sent = (frame: CollabFrame) => new TextDecoder().decode(wireOf(frame));
    const two = [{ client_id: "a", changes: [3] }, { client_id: "a", changes: [3] }];
    expect(sent({ kind: "updates", from: 2, updates: two })).toMatch(/\nid: 4\n\n$/); // the version the frame brings the editor to
    expect(sent({ kind: "saved", version: 3 })).toBe('data: {"kind":"saved","version":3}\n\n');
  });

  it("the second's count starts over a second later", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 10_000 });
    const { room } = make();
    const ann = join(room, "ann");
    for (let i = 0; i < ROOM_LIMITS.perSecond.updates; i++) expect(room.allow(ann.id, "updates")).toBe(true);
    expect(room.allow(ann.id, "updates")).toBe(false);
    vi.setSystemTime(10_999);
    expect(room.allow(ann.id, "updates")).toBe(false);
    vi.setSystemTime(11_000);
    expect(room.allow(ann.id, "updates")).toBe(true);
    expect(room.allow("nobody", "updates")).toBe(true); // not this door's to refuse: submit answers not_a_member
  });

  it("exactly the share spent is spent: typing, sending and carets all wait", () => {
    const { room } = make();
    const ann = join(room, "ann");
    collabWork.charge("ann", ROOM_LIMITS.workMsPerSecond);
    expect(room.allow(ann.id, "updates")).toBe(false);
    expect(room.submit(ann.id, 0, [change(room, 0, "x")])).toEqual({ ok: false, reason: "too_old" });
    expect(room.setCursor(ann.id, 0, 0, 0)).toBe(false);
  });

  it("time is counted by the second: later work does not extend it, and a new second starts from nothing", () => {
    collabWork.charge("p", 50, false, 1_000);
    collabWork.charge("p", 20, false, 1_999);
    expect(collabWork.spentBy("p", 1_999)).toBe(70);
    expect(collabWork.spentBy("p", 2_000)).toBe(0);
    collabWork.charge("p", 50, false, 3_000);
    collabWork.charge("p", 5, false, 4_000);
    expect(collabWork.spentBy("p", 4_000)).toBe(5);
    collabWork.charge("q", 5 * ROOM_LIMITS.workMsPerSecond, undefined, 1_000); // unless asked, a dear request holds nobody out longer
    expect(collabWork.spentBy("q", 2_000)).toBe(0);
  });

  it("thousands of other people typing do not give anyone their share back", () => {
    collabWork.charge("busy", 500, false, 1_000);
    for (let i = 0; i <= 5_001; i++) collabWork.charge(`p${i}`, 1, false, 1_500);
    expect(collabWork.spentBy("busy", 1_600)).toBe(500);
  });

  it.each([["ot", false], ["eg-walker", true]] as const)("a caret or a typed batch is charged what it took (%s room)", (engine, held) => {
    for (const act of ["type", "caret"] as const) {
      collabWork.clear();
      const { room } = make("abc", { engine });
      const ann = join(room, "ann");
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => (clock += 3_000));
      if (act === "type") room.submit(ann.id, 0, engine === "ot" ? [change(room, 0, "x")] : [{ id: `${ann.id}:1`, parents: [], ops: [[0, 0, "x"]] }]);
      else room.setCursor(ann.id, 0, 0, 0);
      vi.restoreAllMocks();
      expect(collabWork.spentBy("ann"), act).toBe(3_000);
      // in an experimental-engine room a request that dear keeps its sender out longer than the second
      expect(collabWork.spentBy("ann", Date.now() + 5_000) > 0, act).toBe(held);
    }
  });
});
