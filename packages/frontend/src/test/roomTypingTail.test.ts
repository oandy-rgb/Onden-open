// A room's editor that hands its typing on (typingRecord.ts `roomTypingTail` `leave`): until this page's next record has it, no other
// page delivers it. Delivered elsewhere first, that record started on a text the server never had, and what was typed next was refused.
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { bindAccountStorage } from "../lib/accountStorage";
import { openTyping, roomTypingTail } from "../lib/data/typingRecord";
import { endTabLocks } from "../lib/webLock";

const held = new Set<string>();
beforeAll(() => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: async (name: string, a: unknown, b?: unknown) => {
      held.add(name);
      try { return await ((typeof a === "function" ? a : b) as (lock: object) => unknown)({ name }); } finally { held.delete(name); }
    },
    query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
  } });
  bindAccountStorage("u1", "https://example.test");
});

describe("a room's record on the device", { shuffle: false }, () => {
  it("the handed-on record goes to this page's next editor and to no other page", async () => {
    const tail = roomTypingTail("n");
    const letGo = tail.leave({
      writer: "c1", base: "start\n", heads: [], born: { c1: "2027-01-01" }, screen: "start\nmine\n", room: { epoch: "e", version: 0 },
      edits: [{ id: "c1:1", parents: [], ops: [[6, 0, "mine\n"]] }],
    });
    expect(letGo).toBeTruthy();

    const other = await openTyping("n", { text: "start\n", day: "2027-01-01" });
    expect(await other.toSend(), "another page's editor").toBeNull();

    const mine = await openTyping("n", { text: "", day: "2027-01-01", resume: "c1" });
    (letGo as () => void)();
    expect(mine.text).toBe("start\nmine\n");
    expect(await mine.toSend()).toMatchObject({ writer: "c1", markdown: "start\nmine\n", shared: true, typing: { room: { epoch: "e", version: 0 } } });
    expect(await other.toSend(), "still that page's own").toBeNull();
    await Promise.all([mine.close(), other.close()]);
  });

  // (after the one above: a page whose locks ended stays that way)
  it("a page frozen in the back/forward cache lets go of the record's lock", async () => {
    const before = held.size;
    const tail = roomTypingTail("frozen");
    tail.keep({
      writer: "c2", base: "start\n", heads: [], born: { c2: "2027-01-01" }, screen: "start\nmine\n", room: { epoch: "e", version: 0 },
      edits: [{ id: "c2:1", parents: [], ops: [[6, 0, "mine\n"]] }],
    });
    await vi.waitFor(() => expect(held.size).toBe(before + 1));
    endTabLocks();
    await vi.waitFor(() => expect(held.size).toBe(before));
  });
});
