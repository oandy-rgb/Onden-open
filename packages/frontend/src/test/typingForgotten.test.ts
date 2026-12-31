// Access to the workspace ended (lib/data/syncEngine.ts forgetWorkspace): what was typed on this device goes with the rest of the copy, an
// editor that is still there brings none of it back, and nothing of it is sent once the account is let in again.
import "fake-indexeddb/auto";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { bindAccountStorage } from "../lib/accountStorage";
import * as api from "../lib/api";
import { setAppState } from "../lib/appStore";
import { forgetWorkspace } from "../lib/data/syncEngine";
import { leavingBeforeOpen, openTyping, unsentScreens, unsentTypingNotes } from "../lib/data/typingRecord";
import { typingSender } from "../lib/data/typingSender";

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));

beforeAll(() => { bindAccountStorage("u1", "https://example.test"); });
beforeEach(() => {
  vi.mocked(api.api).mockReset().mockResolvedValue({ markdown: "" } as never);
  setAppState({ online: false });
});

const database = () => new Promise<IDBDatabase>((resolve, reject) => {
  const open = indexedDB.open("onden-typing", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("records");
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});
const inStore = async <T,>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>) => {
  const db = await database();
  return new Promise<T>((resolve) => {
    const tx = db.transaction("records", mode);
    const request = ask(tx.objectStore("records"));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
  });
};
/** Everything of this feature that can be read on the device. */
const onDevice = async () => JSON.stringify([
  await inStore("readonly", (store) => store.getAll()),
  Object.entries(localStorage).filter(([key]) => key.includes("onden.typing")),
]);
const sent = () => vi.mocked(api.api).mock.calls.filter(([, init]) => init?.method === "PATCH");

it("forgets what was typed here, and an editor still open neither keeps nor sends it again", async () => {
  await inStore("readwrite", (store) => store.put({ screen: "another account's" }, ["other", "w"]));
  // a note typed in and closed, one only looked at, one whose page left before its record was open, and one still being typed in
  const closed = await openTyping("closed", { text: "closed base\n", day: "2026-12-31" });
  closed.typed("closed base\n", "closed words\n");
  await closed.close();
  await (await openTyping("read", { text: "read base\n", day: "2026-12-31" })).written();
  leavingBeforeOpen("early", "2026-12-31").keep("early base\n", "early words\n");
  const open = await openTyping("open", { text: "open base\n", day: "2026-12-31" });
  typingSender.editorOpened("open", { session: open, show: () => {} });
  open.typed("open base\n", "open words\n");
  await open.written();
  const before = await onDevice();
  for (const text of ["closed words", "read base", "early words", "open words"]) expect(before).toContain(text);

  forgetWorkspace();
  open.typed("open words\n", "open words, and later ones\n"); // the key that was on its way
  await vi.waitFor(async () => expect(await onDevice()).toBe(JSON.stringify([[{ screen: "another account's" }], []])));
  open.typed("open words, and later ones\n", "open words, and the last\n");
  window.dispatchEvent(new Event("pagehide"));
  await open.close();
  leavingBeforeOpen("early", "2026-12-31").keep("early base\n", "early words\n");
  expect(await onDevice()).toBe(JSON.stringify([[{ screen: "another account's" }], []]));

  // let in again: nothing is waiting, and asking for each note sends nothing
  setAppState({ online: true, accessRevoked: null });
  expect(await unsentTypingNotes()).toEqual([]);
  expect(await unsentScreens()).toEqual(new Map());
  for (const note of ["closed", "read", "early", "open"]) await typingSender.send(note);
  expect(sent()).toEqual([]);
});
