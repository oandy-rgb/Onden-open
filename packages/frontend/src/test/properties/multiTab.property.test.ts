// Two tabs of one browser profile (a browser tab and the installed app, or two
// tabs) share ONE local database and ONE offline write queue. This test runs
// the REAL client stack in each tab — noteWriter → writeQueue → writeRecovery →
// localDb (RPC) → localDbWorker with sql.js, its journal and its snapshot
// adapter, and syncEngine — each tab a separate module registry, over one fake
// IndexedDB (test/helpers/fakeIndexedDb.ts), one fake Web Locks, one
// localStorage and one fake server (test/helpers/tabWorld.ts).
//
// The test chooses every interleaving: which IndexedDB request completes next
// (across tabs), when the server answers a request and how (delivered, 503,
// network error, refused for good, applied with the answer lost), when time
// passes (the 2 s snapshot debounce, the 15 s compaction, the 25 s write
// deadline), when a tab goes offline/online, writes a snapshot, reloads or is
// closed (pagehide), and when another device edits a note.
//
// Notes hold "v<n>": every save is a new, larger n, and the server keeps the
// largest it was ever given (the resolution of a merge), so "what the note
// shows" is a number and "this write is not lost" is a set lookup.
//
// After a run settles (online, every request answered, synced):
//   1 a write a tab was told is saved (synced / queued / refused) reached the
//     server or is in recovery — no other tab's snapshot or reload ate it
//   2 no write reaches the server again after a success for it was delivered,
//     and none is on the wire from two tabs at once
//   3 both tabs, a freshly opened tab and the server show the same notes, and
//     no queued write is left over
//   4 a reloaded tab's first paint shows every text that was queued (told
//     "saved offline") and not yet sent, whichever tab queued it (one refused
//     for good before that paint is in recovery instead)
//   5 a reopened tab's local copy holds no text the server never accepted
//     unless a queued write or recovery holds it (helpers/strandedText.ts),
//     checked the moment a tab opens, before it sends anything
//
// Known bugs. What this test found is fixed and pinned at the bottom as plain
// cases with a minimal reproduction; one is still open, as itFailsBecause("KNOWN: …"):
// a reload can paint older text than the tab was showing. The random property
// does not reach it. (A crash with an edit on the wire used to be steered
// around; every save is now queued before it is sent, so it is not.)
//
// Replay:  PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run <this file>
//          (PROPS_API_DELAY=<ms> adds real time before each request reaches the server.)
//          (fast-check prints the seed, path and the shrunk command list;
//          PROPS_TRACE=1 adds the server's timeline, PROPS_DUMP=1 prints the
//          first failing run before shrinking starts.)

// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "../helpers/offlineNetwork";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import fc from "fast-check";

vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  // One wasm load for every tab and run; the databases a run opens are closed when it ends (World.uninstall),
  // or the shared wasm heap runs out after about a thousand runs.
  const shared = globalThis as { __ondenSql?: ReturnType<typeof real.default>; __ondenDatabases?: Array<{ close(): void }> };
  return {
    default: async () => {
      const SQL = await (shared.__ondenSql ??= real.default());
      class TrackedDatabase extends SQL.Database {
        constructor(data?: ArrayLike<number> | Buffer | null) { super(data); (shared.__ondenDatabases ??= []).push(this); }
      }
      return { ...SQL, Database: TrackedDatabase };
    },
  };
});
vi.mock("../../lib/api", async (original) => {
  const { tabApi } = await import("../helpers/tabWorld");
  // Not vi.fn: vitest keeps every mock and the values it returned, and a returned promise carries its tab.
  return { ...await original<typeof import("../../lib/api")>(), api: tabApi };
});

