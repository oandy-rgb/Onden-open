// A file taken in from another device is "brought over", and the page may ask the database what it holds, only when what is in memory is what is stored (browser/saveLoop.ts memoryIsStored).
import { describe, expect, it } from "vitest";
import type { BridgeSaveState } from "@onden/markdown";
import { memoryIsStored } from "../browser/saveLoop.js";

const state = (over: Partial<BridgeSaveState>): BridgeSaveState => ({ store: "opfs", lastSavedAt: 1, lastCopyMs: 5, lastCopyBytes: 10, unsaved: false, changes: 1, failed: false, journal: true, journalSkipped: 0, ...over });

describe("memoryIsStored", () => {
  it("is true only when the last write did not fail and nothing is newer than the copy", () => {
    expect(memoryIsStored(state({}))).toBe(true);
    expect(memoryIsStored(state({ failed: true }))).toBe(false);
    expect(memoryIsStored(state({ unsaved: true }))).toBe(false);
    // a page that changed nothing since it opened holds the copy it opened from (a file refused before anything was written)
    expect(memoryIsStored(state({ lastSavedAt: null }))).toBe(true);
  });
  it("is false with no storage at all: that store never writes and never says failed", () => {
    expect(memoryIsStored(state({ store: "none", failed: false, unsaved: false }))).toBe(false);
  });
});
