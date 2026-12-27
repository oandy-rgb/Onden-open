// One side's moves are merge rule 8 (services/noteMerge/paragraphs.ts MOVED_MERGE_RULE): carried by a save and by the view of two
// heads under it, and by neither under rule 5.
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { mergeHeads, mergeSavedText } from "../services/noteMerge/index.js";
import { MOVED_MERGE_RULE } from "../services/noteMerge/paragraphs.js";
import type { Unit } from "../spine/stampedMerge/index.js";

// no database here: no history says what was dragged
vi.mock("../services/bodyLineage.js", async (original) => ({ ...(await original<typeof import("../services/bodyLineage.js")>()), movesBetween: async () => [] }));

const build = vi.hoisted(() => ({ rule: 5 }));
vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), get CURRENT_BODY_MERGE_RULE() { return build.rule; },
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));

// an empty join and move: the lines glue the two paragraphs left behind and say merged
const BASE = "甲段講天氣很好。\n\n乙段說午餐吃麵。\n\n丙段記下週要考試。\n\n丁段寫回家作業。";
const MOVED = "甲段講天氣很好。\n\n丙段記下週要考試。\n\n丁段寫回家作業。\n\n乙段說午餐吃麵。";
const JOINED = "甲段講天氣很好。\n乙段說午餐吃麵。\n\n丙段記下週要考試。\n\n丁段寫回家作業。";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const head = (text: string, origin: string, wall: number) =>
  ({ value: text, meta: { base: sha(BASE) }, stamp: { wall, counter: 0, origin, seq: 1 } });
const unit = [head(MOVED, "b", 2), head(JOINED, "a", 1)] as unknown as Unit;
const view = () => mergeHeads("note", unit, async () => BASE);

describe("the rule that carries one side's moves", () => {
  it("keeps the move under it, where the lines said merged and glued two paragraphs", async () => {
    build.rule = 5;
    expect(mergeSavedText(BASE, JOINED, MOVED, { by: "person" }).clean).toBe(true);
    expect((await view()).resolution.kind).toBe("merged");
    build.rule = MOVED_MERGE_RULE;
    expect(mergeSavedText(BASE, JOINED, MOVED, { by: "person" })).toMatchObject({ clean: true, merged: MOVED });
    expect((await view()).resolution).toMatchObject({ kind: "merged", text: MOVED });
  });
});
