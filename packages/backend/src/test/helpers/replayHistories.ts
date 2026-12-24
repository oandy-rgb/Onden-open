// Random histories of one note written on several nodes that only sometimes hear from each other: what the replay tests and the comparison with
// the reference implementations (docs/research/eg-walker-bench/bench/src/product) both run. Every inserted character is used only once, so a
// test can say which characters must be in a result and in what order, whatever rule breaks the ties.
import { applyBodyEditOps, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { replayMerge, type ReplayEdit } from "../../services/bodyReplay/index.js";

export type Written = ReplayEdit & {
  /** The text the writer had, and what they made of it. */
  before: string;
  after: string;
};
export type History = { base: { key: string; text: string }; edits: Written[]; nodes: string[] };

/** mulberry32: a test's numbers from its seed. */
export function random(seed: number): (below: number) => number {
  let s = seed >>> 0;
  return (below) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) % below);
  };
}

/** Characters never used before in this history: CJK, and (one in four) emoji, which take two UTF-16 code units. */
function characters(next: (below: number) => number) {
  let cjk = 0x4e00, emoji = 0x1f300;
  return (count: number) => Array.from({ length: count }, () => (next(4) === 0 ? String.fromCodePoint(emoji++) : next(8) === 0 ? "\n" : String.fromCodePoint(cjk++))).join("");
}

/** A position in `text` that does not cut a character in two. */
const boundary = (text: string, at: number) => (at > 0 && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff ? at - 1 : at);

/** One save: one to three places, front to back, each removing a range (sometimes a long one), inserting, or both. */
function someOps(next: (below: number) => number, text: string, fresh: (count: number) => string): BodyEditOp[] {
  const ops: BodyEditOp[] = [];
  let at = 0;
  for (let k = next(3); k >= 0 && at <= text.length; k--) {
    const pos = boundary(text, at + next(text.length - at + 1));
    const end = boundary(text, Math.min(text.length, pos + (next(2) === 0 ? 0 : 1 + next(next(5) === 0 ? 30 : 4))));
    const del = Math.max(0, end - pos);
    const ins = del === 0 || next(2) === 0 ? fresh(1 + next(5)) : "";
    ops.push([pos, del, ins]);
    at = pos + del + 1;
    at = at < text.length && boundary(text, at) !== at ? at + 1 : at;
  }
  return ops;
}

export function textOf(base: History["base"], edits: readonly ReplayEdit[]): string {
  const result = replayMerge({ base, edits });
  if (!result.ok) throw new Error(result.reason);
  return result.text;
}

export function randomHistory(seed: number, rounds = 12): History {
  const next = random(seed);
  const fresh = characters(next);
  const base = { key: "g:base", text: fresh(next(30)) };
  const nodes = ["a1", "b2", "c3", "d4"].slice(0, 2 + next(3));
  const edits: Written[] = [];
  // What each node has heard: indexes into `edits`, closed under parents.
  const heard = nodes.map(() => new Set<number>());
  const sequence = nodes.map(() => 0);
  for (let r = 0; r < rounds; r++) {
    const n = next(nodes.length);
    const known = [...heard[n]!].sort((a, b) => a - b).map((i) => edits[i]!);
    const before = textOf(base, known);
    const named = new Set(known.flatMap((e) => e.parents));
    const heads = known.filter((e) => !named.has(e.key)).map((e) => e.key);
    const ops = someOps(next, before, fresh);
    const after = applyBodyEditOps(before, ops);
    if (after === null) throw new Error(`the generator made an edit that does not fit (seed ${seed})`);
    edits.push({ key: `s:${nodes[n]}:${++sequence[n]!}:1`, parents: heads.length > 0 ? heads : [base.key], ops, before, after });
    heard[n]!.add(edits.length - 1);
    if (next(3) === 0) {
      const other = next(nodes.length);
      for (const i of heard[n]!) heard[other]!.add(i);
    }
  }
  return { base, edits, nodes };
}

/** The smallest history found where FugueMax's right origin (the decided rule, and diamond-types') and plain Fugue's (the reference
 *  implementation as published) give different texts: `ACDB` against `ADCB`. */
export const RIGHT_ORIGIN_CASE: History = {
  base: { key: "g:base", text: "" },
  nodes: ["n0", "n1", "n2"],
  edits: [
    { key: "s:n0:1:1", parents: ["g:base"], ops: [[0, 0, "A"]], before: "", after: "A" },
    { key: "s:n2:2:1", parents: ["g:base"], ops: [[0, 0, "B"]], before: "", after: "B" },
    { key: "s:n1:3:1", parents: ["s:n0:1:1"], ops: [[1, 0, "C"]], before: "A", after: "AC" },
    { key: "s:n0:4:1", parents: ["s:n0:1:1", "s:n2:2:1"], ops: [[1, 0, "D"]], before: "AB", after: "ADB" },
  ],
};
