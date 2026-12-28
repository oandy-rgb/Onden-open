// The EventSource rebuilt on the worker bridge (lib/browserAppBridge.ts) asks again for a stream that ended, saying the last id it saw, as the browser's
// own does: the live-editing channel has no reconnect of its own.
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFetchBridge } from "../lib/browserAppBridge";

const realFetch = window.fetch;
const realEventSource = window.EventSource;
afterEach(() => { window.fetch = realFetch; window.EventSource = realEventSource; vi.useRealTimers(); });

const stream = (text: string) => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode(text)); c.close(); } }));

describe("a stream through the worker", () => {
  it("is asked for again after it ended, from the last id seen", async () => {
    vi.useFakeTimers();
    const asked: (string | null)[] = [];
    const answers = [stream("id: 7\ndata: one\n\n"), stream("data: two\n\n")];
    installFetchBridge({ request: async (request: Request) => { asked.push(request.headers.get("Last-Event-ID")); return answers.shift() ?? new Response(null, { status: 409 }); } } as never);
    const got: string[] = [];
    let errors = 0;
    const source = new window.EventSource("/api/collab/notes/x/stream");
    source.addEventListener("message", (event) => got.push((event as MessageEvent<string>).data));
    source.addEventListener("error", () => { errors++; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(got).toEqual(["one", "two"]);
    expect(asked).toEqual([null, "7", "7"]);
    // the refused third request is final
    expect([source.readyState, errors]).toEqual([2, 3]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked).toHaveLength(3);
  });

  it("is not asked for again once closed on its error", async () => {
    vi.useFakeTimers();
    let asked = 0;
    installFetchBridge({ request: async () => { asked++; return stream("data: one\n\n"); } } as never);
    const source = new window.EventSource("/api/events/stream");
    source.onerror = () => source.close();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toBe(1);
  });
});
