// 重播引擎對拍：Lean 模型（formal/lean/Onden/Replay.lean 的執行檔 `onden-replay`）和產品的 `@onden/markdown/replay`（`mergeInOrder`）。
// 亂數歷史：三個寫的人，各自打、刪、換掉，有時收別人的；同一批修改再排成幾種合乎因果的先後。每一種先後兩邊算出的字要相同，
// 產品的各種先後之間也要相同（一般分岔歷史的「先後不影響字」沒有證明，只在這裡查）。
//
// 沒有執行檔時按名字略過；CI 設 ONDEN_REQUIRE_LEAN=1 就失敗。長跑：LEAN_DIFF_RUNS；重播某一次：LEAN_DIFF_SEED。
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mergeInOrder, type EditOp, type Step } from "@onden/markdown/replay";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { seedFrom } from "./helpers/propsConfig.js";

const BINARY = process.env.ONDEN_REPLAY_MODEL ?? fileURLToPath(new URL("../../../../formal/lean/.lake/build/bin/onden-replay", import.meta.url));
const REQUIRED = process.env.ONDEN_REQUIRE_LEAN === "1";
const RUNS = Number(process.env.LEAN_DIFF_RUNS ?? 500);
const SEED = seedFrom("LEAN_DIFF_SEED");
const WRITERS = ["a", "b", "c"];

type Edit = { writer: number; seq: number; parents: number[]; ops: EditOp[] };
type History = { base: string; edits: Edit[] };
type Choice = { writer: number; receive: number | null; pos: number; del: number; ins: string; second: [number, number, string] | null };

const letters = fc.string({ unit: fc.constantFrom(..."xyz"), maxLength: 3 });
const choice: fc.Arbitrary<Choice> = fc.record({
  writer: fc.nat(2),
  receive: fc.option(fc.nat(2), { nil: null, freq: 2 }),
  pos: fc.nat(20),
  del: fc.nat(3),
  ins: letters,
  second: fc.option(fc.tuple(fc.nat(20), fc.nat(3), letters), { nil: null }),
});

/** `edits[i]` for `i` in `order`, as the product's steps; `parents` become positions in that order. */
function stepsOf(h: History, order: readonly number[]): Step[] {
  const at = new Map(order.map((edit, i) => [edit, i]));
  return order.map((i) => {
    const e = h.edits[i]!;
    return { identity: { origin: WRITERS[e.writer]!, seq: e.seq, ordinal: 0 }, parents: e.parents.map((p) => at.get(p)!), ops: e.ops };
  });
}

function productText(h: History, order: readonly number[]): string {
  const text = mergeInOrder(h.base, stepsOf(h, order));
  if (typeof text !== "string") throw new Error(`the product refused a history the generator made: ${JSON.stringify(h)}`);
  return text;
}

/** The choices played out: each writer edits the text of what it has seen. */
function historyOf(base: string, choices: readonly Choice[]): History {
  const h: History = { base, edits: [] };
  const seen = WRITERS.map(() => new Set<number>());
  const made = WRITERS.map(() => 0);
  for (const c of choices) {
    const mine = seen[c.writer]!;
    if (c.receive !== null) for (const i of seen[c.receive]!) mine.add(i);
    const version = [...mine].sort((a, b) => a - b);
    const length = productText(h, version).length;
    const ops: EditOp[] = [];
    const pos = c.pos % (length + 1);
    const del = Math.min(c.del, length - pos);
    ops.push([pos, del, c.ins]);
    if (c.second) {
      const from = pos + del + (c.second[0] % (length - pos - del + 1));
      ops.push([from, Math.min(c.second[1], length - from), c.second[2]]);
    }
    const covered = new Set(version.flatMap((i) => h.edits[i]!.parents));
    h.edits.push({ writer: c.writer, seq: ++made[c.writer]!, parents: version.filter((i) => !covered.has(i)), ops });
    mine.add(h.edits.length - 1);
  }
  return h;
}

/** A causal order of all the edits: of those whose parents are out, take the one `picks` says. */
function causalOrder(h: History, picks: readonly number[]): number[] {
  const out: number[] = [];
  const done = new Set<number>();
  for (let n = 0; n < h.edits.length; n++) {
    const ready = h.edits.map((_, i) => i).filter((i) => !done.has(i) && h.edits[i]!.parents.every((p) => done.has(p)));
    const next = ready[(picks[n] ?? 0) % ready.length]!;
    out.push(next);
    done.add(next);
  }
  return out;
}

