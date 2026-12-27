// The paragraph merge (services/noteMerge): one side replaces a paragraph and the code block after it with two
// sentences, the other adds to that paragraph. A code block was not rewritten into a sentence, so the two sides are one
// conflict: the first writer's stretch is shown whole, never its paragraph with the other side's code block gone.
//
//   PROPS_SEED=<seed> npx vitest run src/test/properties/noteMergeKinds.property.test.ts
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { composeParagraphs } from "../../services/noteMerge/compose.js";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";

const paras = (...p: string[]) => p.join("\n\n") + "\n";
const WORDS = ["alder", "birch", "cedar", "maple", "willow", "poplar", "spruce", "walnut", "linden", "hazel", "olive", "rowan"];
/** Words used once each, so no paragraph of one history looks like another. */
const words = fc.shuffledSubarray(WORDS, { minLength: WORDS.length });

describe("a paragraph and its code block replaced by two sentences, the paragraph changed by the other side", () => {
  it("is one conflict that keeps the first writer's stretch whole", () => {
    fc.assert(
      fc.property(words, fc.boolean(), fc.boolean(), ([a, b, c, f, g, h, i, j], before, after) => {
        const around = (...middle: string[]) => paras(...(before ? [`${a} opening`] : []), ...middle, ...(after ? [`${b} closing`] : []));
        const code = `\`\`\`\nlet ${c} = 0;\n\`\`\``;
        // too short to be told alike once edited: the two paragraphs stand for each other only by their place
        const paragraph = "P2";
        const mine = around(`${paragraph} by ${f}.`, code);
        const theirs = around(`${paragraph} by ${g}.`, `${h} explains ${i} ${j}.`);
        const merge = composeParagraphs(around(paragraph, code), [{ writer: { origin: "b", seq: 1 }, text: mine }, { writer: { origin: "a", seq: 1 }, text: theirs }]);
        expect(merge?.merged).toBe(mine);
        expect(merge?.conflicts).toHaveLength(1);
      }),
      { seed: PROPS_SEED, numRuns: PROPS_RUNS },
    );
  });
});