import { INCLUDE_KNOWN, PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";
import { NOTES, Tab, dataCtx, tabContext, theWorld, type NoteId, type Outcome, type WriteRecord } from "../helpers/tabWorld";
import { strandedTexts } from "../helpers/strandedText";

const w = theWorld;
/** A run starts four module registries, a sql.js and a fake disk: about 0.2 s. Capped unless PROPS_RUNS is set on purpose, to keep the file under a minute. */
const RUNS = process.env.PROPS_RUNS ? PROPS_RUNS : Math.min(PROPS_RUNS, 120);
type Slot = "A" | "B";
type Reloaded = { tab: Tab; unsent: Record<NoteId, number[]> };
type Run = { slots: Record<Slot, Tab>; ops: Array<{ tab: Tab; done: Promise<unknown> }>; reloads: Reloaded[]; stranded: string[] };

// sql.js reads its wasm from disk once, for real; after that nothing in a tab waits on the outside world.
beforeAll(async () => { await (await import("sql.js")).default(); });
afterEach(() => w.uninstall());

// ── driving a tab ────────────────────────────────────────────────────────────

/** boot() also returns when it gives up (its deadline: an empty page). A case that needs a loaded tab says so here. */
function expectLoaded(tab: Tab): void {
  if (NOTES.some((id) => tab.display(id) < 0)) throw new Error(`test setup: tab ${tab.name} finished booting without the notes`);
}

function begin(run: Run, tab: Tab, fn: () => Promise<unknown>): void {
  run.ops.push({ tab, done: w.start(tab, fn) });
}

async function openTab(run: Run, name: Slot, wait: boolean): Promise<Tab> {
  const tab = await w.createTab(name);
  run.slots[name] = tab;
  // A save whose queue row could not be written is held by the page still sending it: stranded only once that page is gone.
  const stillSent = (problem: string) => w.writes.some((rec) => rec.storageFailed && !rec.owner.dead && rec.status === "started" && rec.n === versionNamed(problem));
  run.stranded.push(...(await strandedTexts(w, tab)).filter((problem) => !stillSent(problem)).map((problem) => `#5 tab ${name} opened with ${problem}`));
  const booting = w.start(tab, () => tab.mods.syncEngine.boot());
  run.ops.push({ tab, done: booting });
  if (wait) { await w.drive(booting); expectLoaded(tab); }
  return tab;
}

/** Text a reload must show on its first paint: of the writes any tab was told
 *  are queued (durable) and nobody has sent yet, at least the oldest one's. Two
 *  tabs queue in the order their commits happen, not the order they were typed,
 *  so which of them wins the paint is not fixed; showing none of them is the
 *  bug. (The server-derived text the tab showed is only a cache until the next
 *  sync: see the KNOWN case "a reload can paint older".)
 *  A write the other tab sent and the server refused for good between the reload
 *  and the paint is no longer queued: its text is in recovery, and the paint
 *  shows the server's again. */
const queuedAtPaint = ({ tab, unsent }: Reloaded, id: NoteId): number =>
  Math.min(...unsent[id].filter((n) => !tab.refusedAtColdPaint.has(n)));

function unsentWrites(): Record<NoteId, number[]> {
  const of = (id: NoteId) => w.writes.filter((rec) => rec.note === id && rec.status === "queued" && !w.server.appliedNs.has(rec.n) && !w.server.refusedNs.has(rec.n)).map((rec) => rec.n);
  return { n0: of("n0"), n1: of("n1") };
}

/** What data/connectivity does when the browser comes back: reconnect(), and on the online flip refreshIfStale(). */
async function reconnectLikeTheApp(tab: Tab): Promise<void> {
  await tab.mods.syncEngine.reconnect();
  await tab.mods.syncEngine.refreshIfStale();
}

/** The first version a problem names ("n0=v3", "holds v3", "(v3)"). */
const versionNamed = (problem: string): number => Number(/\bv(\d+)\b/.exec(problem)?.[1]);

// ── commands ─────────────────────────────────────────────────────────────────

type Cmd = fc.AsyncCommand<object, Run>;
const slot = fc.constantFrom<Slot>("A", "B");
const note = fc.constantFrom<NoteId>(...NOTES);
const pumps = fc.integer({ min: 0, max: 25 });
const seed = fc.integer({ min: 0, max: 1_000_000 });
const OUTCOMES: Outcome[] = ["deliver", "deliver", "deliver", "deliver", "arrive", "503", "503", "net", "net", "refuse", "lose", "lose"];

function cmd<A extends unknown[]>(name: (...a: A) => string, exec: (run: Run, ...a: A) => Promise<void>) {
  return (...args: A): Cmd => ({
    check: () => true,
    async run(_m, run) { await exec(run, ...args); },
    toString: () => name(...args),
  });
}
const alive = (run: Run, s: Slot): Tab | null => run.slots[s].dead ? null : run.slots[s];

/** The user types a new text into a note: the real noteWriter save, started and left running. */
function startTyping(run: Run | null, tab: Tab, id: NoteId, keepalive: boolean, ctx = dataCtx(tab)): WriteRecord {
  const rec: WriteRecord = { n: w.server.nextN++, note: id, tab: tab.name, owner: tab, status: "started", keepalive, storageFailed: w.idb.full || w.webStorageFull || w.idb.abortCommits > 0, rowUnsure: w.idb.full || w.idb.abortCommits > 0, memoryOnly: w.webStorageFull };
  w.writes.push(rec);
  const saving = w.start(tab, async () => {
    try {
      const result = await tab.mods.noteWriter.makeNoteWriter(ctx).patch(id, { markdown: `v${rec.n}` }, { keepalive });
      rec.status = result.status;
    } catch (error) {
      rec.status = error instanceof tab.mods.api.ApiError ? "refused" : error instanceof Error && error.name === "WriteStorageError" ? "storage-error" : "failed";
    }
  });
  run?.ops.push({ tab, done: saving });
  rec.done = saving;
  return rec;
}
const Type = cmd((s: Slot, n: NoteId, keepalive: boolean, k: number, sd: number) => `type(${s}, ${n}${keepalive ? ", keepalive" : ""}) pump(${k},${sd})`, async (run, s, id, keepalive, k, sd) => {
  const tab = alive(run, s);
  if (!tab || tab.display(id) < 0) return;
  startTyping(run, tab, id, keepalive);
  await w.pump(k, sd);
});
const GoOffline = cmd((s: Slot) => `offline(${s})`, async (run, s) => {
  const tab = alive(run, s);
  if (!tab) return;
  tab.goOffline();
  await w.pump(2);
});
const GoOnline = cmd((s: Slot, k: number, sd: number) => `online(${s}) pump(${k},${sd})`, async (run, s, k, sd) => {
  const tab = alive(run, s);
  if (!tab) return;
  tab.online = true;
  begin(run, tab, () => reconnectLikeTheApp(tab));
  await w.pump(k, sd);
});
const Drain = cmd((s: Slot, k: number, sd: number) => `drain(${s}) pump(${k},${sd})`, async (run, s, k, sd) => {
  const tab = alive(run, s);
  if (!tab) return;
  begin(run, tab, () => tab.mods.writeQueue.flushPendingWrites());
  await w.pump(k, sd);
});
const Sync = cmd((s: Slot, k: number, sd: number) => `sync(${s}) pump(${k},${sd})`, async (run, s, k, sd) => {
  const tab = alive(run, s);
  if (!tab) return;
  begin(run, tab, () => tab.mods.syncEngine.sync());
  await w.pump(k, sd);
});
const Refresh = cmd((s: Slot, k: number, sd: number) => `refresh(${s}) pump(${k},${sd})`, async (run, s, k, sd) => {
  const tab = alive(run, s);
  if (!tab) return;
  begin(run, tab, () => tab.mods.syncEngine.refresh());
  await w.pump(k, sd);
});
const WriteSnapshot = cmd((s: Slot, k: number, sd: number) => `flushSnapshot(${s}) pump(${k},${sd})`, async (run, s, k, sd) => {
  const tab = alive(run, s);
  if (!tab) return;
  begin(run, tab, () => tab.mods.localDb.flushLocalDbSync());
  await w.pump(k, sd);
});
const Respond = cmd((index: number, outcome: Outcome, k: number, sd: number) => `respond(#${index}, ${outcome}) pump(${k},${sd})`, async (_run, index, outcome, k, sd) => {
  const open = w.server.open;
  if (open.length) w.server.respond(open[index % open.length]!, outcome);
  await w.pump(k, sd);
});
const Pump = cmd((k: number, sd: number) => `pump(${k},${sd})`, async (_run, k, sd) => { await w.pump(k, sd); });
const Advance = cmd((ms: number) => `advance(${ms}ms)`, async (_run, ms) => { await w.advance(ms); });
const Remote = cmd((id: NoteId) => `otherDevice edits ${id}`, async (_run, id) => { w.server.remoteEdit(id); });

/** In a storage-fault history, a page that dies with its storage rolled back is one more way the "sent" record of a
 *  write is lost, so the same key is offered again. */
function rowsUnsure(run: Run): void {
  if ("told" in run) for (const rec of w.writes) rec.rowUnsure = true;
}

/** The tab is gone. An answer it had not taken in when it died (its save still runs) is one no "sent" record was written for: the
 *  same key is offered again, and the server answers it from its own record. */
function die(run: Run, tab: Tab, commitStorage: boolean, deliverKeepalive: boolean): void {
  for (const rec of w.writes) if (rec.owner === tab && rec.status === "started") rec.answerMissed = true;
  w.kill(tab, commitStorage, deliverKeepalive);
  if (!commitStorage) rowsUnsure(run);
}

/** pagehide, a moment for the unload flush, then the tab is gone. */
async function leave(run: Run, tab: Tab, waitSteps: number, sd: number, commitStorage: boolean, deliverKeepalive: boolean): Promise<Record<NoteId, number[]>> {
  const unsent = unsentWrites();
  // What is still unanswered when the page hides is protected by writeRecovery (protectPendingWriteOnExit).
  for (const rec of w.writes) if (rec.owner === tab && rec.status === "started") rec.leftUnanswered = true;
  w.start(tab, () => tab.mods.localDb.flushLocalDbSync());
  tab.fire("pagehide");
  await w.pump(waitSteps, sd);
  die(run, tab, commitStorage, deliverKeepalive);
  return unsent;
}
const Reload = cmd((s: Slot, steps: number, sd: number, commit: boolean, keepalive: boolean) => `reload(${s}) flushPump(${steps},${sd})${commit ? " commit" : " rollback"}${keepalive ? " keepalive-arrives" : ""}`, async (run, s, steps, sd, commit, keepalive) => {
  const old = alive(run, s);
  if (!old) return;
  const unsent = await leave(run, old, steps, sd, commit, keepalive);
  const tab = await openTab(run, s, false);
  run.reloads.push({ tab, unsent });
  await w.pump(5, sd);
});
const Close = cmd((s: Slot, steps: number, sd: number, commit: boolean, keepalive: boolean) => `close(${s}) flushPump(${steps},${sd})${commit ? " commit" : " rollback"}${keepalive ? " keepalive-arrives" : ""}`, async (run, s, steps, sd, commit, keepalive) => {
  const tab = alive(run, s);
  if (!tab) return;
  await leave(run, tab, steps, sd, commit, keepalive);
});
/** The tab saves, the server answers, and the tab dies before it takes in that answer: not in any number of steps, which how
 *  busy the machine is can move, but at that moment. Only for a fixed test. */
const DieAsAnswered = cmd((s: Slot, n: NoteId) => `type(${s}, ${n}) answered, and the tab dies`, async (run, s, id) => {
  const tab = alive(run, s)!;
  startTyping(run, tab, id, false);
  const sent = () => w.server.open.find((req) => req.tab === tab && req.method === "PATCH");
  while (!sent()) await w.pump(1); // the test's own time limit ends this
  w.server.respond(sent()!, "deliver");
  die(run, tab, true, false);
});
/** The tab dies with no pagehide (a crash, the OS killing the page): nothing gets a last word. */
const Crash = cmd((s: Slot, steps: number, sd: number, commit: boolean) => `crash(${s}) pump(${steps},${sd})${commit ? " commit" : " rollback"}`, async (run, s, steps, sd, commit) => {
  const tab = alive(run, s);
  if (!tab) return;
  await w.pump(steps, sd);
  die(run, tab, commit, false); // its sessionStorage goes with it: each tab of this world has its own
  // An edit on the wire when the page died had been queued before it was sent: it must survive the crash.
  for (const rec of w.writes) {
    if (rec.owner !== tab || rec.status !== "started") continue;
    if (w.server.requests.some((r) => r.tab === tab && r.method === "PATCH" && versionsIn([r.body])[0] === rec.n)) rec.leftUnanswered = true;
  }
});
const Reopen = cmd((s: Slot) => `reopen(${s})`, async (run, s) => {
  if (!run.slots[s].dead) return;
  await openTab(run, s, false);
  await w.pump(5, 1);
});

/** fc.commands picks uniformly: a command listed N times is N times as likely. */
const weighted = (entries: Array<{ weight: number; arbitrary: fc.Arbitrary<Cmd> }>): Array<fc.Arbitrary<Cmd>> =>
  entries.flatMap(({ weight, arbitrary }) => Array<fc.Arbitrary<Cmd>>(weight).fill(arbitrary));
const commandArbs = weighted([
  { weight: 7, arbitrary: fc.tuple(slot, note, fc.boolean(), pumps, seed).map(([a, b, c, d, e]) => Type(a, b, c, d, e)) },
  { weight: 3, arbitrary: slot.map((s) => GoOffline(s)) },
  { weight: 3, arbitrary: fc.tuple(slot, pumps, seed).map(([a, b, c]) => GoOnline(a, b, c)) },
  { weight: 3, arbitrary: fc.tuple(slot, pumps, seed).map(([a, b, c]) => Drain(a, b, c)) },
  { weight: 2, arbitrary: fc.tuple(slot, pumps, seed).map(([a, b, c]) => Sync(a, b, c)) },
  { weight: 1, arbitrary: fc.tuple(slot, pumps, seed).map(([a, b, c]) => Refresh(a, b, c)) },
  { weight: 2, arbitrary: fc.tuple(slot, pumps, seed).map(([a, b, c]) => WriteSnapshot(a, b, c)) },
  { weight: 6, arbitrary: fc.tuple(fc.nat(20), fc.constantFrom(...OUTCOMES), pumps, seed).map(([a, b, c, d]) => Respond(a, b, c, d)) },
  { weight: 4, arbitrary: fc.tuple(fc.integer({ min: 1, max: 60 }), seed).map(([a, b]) => Pump(a, b)) },
  { weight: 3, arbitrary: fc.constantFrom(500, 2_500, 16_000, 26_000).map((ms) => Advance(ms)) },
  { weight: 1, arbitrary: note.map((id) => Remote(id)) },
  { weight: 2, arbitrary: fc.tuple(slot, fc.integer({ min: 0, max: 40 }), seed, fc.boolean(), fc.boolean()).map(([a, b, c, d, e]) => Reload(a, b, c, d, e)) },
  { weight: 1, arbitrary: fc.tuple(slot, fc.integer({ min: 0, max: 40 }), seed, fc.boolean(), fc.boolean()).map(([a, b, c, d, e]) => Close(a, b, c, d, e)) },
  { weight: 1, arbitrary: fc.tuple(slot, fc.integer({ min: 0, max: 40 }), seed, fc.boolean()).map(([a, b, c, d]) => Crash(a, b, c, d)) },
  { weight: 1, arbitrary: slot.map((s) => Reopen(s)) },
]);

// ── settling and checking ────────────────────────────────────────────────────

async function pendingRows(tab: Tab): Promise<number> {
  return (await w.drive(w.start(tab, () => tab.mods.localDb.getPendingWrites()) as Promise<unknown[]>)).length;
}

/** What the tabs still open are doing (a closed tab's operations never finish). */
const liveOps = (run: Run) => Promise.allSettled(run.ops.filter((op) => !op.tab.dead).map((op) => op.done));

/** Everyone online, every request answered, every queue drained and synced. */
async function settle(run: Run): Promise<void> {
  if (w.live().length === 0) await openTab(run, "A", false);
  for (let round = 0; round < 12; round++) {
    for (const tab of w.live()) tab.goOnline();
    await w.drive(liveOps(run), "deliver");
    for (const tab of w.live()) {
      await w.drive(w.start(tab, () => reconnectLikeTheApp(tab)), "deliver");
      await w.drive(w.start(tab, () => tab.mods.writeQueue.flushPendingWrites()), "deliver");
      await w.drive(w.start(tab, () => tab.mods.syncEngine.sync()), "deliver");
    }
    while (w.server.open.length) { w.server.respond(w.server.open[0]!, "deliver"); await w.pump(3); }
    await w.advance(30_000);
    await w.drainStorage();
    let rows = 0;
    for (const tab of w.live()) rows += await pendingRows(tab);
    if (rows === 0 && w.server.open.length === 0) {
      await w.drive(liveOps(run), "deliver");
      if (w.server.open.length === 0) return;
    }
  }
}

const versionsIn = (bodies: Array<string | null>): number[] =>
  bodies.flatMap((body) => { try { const n = Number((/^v(\d+)$/.exec((JSON.parse(body ?? "{}") as { markdown?: string }).markdown ?? "") ?? [])[1]); return Number.isFinite(n) ? [n] : []; } catch { return []; } });

/** A write the browser's storage failed under (`storageFailed`) is owed only if the page said it has it (accepted,
 *  queued); every other write of the same run keeps the whole rules. */
async function check(run: Run): Promise<string[]> {
  const problems: string[] = [...run.stranded];
  const live = w.live();
  // A tab that lost its local copy (its worker was thrown away) is a broken run, not a finding.
  for (const tab of live) if (tab.mods.localCopyState.getLocalCopyState() !== "ok") throw new Error(`test setup: tab ${tab.name} has no local copy (${tab.mods.localCopyState.getLocalCopyState()}); worker errors: ${tab.workerErrors.join(" | ")}`);
  const reader = live[0]!;
  // What recovery holds (refused / unconfirmed writes), seen from one live tab.
  await w.drive(w.start(reader, () => reader.mods.writeRecovery.refreshRecoveryWrites()), "deliver");
  // The raw rows too: the panel shows only the newest refusal of one note (writeRecovery newerCoversOlder) when it holds all the older text.
  const rejectedRows = await w.drive(w.start(reader, () => reader.mods.localDb.getRejectedWrites()) as Promise<Array<{ body: string | null }>>, "deliver");
  const recovered = new Set(versionsIn([...reader.mods.writeRecovery.getRecoveryWrites(), ...rejectedRows].map((x) => x.body)));

  // 1 no acknowledged write is lost
  for (const rec of w.writes) {
    const acknowledged = rec.status === "accepted" || rec.status === "queued" || (!rec.storageFailed && (rec.status === "refused" || rec.status === "storage-error"));
    const protectedAtExit = !rec.storageFailed && (rec.keepalive || rec.leftUnanswered === true);
    if (!acknowledged && !protectedAtExit) continue;
    if (w.server.appliedNs.has(rec.n) || recovered.has(rec.n)) continue;
    problems.push(`#1 write v${rec.n} (${rec.note}, tab ${rec.tab}, ${rec.status}${rec.keepalive ? ", keepalive" : ""}) is neither on the server nor in recovery`);
  }
  // 2 no duplicate sends
  // Storage that could not record "sent" offers the write again after a reload: the same key, which the server answers from
  // its record (the fake server applies it once). Only that is excused; one write on the wire from two tabs is not.
  // A page that died before it took in the answer wrote no "sent" either: that excuses one more send, not every later one.
  const excused = new Set<WriteRecord>();
  const offeredAgain = (violation: string) => violation.includes("after a success was already delivered") && w.writes.some((rec) => {
    if (rec.n !== versionNamed(violation)) return false;
    if (rec.rowUnsure) return true;
    if (!rec.answerMissed || excused.has(rec)) return false;
    excused.add(rec);
    return true;
  });
  for (const violation of w.server.violations) if (!offeredAgain(violation)) problems.push(`#2 ${violation}`);
  // 3 the same content everywhere, no leftover queue. A note with a write that
  // only recovery holds (the page hid before the answer) shows that text on purpose.
  const heldBack = new Set(w.writes.filter((x) => recovered.has(x.n) && !w.server.appliedNs.has(x.n)).map((x) => x.note));
  await openTab(run, "Z" as Slot, true);
  await w.drive(liveOps(run), "deliver");
  const tabs = w.live();
  for (const tab of tabs) {
    if (tab.dead) continue;
    for (const id of NOTES) {
      const server = w.server.notes.get(id)!.n;
      if (!heldBack.has(id) && tab.display(id) !== server) problems.push(`#3 tab ${tab.name} shows ${id}=v${tab.display(id)} but the server has v${server}`);
    }
    const rows = await pendingRows(tab);
    if (rows) problems.push(`#3 tab ${tab.name} still has ${rows} queued write(s) after everything was delivered`);
  }
  // 4 a reload does not paint older than the closed tab's acknowledged state
  for (const reloaded of run.reloads) {
    const { name, coldPaint } = reloaded.tab;
    if (!coldPaint) continue;
    for (const id of NOTES) {
      const queued = queuedAtPaint(reloaded, id);
      if (queued !== Infinity && coldPaint[id] < queued) problems.push(`#4 tab ${name} first painted ${id}=v${coldPaint[id]} after a reload, below v${queued} which was queued and not yet sent`);
    }
  }
  return problems;
}

/** Run the commands against two fresh tabs, settle, and report which invariants broke. */
async function runCommands(commands: Iterable<Cmd>): Promise<string[]> {
  w.install();
  try {
    const run: Run = { slots: {} as Run["slots"], ops: [], reloads: [], stranded: [] };
    await openTab(run, "A", true);
    await openTab(run, "B", true);
    await fc.asyncModelRun(() => ({ model: {}, real: run }), commands as never);
    await settle(run);
    const problems = await check(run);
    if (problems.length && process.env.PROPS_DUMP) {
      const tabs = [];
      for (const t of w.live()) tabs.push(`${t.name}: n0=${t.display("n0")} n1=${t.display("n1")} snapshotReads=${t.snapshotReads} cursor=${await w.drive(w.start(t, () => t.mods.localDb.getLastEventId()) as Promise<number>)}`);
      console.log("DUMP", [...commands].map(String).join(" | "), "\n", problems.join("\n"), "\n", tabs.join("\n"), "\n", w.server.log.join("\n"));
    }
    // PROPS_TRACE=1 appends the server's timeline to a failure.
    return problems.length && process.env.PROPS_TRACE ? [...problems, ...w.server.log] : problems;
  } finally {
    w.uninstall();
  }
}
async function execute(commands: Iterable<Cmd>): Promise<void> {
  expect(await runCommands(commands)).toEqual([]);
}

/** A tab that is open and has loaded the workspace. */
async function bare(name: string): Promise<Tab> {
  const tab = await w.createTab(name);
  await w.drive(w.start(tab, () => tab.mods.syncEngine.boot()));
  expectLoaded(tab);
  return tab;
}

describe("two tabs over one local database", () => {
  it("random interleavings keep every acknowledged write and converge", async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands(commandArbs, { maxCommands: 40, size: "max" }), (commands) => execute(commands)),
      { seed: PROPS_SEED, numRuns: RUNS, verbose: 0 },
    );
  }, Number(process.env.PROPS_TIMEOUT ?? 120_000));

  // A first load that hangs past its deadline while a refresh lands the workspace: the general property above
  // seldom lines these up, so here every history has a reload, a refresh and an answer before the deadline.
  it("random histories around a first load that hangs keep what a refresh landed meanwhile", async () => {
    const some = fc.commands(commandArbs, { maxCommands: 4 });
    await fc.assert(
      fc.asyncProperty(some, some, fc.constantFrom<Slot>("A", "B"), fc.nat(12), (before, after, slot, answered) =>
        execute([Reload(slot, 0, 0, false, false), ...before, Refresh(slot, 0, 0), Respond(answered, "deliver", 0, 0), ...after, Advance(16_000)])),
      { seed: PROPS_SEED, numRuns: Math.ceil(PROPS_RUNS / 10), verbose: 0 },
    );
  }, Number(process.env.PROPS_TIMEOUT ?? 120_000));

  // ── minimal reproductions of what the property found ──

  it("a tab closed before it took in the answer: the write is offered again under its key and applied once", async () => {
    await execute([DieAsAnswered("B", "n0"), Refresh("A", 0, 0)]);
    expect(w.server.arrivals.filter((x) => x.afterAck).map((x) => x.applied)).toEqual([false]);
  });

  // Root cause guess: the journal of one queue is replayed in (seq, session) order, but every session
  // counts seq from its own start, so one tab's "sent" record (pw.del) can sort before the other tab's
  // queue row it removes (pw.put) when the seqs tie and its session id is smaller.
  it("a write another tab already sent comes back from the journal and is sent again", async () => {
    w.install();
    try {
      const b = await bare("B"); // created first: its session id sorts first
      const a = await bare("A");
      a.goOffline();
      const typed = startTyping(null, a, "n0", false);
      await w.drive(typed.done as Promise<unknown>);
      expect(typed.status).toBe("queued");
      await w.drive(w.start(b, () => b.mods.writeQueue.flushPendingWrites())); // B sends A's queued write
      expect(w.server.appliedNs.has(typed.n)).toBe(true);
      const c = await bare("C"); // a tab opened now replays the journal from scratch
      await w.drive(w.start(c, () => c.mods.writeQueue.flushPendingWrites()));
      await w.drive(w.start(c, () => c.mods.syncEngine.sync()));
      expect(w.server.arrivals.filter((x) => x.n === typed.n)).toHaveLength(1);
    } finally { w.uninstall(); }
  });

  /** A takes another device's edit, B's snapshot save lands before A's, A's page dies. Returns the tab opened next, booted. */
  async function reopenAfterStaleSave(): Promise<Tab> {
    const a = await bare("A");
    await bare("B");
    w.server.remoteEdit("n0");
    await w.drive(w.start(a, () => a.mods.syncEngine.refresh()));
    expect(a.display("n0")).toBe(1);
    await w.advance(3_000); // both tabs' snapshot saves; B's lands first, A's is stale
    await w.drainStorage();
    w.start(a, () => a.mods.localDb.flushLocalDbSync());
    await w.drainStorage();
    w.kill(a, true, false);
    return bare("A");
  }

  // The outcome must not depend on how long a request takes to reach the server: with one still on its way, a boot
  // once ran into its deadline with B holding nothing, so B saved no snapshot and A's was never stale (#2572).
  for (const delay of [0, 60]) {
    // Root cause guess: when its snapshot save loses the compare-and-swap, a tab continues from the stored
    // snapshot (adoptStoredSnapshot) and only re-applies the journal, so the server data it applied in
    // memory since (a bootstrap, a sync delta; not journaled) is gone from its copy while the page keeps
    // showing it. A page opened then first paints the older text, until its sync (offline: until it is back).
    itFailsBecause(/expected \d+(?:\.\d+)? to be greater than or equal to \d+(?:\.\d+)?/)(`KNOWN: a reload can paint older text than the tab was showing (a stale save drops the tab's own mirror), requests ${delay} ms away`, async () => {
      w.install();
      try {
        w.sendDelayMs = delay;
        const reopened = await reopenAfterStaleSave();
        expect(reopened.coldPaint?.n0).toBeGreaterThanOrEqual(1);
      } finally { w.uninstall(); }
    });

    it(`that older first paint is repaired by the tab's own sync, which sends no text back, requests ${delay} ms away`, async () => {
      w.install();
      try {
        w.sendDelayMs = delay;
        const reopened = await reopenAfterStaleSave();
        await w.drive(w.start(reopened, () => reopened.mods.syncEngine.sync()));
        await w.drive(w.start(reopened, () => reopened.mods.writeQueue.flushPendingWrites()));
        expect(reopened.display("n0")).toBe(w.server.notes.get("n0")!.n);
        expect(w.server.requests.filter((r) => r.method === "PATCH")).toEqual([]);
      } finally { w.uninstall(); }
    });
  }

  // Root cause guess: boot's retry path (hydrateFullBootstrap → landBootstrap) waits for the sync() in flight,
  // while sync() waits for bootCursorReady, which only boot releases: each waits for the other.
  it("a sync() asked for while a cold boot retries its failed first download never finishes", async () => {
    w.install();
    try {
      const tab = await w.createTab("A"); // no local copy yet: the first download is the slim bootstrap
      const booting = w.start(tab, () => tab.mods.syncEngine.boot());
      for (let i = 0; i < 100 && !w.server.inflight.length; i++) await w.pump(5, i);
      w.server.respond(w.server.inflight[0]!, "net"); // the first download fails: boot retries with the full one
      const syncing = w.start(tab, () => tab.mods.syncEngine.sync()); // a live tick, an online event, the other tab's write
      await w.drive(Promise.all([booting, syncing]), "deliver", 150);
    } finally { w.uninstall(); }
  });

  // Root cause guess: adoptStoredSnapshot swaps the worker's database for the stored one, which carries the
  // other tab's sync cursor and node rows, but nothing tells the page: its store keeps the old text and its
  // next sync starts at the adopted cursor, so the change in between is never delivered to this tab.
  it("a tab that adopts another tab's snapshot skips the changes up to its cursor and keeps showing old text", async () => {
    w.install();
    try {
      const a = await bare("A");
      const b = await bare("B");
      w.server.remoteEdit("n0");
      await w.drive(w.start(b, () => b.mods.syncEngine.sync())); // B has the edit and cursor 11
      await w.drive(w.start(b, () => b.mods.localDb.flushLocalDbSync())); // ... and stores its snapshot
      await w.drive(w.start(a, () => a.mods.writeQueue.flushPendingWrites())); // A looks at the shared queue: it continues from B's snapshot
      await w.drive(w.start(a, () => a.mods.syncEngine.sync()));
      expect(a.display("n0")).toBe(1);
    } finally { w.uninstall(); }
  });

  // Root cause guess: adoptStoredSnapshot reads the stored snapshot and then the journal; a save of the tab's
  // OLD database that was queued before can land in between (its CAS passes because the adoption's read
  // moved the known generation) and trims the journal records it contains. The adopted copy then has neither
  // the row nor the record, and the next save, whose journal_applied lists the record, forgets the row.
  it("a refused write's saved input disappears when a queued snapshot save lands during another tab's adoption", async () => {
    const problems = await runCommands([
      GoOnline("A", 9, 197469), Type("B", "n0", false, 5, 0), WriteSnapshot("A", 5, 467121), Respond(9, "refuse", 9, 395242),
      Reload("B", 27, 957692, true, false), Close("A", 0, 337941, true, true),
    ]);
    expect(problems.filter((x) => x.startsWith("#1"))).toEqual([]);
  });

  // Found by the property (seed 5555). B reloads with its storage rolled back, so it has no copy; its first download
  // never answers while a refresh() lands a whole bootstrap. When the first download ran out of time, boot's offline
  // path put "no workspace" into the store over what had landed, and nothing asks for it again: the copy and its cursor
  // hold the notes, so later syncs bring no rows. The page stayed empty until a reload.
  it("a first load that runs out of time keeps the workspace a refresh landed meanwhile", async () => {
    expect(await runCommands([Reload("B", 0, 0, false, false), Refresh("B", 0, 0), Respond(9, "deliver", 0, 0), Advance(16_000)])).toEqual([]);
  });

  // Found by the property (seed 1562039773). A reloads with its storage rolled back, so it has no copy, and its first
  // download runs out of time: an empty page. It then continues from the copy B stored, twice, and the second time B's
  // "whole download taken today" came with it, so reconnecting asked only for what changed since B's cursor: nothing.
  // The page stayed empty until a reload. The worker now remembers that its page holds nothing (pageHoldsNothing).
  it("a page whose first load got nothing downloads the workspace again after it continues from another tab's copy", async () => {
    expect(await runCommands([Reload("A", 0, 0, false, false), Advance(16_000), Respond(9, "deliver", 0, 0), Advance(16_000), Respond(0, "deliver", 0, 0)])).toEqual([]);
  });

  // Was a finding (noteWriter puts the text into the local copy before the save is queued or acknowledged, and a
  // save sent straight to the server was in no queue). Fixed: every save is queued (writeQueue.recordWrite) before
  // the local copy changes and before it is sent, so the reopened tab finds the row and sends it under its own key.
  // A closed tab's sessionStorage is gone (the in-flight slot that used to cover a reload lived there).
  it("an edit still on the wire when the page crashes is sent by the reopened tab, not left as if saved", async () => {
    w.install();
    try {
      const a = await bare("A");
      startTyping(null, a, "n0", false); // sent, never answered
      await w.pump(20, 1);
      await w.advance(3_000); // the local copy, with the new text, is saved
      await w.drainStorage();
      w.kill(a, true, false); // a crash: no pagehide, no recovery copy (nor its sessionStorage)
      const reopened = await bare("A");
      expect(reopened.display("n0")).toBe(w.server.notes.get("n0")!.n);
    } finally { w.uninstall(); }
  });

  // Found by the property once every save is queued before it is sent (seed 6, PROPS_RUNS=400). B reloads while A's
  // save is in its queue: B's bootstrap keeps A's queued text over the server's newer row (right while it is queued)
  // and its cursor moves past that row. A sends the write itself, so B never replays it, and B's copy (then its
  // snapshot, then every page opened from it) kept the older text for good. Fixed: the copy records the notes it
  // keeps queued text on (localDbWorker noteHeldText, in the snapshot), and releaseHeldNotes reads them again once
  // nothing is queued for them, whichever tab sent the write.
  it("a tab that took a bootstrap over another tab's queued save shows the server's newer text once that save is sent", async () => {
    expect(await runCommands([Type("A", "n1", false, 0, 0), Reload("B", 0, 0, false, false), Remote("n1"), WriteSnapshot("B", 0, 0)])).toEqual([]);
  });
  it("the same, when the tab that kept the text is the one whose copy another tab then adopts", async () => {
    expect(await runCommands([
      Type("A", "n1", false, 0, 0), Reload("A", 12, 781219, false, false), Respond(1, "deliver", 0, 0), Type("A", "n0", false, 9, 0),
      Respond(4, "deliver", 0, 0), Reload("B", 0, 0, false, false), Respond(13, "503", 2, 0), Type("A", "n0", false, 0, 0), WriteSnapshot("B", 0, 0),
    ])).toEqual([]);
  });

  // Root cause guess: while a note has a queued write, applySync keeps the queued text over the server's row (right: the
  // person's input must not vanish). When the write finally lands, nothing asks for the note again, so a delta the tab
  // already took (here: the other device's edit, merged by the server when the write arrived) stays hidden behind the text.
  it("a delta taken while the tab's own write is still queued stays hidden after the write lands", async () => {
    w.install();
    try {
      const a = await bare("A");
      const typed = startTyping(null, a, "n0", false);
      for (let i = 0; i < 100 && !w.server.inflight.some((r) => r.method === "PATCH"); i++) await w.pump(5, i);
      w.server.respond(w.server.inflight.find((r) => r.method === "PATCH")!, "lose"); // applied, the answer is lost: queued
      await w.drive(typed.done as Promise<unknown>);
      w.server.remoteEdit("n0"); // the other device edits the same note
      const syncing = w.start(a, () => a.mods.syncEngine.sync());
      for (let i = 0; i < 200 && !w.server.inflight.some((r) => r.method === "PATCH"); i++) await w.pump(5, i);
      w.server.respond(w.server.inflight.find((r) => r.method === "PATCH")!, "503"); // the replay inside sync() fails, the delta is still pulled
      await w.drive(syncing);
      await w.drive(w.start(a, () => a.mods.writeQueue.flushPendingWrites())); // the replay lands (the server deduplicates it)
      await w.drive(w.start(a, () => a.mods.syncEngine.sync()));
      expect(a.display("n0")).toBe(w.server.notes.get("n0")!.n);
    } finally { w.uninstall(); }
  });
});

