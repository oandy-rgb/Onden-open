// The version statistics refresh a History read starts and does not wait for (services/history/storedVersions.ts) is waited for: by
// awaitVersionStatistics, and by closing the database (dbClose.ts closeDatabase: the desktop shutdown, admin.ts, the end of a test run) before the
// pool ends. Every refresh still running is, also an older one that a later ten minutes overlapped. A stand-in refresh: no database needed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeDatabase } from "../dbClose.js";
import { log } from "../logger.js";
import { awaitVersionStatistics, keepVersionStatisticsCurrent } from "../services/history/storedVersions.js";

/** How long each next refresh takes, in the order they start; and which ones finished. */
const slow = vi.hoisted(() => ({ delays: [] as number[], started: 0, finished: [] as number[] }));
vi.mock("../spine/senderStatistics.js", () => ({
  refreshSenderStatistics: async () => {
    const id = ++slow.started;
    await new Promise((resolve) => setTimeout(resolve, slow.delays.shift() ?? 200));
    slow.finished.push(id);
    return [];
  },
}));

let clock = Date.now();
/** Past the throttle (one refresh in ten minutes per process), so the next call starts one. */
const nextWindow = () => { clock += 11 * 60_000; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(clock); };
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); slow.delays = []; });

describe("waiting for the version statistics refresh", () => {
  it("two refreshes overlap (the older is the slower): waiting returns only when both are over", async () => {
    await awaitVersionStatistics();
    slow.delays = [400, 50];
    nextWindow();
    keepVersionStatisticsCurrent();
    const older = slow.started;
    nextWindow();
    keepVersionStatisticsCurrent();
    const newer = slow.started;
    expect(newer).toBe(older + 1);
    await awaitVersionStatistics();
    expect(slow.finished).toContain(newer);
    expect(slow.finished, "the older refresh is still waited for").toContain(older);
  });

  it("closing the database ends the pool only after every refresh still running is over, and counts each", async () => {
    await awaitVersionStatistics();
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    slow.delays = [300, 50];
    nextWindow();
    keepVersionStatisticsCurrent();
    const older = slow.started;
    nextWindow();
    keepVersionStatisticsCurrent();
    const newer = slow.started;
    let finishedWhenPoolEnded: number[] = [];
    await closeDatabase(async () => { finishedWhenPoolEnded = [...slow.finished]; });
    expect(finishedWhenPoolEnded).toEqual(expect.arrayContaining([older, newer]));
    // the drain is the registered one, with both refreshes counted (the test run's warning names it; silenced here, it is what this test is about)
    expect(warn).toHaveBeenCalledWith("tests", expect.stringMatching(/\[version-statistics: 2\]/));
  });
});
