// @vitest-environment jsdom
// A PDF page's selectable text is laid only while the view is still, a slice at a time, and not taken from under a
// selection (components/pdf/textQueue.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTextQueue, type TextContent, type TextQueue } from "../components/pdf/textQueue";
import { createDrawQueue, drawRank } from "../components/pdf/drawQueue";

type TextRequest = Parameters<TextQueue["lay"]>[0];

/** pdf.js's TextLayer as far as the queue sees it: a span per run of each chunk read from the stream. */
class FakeTextLayer {
  static chunks: number[] = [];
  private opts: { textContentSource: ReadableStream<TextContent>; container: HTMLElement };
  private reader: ReadableStreamDefaultReader<TextContent> | null = null;
  constructor(opts: object) { this.opts = opts as FakeTextLayer["opts"]; }
  async render() {
    this.opts.container.style.setProperty("--min-font-size", "1");
    this.reader = this.opts.textContentSource.getReader();
    for (let chunk = await this.reader.read(); !chunk.done; chunk = await this.reader.read()) {
      FakeTextLayer.chunks.push(chunk.value.items.length);
      for (const item of chunk.value.items) this.opts.container.append(Object.assign(document.createElement("span"), { textContent: (item as { str: string }).str }));
    }
  }
  cancel() { void this.reader?.cancel(); }
}

const queueOf = (draws = createDrawQueue()) => createTextQueue({ TextLayer: FakeTextLayer as never }, draws);
function request(name: string, more: Partial<TextRequest> & { runs?: number } = {}): TextRequest {
  const host = document.createElement("div");
  host.dataset.name = name;
  document.body.append(host);
  const items = Array.from({ length: more.runs ?? 1 }, (_, i) => ({ str: `${name}${i}` }));
  return { host, of: name, content: async () => ({ items, styles: {}, lang: null }) as unknown as TextContent, viewport: () => ({}) as never, priority: () => 0, ...more };
}
const spans = (r: TextRequest) => r.host.querySelectorAll("span").length;
const run = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
const select = (r: TextRequest) => {
  const range = document.createRange();
  range.selectNodeContents(r.host.querySelector("span")!);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
};

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); FakeTextLayer.chunks = []; });
afterEach(() => { vi.useRealTimers(); document.getSelection()!.removeAllRanges(); document.body.replaceChildren(); });

describe("the text queue", () => {
  it("lays nothing while a page on the screen still wants its sharp picture, and lays it once that is drawn", async () => {
    const draws = createDrawQueue();
    let done = () => {};
    draws.enqueue(() => drawRank("onScreen", true, false, 0.2), () => ({ promise: new Promise<void>((resolve) => { done = resolve; }), cancel: () => {} }));
    const a = request("a");
    queueOf(draws).lay(a);
    await run();
    expect(spans(a)).toBe(0);
    done();
    await run();
    expect(spans(a)).toBe(1);
  });

  it("does not wait for a picture of a page off the screen", async () => {
    const draws = createDrawQueue();
    draws.enqueue(() => drawRank("near", true, false, 0.5), () => ({ promise: new Promise<void>(() => {}), cancel: () => {} }));
    const a = request("a");
    queueOf(draws).lay(a);
    await run();
    expect(spans(a)).toBe(1);
  });

  it("lays nothing while the view moves, and lays it once it is still", async () => {
    const a = request("a");
    queueOf().lay(a);
    for (const type of ["scroll", "wheel", "touchmove", "scroll"]) {
      await run(100);
      document.body.dispatchEvent(new Event(type));
    }
    await run(100);
    expect(FakeTextLayer.chunks).toEqual([]);
    await run(100);
    expect(spans(a)).toBe(1);
    expect(a.host.querySelector(".endOfContent")).not.toBeNull();
    expect(a.host.style.getPropertyValue("--min-font-size")).toBe("1");
  });

  it("lays a page in slices, puts it on the page in slices once built, and stops between slices when the view moves", async () => {
    const a = request("a", { runs: 200 });
    queueOf().lay(a);
    await vi.advanceTimersByTimeAsync(150);
    while (FakeTextLayer.chunks.length === 0) await vi.advanceTimersToNextTimerAsync();
    document.dispatchEvent(new Event("scroll"));
    await run(100);
    expect(FakeTextLayer.chunks).toEqual([60]);
    expect(spans(a)).toBe(0);
    while (spans(a) === 0) await vi.advanceTimersToNextTimerAsync();
    expect(FakeTextLayer.chunks).toEqual([60, 60, 60, 20]);
    expect(spans(a)).toBe(60);
    expect(a.host.querySelector(".endOfContent")).toBeNull();
    await run();
    expect(spans(a)).toBe(200);
    expect(a.host.lastElementChild!.className).toBe("endOfContent");
  });

  it("lays the most wanted page first, one page at a time", async () => {
    const queue = queueOf();
    const far = request("far", { priority: () => 2, runs: 100 }), onScreen = request("screen", { priority: () => 0, runs: 100 });
    const order: string[] = [];
    new MutationObserver((records) => { for (const r of records) order.push((r.target as HTMLElement).dataset.name!); }).observe(document.body, { subtree: true, childList: true });
    queue.lay(far);
    queue.lay(onScreen);
    await run();
    expect([...new Set(order.filter(Boolean))]).toEqual(["screen", "far"]);
  });

  it("drops a layer given up before it is shown", async () => {
    const a = request("a", { runs: 200 });
    const giveUp = queueOf().lay(a);
    await vi.advanceTimersByTimeAsync(150);
    while (FakeTextLayer.chunks.length === 0) await vi.advanceTimersToNextTimerAsync();
    giveUp();
    await run();
    expect(spans(a)).toBe(0);
    expect(FakeTextLayer.chunks).toEqual([60]);
  });

  it("keeps the selected half of a layer given up while going onto the page, and finishes it when asked again", async () => {
    const queue = queueOf();
    const a = request("a", { runs: 200 });
    const giveUp = queue.lay(a);
    await vi.advanceTimersByTimeAsync(150);
    while (spans(a) === 0) await vi.advanceTimersToNextTimerAsync();
    select(a);
    giveUp();
    await run();
    expect(spans(a)).toBe(60);
    queue.lay(a);
    await run();
    expect(spans(a)).toBe(200);
    expect(FakeTextLayer.chunks).toEqual([60, 60, 60, 20]);
  });

  it("keeps a layer the selection touches until the selection leaves it", async () => {
    const a = request("a");
    const giveUp = queueOf().lay(a);
    await run();
    select(a);
    giveUp();
    await run();
    expect(spans(a)).toBe(1);
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(spans(a)).toBe(0);
    expect(a.host.getAttribute("style")).toBeNull();
  });

  it("asked again for a held layer it keeps it; asked for other text it waits for the selection to leave", async () => {
    const queue = queueOf();
    const a = request("a");
    queue.lay(a)();
    const giveUp = queue.lay(a);
    await run();
    const span = a.host.querySelector("span");
    select(a);
    giveUp();
    const again = queue.lay(a);
    await run();
    expect(a.host.querySelector("span")).toBe(span);
    expect(FakeTextLayer.chunks).toEqual([1]);
    again();
    queue.lay({ ...a, of: "recognised", content: request("b", { runs: 2 }).content });
    await run();
    expect(a.host.querySelector("span")).toBe(span);
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await run();
    expect([...a.host.querySelectorAll("span")].map((s) => s.textContent)).toEqual(["b0", "b1"]);
  });
});
