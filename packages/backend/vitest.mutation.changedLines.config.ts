import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

// The vitest config of the changed-lines mutation gate (stryker.changedLines.config.mjs, scripts/mutationGate.mjs).
// Only the pure, database-free tests of the hot files (scripts/mutation-hot-files.json) are listed, so the job needs no
// Postgres and a mutant re-runs only the tests that reach it (coverageAnalysis perTest). A file whose only killers need a
// database does not belong in the hot list: it would report every mutant as surviving.
// A new test that imports a hot file belongs in this list (packages/markdown/src/test/guards/mutationList.guard.test.ts
// checks it and names the few left out as too slow); docs/agents/testing.md says how the gate works.
// The random tests draw less than in `npm test`, from one fixed seed: a mutant re-runs them, so their size is the job's time, and
// the gate's answer must not change from one run to the next (docs/agents/testing.md).
process.env.ONDEN_TESTS_WITHOUT_DATABASE ??= "1";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    testTimeout: 120_000,
    include: [
      // stamped merge pure core (unit, store, body, rows, anchorUnit, rules/**)
      "src/test/stampedScope.test.ts",
      "src/test/stampedMerge.test.ts",
      "src/test/stampedMergeAlgebra.test.ts",
      "src/test/stampedMergeFindings.test.ts",
      "src/test/stampedMergeSim.test.ts",
      "src/test/stampedRows.test.ts",
      "src/test/stampedCoreAnchors.test.ts",
      "src/test/stampedCoreBody.test.ts",
      "src/test/stampedCoreRows.test.ts",
      "src/test/stampedCoreStore.test.ts",
      "src/test/stampedCoreUnit.test.ts",
      "src/test/properties/anchorMerge.property.test.ts",
      "src/test/bodyShownView.test.ts",
      "src/test/spaceTree.test.ts",
      "src/test/stampGenerationsDoor.test.ts",
      "src/test/stampedFurthest.test.ts",
      "src/test/stampedLaterWins.test.ts",
      "src/test/stampedLife.test.ts",
      "src/test/stampedPartialTheorems.test.ts",
      "src/test/stampedRowsGenerations.test.ts",
      "src/test/stampedRowsVsStore.test.ts",
      "src/test/stampedSawExactness.test.ts",
      "src/test/stampedTagMadeTwice.test.ts",
      "src/test/stampedWrittenWins.test.ts",
      "src/test/guards/conflictRule.guard.test.ts",
      // three-way body merge and its diff
      "src/test/bodyMerge.test.ts",
      "src/test/bodyMergeAdjacent.test.ts",
      "src/test/bodyMergeCounts.test.ts",
      "src/test/bodyMergeEdges.test.ts",
      "src/test/bodyMergeMoves.test.ts",
      "src/test/bodyMergeSameLine.test.ts",
      "src/test/bodyMergeSharedInsert.test.ts",
      "src/test/bodyMergeStrandedBase.test.ts",
      "src/test/noteMerge.test.ts",
      "src/test/noteMergeStretch.test.ts",
      "src/test/noteMergeWork.test.ts",
      "src/test/noteMergeCopies.test.ts",
      "src/test/noteMergeLines.test.ts",
      "src/test/noteMergeSaveBudget.test.ts",
      "src/test/noteMergeHidden.test.ts",
      "src/test/noteMergeChecks.test.ts",
      "src/test/noteMergeMovedRule.test.ts",
      "src/test/noteMergeMoveClash.test.ts",
      "src/test/noteMergeRecorded.test.ts",
      "src/test/properties/noteMergeRepeated.property.test.ts",
      "src/test/noteMergeMoved.test.ts",
      "src/test/noteMergeRuleSix.test.ts",
      "src/test/noteMergeSwitchedOn.test.ts",
      "src/test/noteMergeSave.test.ts",
      "src/test/properties/noteMergeApart.property.test.ts",
      "src/test/properties/noteMergeKinds.property.test.ts",
      "src/test/properties/undoRunParagraphs.property.test.ts",
      "src/services/paragraphUnion.test.ts",
      "src/services/spareTyping.test.ts",
      "src/test/properties/versionBeside.property.test.ts",
      "src/test/bodyPatch.test.ts",
      "src/test/properties/bodyMerge.property.test.ts",
      "src/test/properties/bodyMergeInsertions.property.test.ts",
      "src/test/properties/bodyMergeMoves.property.test.ts",
      "src/test/properties/bodyPatch.property.test.ts",
      "src/modules/collab/convergence.test.ts",
      "src/modules/collab/room.test.ts",
      "src/test/bodyMergeExcerpts.test.ts",
      "src/test/eventRestore.test.ts",
      "src/test/guards/bodyMergeRuleGate.guard.test.ts",
      "src/test/properties/bodyMergeProvenance.property.test.ts",
      // paragraph anchors: moving them after an edit
      "src/test/blockAnchorsMapping.test.ts",
      "src/test/ownWords.test.ts",
      "src/test/properties/anchorCopies.property.test.ts",
      "src/test/blockAnchorsCopies.test.ts",
      "src/test/anchorPath.test.ts",
      "src/test/properties/deriveChangeSet.property.test.ts",
      "src/test/blockAnchorsPerf.test.ts",
      "src/test/blockAnchorsCarried.test.ts",
      "src/test/blockAnchorsIdentity.test.ts",
      "src/test/deriveChangeSetGrowth.test.ts",
      "src/test/deriveChangeSetOneLine.test.ts",
      // the co-editing text engine
      "src/modules/collab/engine.test.ts",
      "src/modules/collab/engine.edges.test.ts",
      "src/modules/collab/room.edges.test.ts",
      "src/modules/collab/egWalker.test.ts",
      "src/modules/collab/egWalkerCost.test.ts",
      // task dates and repetition
      "src/test/taskDueTime.test.ts",
      "src/test/taskRules.test.ts",
      // where a received attribute's value came from
      "src/test/receivedSource.test.ts",
      // AI suggestion blocks
      "src/test/aiSuggestionBlocks.test.ts",
      "src/test/properties/aiSuggestionApply.property.test.ts",
      "src/test/properties/recurringCarry.property.test.ts",
    ],
    env: {
      ...base.test?.env,
      PROPS_SEED: "1",
      PROPS_RUNS: "100",
      CONVERGENCE_SEEDS: "20",
      ONDEN_TIMING_SLACK: "10", // wall-clock bounds, see src/test/helpers/timingSlack.ts
      STAMPED_SIM_SEEDS: "2",
      STAMPED_SCOPE_DEPTH: "4", // 3 no longer reaches two of its controls
      NOTE_MERGE_STRETCH_RUNS: "3000",
    },
  },
});
