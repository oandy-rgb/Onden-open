import { describe, expect, it } from "vitest";
import { choiceOf, parsePageRange } from "../modules/handwriting/pagePick";

// The page picker of 「＋ 新增一頁 › PDF…」 (modules/handwriting/pagePick, used by AddPageSheet): a typed range, and what a file's choice hands over.

describe("choosing pages of a PDF", () => {
  it("reads a typed range within the file; anything else is not read", () => {
    expect([...parsePageRange("1-3, 5", 6)!]).toEqual([1, 2, 3, 5]);
    expect([...parsePageRange("2，4～5", 6)!]).toEqual([2, 4, 5]);
    for (const bad of ["", "0", "7", "3-1", "1-9", "a", "1--2"]) expect(parsePageRange(bad, 6), bad).toBeNull();
  });

  it("every page chosen hands over 'all' (the pages follow the file to its end); some hand over their numbers in order; none, nothing", () => {
    const file = new File(["%PDF"], "a.pdf");
    expect(choiceOf({ file, count: 3, chosen: new Set([1, 2, 3]) })).toEqual({ file, pages: "all" });
    expect(choiceOf({ file, count: 3, chosen: new Set([3, 1]) })).toEqual({ file, pages: [1, 3] });
    expect(choiceOf({ file, count: 3, chosen: new Set() })).toBeNull();
  });
});
