// The tables whose units keep only the later of two writes that had not seen each other (spine/stampedMerge/dbUnits.ts RowSource `conflicts: "later-wins"`,
// unit.ts settleHeads), and the single units that do so in a table whose other units keep every head (`conflicts: { <field>: "later-wins" }`). Such a table drops the
// losing write on every node: nobody can be shown it, and nothing is stored in sync_stamp_heads for it; such a unit keeps it stored for its note's rescue but never
// shows it (unit.ts keptHeads). A table or a unit goes on these lists only with the owner's
// agreement (a link to it in the commit, as scripts/ratchetLib.mjs reads a `ratchet-override:`; for a new list, the decision it names), and only when no person has
// to judge which of two contradicting writes is right. The lists only shrink.
import { describe, expect, it } from "vitest";
import { UNIT_SOURCES } from "../../spine/stampedMerge/dbUnits.js";
import { conflictsByField, ruleOfField } from "../../spine/stampedMerge/unit.js";
/** A unit's rule as dbUnits.ts reads it (its `conflictRuleOf`): the table's setting, read per unit by unit.ts ruleOfField. */
const conflictRuleOf = (label: string, field: string) => ruleOfField(UNIT_SOURCES.find((u) => u.label === label)?.conflicts, field);

// ratchet:list later-wins-tables
const LATER_WINS_TABLES: Readonly<Record<string, string>> = {
  rss_seen: "a person's seen mark on a feed article: the owner's decision of 2026-12-03 (proposal rss-seen-sync §6 question 2): the later wins, no conflict is kept or shown",
};

/** The tables that also keep one head, a written value before a creation's (unit.ts `written-wins`). Listed for the same reason and on the same condition. */
// ratchet:list written-wins-tables
const WRITTEN_WINS_TABLES: Readonly<Record<string, string>> = {
  stickers: "a person's sticker's name, set, favourite and deleted state: of two writes the later wins, no conflict is shown (the owner's decision 6 of 2026-12-06, proposal stickers-2026-12-06 §8.3); a written value beats one that only came with a create (the owner's decision of 2026-12-24, https://github.com/oandy-rgb/Onden/pull/3202#issuecomment-8029833493)",
};

// ratchet:list later-wins-units
const LATER_WINS_UNITS: Readonly<Record<string, string>> = {
  "content_nodes.touched": "the time a write that changed no other counting unit gave a note's updated_at: the owner's decision 乙 of 2026-12-09 (issue #2554): both devices hold the same time, nothing a person sees changes, so two such times are not a conflict to show",
};

/** The tables that keep every head but show the furthest forward (unit.ts FurthestShown): nothing is dropped, so no owner's agreement is needed; listed so a
 *  table cannot change the head it shows unnoticed. */
const FURTHEST_TABLES: Readonly<Record<string, string>> = {
  actor_prefs: "a preference that only moves forward (services/actorPrefs.ts FORWARD_ORDER) shows the further of two devices' moves (A59); other keys have no order_key and show the later",
};

describe("the tables and units that keep only the later write", () => {
  it("are the listed ones, and every other table and unit keeps every head", () => {
    expect(UNIT_SOURCES.filter((s) => s.conflicts === "later-wins").map((s) => s.label).sort()).toEqual(Object.keys(LATER_WINS_TABLES).sort());
    expect(UNIT_SOURCES.filter((s) => s.conflicts === "written-wins").map((s) => s.label).sort()).toEqual(Object.keys(WRITTEN_WINS_TABLES).sort());
    expect(UNIT_SOURCES.flatMap((s) => Object.keys(conflictsByField(s.conflicts) ?? {}).map((f) => `${s.label}.${f}`)).sort()).toEqual(Object.keys(LATER_WINS_UNITS).sort());
    for (const s of UNIT_SOURCES) {
      for (const f of ["*", ...Object.keys(s.fields)]) {
        const rule = conflictRuleOf(s.label, f);
        if (s.label in LATER_WINS_TABLES || `${s.label}.${f}` in LATER_WINS_UNITS) expect(rule, `${s.label}.${f}`).toBe("later-wins");
        else if (s.label in WRITTEN_WINS_TABLES) expect(rule, `${s.label}.${f}`).toBe("written-wins");
        // every head stays: unset, or only the head shown is chosen otherwise (unit.ts FurthestShown)
        else if (s.label in FURTHEST_TABLES) expect(typeof rule === "object" && typeof rule.furthest, `${s.label}.${f}`).toBe("function");
        else expect(rule, `${s.label}.${f}`).toBe("keep");
      }
    }
  });
  it("a JSON column's keys keep every head", () => {
    expect(conflictRuleOf("spaces.capabilities", "switch:x")).toBe("keep");
    expect(conflictRuleOf("content_nodes.tag_schema", "key:touched")).toBe("keep");
  });
});
