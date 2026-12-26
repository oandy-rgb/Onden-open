// Engine B (Eg-walker): every copy holds the same text, it is the text the replay engine (services/bodyReplay) computes from the same edits, and a
// client that sends something broken or expensive is refused with nothing placed.

import { describe, expect, it, vi } from "vitest";
import { Replica, REPLICA_LIMITS, type EditOp, type LiveEdit } from "@onden/markdown/replay";
import { Sequence, type TextRun } from "../../../../markdown/src/replay/sequence.js";
import { replayMerge } from "../../services/bodyReplay/index.js";
import { applyBodyEditOps } from "../../spine/bodyEditOps.js";
import { PROPS_SEED } from "../../test/helpers/propsConfig.js";
import { createRoomEngine } from "./engine.js";
import { ROOM_LIMITS } from "./limits.js";

function prng(seed: number) {
  let a = seed >>> 0;
  return (n: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

/** The same edits, keyed the way the stored edit log is, through the replay engine. */
function replayed(base: string, edits: readonly LiveEdit[]): string {
  const key = (id: string) => `s:${id}:0`;
  const result = replayMerge(
    { base: { key: "g:base", text: base }, edits: edits.map((e) => ({ key: key(e.id), parents: e.parents.length ? e.parents.map(key) : ["g:base"], ops: e.ops })) },
    { steps: 1_000_000, characters: 10_000_000 },
  );
  if (!result.ok) throw new Error(result.reason);
  return result.text;
}

const WORDS = ["a", "b ", "中", "ㄅ", "\n", "😀", "- [ ] "];

/** One random edit of `text` that cuts no character in half. */
function randomOps(text: string, rnd: (n: number) => number): EditOp[] {
  const chars = [...text];
  const at = rnd(chars.length + 1);
  const del = rnd(4) === 0 ? Math.min(1 + rnd(3), chars.length - at) : 0;
  const insert = del > 0 && rnd(2) === 0 ? "" : WORDS[rnd(WORDS.length)]!;
  return [[chars.slice(0, at).join("").length, chars.slice(at, at + del).join("").length, insert]];
}

/** Writers who type into their own copies and hear from one room late; every copy must end where the room does. */
function session(seed: number, writers: number, steps: number): { base: string; log: LiveEdit[]; texts: string[] } {
  const rnd = prng(seed);
  const base = "one\ntwo 中文 😀\n";
  const empty = { base, heads: [], edits: [] };
  const room = { replica: new Replica(empty), text: base, log: [] as LiveEdit[] };
  const people = Array.from({ length: writers }, (_, i) => ({ id: `c${i + 1}`, replica: new Replica(empty, { follower: true }), text: base, heard: 0, unsent: [] as LiveEdit[], made: 0 }));
  const follow = (ops: EditOp[], text: string) => applyBodyEditOps(text, ops)!;
  const send = (p: (typeof people)[number]) => {
    for (const edit of p.unsent.splice(0)) {
      const result = room.replica.add([edit]);
      expect(result, `seed ${seed}: ${JSON.stringify(result)}`).toMatchObject({ ok: true });
      if (result.ok) room.text = follow(result.ops[0]!, room.text);
      room.log.push(edit);
    }
  };
  const hear = (p: (typeof people)[number], upTo: number) => {
    for (; p.heard < upTo; p.heard++) {
      const edit = room.log[p.heard]!;
      if (edit.id.startsWith(`${p.id}:`)) continue;
      const result = p.replica.add([edit]);
      expect(result, `seed ${seed}: ${JSON.stringify(result)}`).toMatchObject({ ok: true });
      if (result.ok) p.text = follow(result.ops[0]!, p.text);
    }
  };
  for (let step = 0; step < steps; step++) {
    const p = people[rnd(writers)]!;
    const roll = rnd(10);
    if (roll < 4) {
      const edit: LiveEdit = { id: `${p.id}:${++p.made}`, parents: p.replica.heads, ops: randomOps(p.text, rnd) };
      if (edit.ops[0]![1] === 0 && edit.ops[0]![2] === "") { p.made--; continue; }
      expect(p.replica.add([edit])).toMatchObject({ ok: true });
      p.text = follow(edit.ops, p.text);
      p.unsent.push(edit);
    } else if (roll < 7) send(p);
    else hear(p, p.heard + rnd(room.log.length - p.heard + 1));
    // nobody falls further behind than the room lets an edit reach back
    for (const other of people) if (room.log.length - other.heard > 100) { send(other); hear(other, room.log.length); }
  }
  for (const p of people) send(p);
  for (const p of people) hear(p, room.log.length);
  return { base, log: room.log, texts: [room.text, ...people.map((p) => p.text)] };
}

describe("engine B: random concurrent histories", () => {
  it("the room, every writer and the replay engine end with the same text", () => {
    for (let i = 0; i < Number(process.env.SEEDS ?? 100); i++) {
      const { base, log, texts } = session(PROPS_SEED + i, 2 + (i % 3), 250);
      expect(new Set(texts), `seed ${PROPS_SEED + i}`).toEqual(new Set([replayed(base, log)]));
    }
  }, 120_000);

  it("a long history, past the point where each copy moves its window forward, ends the same", () => {
    const { base, log, texts } = session(PROPS_SEED, 3, 9_000);
    expect(log.length).toBeGreaterThan(2_000);
    expect(new Set(texts)).toEqual(new Set([replayed(base, log)]));
  }, 120_000);
});

const edit = (id: string, parents: string[], ...ops: EditOp[]): LiveEdit => ({ id, parents, ops });

// A refused batch is taken back step by step, not replayed away, so what it leaves behind must be nothing at all.
describe("engine B: a refused batch leaves no trace", () => {
  it("a copy that refused batches of every kind, half way through, goes on exactly like one that never saw them", () => {
    let undone = 0;
    for (let i = 0; i < Number(process.env.SEEDS ?? 40); i++) {
      const seed = PROPS_SEED + i, rnd = prng(seed);
      const { base, log } = session(seed, 2 + (i % 3), 250);
      const empty = { base, heads: [], edits: [] };
      const tried = new Replica(empty), clean = new Replica(empty);
      for (let at = 0; at < log.length; ) {
        const batch = log.slice(at, at + 1 + rnd(12));
        at += batch.length;
        const kind = rnd(3), work = tried.work;
        const bad = kind === 0
          ? tried.add([...batch, edit("z:1", [batch.at(-1)!.id], [999_999, 0, "x"])]) // the last does not fit
          : kind === 1
            ? tried.add(batch, { accept: (() => { let left = rnd(batch.length); return () => left-- > 0; })() }) // turned down
            : tried.add(batch, { maxWork: rnd(40) }); // stopped by the work it asks, anywhere in a step
        if (bad.ok) { expect(clean.add(batch), `seed ${seed}`).toEqual(bad); continue; }
        undone++;
        expect(tried.work, `seed ${seed}`).toBe(work);
        expect(tried.snapshot(), `seed ${seed}`).toEqual(clean.snapshot());
        const [got, want] = [tried.add(batch), clean.add(batch)];
        expect(got, `seed ${seed}, ${bad.reason}`).toEqual(want);
        expect(got, `seed ${seed}`).toMatchObject({ ok: true });
      }
    }
    expect(undone).toBeGreaterThan(100);
  }, 120_000);

  it("a writer whose edit was on its way while others' landed is not turned away for the heads they left", () => {
    const e = createRoomEngine("eg-walker", "x\n", { maxLength: 100_000 });
    expect(e.receive(0, "c1", [edit("c1:1", [], [0, 0, "a"])]).ok).toBe(true);
    const others = Array.from({ length: REPLICA_LIMITS.heads }, (_, i) => edit(`c2:${i + 1}`, ["c1:1"], [0, 0, "b"]));
    expect(e.receive(e.version, "c2", others).ok).toBe(true);
    // one past the limit, from a writer with no other head standing
    expect(e.receive(e.version, "c3", [edit("c3:1", ["c1:1"], [0, 0, "late "])]).ok).toBe(true);
    // the one who left all those heads may not add more
    expect(e.receive(e.version, "c2", [edit(`c2:${REPLICA_LIMITS.heads + 1}`, ["c1:1"], [0, 0, "b"])])).toMatchObject({ ok: false, reason: "too_old" });
    // and however many writers, the heads stay few enough for the next edit to name them all
    let taken = 0;
    while (e.receive(e.version, `d${taken}`, [edit(`d${taken}:1`, ["c1:1"], [0, 0, "d"])]).ok) taken++;
    expect(REPLICA_LIMITS.heads + 1 + taken).toBe(REPLICA_LIMITS.headsOfAll);
  });
});

describe("engine B: a client that sends something it should not", () => {
  const room = (text = "a😀b") => createRoomEngine("eg-walker", text, { maxLength: 100_000 });

  it.each([
    ["not a list of edits", ["nonsense"]],
    ["an edit under someone else's name", [edit("c2:1", [], [0, 0, "x"])]],
    ["a number that skips ahead", [edit("c1:5", [], [0, 0, "x"])]],
    ["no entries", [edit("c1:1", [])]],
    ["entries that overlap", [edit("c1:1", [], [0, 2, ""], [1, 0, "x"])]],
    ["a position past the end", [edit("c1:1", [], [99, 0, "x"])]],
    ["half a character inserted", [edit("c1:1", [], [0, 0, "\ud800"])]],
    ["a cut inside a character", [edit("c1:1", [], [2, 0, "x"])]],
    ["a good edit followed by a bad one", [edit("c1:1", [], [0, 0, "ok"]), edit("c1:2", ["c1:1"], [99, 0, "x"])]],
  ])("is refused with nothing placed: %s", (_name, sent) => {
    const e = room();
    expect(e.receive(0, "c1", sent)).toMatchObject({ ok: false, reason: "bad_changes" });
    expect(e.version).toBe(0);
    expect(e.doc.toString()).toBe("a😀b");
    // and the room goes on: the same editor's next good edit is its first
    expect(e.receive(0, "c1", [edit("c1:1", [], [0, 0, "x"])])).toMatchObject({ ok: true });
    expect(e.doc.toString()).toBe("xa😀b");
  });

  it("an edit made on something the room does not have is answered as too far behind", () => {
    const e = room();
    e.receive(0, "c1", [edit("c1:1", [], [0, 0, "x"])]);
    expect(e.receive(1, "c1", [edit("c1:2", ["c9:4"], [0, 0, "y"])])).toMatchObject({ ok: true }); // (a parent it lacks, on the base: made on the base)
    let n = 0;
    for (let i = 0; i < 600; i++) expect(e.receive(e.version, "c3", [edit(`c3:${++n}`, e.history()!.edits.length ? [e.history()!.edits.at(-1)!.id] : [], [0, 0, "z"])]).ok).toBe(true);
    // further back than an edit may reach
    expect(e.receive(e.version, "c2", [edit("c2:1", ["c1:1"], [0, 0, "late"])])).toMatchObject({ ok: false, reason: "too_old" });
  });

  it("a parent the room does not hold is not passed on: a writer cannot name another's next edit and be placed differently by them", () => {
    const e = room("ab");
    e.receive(0, "c1", [edit("c1:1", [], [0, 0, "x"])]);
    const result = e.receive(1, "c2", [edit("c2:1", ["c1:1", "c1:2", "c1:1"], [0, 0, "y"])]);
    expect(result.ok && result.accepted[0]!.wire).toMatchObject({ id: "c2:1", parents: ["c1:1"] });
    expect(e.history()!.edits.at(-1)!.parents).toEqual(["c1:1"]);
  });

  it("too many entries or parents, and a text past the limit, are refused", () => {
    const e = createRoomEngine("eg-walker", "", { maxLength: 10 });
    const many: EditOp[] = Array.from({ length: ROOM_LIMITS.batchSections + 1 }, () => [0, 0, "x"]);
    expect(e.receive(0, "c1", [edit("c1:1", [], ...many)])).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.receive(0, "c1", [edit("c1:1", Array.from({ length: 65 }, (_, i) => `z:${i}`), [0, 0, "x"])])).toMatchObject({ ok: false, reason: "bad_changes" });
    expect(e.receive(0, "c1", [edit("c1:1", [], [0, 0, "far too long a text"])])).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
  });
});

/** Counts every time a run's state is looked at, in any sequence made from here on (splits copy the run and are not counted: the shape below
 *  makes none). */
function countRunsLookedAt(): { reads: number; restore: () => void } {
  const count = { reads: 0, restore: () => spy.mockRestore() };
  const insert = Sequence.prototype.insert;
  const spy = vi.spyOn(Sequence.prototype, "insert").mockImplementation(function (this: Sequence, cursor, run) {
    insert.call(this, cursor, run);
    const held = (this as unknown as { holding(lv: number): TextRun }).holding(run.lv);
    let state = held.state;
    Object.defineProperty(held, "state", { get: () => { count.reads++; return state; }, set: (v: number) => { state = v; } });
  });
  return count;
}

// A request of about 49 KiB once held the server for seconds: thousands of inserts at the start, sent as made on the base, by a writer who sorts
// after others' concurrent ones. Each insert walked all of theirs, one at a time and at no charge, to find the first that existed for its writer.
describe("engine B: inserting in front of much text the writer had not seen", () => {
  it("looks at a few hundred runs for each insert, and a newcomer's replay stays within the window's budget", () => {
    const counted = countRunsLookedAt();
    try {
      const e = createRoomEngine("eg-walker", "", { maxLength: 10_000_000 });
      const ops: EditOp[] = Array.from({ length: ROOM_LIMITS.batchSections - 1 }, () => [0, 0, "a"]);
      let taken = 0;
      const refused: string[] = [];
      for (const who of ["c90", "c91", "c92", "c93", "c94", "c10", "c11", "c12"]) {
        counted.reads = 0;
        const result = e.receive(e.version, who, [edit(`${who}:1`, [], ...ops)]);
        if (result.ok) taken++;
        else refused.push(result.reason);
        // the batch, and the rebuild of the window when it is refused
        expect(counted.reads, who).toBeLessThan(400 * ops.length * (1 + taken));
      }
      expect(taken).toBeGreaterThanOrEqual(5);
      // the budget is still the backstop: the window does not take them all
      expect(new Set(refused)).toEqual(new Set(["too_large"]));
      const newcomer = new Replica(e.history()!, { follower: true });
      expect(newcomer.work).toBeGreaterThan(0);
      expect(newcomer.work).toBeLessThanOrEqual(REPLICA_LIMITS.work);
    } finally {
      counted.restore();
    }
  }, 120_000);
});

// A batch may repeat edits the room holds (a resend). Holding the number is not holding the edit: other words under it would be answered "taken".
describe("engine B: a number the room holds", () => {
  const room = () => {
    const e = createRoomEngine("eg-walker", "ab", { maxLength: 100_000 });
    expect(e.receive(0, "c1", [edit("c1:1", [], [0, 0, "x"])]).ok).toBe(true);
    return e;
  };

  it("is taken once when the same edit comes again, alone or before new ones", () => {
    const e = room();
    expect(e.receive(0, "c1", [edit("c1:1", [], [0, 0, "x"])])).toMatchObject({ ok: true, accepted: [] });
    // the room keeps only the parents it holds: the resend still names the ones the page named
    expect(e.receive(1, "c1", [edit("c1:2", ["c9:1", "c1:1", "c1:1"], [0, 0, "y"])]).ok).toBe(true);
    expect(e.receive(0, "c1", [edit("c1:1", [], [0, 0, "x"]), edit("c1:2", ["c9:1", "c1:1", "c1:1"], [0, 0, "y"]), edit("c1:3", ["c1:2"], [0, 0, "z"])]))
      .toMatchObject({ ok: true });
    expect(e.doc.toString()).toBe("zyxab");
  });

  it.each([
    ["other words", [edit("c1:1", [], [0, 0, "OTHER"])]],
    ["another place", [edit("c1:1", [], [1, 0, "x"])]],
    ["made on something else", [edit("c1:1", ["c9:1"], [0, 0, "x"])]],
    ["twice in one batch, not the same", [edit("c1:2", ["c1:1"], [0, 0, "y"]), edit("c1:2", ["c1:1"], [0, 0, "z"])]],
  ])("is refused with nothing placed when it comes back as another edit: %s", (_name, sent) => {
    const e = room();
    expect(e.receive(0, "c1", sent)).toMatchObject({ ok: false, reason: "bad_changes" });
    expect(e.version).toBe(1);
    expect(e.doc.toString()).toBe("xab");
  });
});