// Found by the nightly run of 2026-11-16 (PR #1789, PROPS_SEED=20261116 PROPS_RUNS=2000; the command list its shrinker
// ended on): A types, B goes offline and types the same note, the first answer is lost, B reloads with its storage
// rolled back, time passes. Before every save was a queue row first, B's first paint after the reload was n0=v1 while
// v2 was queued and not yet sent (#4).
describe("nightly findings 2026-11-16", () => {
  it("FINDING #4: a reload does not paint older text than the queued write (lost answer, offline tab, rollback)", async () => {
    expect(await runCommands([Type("A", "n0", false, 0, 0), GoOffline("B"), Type("B", "n0", false, 3, 0), Respond(0, "lose", 4, 0), Reload("B", 5, 0, false, false), Advance(500)]))
      .toEqual([]);
  });
});

// The daily run's seed 957288230 (2026-12-26): A types offline and reloads; before the new page's first paint, tab B sends A's queued write
// and the server refuses it for good. The text is in recovery then, not in the queue, so the paint shows the server's.
it("a write refused between a reload and its first paint is not asked of that paint", async () => {
  expect(await runCommands([GoOffline("A"), Type("A", "n1", false, 0, 0), Type("B", "n0", false, 3, 170949), Reload("A", 0, 41434, false, false), Respond(0, "refuse", 0, 0), Respond(0, "deliver", 0, 0)]))
    .toEqual([]);
});

