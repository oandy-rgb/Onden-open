// How much one delivery sends while the person keeps typing (lib/data/typingSender.ts).
import "fake-indexeddb/auto";
import { beforeAll, expect, it, vi } from "vitest";
import { bindAccountStorage } from "../lib/accountStorage";
import * as api from "../lib/api";
import { openTyping } from "../lib/data/typingRecord";
import { typingSender } from "../lib/data/typingSender";

vi.mock("../lib/localDb", () => ({
  addPendingWrite: async () => null, getPendingWrites: async () => [], getPlaceReads: async () => [], getRejectedWrites: async () => [],
  keepSentText: async () => {}, catchUpWithOtherTabs: async () => {}, getLocalCopyState: () => "ok",
  getOldestPendingWriteAt: async () => null, countPendingWrites: async () => 0,
}));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));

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
  bindAccountStorage("u1", "https://example.test");
});

it("sends what was there when it began; what is typed while that is on its way goes with the next one", async () => {
  const day = "2026-12-31";
  const session = await openTyping("n1", { text: "", day });
  const close = typingSender.editorOpened("n1", { session, show: () => {} });
  const saved: string[] = [];
  let typing = true;
  vi.mocked(api.api).mockImplementation(async (_path, init) => {
    const { markdown, typing: sent } = JSON.parse(init!.body as string) as { markdown: string; typing: { writer: string; record: { edits: unknown[] } } };
    saved.push(markdown);
    // a key pressed during every save, for ten saves
    if (typing && saved.length < 10) session.typed(session.text, `${session.text}x`);
    return { markdown, updated_at: `${day}T00:00:00Z`, typing_taken: { writer: sent.writer, n: sent.record.edits.length } } as never;
  });
  session.typed("", "a");
  await typingSender.send("n1");
  expect(saved).toEqual(["a"]);
  expect(session.unsent).toBe(true);
  typing = false;
  expect(await typingSender.send("n1")).toBe("done");
  expect(saved).toEqual(["a", "ax"]);
  expect(session.unsent).toBe(false);
  close();
  await session.close();
});
