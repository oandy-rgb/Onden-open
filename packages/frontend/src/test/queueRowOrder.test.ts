// The queue's order, on the real local-copy worker (lib/localDbWorker, sql.js): a row written late (its save went out
// with no row, and is queued only when the send fails) takes its place among the saves by when each was handed over
// (lib/saveOrder.ts), so it is sent before what was typed on it.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  const shared = globalThis as { __ondenSql?: ReturnType<typeof real.default> };
  return { default: () => (shared.__ondenSql ??= real.default()) };
});
const disk = vi.hoisted(() => new Map<unknown, ArrayBuffer>());
vi.mock("../lib/indexedDbStorage", () => ({
  idbLoad: async (scope: unknown) => disk.get(scope),
  idbSave: async (scope: unknown, data: ArrayBuffer) => { disk.set(scope, data); },
  idbAdoptLegacy: async () => {},
}));

import { openWorker, rpc } from "./helpers/localDbWorkerHarness";

const add = (key: string, handed?: number) => rpc("addPendingWrite", "PATCH", "/api/nodes/n", JSON.stringify({ title: key }), key, handed);
const order = async () => (await rpc<Array<{ idem_key: string }>>("getPendingWrites")).map((row) => row.idem_key);

beforeEach(async () => { disk.clear(); await openWorker(); });

describe("a row written late", () => {
  // Kept across a reload: saveOrderClocks.test.ts, on the whole client stack.
  it("goes before the rows of saves handed over after it", async () => {
    await add("first", 1_000);
    await add("third", 3_000);
    await add("fourth", 4_000);
    await add("second", 2_000);
    expect(await order()).toEqual(["first", "second", "third", "fourth"]);
  });

  it("goes before all of them when it is the earliest, and two late rows keep their own order", async () => {
    await add("c", 3_000);
    await add("a", 1_000);
    await add("b", 2_000);
    expect(await order()).toEqual(["a", "b", "c"]);
  });

  it("does not pass a row an older build queued after a save handed over earlier", async () => {
    await add("dated", 1_000);
    await add("older build");
    await add("late", 2_000);
    expect(await order()).toEqual(["dated", "older build", "late"]);
  });
});
