// Property test for renameBlockTags (blockTags.ts): renaming one tag never takes another entry of the same `{…}` away.
// DB-free; seed and run count from PROPS_SEED / PROPS_RUNS.

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { renameBlockTags } from "../../blockTags.js";

// Names that differ only in case are different tags.
const name = fc.constantFrom("Foo", "foo", "New", "new", "甲", "a/b", "k: v");
const entries = (body: string) => body.slice(body.indexOf("{") + 1, -1).split(", ");

describe("renameBlockTags keeps every entry it does not rename", () => {
  it("leaves out only a renamed entry that repeats another", () => {
    fc.assert(fc.property(fc.array(name, { minLength: 1, maxLength: 6 }), name, name, (names, from, to) => {
      fc.pre(!from.includes(":") && !to.includes(":"));
      const after = entries(renameBlockTags(`p {${names.join(", ")}}`, (written) => (written === from ? to : null)));
      const kept = names.filter((n) => n !== from);
      // Every other entry, as many times as it was written and in its order; the new name once when nothing else had it.
      expect(after.filter((n) => n !== to || kept.includes(to))).toEqual(kept);
      if (names.includes(from)) expect(after).toContain(to);
      expect(after.length).toBeLessThanOrEqual(names.length);
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  });
});
