import { describe, expect, it } from "vitest";
import { appendAll, highest, lowest, spliceAll } from "./appendAll.js";

const many = Array.from({ length: 400_000 }, (_, i) => i);

describe("array helpers that take no argument per item", () => {
  it("append, splice and pick the extremes of an array too large to spread", () => {
    const out = [-1];
    appendAll(out, many);
    expect(out.length).toBe(many.length + 1);
    const target = ["a", "b", "c"] as unknown[];
    spliceAll(target, 1, 1, many);
    expect([target[0], target[1], target.at(-2), target.at(-1), target.length]).toEqual(["a", 0, many.length - 1, "c", many.length + 2]);
    expect([highest(1, many), lowest(Infinity, many)]).toEqual([many.length - 1, 0]);
  });

  it("answer as the spread calls do", () => {
    const a = [1, 2, 3, 4, 5], b = [...a];
    a.splice(1, 2, 9, 8, 7);
    spliceAll(b, 1, 2, [9, 8, 7]);
    expect(b).toEqual(a);
    expect([highest(1, []), lowest(5, [7, 3])]).toEqual([Math.max(1), Math.min(5, 7, 3)]);
  });
});
