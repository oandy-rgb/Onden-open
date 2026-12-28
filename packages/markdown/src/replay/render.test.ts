// `Replica.render`: a record of typing read without some writers' edits, and whether the deliverer's edits lean on words that were left out.

import { describe, expect, it } from "vitest";
import { seedFrom } from "../../../../scripts/lib/testSeed.mjs";
import { Replica, type LiveEdit, type ReplicaSnapshot } from "./replica.js";
import type { EditOp } from "./walker.js";

const by = (...writers: string[]) => (edit: LiveEdit) => writers.includes(edit.id.slice(0, edit.id.lastIndexOf(":")));
const nothing = () => false;

/** `base` and the edits on it, each made on the one before: `[writer, ops]`. */
function inTurn(base: string, ...typed: [writer: string, ...ops: EditOp[]][]): ReplicaSnapshot {
  const made = new Map<string, number>();
  const edits: LiveEdit[] = [];
  for (const [writer, ...ops] of typed) {
    made.set(writer, (made.get(writer) ?? 0) + 1);
    edits.push({ id: `${writer}:${made.get(writer)}`, parents: edits.length > 0 ? [edits.at(-1)!.id] : [], ops });
  }
  return { base, heads: [], edits };
}

/** Ada reads what she and Bob typed, nothing of it stored yet. */
const ada = (record: ReplicaSnapshot) => Replica.render(record, nothing, by("ada"));

describe("leaning on words someone has not stored", () => {
  it("deleting an unstored paragraph of someone else's", () => {
    const record = inTurn("Intro", ["bob", [5, 0, "\nBob"]], ["ada", [5, 4, ""]]);
    expect(ada(record)).toEqual({ ok: true, screen: "Intro", base: "Intro", incoming: "Intro", touchesUncovered: true });
  });

  it("deleting one character of it", () => {
    expect(ada(inTurn("Intro", ["bob", [5, 0, " Bob"]], ["ada", [3, 4, ""]]))).toMatchObject({ touchesUncovered: true });
  });

  it("typing right after someone's unstored words", () => {
    const record = inTurn("Intro", ["bob", [5, 0, "\n"]], ["ada", [6, 0, "Ada"]]);
    expect(ada(record)).toEqual({ ok: true, screen: "Intro\nAda", base: "Intro", incoming: "IntroAda", touchesUncovered: true });
  });

  it("typing in the middle of them", () => {
    expect(ada(inTurn("Intro", ["bob", [5, 0, " Bob"]], ["ada", [7, 0, "x"]]))).toMatchObject({ touchesUncovered: true });
  });

  it("typing at the start of their line", () => {
    const record = inTurn("Intro", ["bob", [0, 0, "Bob\n\n"]], ["ada", [0, 0, "Ada "]]);
    expect(ada(record)).toEqual({ ok: true, screen: "Ada Bob\n\nIntro", base: "Intro", incoming: "Ada Intro", touchesUncovered: true });
  });

  it("typing at the start of their line in the middle of the note", () => {
    const record = inTurn("First\n\nSecond", ["bob", [7, 0, "Bob\n\n"]], ["ada", [7, 0, "Ada "]]);
    expect(ada(record)).toMatchObject({ incoming: "First\n\nAda Second", touchesUncovered: true });
  });

  it("backspacing the stored line break in front of their line", () => {
    expect(ada(inTurn("A\nB", ["bob", [2, 0, "Bob\n"]], ["ada", [1, 1, ""]]))).toMatchObject({ screen: "ABob\nB", incoming: "AB", touchesUncovered: true });
  });

  it("typing where a stored character was deleted, in front of their words", () => {
    const record = inTurn("A\nzB", ["bob", [3, 0, "Bob\n"]], ["ada", [2, 1, ""]], ["ada", [2, 0, "Ada "]]);
    expect(ada(record)).toMatchObject({ screen: "A\nAda Bob\nB", incoming: "A\nAda B", touchesUncovered: true });
  });

  it("typing on an empty line they made", () => {
    expect(ada(inTurn("Intro", ["bob", [5, 0, "\n\n"]], ["ada", [6, 0, "Ada"]]))).toMatchObject({ screen: "Intro\nAda\n", incoming: "IntroAda", touchesUncovered: true });
  });

  it("one's own words in front of their line break are on a line that ends with it", () => {
    expect(ada(inTurn("Intro", ["bob", [5, 0, "\nBob"]], ["ada", [5, 0, " and Ada"]]))).toMatchObject({ touchesUncovered: true });
  });

  it("a paragraph of one's own above theirs does not lean on them", () => {
    expect(ada(inTurn("Intro", ["bob", [0, 0, "Bob\n\n"]], ["ada", [0, 0, "Ada\n\n"]]))).toMatchObject({ incoming: "Ada\n\nIntro", touchesUncovered: false });
  });

  it("nor does deleting a whole line with no words of theirs about, or typing far from them", () => {
    expect(ada(inTurn("A\nold\nB", ["ada", [1, 4, ""]]))).toMatchObject({ incoming: "A\nB", touchesUncovered: false });
    expect(ada(inTurn("one\ntwo\nthree\n", ["bob", [14, 0, "Bob"]], ["ada", [3, 0, " Ada"]]))).toMatchObject({ touchesUncovered: false });
  });

  // neither saw the other: the merge alone put them on one line
  it("words typed at once that end up on one line", () => {
    const record: ReplicaSnapshot = { base: "Intro", heads: [], edits: [{ id: "ada:1", parents: [], ops: [[0, 0, "Ada "]] }, { id: "bob:1", parents: [], ops: [[0, 0, "Bob\n\n"]] }] };
    expect(ada(record)).toMatchObject({ screen: "Ada Bob\n\nIntro", incoming: "Ada Intro", touchesUncovered: true });
  });

  it("further along their line counts too: their line break would be gone, and what follows it would join", () => {
    const record = inTurn("one two", ["bob", [3, 1, " Bob\n"]], ["ada", [0, 0, "Ada "]]);
    expect(ada(record)).toMatchObject({ screen: "Ada one Bob\ntwo", incoming: "Ada one two", touchesUncovered: true });
  });

  it("typing on other lines does not lean on them", () => {
    const record = inTurn("Intro\n", ["bob", [6, 0, "Bob"]], ["ada", [6, 0, "Ada\n"]], ["ada", [0, 0, "> "]]);
    expect(ada(record)).toMatchObject({ screen: "> Intro\nAda\nBob", incoming: "> Intro\nAda\n", touchesUncovered: false });
  });

  it("stored words are anybody's to change", () => {
    const record = inTurn("Intro", ["bob", [5, 0, " Bob"]], ["ada", [5, 4, ""]], ["ada", [5, 0, " and Ada"]]);
    expect(Replica.render(record, by("bob"), by("ada"))).toEqual({ ok: true, screen: "Intro and Ada", base: "Intro Bob", incoming: "Intro and Ada", touchesUncovered: false });
  });

  it("only edits still to be stored count", () => {
    const record = inTurn("Intro", ["bob", [5, 0, " Bob"]], ["ada", [9, 0, "!"]]);
    expect(Replica.render(record, by("ada"), by("ada"))).toMatchObject({ incoming: "Intro!", touchesUncovered: false });
  });

  it("an edit left out deletes nothing", () => {
    expect(ada(inTurn("one two", ["bob", [0, 4, ""]], ["ada", [3, 0, "!"]]))).toMatchObject({ screen: "two!", incoming: "one two!" });
  });
});

