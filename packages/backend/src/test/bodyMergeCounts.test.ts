// What the body merge counts as doubled, dropped or left out (services/eventLog/bodyMergeLoss.ts), and which paragraphs
// it takes for moved (mergeUnits in bodyMergeMoves.ts). Small named documents; also killers of the changed-lines
// mutation gate (vitest.mutation.changedLines.config.ts).
import { describe, expect, it } from "vitest";
import { heldTwice, mergeLossProblems } from "../services/eventLog/bodyMergeLoss.js";
import { mergeBody, mergeUnits } from "../services/eventLog/bodyMergeMoves.js";

/** A note holding one and the same line `n` times. */
const times = (n: number) => "買牛奶\n".repeat(n);
/** The kinds of problem for a line the base, the two writers and the merge hold that many times. */
const kinds = (base: number, incoming: number, current: number, merged: number) =>
  mergeLossProblems(times(base), times(incoming), times(current), times(merged)).map((p) => p.kind);

describe("mergeLossProblems: how often a line may stand after two writers changed its count", () => {
  it.each([
    // [what happened, base, incoming, current, merged, problems]
    ["both add it once, the merge holds it once", 0, 1, 1, 1, []],
    ["both add it once, the merge holds both", 0, 1, 1, 2, []],
    ["both add it once, the merge holds three", 0, 1, 1, 3, ["doubled"]],
    ["both add it once, the merge holds none", 0, 1, 1, 0, ["dropped"]],
    ["one adds one and the other two: three is both", 0, 1, 2, 3, []],
    ["one adds one and the other two: four is too many", 0, 1, 2, 4, ["doubled"]],
    ["both remove the only one", 1, 0, 0, 0, []],
    ["both remove it, the merge keeps it", 1, 0, 0, 1, ["doubled"]],
    ["one removes two, the other one: two removed", 3, 1, 2, 1, []],
    ["one removes two, the other one: all three removed", 3, 1, 2, 0, []],
    ["one removes two, the other one: only one removed", 3, 1, 2, 2, ["doubled"]],
    ["one removes one, the other two: only one removed", 3, 2, 1, 2, ["doubled"]],
    ["two and one removed of four: three removed", 4, 2, 3, 1, []],
    ["two and one removed of four: none left", 4, 2, 3, 0, ["left-out"]],
    ["one adds two, the other removes the one: two stand", 1, 3, 0, 2, []],
    ["one adds two, the other removes the one: three is too many", 1, 3, 0, 3, ["doubled"]],
    ["one removes the one, the other adds two: three is too many", 1, 0, 3, 3, ["doubled"]],
  ])("%s", (_name, base, incoming, current, merged, expected) => {
    expect(kinds(base, incoming, current, merged)).toEqual(expected);
  });

  it("calls a line one writer newly wrote, and the merge lacks, dropped", () => {
    const base = "開會\n";
    expect(mergeLossProblems(base, "開會\n帶筆電去教室\n", base, base)).toEqual([{ kind: "dropped", line: "帶筆電去教室" }]);
    expect(mergeLossProblems(base, base, "開會\n帶筆電去教室\n", base)).toEqual([{ kind: "dropped", line: "帶筆電去教室" }]);
  });
});

describe("heldTwice: a line held more often than the changes explain and than any one text holds it", () => {
  it.each([
    // [what happened, base, incoming, current, merged, held twice]
    ["both add it once and both copies stand", 0, 1, 1, 2, false],
    ["one adds it and the merge holds two", 0, 1, 0, 2, true],
    ["the other adds it and the merge holds two", 0, 0, 1, 2, true],
    ["a conflict only keeps the line the other removed", 1, 1, 0, 1, false],
    ["both remove one of two and the merge keeps two", 2, 1, 1, 2, false],
    ["one adds a copy, the other removes the line: the adder holds two", 1, 2, 0, 2, false],
    ["the same with the writers swapped", 1, 0, 2, 2, false],
    ["three where no text holds more than one", 1, 1, 1, 3, true],
  ])("%s", (_name, base, incoming, current, merged, held) => {
    expect(heldTwice(times(base), times(incoming), times(current), times(merged))).toEqual(held ? ["買牛奶"] : []);
  });
});

