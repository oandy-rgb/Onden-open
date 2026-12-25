// The offline queue against a write that can never be stored, a create that is refused, and whole writes of one
// attribute that pile up (issue #3258). Nothing may vanish: every write is sent, still queued, or in recovery.
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { bindAccountStorage } from "../lib/accountStorage";
import { memoryQueue } from "./helpers/memoryQueue";
import { PROPS_RUNS, PROPS_SEED } from "./helpers/propsConfig";

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: mocks.api }));
vi.mock("../lib/appStore", () => ({ addToast: mocks.toast, getAppState: () => ({ online: true, data: {} }), setData: vi.fn(), subscribeApp: () => () => {} }));
const db = vi.hoisted(() => ({
  holdPlaceRead: vi.fn(async () => {}), getPlaceReads: vi.fn(async () => []), donePlaceRead: vi.fn(async () => {}),
  holdRejectedTask: vi.fn(), catchUpWithOtherTabs: vi.fn(), getOldestPendingWriteAt: vi.fn(), addPendingWrite: vi.fn(), getPendingWrites: vi.fn(), clearPendingWrite: vi.fn(), bumpPendingWriteAttempt: vi.fn(), rejectPendingWrite: vi.fn(), storeRejectedWrite: vi.fn(), getRejectedWrites: vi.fn(), dismissRejectedWrite: vi.fn(),
}));
vi.mock("../lib/localDb", () => db);

import { ApiError } from "../lib/api";
import { flushPendingWrites, forgetAbandonedAttempts, moveStuckWritesToRecovery, stopWriteRetry, type WriteMethod } from "../lib/data/writeQueue";
import { getRecoveryWrites, refreshRecoveryWrites } from "../lib/data/writeRecovery";
import { STUCK_AFTER_ATTEMPTS, setPending } from "../lib/data/syncStatus";
import type { PendingWrite, RejectedWrite } from "../lib/localDb";

const NOTE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CHILD = "33333333-3333-4333-8333-333333333333";
let queue: ReturnType<typeof memoryQueue>;
let refused: RejectedWrite[] = [];
let keys = 0;

const apiError = (status: number, code = "x") => new ApiError(status, JSON.stringify({ error: code }));
const row = (method: WriteMethod, path: string, body: unknown): PendingWrite => {
  const made = { id: 1000 + ++keys, method, path, body: body === null ? null : JSON.stringify(body), idem_key: `k${keys}`, attempts: 0 };
  queue.rows.push(made);
  return made;
};
const attr = (key: string, value: string, more: Record<string, unknown> = {}, note = NOTE) =>
  row("PUT", `/api/nodes/${note}/attributes/${key}`, { value, ...more });
/** The writes that left (the reads that follow a refusal carry no method). */
const writeCalls = () => mocks.api.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method);
const sent = () => writeCalls().map(([path, init]) => `${(init as RequestInit).method} ${path as string} ${(init as RequestInit).body as string ?? ""}`);
const sentValues = () => writeCalls().map(([, init]) => (JSON.parse((init as RequestInit).body as string) as { value: string }).value);
/** Answers the request whose body contains `text` with `error`; every other one is accepted. */
const failOn = (text: string, error: () => Error) => mocks.api.mockImplementation(async (path: string, init: RequestInit) => {
  if (`${init.method} ${path} ${init.body as string}`.includes(text)) throw error();
  return {};
});

beforeEach(async () => {
  bindAccountStorage("unit-test-account", "");
  stopWriteRetry();
  forgetAbandonedAttempts();
  vi.resetAllMocks();
  localStorage.clear();
  setPending(0);
  refused = [];
  queue = memoryQueue(db);
  // The worker's clear takes the rows a later write replaced in the same step.
  db.clearPendingWrite.mockImplementation(async (id: number, idemKey?: string | null, replaced: string[] = []) => {
    queue.rows = queue.rows.filter((r) => (idemKey ? r.idem_key !== idemKey : r.id !== id) && !replaced.includes(r.idem_key!));
  });
  db.getRejectedWrites.mockImplementation(async () => [...refused]);
  db.rejectPendingWrite.mockImplementation(async (write: PendingWrite, reason: string) => {
    const kept = { ...write, rejection: reason };
    refused.push(kept);
    queue.rows = queue.rows.filter((r) => r.id !== write.id);
    return kept;
  });
  db.bumpPendingWriteAttempt.mockImplementation(async (id: number) => { const r = queue.rows.find((one) => one.id === id); return r ? ++r.attempts : 0; });
  mocks.api.mockResolvedValue({});
  await refreshRecoveryWrites();
});

