// The names of the node databases a single-process multi-node test makes on a real Postgres (helpers/distSim/nodeDatabaseNames.ts). Vitest loads
// the helpers afresh for every test file of a run; a node database one file failed to drop must not be the name a later file picks, or every
// later file fails with 'database "onden_node_…_test" already exists'.
import { describe, expect, it, vi } from "vitest";

type Names = typeof import("./helpers/distSim/nodeDatabaseNames.js");
/** The module as the next test file of the run gets it: a fresh copy (same run id: it is in the environment). */
const loadAsANewFile = async (): Promise<Names> => { vi.resetModules(); return import("./helpers/distSim/nodeDatabaseNames.js"); };

describe("node database names", () => {
  it("two test files of one run never name a node database alike", async () => {
    const first = await loadAsANewFile();
    const second = await loadAsANewFile();
    const ofFirst = [first.nextNodeDatabaseName(), first.nextNodeDatabaseName(), first.nextNodeDatabaseName()];
    const ofSecond = [second.nextNodeDatabaseName(), second.nextNodeDatabaseName(), second.nextNodeDatabaseName()];
    expect(new Set([...ofFirst, ...ofSecond]).size).toBe(6);
  });

  it("each name is one the run's clean-up recognises and drops, and fits a Postgres identifier", async () => {
    const names = await loadAsANewFile();
    const name = names.nextNodeDatabaseName();
    expect(names.isNodeDatabase(name)).toBe(true);
    expect(name.startsWith(`${names.NODE_DATABASE_PREFIX}${names.runId()}_`), "dropNodeDatabases({ run }) finds it").toBe(true);
    expect(name.length).toBeLessThanOrEqual(63);
  });
});
