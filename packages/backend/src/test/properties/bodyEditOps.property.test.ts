// The edits the edit log works out from two texts (services/bodyEditOps.ts deriveBodyEditOps; docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2.5):
// for any two texts, the edits turn the first into the second; they are front to back and do not overlap; no edit cuts a character in two (a surrogate
// pair) or inserts half of one; and they are a function of the two texts (worked out twice, the same). A ChangeSet's edits apply the same way the
// ChangeSet does. DB-free. Run count and seed: PROPS_RUNS / PROPS_SEED (helpers/propsConfig.ts).
import { ChangeSet, Text } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bodyEditOpsOf, deriveBodyEditOps } from "../../services/bodyEditOps.js";
import { applyBodyEditOps } from "../../spine/bodyEditOps.js";
import { check } from "../helpers/propsConfig.js";

/** Texts of a few characters that make the diff work: lines, spaces, two two-unit emoji that share their first half (a diff by code unit would cut
 *  between the halves), an accented letter, CJK. */
const text = fc.string({ unit: fc.constantFrom("a", "b", " ", "\n", "😀", "😁", "é", "字", "- [ ] "), maxLength: 40 });
/** A second text made from the first by a few edits (so the two share most of their text, as saves do), or any text. */
const pair = fc.oneof(
  fc.tuple(text, text),
  fc.tuple(text, fc.array(fc.tuple(fc.nat(), fc.nat(4), text), { maxLength: 4 })).map(([before, edits]) => {
    let after = before;
    for (const [at, del, ins] of edits) {
      const chars = Array.from(after);
      const pos = chars.length === 0 ? 0 : at % (chars.length + 1);
      after = [...chars.slice(0, pos), ...Array.from(ins), ...chars.slice(pos + del)].join("");
    }
    return [before, after] as [string, string];
  }),
);

describe("the edits worked out from two texts", () => {
  it("turn the first into the second, front to back, never cutting a character in two; the same texts give the same edits", () => {
    check(fc.property(pair, ([before, after]) => {
      const ops = deriveBodyEditOps(before, after);
      expect(applyBodyEditOps(before, ops)).toBe(after);
      expect(deriveBodyEditOps(before, after)).toEqual(ops);
      if (before === after) expect(ops).toEqual([]);
      for (let i = 1; i < ops.length; i++) expect(ops[i]![0]).toBeGreaterThanOrEqual(ops[i - 1]![0] + ops[i - 1]![1]);
    }));
  });

  it("a ChangeSet's edits do what the ChangeSet does", () => {
    check(fc.property(pair, ([before, after]) => {
      // a ChangeSet of the anchors' kind (edits joined when close), as the editor sends one
      const cs = ChangeSet.of(deriveBodyEditOps(before, after).map(([from, del, insert]) => ({ from, to: from + del, insert })), before.length);
      expect(applyBodyEditOps(before, bodyEditOpsOf(cs))).toBe(cs.apply(Text.of(before.split("\n"))).toString());
    }));
  });

  it("edits that do not fit the text are refused: out of range, out of order, overlapping, cutting an emoji in two, inserting half of one", () => {
    expect(applyBodyEditOps("abc", [[1, 1, "X"]])).toBe("aXc");
    expect(applyBodyEditOps("abc", [[2, 2, ""]])).toBeNull();
    expect(applyBodyEditOps("abc", [[2, 0, "x"], [1, 0, "y"]])).toBeNull();
    expect(applyBodyEditOps("abc", [[0, 2, "x"], [1, 0, "y"]])).toBeNull();
    expect(applyBodyEditOps("a😀b", [[2, 0, "x"]])).toBeNull();
    expect(applyBodyEditOps("ab", [[1, 0, "\uD83D"]])).toBeNull();
    expect(applyBodyEditOps("ab", [[1, 0, ""]])).toBeNull();
  });
});
