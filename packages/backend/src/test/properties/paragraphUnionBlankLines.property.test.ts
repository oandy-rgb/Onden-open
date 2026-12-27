// mergeWholeBlocks (the merge behind choosing a version): paragraphs a blank line apart stay apart, however the two
// sides thinned out the blank lines between them. Blank lines are compared as lines, so two sides each taking out another
// one of two used to leave none, and the paragraphs came out as one.
//
//   PROPS_SEED=<seed> npx vitest run src/test/properties/paragraphUnionBlankLines.property.test.ts
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeWholeBlocks } from "../../services/paragraphUnion.js";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";

const WORDS = ["甲段", "乙段", "丙段", "丁段"];
/** An empty line, or one that only looks empty. */
const blank = fc.constantFrom("", " ", "  ");
const gap = fc.array(blank, { minLength: 1, maxLength: 3 });
/** What a side leaves of a gap: at least one of its lines, in order. */
const kept = (size: number) => fc.subarray([...Array(size).keys()], { minLength: 1 });

const history = fc.array(gap, { minLength: 1, maxLength: WORDS.length - 1 }).chain((gaps) => fc.record({
  gaps: fc.constant(gaps),
  mine: fc.tuple(...gaps.map((g) => kept(g.length))),
  theirs: fc.tuple(...gaps.map((g) => kept(g.length))),
}));

const text = (gaps: readonly (readonly string[])[]) =>
  gaps.reduce((out, lines, i) => `${out}\n${lines.join("\n")}\n${WORDS[i + 1]}`, WORDS[0]!) + "\n";

describe("blank lines between paragraphs, thinned out by two sides", () => {
  it("never glues two paragraphs", () => {
    fc.assert(
      fc.property(history, ({ gaps, mine, theirs }) => {
        const side = (chosen: number[][]) => text(gaps.map((g, i) => chosen[i]!.map((at) => g[at]!)));
        const merged = mergeWholeBlocks(text(gaps), side(mine), side(theirs));
        expect(merged.split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean)).toEqual(WORDS.slice(0, gaps.length + 1));
      }),
      { seed: PROPS_SEED, numRuns: PROPS_RUNS },
    );
  });
});
