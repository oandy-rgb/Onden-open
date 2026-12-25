// Taking the old `^id` marks out of a body ends on every input, blank lines at the top included. DB-free; seed and run
// count from PROPS_SEED / PROPS_RUNS. A call that does not end cannot be stopped by the test timeout (it never yields),
// so each one runs under `vm`'s, which can.

import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { legacyIdShift, stripLegacyIds } from "../../legacyBlockIds.js";

const within = <T>(call: () => T): T => runInNewContext("call()", { call }, { timeout: 5000 }) as T;

const piece = fc.constantFrom("\n", "\n", "\n", " ", "\t", ">", "^abc", "^x1", " ^d2", "text", "中", "- ", "# ", "```", "|a|", "\r");
const body = fc.array(piece, { maxLength: 24 }).map((parts) => parts.join(""));

describe("stripping the old ^id marks always ends", () => {
  it.each(["\n^abc", "\n\n^abc", " \n^abc\n", ">\n^abc", "\r\n^abc"])("a mark under nothing but blank lines: %j", (markdown) => {
    const out = within(() => stripLegacyIds(markdown));
    if (!("refused" in out)) expect(out.markdown).not.toContain("^abc");
  });

  it("any body", () => {
    fc.assert(fc.property(body, (markdown) => {
      const out = within(() => stripLegacyIds(markdown));
      const end = within(() => legacyIdShift(markdown)(markdown.length));
      expect(end).toBeGreaterThanOrEqual(0);
      if (!("refused" in out)) expect(out.markdown.length).toBeLessThanOrEqual(markdown.length);
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  });
});
