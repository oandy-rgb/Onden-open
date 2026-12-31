// The browser app's one-tab lock (lib/webLock.ts holdTabLock) and the back/forward cache (lib/pageHide.ts onPageCached):
// a tab kept out waits and opens once the holder lets go; leaving it waiting can be called off; a cached page is told
// when it goes in and when it comes back, and only then (issue #2165).
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdTabLock } from "../lib/webLock";
import { onPageCached } from "../lib/pageHide";

/** Enough of navigator.locks for exclusive locks: one holder per name, waiters in order, ifAvailable and signal. */
function fakeLocks() {
  const holders = new Map<string, true>();
  const waiting: Array<{ name: string; grant: () => void }> = [];
  const free = (name: string) => {
    holders.delete(name);
    const next = waiting.findIndex((w) => w.name === name);
    if (next >= 0) waiting.splice(next, 1)[0]!.grant();
  };
  return {
    held: (name: string) => holders.has(name),
    request(name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void> | undefined): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        const run = () => {
          holders.set(name, true);
          void Promise.resolve(callback({ name, mode: "exclusive" } as Lock)).then(() => { free(name); resolve(); }, (error: unknown) => { free(name); reject(error); });
        };
        if (!holders.has(name)) { run(); return; }
        if (options.ifAvailable) { callback(null); resolve(); return; }
        if (options.signal?.aborted) { reject(new DOMException("aborted", "AbortError")); return; }
        const entry = { name, grant: run };
        waiting.push(entry);
        options.signal?.addEventListener("abort", () => {
          const at = waiting.indexOf(entry);
          if (at >= 0) waiting.splice(at, 1);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    },
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

/** jsdom's PageTransitionEvent drops `persisted`, so the field is set on a plain event (as appResume.test.ts does). */
const transition = (type: "pagehide" | "pageshow", persisted: boolean) => window.dispatchEvent(Object.assign(new Event(type), { persisted }));

describe("holdTabLock", () => {
  it("takes a free lock at once and keeps it until released", async () => {
    const locks = fakeLocks();
    vi.stubGlobal("navigator", { locks });
    const whileWaiting = vi.fn();
    const release = await holdTabLock("app", { whileWaiting, signal: new AbortController().signal });
    expect(release).toBeTypeOf("function");
    expect(whileWaiting).not.toHaveBeenCalled();
    expect(locks.held("app")).toBe(true);
    release!();
    await vi.waitFor(() => expect(locks.held("app")).toBe(false));
  });

  it("says it waits while another holds it, and gets it once that one lets go", async () => {
    const locks = fakeLocks();
    vi.stubGlobal("navigator", { locks });
    const first = await holdTabLock("app", { whileWaiting: () => {}, signal: new AbortController().signal });
    const whileWaiting = vi.fn();
    let second: (() => void) | null | undefined;
    void holdTabLock("app", { whileWaiting, signal: new AbortController().signal }).then((release) => { second = release; });
    await vi.waitFor(() => expect(whileWaiting).toHaveBeenCalledTimes(1));
    expect(second).toBeUndefined();
    first!();
    await vi.waitFor(() => expect(second).toBeTypeOf("function"));
    expect(locks.held("app")).toBe(true);
  });

  it("resolves null when the wait is called off", async () => {
    const locks = fakeLocks();
    vi.stubGlobal("navigator", { locks });
    await holdTabLock("app", { whileWaiting: () => {}, signal: new AbortController().signal });
    const leaving = new AbortController();
    const waiting = holdTabLock("app", { whileWaiting: () => leaving.abort(), signal: leaving.signal });
    await expect(waiting).resolves.toBeNull();
  });
});

describe("onPageCached", () => {
  it("runs leave and back only for the back/forward cache, not for a close or a first show", () => {
    const leave = vi.fn();
    const back = vi.fn();
    const off = onPageCached({ leave, back });
    transition("pagehide", false);
    transition("pageshow", false);
    expect([leave.mock.calls.length, back.mock.calls.length]).toEqual([0, 0]);
    transition("pagehide", true);
    transition("pageshow", true);
    expect([leave.mock.calls.length, back.mock.calls.length]).toEqual([1, 1]);
    off();
    transition("pagehide", true);
    expect(leave).toHaveBeenCalledTimes(1);
  });
});

describe("stopAllSendingHere", () => {
  // A page going into the back/forward cache is frozen with its locks: a write lock it kept would hold up the next
  // page's drain (whenSentElsewhere) for as long as the page stays cached.
  it("lets go of the write locks it holds, withdraws one still waiting, and takes none after", async () => {
    const locks = fakeLocks();
    vi.stubGlobal("navigator", { locks });
    vi.resetModules();
    const { startSendingHere, stopAllSendingHere, isSendingHere } = await import("../lib/data/sendingHere");
    await startSendingHere("held");
    expect(locks.held("onden-write:held")).toBe(true);
    // Another page holds this key: the request waits.
    let otherRelease: (() => void) | undefined;
    void locks.request("onden-write:waiting", {}, () => new Promise<void>((release) => { otherRelease = release; }));
    const waiting = startSendingHere("waiting");

    stopAllSendingHere();
    await vi.waitFor(() => expect(locks.held("onden-write:held")).toBe(false));
    await waiting; // withdrawn, not granted
    otherRelease!();
    await vi.waitFor(() => expect(locks.held("onden-write:waiting")).toBe(false));
    expect(isSendingHere("held")).toBe(false);

    await startSendingHere("after");
    expect(locks.held("onden-write:after")).toBe(false);
    expect(isSendingHere("after")).toBe(false);
  });
});

describe("endTabLocks", () => {
  it("lets go of the lock an operation is running under, withdraws a waiting one, asks for none after, and answers none of them", async () => {
    const locks = fakeLocks();
    const request = vi.spyOn(locks, "request");
    vi.stubGlobal("navigator", { locks });
    vi.resetModules();
    const { endTabLocks, withTabLock } = await import("../lib/webLock");
    await expect(withTabLock("lane", async () => "sent")).resolves.toBe("sent");
    await expect(withTabLock("lane", async () => { throw new Error("refused"); })).rejects.toThrow("refused");

    const answered = vi.fn();
    const ran = vi.fn(async () => {});
    let finish!: () => void;
    void withTabLock("lane", () => new Promise<void>((resolve) => { finish = resolve; })).then(answered, answered);
    void withTabLock("lane", ran).then(answered, answered); // waits behind the first
    await vi.waitFor(() => expect(locks.held("lane")).toBe(true));

    endTabLocks();
    await vi.waitFor(() => expect(locks.held("lane")).toBe(false));
    const asked = request.mock.calls.length;
    void withTabLock("lane", ran).then(answered, answered);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(request).toHaveBeenCalledTimes(asked);
    expect(ran).not.toHaveBeenCalled();
    expect(answered).not.toHaveBeenCalled();
  });
});