it("refuses a record whose edits do not fit its text", () => {
  expect(ada(inTurn("a", ["ada", [5, 0, "x"]]))).toEqual({ ok: false, reason: "unfit" });
  expect(ada({ base: "a", heads: ["gone:1"], edits: [{ id: "ada:1", parents: ["other:1"], ops: [] }] })).toEqual({ ok: false, reason: "unknown_parent" });
});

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

const WRITERS = ["a", "b", "c"];
const WORDS = ["x", "y ", "中", "\n", "😀"];

/** A copy and the text its own `add` answers add up to: what `render`'s texts are checked against. */
function copy(base: string) {
  const replica = new Replica({ base, heads: [], edits: [] }, { follower: true, moves: false });
  const held = {
    replica,
    text: base,
    take(edits: readonly LiveEdit[]) {
      const added = replica.add(edits);
      expect(added).toMatchObject({ ok: true });
      if (!added.ok) return;
      for (const ops of added.ops) {
        for (let i = ops.length - 1; i >= 0; i--) {
          const [at, del, insert] = ops[i]!;
          held.text = held.text.slice(0, at) + insert + held.text.slice(at + del);
        }
      }
    },
  };
  return held;
}

/** Writers typing at once into their own copies and hearing from each other late; in the end each copy holds every edit, each in its own order. */
function session(rnd: (n: number) => number, steps: number, word: () => string = () => WORDS[rnd(WORDS.length)]!, base = "one\ntwo 中 😀\n") {
  const people = WRITERS.map((writer) => ({ writer, copy: copy(base), made: 0, heard: new Set<string>() }));
  type Person = (typeof people)[number];
  const log: LiveEdit[] = [];
  const hear = (person: Person, all: boolean) => {
    for (const edit of log) {
      if (person.heard.has(edit.id) || !edit.parents.every((id) => person.heard.has(id))) continue;
      if (!all && rnd(2) === 0) continue;
      person.copy.take([edit]);
      person.heard.add(edit.id);
    }
  };
  for (let step = 0; step < steps; step++) {
    const person = people[rnd(people.length)]!;
    if (rnd(3) === 0) hear(person, false);
    const chars = [...person.copy.text];
    const at = rnd(chars.length + 1);
    const del = rnd(3) === 0 ? Math.min(1 + rnd(4), chars.length - at) : 0;
    const ops: EditOp[] = [[chars.slice(0, at).join("").length, chars.slice(at, at + del).join("").length, del > 0 && rnd(2) === 0 ? "" : word()]];
    const edit = { id: `${person.writer}:${++person.made}`, parents: person.copy.replica.heads, ops };
    person.copy.take([edit]);
    person.heard.add(edit.id);
    log.push(edit);
  }
  for (const person of people) hear(person, true);
  return { base, log, people };
}