// ── the same histories while the browser's storage fails ─────────────────────

// Disk full (every IndexedDB put: the snapshot and the journal), Web Storage quota used up (the recovery copies), and a
// transaction the browser aborts, switched on and off at random between the commands above; pages reload, close and crash
// under them. Storage that fails cannot keep what was typed, so the rules are about what the page SAID:
//   - a save told "queued" or accepted reaches the server or recovery, whatever the storage does later or the page dies;
//   - a save the page could not keep fails as such (it is never called queued), and says so to the person; while that
//     page lives, its text is on screen, in recovery or on the server;
//   - once storage works again everything converges, with nothing sent twice and nothing left queued.
type Faulted = Run & { told: Map<number, number> };

const Fault = cmd((kind: "disk" | "web" | "abort", on: boolean, k: number, sd: number) => `${kind}(${on}) pump(${k},${sd})`, async (run, kind, on, k, sd) => {
  if (kind === "disk") w.idb.full = on;
  else if (kind === "web") w.webStorageFull = on;
  else w.idb.abortCommits = on ? 1 + (sd % 3) : 0;
  if (on) for (const rec of w.writes) {
    if (rec.status === "started") rec.storageFailed = true;
    if (kind !== "web") rec.rowUnsure = true;
    else if (rec.status === "started") rec.memoryOnly = true;
  }
  await w.pump(k, sd);
});
/** A save whose message to the person is counted. */
const TypeTold = cmd((s: Slot, n: NoteId, keepalive: boolean, k: number, sd: number) => `typeTold(${s}, ${n}${keepalive ? ", keepalive" : ""}) pump(${k},${sd})`, async (run, s, id, keepalive, k, sd) => {
  const tab = alive(run, s);
  if (!tab || tab.display(id) < 0) return;
  const state = run as Faulted;
  let messages = 0;
  const rec = startTyping(run, tab, id, keepalive, Object.assign(dataCtx(tab), { addToast: () => { messages++; } }));
  state.told.set(rec.n, 0);
  void rec.done!.then(() => { state.told.set(rec.n, messages); });
  await w.pump(k, sd);
});

