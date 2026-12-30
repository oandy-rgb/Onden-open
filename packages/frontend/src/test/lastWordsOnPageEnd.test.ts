// A page ended with the first half of a text in its queue row and the whole text in its recovery entry, both under one
// key. The server answers every later request under a key as a repeat of the first, so the half must never be the one
// that goes out: not when a drain cannot read the queue as it takes over, nor when the old page ends during a drain.
// The REAL page client of the copy (lib/localDb) and the real write queue run over a fake worker.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.fn();
vi.mock("../lib/api", async (orig) => ({ ...await orig<typeof import("../lib/api")>(), api: (...a: unknown[]) => apiMock(...a) }));

import { _resetLocalDbForTests, openLocalCopy } from "../lib/localDb";
import { _resetLocalCopyForTests } from "../lib/localCopyState";
import { bindAccountStorage } from "../lib/accountStorage";
import { PREFS, getPref, setPref, setPrefJson } from "../lib/prefs";
import { flushPendingWrites, sendOrQueue, stopWriteRetry } from "../lib/data/writeQueue";
import { getRecoveryWrites, removeRecoveryWrite } from "../lib/data/writeRecovery";
import { keyedPref } from "../lib/keyedPrefs";
import { ApiError } from "../lib/api";

type Row = { id: number; method: string; path: string; body: string | null; idem_key: string | null; attempts: number };
let rows: Row[] = [];
/** How many reads of the queue the copy answers with an error before it reads it again. */
let unreadable = 0;
/** The copy can no longer take a queue row or rewrite one (its disk is full); it still reads, clears and keeps refusals. */
let full = false;
/** Whether a full copy still takes a refused write (and what it took). */
let takesRefusals = true;
let refused: Array<{ body: string }> = [];

class FakeWorker {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror = null;
  onmessageerror = null;
  postMessage(msg: { id?: number; op?: string; ping?: number; args?: unknown[] }) {
    queueMicrotask(() => {
      if (msg.ping !== undefined) { this.onmessage?.({ data: { pong: msg.ping } }); return; }
      let result: unknown = null;
      const args = msg.args ?? [];
      if (msg.op === "getPendingWrites" && unreadable > 0) {
        unreadable--;
        this.onmessage?.({ data: { id: msg.id, ok: false, error: { message: "cannot read" } } });
        return;
      }
      if (full && (msg.op === "addPendingWrite" || msg.op === "replacePendingWrite")) {
        this.onmessage?.({ data: { id: msg.id, ok: false, error: { message: "database or disk is full" } } });
        return;
      }
      if (msg.op === "storeRejectedWrite" || msg.op === "rejectPendingWrite") {
        if (!takesRefusals) { this.onmessage?.({ data: { id: msg.id, ok: false, error: { message: "database or disk is full" } } }); return; }
        const request = args[0] as { body: string };
        // As the worker does: a queued row is refused only as it is stored.
        if (msg.op === "rejectPendingWrite" && !rows.some((row) => row.body === request.body)) {
          this.onmessage?.({ data: { id: msg.id, ok: false, error: { message: "The queued request changed" } } });
          return;
        }
        refused.push(request);
        result = { ...request, id: 100 + refused.length, rejection: args[1] };
      }
      if (msg.op === "addPendingWrite") rows.push({ id: rows.length + 1, method: args[0] as string, path: args[1] as string, body: args[2] as string, idem_key: args[3] as string, attempts: 0 });
      if (msg.op === "replacePendingWrite") rows = rows.map((row) => row.idem_key === args[3] ? { ...row, body: args[2] as string } : row);
      if (msg.op === "clearPendingWrite") rows = rows.filter((row) => row.idem_key !== args[1]);
      if (msg.op === "getPendingWrites") result = structuredClone(rows);
      this.onmessage?.({ data: { id: msg.id, ok: true, result } });
    });
  }
  terminate() {}
}

const half = JSON.stringify({ markdown: "zq" });
const whole = JSON.stringify({ markdown: "zq the last words" });
/** What the server stored, per key: a later request under a key changes nothing. */
let stored = new Map<string, string>();

/** What the old page wrote synchronously on its way out. */
function leftOnTheWayOut(): void {
  setPref(PREFS.lostWrites, JSON.stringify([{ id: "left", life: "the-old-page", exited: true, method: "PATCH", path: "/api/nodes/n1", body: whole, idemKey: "k", text: "zq the last words", at: 1 }]));
}

