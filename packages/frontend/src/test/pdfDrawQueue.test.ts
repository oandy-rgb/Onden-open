// One picture is drawn at a time per PDF, the most wanted first, and a more wanted one takes over (components/pdf/drawQueue.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDrawQueue, drawRank, NOT_NOW } from "../components/pdf/drawQueue";

/** A draw that ends when the test says so (or is cancelled). */
function draw(log: string[], name: string) {
  let finish = () => {};
  const job = {
    promise: new Promise<void>((resolve) => { finish = resolve; }),
    cancel: () => { log.push(`cancel ${name}`); finish(); },
  };
  return { start: () => { log.push(`start ${name}`); return job; }, finish: () => finish() };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
afterEach(() => { vi.useRealTimers(); });

describe("the draw queue", () => {
  it("draws one at a time, in the order asked when equally wanted", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    const a = draw(log, "a"), b = draw(log, "b");
    queue.enqueue(() => 0, a.start);
    queue.enqueue(() => 0, b.start);
    await tick();
    expect(log).toEqual(["start a"]);
    a.finish(); await tick();
    expect(log).toEqual(["start a", "start b"]);
  });

  it("starts the most wanted of those waiting: on the screen, then near, then ahead", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    const first = draw(log, "first"), ahead = draw(log, "ahead"), near = draw(log, "near"), screen = draw(log, "screen");
    queue.enqueue(() => 0, first.start);
    await tick();
    queue.enqueue(() => 2, ahead.start);
    queue.enqueue(() => 1, near.start);
    queue.enqueue(() => 0, screen.start);
    first.finish(); await tick();
    expect(log).toEqual(["start first", "start screen"]);
    screen.finish(); await tick();
    expect(log).toEqual(["start first", "start screen", "start near"]);
  });

  it("cancels a draw for a more wanted page that asks while it runs, and draws it again afterwards", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    const ahead = draw(log, "ahead"), screen = draw(log, "screen");
    queue.enqueue(() => 2, ahead.start);
    await tick();
    queue.enqueue(() => 0, screen.start);
    await tick();
    expect(log).toEqual(["start ahead", "cancel ahead", "start screen"]);
    screen.finish(); await tick();
    expect(log).toEqual(["start ahead", "cancel ahead", "start screen", "start ahead"]);
  });

  it("does not cancel a draw for a page that is no more wanted, and takes over when a page's rank changes", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    let rank = 2;
    const running = draw(log, "running"), waiting = draw(log, "waiting");
    queue.enqueue(() => 1, running.start);
    await tick();
    queue.enqueue(() => rank, waiting.start);
    await tick();
    expect(log).toEqual(["start running"]);
    rank = 0; queue.reconsider(); await tick(); // the waiting page came on the screen
    expect(log).toEqual(["start running", "cancel running", "start waiting"]);
  });

  it("a withdrawn request never starts; withdrawing the running draw cancels it", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    const a = draw(log, "a"), b = draw(log, "b"), c = draw(log, "c");
    const stopA = queue.enqueue(() => 0, a.start);
    const stopB = queue.enqueue(() => 0, b.start);
    queue.enqueue(() => 0, c.start);
    await tick();
    stopB();
    stopA(); await tick();
    expect(log).toEqual(["start a", "cancel a", "start c"]);
  });

  it("several pages going out of reach at once start nothing in between", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    const a = draw(log, "a"), b = draw(log, "b"), c = draw(log, "c");
    const stops = [queue.enqueue(() => 1, a.start), queue.enqueue(() => 1, b.start), queue.enqueue(() => 1, c.start)];
    await tick();
    for (const stop of stops.slice(0, 2)) stop(); // the running one and the next leave in the same commit
    await tick();
    expect(log).toEqual(["start a", "cancel a", "start c"]); // b never started only to be cancelled
  });

  it("a request with nothing to draw does not block the ones behind it", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    queue.enqueue(() => 0, () => null);
    queue.enqueue(() => 0, draw(log, "b").start);
    await tick();
    expect(log).toEqual(["start b"]);
  });

  it("gives up a draw that never ends, says so, and starts the next", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const stuck: string[] = [];
    const queue = createDrawQueue(() => stuck.push("stuck"));
    const never = { promise: new Promise<void>(() => {}), cancel: () => { log.push("cancel never"); } };
    const b = draw(log, "b");
    queue.enqueue(() => 0, () => { log.push("start never"); return never; });
    queue.enqueue(() => 0, b.start);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(["start never"]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log).toEqual(["start never", "cancel never", "start b"]);
    expect(stuck).toEqual(["stuck"]);
  });

  it("asks once more for a draw it gave up, and gives it up for good the second time", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const stuck: string[] = [];
    const queue = createDrawQueue(() => stuck.push("stuck"));
    queue.enqueue(() => 0, () => { log.push("start"); return { promise: new Promise<void>(() => {}), cancel: () => { log.push("cancel"); } }; });
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log).toEqual(["start", "cancel", "start"]); // once more
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log).toEqual(["start", "cancel", "start", "cancel"]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(log).toHaveLength(4); // not again
    expect(stuck).toHaveLength(2);
  });

  it("does not count the time the page is in the background against a draw", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    let hidden = true;
    let finish = () => {};
    const queue = createDrawQueue(() => log.push("stuck"), () => hidden);
    queue.enqueue(() => 0, () => ({ promise: new Promise<void>((r) => { finish = r; }), cancel: () => { log.push("cancel"); } }));
    await vi.advanceTimersByTimeAsync(5 * 60_000); // five minutes in the background: the browser holds the draw back
    expect(log).toEqual([]);
    hidden = false;
    finish(); // back in the foreground it finishes
    await vi.advanceTimersByTimeAsync(31_000);
    expect(log).toEqual([]);
  });
});

