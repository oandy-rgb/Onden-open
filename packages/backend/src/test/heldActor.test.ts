// The look-out for held-open streams (services/heldActor.ts): one look per credential however many streams hold it, never a
// look started while the last is still running, and a stream whose close throws does not keep the others open.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const current = vi.hoisted(() => ({ check: vi.fn(async (_actor: unknown) => true) }));
vi.mock("../spine/currentActor.js", async (original) => ({ ...(await original<typeof import("../spine/currentActor.js")>()), actorStillCurrent: (actor: unknown) => current.check(actor) }));
const closing = vi.hoisted(() => ({ now: false }));
vi.mock("../dbClose.js", async (original) => ({ ...(await original<typeof import("../dbClose.js")>()), isPoolClosing: () => closing.now }));

import { watchActorWhileHeld } from "../services/heldActor.js";
import type { ActorCtx } from "../types.js";

const HELD_ACTOR_RECHECK_MS = 5_000; // the module's own interval

const person = (id: string, tokenId?: string) => ({ id, name: id, type: "human", ...(tokenId ? { tokenScope: { tokenId } } : {}) }) as unknown as ActorCtx;

beforeEach(() => { closing.now = false; vi.useFakeTimers(); current.check.mockReset(); current.check.mockResolvedValue(true); });
afterEach(() => { vi.useRealTimers(); });

describe("watchActorWhileHeld", () => {
  it("three tabs of one person are one look per interval", async () => {
    const stops = [1, 2, 3].map(() => watchActorWhileHeld(person("a"), () => {}));
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS * 3 + 1);
    expect(current.check.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(current.check.mock.calls.length).toBeLessThanOrEqual(4); // not 9–12
    stops.forEach((stop) => stop());
  });

  it("another credential of the same person is its own look", async () => {
    const stops = [watchActorWhileHeld(person("a"), () => {}), watchActorWhileHeld(person("a", "t1"), () => {})];
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS);
    expect(new Set(current.check.mock.calls.map(([actor]) => (actor as ActorCtx).tokenScope?.tokenId ?? "")).size).toBe(2);
    stops.forEach((stop) => stop());
  });

  it("a slow database never has two looks running at once", async () => {
    let running = 0, worst = 0;
    current.check.mockImplementation(() => new Promise<boolean>((resolve) => {
      running++; worst = Math.max(worst, running);
      setTimeout(() => { running--; resolve(true); }, HELD_ACTOR_RECHECK_MS * 3);
    }));
    const stop = watchActorWhileHeld(person("slow"), () => {});
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS * 12);
    expect(worst).toBe(1);
    stop();
  });

  it("looks that begin together are spread over the interval, not all on one tick", async () => {
    const firsts: number[] = [];
    current.check.mockImplementation(async () => { firsts.push(Date.now()); return true; });
    const stops = Array.from({ length: 20 }, (_, i) => watchActorWhileHeld(person(`p${i}`), () => {}));
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS);
    expect(new Set(firsts).size).toBeGreaterThan(5);
    stops.forEach((stop) => stop());
  });

  it("a gone identity closes every stream it holds once, and a close that throws does not stop the rest", async () => {
    current.check.mockResolvedValue(false);
    const second = vi.fn();
    const stops = [watchActorWhileHeld(person("gone"), () => { throw new Error("close failed"); }), watchActorWhileHeld(person("gone"), second)];
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS * 3);
    expect(second).toHaveBeenCalledTimes(1);
    expect(current.check).toHaveBeenCalledTimes(1); // nothing left to watch afterwards
    stops.forEach((stop) => stop());
  });

  it("a look that fails (the database is down) leaves the stream open and looks again", async () => {
    const gone = vi.fn();
    current.check.mockRejectedValueOnce(new Error("db down")).mockResolvedValue(true);
    const stop = watchActorWhileHeld(person("blip"), gone);
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS * 3);
    expect(gone).not.toHaveBeenCalled();
    expect(current.check.mock.calls.length).toBeGreaterThanOrEqual(2);
    stop();
  });

  it("the last stream out stops the look-out", async () => {
    const stop = watchActorWhileHeld(person("leaves"), () => {});
    stop();
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS * 3);
    expect(current.check).not.toHaveBeenCalled();
  });

  it("nothing is armed once the pool is closing: the drain has run, a look-out now would never be cleared", async () => {
    closing.now = true;
    const gone = vi.fn();
    const stop = watchActorWhileHeld(person("late"), gone);
    await vi.advanceTimersByTimeAsync(HELD_ACTOR_RECHECK_MS * 3);
    expect(current.check).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });
});
