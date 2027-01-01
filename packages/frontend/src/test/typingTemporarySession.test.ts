// A temporary session keeps nothing on this device (lib/temporaryStorage.ts), also where the browser would not let `indexedDB` be
// taken away from the page: no typing record is opened there (lib/data/typingDue.ts).
import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";

it("records no typing in a temporary session that still has indexedDB", async () => {
  vi.resetModules();
  (await import("../lib/temporarySession")).markTemporarySession();
  expect(typeof indexedDB).toBe("object");
  expect((await import("../lib/data/typingDue")).RECORDS_TYPING).toBe(false);
});
