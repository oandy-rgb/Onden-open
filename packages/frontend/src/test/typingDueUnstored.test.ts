// Typing to send while this device cannot take the queue's row for it (lib/data/writeQueue.ts queueTypingDue): its storage is full, or
// the local copy's worker died. With the server reachable the words still go out, and there is no card about a row that says no words.
import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { bindAccountStorage } from "../lib/accountStorage";
import * as api from "../lib/api";
import { getAppState, setAppState } from "../lib/appStore";
import * as db from "../lib/localDb";
import { openTyping } from "../lib/data/typingRecord";
import { typingSender } from "../lib/data/typingSender";
import { getPendingCount, STUCK_AFTER_ATTEMPTS } from "../lib/data/syncStatus";
import { flushPendingWrites, moveStuckWritesToRecovery, queueTypingDue, stopWriteRetry, submitWrite, WRITE_RETRY_DELAYS_MS } from "../lib/data/writeQueue";
import { getRecoveryWrites } from "../lib/data/writeRecovery";

vi.mock("../lib/localDb", () => ({
  addPendingWrite: vi.fn(), getPendingWrites: vi.fn(), clearPendingWrite: vi.fn(async () => {}), bumpPendingWriteAttempt: vi.fn(async () => 1),
  getPlaceReads: vi.fn(async () => []), getRejectedWrites: async () => [], keepSentText: async () => {}, catchUpWithOtherTabs: async () => {}, getLocalCopyState: () => "ok",
  holdPlaceRead: async () => {}, donePlaceRead: async () => {},
  storeRejectedWrite: vi.fn(async (request: object, rejection: string) => ({ id: 9, attempts: 0, ...request, rejection })),
  rejectPendingWrite: vi.fn(),
  getOldestPendingWriteAt: async () => null, countPendingWrites: async () => 0,
}));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));

const sent = () => vi.mocked(api.api).mock.calls.filter(([, init]) => init?.method === "PATCH").map(([, init]) => (JSON.parse(init!.body as string) as { markdown: string }).markdown);

beforeAll(() => bindAccountStorage("u1", "https://example.test"));
beforeEach(() => {
  vi.mocked(db.storeRejectedWrite).mockClear();
  vi.mocked(db.addPendingWrite).mockReset().mockRejectedValue(new DOMException("full", "QuotaExceededError"));
  vi.mocked(db.getPendingWrites).mockReset().mockResolvedValue([]);
  vi.mocked(api.api).mockReset().mockImplementation(async (_path, init) => {
    const { markdown, typing } = JSON.parse((init?.body as string | undefined) ?? "{}") as { markdown: string; typing?: { writer: string } };
    return { markdown, updated_at: "2026-12-31T00:00:00Z", ...(typing && { typing_taken: { writer: typing.writer, n: 1 } }) } as never;
  });
  setAppState((state) => ({ ...state, online: true }));
});
// (nothing of one test's queue is still going in the next)
afterEach(async () => { await flushPendingWrites(); stopWriteRetry(); });

async function typedNote(noteId: string) {
  const session = await openTyping(noteId, { text: "one\n", day: "2026-12-31" });
  const close = typingSender.editorOpened(noteId, { session, show: () => {} });
  session.typed("one\n", "one two\n");
  await session.written();
  return { session, close: async () => { close(); await session.close(); } };
}

it("sends what was typed though the storage is full, and leaves no card", async () => {
  const note = await typedNote("full");
  await queueTypingDue("full", { andSend: true });
  await vi.waitFor(() => expect(sent()).toEqual(["one two\n"]), { timeout: 10_000 });
  await flushPendingWrites();
  expect(note.session.unsent).toBe(false);
  expect(sent()).toHaveLength(1);
  expect(getRecoveryWrites().filter((write) => write.path === "/api/nodes/full")).toEqual([]);
  await note.close();
});

it("sends it by itself once the local copy answers again", async () => {
  const note = await typedNote("dead");
  vi.mocked(db.getPendingWrites).mockRejectedValue(new Error("the local copy does not answer"));
  await queueTypingDue("dead", { andSend: true });
  await flushPendingWrites();
  expect(sent()).toEqual([]);
  vi.mocked(db.getPendingWrites).mockResolvedValue([]);
  // (nobody types, syncs or presses anything: the queue's own first retry)
  await vi.waitFor(() => expect(sent()).toEqual(["one two\n"]), { timeout: 2 * WRITE_RETRY_DELAYS_MS[0]! });
  await note.close();
});

it("sends what is typed while the queue is finishing a pass", async () => {
  // (the pass has looked at the queue for the last time and asks one more thing of the device)
  let finish!: () => void;
  vi.mocked(db.getPlaceReads).mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve([]); }));
  const finishing = flushPendingWrites();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const note = await typedNote("late");
  await queueTypingDue("late", { andSend: true });
  const asked = flushPendingWrites();
  finish();
  await finishing;
  await asked;
  expect(sent()).toEqual(["one two\n"]);
  await note.close();
});

