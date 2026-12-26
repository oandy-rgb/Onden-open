// Several real local-copy workers (real sql.js, the real snapshot adapter) over ONE shared fake disk and journal, for
// the tests of tabs sharing a copy (localDbSharedStorage.test.ts, properties/localDbSharedQueue.property.test.ts).
// Each of them mocks `sql.js` to the real module and `lib/localDbJournal` with `fakeJournalModule`. The disk is on
// globalThis: the mocked modules are imported again for every tab (vi.resetModules).
import { expect, vi } from "vitest";
import type { JournalApplied, JournalEntry } from "../../lib/localDbJournal";

const shared = globalThis as {
  __ondenSharedDisk?: {
    journal: { rows: Map<string, unknown>; failAppend: boolean };
    idb: { data: Map<string, unknown>; holdWrites: null | Promise<void>; failWrites: boolean };
    events: Array<{ event: string; ok: boolean }>;
    replies: Map<number, (reply: Reply) => void>;
    sequence: number;
    handed: Map<string, number>;
  };
};
const disk = (shared.__ondenSharedDisk ??= {
  journal: { rows: new Map(), failAppend: false }, idb: { data: new Map(), holdWrites: null, failWrites: false },
  events: [] as Array<{ event: string; ok: boolean }>, replies: new Map(), sequence: 0, handed: new Map(),
});
export const { journal, idb, events } = disk;

export function fakeJournalModule(real: typeof import("../../lib/localDbJournal")): typeof import("../../lib/localDbJournal") {
  const key = (scope: string, e: { session: string; seq: number }) => `${scope}|${e.session}|${String(e.seq).padStart(9, "0")}`;
  return {
    ...real,
    journalAvailable: () => true,
    journalAppend: async (scope: string, e: JournalEntry) => { if (journal.failAppend) throw new Error("journal"); journal.rows.set(key(scope, e), structuredClone(e)); },
    journalRead: async (scope: string) =>
      [...journal.rows.entries()].filter(([k]) => k.startsWith(`${scope}|`)).sort(([a], [b]) => a < b ? -1 : 1).map(([, e]) => structuredClone(e) as JournalEntry),
    journalDrop: async (scope: string, applied: JournalApplied) => {
      for (const [k, e] of [...journal.rows.entries()]) {
        const entry = e as JournalEntry;
        if (k.startsWith(`${scope}|`) && entry.seq <= (applied[entry.session] ?? 0)) journal.rows.delete(k);
      }
    },
    journalClear: async (scope: string) => { for (const k of [...journal.rows.keys()]) if (k.startsWith(`${scope}|`)) journal.rows.delete(k); },
  };
}

// A fake IndexedDB for the snapshot database: one store, requests that answer
// in a later microtask, a transaction that completes when its requests are
// done. Writes apply at call time, so a get-then-put inside one callback is
// atomic like a real readwrite transaction.
/** An empty disk and journal, under this test's IndexedDB. */
export function installSharedStorage(): void {
  journal.rows.clear(); journal.failAppend = false; events.length = 0; disk.handed.clear();
  idb.data = new Map(); idb.holdWrites = null; idb.failWrites = false;
  const db = {
    close() {},
    createObjectStore() {},
    transaction() {
      let pending = 0, settled = false;
      const tx = {
        error: null as unknown, oncomplete: null as null | (() => void), onabort: null as null | (() => void), onerror: null as null | (() => void),
        abort() { settled = true; queueMicrotask(() => tx.onabort?.()); },
        objectStore: () => ({
          get(key: string) {
            const req = { result: undefined as unknown, onsuccess: null as null | (() => void), onerror: null as null | (() => void) };
            pending++;
            queueMicrotask(() => { req.result = idb.data.get(key); req.onsuccess?.(); finish(); });
            return req;
          },
          put(value: unknown, key: string) {
            pending++;
            const apply = () => {
              if (settled) return;
              if (idb.failWrites) { settled = true; tx.error = new DOMException("quota", "QuotaExceededError"); tx.onabort?.(); return; }
              idb.data.set(key, value); finish();
            };
            if (idb.holdWrites) void idb.holdWrites.then(apply); else queueMicrotask(apply);
          },
        }),
      };
      function finish() {
        if (--pending > 0 || settled) return;
        queueMicrotask(() => { if (pending === 0 && !settled) { settled = true; tx.oncomplete?.(); } });
      }
      return tx;
    },
  };
  vi.stubGlobal("indexedDB", { open: () => {
    const req = { result: db, onsuccess: null as null | (() => void), onupgradeneeded: null as null | (() => void), onerror: null as null | (() => void) };
    queueMicrotask(() => { req.onupgradeneeded?.(); req.onsuccess?.(); });
    return req;
  } });
}

/** As the page sends it (lib/localDb, lib/saveOrder.ts): every queued save says when it was handed over, one value per
 *  key, the same in every call and every tab. */
function asThePageSends(op: string, args: unknown[]): unknown[] {
  if ((op !== "addPendingWrite" && op !== "replacePendingWrite") || args.length > 4) return args;
  const key = args[3] as string;
  if (!disk.handed.has(key)) disk.handed.set(key, Date.now() * 1000 + disk.handed.size);
  return [...args, disk.handed.get(key)];
}

export type Reply = { id: number; ok: boolean; result?: unknown; error?: string };
export type Tab = { send: (op: string, ...args: unknown[]) => Promise<unknown>; attempt: (op: string, ...args: unknown[]) => Promise<Reply & { code?: string }> };

/** A new worker on whatever is on disk: another tab, or a restart. */
export async function openTab({ expectOpen = true, account = "acct", temporary = false } = {}): Promise<Tab> {
  vi.resetModules();
  const worker = { onmessage: null as null | ((event: { data: unknown }) => void), postMessage: (message: Reply & { event?: string; ok: boolean }) => {
    if (message.event) { events.push(message as { event: string; ok: boolean }); return; }
    disk.replies.get(message.id)?.(message); disk.replies.delete(message.id);
  } };
  vi.stubGlobal("self", worker);
  await import("../../lib/localDbWorker");
  const receive = worker.onmessage!;
  const attempt: Tab["attempt"] = async (op, ...args) => {
    const id = ++disk.sequence;
    return new Promise<Reply & { code?: string }>(resolve => { disk.replies.set(id, resolve); receive({ data: { id, op, args: asThePageSends(op, args), storageScope: account, temporary } }); });
  };
  const tab: Tab = {
    attempt,
    send: async (op, ...args) => {
      const reply = await attempt(op, ...args);
      expect(reply.ok, reply.error).toBe(true);
      return reply.result;
    },
  };
  if (expectOpen) await tab.send("initLocalDb");
  return tab;
}
export const queued = async (tab: Tab) => ((await tab.send("getPendingWrites")) as Array<{ idem_key: string }>).map(w => w.idem_key);
export const settleSaves = () => vi.advanceTimersByTimeAsync(20_000);
/** The site's data removed by the person or the browser: both IndexedDB databases, under tabs that stay open. */
export function emptyStorage(): void { idb.data.clear(); journal.rows.clear(); }
