// What is typed while the record of the note is still opening (lib/data/draftTyping.ts `early`), where an earlier page left words of
// its own on the same line: each change goes onto the record by itself.
import "fake-indexeddb/auto";
import { beforeAll, expect, it, vi } from "vitest";
import { bindAccountStorage } from "../lib/accountStorage";
import { makeDraftTyping } from "../lib/data/draftTyping";
import { openTyping } from "../lib/data/typingRecord";

// (the queue the words are due in is not what this is about)
vi.mock("../lib/localDb", () => ({ getPendingWrites: async () => [], getPlaceReads: async () => [], addPendingWrite: async () => null }));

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

it("two changes made before the record opened go onto an earlier page's line one by one", async () => {
  const saved = "one two\n";
  const earlier = await openTyping("n", { text: saved, day: "2026-12-31" });
  earlier.typed(saved, "one 1two\n");
  await earlier.close();
  const shown: string[] = [];
  const seam: Parameters<typeof makeDraftTyping>[0] = {
    composing: () => null, show: (_id, text) => { shown.push(text); }, changed: () => {}, stored: () => {}, online: () => false, lay: () => {},
    differs: () => false, keep: async () => true, settled: async () => true,
  };
  const typing = makeDraftTyping(seam);
  typing.join("n", saved);
  typing.type("n", "Xone two\n");
  typing.type("n", "Xone twoY\n");
  await vi.waitFor(() => expect(shown).toEqual(["Xone 1twoY\n"]));
});

it("says what an earlier page left unsent once the record is open", async () => {
  const saved = "one two\n";
  const earlier = await openTyping("m", { text: saved, day: "2026-12-31" });
  earlier.typed(saved, "one two left\n");
  await earlier.close();
  const typing = makeDraftTyping({
    composing: () => null, show: () => {}, changed: () => {}, stored: () => {}, online: () => false, lay: () => {},
    differs: () => false, keep: async () => true, settled: async () => true,
  });
  typing.join("m", saved);
  expect(typing.unsent("m")).toBe(false);
  await typing.opened("m");
  expect(typing.unsent("m")).toBe(true);
});
