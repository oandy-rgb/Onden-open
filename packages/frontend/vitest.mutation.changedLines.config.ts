import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

// The vitest config of the changed-lines mutation gate (stryker.changedLines.config.mjs, scripts/mutationGate.mjs):
// only the tests that import the hot files of this package (scripts/mutation-hot-files.json), so a mutant re-runs only what
// reaches it. A new test that imports a hot file belongs in this list
// (packages/markdown/src/test/guards/mutationList.guard.test.ts checks it); docs/agents/testing.md says how the gate works.
// The random tests draw less than in `npm test`, from one fixed seed, as in the backend's config.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    testTimeout: 120_000, // instrumented code runs several times slower, as in the backend config
    include: [
      "src/test/accountStorage.test.ts",
      "src/test/bootPaint.test.ts",
      "src/test/canvasMembershipOptimistic.test.ts",
      "src/test/canvasReconciliation.test.ts",
      "src/test/cardDraftRecovery.test.tsx",
      "src/test/dayNoteExists.test.ts",
      "src/test/failedWriteRecovery.test.tsx",
      "src/test/inkRemoteStrokes.test.ts",
      "src/test/inkSaverQueued.test.ts",
      "src/test/lastWordsOnPageEnd.test.ts",
      "src/test/letGoRefused.test.ts",
      "src/test/localCopyPageCached.test.tsx",
      "src/test/localNodeWrites.test.ts",
      "src/test/notePagesPane.test.tsx",
      "src/test/noteSplitWriter.test.ts",
      "src/test/noteWriter.test.ts",
      "src/test/pageLayerHide.test.ts",
      "src/test/pendingCreateMembership.test.ts",
      "src/test/pendingNoteProjection.test.ts",
      "src/test/pendingWriteTargets.test.ts",
      "src/test/properties/canvasWriter.property.test.ts",
      "src/test/properties/reloadGate.property.test.ts",
      "src/test/properties/saveTiming.property.test.ts",
      "src/test/queueDataErrors.test.ts",
      "src/test/queuedDraftOutcome.test.ts",
      "src/test/readStatus.test.ts",
      "src/test/recoveryEntries.test.ts",
      "src/test/recoveryHousekeeping.test.ts",
      "src/test/refusedStructuralWrite.test.ts",
      "src/test/saveInk.test.tsx",
      "src/test/stuckDraftToRecovery.test.ts",
      "src/test/syncStatusWhy.test.tsx",
      "src/test/tasksRead.test.tsx",
      "src/test/tasksSameTick.test.tsx",
      "src/test/typedTextNeverReplacedByOlder.test.tsx",
      "src/test/typingDueUnstored.test.ts",
      "src/test/unkeptRefusalLeaveWarning.test.ts",
      "src/test/writeQueue.test.ts",
      "src/test/writeQueueProtocol.test.ts",
      "src/test/writeQueueStalledCopy.test.ts",
    ],
    env: { ...base.test?.env, PROPS_SEED: "1", PROPS_RUNS: "40" },
  },
});
