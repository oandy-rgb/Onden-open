// The paragraph merge's own safety net (services/noteMerge/check.ts) and its one definition of "the same paragraph, edited" (same.ts), each asked
// for what its comment promises. A wrong answer here says "merged" over a lost or doubled word, or asks a person for nothing.
import { describe, expect, it } from "vitest";
import { breaksTheTexts } from "../services/noteMerge/check.js";
import { editedFrom, sameParagraph } from "../services/noteMerge/same.js";
import { splitUnits, type Unit } from "../services/eventLog/index.js";

const units = (...paragraphs: string[]): Unit[] => paragraphs.length ? splitUnits(paragraphs.join("\n\n")).units : [];

describe("breaksTheTexts: what is wrong with a merge whatever was meant", () => {
  const base = units("甲", "乙");

  it("a paragraph every side holds is shown less often than all of them hold it", () => {
    expect(breaksTheTexts(base, [base, base], units("甲"), [])).toBe(true);
    expect(breaksTheTexts(base, [base, base], base, [])).toBe(false);
    // one side removed it: it may go
    expect(breaksTheTexts(base, [base, units("甲")], units("甲"), [])).toBe(false);
    // held twice by every side, shown once
    const twice = units("甲", "甲");
    expect(breaksTheTexts(twice, [twice, twice], units("甲"), [])).toBe(true);
  });

  it("a paragraph a side added is neither shown nor offered", () => {
    const sides = [units("甲", "乙", "新的"), base];
    expect(breaksTheTexts(base, sides, base, [])).toBe(true);
    expect(breaksTheTexts(base, sides, base, units("新的"))).toBe(false);
    expect(breaksTheTexts(base, sides, units("甲", "乙", "新的"), null)).toBe(false);
  });

  it("said merged: what both sides gained may stand twice, one more than that is put twice", () => {
    const sides = [units("甲", "乙", "丙"), units("甲", "乙", "丙丙")];
    expect(breaksTheTexts(base, sides, units("甲", "乙", "丙", "丙丙"), null)).toBe(false);
    expect(breaksTheTexts(base, sides, units("甲", "乙", "丙", "丙丙", "丙丙丙"), null)).toBe(true);
    // the same merge said as a conflict may keep what a side took out, so it is not asked
    expect(breaksTheTexts(base, sides, units("甲", "乙", "丙", "丙丙", "丙丙丙"), [])).toBe(false);
  });

  it("a word put twice is seen though the deletion of another word hides its letters", () => {
    const was = units("god");
    expect(breaksTheTexts(was, [units("god", "dog"), []], units("dog", "dog"), null)).toBe(true);
    expect(breaksTheTexts(was, [units("god", "dog"), []], units("dog"), null)).toBe(false);
  });

  it("a symbol or a picture typed by nobody is caught, a ticked box and a list mark are not text", () => {
    const list = units("- [ ] 牛奶", "- [ ] 雞蛋");
    const ticked = [units("- [x] 牛奶", "- [ ] 雞蛋"), units("- [ ] 牛奶", "- [x] 雞蛋")];
    expect(breaksTheTexts(list, ticked, units("- [x] 牛奶", "- [x] 雞蛋"), null)).toBe(false);
    expect(breaksTheTexts(list, ticked, units("- [x] 牛奶😀", "- [x] 雞蛋"), null)).toBe(true);
  });
});

describe("editedFrom: which base paragraph a new paragraph is, edited", () => {
  const all = (base: Unit[]) => base.map((_, i) => i);
  const found = (base: Unit[], now: Unit[], among = all(base)) =>
    [...editedFrom(base, now, among)].map(([u, i]) => [u.key, base[i]!.key]);
  const filler = (n: number) => Array.from({ length: n }, (_, i) => String.fromCodePoint(0x5000 + 3 * i, 0x5001 + 3 * i, 0x5002 + 3 * i));

  it("finds the most alike of the ones asked about, of the same kind, however far it went", () => {
    const base = units("星期三晚上開社團幹部會議", ...filler(30), "圖書館借的兩本書記得歸還");
    const moved = units(...filler(30), "星期三晚上開社團幹部會議喔", "- 圖書館借的兩本書記得歸還");
    expect(found(base, moved)).toEqual([["星期三晚上開社團幹部會議喔", "星期三晚上開社團幹部會議"]]);
    expect(found(base, moved, [31])).toEqual([]);
    expect(found(base, moved, [])).toEqual([]);
  });

  it("of two look-alikes it takes the closer one", () => {
    const base = units("星期三晚上開社團幹部大會議", "星期三晚上開社團幹部會議");
    expect(found(base, units("星期三晚上開社團幹部會議了"))).toEqual([["星期三晚上開社團幹部會議了", "星期三晚上開社團幹部會議"]]);
  });

  it("where too many paragraphs share a pair to point at any, it is still found near where it stands, on either side", () => {
    // the same words in every paragraph but two characters of its own at the end
    const line = (i: number) => `每週固定要交的那一份作業報告${String.fromCodePoint(0x6000 + 2 * i, 0x6001 + 2 * i)}`;
    const base = units(...Array.from({ length: 100 }, (_, i) => line(i)));
    const edited = `${line(0).slice(0, -2)}喔喔`; // no pair of its own left: only its place tells it
    for (const at of [0, 8, 50, 92, 99]) {
      const now = units(...base.slice(0, at).map((u) => u.key), edited, ...base.slice(at + 1).map((u) => u.key));
      const [match] = found(base, now);
      expect(match, `at ${at}`).toBeDefined();
    }
  });

  it("Dice of exactly 0.65 is still the same paragraph, spaces apart", () => {
    // 20 pairs each, 13 shared
    const a = Array.from({ length: 21 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    const b = [...a.slice(0, 14), ...Array.from({ length: 7 }, (_, i) => String.fromCodePoint(0x4f00 + i))];
    const [x, y] = [units(a.join(""))[0]!, units(b.join(""))[0]!];
    expect(sameParagraph(x, y)).toBe(true);
    expect(sameParagraph(x, units([...b.slice(0, 13), ..."零壹貳參肆伍陸柒"].join(""))[0]!)).toBe(false);
    expect(found([x], [y])).toHaveLength(1);
  });
});
