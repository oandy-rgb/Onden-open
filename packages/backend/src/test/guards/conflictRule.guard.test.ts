// The tables whose units keep only the later of two writes that had not seen each other (spine/stampedMerge/dbUnits.ts RowSource `conflicts: "later-wins"`,
// unit.ts settleHeads), and the single units that do so in a table whose other units keep every head (`conflicts: { <field>: "later-wins" }`). Such a unit drops the
// losing write on every node: nobody can be shown it, and nothing is stored in sync_stamp_heads for it. A table or a unit goes on these lists only with the owner's
// agreement (a link to it in the commit, as scripts/ratchetLib.mjs reads a `ratchet-override:`; for a new list, the decision it names), and only when no person has
// to judge which of two contradicting writes is right. The lists only shrink.
import { describe, expect, it } from "vitest";
import { UNIT_SOURCES } from "../../spine/stampedMerge/dbUnits.js";
import { ruleOfField } from "../../spine/stampedMerge/unit.js";
/** A unit's rule as dbUnits.ts reads it (its `conflictRuleOf`): the table's setting, read per unit by unit.ts ruleOfField. */
const conflictRuleOf = (label: string, field: string) => ruleOfField(UNIT_SOURCES.find((u) => u.label === label)?.conflicts, field);

// ratchet:list later-wins-tables
const LATER_WINS_TABLES: Readonly<Record<string, string>> = {
  rss_seen: "a person's seen mark on a feed article: the owner's decision of 2026-12-03 (proposal rss-seen-sync §6 question 2): the later wins, no conflict is kept or shown",
  stickers: "a person's sticker's name, set, favourite and deleted state: the owner's decision 6 of 2026-12-06 (proposal stickers-2026-12-06 §8.3): the later rename or move wins, no conflict is shown",
};

// ratchet:list later-wins-units
const LATER_WINS_UNITS: Readonly<Record<string, string>> = {
  "content_nodes.touched": "the time a write that changed no other counting unit gave a note's updated_at: the owner's decision 乙 of 2026-12-09 (issue #2554): both devices hold the same time, nothing a person sees changes, so two such times are not a conflict to show",
};

describe("the tables and units that keep only the later write", () => {
  it("are the listed ones, and every other table and unit keeps every head", () => {
    expect(UNIT_SOURCES.filter((s) => s.conflicts === "later-wins").map((s) => s.label).sort()).toEqual(Object.keys(LATER_WINS_TABLES).sort());
    expect(UNIT_SOURCES.flatMap((s) => (typeof s.conflicts === "object" ? Object.keys(s.conflicts).map((f) => `${s.label}.${f}`) : [])).sort()).toEqual(Object.keys(LATER_WINS_UNITS).sort());
    for (const s of UNIT_SOURCES) {
      for (const f of ["*", ...Object.keys(s.fields)]) {
        const listed = s.label in LATER_WINS_TABLES || `${s.label}.${f}` in LATER_WINS_UNITS;
        expect(conflictRuleOf(s.label, f), `${s.label}.${f}`).toBe(listed ? "later-wins" : "keep");
      }
    }
  });
  it("a JSON column's keys keep every head", () => {
    expect(conflictRuleOf("spaces.capabilities", "switch:x")).toBe("keep");
    expect(conflictRuleOf("content_nodes.tag_schema", "key:touched")).toBe("keep");
  });
});