type Case = { history: History; order: number[] };

/** The same history with every typed character different from every other, so a character of a result says which one it is. */
function distinct(h: History): History {
  let next = 0x4e00;
  const fresh = (s: string) => [...s].map(() => String.fromCharCode(next++)).join("");
  return { base: fresh(h.base), edits: h.edits.map((e) => ({ ...e, ops: e.ops.map(([p, d, s]): EditOp => [p, d, fresh(s)]) })) };
}

/** The text an edit was made on: its ancestors replayed. */
function textBefore(h: History, edit: number): string {
  const before = new Set<number>();
  for (let i = edit; i >= 0; i--) if (i === edit || before.has(i)) for (const p of h.edits[i]!.parents) before.add(p);
  return productText(h, [...before].sort((a, b) => a - b));
}

/** `rank`: the number the model is given for each writer's name (the product compares the names). */
function modelTexts(cases: readonly Case[], rank: (writer: number) => number = (w) => w): (string | null)[] {
  const units = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const input = cases.map(({ history, order }) => {
    const key = (i: number) => [rank(history.edits[i]!.writer), history.edits[i]!.seq, 0];
    return {
      base: units(history.base),
      edits: order.map((i) => ({ key: key(i), parents: history.edits[i]!.parents.map(key), ops: history.edits[i]!.ops.map(([p, d, s]) => [p, d, units(s)]) })),
    };
  });
  const out = execFileSync(BINARY, [], { input: JSON.stringify({ cases: input }), encoding: "utf8", maxBuffer: 1 << 28, timeout: 600_000 });
  return (JSON.parse(out) as { texts: (number[] | null)[] }).texts.map((t) => (t === null ? null : String.fromCharCode(...t)));
}

const scripts = fc.record({
  base: fc.string({ unit: fc.constantFrom(..."abc"), maxLength: 5 }),
  choices: fc.array(choice, { minLength: 1, maxLength: 14, size: "max" }),
  picks: fc.array(fc.array(fc.nat(11), { minLength: 14, maxLength: 14 }), { minLength: 3, maxLength: 3 }),
});

/** Every history in its own order and three drawn ones. */
function draw(runs: number) {
  return fc.sample(scripts, { numRuns: runs, seed: SEED }).map(({ base, choices, picks }) => {
    const history = historyOf(base, choices);
    return [history.edits.map((_, i) => i), ...picks.map((p) => causalOrder(history, p))].map((order) => ({ history, order }));
  });
}

describe.skipIf(!existsSync(BINARY) && !REQUIRED)("the replay model (formal/lean) and @onden/markdown/replay", () => {
  it(`random histories, several causal orders: the same text from both (seed ${SEED})`, () => {
    const groups = draw(RUNS);
    const cases = groups.flat();
    const model = modelTexts(cases);
    const wrong = cases.flatMap((c, n) => {
      const product = productText(c.history, c.order);
      const first = productText(c.history, c.history.edits.map((_, i) => i));
      return product === model[n] && product === first ? [] : [{ seed: SEED, ...c, product, model: model[n], first }];
    });
    expect(wrong.slice(0, 2)).toEqual([]);
    // the histories are not all one writer after another
    expect(groups.filter((g) => g.some((c) => c.order.join() !== g[0]!.order.join())).length).toBeGreaterThan(RUNS / 4);
  });

  it("the product: each typed character nobody deleted is in the text exactly once, and a deleted one is not", () => {
    let twice = 0;
    for (const group of draw(Math.min(RUNS, 500))) {
      const history = distinct(group[0]!.history);
      const typed = [...history.base, ...history.edits.flatMap((e) => e.ops.flatMap((op) => [...op[2]]))];
      const deleted = history.edits.flatMap((e, i) => {
        const before = textBefore(history, i);
        return e.ops.flatMap(([pos, del]) => [...before.slice(pos, pos + del)]);
      });
      const gone = new Set(deleted);
      twice += deleted.length - gone.size;
      for (const { order } of group) expect([...productText(history, order)].sort()).toEqual(typed.filter((c) => !gone.has(c)).sort());
    }
    // two writers deleting the same character happens in these histories
    expect(twice).toBeGreaterThan(0);
  });

  it("negative control: a model told the opposite order of writers gives other texts", () => {
    const cases = draw(Math.min(RUNS, 500)).flat();
    const model = modelTexts(cases, (w) => 2 - w);
    expect(cases.some((c, n) => productText(c.history, c.order) !== model[n])).toBe(true);
  });
});
