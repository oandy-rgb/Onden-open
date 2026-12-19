// What a note shows of its body unit is a VIEW of the heads (decision docs/decisions/sync-merge-is-join.md point 4; spine/stampedMerge/body.ts shownBodyOf),
// never a write when heads meet. Pure memory, the REAL merge core (mergeUnit, writeUnit) and the real body merge (mergeBody); no database.
//
//   the rule            one head; two heads from one base, different paragraphs (merged) or the same paragraph (a conflict); no base (needs-decision);
//                       the heads in any order, or one of them twice, give the same answer.
//   three nodes, exhaustive
//                       each of A, B, C changes the note from one base; then the six one-way exchanges (X sends what it holds now to Y) in EVERY order
//                       (720), then two rounds of all six. Every node of every order holds the same unit (the same heads, byte for byte) and shows the
//                       same text, and no write was made after the three local ones.
//   negative control    the same, but a node that receives heads it cannot show as one writes the merged text back as its own write (what the
//                       decision forbids): the units and the writes made then depend on the order, so the same exhaustive check is red.
import { describe, expect, it } from "vitest";
import { type Cell, type Stamp, type Unit, canonical, conflictsOf, mergeUnit, writeUnit } from "../spine/stampedMerge/unit.js";
import { bodyBaseHashOf, shownBodyOf, shownHeadsOf, type BodyMergeFn } from "../spine/stampedMerge/body.js";
import { mergeBody } from "../services/eventLog/index.js";
import { sha256Hex } from "../utils.js";

const merge: BodyMergeFn = (base, incoming, current) => { const r = mergeBody(base, incoming, current); return { merged: r.merged, clean: r.clean }; };
const T0 = 1_800_000_000_000;
const st = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: null, device: null });

const BASE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
const edit = (para: "First" | "Second" | "Third", to: string) => BASE.replace(`${para} paragraph.`, to);
const baseCell: Cell = { stamp: st("x", 1, T0), saw: {}, deleted: false, value: BASE };
/** A person's write over `local`, made from BASE (its `meta.base`: the hash of the text it was made from). */
const write = (local: Unit, origin: string, seq: number, wall: number, text: string, base = BASE): Unit =>
  writeUnit(local, st(origin, seq, wall), { value: text, meta: { base: sha256Hex(base) } });
/** What a node holding `unit` shows, finding the base among the texts it holds (here: BASE, as every node of these tests held it). */
const shown = (unit: Unit) => {
  const h = bodyBaseHashOf(shownHeadsOf(unit));
  return shownBodyOf(unit, h === sha256Hex(BASE) ? BASE : null, merge);
};

