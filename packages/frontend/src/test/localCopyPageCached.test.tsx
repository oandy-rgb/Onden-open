// A page going into the back/forward cache ends its local-copy worker (BrowserAppShell, endLocalCopyWithPage):
// WebKit keeps a cached page's IndexedDB transaction open, and the next page then cannot open the copy, so what was
// typed just before the reload was not sent.
import { render, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BrowserAppShell from "../browserApp/BrowserAppShell";
import { _resetLocalDbForTests, addPendingWrite, getPendingWrites, startLocalDbWorker } from "../lib/localDb";
import { _resetLocalCopyForTests } from "../lib/localCopyState";
import { bindAccountStorage } from "../lib/accountStorage";

class SilentWorker {
  static made: SilentWorker[] = [];
  onmessage: unknown = null;
  onerror: unknown = null;
  onmessageerror: unknown = null;
  terminated = false;
  constructor() { SilentWorker.made.push(this); }
  postMessage() {}
  terminate() { this.terminated = true; }
}

beforeEach(() => { SilentWorker.made = []; bindAccountStorage("u", ""); vi.stubGlobal("Worker", SilentWorker); });
afterEach(() => { cleanup(); _resetLocalDbForTests(); _resetLocalCopyForTests(); vi.unstubAllGlobals(); });

describe("a page put into the back/forward cache", () => {
  it("ends its local-copy worker, fails what waits on it and starts no other", async () => {
    render(<BrowserAppShell />);
    void startLocalDbWorker();
    const waiting = getPendingWrites();
    const refused = expect(waiting).rejects.toMatchObject({ code: "local_copy_unresponsive" });
    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    expect(SilentWorker.made.map((w) => w.terminated)).toEqual([true]);
    await refused;
    // Later calls answer as with a copy that does not respond, or fail; none starts a worker.
    await expect(addPendingWrite("PATCH", "/api/nodes/n1", "{}", "key-1")).rejects.toMatchObject({ code: "local_copy_unresponsive" });
    await startLocalDbWorker().catch(() => {});
    expect(SilentWorker.made).toHaveLength(1);
  });
});
