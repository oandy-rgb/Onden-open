// Random histories of one note written on several nodes that only sometimes hear from each other: what the replay tests and the comparison with
// the reference implementations (docs/research/eg-walker-bench/bench/src/product) both run. Two generators: `randomHistory` uses every inserted
// character only once, so a test can say which characters must be in a result and in what order, whatever rule breaks the ties;
// `wideHistory` writes what real use does (many writers, long offline branches, Markdown, undo…), for comparing implementations with each other.
import { applyBodyEditOps, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { replayMerge } from "../../services/bodyReplay/index.js";

type ReplayEdit = Parameters<typeof replayMerge>[0]["edits"][number];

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

/** The text of a version with several parents, from an implementation the caller trusts (never the one under test: positions must not come
 *  from the engine being checked). `edits` is the version's ancestors, in causal order. */
export type TextAt = (base: History["base"], edits: readonly Written[]) => string;

/** `wanted` cut down to ops that fit `text`: front to back, not overlapping, no half character, none empty. */
export function fitOps(text: string, wanted: readonly BodyEditOp[]): BodyEditOp[] {
  const ops: BodyEditOp[] = [];
  let at = 0;
  for (const [pos, del, ins] of [...wanted].sort((a, b) => a[0] - b[0])) {
    let from = boundary(text, Math.max(0, Math.min(pos, text.length)));
    if (from < at) continue;
    const to = Math.max(from, boundary(text, Math.min(text.length, from + Math.max(0, del))));
    if (to === from && ins === "") continue;
    ops.push([from, to - from, ins]);
    // The next entry starts after this one, with one character between: two entries at one point have no order of their own.
    from = to + 1;
    at = from < text.length && boundary(text, from) !== from ? from + 1 : from;
  }
  return ops;
}

/** The ancestors of `parents` among `edits` (which is in causal order), in that order. */
export function versionsUpTo(edits: readonly Written[], parents: readonly string[]): Written[] {
  const wanted = new Set(parents);
  const out: Written[] = [];
  for (let i = edits.length - 1; i >= 0; i--) {
    if (!wanted.has(edits[i]!.key)) continue;
    out.push(edits[i]!);
    for (const p of edits[i]!.parents) wanted.add(p);
  }
  return out.reverse();
}

const MARKDOWN = [
  "- 買牛奶\n", "- [ ] 寫作業\n  - 第二層\n", "1. 一\n2. 二\n", "| a | b |\n| - | - |\n| 1 | 2 |\n", "```ts\nconst x = 1;\n```\n", "```\n", "## 標題\n",
  "> 引用\n", "[[另一則]] ", "**粗** ",
];
/** Emoji with several code points and letters with combining marks: one thing on screen, several in the text. */
const GLYPHS = ["😀", "👍🏽", "👩‍👩‍👧", "🇹🇼", "é", "ñ", "नि", "Z͑ͫ", "️"];
/** The last two are Chinese outside the basic plane: two UTF-16 units each, like emoji. */
const WORDS = ["the", " ", "and ", "a", "字", "筆記", ".", "\n", "x", "0", "𠮷", "𡃁字"];
/** A note longer than this is mostly cut, so one history stays cheap for the reference implementation, which is not optimized. */
const LONG = 500;

/** One history of 2 to 8 writers. Writers edit what they have heard; some go offline for a long stretch and come back; sometimes everyone
 *  hears everything, so several then write from the same text, often at the same few places. */
export function wideHistory(seed: number, textAt: TextAt): History {
  const next = random(seed);
  const pick = <T>(list: readonly T[]) => list[next(list.length)]!;
  const chance = (percent: number) => next(100) < percent;
  const some = (from: readonly string[], most: number) => Array.from({ length: 1 + next(most) }, () => pick(from)).join("");

  // One history in four is close quarters: a few writers typing one character at a time at the very same spot, hearing each other often and only in part.
  // Where the rules for concurrent inserts differ (right origin, subtrees) shows there, and hardly at all in a long note.
  const close = chance(25);
  const base = { key: "g:base", text: close || chance(15) ? "" : some([...WORDS, ...MARKDOWN, ...GLYPHS], 12) };
  const names = ["a1", "b2", "c3", "d4", "e5", "f6", "a7", "08"];
  for (let i = names.length - 1; i > 0; i--) {
    const j = next(i + 1);
    [names[i], names[j]] = [names[j]!, names[i]!];
  }
  const nodes = names.slice(0, close ? 3 + next(2) : 2 + next(7));
  const writers = nodes.map((node) => ({ node, heard: new Set<number>(), sequence: 0, away: 0 }));
  const edits: Written[] = [];
  /** A place several writers are likely to pick: the start, the end, the start of a line, the middle. */
  const spot = (text: string) => {
    const lines = [...text.matchAll(/\n/g)].map((m) => m.index + 1);
    return pick([0, text.length, Math.floor(text.length / 2), Math.floor(text.length / 3), ...(lines.length > 0 ? [lines[0]!, lines.at(-1)!] : [])]);
  };
  const place = (text: string) => boundary(text, chance(45) ? spot(text) : next(text.length + 1));

  const versionOf = (heard: Set<number>) => {
    const known = [...heard].sort((a, b) => a - b).map((i) => edits[i]!);
    const named = new Set(known.flatMap((e) => e.parents));
    const heads = known.filter((e) => !named.has(e.key));
    // One head: the text is what its writer made. Several: only an implementation can say.
    const text = heads.length === 0 ? base.text : heads.length === 1 ? heads[0]!.after : textAt(base, known);
    return { parents: heads.length > 0 ? heads.map((e) => e.key) : [base.key], text };
  };

  const wantedOps = (writer: number, text: string): BodyEditOp[] => {
    const length = text.length;
    // Just after the first character (now and then before it): everyone's inserts meet there.
    if (close && !chance(5)) return [[boundary(text, Math.min(length, chance(75) ? 1 : 0)), 0, pick(["a", "b", "c", "字"])]];
    const at = place(text);
    const roll = length > LONG && chance(60) ? 0 : next(100);
    if (roll === 0 && length > LONG) return [[next(40), length >> 1, ""]];
    if (length === 0) return [[0, 0, chance(50) ? pick(MARKDOWN) : some(WORDS, 6)]];
    if (roll < 30) return [[at, 0, some(WORDS, 3)]];
    if (roll < 36) return [[at, 0, pick(GLYPHS)]];
    if (roll < 40) return [[at, 0, some(["\r\n", "line\r\n", "- x\r\n"], 2)]];
    if (roll < 47) return [[at, 0, pick(MARKDOWN)]];
    if (roll < 50) return [[at, 0, Array.from({ length: 6 + next(6) }, (_, i) => pick([`行 ${i}`, `- item ${i}`, `| ${i} | x |`])).join("\n") + "\n"]];
    if (roll < 63) return [[at, 1 + next(4), ""]];
    if (roll < 71) return [[at > 6 ? at - next(6) : at, 6 + next(25), ""]];
    if (roll < 77) return [[at, 1 + next(6), some(WORDS, 3)]];
    if (roll < 80) return [[0, length, some([...WORDS, ...MARKDOWN], 5)]];
    if (roll < 82) return [[0, length, ""]];
    if (roll < 92) {
      // Undo: the writer's own last edit taken back, where the text still is what that edit left.
      const last = [...writers[writer]!.heard].sort((a, b) => b - a).map((i) => edits[i]!).find((e) => e.key.split(":")[1] === writers[writer]!.node);
      if (last && last.after === text) {
        let shift = 0;
        return last.ops.map(([pos, del, ins]) => {
          const inverse: BodyEditOp = [pos + shift, ins.length, last.before.slice(pos, pos + del)];
          shift += ins.length - del;
          return inverse;
        });
      }
    }
    // Several places in one save (fitOps drops the ones that would overlap).
    return Array.from({ length: 2 + next(4) }, (): BodyEditOp => (chance(50) ? [place(text), next(3), some(WORDS, 2)] : [place(text), 1 + next(3), ""]));
  };

  // A few are long: many more runs of text than one block of the engine's sequence holds.
  const rounds = close ? 8 + next(14) : next(1000) < 2 ? 250 + next(150) : chance(8) ? 50 + next(40) : 5 + next(30);
  for (let r = 0; r < rounds; r++) {
    // Someone leaves for a long while; what they write meanwhile arrives late.
    if (chance(7)) writers[next(writers.length)]!.away = 8 + next(25);
    // Everyone who is here hears everything here: the next edits start from the same text.
    if (chance(12)) {
      const here = writers.filter((w) => w.away === 0);
      const all = new Set(here.flatMap((w) => [...w.heard]));
      for (const w of here) for (const i of all) w.heard.add(i);
    }
    const n = next(writers.length);
    const writer = writers[n]!;
    // Now and then a writer writes from before their own last edit (two windows of one device): their two edits are then concurrent.
    let seen = writer.heard;
    if (chance(4)) {
      const last = [...writer.heard].sort((a, b) => b - a).find((i) => edits[i]!.key.split(":")[1] === writer.node);
      if (last !== undefined) {
        const without = new Set<string>([edits[last]!.key]);
        for (const e of edits.slice(last + 1)) if (e.parents.some((p) => without.has(p))) without.add(e.key);
        seen = new Set([...writer.heard].filter((i) => !without.has(edits[i]!.key)));
      }
    }
    const { parents, text } = versionOf(seen);
    const ops = fitOps(text, wantedOps(n, text));
    if (ops.length === 0) ops.push([text.length, 0, pick(WORDS)]);
    const after = applyBodyEditOps(text, ops);
    if (after === null) throw new Error(`the generator made an edit that does not fit (seed ${seed})`);
    edits.push({ key: `s:${writer.node}:${++writer.sequence}:1`, parents, ops, before: text, after });
    writer.heard.add(edits.length - 1);
    if (chance(close ? 90 : 30)) {
      const other = writers[next(writers.length)]!;
      if (writer.away === 0 && other.away === 0) {
        for (const i of writer.heard) other.heard.add(i);
        if (chance(50)) for (const i of other.heard) writer.heard.add(i);
      }
    }
    for (const w of writers) if (w.away > 0) w.away--;
  }
  return { base, edits, nodes };
}

/** What a history contains, read from the history itself and not from what the generator meant to do: a test counts these over many
 *  histories, so a generator that stops making one of them goes red. */
export const HISTORY_SHAPES = [
  "two writers", "six or more writers", "a branch eight versions apart", "a merge of merges", "inserts at one place", "overlapping deletes",
  "a delete over where another typed", "undo", "emoji", "combining characters", "CRLF", "empty text", "replace all", "paste of many lines",
  "a list", "a table", "a code fence",
  "three or more places in one save", "a writer concurrent with themselves", "Chinese outside the basic plane", "two hundred edits or more",
] as const;
export type Shape = (typeof HISTORY_SHAPES)[number];

export function shapesOf({ base, edits }: History): Set<Shape> {
  const found = new Set<Shape>();
  const writers = new Set(edits.map((e) => e.key.split(":")[1]));
  if (writers.size === 2) found.add("two writers");
  if (writers.size >= 6) found.add("six or more writers");
  const at = new Map(edits.map((e, i) => [e.key, i]));
  const seen: Set<number>[] = [];
  const mergedBelow: boolean[] = [];
  const bySameParents = new Map<string, Written[]>();
  const lastOf = new Map<string, Written>();
  for (const [i, e] of edits.entries()) {
    const parents = e.parents.flatMap((p) => (at.has(p) ? [at.get(p)!] : []));
    const set = new Set<number>([i]);
    for (const p of parents) for (const a of seen[p]!) set.add(a);
    seen.push(set);
    if (e.parents.length > 1) {
      if (parents.some((p) => mergedBelow[p])) found.add("a merge of merges");
      if (parents.some((p) => parents.some((q) => [...seen[p]!].filter((a) => !seen[q]!.has(a)).length >= 8))) found.add("a branch eight versions apart");
    }
    mergedBelow.push(e.parents.length > 1 || parents.some((p) => mergedBelow[p]));
    const together = [...e.parents].sort().join();
    for (const other of bySameParents.get(together) ?? []) {
      for (const [pos, del, ins] of e.ops) {
        for (const [oPos, oDel, oIns] of other.ops) {
          if (ins && oIns && pos === oPos) found.add("inserts at one place");
          if (del && oDel && pos < oPos + oDel && oPos < pos + del) found.add("overlapping deletes");
          if ((del && oIns && oPos > pos && oPos < pos + del) || (oDel && ins && pos > oPos && pos < oPos + oDel)) found.add("a delete over where another typed");
        }
      }
    }
    bySameParents.set(together, [...(bySameParents.get(together) ?? []), e]);
    const writer = e.key.split(":")[1]!;
    const mine = lastOf.get(writer);
    if (mine && !set.has(at.get(mine.key)!)) found.add("a writer concurrent with themselves");
    if (e.ops.length >= 3) found.add("three or more places in one save");
    if (e.ops.some((op) => /[\u{20000}-\u{3FFFF}]/u.test(op[2]))) found.add("Chinese outside the basic plane");
    if (mine && mine.before !== mine.after && e.before === mine.after && e.after === mine.before) found.add("undo");
    lastOf.set(writer, e);
    if (e.before === "" || e.after === "") found.add("empty text");
    for (const [pos, del, ins] of e.ops) {
      if (pos === 0 && del === e.before.length && del > 0 && ins !== "") found.add("replace all");
      if (ins.split("\n").length > 5) found.add("paste of many lines");
      if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(ins)) found.add("emoji");
      if (/\p{M}|\u200D/u.test(ins)) found.add("combining characters");
      if (ins.includes("\r\n")) found.add("CRLF");
      if (/^(- |\d+\. )/m.test(ins)) found.add("a list");
      if (/^\|.*\|/m.test(ins)) found.add("a table");
      if (ins.includes("```")) found.add("a code fence");
    }
  }
  if (base.text === "") found.add("empty text");
  if (edits.length >= 200) found.add("two hundred edits or more");
  return found;
}
