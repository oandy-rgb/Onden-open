import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

// The vitest config of the changed-lines mutation gate (stryker.changedLines.config.mjs, scripts/mutationGate.mjs):
// only the tests that guard the hot files of this package (scripts/mutation-hot-files.json), so a mutant re-runs only what reaches it.
// A new test that imports a hot file belongs in this list (src/test/guards/mutationList.guard.test.ts checks it);
// docs/agents/testing.md says how the gate works.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    testTimeout: 120_000, // instrumented code runs several times slower, as in the backend config
    include: [
      "src/orderKey.test.ts",
      "src/childOrder.test.ts",
      "src/functionBlocks.test.ts",
      // jsonMerge.ts (mergeById, mergePagedItems, revertPagedConflicts) is reached through the page formats' merges
      "src/ink.test.ts",
      "src/inkChange.test.ts",
      "src/inkMergeStored.test.ts",
      "src/pageText.test.ts",
      "src/pageImages.test.ts",
      "src/test/properties/inkMergeAlgebra.property.test.ts",
      // blocks and their tags, the save patch, task sentences and dates
      "src/blocks.test.ts",
      "src/blocksFormula.test.ts",
      "src/blockTagSlot.test.ts",
      "src/functionRewrite.test.ts",
      "src/movableBlocks.test.ts",
      "src/splitTaggedParagraph.test.ts",
      "src/test/orphanBlockIds.test.ts",
      "src/blockAnchors.test.ts",
      "src/legacyBlockIds.test.ts",
      "src/linkTargets.test.ts",
      "src/excerpt.test.ts",
      "src/blockFunctions.test.ts",
      "src/blocksMarks.test.ts",
      "src/test/tagBraces.test.ts",
      "src/textPatch.test.ts",
      "src/taskParse.test.ts",
      "src/taskParseRanges.test.ts",
      "src/taskParseWhole.test.ts",
      "src/taskParseLimits.test.ts",
      "src/taskTime.test.ts",
      "src/test/properties/taskTitle.property.test.ts",
      "src/test/properties/taskSentence.property.test.ts",
      "src/dateParse.test.ts",
    ],
    env: { ...base.test?.env, PROPS_SEED: "1", PROPS_RUNS: "40" },
  },
});
