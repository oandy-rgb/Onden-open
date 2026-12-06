// The tables whose units keep only the later of two writes that had not seen each other (spine/stampedMerge/dbUnits.ts RowSource `conflicts: "later-wins"`,
// unit.ts settleHeads). Such a table drops the losing write on every node: nobody can be shown it, and nothing is stored in sync_stamp_heads for it. A table goes on
// this list only with the owner's agreement (a link to it in the commit, as scripts/ratchetLib.mjs reads a `ratchet-override:`), and only when no person has to judge
// which of two contradicting writes is right. The list only shrinks.
import { describe, expect, it } from "vitest";
import { UNIT_SOURCES } from "../../spine/stampedMerge/dbUnits.js";
import type { ConflictRule } from "../../spine/stampedMerge/unit.js";
/** A table's rule as dbUnits.ts reads it (its `conflictRuleOf`). */
const conflictRuleOf = (label: string): ConflictRule => UNIT_SOURCES.find((u) => u.label === label)?.conflicts ?? "keep";

// ratchet:list later-wins-tables
const LATER_WINS_TABLES: Readonly<Record<string, string>> = {
  rss_seen: "a person's seen mark on a feed article: the owner's decision of 2026-12-03 (proposal rss-seen-sync §6 question 2): the later wins, no conflict is kept or shown",
  stickers: "a person's sticker's name, set, favourite and deleted state: the owner's decision 6 of 2026-12-06 (proposal stickers-2026-12-06 §8.3): the later rename or move wins, no conflict is shown",
};

describe("the tables that keep only the later write", () => {
  it("are the listed ones, and every other table keeps every head", () => {
    expect(UNIT_SOURCES.filter((s) => s.conflicts === "later-wins").map((s) => s.label).sort()).toEqual(Object.keys(LATER_WINS_TABLES).sort());
    for (const s of UNIT_SOURCES) expect(conflictRuleOf(s.label), s.label).toBe(s.label in LATER_WINS_TABLES ? "later-wins" : "keep");
  });
  it("a JSON column's keys keep every head", () => {
    expect(conflictRuleOf("spaces.capabilities")).toBe("keep");
  });
});