beforeEach(async () => {
  vi.stubGlobal("Worker", FakeWorker);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  bindAccountStorage("acct", "http://localhost");
  localStorage.clear();
  rows = [{ id: 1, method: "PATCH", path: "/api/nodes/n1", body: half, idem_key: "k", attempts: 0 }];
  unreadable = 0;
  full = false;
  takesRefusals = true;
  refused = [];
  stored = new Map();
  apiMock.mockReset().mockImplementation(async (_path: string, init: RequestInit) => {
    const key = new Headers(init.headers).get("Idempotency-Key")!;
    if (!stored.has(key)) stored.set(key, (JSON.parse(init.body as string) as { markdown: string }).markdown);
    return { ok: true };
  });
  await openLocalCopy();
});
afterEach(async () => {
  // The recovery panel outlives a test: a refusal it already holds would not be stored a second time.
  full = false;
  takesRefusals = true;
  for (const write of getRecoveryWrites()) await removeRecoveryWrite(write.id);
  stopWriteRetry();
  _resetLocalDbForTests();
  _resetLocalCopyForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function nothingIsLeft(): Promise<void> {
  await flushPendingWrites();
  expect([...stored.values()]).toEqual(["zq the last words"]);
  expect(rows).toEqual([]);
  expect(getPref(PREFS.lostWrites)).toBeNull();
}

describe("the last words of a page that ended", () => {
  it("go out when the queue could not be read as a drain took them over", async () => {
    leftOnTheWayOut();
    unreadable = 1;
    await flushPendingWrites();
    await nothingIsLeft();
  });

  it("go out when the old page ended while a drain was already past its takeover", async () => {
    rows.unshift({ id: 2, method: "PATCH", path: "/api/nodes/n2", body: half, idem_key: "other", attempts: 0 });
    const send = apiMock.getMockImplementation()!;
    apiMock.mockImplementationOnce((path: string, init: RequestInit) => { leftOnTheWayOut(); return send(path, init); });
    await flushPendingWrites();
    stored.delete("other");
    await nothingIsLeft();
  });
});

describe("when the queue can no longer be rewritten", () => {
  beforeEach(() => {
    rows.push({ id: 2, method: "PATCH", path: "/api/nodes/n2", body: JSON.stringify({ markdown: "another note" }), idem_key: "other", attempts: 0 });
    leftOnTheWayOut();
    full = true;
  });

  it("the whole text, the other notes and a new save still go out", async () => {
    await flushPendingWrites();
    await sendOrQueue("PATCH", "/api/nodes/n3", JSON.stringify({ markdown: "saved now" }));
    await flushPendingWrites();
    expect([...stored.values()]).toEqual(["zq the last words", "another note", "saved now"]);
    expect(rows).toEqual([]);
    expect(getRecoveryWrites()).toEqual([]);
  });

  it.each([true, false])("keeps the whole text in recovery when the server refuses it (the copy takes the refusal: %s)", async (takes) => {
    takesRefusals = takes;
    const send = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init: RequestInit) => {
      // Only the whole text: the first half would be taken, so it must never be sent.
      if (String(init.body).includes("last words")) throw new ApiError(422, JSON.stringify({ error: "invalid" }));
      return send(path, init);
    });
    const refusals = () => getRecoveryWrites().filter((write) => write.rejection).map((write) => write.body);
    await flushPendingWrites().catch(() => {}); // a copy that takes nothing ends the pass
    expect(refusals()).toContain(whole);
    await flushPendingWrites().catch(() => {});
    // The first half never goes out: the server has only what it did not refuse.
    expect([...stored.values()]).toEqual(takes ? ["another note"] : []);
    expect(refusals()).toContain(whole);
    if (takes) return void expect(rows).toEqual([]);
    expect(rows.map((row) => row.idem_key)).toContain("k"); // not in the copy yet: the row stays as well
    takesRefusals = true;
    await flushPendingWrites();
    expect([...stored.values()]).toEqual(["another note"]);
    expect(rows).toEqual([]);
    expect(refusals()).toEqual([whole]);
  });
});

/** A pen stroke's row: a save made from nothing, holding every stroke kept so far. */
const strokes = (value: string) => JSON.stringify({ value, base_value: "" });
const ink = "/api/nodes/n1/properties/ink";

/** The synchronous copy the old page made at pen-up; its rewrite of the queue row did not finish. */
function copiedAtPenUp(): void {
  setPrefJson(PREFS.keptMade, true);
  setPref(keyedPref(PREFS.keptWrites, "k"), JSON.stringify({ method: "PUT", path: ink, body: strokes("s1 s2 s3"), life: "the-old-page", v: 3 }));
}

describe("the last strokes of a page that ended", () => {
  beforeEach(() => {
    rows = [{ id: 1, method: "PUT", path: ink, body: strokes("s1"), idem_key: "k", attempts: 0 }];
    apiMock.mockImplementation(async (_path: string, init: RequestInit) => {
      const key = new Headers(init.headers).get("Idempotency-Key")!;
      if (!stored.has(key)) stored.set(key, (JSON.parse(init.body as string) as { value: string }).value);
      return { ok: true };
    });
  });

  async function allStrokesWentOut(): Promise<void> {
    await flushPendingWrites();
    expect(stored.get("k")).toBe("s1 s2 s3");
    expect(rows).toEqual([]);
    expect(getPref(keyedPref(PREFS.keptWrites, "k"))).toBeNull();
  }

  it("go out when the queue could not be read as the copies were taken in", async () => {
    copiedAtPenUp();
    unreadable = 1;
    await flushPendingWrites();
    await allStrokesWentOut();
  });

  it("go out when the copy appeared while a drain was already past its takeover", async () => {
    rows.unshift({ id: 2, method: "PUT", path: "/api/nodes/n2/properties/ink", body: strokes("other"), idem_key: "other", attempts: 0 });
    const send = apiMock.getMockImplementation()!;
    apiMock.mockImplementationOnce((path: string, init: RequestInit) => { copiedAtPenUp(); return send(path, init); });
    await flushPendingWrites();
    await allStrokesWentOut();
  });
});
