// A save derives its ChangeSet from the two texts. When very many lines differ (a find-and-replace,
// a re-indent, an import over a long note) a plain line diff takes the square of that number.

import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { bestRatio, MAX_RATIO } from "../../../markdown/src/linearTiming.testing.js";
import { deriveChangeSet } from "../services/blockAnchors/changes.js";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line number ${i} of the big note`);
const applied = (before: string, after: string) => deriveChangeSet(before, after).apply(Text.of(before.split("\n"))).toString();

/** The note before and after, `n` lines long. */
const EDITS: Record<string, (n: number) => [string, string]> = {
  "a word changed on every tenth line": (n) => [lines(n).join("\n"), lines(n).map((l, i) => (i % 10 ? l : `${l} x`)).join("\n")],
  "every line changed": (n) => [lines(n).join("\n"), lines(n).map((l) => `  ${l}`).join("\n")],
  "every paragraph changed, blank lines between them": (n) => [lines(n / 2).join("\n\n"), lines(n / 2).map((l) => `  ${l}`).join("\n\n")],
  "the lines in reverse order": (n) => [lines(n).join("\n"), lines(n).reverse().join("\n")],
};

describe("deriveChangeSet on a long note", () => {
  // 5,000 and 20,000 lines (about 150,000 and 600,000 characters).
  for (const [name, edit] of Object.entries(EDITS)) {
    it(`grows with the note: ${name}`, () => {
      const [a, b] = edit(5_000), [c, d] = edit(20_000);
      expect(bestRatio(() => deriveChangeSet(a, b), () => deriveChangeSet(c, d)).ratio).toBeLessThan(MAX_RATIO);
    }, 120_000);

    it(`still turns the old text into the new one: ${name}`, () => {
      const [before, after] = edit(20_000);
      expect(applied(before, after)).toBe(after);
    }, 120_000);
  }

  it("past the line budget, keeps the unchanged lines out of the change", () => {
    const [before, after] = EDITS["a word changed on every tenth line"]!(20_000);
    let removed = 0, inserted = 0;
    deriveChangeSet(before, after).iterChanges((from, to, _b, _c, text) => { removed += to - from; inserted += text.length; });
    expect([removed, inserted]).toEqual([0, 2_000 * " x".length]);
  }, 120_000);

  // No line is there only once, so there is nothing to split at: the unchanged ones must still stay out of the
  // change, or the block anchors on them are lost.
  it("past the line budget, keeps unchanged repeated lines out of the change", () => {
    const before = Array.from({ length: 6_000 }, (_, i) => ["- [ ] 買牛奶", "## 待辦", "記得帶傘"][i % 3]!);
    const after = before.map((l, i) => (i % 3 === 0 ? `${l} x` : l));
    let removed = 0, inserted = 0;
    deriveChangeSet(before.join("\n"), after.join("\n")).iterChanges((from, to, _b, _c, text) => { removed += to - from; inserted += text.length; });
    expect([removed, inserted]).toEqual([0, 2_000 * " x".length]);
  }, 120_000);
});
