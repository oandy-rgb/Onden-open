// modules/collab/hubForward.ts with the server replaced by a fake: what only a server that is slow, or a request no editor makes, can show. The two real
// backends are in collabDeviceForward.integration.test.ts.
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hub = vi.hoisted(() => ({
  request: vi.fn(), join: vi.fn(), exchange: vi.fn(),
}));
vi.mock("../services/peerJoin.js", () => ({ hubRooms: async () => hub, joinedHubUrl: async () => "https://server.test" }));
vi.mock("../services/deviceKind.js", () => ({ deviceKind: () => "desktop" }));
vi.mock("../services/deviceRooms.js", () => ({ deviceRoomsAllowed: () => true }));
vi.mock("../spine/authority.js", () => ({ requireOwnerPerson: async () => undefined, assertMayReachOut: () => undefined }));
vi.mock("../spine/mutate.js", () => ({ requireActor: (actor: unknown) => actor }));
// no actor is set on the request, so the stream is held without one to watch
const { forwardToHub } = await import("../modules/collab/hubForward.js");

const NOTE = "11111111-1111-4111-8111-111111111111";
const app = new Hono();
app.use("/api/collab/notes/:nodeId/*", async (c, next) => (await forwardToHub(c as never)) ?? next());
const ask = (method: string, tail: string) => app.request(`/api/collab/notes/${NOTE}/${tail}`, { method, ...(method === "POST" ? { body: "{}" } : {}) });

beforeEach(() => {
  vi.resetAllMocks();
  hub.exchange.mockResolvedValue("done");
  hub.request.mockImplementation(async () => Response.json({ ok: true }));
  hub.join.mockImplementation(async () => Response.json({ ok: true }));
});

describe("only the room's own routes go to the server", () => {
  it.each([["POST", "seal"], ["GET", "join"], ["POST", "foo/join"]])("%s …/%s is answered 404 here", async (method, tail) => {
    const res = await ask(method, tail);
    expect(res.status).toBe(404);
    expect([hub.request.mock.calls, hub.join.mock.calls, hub.exchange.mock.calls]).toEqual([[], [], []]);
  });

  it.each(["updates", "cursor", "leave", "handback"])("POST …/%s is the server's", async (tail) => {
    expect((await ask("POST", tail)).status).toBe(200);
    expect(hub.request.mock.calls.map((call) => call[0])).toEqual([`/notes/${NOTE}/${tail}`]);
  });
});

describe("after a closed frame", () => {
  const frame = (f: object) => new TextEncoder().encode(`data: ${JSON.stringify(f)}\n\n`);

  it("no saved frame follows, however late the exchange ends, and it was waited for once", async () => {
    vi.useFakeTimers();
    try {
      let exchanged!: (got: "done" | "refused") => void;
      hub.exchange.mockImplementation(() => new Promise<"done" | "refused">((resolve) => { exchanged = resolve; }));
      let server!: ReadableStreamDefaultController<Uint8Array>;
      hub.request.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start: (controller) => { server = controller; } })));
      const res = await ask("GET", "stream?client_id=a");
      let text = "";
      let ended = false;
      void (async () => {
        const reader = res.body!.getReader();
        for (const decoder = new TextDecoder(); ;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
        ended = true;
      })();
      server.enqueue(frame({ kind: "saved", version: 1 }));
      server.enqueue(frame({ kind: "closed", reason: "idle" }));
      server.close();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(text).toContain('"closed"');
      expect(ended, "the stream ends after one wait, not two").toBe(true);
      exchanged("done");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(text).not.toContain('"saved"');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("where the server will not take this device, the page is told once that the room is over (closed by the server first: %s)", async (closedFirst) => {
    let exchanged!: (got: "done" | "refused") => void;
    hub.exchange.mockImplementation(() => new Promise<"done" | "refused">((resolve) => { exchanged = resolve; }));
    let server!: ReadableStreamDefaultController<Uint8Array>;
    hub.request.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start: (controller) => { server = controller; } })));
    const res = await ask("GET", "stream?client_id=a");
    server.enqueue(frame({ kind: "saved", version: 1 }));
    if (closedFirst) {
      server.enqueue(frame({ kind: "closed", reason: "removed" }));
      server.close();
    }
    await vi.waitFor(() => expect(hub.exchange).toHaveBeenCalled());
    if (closedFirst) await new Promise((resolve) => setTimeout(resolve, 20));
    exchanged("refused");
    const text = await res.text();
    expect(text.split('"closed"').length - 1).toBe(1);
    expect(text).not.toContain('"saved"');
  });

  // the page is still reading (the server has not ended its stream yet)
  it.each(["idle", "removed"])("a room closed (%s) on a stream still open says nothing is saved any more", async (reason) => {
    vi.useFakeTimers();
    try {
      let exchanged!: (got: "done" | "refused") => void;
      hub.exchange.mockImplementation(() => new Promise<"done" | "refused">((resolve) => { exchanged = resolve; }));
      let server!: ReadableStreamDefaultController<Uint8Array>;
      hub.request.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start: (controller) => { server = controller; } })));
      const res = await ask("GET", "stream?client_id=a");
      let text = "";
      void (async () => {
        const reader = res.body!.getReader();
        for (const decoder = new TextDecoder(); ;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
      })();
      server.enqueue(frame({ kind: "saved", version: 1 }));
      server.enqueue(frame({ kind: "closed", reason }));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(text).toContain('"closed"');
      exchanged("done");
      server.enqueue(frame({ kind: "saved", version: 2 }));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(text).not.toContain('"saved"');
      server.close();
      await vi.advanceTimersByTimeAsync(10_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
