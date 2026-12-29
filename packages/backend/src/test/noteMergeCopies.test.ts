// Single cases of how the paragraph merge (services/noteMerge) counts and pairs texts that stand more than once. The random ones are in
// properties/noteMergeRepeated.property.test.ts. Pure, no database.
import { describe, expect, it } from "vitest";
import { splitUnits } from "../services/eventLog/bodyMergeMoves.js";
import { fewestShown } from "../services/noteMerge/check.js";
import { keptPairs } from "../services/noteMerge/compose.js";
import { mergeUndo } from "../services/noteMerge/undo.js";

describe("the fewest times an answer may show a text", () => {
  it("is what every side left of the base and all they added", () => {
    expect(fewestShown(2, [1, 1])).toBe(0); // each may have taken another copy
    expect(fewestShown(1, [2, 3])).toBe(2);
    expect(fewestShown(1, [3])).toBe(3);
    expect(fewestShown(1, [0])).toBe(0);
  });

  it("is what every side holds once places tell nothing", () => {
    expect(fewestShown(2, [1, 1], false)).toBe(1);
  });
});

describe("pairing a stretch whose copies changed number", () => {
  const units = (text: string) => splitUnits(text).units;
  it.each([["丁\n\n甲\n", "甲\n\n甲\n"], ["甲\n\n乙\n", "甲\n\n甲\n"]])("pairs nothing by place when %j became %j", (base, side) => {
    expect(keptPairs(units(base), units(side))).toEqual([]);
  });
});

describe("undoing a run beside two copies", () => {
  it("keeps one of them where the person removed one and the undo rewrites the other", () => {
    expect(mergeUndo("乙句\n\n乙句\n", "乙句話\n", "乙句\n")).toMatchObject({ clean: false, merged: "乙句\n" });
  });
});
