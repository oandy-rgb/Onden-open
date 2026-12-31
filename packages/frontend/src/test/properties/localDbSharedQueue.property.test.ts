// Random histories of two or three tabs sharing one local copy (real workers, real sql.js, the fake disk of
// helpers/sharedStorageTabs.ts): writes queued, rewritten, sent, replaced and thrown away, a full disk and the retry
// under the same key, saves, one tab taking in another's copy, the browser emptying the storage, tabs closed and opened.
// A plain model says which writes are still owed. After every step:
//   - an owed write is in some open tab or on disk (unless the storage was emptied before anything could keep it);
//   - a tab shows its own newest text for a write it wrote;
//   - a tab never gets back a write it ended itself (a key queued again is a later write, which the end of the earlier
//     one does not cover: localDbWorker newQueuing);
// and after a tab has taken in the others' changes and saved: what it holds is on disk, and, while the storage was never
// emptied or full, it holds no ended write and no older text.
//
// Kept to what the page does: a key is rewritten only by the tab that keeps it (lib/data/keptWrites), and while that tab
// is open and may still rewrite it no other tab sends it; a retried write is queued as it is and not rewritten again.
//
// Replay:  PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/localDbSharedQueue.property.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";
import { emptyStorage, idb, installSharedStorage, journal, openTab, settleSaves, type Tab } from "../helpers/sharedStorageTabs";
import type { JournalEntry } from "../../lib/localDbJournal";

vi.mock("../../lib/localDbJournal", async original =>
  (await import("../helpers/sharedStorageTabs")).fakeJournalModule(await original<typeof import("../../lib/localDbJournal")>()));
vi.mock("sql.js", async original => {
  const real = await original<typeof import("sql.js")>();
  return { default: () => real.default() };
});

const SCOPE = "db:account-v1:acct";
/** A run opens a few workers: capped unless PROPS_RUNS is set on purpose, to keep the file short. */
const RUNS = process.env.PROPS_RUNS ? PROPS_RUNS : Math.min(PROPS_RUNS, 100);

type Row = { id: number; idem_key: string; body: string };
const rowsOf = async (tab: Tab) => (await tab.send("getPendingWrites")) as Row[];

/** What a page opened now would read, without opening one (which would save). */
async function onDisk(): Promise<Map<string, string>> {
  const real = await vi.importActual<typeof import("../../lib/localDbJournal")>("../../lib/localDbJournal");
  const { prepareLocalDatabase } = await vi.importActual<typeof import("../../lib/localDbSchema")>("../../lib/localDbSchema");
  const S = await (await vi.importActual<typeof import("sql.js")>("sql.js")).default();
  const stored = idb.data.get(SCOPE) as ArrayBuffer | undefined;
  const database = stored ? new S.Database(new Uint8Array(stored)) : new S.Database();
  try {
    if (!stored) prepareLocalDatabase(database);
    const applied = database.exec("SELECT value FROM sync_state WHERE key='journal_applied'")[0]?.values[0]?.[0];
    const entries = [...journal.rows.entries()].filter(([k]) => k.startsWith(`${SCOPE}|`)).map(([, e]) => e as JournalEntry);
    real.replayJournalInto(database, real.unappliedEntries(entries, typeof applied === "string" ? JSON.parse(applied) : {}));
    const found = database.exec("SELECT idem_key, body FROM pending_writes WHERE rejection IS NULL")[0]?.values ?? [];
    return new Map(found.map(([key, body]) => [key as string, body as string]));
  } finally { database.close(); }
}

const OPS = [
  [5, "add"], [3, "retry"], [4, "rewrite"], [2, "saveFailed"], [4, "send"], [2, "replace"], [1, "dismiss"],
  [4, "save"], [6, "takeIn"], [2, "full"], [1, "empty"], [1, "emptyAndTakeIn"], [1, "close"], [2, "open"], [2, "wait"],
] as const;
type Op = typeof OPS[number][1];
type Step = { op: Op; tab: number; pick: number };
const step: fc.Arbitrary<Step> = fc.record({
  op: fc.oneof(...OPS.map(([weight, op]) => ({ weight, arbitrary: fc.constant<Op>(op) }))),
  tab: fc.nat(2), pick: fc.nat(11),
});

/** An open tab, and for each key it ended a write of, the newest text that end covers. */
type Page = { tab: Tab; ended: Map<string, number> };
/** Texts are numbered in the order they are written. */
const textNo = (body: string) => Number(body.split(":")[1]);