describe("a write that can never be stored", () => {
  const unstorable = () => apiError(400, "unstorable_text");

  it("goes to recovery with its text, and the writes behind it are sent", async () => {
    attr("pdf_text", "bad");
    row("PATCH", `/api/nodes/${OTHER}`, { markdown: "after" });
    failOn("bad", unstorable);
    await flushPendingWrites();
    expect(queue.rows).toEqual([]);
    expect(getRecoveryWrites().map((w) => w.text)).toEqual(["bad"]);
    expect(sent().at(-1)).toContain("after");
  });

  it("stays in recovery even when the panel knows none of its fields as typed text", async () => {
    row("POST", `/api/block-links`, { seen_text: "bad" });
    failOn("bad", unstorable);
    await flushPendingWrites();
    expect(getRecoveryWrites().map((w) => w.body)).toEqual([JSON.stringify({ seen_text: "bad" })]);
  });

  it.each([500, 503, 429, 408])("a %i is retried, never set aside", async (status) => {
    attr("pdf_text", "bad");
    row("PATCH", `/api/nodes/${OTHER}`, { markdown: "after" });
    failOn("bad", () => apiError(status));
    await flushPendingWrites();
    expect(queue.rows).toHaveLength(2);
    expect(getRecoveryWrites()).toEqual([]);
  });
});

describe("a refused create", () => {
  const refuse = () => apiError(422);

  it("takes the writes that need it to recovery unsent, and sends the others", async () => {
    row("POST", "/api/nodes", { id: NOTE, title: "new", markdown: "" });
    row("PATCH", `/api/nodes/${NOTE}`, { markdown: "typed" });
    row("POST", "/api/nodes", { id: CHILD, title: "child", parent_id: NOTE });
    attr("status", "x", {}, CHILD);
    row("DELETE", `/api/nodes/${NOTE}/tags/${OTHER}`, null);
    row("PATCH", `/api/nodes/${OTHER}`, { markdown: `mentions \\"${NOTE}\\"` });
    failOn('"title":"new"', refuse);
    await flushPendingWrites();
    expect(writeCalls()).toHaveLength(2);
    expect(sent()[1]).toContain(`/api/nodes/${OTHER}`);
    expect(queue.rows).toEqual([]);
    expect(refused).toHaveLength(5);
  });

  it("a refused focus record keeps the focus records after it (its path names no new row)", async () => {
    row("POST", "/api/tasks/focus", { id: NOTE, task_id: OTHER });
    row("POST", "/api/tasks/focus", { id: CHILD, task_id: CHILD });
    row("PATCH", `/api/tasks/focus/${CHILD}`, { ended: true, note: "寫完第二段" });
    row("PATCH", `/api/nodes/${OTHER}`, { title: "focus", markdown: "kept" });
    failOn(`"id":"${NOTE}"`, refuse);
    await flushPendingWrites();
    expect(sent().slice(1).map((s) => s.split(" ")[1])).toEqual(["/api/tasks/focus", `/api/tasks/focus/${CHILD}`, `/api/nodes/${OTHER}`]);
    expect(queue.rows).toEqual([]);
  });

  // The server refuses a board change that puts a card for a note it does not have, and names those cards.
  const missingCards = (...cards: string[]) => new ApiError(409, JSON.stringify({ error: "board_card_note_missing", cards }));
  /** The server has no note NOTE: a board change that puts its card is refused until the card is left out. */
  const withoutNote = () => mocks.api.mockImplementation(async (path: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { title?: string; cards?: { upsert?: Array<{ nodeId: string }> } };
    if (body.title === "new") throw refuse();
    if (body.cards?.upsert?.some((card) => card.nodeId === NOTE)) throw missingCards(NOTE);
    return {};
  });

  it("a board write is sent again without the card the server names, under its key, and the rest is saved", async () => {
    row("POST", "/api/nodes", { id: NOTE, title: "new", markdown: "" });
    const board = row("PATCH", `/api/boards/${OTHER}`, {
      cards: { upsert: [{ nodeId: NOTE, x: 1, y: 1 }, { nodeId: CHILD, x: 5, y: 5 }], remove: [NOTE] },
      sections: { remove: ["s1"] },
    });
    withoutNote();
    await flushPendingWrites();
    const boards = writeCalls().filter(([path]) => path === `/api/boards/${OTHER}`).map(([, init]) => init as RequestInit);
    expect(JSON.parse(boards.at(-1)!.body as string)).toEqual({ cards: { upsert: [{ nodeId: CHILD, x: 5, y: 5 }], remove: [NOTE] }, sections: { remove: ["s1"] } });
    expect(boards.map((init) => new Headers(init.headers).get("Idempotency-Key"))).toEqual([board.idem_key, board.idem_key]);
    expect(refused.map((r) => r.path)).toEqual(["/api/nodes"]);
    expect(queue.rows).toEqual([]);
    // The person is told a card was left off.
    expect(mocks.toast.mock.calls.map(([message]) => message)).toContain(missingCards(NOTE).message);
  });

  it("a board write refused without naming a card it puts is refused once, not sent again", async () => {
    row("PATCH", `/api/boards/${OTHER}`, { cards: { upsert: [{ nodeId: CHILD, x: 5, y: 5 }] } });
    mocks.api.mockRejectedValue(missingCards(NOTE));
    await flushPendingWrites();
    expect(writeCalls()).toHaveLength(1);
    expect(queue.rows).toEqual([]);
  });

  it("a create refused because the note already exists keeps its followers", async () => {
    row("POST", "/api/nodes", { id: NOTE, title: "day" });
    row("PATCH", `/api/nodes/${NOTE}`, { markdown: "typed" });
    failOn('"title":"day"', () => apiError(409, "note_exists"));
    await flushPendingWrites();
    expect(sent().at(-1)).toContain("typed");
  });
});