/** `session`'s histories with every character its own, so it can be found again in each reading; some typed ones are line breaks. */
function lettered(rnd: (n: number) => number, steps: number) {
  let next = 0xac00;
  const word = () => Array.from({ length: 1 + rnd(3) }, () => (rnd(5) === 0 ? "\n" : String.fromCharCode(next++))).join("");
  return session(rnd, steps, word, "甲乙丙\n丁戊己\n");
}

/** A line holding one of `own` that `from` has and `to` does not have as a whole line, or null. */
function movedLine(from: string, to: string, own: ReadonlySet<string>): string | null {
  const lines = new Set(to.split("\n"));
  return from.split("\n").find((line) => [...line].some((c) => own.has(c)) && !lines.has(line)) ?? null;
}

const START = seedFrom("RENDER_SEED");

describe("random histories", () => {
  it("copies that hold the same edits read them the same, whichever writers are left out", () => {
    for (let seed = START; seed < START + 60; seed++) {
      const rnd = prng(seed);
      const { people } = session(rnd, 40);
      const stored = by(...WRITERS.filter(() => rnd(2) === 0));
      const own = by(WRITERS[rnd(WRITERS.length)]!);
      const [first, ...others] = people.map((p) => Replica.render(p.copy.replica.snapshot(), stored, own));
      expect(first, `seed ${seed}`).toMatchObject({ ok: true, screen: people[0]!.copy.text });
      for (const other of others) expect(other, `seed ${seed}`).toEqual(first);
    }
  });

  it("what is not said to lean on anyone keeps its lines: the same ones in `incoming` as on the screen", () => {
    let checked = 0;
    for (let seed = START; seed < START + 3000; seed++) {
      const rnd = prng(seed);
      const { log, people } = lettered(rnd, 8);
      const stored = new Set<string>();
      for (const edit of log) if (rnd(3) === 0 && edit.parents.every((id) => stored.has(id))) stored.add(edit.id);
      const [snapshot, mine] = [people[0]!.copy.replica.snapshot(), by("a")];
      // what others deleted and have not stored is back in `incoming`: the rule does not look for it
      if (log.some((e) => !stored.has(e.id) && !mine(e) && e.ops.some((op) => op[1] > 0))) continue;
      const read = Replica.render(snapshot, (e) => stored.has(e.id), mine);
      if (!read.ok || read.touchesUncovered) continue;
      checked++;
      const own = new Set(log.filter((e) => !stored.has(e.id) && mine(e)).flatMap((e) => e.ops.flatMap((op) => [...op[2]])));
      own.delete("\n");
      expect([movedLine(read.screen, read.incoming, own), movedLine(read.incoming, read.screen, own)], `seed ${seed}: ${JSON.stringify(read)}`).toEqual([null, null]);
    }
    expect(checked).toBeGreaterThan(100);
  });

  // An oracle that does not go through `render`: when what is kept takes its ancestors with it, those edits alone are a history of their own.
  it("leaving out edits nothing kept was made on reads the same as never having had them", () => {
    for (let seed = START; seed < START + 60; seed++) {
      const rnd = prng(seed);
      const { base, log, people } = session(rnd, 40);
      const kept = new Set<string>();
      for (const edit of log) if (rnd(4) !== 0 && edit.parents.every((id) => kept.has(id))) kept.add(edit.id);
      const alone = copy(base);
      alone.take(log.filter((e) => kept.has(e.id)));
      const expected = alone.text;
      for (const person of people) {
        expect(Replica.render(person.copy.replica.snapshot(), (e) => kept.has(e.id), nothing), `seed ${seed}`).toMatchObject({ base: expected, incoming: expected });
      }
    }
  });
});
