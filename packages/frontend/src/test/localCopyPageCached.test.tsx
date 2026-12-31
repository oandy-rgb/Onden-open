// A page going into the back/forward cache ends its local-copy worker, lets go of the writes it was sending and is
// opened anew when it comes back (the workspace chunk: the server's page and the browser app's alike). WebKit keeps a cached page's
// IndexedDB transaction open, and the next page then cannot open the copy, so what was typed just before the reload
// was not sent.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../components/BuilderWorkspace";
import { _resetLocalDbForTests, addPendingWrite, getPendingWrites, startLocalDbWorker } from "../lib/localDb";
import { _resetLocalCopyForTests } from "../lib/localCopyState";
import { isSendingHere, startSendingHere } from "../lib/data/sendingHere";
import { submitWrite } from "../lib/data/writeQueue";
import { getRecoveryWrites } from "../lib/data/writeRecovery";
import { bindAccountStorage } from "../lib/accountStorage";
import * as api from "../lib/api";
import * as temporary from "../lib/temporarySession";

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

const cached = (type: "pagehide" | "pageshow", persisted = true) => window.dispatchEvent(Object.assign(new Event(type), { persisted }));
let reload: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  SilentWorker.made = [];
  bindAccountStorage("u", "");
  vi.stubGlobal("Worker", SilentWorker);
  reload = vi.spyOn(api, "reloadPage").mockImplementation(() => {});
});
afterEach(() => { _resetLocalDbForTests(); _resetLocalCopyForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a page put into the back/forward cache", () => {
  it("is left alone when it is only hidden or torn down, or is a temporary session", () => {
    void startLocalDbWorker();
    cached("pagehide", false);
    cached("pageshow", false);
    vi.spyOn(temporary, "isTemporarySession").mockReturnValue(true);
    cached("pagehide");
    cached("pageshow");
    expect(SilentWorker.made.map((w) => w.terminated)).toEqual([false]);
    expect(reload).not.toHaveBeenCalled();
  });

  // Last: the page is over after this one (stopAllSendingHere is for good).
  it("ends its local-copy worker, lets its writes go, starts no other, and is opened anew when it comes back", async () => {
    void startLocalDbWorker();
    const waiting = getPendingWrites();
    const refused = expect(waiting).rejects.toMatchObject({ code: "local_copy_unresponsive" });
    void startSendingHere("key-0");
    cached("pagehide");
    expect(SilentWorker.made.map((w) => w.terminated)).toEqual([true]);
    expect(isSendingHere("key-0")).toBe(false);
    await refused;
    // Later calls answer as with a copy that does not respond, or fail; none starts a worker.
    await expect(addPendingWrite("PATCH", "/api/nodes/n1", "{}", "key-1")).rejects.toMatchObject({ code: "local_copy_unresponsive" });
    await startLocalDbWorker().catch(() => {});
    expect(SilentWorker.made).toHaveLength(1);
    // The save made on the way out is kept for the next page. It asks for no lock: granted to a frozen page, a lock gets
    // that page thrown out of the cache.
    const request = vi.fn((_name: string, ...rest: unknown[]) => Promise.resolve((rest.at(-1) as (lock: object) => unknown)({})));
    vi.stubGlobal("navigator", { onLine: true, locks: { request, query: async () => ({ held: [] }) } });
    void submitWrite({ method: "PATCH", path: "/api/nodes/n1", body: "{}", idemKey: "key-2", init: { keepalive: true } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(request).not.toHaveBeenCalled();
    expect(getRecoveryWrites().map((write) => write.idemKey)).toContain("key-2");
    cached("pageshow");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
