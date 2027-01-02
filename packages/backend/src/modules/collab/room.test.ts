import { beforeEach, describe, expect, it } from "vitest";
import { ChangeSet } from "@codemirror/state";
import { collabWork, Room, wireOf, type Person, type RoomStore } from "./room.js";
import { ROOM_LIMITS } from "./limits.js";
import { createRoomEngine } from "./engine.js";
import type { CollabEngineKind } from "../../services/collabFlag.js";
import { editsOfChanges } from "@onden/markdown/replay";
import { verifiedEditorChanges } from "../../services/blockAnchors/index.js";
import { CollabEditorSim } from "../../test/helpers/collabEditor.js";
import { mergeBody } from "../../services/eventLog/bodyMergeMoves.js";
import { TIMING_SLACK } from "../../test/helpers/timingSlack.js";

type Write = { author: Person; base: string; text: string; changes: ChangeSet };

/** A note: its stored body and the writes made to it. `merge` stands for a save that met a change the room had not heard of. */
type FakeNote = {
  body: string; eventId: number; writes: Write[]; fail: boolean; merge: null | ((text: string) => string);
  store: RoomStore; saveElsewhere(text: string): string;
};
function fakeNote(initial: string): FakeNote {
  const note: FakeNote = {
    body: initial, eventId: 100, writes: [], fail: false, merge: null,
    store: {
      async write({ author, base, text, changes }) {
        if (note.fail) throw new Error("author may no longer write");
        note.writes.push({ author, base, text, changes });
        note.body = note.merge ? note.merge(text) : text;
        note.eventId++;
        return { markdown: note.body, eventId: String(note.eventId) };
      },
    },
    /** Another path saves the note (an AI edit, a ticked task). */
    saveElsewhere(text: string) { note.body = text; note.eventId++; return String(note.eventId); },
  };
  return note;
}
const slow = { idleFlushMs: 60_000, maxFlushMs: 60_000 };
/** Every test below runs once per merge engine. */
let kind: CollabEngineKind = "ot";
const engineOf = (text: string) => createRoomEngine(kind, text, { maxLength: Number.MAX_SAFE_INTEGER });
const roomOf = (note: ReturnType<typeof fakeNote>) => new Room("n", note.body, String(note.eventId), note.store, slow, Number.MAX_SAFE_INTEGER, engineOf(note.body));
const drain = (...clients: CollabEditorSim[]) => { for (const c of clients) while (c.deliver()); };
/** `changes` to the room's current text as this editor's engine sends them, for the tests that hand the room a batch themselves. */
function sent(room: Room, clientId: string, changes: ChangeSet): unknown {
  const history = room.engine.history();
  if (!history) return changes;
  const ranges: { from: number; to: number; insert: string }[] = [];
  changes.iterChanges((from, to, _a, _b, inserted) => { ranges.push({ from, to, insert: inserted.toString() }); });
  // (the room's log, not its window: the window starts anew now and then)
  const n = room.engine.since(0)!.filter((u) => u.clientID === clientId).length + 1;
  const parents = history.edits.length > 0 ? [history.edits.at(-1)!.id] : history.heads;
  return { id: `${clientId}:${n}`, parents, ops: editsOfChanges(ranges, room.engine.doc) };
}
function sync(...clients: CollabEditorSim[]) {
  // Everyone sends what they have and takes what the room says, until nothing moves.
  for (let round = 0; round < 10; round++) {
    let moved = false;
    for (const c of clients) {
      const batch = c.nextBatch();
      if (batch) { c.room.submit(c.clientId, batch.version, batch.changes, batch.key); c.answered(); moved = true; }
      while (c.deliver()) moved = true;
    }
    if (!moved) return;
  }
}

