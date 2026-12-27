// The order of the write queue on the real local-copy worker (lib/localDbWorker, sql.js): a save sent without a row is
// queued only when the send fails, so rows arrive late and in any order. Whatever the order, a save handed over earlier
// is sent before the one typed on it: otherwise the older text reaches the server last.
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";

vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  const shared = globalThis as { __ondenSql?: ReturnType<typeof real.default> };
  return { default: () => (shared.__ondenSql ??= real.default()) };
});
const disk = vi.hoisted(() => new Map<unknown, ArrayBuffer>());
vi.mock("../../lib/indexedDbStorage", () => ({
  idbLoad: async (scope: unknown) => disk.get(scope),
  idbSave: async (scope: unknown, data: ArrayBuffer) => { disk.set(scope, data); },
  idbAdoptLegacy: async () => {},
}));

import { openWorker, rpc } from "../helpers/localDbWorkerHarness";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";

/** The queue after rows of `handed` (hand-over times) arrived in this order, as their hand-over times. */
async function queued(handed: readonly number[]): Promise<number[]> {
  disk.clear();
  await openWorker();
  for (const at of handed) await rpc("addPendingWrite", "PATCH", "/api/nodes/n", JSON.stringify({ title: `${at}` }), `k${at}`, at * 1000);
  return (await rpc<Array<{ idem_key: string }>>("getPendingWrites")).map((row) => Number(row.idem_key.slice(1)));
}

const sorted = (handed: readonly number[]) => [...handed].sort((a, b) => a - b);

describe("rows queued late, in any order", () => {
  // Three rows at most: with a fourth, one known case goes wrong (#3662, below).
  it("are in the order their saves were handed over", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { minLength: 2, maxLength: 3 }), async (handed) => {
        expect(await queued(handed)).toEqual(sorted(handed));
      }),
      { seed: PROPS_SEED, numRuns: Math.ceil(PROPS_RUNS / 5) },
    );
  }, 60_000);

  // Arriving 4, 1, 3, 2: 1 and 3 are both placed just before 4, and 2 is placed just before 3, so also before 1.
  itFailsBecause(/expected \[ 2, 1, 3, 4 \]/)("KNOWN (#3662): four rows arriving 4, 1, 3, 2 are in hand-over order", async () => {
    expect(await queued([4, 1, 3, 2])).toEqual([1, 2, 3, 4]);
  });
});
