// A save queued behind another one is made on that one's text, whose version only the server's answer to it gives
// (lib/data/bodyVersions.ts withBaseVersion, where writeRecovery.ts withoutRefusedBase sends a request). Two saves made offline, then online: the first
// goes with the version its editor had, the second gets the version the server answered the first with — only when the text it started from is the one
// the answer holds; otherwise nothing is sent and the server finds the version by the text, as it did before (§4 batch 2 of
// docs/architecture/proposals/eg-walker-step1-2026-12-13.md). Run through the real queue (submitWrite, the drain), as queueMeetsPositions.test.ts does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  rows: [] as Array<{ id: number; method: string; path: string; body: string | null; idem_key: string | null; attempts: number }>,
  nextId: 1,
}));
vi.mock("../lib/localDb", () => ({
  addPendingWrite: vi.fn(async (method: string, path: string, body: string | null, idemKey: string | null) => {
    store.rows.push({ id: store.nextId++, method, path, body, idem_key: idemKey, attempts: 0 });
  }),
  getPendingWrites: vi.fn(async () => store.rows.map((row) => ({ ...row }))),
  clearPendingWrite: vi.fn(async (id: number) => { store.rows = store.rows.filter((row) => row.id !== id); }),
  bumpPendingWriteAttempt: vi.fn(async (id: number) => { const row = store.rows.find((r) => r.id === id); if (row) row.attempts++; return row?.attempts ?? 0; }),
  catchUpWithOtherTabs: vi.fn(async () => {}),
  getOldestPendingWriteAt: vi.fn(async () => null),
  storeRejectedWrite: vi.fn(),
  rejectPendingWrite: vi.fn(),
  raiseWatermark: vi.fn(async () => {}),
  rewindCursor: vi.fn(async () => {}),
}));

import { bindAccountStorage } from "../lib/accountStorage";
import { clearModuleState } from "../lib/moduleState";
import { flushPendingWrites, stopWriteRetry, submitWrite } from "../lib/data/writeQueue";
import { bodyVersionOf, rememberBodyVersion, withBaseVersion } from "../lib/data/bodyVersions";
import { serverTruth } from "../lib/data/serverTruthLoad";

await serverTruth();

type Body = { markdown: string; base_markdown?: string; based_on_version?: string };
/** What the server received, in order. */
const received: Body[] = [];
let offline = false;
/** The text the server answers with: what it was sent, unless a test makes it merge. */
let answerText: (sent: Body) => string = (sent) => sent.markdown;
let minted = 0;

beforeEach(() => {
  bindAccountStorage("u", "");
  clearModuleState("all");
  store.rows = []; store.nextId = 1; received.length = 0; offline = false; minted = 0; answerText = (sent) => sent.markdown;
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (offline) return new Response("{}", { status: 503 });
    const body = JSON.parse(String(init?.body)) as Body;
    received.push(body);
    return new Response(JSON.stringify({ id: "a", markdown: answerText(body), body_version: `s:srv:${++minted}:1` }), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => { stopWriteRetry(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const save = (markdown: string, base: string, version?: string) => submitWrite({
  method: "PATCH", path: "/api/nodes/a",
  body: JSON.stringify({ markdown, base_markdown: base, ...(version ? { based_on_version: version } : {}) }),
});

describe("saves made offline and sent when the queue drains", () => {
  it("the second save is sent with the version the server answered the first with; the first with the one it was made with", async () => {
    rememberBodyVersion("a", "t0", "s:srv:90:1");
    offline = true;
    expect((await save("t1", "t0", "s:srv:90:1")).status).toBe("queued");
    expect((await save("t2", "t1")).status).toBe("queued"); // made on t1: no version known yet
    expect(store.rows.map((row) => JSON.parse(row.body!).based_on_version)).toEqual(["s:srv:90:1", undefined]);
    offline = false;
    await flushPendingWrites();
    expect(received).toEqual([
      { markdown: "t1", base_markdown: "t0", based_on_version: "s:srv:90:1" },
      { markdown: "t2", base_markdown: "t1", based_on_version: "s:srv:1:1" },
    ]);
    expect(store.rows).toEqual([]);
  });

  it("three in a row: each takes the version its predecessor's answer gave", async () => {
    offline = true;
    await save("t1", "t0", "s:srv:90:1"); await save("t2", "t1"); await save("t3", "t2");
    offline = false;
    await flushPendingWrites();
    expect(received.map((r) => r.based_on_version)).toEqual(["s:srv:90:1", "s:srv:1:1", "s:srv:2:1"]);
  });

  it("the server merged the first with newer text: the second's base is not the answer's text, so no version is sent (the server finds it by the text)", async () => {
    answerText = (sent) => `${sent.markdown} + theirs`;
    offline = true;
    await save("t1", "t0", "s:srv:90:1"); await save("t2", "t1");
    offline = false;
    await flushPendingWrites();
    expect(received[1]).toEqual({ markdown: "t2", base_markdown: "t1" });
  });

  it("a save with no version for the first (nothing known of its base) is sent as it was made", async () => {
    offline = true;
    await save("t1", "t0"); await save("t2", "t1");
    offline = false;
    await flushPendingWrites();
    expect(received[0]).toEqual({ markdown: "t1", base_markdown: "t0" });
    expect(received[1]).toEqual({ markdown: "t2", base_markdown: "t1", based_on_version: "s:srv:1:1" });
  });
});

describe("filling a version in", () => {
  const request = (body: object, path = "/api/nodes/a", method = "PATCH") => ({ method, path, body: JSON.stringify(body) });

  it("a request that names a version keeps it; one for another note, another method or no base is left alone", () => {
    rememberBodyVersion("a", "t0", "s:srv:5:1");
    const named = request({ markdown: "t1", base_markdown: "t0", based_on_version: "s:srv:7:1" });
    expect(withBaseVersion(named)).toBe(named);
    for (const other of [request({ markdown: "t1", base_markdown: "t0" }, "/api/nodes/b"), request({ markdown: "t1" }), request({ markdown: "t1", base_markdown: "t0" }, "/api/nodes/a", "PUT"),
      request({ markdown: "t1", base_markdown: "t0" }, "/api/nodes/a/promote")]) expect(withBaseVersion(other)).toBe(other);
    expect(JSON.parse(withBaseVersion(request({ markdown: "t1", base_markdown: "t0" })).body!)).toEqual({ markdown: "t1", base_markdown: "t0", based_on_version: "s:srv:5:1" });
  });

  it("the newest text is the one remembered: the same text again takes the newer version; a third text pushes out the oldest", () => {
    rememberBodyVersion("a", "A", "s:srv:1:1");
    rememberBodyVersion("a", "B", "s:srv:2:1");
    rememberBodyVersion("a", "A", "s:srv:3:1");
    expect([bodyVersionOf("a", "A"), bodyVersionOf("a", "B")]).toEqual(["s:srv:3:1", "s:srv:2:1"]);
    rememberBodyVersion("a", "C", "s:srv:4:1");
    expect([bodyVersionOf("a", "A"), bodyVersionOf("a", "C")]).toEqual(["s:srv:3:1", "s:srv:4:1"]);
    expect(bodyVersionOf("a", "B")).toBeUndefined();
    // an answer without a version, or a text the server said is none, says nothing
    rememberBodyVersion("a", "D", null); rememberBodyVersion("a", "E", undefined); rememberBodyVersion("a", "F", "");
    expect([bodyVersionOf("a", "D"), bodyVersionOf("a", "E"), bodyVersionOf("a", "F")]).toEqual([undefined, undefined, undefined]);
  });
});
