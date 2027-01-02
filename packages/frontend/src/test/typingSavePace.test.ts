// How often a note is saved while the person keeps typing, where every save is followed by a sync (as the server's event of it
// does): the sync drains the write queue, and the words the open editor is still holding for its pause are not sent by that.
import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { bindAccountStorage } from "../lib/accountStorage";
import { api, noWorkspaceData, type ContentNode } from "../lib/api";
import { getAppState, resetAppState, setSelectedId } from "../lib/appStore";
import { flushPendingSave, resetDraftForNode, typeIntoDraft, __resetDraftStateForTests } from "../lib/data/draftActions";
import { openTyping } from "../lib/data/typingRecord";
import { flushPendingWrites, stopWriteRetry } from "../lib/data/writeQueue";
import * as db from "../lib/localDb";
import { memoryQueue } from "./helpers/memoryQueue";

vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  addPendingWrite: vi.fn(), getPendingWrites: vi.fn(), clearPendingWrite: vi.fn(), replacePendingWrite: vi.fn(),
  searchNodes: vi.fn(async () => []),
  getPlaceReads: vi.fn(async () => []), getRejectedWrites: vi.fn(async () => []), keepSentText: vi.fn(async () => {}),
  catchUpWithOtherTabs: vi.fn(async () => {}), countPendingWrites: vi.fn(async () => 0), getOldestPendingWriteAt: vi.fn(async () => null),
}));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));

const day = "2026-12-31";
const node = (id: string, markdown: string): ContentNode =>
  ({ id, title: id, node_type: "content", parent_id: null, hidden: false, markdown, source_type: "manual", slug: id, sort_order: 1 }) as ContentNode;

let saved: string[] = [];
/** How long the server takes to answer a save. */
let answerAfter = 0;

beforeAll(() => {
  const held = new Set<string>();
  // (a lock is held until its page lets go; nothing here waits for one)
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: async (name: string, a: unknown, b?: unknown) => {
      held.add(name);
      try { return await ((typeof a === "function" ? a : b) as (lock: object) => unknown)({ name }); } finally { held.delete(name); }
    },
    query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
  } });
});

beforeEach(() => {
  // (setImmediate stays real: the record's database runs on it)
  vi.useFakeTimers({ now: Date.parse(`${day}T00:00:00Z`), toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  bindAccountStorage("u1", "https://example.test");
  __resetDraftStateForTests();
  memoryQueue(db);
  saved = [];
  answerAfter = 0;
  vi.mocked(api).mockImplementation(async (_path, init) => {
    if (init?.method !== "PATCH") return {} as never;
    const { markdown, typing } = JSON.parse(init.body as string) as { markdown?: string; typing?: { writer: string; record: { edits: unknown[] } } };
    if (markdown === undefined) return {} as never;
    saved.push(markdown);
    if (answerAfter) await new Promise((resolve) => setTimeout(resolve, answerAfter));
    // the server's event of this save brings a sync, which drains the queue first
    setTimeout(() => void flushPendingWrites(), 100);
    return { ...node("s", markdown), updated_at: `${day}T00:00:00Z`, ...(typing && { typing_taken: { writer: typing.writer, n: typing.record.edits.length } }) } as never;
  });
  window.history.replaceState(null, "", "/?view=notes");
  resetAppState({ online: true, bootstrapped: true, data: { ...noWorkspaceData, nodes: [node("s", "start"), node("other", "")], tags: [] } });
  act(() => setSelectedId("s"));
  resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "s")!);
});
afterEach(async () => { stopWriteRetry(); vi.useRealTimers(); });

const run = async (ms: number) => {
  for (let at = 0; at < ms; at += 50) await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
    // (code loaded on first use takes real time, which the fake clock would run ahead of on a busy machine)
    await vi.dynamicImportSettled();
    // (the record's database needs several turns for one step of its own)
    for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
  });
};

let typed = "start";
const type = async (keys: number) => {
  for (let key = 0; key < keys; key++) {
    typed += "x";
    typeIntoDraft("s", { markdown: typed });
    await run(200);
  }
};
const nothingLeft = async () => {
  const left = await openTyping("s", { text: typed, day });
  expect(left.unsent).toBe(false);
  await left.close();
};

// (a slow answer has keys typed during it, which leaves the note's row in the queue for the next drain to find)
it.each([0, 800])("24 s of typing, each save answered after %i ms and followed by a sync: saved about every 5 s", async (ms) => {
  answerAfter = ms;
  typed = "start";
  await run(500);
  await type(120);
  // one save at each longest wait (5 s)
  expect(saved.length).toBeGreaterThanOrEqual(4);
  expect(saved.length).toBeLessThanOrEqual(5);
  // the typing stops: the rest goes after the pause
  await run(3000);
  expect(saved.at(-1)).toBe(typed);
  await nothingLeft();
});

// what does not wait for the pause, each with the pause still running
it.each<[string, () => void]>([
  ["another note is opened", () => act(() => resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "other")!))],
  // (what the editor's page does when it is hidden or left: hooks/useOverviewMode.ts)
  ["the page is hidden or left", () => { void flushPendingSave({ keepalive: true }); }],
  ["an operation settles the note first", () => { void flushPendingSave(); }],
])("the last words go at once when %s", async (_what, happen) => {
  typed = "start";
  await run(500);
  await type(3);
  expect(saved).toEqual([]);
  happen();
  await run(1000); // (the pause would end 1.3 s after this)
  expect(saved.at(-1)).toBe(typed);
  await nothingLeft();
});

it("what a gone page left of another note goes with a drain while this one is being typed in", async () => {
  typed = "start";
  await run(500);
  const gone = await openTyping("other", { text: "", day });
  gone.typed("", "left behind");
  await gone.close();
  await type(3);
  await flushPendingWrites();
  await run(300);
  expect(saved).toEqual(["left behind"]);
});

// another page typed in the same note and went before its pause; the editor open here has no words of its own waiting
it.each<[string, number]>([["has just opened", 0], ["has saved once and is idle", 3]])("what a gone page left of this note goes with a drain when the editor here %s", async (_what, keys) => {
  typed = "start";
  await run(500);
  await type(keys);
  await run(3000);
  saved = [];
  const gone = await openTyping("s", { text: typed, day });
  gone.typed(typed, `${typed} left behind`);
  await gone.close();
  await flushPendingWrites();
  await run(300);
  expect(saved).toEqual([`${typed} left behind`]);
});