const faultArbs = weighted([
  { weight: 9, arbitrary: fc.tuple(slot, note, fc.boolean(), pumps, seed).map(([a, b, c, d, e]) => TypeTold(a, b, c, d, e)) },
  { weight: 5, arbitrary: fc.tuple(fc.constantFrom("disk" as const, "web" as const, "abort" as const), fc.boolean(), pumps, seed).map(([a, b, c, d]) => Fault(a, b, c, d)) },
]);

/** `includeKnown`: report the known defects too (each has its own case below). */
async function runFaulted(commands: Iterable<Cmd>, includeKnown = INCLUDE_KNOWN): Promise<string[]> {
  w.install();
  // the worker reports each save a full disk refuses
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const run: Faulted = { slots: {} as Run["slots"], ops: [], reloads: [], stranded: [], told: new Map() };
    await openTab(run, "A", true);
    await openTab(run, "B", true);
    await fc.asyncModelRun(() => ({ model: {}, real: run as Run }), commands as never);
    w.idb.full = false; w.webStorageFull = false; w.idb.abortCommits = 0;
    await settle(run);
    const problems: string[] = [];
    for (const rec of w.writes) {
      if (rec.status !== "storage-error" && rec.status !== "failed") continue;
      if (run.told.get(rec.n) === 0 && !rec.owner.dead) problems.push(`#6 save v${rec.n} failed (${rec.status}) and the page said nothing`);
      if (rec.owner.dead || w.server.appliedNs.has(rec.n) || rec.owner.display(rec.note) === rec.n) continue;
      const kept = versionsIn(rec.owner.mods.writeRecovery.getRecoveryWrites().map((x) => x.body));
      // a newer text of the note has taken its place, on the server or on screen
      // #3699: an entry only the page's memory holds is dropped when the stored list changes (its own case below)
      if (rec.memoryOnly && !includeKnown) continue;
      if (!kept.includes(rec.n) && rec.owner.display(rec.note) < rec.n && w.server.notes.get(rec.note)!.n < rec.n) problems.push(`#7 save v${rec.n} failed and its text is nowhere the live page has it`);
    }
    // #3674: a save whose queue row could not be written is in the local copy all the same; a page that dies before the
    // answer (or after saying it failed, where Web Storage could not keep it either) then shows it for good though
    // nothing will send it. Kept below as its own case. PROPS_INCLUDE_KNOWN=1 reports
    // it here: PROPS_INCLUDE_KNOWN=1 PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/multiTab.property.test.ts -t "storage faults"
    const known = (problem: string) => /^#(3|5) /.test(problem)
      && w.writes.some((rec) => rec.storageFailed && rec.owner.dead && (rec.status === "started" || rec.status === "storage-error") && rec.n === versionNamed(problem));
    // #3706: around a save made while IndexedDB was failing, a local copy can be left on an older text with its sync cursor
    // already past the newer one the server holds (the older row sent again, or the newer text never stored): pages that
    // load that copy show the older text from then on. Either of the two versions is such a save.
    const staleCopy = (problem: string) => {
      const shown = /^#3 tab \w+ shows n\d=v(\d+) but the server has v(\d+)$/.exec(problem);
      return !!shown && Number(shown[1]) < Number(shown[2]) && w.writes.some((rec) => (rec.n === Number(shown[1]) || rec.n === Number(shown[2])) && rec.rowUnsure);
    };
    return [...problems, ...(await check(run)).filter((problem) => includeKnown || !(known(problem) || staleCopy(problem)))];
  } finally {
    w.uninstall();
  }
}