const P = {
  a: "甲段：星期一要交作業系統的報告。",
  b: "乙段：圖書館的書下週到期。",
  c: "丙段：社團開會改到地下室。",
  x: "新段：兩邊都記下的同一件事。",
  y: "新段：只有我這邊寫的午餐清單。",
  z: "新段：只有他那邊寫的晚餐清單。",
};
const doc = (...paras: string[]) => paras.join("\n\n") + "\n";
const merged = (r: ReturnType<typeof mergeUnits>) => (r && "merged" in r ? r.merged : r);

describe("mergeUnits: paragraphs added and moved at one place", () => {
  it("writes what both writers added at the same place once, then each writer's own", () => {
    const r = mergeUnits(doc(P.a, P.b), doc(P.a, P.x, P.y, P.b), doc(P.a, P.x, P.z, P.b));
    const text = merged(r) as string;
    expect(text.split(P.x)).toHaveLength(2);
    expect(text).toContain(P.y);
    expect(text).toContain(P.z);
    expect(text.indexOf(P.x)).toBeLessThan(text.indexOf(P.y));
  });

  it("keeps both when one writer adds at the top and the other moves a paragraph there", () => {
    const base = doc(P.a, P.b, P.c);
    const text = merged(mergeUnits(base, doc(P.y, P.a, P.b, P.c), doc(P.c, P.a, P.b))) as string;
    expect([...text.split("\n\n")].map((t) => t.trim()).sort()).toEqual([P.a, P.b, P.c, P.y].sort());
  });

  it("takes a paragraph added after one the other writer moves along with it", () => {
    const base = doc(P.a, P.b, P.c);
    const added = doc(P.a, P.y, P.b, P.c), moved = doc(P.b, P.c, P.a);
    for (const [incoming, current] of [[added, moved], [moved, added]] as const)
      expect(mergeUnits(base, incoming, current)).toEqual({ merged: doc(P.b, P.c, P.a, P.y), conflicts: [], kinds: [] });
  });

  it("says move-move when the two writers move one paragraph to different places", () => {
    expect(mergeUnits(doc(P.a, P.b, P.c), doc(P.b, P.a, P.c), doc(P.a, P.c, P.b))).toEqual({ order: "move-move", kinds: [] });
  });

  // Counted work, not a clock: a long run one writer added is walked once, not once from each of its paragraphs.
  it.each(["incoming", "current"] as const)("does work in proportion to a long run the %s side alone added", (side) => {
    const base = doc(P.a, P.b);
    const count = 400;
    const run = doc(P.a, ...Array.from({ length: count }, (_, i) => `第${i}段是新寫的，編號${i}。`), P.b);
    const other = doc(P.a, P.b + "（改）");
    // Not vi.spyOn: the spy records its calls with push.
    const push = Array.prototype.push;
    let pushes = 0;
    try {
      Array.prototype.push = function (this: unknown[], ...items: unknown[]) { pushes++; return Reflect.apply(push, this, items) as number; };
      const r = side === "incoming" ? mergeUnits(base, run, other) : mergeUnits(base, other, run);
      Array.prototype.push = push;
      expect(merged(r)).toContain(`第${count - 1}段`);
    } finally {
      Array.prototype.push = push;
    }
    // About a dozen pushes per paragraph; walking the rest of the run from each one would be over count²/2 = 80,000.
    expect(pushes).toBeLessThan(count * 40);
  });
});

describe("mergeBody: whose order wins when both writers reorder three paragraphs", () => {
  const base = doc(P.a, P.b, P.c);

  it("is clean when the order one writer's move asks for only differs around a paragraph the other moved", () => {
    expect(mergeBody(base, doc(P.a, P.c, P.b), doc(P.b, P.c, P.a))).toEqual({ merged: doc(P.c, P.b, P.a), clean: true, conflicts: [] });
  });

  it("is a conflict when a paragraph one writer moved would end up behind one it was put in front of", () => {
    const incoming = doc(P.a, P.c, P.b), current = doc(P.c, P.a, P.b);
    const r = mergeBody(base, incoming, current);
    expect(r).toMatchObject({ merged: incoming, clean: false, conflicts: [{ incoming, current }] });
  });

  it("is a conflict when a paragraph one writer newly added shows the order neither asked for", () => {
    const incoming = doc(P.a, P.c, P.b, P.y), current = doc(P.z, P.b, P.a, P.c);
    expect(mergeBody(base, incoming, current)).toMatchObject({ merged: incoming, clean: false, conflicts: [{ incoming, current }] });
  });
});
