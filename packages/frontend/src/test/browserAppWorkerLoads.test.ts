// The worker's program did not load (lib/browserAppWorker.ts): it is asked for again, what the page had sent meanwhile is
// not lost, and once the tries are used up the page is told whether the program can be downloaded at all.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWorkerClient } from "../lib/browserAppWorker";

class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  sent: Array<{ t: string }> = [];
  terminated = false;
  constructor() { FakeWorker.made.push(this); }
  postMessage(message: { t: string }) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  says(data: unknown) { this.onmessage?.({ data } as MessageEvent); }
}
const URL_OF_WORKER = new URL("https://notes.example/worker.js");
const latest = () => FakeWorker.made.at(-1)!;
/** Every try fails to load; ends when no new one is made. */
async function neverLoads() {
  for (let made = 0; made < FakeWorker.made.length;) { made = FakeWorker.made.length; latest().onerror?.({}); await vi.advanceTimersByTimeAsync(60_000); }
}

beforeEach(() => { FakeWorker.made = []; vi.useFakeTimers(); vi.stubGlobal("Worker", FakeWorker); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a worker whose program did not load", () => {
  it("is started again, and gets what was sent to the first one", async () => {
    const client = startWorkerClient(URL_OF_WORKER);
    void client.flush();
    latest().onerror?.({});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeWorker.made).toHaveLength(2);
    expect(latest().sent).toEqual([]); // not before its first word
    latest().says({ t: "boot-phase", phase: "reading-copy" });
    expect(latest().sent.map((m) => m.t)).toEqual(["flush"]);
    void client.flush();
    expect(latest().sent).toHaveLength(2);
    latest().says({ t: "ready", bootMs: 1 });
    await expect(client.ready).resolves.toMatchObject({ bootMs: 1 });
  });

  it.each([
    ["cannot be downloaded", () => Promise.reject(new TypeError("Failed to fetch")), "not-downloaded"],
    ["is cut half way each time", async () => new Response(new ReadableStream({ start: (body) => body.error(new TypeError("network error")) })), "not-downloaded"],
    ["is missing on the host", async () => new Response("", { status: 404 }), "not-downloaded"],
    ["downloads, so this browser cannot run it", async () => new Response("code"), "other"],
  ])("after every try, when it %s", async (_name, answer, kind) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    const client = startWorkerClient(URL_OF_WORKER);
    const failure = client.ready.catch((error: unknown) => error);
    await neverLoads();
    expect(FakeWorker.made).toHaveLength(4);
    expect(await failure).toMatchObject({ kind });
  });

  it("is not started again for an error of its own, or once it has spoken", async () => {
    for (const spoken of [false, true]) {
      FakeWorker.made = [];
      const client = startWorkerClient(URL_OF_WORKER);
      const failure = client.ready.catch((error: unknown) => error);
      if (spoken) latest().says({ t: "boot-phase", phase: "reading-copy" });
      latest().onerror?.(spoken ? {} : { message: "x is not defined" });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await failure).toMatchObject({ kind: "other" });
      expect(FakeWorker.made).toHaveLength(1);
    }
  });

  it("stays ended when the page ended it between two tries", async () => {
    const client = startWorkerClient(URL_OF_WORKER);
    latest().onerror?.({});
    client.end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWorker.made).toHaveLength(1);
  });
});
