// A refused save whose words are nowhere on this device yet (#3254): browser storage would not take the recovery
// copy, and the local database has not stored the row. Closing the page then loses them, so the browser asks first.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RejectedWrite } from "../lib/localDb";

const rows = vi.hoisted(() => ({ store: null as null | ((row: unknown) => void) }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getRejectedWrites: async () => [],
  storeRejectedWrite: (request: object) => new Promise((resolve) => { rows.store = () => resolve({ ...request, id: 1, attempts: 0, rejection: "Refused" }); }),
}));

const request = { method: "PATCH" as const, path: "/api/nodes/n", body: JSON.stringify({ markdown: "the only copy of these words" }), idemKey: "refused-1" };

// Browser storage refusing writes. A flag, set up once: vi.restoreAllMocks does not undo a spy on happy-dom's localStorage.
const storage = { refuses: false };
const setItem = localStorage.setItem.bind(localStorage);
vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
  if (storage.refuses) throw new DOMException("full", "QuotaExceededError");
  setItem(key, value);
});

/** Whether the browser would ask "leave this page?" now. */
function asksBeforeLeaving(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

async function refuse(storageTakesIt: boolean) {
  vi.resetModules();
  localStorage.clear();
  const { bindAccountStorage } = await import("../lib/accountStorage");
  bindAccountStorage("u", "");
  storage.refuses = !storageTakesIt;
  const recovery = await import("../lib/data/writeRecovery");
  const done = recovery.preserveDirectRejection(request, "Refused");
  return { recovery, done };
}

afterEach(() => { storage.refuses = false; rows.store = null; });

describe("leaving while a refused change is not on this device", () => {
  it("asks while storage refused the copy and the row is not stored, and stops once it is", async () => {
    const { recovery, done } = await refuse(false);
    expect(recovery.getRecoveryWrites().map((w) => w.body)).toEqual([request.body]);
    expect(asksBeforeLeaving()).toBe(true);
    await vi.waitFor(() => expect(rows.store).not.toBeNull());
    rows.store!(null as unknown as RejectedWrite);
    await done;
    expect(asksBeforeLeaving()).toBe(false);
  });

  it("does not ask when browser storage holds the copy: a reload shows it", async () => {
    const { recovery, done } = await refuse(true);
    expect(recovery.getRecoveryWrites()).toHaveLength(1);
    expect(asksBeforeLeaving()).toBe(false);
    rows.store!(null);
    await done;
  });
});
