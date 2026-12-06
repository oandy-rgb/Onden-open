// cursorBefore: the `since` a test syncs from, a little before an event id. The negative control is the fresh database:
// the old per-file `MAX(id) - 256` gave a negative cursor there, which /api/sync (a strict cursor since syncSince) answers 400.
import { describe, it, expect } from "vitest";
import { cursorBefore } from "./syncCursor.js";

describe("cursorBefore", () => {
  it("on a fresh database (no events, or fewer than the back-off) it is 0, never negative", () => {
    for (const head of [0, "0", 1n, "100", 255, "256", null, undefined, ""]) expect(cursorBefore(head)).toBe(0);
    // What the old helper computed for 100 events: a cursor the strict route refuses.
    expect(Number(BigInt("100") - 256n)).toBeLessThan(0);
  });

  it("steps back 256 ids, as an integer JS number", () => {
    expect(cursorBefore("1000")).toBe(744);
    expect(cursorBefore(257n)).toBe(1);
    const huge = 2n ** 60n;
    const c = cursorBefore(huge.toString());
    expect(Number.isInteger(c)).toBe(true);
    expect(BigInt(c)).toBeLessThanOrEqual(huge);
  });
});
