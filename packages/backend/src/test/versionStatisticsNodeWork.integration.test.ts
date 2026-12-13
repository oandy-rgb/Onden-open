// The version statistics refresh a History read starts and does not wait for (services/history/storedVersions.ts keepVersionStatisticsCurrent) is work
// of the node it ran on: leaving that node (helpers/distSim/realNode.ts onNode) waits for it, and so does closing a node. Without that wait a
// refresh that was still on its connection made the node fail with "connections still out" and kept its database from being dropped, at random
// (at most one refresh in ten minutes per process: whichever test file happened to be running then).
// The refresh is made slow here: it holds a connection of the pool for a while before it runs the real statistics query.
// realPostgresAlso: on a real Postgres the node is a database of the server and the refresh holds a connection of the pool pointed at it
import { afterEach, describe, expect, it, vi } from "vitest";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { openNode } from "./helpers/stampedWorld.js";
import { keepVersionStatisticsCurrent } from "../services/history/storedVersions.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { withServer } from "./helpers/distSim/nodeDatabaseNames.js";

const slow = vi.hoisted(() => ({ holdMs: 0, finished: 0 }));
vi.mock("../spine/senderStatistics.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../spine/senderStatistics.js")>();
  const { pool } = await import("../db.js");
  return {
    ...real,
    refreshSenderStatistics: async (tables: readonly string[]) => {
      if (slow.holdMs > 0) {
        const client = await pool.connect();
        try { await new Promise((resolve) => setTimeout(resolve, slow.holdMs)); } finally { client.release(); }
      }
      const analyzed = await real.refreshSenderStatistics(tables);
      slow.finished++;
      return analyzed;
    },
  };
});

let clock = Date.now();
/** Past the throttle (one refresh in ten minutes per process), so the next call starts one. */
const nextWindow = () => { clock += 11 * 60_000; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(clock); };

const open: RealNode[] = [];
afterEach(async () => {
  vi.useRealTimers();
  slow.holdMs = 0;
  for (const n of open.splice(0)) await n.close();
});

describe.skipIf(!isTestDatabase())("a node's work is over only when the version statistics refresh it started is", () => {
  it("leaving the node waits for a slow refresh instead of failing with connections still out", async () => {
    const node = await openNode("stats-leave");
    open.push(node);
    nextWindow();
    slow.holdMs = 300;
    const before = slow.finished;
    await expect(onNode(node, async () => { keepVersionStatisticsCurrent(); })).resolves.toBeUndefined();
    expect(slow.finished, "the refresh ran to its end before onNode returned").toBe(before + 1);
  }, 60_000);

  it("a node whose test failed while a refresh ran still closes, and its database is gone", async () => {
    const node = await openNode("stats-failed");
    open.push(node); // closed again after the test if the close below failed (closing twice is harmless)
    nextWindow();
    slow.holdMs = 300;
    const failure = new Error("the test's own assertion failed");
    await expect(onNode(node, async () => { keepVersionStatisticsCurrent(); throw failure; })).rejects.toBe(failure);
    await expect(node.close(), "closing the node (the files' afterEach) must not fail").resolves.toBeUndefined();
    if (node.database) {
      const left = await withServer((admin) => admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [node.database]));
      expect(left.rowCount, "a database left behind makes the next file's CREATE DATABASE fail with \"already exists\"").toBe(0);
    } else expect(node.pg?.closed).toBe(true);
  }, 60_000);

  it("closing a node waits for a refresh that runs outside any onNode, then drops its database", async () => {
    const node = await openNode("stats-close");
    open.push(node); // closed again after the test if the close below failed (closing twice is harmless)
    nextWindow();
    slow.holdMs = 300;
    const before = slow.finished;
    // outside onNode: the handle still reaches this node (the last one entered), and nothing but close() is left to wait for the refresh
    keepVersionStatisticsCurrent();
    await expect(node.close(), "close() must not meet the refresh's connection (\"still in use\")").resolves.toBeUndefined();
    expect(slow.finished, "the refresh was over before close() returned").toBe(before + 1);
    if (node.database) {
      const left = await withServer((admin) => admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [node.database]));
      expect(left.rowCount).toBe(0);
    } else expect(node.pg?.closed).toBe(true);
  }, 60_000);
});
