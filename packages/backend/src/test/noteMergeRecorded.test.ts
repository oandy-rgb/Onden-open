// A side that recorded what it moved (services/noteMerge/recorded.ts): the records say which paragraphs were dragged, and that a heading was dragged with
// everything under it (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.3).
import { describe, expect, it } from "vitest";
import { mergeParagraphs } from "../services/noteMerge/paragraphs.js";
import type { Drag } from "../services/blockMoves/index.js";

const [甲, 乙, 丙, 丁, 新] = ["甲段講天氣很好。", "乙段說午餐吃麵。", "丙段記下週要考試。", "丁段寫回家作業。", "新段是另外一件事。"];
const P = (...p: string[]) => p.join("\n\n");
/** The record of `block`, dragged from where it stands in `base` to where it stands in `text`. */
const dragged = (base: string, text: string, block: string, kind: Drag["kind"] = "block"): Drag =>
  ({ from: base.indexOf(block), len: block.length, at: text.indexOf(block), kind, by: { wall: 1, counter: 0, origin: "x", seq: 1 } });

/** Both orders of the sides, which must agree. */
function merged(base: string, x: string, moves: Drag[] | undefined, y: string) {
  const sides = [{ writer: { origin: "x", seq: 1 }, text: x, ...(moves && { moves }) }, { writer: { origin: "y", seq: 1 }, text: y }];
  const one = mergeParagraphs(base, sides), two = mergeParagraphs(base, [...sides].reverse());
  if (one?.clean) expect(two).toEqual(one);
  return one;
}
const clean = (text: string) => ({ merged: text, clean: true, conflicts: [] });

describe("a merge reads the moves a side recorded", () => {
  it("two neighbours changed places: the one dragged is the one that moved, and a paragraph added beside the other stays with it", () => {
    const base = P(甲, 乙), x = P(乙, 甲), y = P(甲, 新, 乙);
    expect(merged(base, x, [dragged(base, x, 乙)], y)).toEqual(clean(P(乙, 甲, 新)));
    expect(merged(base, x, [dragged(base, x, 甲)], y)).toEqual(clean(P(新, 乙, 甲)));
  });

  it("a section dragged to the end takes along what the other added at its end, however long it is", () => {
    for (let n = 1; n <= 6; n++) {
      const inside = Array.from({ length: n }, (_, k) => `第二節的第${"一二三四五六"[k]!}句話，講第${k}件事。`);
      const two = P("# 二", ...inside), three = P("# 三", 丙, 丁);
      const base = P("# 一", two, three), x = P("# 一", three, two), record = dragged(base, x, two, "section");
      expect(merged(base, x, [record], P("# 一", two, 新, three)), `n = ${n}`).toEqual(clean(P("# 一", three, two, 新)));
      // the other edited it as well
      const edited = two.replace("件事", "件大事");
      expect(merged(base, x, [record], P("# 一", edited, 新, three)), `n = ${n}, edited`).toEqual(clean(P("# 一", three, edited, 新)));
      // a new section after it is none of it, a new part of it is
      expect(merged(base, x, [record], P("# 一", two, "# 四", 新, three)), `n = ${n}, a new section`).toEqual(clean(P("# 一", "# 四", 新, three, two)));
      expect(merged(base, x, [record], P("# 一", two, "## 二之一", 新, "# 四", 甲, three)), `n = ${n}, both`).toEqual(clean(P("# 一", "# 四", 甲, three, two, "## 二之一", 新)));
    }
  });

  it("a block that is no section leaves behind what was added after it", () => {
    const base = P(甲, 乙, 丙), x = P(甲, 丙, 乙);
    expect(merged(base, x, [dragged(base, x, 乙)], P(甲, 乙, 新, 丙))).toEqual(clean(P(甲, 新, 丙, 乙)));
  });

  it("records that leave a move out, or name no whole paragraphs, are not believed: the moves are guessed as without them", () => {
    const base = P(甲, 乙, 丙, 丁), x = P(丁, 乙, 甲, 丙), y = P(甲, 新, 乙, 丙, 丁);
    const guessed = merged(base, x, undefined, y);
    expect(merged(base, x, [dragged(base, x, 丁)], y), "甲 and 乙 changed places too").toEqual(guessed);
    expect(merged(base, x, [{ ...dragged(base, x, 丁), len: 3 }], y)).toEqual(guessed);
    expect(merged(base, x, [], y)).toEqual(guessed);
  });
});