// A record of typing starts only at a text the note holds (@onden/markdown StoredWindow), and editors learn which from the `saved` frame.
describe("what a saved frame says a record of typing may start at", () => {
  beforeEach(() => { kind = "eg-walker"; collabWork.clear(); });

  it("not a version a change from outside came after: the note holds that change too", async () => {
    const note = fakeNote("one\ntwo\n");
    const room = roomOf(note);
    const frames: unknown[] = [];
    const ann = room.join({ actorId: "ann", name: "ann", tokenId: undefined }, true, (f) => { if (f.kind === "saved") frames.push(f); }).member.client_id;
    const bo = room.join({ actorId: "bo", name: "bo", tokenId: undefined }, true, () => {}).member.client_id;
    room.submit(ann, 0, [sent(room, ann, ChangeSet.of({ from: 0, insert: "A" }, 8))]);
    room.submit(bo, 1, [sent(room, bo, ChangeSet.of({ from: 9, insert: "B" }, 9))]);
    await room.external(note.body = "one\nX\ntwo\n", note.saveElsewhere("one\nX\ntwo\n"));
    // the note now holds ann's typing and the outside line, and not bo's
    await room.external("Aone\nX\ntwo\n", note.saveElsewhere("Aone\nX\ntwo\n"));
    expect(frames).toEqual([{ kind: "saved", version: 1 }]);
    await room.flush();
    expect(frames.at(-1)).toMatchObject({ start: true });
  });
});

describe("what a joiner is told while typing waits to be stored", () => {
  beforeEach(() => { kind = "eg-walker"; collabWork.clear(); });

  it("where a record may start, in a field apart from `typing`, which says the note holds the text", async () => {
    const note = fakeNote("one\n");
    const room = roomOf(note);
    const join = (name: string) => room.join({ actorId: name, name, tokenId: undefined }, true, () => {});
    const ann = join("ann").member.client_id;
    room.submit(ann, 0, [sent(room, ann, ChangeSet.of({ from: 0, insert: "A" }, 4))]);
    const early = join("bo");
    expect(early.typing).toBeUndefined();
    expect((early.typing_unstored!.start as { base: string }).base).toBe("one\n");
    await room.flush();
    const late = join("cy");
    expect(late.typing_unstored).toBeUndefined();
    expect(late.typing).toBeDefined();
  });
});

