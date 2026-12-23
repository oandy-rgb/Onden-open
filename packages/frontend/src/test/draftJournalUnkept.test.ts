// The browser asks before leaving only while typed text really cannot be kept on this device
// (lib/data/draftJournal.ts): storage refused the row, or the text is one the app itself will not queue.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftJournal } from "../lib/data/draftJournal";
import { draftKeepDelayMs } from "../lib/persistScheduler";

const held = vi.hoisted(() => ({ ok: true }));
vi.mock("../lib/data/keptWrites", () => ({
  keepUnsentWrite: () => ({ idemKey: "k", recorded: Promise.resolve(held.ok), rewrite: async () => held.ok, drop: async () => {}, saving: () => {} }),
}));

const request = () => ({ method: "PATCH" as const, path: "/api/nodes/n", body: "{}" });
const asksBeforeLeaving = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
async function rowWritten(): Promise<void> {
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(draftKeepDelayMs(1));
}

// jsdom has no Web Locks, and a page without them writes no row while typing (draftSurvivesKill.test.ts).
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async () => {} } });
});
afterEach(() => { draftJournal.drop("n"); vi.useRealTimers(); delete (navigator as { locks?: unknown }).locks; });

describe("typed text the device does not hold yet", () => {
  it("is unsaved until its row is written, and leaving then asks nothing", async () => {
    held.ok = true;
    draftJournal.typed("n", 1, request);
    expect(draftJournal.undurable()).toBe(true);
    await rowWritten();
    expect(draftJournal.undurable()).toBe(false);
    expect(asksBeforeLeaving()).toBe(false);
  });

  it("asks before leaving while storage refuses the row, and stops once it takes it", async () => {
    held.ok = false;
    draftJournal.typed("n", 1, request);
    await rowWritten();
    expect(draftJournal.undurable()).toBe(true);
    expect(asksBeforeLeaving()).toBe(true);
    held.ok = true;
    draftJournal.typed("n", 2, request);
    await rowWritten();
    expect(asksBeforeLeaving()).toBe(false);
  });

  it("asks for a text the app will not queue, until its save is made", async () => {
    draftJournal.typed("n", 1, () => false);
    await rowWritten();
    expect(draftJournal.undurable()).toBe(true);
    expect(asksBeforeLeaving()).toBe(true);
    draftJournal.take("n");
    expect(draftJournal.undurable()).toBe(false);
    expect(asksBeforeLeaving()).toBe(false);
  });
});
