// #3104: createAutosave's per-document timer is the same debounce as the note editor's (lib/persistScheduler):
// editing without a long pause still lands within SAVE_MAX_WAIT_MS, and nothing extra is sent when nothing changed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutosave } from "../lib/data/autosave";
/** The longest wait lib/persistScheduler promises (its SAVE_MAX_WAIT_MS, not exported: nothing else in the app reads it). */
const SAVE_MAX_WAIT_MS = 5000;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const accepted = async () => ({ status: "accepted" as const });

describe("createAutosave longest wait", () => {
  it("edits every 500 ms for 40 s are sent at least every SAVE_MAX_WAIT_MS, each with the newest draft", async () => {
    const autosave = createAutosave(() => {});
    const sent: number[] = [];
    for (let i = 1; i <= 80; i++) {
      await vi.advanceTimersByTimeAsync(500);
      autosave.schedule("doc", async () => { sent.push(i); return accepted(); });
    }
    expect(sent.length).toBeGreaterThanOrEqual(Math.floor(40_000 / SAVE_MAX_WAIT_MS) - 1);
    for (let k = 1; k < sent.length; k++) expect((sent[k]! - sent[k - 1]!) * 500).toBeLessThanOrEqual(SAVE_MAX_WAIT_MS + 500);
  });

  it("sends nothing more once the last draft landed", async () => {
    const autosave = createAutosave(() => {});
    const save = vi.fn(accepted);
    autosave.schedule("doc", save);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("a draft typed while one is in flight waits for its own turn and is not lost", async () => {
    const autosave = createAutosave(() => {});
    let release!: () => void;
    const first = vi.fn(() => new Promise<{ status: "accepted" }>((r) => { release = () => r({ status: "accepted" }); }));
    const second = vi.fn(accepted);
    autosave.schedule("doc", first, 100);
    await vi.advanceTimersByTimeAsync(100);
    autosave.schedule("doc", second, 100);
    release();
    await vi.advanceTimersByTimeAsync(100);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});

// Leaving the page while a save is in flight: the older draft that has not started never starts after a newer one.
describe("createAutosave order on page leave", () => {
  it("Z in flight, A due, B typed, the page leaves: Z then B, and A never goes out", async () => {
    const autosave = createAutosave(() => {});
    const calls: string[] = [];
    let releaseZ!: () => void;
    autosave.schedule("doc", () => { calls.push("Z"); return new Promise<{ status: "accepted" }>((r) => { releaseZ = () => r({ status: "accepted" }); }); }, 100);
    await vi.advanceTimersByTimeAsync(100);
    autosave.schedule("doc", async () => { calls.push("A"); return accepted(); }, 100);
    await vi.advanceTimersByTimeAsync(100); // A is due, waiting for Z
    autosave.schedule("doc", async () => { calls.push("B"); return accepted(); }, 100);
    const leaving = autosave.flush(true);
    releaseZ();
    await leaving;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual(["Z", "B"]);
  });

  it("a draft waiting for the one in flight is replaced by the newest, which goes out once after it", async () => {
    const autosave = createAutosave(() => {});
    const calls: string[] = [];
    let releaseZ!: () => void;
    autosave.schedule("doc", () => { calls.push("Z"); return new Promise<{ status: "accepted" }>((r) => { releaseZ = () => r({ status: "accepted" }); }); }, 100);
    await vi.advanceTimersByTimeAsync(100);
    for (const name of ["A", "B", "C"]) { autosave.schedule("doc", async () => { calls.push(name); return accepted(); }, 100); await vi.advanceTimersByTimeAsync(200); }
    releaseZ();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual(["Z", "C"]);
  });

  it("a refused save whose draft was replaced still shows an error until a newer one lands", async () => {
    const seen: string[] = [];
    const autosave = createAutosave((status) => seen.push(status));
    let refuse!: () => void;
    autosave.schedule("doc", () => new Promise((_, reject) => { refuse = () => reject(new Error("refused")); }), 100);
    await vi.advanceTimersByTimeAsync(100);
    let releaseA!: () => void;
    autosave.schedule("doc", () => new Promise<{ status: "accepted" }>((r) => { releaseA = () => r({ status: "accepted" }); }), 100);
    refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.at(-1)).toBe("error");
    await vi.advanceTimersByTimeAsync(100);
    releaseA();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.at(-1)).toBe("accepted");
  });
});

// A page that is only hidden (tab switch) sends the waiting draft beside the one in flight, so the two can settle out of order.
describe("createAutosave answers out of order", () => {
  function two() {
    const seen: string[] = [];
    const autosave = createAutosave((status) => seen.push(status));
    const gate = () => { let ok!: () => void, refuse!: () => void;
      const promise = new Promise<{ status: "accepted" }>((resolve, reject) => { ok = () => resolve({ status: "accepted" }); refuse = () => reject(new Error("refused")); });
      return { promise, ok, refuse }; };
    const older = gate(), newer = gate();
    autosave.schedule("doc", () => older.promise, 100);
    vi.advanceTimersByTime(100);
    autosave.schedule("doc", () => newer.promise, 100);
    void autosave.flush(true);
    return { autosave, seen, older, newer };
  }

  it("the newer one lands, then the older one is refused: no error, the newest is saved", async () => {
    const { autosave, seen, older, newer } = two();
    newer.ok(); await vi.advanceTimersByTimeAsync(0);
    expect(autosave.isOpen("doc")).toBe(true); // the older one is still in flight
    older.refuse(); await vi.advanceTimersByTimeAsync(0);
    expect(seen.at(-1)).toBe("accepted");
    expect(autosave.isOpen("doc")).toBe(false);
  });

  it("the newer one is refused, then the older one lands: the error stays", async () => {
    const { seen, older, newer } = two();
    newer.refuse(); await vi.advanceTimersByTimeAsync(0);
    older.ok(); await vi.advanceTimersByTimeAsync(0);
    expect(seen.at(-1)).toBe("error");
  });
});