describe("a request that must not start now", () => {
  it("is not started until it is looked at again, and gives its turn to one that may start", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    let moving = true;
    const sharp = draw(log, "sharp"), preview = draw(log, "preview");
    queue.enqueue(() => (moving ? NOT_NOW : 0), sharp.start);
    await tick();
    expect(log).toEqual([]);
    queue.enqueue(() => 5, preview.start);
    await tick();
    preview.finish(); await tick();
    expect(log).toEqual(["start preview"]);
    moving = false;
    queue.reconsider();
    await tick();
    expect(log).toEqual(["start preview", "start sharp"]);
  });
});

describe("how much the queue wants a page", () => {
  it("puts a page that shows nothing before the same page showing a picture, and the screen before near before far", () => {
    const order = [
      drawRank("onScreen", true, false), // blank, on the screen
      drawRank("onScreen", true, true), // on the screen, its picture being made sharp
      drawRank("near", true, false),
      drawRank("near", true, true),
      drawRank("far", false, false),
      drawRank("far", false, true),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(new Set(order).size).toBe(order.length);
  });

  it("does not let a page only being drawn ahead take the draw from the page on the screen being made sharp", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    const sharpen = draw(log, "sharpen the page on the screen"), fresh = draw(log, "a new page out of reach");
    queue.enqueue(() => drawRank("onScreen", true, true), sharpen.start);
    await tick();
    queue.enqueue(() => drawRank("far", false, false), fresh.start);
    await tick();
    expect(log).toEqual(["start sharpen the page on the screen"]); // not cancelled and started over
    sharpen.finish(); await tick();
    expect(log).toEqual(["start sharpen the page on the screen", "start a new page out of reach"]);
  });

  it("still lets a blank page on the screen take over from a draw for a page that is not", async () => {
    const log: string[] = [];
    const queue = createDrawQueue();
    const sharpen = draw(log, "sharpen"), blank = draw(log, "blank page on the screen");
    queue.enqueue(() => drawRank("near", true, true), sharpen.start);
    await tick();
    queue.enqueue(() => drawRank("onScreen", true, false), blank.start);
    await tick();
    expect(log).toEqual(["start sharpen", "cancel sharpen", "start blank page on the screen"]);
  });
});