describe("the shown body is a function of the heads", () => {
  it("one head: that text, nothing to store", () => {
    const u = write([baseCell], "a", 1, T0 + 1, edit("First", "First, by A."));
    expect(shown(u)).toEqual({ kind: "single", text: edit("First", "First, by A.") });
  });

  it("two heads from one base, different paragraphs: both changes, whichever order the heads are given in, either one twice", () => {
    const a = write([baseCell], "a", 1, T0 + 1, edit("First", "First, by A."));
    const b = write([baseCell], "b", 1, T0 + 2, edit("Third", "Third, by B."));
    const u = mergeUnit(a, b).unit;
    const want = "# Plan\n\nFirst, by A.\n\nSecond paragraph.\n\nThird, by B.\n";
    expect(shown(u)).toEqual({ kind: "merged", text: want });
    expect(shown(mergeUnit(b, a).unit)).toEqual({ kind: "merged", text: want });
    expect(shown([...u].reverse())).toEqual({ kind: "merged", text: want });
    expect(shown(mergeUnit(u, a).unit)).toEqual({ kind: "merged", text: want });
    // the unit itself is untouched: still the two heads (a join), the winner the larger stamp
    expect(u.map((c) => c.stamp.origin)).toEqual(["b", "a"]);
  });

  it("the same paragraph changed on both: a conflict; the newer side's text there, the other side's other changes kept, the older head offered", () => {
    const a = write([baseCell], "a", 1, T0 + 1, edit("Second", "Second, by A.").replace("First paragraph.", "First, by A."));
    const b = write([baseCell], "b", 1, T0 + 2, edit("Second", "Second, by B."));
    const r = shown(mergeUnit(a, b).unit);
    expect(r.kind).toBe("conflict");
    expect(r.text).toBe("# Plan\n\nFirst, by A.\n\nSecond, by B.\n\nThird paragraph.\n");
    expect("offered" in r && r.offered.map((c) => c.stamp.origin)).toEqual(["a"]);
  });

  it("no base both name (a head that names none, or two different ones): never merged, the winner's text, the other offered", () => {
    const a = write([baseCell], "a", 1, T0 + 1, edit("First", "First, by A."));
    const b = writeUnit([baseCell], st("b", 1, T0 + 2), { value: edit("Third", "Third, by B.") }); // a write that says no base
    expect(shown(mergeUnit(a, b).unit)).toMatchObject({ kind: "needs-decision", text: edit("Third", "Third, by B.") });
    const c = write([baseCell], "c", 1, T0 + 3, edit("Third", "Third, by C."), "another base");
    expect(bodyBaseHashOf(shownHeadsOf(mergeUnit(a, c).unit))).toBeNull();
    // a base named but not held here is the same answer
    expect(shownBodyOf(mergeUnit(a, write([baseCell], "b", 1, T0 + 2, edit("Third", "Third, by B."))).unit, null, merge).kind).toBe("needs-decision");
  });

  // KNOWN LIMIT, pinned on purpose (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §5「已知限制」): a body write names the text it was made from, and that
  // base moves with every save. A device that saved twice offline names the text of its own first save, the other device names the original: two different bases, so the
  // heads are never merged even though the original is an ancestor of both and the edits touch different paragraphs. Nothing is lost: the newer text shows and the other
  // head is offered whole. When the merge rule learns to merge from a common ancestor (a new body merge rule + data shape: bodyMergeRuleGate.guard.test.ts), this test is
  // the one to change on purpose: the expected answer becomes `merged` with both paragraphs.
  it("one side saved twice offline, the other once: the bases differ, so the heads are not merged; the newer text shows and the other head is offered whole", () => {
    const a = write([baseCell], "a", 1, T0 + 1, edit("First", "First, by A."));
    const v2 = edit("Third", "Third, by B.");
    const v3 = v2.replace("Second paragraph.", "Second, by B.");
    const b1 = write([baseCell], "b", 1, T0 + 2, v2);
    const b2 = write(b1, "b", 2, T0 + 3, v3, v2); // its second save is made over its first: meta.base = hash(v2)
    const heads = shownHeadsOf(mergeUnit(a, b2).unit);
    expect(heads.map((h) => (h.meta as { base?: string }).base).sort()).toEqual([sha256Hex(BASE), sha256Hex(v2)].sort());
    expect(bodyBaseHashOf(heads)).toBeNull();
    // even a node that holds both candidate bases does not merge: no one base is named by every head
    const r = shown(mergeUnit(a, b2).unit);
    expect(r).toMatchObject({ kind: "needs-decision", reason: "no-base", text: v3 });
    // nothing is lost: both heads' texts are held whole by the answer
    expect("offered" in r && r.offered.map((c) => c.value)).toEqual([edit("First", "First, by A.")]);
    // the same from either side's point of view, and in either order
    expect(shown(mergeUnit(b2, a).unit)).toEqual(r);
  });

  it("a head with the winner's text is no second text: one text, nothing to store", () => {
    const a = write([baseCell], "a", 1, T0 + 1, edit("First", "Same."));
    const b = write([baseCell], "b", 1, T0 + 2, edit("First", "Same."));
    expect(shown(mergeUnit(a, b).unit)).toEqual({ kind: "single", text: edit("First", "Same.") });
  });

  it("is pure: the same unit twice gives the same answer, and the unit is not changed", () => {
    const u = mergeUnit(write([baseCell], "a", 1, T0 + 1, edit("First", "A.")), write([baseCell], "b", 1, T0 + 2, edit("Third", "B."))).unit;
    const before = canonical(u);
    expect(canonical(shown(u))).toBe(canonical(shown(u)));
    expect(canonical(u)).toBe(before);
  });
});