describe("whole writes of one attribute", () => {
  it("only the newest is sent, and the older ones leave with it", async () => {
    for (let page = 1; page <= 20; page++) { attr("pdf_lines", `lines${page}`); attr("pdf_text", `text${page}`); }
    await flushPendingWrites();
    expect(sentValues()).toEqual(["lines20", "text20"]);
    expect(queue.rows).toEqual([]);
  });

  it.each<[string, () => unknown]>([
    ["a merged write (base_value)", () => attr("page_text", "two", { base_value: "one" })],
    ["a removal of the attribute", () => row("DELETE", `/api/nodes/${NOTE}/attributes/page_text`, null)],
    ["a write of the note itself", () => row("PATCH", `/api/nodes/${NOTE}`, { markdown: "m" })],
    ["a copy of the note", () => row("POST", `/api/nodes/${NOTE}/duplicate`, { id: CHILD })],
  ])("keeps the older one across %s", async (_name, between) => {
    attr("page_text", "one");
    between();
    attr("page_text", "three");
    await flushPendingWrites();
    expect(writeCalls()).toHaveLength(3);
  });

  it("keeps an older one that says more than the newer (a flag the newer leaves alone)", async () => {
    attr("k", "one", { is_inheritable: true });
    attr("k", "two");
    await flushPendingWrites();
    expect(sentValues()).toEqual(["one", "two"]);
  });

  it("sends the older one when the newer is refused", async () => {
    attr("k", "good");
    attr("k", "bad");
    row("PATCH", `/api/nodes/${OTHER}`, { markdown: "after" });
    failOn('"bad"', () => apiError(400, "unstorable_text"));
    await flushPendingWrites();
    await vi.waitFor(() => expect(queue.rows).toEqual([]));
    expect(sent().map((line) => /good|bad|after/.exec(line)![0])).toEqual(["bad", "good", "after"]);
    expect(getRecoveryWrites().map((w) => w.text)).toEqual(["bad"]);
  });

  it("a newer one that keeps failing makes the queue stuck, and both move to recovery", async () => {
    attr("k", "old");
    attr("k", "new");
    failOn('"new"', () => apiError(500));
    for (let i = 0; i < STUCK_AFTER_ATTEMPTS; i++) await flushPendingWrites();
    expect(queue.rows).toHaveLength(2);
    expect(await moveStuckWritesToRecovery()).toBe(2);
    expect(queue.rows).toEqual([]);
  });

  it("whatever is queued and refused, each attribute ends at its last accepted value and nothing vanishes", async () => {
    const step = fc.record({ key: fc.constantFrom("a", "b"), merged: fc.boolean(), refused: fc.boolean() });
    await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 8 }), async (steps) => {
      queue.rows = []; refused = []; mocks.api.mockReset();
      await refreshRecoveryWrites();
      const stored = new Map<string, string>();
      mocks.api.mockImplementation(async (path: string, init: RequestInit) => {
        const value = (JSON.parse(init.body as string) as { value: string }).value;
        if (value.endsWith("!")) throw apiError(400, "unstorable_text");
        stored.set(path.split("/").at(-1)!, value);
        return {};
      });
      const made = steps.map((s, i) => ({ ...s, value: `v${i}${s.refused ? "!" : ""}` }));
      for (const s of made) attr(s.key, s.value, s.merged ? { base_value: "" } : {});
      await flushPendingWrites();
      await vi.waitFor(() => expect(queue.rows).toEqual([]));
      for (const key of ["a", "b"]) expect(stored.get(key)).toBe(made.filter((s) => s.key === key && !s.refused).at(-1)?.value);
      // Recovery holds only refused values, and every refused value is there or was replaced by a later stored one.
      const held = new Set(refused.map((r) => (JSON.parse(r.body!) as { value: string }).value));
      expect([...held].filter((value) => !value.endsWith("!"))).toEqual([]);
      made.forEach((s, i) => {
        if (s.refused && !held.has(s.value)) expect(made.slice(i + 1).some((later) => later.key === s.key && !later.refused)).toBe(true);
      });
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  });
});
