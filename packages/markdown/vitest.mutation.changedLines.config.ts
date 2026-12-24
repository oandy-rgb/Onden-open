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
      // jsonMerge.ts (mergeById, mergePagedItems, revertPagedConflicts) is reached through the page formats' merges
      "src/ink.test.ts",
      "src/inkChange.test.ts",
      "src/inkMergeStored.test.ts",
      "src/pageText.test.ts",
      "src/pageImages.test.ts",
      "src/test/properties/inkMergeAlgebra.property.test.ts",
    ],
  },
});