// ── three nodes, every order ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

type Node = { name: string; unit: Unit; seq: number; writes: number };
const NAMES = ["a", "b", "c"] as const;
const PAIRS = NAMES.flatMap((x) => NAMES.filter((y) => y !== x).map((y) => [x, y] as const));

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

/** One run: the three local writes, the six exchanges in `order`, then two rounds of all six. `writeBack`: the forbidden variant. */
function run(texts: Record<(typeof NAMES)[number], string>, order: readonly (readonly [string, string])[], writeBack: boolean) {
  let clock = T0 + 10;
  const nodes = new Map<string, Node>(NAMES.map((n, i) => [n, { name: n, unit: write([baseCell], n, 1, T0 + 1 + i, texts[n]), seq: 1, writes: 1 }]));
  const deliver = (from: string, to: string) => {
    const x = nodes.get(from)!, y = nodes.get(to)!;
    y.unit = mergeUnit(y.unit, x.unit).unit;
    if (writeBack && conflictsOf(y.unit).length > 0) {
      // what the decision forbids: the merge result written back as this node's own write, ending the heads it happens to hold
      const r = shown(y.unit);
      y.seq += 1; y.writes += 1; clock += 1;
      y.unit = writeUnit(y.unit, st(y.name, y.seq, clock), { value: r.text, meta: { base: sha256Hex(BASE) } });
    }
  };
  for (const [from, to] of order) deliver(from, to);
  for (let round = 0; round < 2; round++) for (const [from, to] of PAIRS) deliver(from, to);
  return [...nodes.values()];
}

/** Every distinct (unit, shown text) any node of any order ends with, and how many writes were made in all. */
function outcomes(texts: Record<(typeof NAMES)[number], string>, writeBack: boolean) {
  const seen = new Set<string>();
  const writes = new Set<number>();
  for (const order of permutations(PAIRS)) {
    const end = run(texts, order, writeBack);
    for (const n of end) seen.add(canonical({ unit: n.unit, shown: shown(n.unit) }));
    writes.add(end.reduce((s, n) => s + n.writes, 0));
  }
  return { seen, writes };
}

const DIFFERENT = { a: edit("First", "First, by A."), b: edit("Second", "Second, by B."), c: edit("Third", "Third, by C.") };
const SAME_PARAGRAPH = { a: edit("Second", "Second, by A."), b: edit("Second", "Second, by B."), c: edit("Third", "Third, by C.") };

describe("three nodes, three heads, every order of the exchanges (720 orders, then two full rounds)", () => {
  it("different paragraphs: every node of every order holds the same three heads and shows the same merged text; no write after the three local ones", () => {
    const { seen, writes } = outcomes(DIFFERENT, false);
    expect(seen.size).toBe(1);
    const only = JSON.parse([...seen][0]!) as { unit: Cell[]; shown: { kind: string; text: string } };
    expect(only.unit.map((c) => c.stamp.origin).sort()).toEqual(["a", "b", "c"]);
    expect(only.shown).toEqual({ kind: "merged", text: "# Plan\n\nFirst, by A.\n\nSecond, by B.\n\nThird, by C.\n" });
    expect([...writes]).toEqual([3]);
  });

  it("two of them changed the same paragraph: the same conflict everywhere, shown by the rule (the newest side there, the third head's change merged in)", () => {
    const { seen } = outcomes(SAME_PARAGRAPH, false);
    expect(seen.size).toBe(1);
    const only = JSON.parse([...seen][0]!) as { shown: { kind: string; text: string } };
    expect(only.shown.kind).toBe("conflict");
    expect(only.shown.text).toBe("# Plan\n\nFirst paragraph.\n\nSecond, by B.\n\nThird, by C.\n");
  });

  it("negative control: writing the merge back when heads meet makes the outcome depend on the order (the check above is red for it)", () => {
    for (const texts of [DIFFERENT, SAME_PARAGRAPH]) {
      const { seen, writes } = outcomes(texts, true);
      expect(seen.size, "distinct end states over the orders").toBeGreaterThan(1);
      expect(writes.size, "how many writes were made depends on the order").toBeGreaterThan(1);
    }
  });
});