/** Fewer runs than the histories above: the file stays within its time; PROPS_RUNS asks for more. */
const FAULT_RUNS = process.env.PROPS_RUNS ? Math.min(PROPS_RUNS, 200) : 20;
/** Room for those runs and for shrinking a counterexample (a few minutes on a loaded machine). */
const FAULT_TIMEOUT = Number(process.env.PROPS_TIMEOUT ?? 900_000);

describe("two tabs while the browser's storage fails", () => {
  it("random storage faults never lose a save the page said it had, and a save it could not keep says so", async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands([...commandArbs, ...faultArbs], { maxCommands: 40, size: "max" }), async (commands) => { expect(await runFaulted(commands)).toEqual([]); }),
      { seed: PROPS_SEED, numRuns: FAULT_RUNS, verbose: 0 },
    );
  }, FAULT_TIMEOUT);

  // the one history the random ones must not be left to find by chance: typing on a full disk with no network
  it("a save typed offline on a full disk is not called queued, and the person is told", async () => {
    expect(await runFaulted([Fault("disk", true, 0, 0), GoOffline("A"), TypeTold("A", "n0", false, 9, 0)])).toEqual([]);
    expect(w.writes.map((rec) => rec.status)).toEqual(["storage-error"]);
  });

  itFailsBecause(/expected 1 to be \+?0/)("KNOWN #3674: typed on a full disk, the disk recovers, the tab crashes before the answer: the reopened tab shows text nothing will send", async () => {
    w.install();
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const a = await bare("A");
      w.idb.full = true;
      startTyping(null, a, "n0", false); // on the wire, never answered
      await w.pump(60, 1);
      w.idb.full = false;
      await w.drive(w.start(a, () => a.mods.localDb.flushLocalDbSync()), null);
      await w.drainStorage();
      w.kill(a, true, false); // a crash: no pagehide, no recovery copy
      const reopened = await bare("A");
      // everything it can still send or take in has had its turn
      await w.drive(w.start(reopened, () => reopened.mods.writeQueue.flushPendingWrites()), "deliver");
      await w.drive(w.start(reopened, () => reopened.mods.syncEngine.sync()), "deliver");
      await w.advance(30_000);
      await w.drainStorage();
      expect(reopened.display("n0")).toBe(w.server.notes.get("n0")!.n);
    } finally { w.uninstall(); }
  });

  itFailsBecause(/to include 1/)("KNOWN #3699: a failed save held only in memory survives another tab writing recovery", async () => {
    w.install();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const a = await bare("A");
      const b = await bare("B");
      w.idb.full = true;
      w.webStorageFull = true;
      a.goOffline();
      const typed = startTyping(null, a, "n0", false);
      await w.drive(typed.done as Promise<unknown>, null);
      expect(typed.status).toBe("storage-error");
      const kept = () => tabContext.run(a, () => versionsIn(a.mods.writeRecovery.getRecoveryWrites().map((x) => x.body)));
      expect(kept()).toContain(typed.n);
      w.webStorageFull = false;
      tabContext.run(b, () => b.mods.writeRecovery.rememberUnconfirmedWrite({ method: "PATCH", path: "/api/nodes/n1", body: JSON.stringify({ markdown: "v99" }), idemKey: "another-tab" }));
      expect(kept()).toContain(typed.n);
    } finally { w.uninstall(); }
  });

  const staleHistories: Array<[string, () => Cmd[]]> = [
    ["the older save is sent again", () => [TypeTold("A", "n0", false, 1, 0), Fault("disk", true, 6, 0), Respond(0, "deliver", 0, 0), Advance(500), Type("A", "n0", false, 0, 0)]],
    ["nothing is sent again", () => [Advance(500), Fault("disk", true, 0, 0), TypeTold("A", "n0", false, 10, 0), Respond(11, "deliver", 0, 0), Type("A", "n0", false, 0, 0), GoOnline("A", 1, 121921)]],
    ["the newer version is another device's", () => [Fault("disk", true, 0, 0), TypeTold("A", "n0", false, 10, 0), Advance(500), Respond(0, "deliver", 1, 0), Remote("n0")]],
    ["the older version is another device's", () => [TypeTold("B", "n0", false, 1, 0), Fault("disk", false, 5, 58869), Advance(500), Remote("n0"), Fault("disk", true, 0, 0), Respond(0, "deliver", 0, 0), TypeTold("B", "n0", false, 0, 0), Drain("A", 9, 0)]],
  ];
  for (const [how, history] of staleHistories) {
    itFailsBecause(/not to contain 'but the server has'/)(`KNOWN #3706: text saved on a full disk stays on later pages after a newer version (${how})`, async () => {
      expect((await runFaulted(history(), true)).join("; ")).not.toContain("but the server has");
    });
  }
});
