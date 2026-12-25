// Issue #3281: every own save came back as a "changed" tick and was refetched whole (two /api/sync and the event feeds
// each time). The real api(), tick dispatch and sync engine here, against a fake server that only keeps an event log:
// the requests are counted. A tick that announces only this page's own saves waits for one later refetch; another
// device's event among them is refetched at once; a pass asks once when its answer already reached the server's head.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT_POSITION_HEADER } from "@onden/markdown/contract";

const live = vi.hoisted(() => ({ tick: (_latest: number) => {} }));
vi.mock("../lib/liveEvents", () => ({
  isLiveConnected: () => true,
  subscribeLiveTicks: (onTick: (tick: { kind: string; latest: number }) => void) => {
    live.tick = (latest) => onTick({ kind: "changed", latest });
    return () => {};
  },
}));
const copy = vi.hoisted(() => ({ cursor: 0 }));
vi.mock("../lib/localDb", () => ({
  getWatermark: vi.fn(async () => ({ position: null, server: null, rebuildOwed: false })),
  raiseWatermark: vi.fn(async () => {}), rewindCursor: vi.fn(async () => {}),
  getLastEventId: vi.fn(async () => copy.cursor),
  setLastEventId: vi.fn(async (id: number | string) => { copy.cursor = Math.max(copy.cursor, Number(id)); }),
  applySync: vi.fn(async (delta: unknown) => delta),
  getPendingWrites: vi.fn(async () => []), getOldestPendingWriteAt: vi.fn(async () => null),
  catchUpWithOtherTabs: vi.fn(async () => {}), getMembershipEpoch: vi.fn(async () => 1),
  openLocalCopy: vi.fn(async () => {}), flushLocalDbSync: vi.fn(async () => {}), installUnloadFlush: vi.fn(() => () => {}),
}));
vi.mock("../lib/data/syncStatus", () => ({ refreshPendingCount: vi.fn(), bumpPending: vi.fn() }));

import { api } from "../lib/api";
import { dataSync } from "../lib/data";
import { _resetLiveInvalidationForTests, noteLocalWrite, register } from "../lib/liveInvalidation";
import { __resetSyncEngineForTests } from "../lib/data/syncEngine";
import { forgetWatermark } from "../lib/data/writePositions";

/** The server: the id of its last committed event, and how often each path was asked. */
let head = 0;
let asked: string[] = [];
const syncs = () => asked.filter((path) => path === "/api/sync").length;
let feeds = 0;
let onSyncRequest = () => {};

const empty = { upsert: [], delete: [] };
function serve(input: RequestInfo | URL, init?: RequestInit): Response {
  const path = new URL(String(input), "http://test").pathname;
  asked.push(path);
  if (path === "/api/sync") {
    const delta = { last_event_id: head, head_event_id: String(head), nodes: empty, edges: empty, tasks: empty, attributes: empty,
      // A workspace row makes the page worth applying, as a saved note's rows do.
      workspace: null, ...(Number(JSON.parse(String(init?.body)).since) < head ? { nodes: { upsert: [{ id: "n1", title: "t" }], delete: [] } } : {}) };
    onSyncRequest();
    return Response.json(delta);
  }
  return Response.json({}, { headers: { [EVENT_POSITION_HEADER]: String(++head) } });
}

const SAVES = {
  "a board's layout": { method: "PATCH", path: "/api/boards/b1", body: { cards: { upsert: [{ nodeId: "n1", x: 1, y: 2 }] } } },
  "typed note text": { method: "PATCH", path: "/api/nodes/n1", body: { markdown: "ax", base_markdown: "a", return_tasks: true } },
  "a drawing": { method: "PUT", path: "/api/nodes/n1/attributes/note_ink", body: { value: "strokes" } },
};
const save = async (kind: keyof typeof SAVES = "a board's layout") => {
  const { method, path, body } = SAVES[kind];
  await api(path, { method, body: JSON.stringify(body) });
  noteLocalWrite(); // as every writer does (writeQueue, onlineWrite)
};
const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  vi.useFakeTimers();
  head = 0; asked = []; feeds = 0; copy.cursor = 0; onSyncRequest = () => {};
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => serve(input, init)));
  forgetWatermark();
  // The two ways a surface registers for "changed": the workspace's sync folds its echoes, an event feed does not.
  register("changed", () => dataSync.sync(), { collapseEcho: true });
  register("changed", () => { feeds++; });
  // The first tick a page hears is refetched whatever it announces.
  head = 1; live.tick(head); await settle(5_000);
  asked = []; feeds = 0;
});
afterEach(() => {
  _resetLiveInvalidationForTests();
  __resetSyncEngineForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("this page's own saves", () => {
  it.each(Object.keys(SAVES) as Array<keyof typeof SAVES>)("13 saves of %s, 2.3 s apart, are read back at most twice", async (kind) => {
    for (let i = 0; i < 13; i++) {
      await save(kind);
      live.tick(head);
      await settle(2_300);
    }
    await settle(30_000);
    expect(syncs()).toBeGreaterThanOrEqual(1); // what the server derived still arrives
    expect(syncs()).toBeLessThanOrEqual(2);
    expect(feeds).toBeLessThanOrEqual(2);
  });

  it("another device's event between two saves is read at once, not after the saving stops", async () => {
    await save();
    live.tick(head);
    head++; // another device wrote
    await save();
    live.tick(head);
    await settle(1_600);
    expect(feeds).toBe(1);
    expect(syncs()).toBe(1);
  });

  it("another device's event after this page's save is read at once", async () => {
    await save();
    live.tick(head);
    live.tick(++head);
    await settle(1_600);
    expect(syncs()).toBe(1);
  });

  it("a tick that arrives before its save's answer is still known as the save's", async () => {
    let answer!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const saving = api("/api/boards/b1", { method: "PATCH", body: "{}" });
    head = 2; live.tick(head);
    answer(Response.json({}, { headers: { [EVENT_POSITION_HEADER]: "2" } }));
    await saving;
    await settle(100);
    expect(feeds).toBe(0);
    await settle(30_000);
    expect(feeds).toBe(1);
  });
});

describe("one sync pass", () => {
  it("asks once when the answer already reached the server's head", async () => {
    head = 7;
    await dataSync.sync();
    expect(syncs()).toBe(1);
  });

  it("asks again for a caller that arrived while its request was on the way", async () => {
    head = 7;
    onSyncRequest = () => { onSyncRequest = () => {}; head = 8; void dataSync.sync(); };
    await dataSync.sync();
    expect(syncs()).toBe(2);
    expect(copy.cursor).toBe(8);
  });
});