it("a call to send waits for the pass after it, not for passes others ask for later", async () => {
  const ends: (() => void)[] = [];
  vi.mocked(db.getPlaceReads).mockImplementation(() => new Promise((resolve) => { ends.push(() => resolve([])); }));
  const pass = (n: number) => vi.waitFor(() => expect(ends).toHaveLength(n));
  const first = flushPendingWrites();
  await pass(1);
  const second = flushPendingWrites();
  ends[0]!();
  await first;
  await pass(2);
  const third = flushPendingWrites();
  ends[1]!();
  await second;
  await pass(3);
  ends[2]!();
  await third;
  vi.mocked(db.getPlaceReads).mockReset().mockResolvedValue([]);
});

it("is sent though the pass it was typed during failed to read the queue", async () => {
  let finish!: () => void;
  vi.mocked(db.getPendingWrites)
    .mockRejectedValueOnce(new Error("the local copy does not answer"))
    .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve([]); }));
  const passing = flushPendingWrites();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const note = await typedNote("read-failed");
  await queueTypingDue("read-failed", { andSend: true });
  finish();
  await passing;
  await vi.waitFor(() => expect(sent()).toEqual(["one two\n"]), { timeout: 2 * WRITE_RETRY_DELAYS_MS[0]! });
  await note.close();
});

const calls = () => vi.mocked(api.api).mock.calls.filter(([, init]) => init?.method).map(([path, init]) => `${init!.method} ${path}`);
const queueHolds = (...rows: db.PendingWrite[]) => {
  vi.mocked(db.getPendingWrites).mockImplementation(async () => [...rows]);
  vi.mocked(db.clearPendingWrite).mockImplementation(async (_id, key) => {
    const at = rows.findIndex((row) => row.idem_key === key);
    if (at < 0) throw new Error("no such row on this device");
    rows.splice(at, 1);
  });
  vi.mocked(db.rejectPendingWrite).mockImplementation(async (write, rejection) => ({ ...rows.splice(rows.findIndex((row) => row.idem_key === write.idem_key), 1)[0]!, rejection }));
};
const refuse = (status: number, when: (path: string, init?: RequestInit) => boolean) => {
  const answer = vi.mocked(api.api).getMockImplementation()!;
  vi.mocked(api.api).mockImplementation(async (path, init) => {
    if (when(path, init)) throw new api.ApiError(status, "no");
    return answer(path, init);
  });
};
const words = () => vi.mocked(db.storeRejectedWrite).mock.calls.map(([write]) => (JSON.parse(write.body!) as { markdown?: string }).markdown);

it("goes to recovery with its words when the note it is for is refused, and is not sent again", async () => {
  const note = await typedNote("unmade");
  await queueTypingDue("unmade");
  queueHolds({ id: 1, method: "POST", path: "/api/nodes", body: JSON.stringify({ id: "unmade", title: "t", markdown: "one\n" }), idem_key: "create-unmade", attempts: 0, handed_at: 1 });
  refuse(422, (path) => path === "/api/nodes");
  const broke = vi.spyOn(console, "error").mockImplementation(() => {});
  await flushPendingWrites();
  expect(words()).toContain("one two\n");
  expect(broke).not.toHaveBeenCalled(); // (the pass went on past it)
  broke.mockRestore();
  await flushPendingWrites();
  expect(sent()).toEqual([]);
  expect(getPendingCount()).toBe(0);
  await note.close();
});

it("counts as waiting, and after enough failures can be moved to recovery", async () => {
  const note = await typedNote("failing");
  queueHolds();
  refuse(503, () => true);
  await queueTypingDue("failing");
  expect(getPendingCount()).toBe(1);
  for (let i = 0; i < STUCK_AFTER_ATTEMPTS; i++) await flushPendingWrites();
  expect(getPendingCount()).toBe(1);
  expect(await moveStuckWritesToRecovery()).toBe(1);
  expect(words()).toContain("one two\n");
  expect(getPendingCount()).toBe(0);
  await note.close();
});

it("is sent before a deletion of the note made after it, queued or not", async () => {
  const queued = await typedNote("deleted-later");
  await queueTypingDue("deleted-later");
  await queued.close();
  queueHolds({ id: 1, method: "DELETE", path: "/api/nodes/deleted-later", body: null, idem_key: "delete-later", attempts: 0, handed_at: Number.MAX_SAFE_INTEGER });
  await flushPendingWrites();
  expect(calls()).toEqual(["PATCH /api/nodes/deleted-later", "DELETE /api/nodes/deleted-later"]);

  vi.mocked(api.api).mockClear();
  queueHolds();
  const direct = await typedNote("deleted-now");
  await queueTypingDue("deleted-now");
  await direct.close();
  expect((await submitWrite({ method: "DELETE", path: "/api/nodes/deleted-now", body: null })).status).toBe("accepted");
  expect(calls()).toEqual(["PATCH /api/nodes/deleted-now", "DELETE /api/nodes/deleted-now"]);
});

it("words the server refuses go to recovery, and the person is told", async () => {
  const note = await typedNote("unusable");
  // (reading the note answers; saving it is refused)
  vi.mocked(api.api).mockImplementation(async (_path, init) => {
    if (init?.method === "PATCH") throw new api.ApiError(409, "no");
    return { markdown: "one\n" } as never;
  });
  await queueTypingDue("unusable", { andSend: true });
  await vi.waitFor(() => expect(words()).toContain("one two\n"), { timeout: 10_000 });
  await flushPendingWrites();
  expect(getAppState().toasts.map((toast) => toast.message)).toContain("Some of what you typed could not be saved into the note. Nothing was overwritten: your version is kept here for you to copy.");
  await note.close();
});
