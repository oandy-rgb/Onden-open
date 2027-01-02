// @vitest-environment jsdom
// What "held on this page" counts (lib/data/letGo.ts): nothing that only this browser's storage has may be left out, since
// the callers erase the copy or hide the page that would send it when the answer is 0.
import { beforeEach, expect, it, vi } from "vitest";
import { letGo } from "../lib/data/letGo";
import { bindAccountStorage } from "../lib/accountStorage";
import { leftRecords, type RoomLeft } from "../lib/data/roomLeave";
import { keyedPref } from "../lib/keyedPrefs";
import { PREFS, setPrefJson } from "../lib/prefs";

vi.mock("../lib/data/draftActions", () => ({ prepareEditorForExit: async () => true }));
vi.mock("../lib/data/sync", () => ({ recovery: { refresh: async () => {}, list: () => [] } }));
vi.mock("../lib/data/typingRecord", () => ({ unsentTypingNotes: async () => [] }));
vi.mock("../lib/data/writeQueue", async (load) => ({ ...(await load<typeof import("../lib/data/writeQueue")>()), hasPendingWrite: async () => false }));

beforeEach(() => { localStorage.clear(); bindAccountStorage("held-test", ""); });

it("nothing left is nothing held", async () => {
  expect(await letGo.heldHere()).toBe(0);
});

it("counts what another tab left when it lost a live-editing room", async () => {
  leftRecords.put("writer-1", { noteId: "n1", own: true } as RoomLeft);
  expect(await letGo.heldHere()).toBe(1);
});

it("counts a save kept on the way out of a page that is not in the queue yet", async () => {
  setPrefJson(keyedPref(PREFS.keptWrites, "key-1"), { method: "PATCH", path: "/api/nodes/n1", body: "{}", life: "gone", v: 1 });
  expect(await letGo.heldHere()).toBe(1);
});
