// Random histories of three nodes that also save over conflict views (helpers/noteSaveHistories.ts), with the paragraph merge switched ON: nothing typed
// is hidden, no paragraph stands twice, every node shows the same, whatever should be asked about is asked. How often a person is asked is measured, not asserted.
// The seeds are fixed, and at least one of them leaves two versions of a paragraph to be asked about. Another one: NOTE_HISTORY_SEED=<n>.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RealNode } from "./helpers/distSim/realNode.js";
import { runSaveHistory, type Writing } from "./helpers/noteSaveHistories.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), CURRENT_BODY_MERGE_RULE: 5,
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

describe.skipIf(!isTestDatabase())("the paragraph merge switched on, with saves over conflict views", () => {
  it.each<Writing>(["add", "mixed"])("three nodes, %s: nothing hidden, nothing twice, the same everywhere", async (writing) => {
    const asked = [];
    for (const seed of process.env.NOTE_HISTORY_SEED ? [Number(process.env.NOTE_HISTORY_SEED)] : [1000003, 2000006, 7000021]) {
      for (const n of open.splice(0)) await n.close();
      const { kind, hidden, duplicated, differ, shouldAsk, steps } = await runSaveHistory(open, { seed, steps: 9, writing });
      const unasked = shouldAsk && kind !== "conflict" && kind !== "needs-decision";
      expect({ hidden, duplicated, differ, unasked }, `NOTE_HISTORY_SEED=${seed} ${writing}\n${steps.join("\n")}`).toEqual({ hidden: [], duplicated: [], differ: false, unasked: false });
      asked.push(shouldAsk);
    }
    if (!process.env.NOTE_HISTORY_SEED) expect(asked, "no seed leaves anything to ask about: the run checks nothing of a conflict").toContain(true);
  }, 900_000);
});