describe.each(["ot", "eg-walker"] as const)("room, engine %s", (of) => {
  beforeEach(() => { kind = of; });

  // each person's share of the server's time is counted over the whole process: every test starts with nobody having spent any
  beforeEach(() => { collabWork.clear(); });

  it("a word deleted in the room stays deleted when a save from outside changed both sides of it", async () => {
    const note = fakeNote("今天要買牛奶和麵包");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room);
    a.type("今天要買".length, "", "牛奶".length);
    const saved = "今天要先買牛奶麵包";
    await room.external(saved, note.saveElsewhere(saved));
    sync(a);
    expect(room.text).toBe("今天要先買麵包");
    expect(a.text).toBe(room.text);
  });

  it("two people type at once and end with the same text, which is then stored under each name", async () => {
    const note = fakeNote("one two three");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
    a.type(0, "A: ");
    b.type(13, " (bo)");
    sync(a, b);
    expect(a.text).toBe(b.text);
    expect(a.text).toBe(room.text);
    await room.flush();
    expect(note.body).toBe(room.text);
    expect(note.writes.map((w) => w.author.name)).toEqual(["ann", "bo"]);
    // Each save is the text the one before left, so history is a chain of single-author steps.
    expect(note.writes[0]!.base).toBe("one two three");
    expect(note.writes[1]!.base).toBe(note.writes[0]!.text);
  });

  it("keeps one person's consecutive typing in one save", async () => {
    const note = fakeNote("");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room);
    for (const ch of "hello") { a.type(a.state.doc.length, ch); sync(a); }
    await room.flush();
    expect(note.writes).toHaveLength(1);
    expect(note.writes[0]!.author.name).toBe("ann");
    expect(note.body).toBe("hello");
  });

  // The edit log (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2.10) records a room's save as typed only when the
  // ChangeSet it hands over takes the stored base exactly to the saved text, the same check an editor's ordinary save passes.
  it("every store hands over the ChangeSet that takes its base exactly to its text, as an editor's save does", async () => {
    const note = fakeNote("one two three");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
    a.type(0, "A: "); b.type(13, " (bo)"); sync(a, b);
    a.type(a.state.doc.length, " end"); sync(a, b);
    await room.flush();
    expect(note.writes.length).toBeGreaterThan(1);
    for (const w of note.writes) expect(verifiedEditorChanges(w.changes.toJSON(), w.base, w.text)).not.toBeNull();
  });

  it("lets a reader see the text but refuses what a reader sends", () => {
    const note = fakeNote("read me");
    const room = roomOf(note);
    const writer = new CollabEditorSim("w", room), reader = new CollabEditorSim("r", room, false);
    writer.type(7, "!");
    sync(writer);
    drain(reader);
    expect(reader.text).toBe("read me!");
    reader.type(0, "x");
    const batch = reader.nextBatch()!;
    expect(room.submit(reader.clientId, batch.version, batch.changes)).toMatchObject({ ok: false, reason: "read_only" });
    expect(room.text).toBe("read me!");
  });

  it("answers a resent batch (a lost answer) with the same answer and adds nothing", () => {
    const note = fakeNote("abc");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room);
    a.type(3, "d");
    const batch = a.nextBatch()!;
    const first = room.submit(a.clientId, batch.version, batch.changes, batch.key);
    const again = room.submit(a.clientId, batch.version, batch.changes, batch.key);
    expect(first).toMatchObject({ ok: true });
    expect(again).toMatchObject({ ok: true, repeated: true });
    expect(room.text).toBe("abcd");
    expect(room.engine.version).toBe(1);
  });

  describe("a save made somewhere else (AI, a ticked task, a device without the room)", () => {
    it("reaches the people in the room and is not overwritten by the room's next store", async () => {
      const note = fakeNote("- [ ] buy milk\n\nnotes here");
      const room = roomOf(note);
      const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
      a.type(a.state.doc.length, " and more");
      sync(a, b);
      // The task is ticked from another path, while ann's typing is not stored yet.
      const eventId = note.saveElsewhere("- [x] buy milk\n\nnotes here");
      await room.external(note.body, eventId);
      sync(a, b);
      expect(a.text).toBe("- [x] buy milk\n\nnotes here and more");
      expect(b.text).toBe(a.text);
      await room.flush();
      expect(note.body).toBe("- [x] buy milk\n\nnotes here and more");
      // ann's save began from the ticked text: it did not put the box back.
      expect(note.writes).toHaveLength(1);
      expect(note.writes[0]!.base).toBe("- [x] buy milk\n\nnotes here");
    });

    it("is taken once, even when its notice arrives again or after the room already read it in a store", async () => {
      const note = fakeNote("abc");
      const room = roomOf(note);
      const a = new CollabEditorSim("ann", room);
      const e1 = note.saveElsewhere("abcX");
      await room.external(note.body, e1);
      await room.external(note.body, e1);
      sync(a);
      expect(a.text).toBe("abcX");
      expect(room.engine.version).toBe(1);
    });

    it("rechecks the audience after a save before sharing words merged in from elsewhere", async () => {
      const note = fakeNote("abc");
      const room = roomOf(note);
      const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
      a.type(0, "1 ");
      sync(a, b);
      note.merge = text => text + " outside";
      room.beforeMergedText = async () => { room.remove(b.clientId, "removed"); };
      await room.flush();
      drain(a, b);
      expect(a.text).toBe("1 abc outside");
      expect(b.text).toBe("1 abc");
      expect(room.memberOf(b.clientId)).toBeFalsy();
    });

    it("a store that met a change the room did not know merges it in for everybody", async () => {
      const note = fakeNote("alpha\nbeta");
      const room = roomOf(note);
      const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
      a.type(0, "1 ");
      sync(a, b);
      // The note changed in the database before the room heard of it; the save returns the merged body.
      note.merge = (text) => `${text}\nfrom elsewhere`;
      await room.flush();
      note.merge = null;
      sync(a, b);
      expect(a.text).toBe("1 alpha\nbeta\nfrom elsewhere");
      expect(b.text).toBe(a.text);
      expect(room.stored).toBe(a.text);
    });
  });

  it("a save of what the room already has (someone who left saved their editor's text the ordinary way) is not applied twice", async () => {
    const note = fakeNote("abc");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
    a.type(3, "X");
    sync(a, b);
    b.type(a.state.doc.length, "Y");
    sync(a, b);
    // bo's editor showed "abcXY" and was saved as an ordinary save while the room had not stored anything yet
    const eventId = note.saveElsewhere("abcXY");
    await room.external(note.body, eventId);
    sync(a, b);
    expect(a.text).toBe("abcXY");
    expect(b.text).toBe("abcXY");
    expect(room.stored).toBe("abcXY");
    expect(room.hasPendingEdits()).toBe(false);
    await room.flush();
    expect(note.writes).toEqual([]); // nothing left to write
  });

  it("when someone leaves, the others' carets stay", () => {
    const room = roomOf(fakeNote("hello world"));
    const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room), c = new CollabEditorSim("cy", room);
    drain(a, b, c);
    room.setCursor(b.clientId, 0, 2, 5);
    room.setCursor(c.clientId, 0, 6, 8);
    room.leave(b.clientId);
    const last = [...a.inbox].reverse().find((f) => f.kind === "cursors");
    expect(last).toMatchObject({ kind: "cursors", cursors: [{ client_id: c.clientId }] });
  });

  it("a stream that closes late does not silence the one that replaced it", () => {
    const room = roomOf(fakeNote("abc"));
    const a = new CollabEditorSim("ann", room);
    const got: string[] = [];
    const first = (f: { kind: string }) => { got.push(`1:${f.kind}`); };
    const second = (f: { kind: string }) => { got.push(`2:${f.kind}`); };
    room.attach(a.clientId, first);
    room.attach(a.clientId, second);
    expect(room.detach(a.clientId, first)).toBe(false); // the old one closing late changes nothing
    a.type(3, "!");
    room.submit(a.clientId, 0, [a.nextBatch()!.changes[0]!]);
    expect(got).toContain("2:updates");
    expect(room.detach(a.clientId, second)).toBe(true);
  });

  it("takes only so many people, and only so many requests a second", () => {
    const room = roomOf(fakeNote("abc"));
    for (let i = 0; i < ROOM_LIMITS.members; i++) room.join({ actorId: `p${i}`, name: `p${i}`, tokenId: undefined }, true, () => {});
    expect(() => room.join({ actorId: "late", name: "late", tokenId: undefined }, true, () => {})).toThrow(/room_full/);
    const id = room.participants()[0]!.client_id;
    const results = Array.from({ length: ROOM_LIMITS.perSecond.cursor + 5 }, () => room.allow(id, "cursor"));
    expect(results.filter(Boolean)).toHaveLength(ROOM_LIMITS.perSecond.cursor);
  });

  it("ends the room, telling everyone, when a person's save is refused; typing stays in the editors", async () => {
    const note = fakeNote("abc");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
    a.type(3, "d");
    sync(a, b);
    note.fail = true;
    await room.flush();
    drain(a, b);
    expect(a.closed).toBe("save_refused");
    expect(b.closed).toBe("save_refused");
    expect(room.isClosed).toBe(true);
    expect(a.text).toBe("abcd");
    expect(note.body).toBe("abc");
  });

  it("stores what is left when the last person leaves, then says it is empty", async () => {
    const note = fakeNote("abc");
    const room = roomOf(note);
    let empty = 0;
    room.onEmpty = () => { empty++; };
    const a = new CollabEditorSim("ann", room);
    a.type(3, "!");
    sync(a);
    room.leave(a.clientId);
    await room.flush();
    expect(note.body).toBe("abc!");
    expect(empty).toBe(1);
  });

  it("tells the editor its text is stored (saved) only once the store is done", async () => {
    const note = fakeNote("abc");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room);
    a.type(3, "!");
    sync(a);
    expect(a.saved).toBe(-1);
    await room.flush();
    drain(a);
    expect(a.saved).toBe(room.engine.version);
  });

  it("moves a caret over what is typed, and shows it to the others", () => {
    const note = fakeNote("hello world");
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room);
    drain(a, b);
    expect(room.setCursor(b.clientId, 0, 6, 11)).toBe(true); // bo has "world" selected
    a.type(0, ">> ");
    sync(a, b);
    const seen = room.cursors().find((c) => c.client_id === b.clientId)!;
    expect(room.text.slice(seen.anchor, seen.head)).toBe("world");
    expect(room.setCursor(b.clientId, 0, 999, 999)).toBe(false); // beyond the text
  });

  it("gives each person a colour, the same one for the same person's second tab", () => {
    const room = roomOf(fakeNote("x"));
    const a = new CollabEditorSim("ann", room), b = new CollabEditorSim("bo", room), a2 = new CollabEditorSim("ann", room);
    const slots = new Map(room.participants().map((p) => [p.client_id, p.slot]));
    expect(slots.get(a.clientId)).not.toBe(slots.get(b.clientId));
    expect(slots.get(a2.clientId)).toBe(slots.get(a.clientId));
  });

  it("a person who left, or never joined, cannot send", () => {
    const room = roomOf(fakeNote("abc"));
    const a = new CollabEditorSim("ann", room);
    a.type(3, "d");
    const batch = a.nextBatch()!;
    room.leave(a.clientId);
    expect(room.submit(a.clientId, batch.version, batch.changes)).toMatchObject({ ok: false, reason: "not_a_member" });
    expect(room.submit("c999", 0, [ChangeSet.empty(3)])).toMatchObject({ ok: false, reason: "not_a_member" });
  });
  describe("what is typed and not stored yet is bounded", () => {
    // a change of `inserts` one-character inserts spread over the text: 2 × inserts sections
    // (`n` shifts them: inserts next to the ones of the batch before would join them into one section when the two are composed)
    const scattered = (len: number, inserts: number, n = 0) => ChangeSet.of(Array.from({ length: inserts }, (_, i) => ({ from: i * 8 + ((n * 3) % 7) + 1, insert: i % 40 === 0 ? "\n" : "x" })), len);

    it("a stretch past what one may be kept as is stored at once, and the next typing starts a new one", async () => {
      const note = fakeNote(("a".repeat(59) + "\n").repeat(400)); // 24,000 characters
      const room = roomOf(note);
      const a = room.join({ actorId: "ann", name: "ann", tokenId: undefined }, true, () => {});
      let len = note.body.length, version = 0;
      const per = ROOM_LIMITS.batchSections / 2 - 10;
      // three batches fill one stretch past its limit; the fourth finds it full
      for (let n = 0; n < 4; n++) {
        collabWork.clear(); // (this test is about what is not stored: on a loaded machine these batches take more than the person's share of a second)
        expect(room.submit(a.member.client_id, version, [sent(room, a.member.client_id, scattered(len, per, n))])).toMatchObject({ ok: true });
        len += per; version++;
      }
      await room.flush(); // (the store the full stretch started, and anything after it)
      expect(note.writes.length).toBeGreaterThanOrEqual(2); // the full stretch, then the typing after it: not one stretch grown without end
      expect(note.body).toBe(room.text);
      for (const w of note.writes) expect(verifiedEditorChanges(w.changes.toJSON(), w.base, w.text)).not.toBeNull();
    });

    it("when the store does not keep up, typing waits for it: a batch is refused as too far behind, placed nowhere, and taken again once the room stored", async () => {
      const note = fakeNote(("a".repeat(59) + "\n").repeat(400));
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      const write = note.store.write;
      note.store.write = async (w) => { await held; return write(w); }; // the database is slow
      const room = roomOf(note);
      const a = room.join({ actorId: "ann", name: "ann", tokenId: undefined }, true, () => {});
      let len = note.body.length, version = 0;
      const per = ROOM_LIMITS.batchSections / 2 - 10;
      let refused = false;
      const started = performance.now();
      for (let n = 0; n < 60 && !refused; n++) {
        collabWork.clear(); // (this test is about what is not stored; the person's share of the time is the test below)
        const result = room.submit(a.member.client_id, version, [sent(room, a.member.client_id, scattered(len, per, n))]);
        if (result.ok) { len += per; version++; } else { expect(result.reason).toBe("too_old"); refused = true; }
      }
      expect(refused).toBe(true);
      expect(performance.now() - started).toBeLessThan(3_000 * TIMING_SLACK); // every batch cost its own sections and at most one stretch's, never all that is pending
      collabWork.clear();
      const text = room.text;
      expect(room.submit(a.member.client_id, version, [sent(room, a.member.client_id, scattered(len, 10))])).toMatchObject({ ok: false, reason: "too_old" });
      expect(room.text).toBe(text);
      release();
      await room.flush();
      collabWork.clear();
      expect(note.body).toBe(room.text);
      expect(room.submit(a.member.client_id, version, [sent(room, a.member.client_id, scattered(len, 10))])).toMatchObject({ ok: true });
    });
  });
  it("a person whose typing took its share of the server's time this second is refused until the second is over, in every editor they have; others type on", () => {
    const note = fakeNote("hello");
    const room = roomOf(note);
    // (people of this test only: the time is counted per person over every room of the process, and other tests here type heavily)
    const one = room.join({ actorId: "busy-person", name: "busy", tokenId: undefined }, true, () => {}), two = room.join({ actorId: "busy-person", name: "busy", tokenId: undefined }, true, () => {});
    const other = room.join({ actorId: "calm-person", name: "calm", tokenId: undefined }, true, () => {});
    expect(room.allow(one.member.client_id, "updates")).toBe(true);
    // typing is charged what it took
    room.submit(one.member.client_id, 0, [sent(room, one.member.client_id, ChangeSet.of({ from: 5, insert: "!" }, 5))]);
    expect(collabWork.spentBy("busy-person")).toBeGreaterThan(0);
    collabWork.charge("busy-person", ROOM_LIMITS.workMsPerSecond); // (as many heavy batches would)
    expect(room.allow(one.member.client_id, "updates")).toBe(false);
    expect(room.allow(two.member.client_id, "updates")).toBe(false);
    // and typing that is already past the door (requests that arrived together) is refused where it is placed
    const text = room.text;
    expect(room.submit(two.member.client_id, 1, [ChangeSet.of({ from: 0, insert: "late" }, 6)])).toMatchObject({ ok: false, reason: "too_old" });
    expect(room.text).toBe(text);
    expect(room.allow(one.member.client_id, "cursor")).toBe(false);
    expect(room.allow(other.member.client_id, "updates")).toBe(true);
    expect(collabWork.spentBy("busy-person", Date.now() + 1_001)).toBe(0); // the next second starts clean
  });
  it("in an engine B room, one request that took several seconds' share keeps its sender out that long, not only until the next second", () => {
    const now = Date.now(), share = ROOM_LIMITS.workMsPerSecond;
    collabWork.charge("slow-batch", 5 * share, true, now);
    expect(collabWork.spentBy("slow-batch", now + 4_900)).toBeGreaterThanOrEqual(share);
    expect(collabWork.spentBy("slow-batch", now + 5_001)).toBe(0);
    // an engine A room, the default, asks for no such thing: the next second starts clean
    collabWork.charge("a-room", 5 * share, false, now);
    expect(collabWork.spentBy("a-room", now + 1_001)).toBe(0);
  });
  it("a frame is written once for all the streams it goes down, by the time the typing that caused it is answered", () => {
    const note = fakeNote("hello");
    const room = roomOf(note);
    const got: object[] = [];
    const a = room.join({ actorId: "writer", name: "writer", tokenId: undefined }, true, () => {});
    for (let n = 0; n < 5; n++) room.join({ actorId: `watcher${n}`, name: "w", tokenId: undefined }, false, (f) => { if (f.kind === "updates") got.push(f); });
    const batch = sent(room, a.member.client_id, ChangeSet.of({ from: 5, insert: "!" }, 5));
    const stringify = JSON.stringify;
    let written = 0;
    JSON.stringify = ((...args: Parameters<typeof stringify>) => { written++; return stringify(...args); }) as typeof JSON.stringify;
    try {
      room.submit(a.member.client_id, 0, [batch]);
      expect(written).toBe(1); // during the submit: counted in the writer's time
      expect(got).toHaveLength(5);
      const wires = got.map((f) => wireOf(f as never)); // what each stream sends
      expect(written).toBe(1);
      expect(new Set(wires).size).toBe(1);
      const packet = new TextDecoder().decode(wires[0]);
      expect(packet.endsWith("\nid: 1\n\n")).toBe(true);
      expect(JSON.parse(packet.split("\n")[0]!.slice(6))).toMatchObject({ kind: "updates", from: 0 });
    } finally { JSON.stringify = stringify; }
  });

  it("a save from elsewhere that arrives while typing is unstored still ends with the editors told the note holds all of it", async () => {
    const note = fakeNote("one");
    const room = roomOf(note);
    const saved: number[] = [];
    const a = new CollabEditorSim("ann", room);
    room.join({ actorId: "bo", name: "bo", tokenId: undefined }, true, (frame) => { if (frame.kind === "saved") saved.push(frame.version); });
    a.type(3, " typed");
    sync(a);
    await room.external("elsewhere\none", note.saveElsewhere("elsewhere\none"));
    await room.flush();
    // the outside change is a version no stored stretch ends at: an editor that holds it waits to be told of it
    expect(saved.at(-1)).toBe(room.engine.version);
    expect(note.body).toBe(room.text);
  });
});

