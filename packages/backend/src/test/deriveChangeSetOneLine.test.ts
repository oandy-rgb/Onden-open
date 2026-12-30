// A save that rewrites one line is most saves, and the change of a long note is derived on each of them: it takes no diff of the note's lines
// (services/blockAnchors/changes.ts). That the change is the one the diff gives is in properties/deriveChangeSet.property.test.ts. Pure, no database.
import { Text } from "@codemirror/state";
import { diffArrays } from "diff";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveChangeSet } from "../services/blockAnchors/changes.js";

vi.mock("diff", async (original) => {
  const real = await original<typeof import("diff")>();
  return { ...real, diffArrays: vi.fn(real.diffArrays) };
});

/** The text the derived change makes of `before`, and how many line diffs it took. */
function derived(before: string, after: string) {
  const text = deriveChangeSet(before, after).apply(Text.of(before.split("\n"))).toString();
  return { text, diffs: vi.mocked(diffArrays).mock.calls.length };
}

describe("the change of a save", () => {
  beforeEach(() => { vi.mocked(diffArrays).mockClear(); });

  it.each([
    ["the first line", "甲\n乙\n丙", "甲改\n乙\n丙"],
    ["a line in the middle", "甲\n乙\n丙", "甲\n改\n丙"],
    ["the last line", "甲\n乙\n丙", "甲\n乙\n丙改"],
  ])("takes no line diff when only %s was rewritten", (_where, before, after) => {
    expect(derived(before, after)).toEqual({ text: after, diffs: 0 });
  });

  it.each([
    ["two lines were rewritten", "甲\n乙\n丙\n丁", "甲\n改\n丙\n改"],
    ["the new line reads like the next one", "甲\n乙\n丙\n丁", "甲\n丙\n丙\n丁"],
    ["the old line reads like the next one", "甲\n乙\n乙\n丁", "甲\n改\n乙\n丁"],
  ])("asks the line diff when %s", (_what, before, after) => {
    expect(derived(before, after)).toEqual({ text: after, diffs: 1 });
  });
});