/** Runs one history and returns the first broken rule, with the steps that led there; null when every rule held. */
async function broken(history: Step[]): Promise<string | null> {
  installSharedStorage();
  const tabs: Array<Page | null> = [{ tab: await openTab(), ended: new Map() }, null, null];
  /** Writes still owed: their newest text, the first text of this queuing of the key, the tab that keeps them, and
   *  whether it may still rewrite them. */
  const owed = new Map<string, { body: string; since: number; owner: Tab; held: boolean }>();
  const refused = new Set<string>(); // keys a full disk refused: retried under the same key
  const ended = new Set<string>();
  let keys = 0, texts = 0, full = false, emptied = false, everFull = false;
  const trace: string[] = [];
  const setFull = (on: boolean) => { full = on; everFull ||= on; journal.failAppend = idb.failWrites = on; };
  const pick = <T,>(list: T[], at: number): T | undefined => list.length ? list[at % list.length] : undefined;
  const write = (tab: Tab, op: "addPendingWrite" | "replacePendingWrite", key: string, body: string) =>
    tab.attempt(op, "PATCH", `/api/nodes/${key}`, body, key);
  const open = () => tabs.flatMap((slot) => slot ? [slot] : []);
  const queueAdd = async (at: Page, key: string, held: boolean) => {
    const body = `${key}:${++texts}`;
    if ((await write(at.tab, "addPendingWrite", key, body)).ok) {
      refused.delete(key); ended.delete(key);
      owed.set(key, { body, since: texts, owner: at.tab, held });
    } else refused.add(key);
  };
  const end = (at: Page, row: Row) => {
    const key = row.idem_key, now = owed.get(key);
    // Not the write owed now when that is the key queued again since: only the earlier queuing ends.
    const earlier = now !== undefined && textNo(row.body) < now.since;
    at.ended.set(key, earlier ? now.since - 1 : texts);
    if (!earlier) { owed.delete(key); ended.add(key); }
  };

  for (const { op, tab: slot, pick: n } of history) {
    const at = tabs[slot] ?? open()[0]!;
    const name = "ABC"[tabs.indexOf(at)];
    const rows = await rowsOf(at.tab);
    // Sendable here: not a write another open tab may still rewrite.
    const free = rows.filter((row) => {
      const w = owed.get(row.idem_key);
      return !w || !w.held || w.owner === at.tab || !open().some((other) => other.tab === w.owner);
    });
    const own = [...owed].filter(([, w]) => w.owner === at.tab && w.held).map(([key]) => key);
    let said: string = `${name} ${op}`;
    if (op === "add") { const key = `k${++keys}`; said += ` ${key}`; await queueAdd(at, key, true); }
    else if (op === "retry") {
      // Not where the old row is still held: queuing its key there does nothing.
      const key = pick([...refused].filter((one) => !rows.some((row) => row.idem_key === one)), n); if (key) { said += ` ${key}`; await queueAdd(at, key, false); } }
    else if (op === "rewrite") {
      const key = pick(own, n);
      if (key) {
        said += ` ${key}`;
        const body = `${key}:${++texts}`;
        if ((await write(at.tab, "replacePendingWrite", key, body)).ok) owed.get(key)!.body = body;
      }
    } else if (op === "saveFailed") {
      // lib/data/keptWrites on a full disk: the rewrite for the note's own save fails, the draft row is cleared and the
      // save queued under the same key, which fails too and is retried later.
      const key = pick(own, n);
      if (key) {
        said += ` ${key}`;
        const was = full;
        setFull(true);
        const body = `${key}:${++texts}`;
        expect((await write(at.tab, "replacePendingWrite", key, body)).ok).toBe(false);
        await at.tab.attempt("clearPendingWrite", 0, key, [], true);
        // The save that follows is retried later (kept in recovery meanwhile, not in the queue).
        expect((await write(at.tab, "addPendingWrite", key, `${key}:${++texts}`)).ok).toBe(false);
        refused.add(key);
        owed.delete(key);
        setFull(was);
      }
    } else if (op === "send") {
      const row = pick(free, n);
      if (row) { said += ` ${row.idem_key}`; await at.tab.attempt("clearPendingWrite", row.id, row.idem_key); end(at, row); }
    } else if (op === "replace") {
      const newer = pick(free, n), older = pick(free.filter((row) => row !== newer), n >> 1);
      if (newer && older) {
        said += ` ${older.idem_key} by ${newer.idem_key}`;
        await at.tab.attempt("clearPendingWrite", newer.id, newer.idem_key, [older.idem_key]);
        end(at, newer); end(at, older);
      }
    } else if (op === "dismiss") {
      const row = pick(free, n);
      if (row && (await at.tab.attempt("rejectPendingWrite", row, "refused")).ok) {
        said += ` ${row.idem_key}`;
        const [kept] = ((await at.tab.send("getRejectedWrites")) as Row[]).filter((one) => one.idem_key === row.idem_key);
        // A copy that could not be removed stays in recovery, outside the queue this test is about.
        if (kept && (await at.tab.attempt("dismissRejectedWrite", kept)).ok) end(at, row);
        else owed.delete(row.idem_key);
      }
    } else if (op === "emptyAndTakeIn") {
      // With nothing left waiting to be saved, the storage is emptied and every tab takes in, this one last.
      await settleSaves();
      emptyStorage();
      emptied = true;
      for (const other of open()) if (other !== at) await other.tab.attempt("catchUpWithOtherTabs");
      await at.tab.attempt("catchUpWithOtherTabs");
      await settleSaves();
    } else if (op === "save") { await at.tab.attempt("setLastEventId", ++texts); await at.tab.attempt("flushLocalDbSync"); }
    else if (op === "takeIn") { await at.tab.attempt("catchUpWithOtherTabs"); await settleSaves(); }
    else if (op === "full") setFull(!full);
    else if (op === "empty") { emptyStorage(); emptied = true; }
    else if (op === "close") {
      if (open().length > 1) { await at.tab.attempt("flushLocalDbSync"); await settleSaves(); tabs[tabs.indexOf(at)] = null; }
    } else if (op === "open") {
      const free = tabs.indexOf(null);
      if (free >= 0 && !full) { said = `${"ABC"[free]} open`; tabs[free] = { tab: await openTab(), ended: new Map() }; }
    } else { await settleSaves(); if (everFull) await vi.advanceTimersByTimeAsync(300_000); }
    trace.push(said);
    const fail = (rule: string) => `${rule}\n  ${trace.join("\n  ")}`;

    const views = new Map(await Promise.all(open().map(async (one) => [one, new Map((await rowsOf(one.tab)).map((r) => [r.idem_key, r.body]))] as const)));
    const disk = await onDisk();
    for (const [key, w] of owed) {
      if (!disk.has(key) && ![...views.values()].some((view) => view.has(key))) {
        // The emptying, or the only tab still holding it closing after one, took it.
        if (op === "empty" || op === "emptyAndTakeIn" || (op === "close" && emptied)) { owed.delete(key); continue; }
        return fail(`${key} is owed but in no tab and not on disk`);
      }
      for (const [one, view] of views) {
        if (one.tab === w.owner && view.has(key) && view.get(key) !== w.body) return fail(`${key}: its own tab shows ${view.get(key)}, not ${w.body}`);
      }
    }
    for (const [one, view] of views) {
      for (const [key, upTo] of one.ended) if (view.has(key) && textNo(view.get(key)!) <= upTo) return fail(`${key} came back to the tab that ended it`);
    }
    // A save a full disk refused waits out its backoff before it is stored (localDbWorker noteSaveFailed).
    if ((op === "takeIn" || op === "emptyAndTakeIn") && !full && tabs.includes(at)) {
      if (everFull) await vi.advanceTimersByTimeAsync(300_000);
      const view = views.get(at)!;
      for (const [key, body] of view) {
        const w = owed.get(key);
        if (w && !(await onDisk()).has(key)) return fail(`${key}: held by the tab after it saved, not on disk`);
        if (emptied || everFull) continue;
        if (ended.has(key)) return fail(`${key} has ended and is still queued`);
        if (w && w.body !== body) return fail(`${key}: an older text ${body}, newest ${w.body}`);
      }
    }
  }
  return null;
}

describe("tabs sharing one local copy, over random histories", () => {
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("no owed write is lost and no ended one comes back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // A full disk is part of the histories; the worker reports each refused save.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 5, maxLength: 40 }), async (history) => {
      expect(await broken(history)).toBeNull();
      vi.clearAllTimers();
    }), { seed: PROPS_SEED, numRuns: RUNS });
  }, Number(process.env.PROPS_TIMEOUT ?? 120_000));
});