// An editor that lost the room hands back what it had not seen confirmed (lib/data/roomLeave.ts in the frontend): whatever the
// room had already taken or stored, the note has each thing once. Saving the page's text the ordinary way instead put "oen"
// and "one" both in the note, whether or not the room had stored.
describe.each(["ot", "eg-walker"] as const)("an editor gives back what it had when it lost the room, engine %s", (of) => {
  beforeEach(() => { kind = of; collabWork.clear(); });
  /** Everything this editor has that the room has not confirmed to it, as its engine sends it (it took no frame). */
  const list = (editor: CollabEditorSim) => { editor.inFlight = null; return editor.nextBatch()!.changes; };
  const lost = (saved: boolean) => {
    const note = fakeNote("hello");
    // the note's save merges as updateNode does
    note.store = { async write({ base, text }) { note.body = mergeBody(base, text, note.body).merged; return { markdown: note.body, eventId: String(++note.eventId) }; } };
    const room = roomOf(note);
    const a = new CollabEditorSim("ann", room);
    a.type(5, " oen");
    const sent = a.nextBatch()!;
    room.submit(a.clientId, sent.version, sent.changes); // taken; the answer and the frame are lost
    return { note, room, a, sent, saved };
  };
  for (const saved of [true, false]) {
    for (const closed of [false, true]) {
      if (closed && !saved) continue; // a room never closes idle with typing not stored
      it(`${saved ? "after" : "before"} the room stored it${closed ? ", the room since closed idle" : ""}: the corrected word stands once`, async () => {
        const { note, room, a, sent } = lost(saved);
        if (saved) await room.flush();
        a.type(7, "ne", 2); // corrects "oen" to "one" while cut off
        if (closed) { room.leave(a.clientId); room.close("idle"); }
        const changes = list(a);
        expect(await room.handBack(a.clientId, sent.version, changes)).toBe(true);
        expect(note.body).toBe("hello one");
        // the answer was lost: asked again it adds nothing
        expect(await room.handBack(a.clientId, sent.version, changes)).toBe(true);
        expect(note.body).toBe("hello one");
      });
    }
  }
  // A room that closed idle and then cannot store a hand-back ends there: the request is answered (false, so the editor reads
  // the note itself) instead of the room trying the same save again and again.
  it("a room closed idle whose store fails answers that it cannot tell, and stores nothing more", async () => {
    const { note, room, a, sent } = lost(true);
    await room.flush();
    room.leave(a.clientId);
    room.close("idle");
    let tries = 0;
    note.store.write = async () => { tries++; await new Promise((r) => setTimeout(r, 1)); throw new Error("the database is not there"); };
    a.type(7, "ne", 2);
    const answer = await Promise.race([
      room.handBack(a.clientId, sent.version, list(a)),
      new Promise<"no answer">((r) => setTimeout(r, 300, "no answer")),
    ]);
    expect(answer).toBe(false);
    expect(tries).toBe(1);
    // asked again, the room that failed cannot tell either, and tries nothing
    expect(await room.handBack(a.clientId, sent.version, sent.changes)).toBe(false);
    expect(tries).toBe(1);
  });
  // Two lists under one id, of the same length, with another last entry (only a broken sender could make them: one page
  // adds to an id's list). Counting alone answered "stored" for words the room never had. Engine A only: engine B knows an
  // entry by its id, which nothing but the page that made it uses.
  if (of === "ot") for (const stored of [true, false]) it(`a list with another last entry than the room took is never answered stored (${stored ? "after" : "before"} the store)`, async () => {
    const { note, room, a, sent } = lost(false);
    const more = ChangeSet.of({ from: 0, insert: "A " }, 9);
    expect(await room.handBack(a.clientId, sent.version, [...sent.changes, more])).toBe(true);
    if (stored) await room.flush();
    const other = ChangeSet.of({ from: 0, insert: "B " }, 9);
    expect(await room.handBack(a.clientId, sent.version, [...sent.changes, other])).toBe(false);
    expect(room.submit(a.clientId, sent.version, [...sent.changes, other])).toMatchObject({ ok: false, reason: "bad_changes" });
    expect(note.body).toBe("A hello oen");
    // the list it did take is still known for what it is
    expect(await room.handBack(a.clientId, sent.version, [...sent.changes, more])).toBe(true);
    expect(note.body).toBe("A hello oen");
  });
  it("a room made after a restart cannot tell what an editor of the one before had, and places nothing", async () => {
    const { note, room, a, sent } = lost(false);
    await room.flush();
    room.close("replaced");
    const next = roomOf(note);
    const other = new CollabEditorSim("bo", next);
    expect(other.clientId).not.toBe(a.clientId);
    expect(await next.handBack(a.clientId, sent.version, sent.changes)).toBe(false);
    expect(note.body).toBe("hello oen");
  });
  // Moved over someone else's typing, the entry the room holds still reads as the one sent: no false refusal.
  it("an entry placed over another person's typing is still known when sent again", async () => {
    const { note, room, a, sent } = lost(false);
    const b = new CollabEditorSim("bo", room);
    b.type(0, "> ");
    const theirs = b.nextBatch()!;
    room.submit(b.clientId, theirs.version, theirs.changes);
    a.type(0, "A ");
    const changes = list(a);
    expect(await room.handBack(a.clientId, sent.version, changes)).toBe(true);
    expect(await room.handBack(a.clientId, sent.version, changes)).toBe(true);
    expect(note.body.split("A ").length).toBe(2);
    expect(note.body.split("oen").length).toBe(2);
  });
  it("says it cannot tell for a client it never issued, and for a room that failed", async () => {
    const { note, room, a, sent } = lost(false);
    expect(await room.handBack("c9-none", sent.version, sent.changes)).toBe(false);
    note.store.write = async () => { throw new Error("refused"); };
    expect(await room.handBack(a.clientId, sent.version, sent.changes)).toBe(false);
  });
});
