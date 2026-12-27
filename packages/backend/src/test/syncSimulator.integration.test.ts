// Several devices (three) edit the same workspace offline and online; nothing may be lost
// and all must end up equal to the server.
//
// LAYER. The devices speak the sync HTTP protocol exactly as the web client
// does (helpers/syncSim/client.ts lists which frontend module each rule is
// copied from) against the REAL assembled app (`app` from index.ts) on the
// test database. The real client code (syncEngine, localDbWorker) is NOT run
// here: it needs the SQLite worker, IndexedDB/OPFS, navigator.locks and the
// app store, so wiring it in-process would need seams across both files.
//
// REPLAY. Failures print the seed and the shrunk operation list in plain words:
//   SYNC_SIM_SEED=<seed> SYNC_SIM_RUNS=<n> npx vitest run src/test/syncSimulator.integration.test.ts
//   SYNC_SIM_PATH=<path printed with the failure> to jump to the shrunk case.
//   SYNC_SIM_REPLAY='[{"kind":"edit",…}]' replays an exact op list (JSON as printed).
// SWARM. Each random run has only some operations on. A table of the operations and states the rounds reached is
// printed; with one fixed list added (COVERAGE_OPS), one never reached fails from 100 rounds (helpers/syncSim/coverage.ts).
// Defaults: the run's fresh seed (PROPS_SEED, scripts/lib/testSeed.mjs; printed at the start and with a failure), 200 runs
// (measured on PGlite, other seeds: 99 runs in 8 minutes, 136 in 30, 160 in 60; a run costs more as the test database fills);
// fewer than that before the 60-minute limit fails (helpers/syncSim/assertAllRuns.ts). The limit was 8 minutes for 80 runs.
// A sequence that failed once is kept as a fixed case in helpers/syncSim/regressions.ts.
//
// TASKS, REVIEW, SAVED VIEWS. Devices also tick checkbox lines of a body, add / tick / date tasks that belong to no note, make notes
// review cards and grade / undo / put off a card (two devices may show the same card), and create / change / delete saved views
// of a tag or a note. invariants.ts judges them on the requests the server accepted, in the order it handled them. Two review
// rules are checked on every random run and in two named cases of regressions.ts: one showing of a card counts one review
// (`strictGradeOnce`) and an undo right after another device's undo steps back nothing (`strictUndo`).
//
// SAFETY: only runs against a *_test database; skips otherwise. Each run gets a
// workspace of its own.
import { describe, it, expect, vi } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import fc from "fast-check";
import { assertAllRuns } from "./helpers/syncSim/assertAllRuns.js";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { createTally, seedFrom, swarmArbitrary } from "./helpers/propsConfig.js";
import { countSimRun, COVERAGE_OPS, SIM_STATES } from "./helpers/syncSim/coverage.js";
import { nativeOwnerActor } from "./helpers/persistActor.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { SimServer } from "./helpers/syncSim/server.js";
import { World, SIM_KINDS, SIM_SWARM, opArbitraryOf, runOp, splitBody as splitLines, type Op } from "./helpers/syncSim/ops.js";
import { plain, failureContext, resetReviewData } from "./helpers/syncSim/harness.js";
import { checkInvariants, conflictText, serverNotes, type Checks } from "./helpers/syncSim/invariants.js";
import { REGRESSIONS } from "./helpers/syncSim/regressions.js";
import { ensureConfigNode } from "./helpers/siteConfigFixture.js";
import type { Fate } from "./helpers/syncSim/server.js";
import { typeInto, pullUntil, countOf, type CaretAt } from "./helpers/syncSim/typing.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
const { app } = await import("../app.js");

// One workspace for the whole file: index.ts caches the native-origin actor for a
// minute, so it cannot follow a workspace per run. Runs stay apart by using their
// own notes and tags and a sync cursor that starts after everything before them.
let spaceId = "";
async function workspaceOnce(): Promise<void> {
  if (WS) return;
  WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Sync simulator', $1) RETURNING id::text`, [`sim-${randomUUID()}`])).rows[0]!.id;
  await nativeOwnerActor(WS);
  await ensureConfigNode(WS); // made lazily otherwise, inside the first write
  spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
}

async function freshWorld(): Promise<World> {
  await workspaceOnce();
  await resetReviewData(WS);
  const server = new SimServer(app);
  const tagIds: string[] = [];
  for (const name of ["sim-a", "sim-b"]) {
    const made = await server.call("POST", "/api/tags", { name: `${name}-${randomUUID().slice(0, 8)}`, id: randomUUID() });
    expect(made.status).toBe(201);
    tagIds.push((made.body as { id: string }).id);
  }
  const cursor = (await q<{ id: string }>(`SELECT COALESCE(MAX(id), 0)::text AS id FROM domain_events WHERE workspace_id = $1`, [WS])).rows[0]!.id;
  return new World(server, spaceId, tagIds, cursor);
}

async function play(ops: Op[], checks: Checks = {}): Promise<World> {
  const world = await freshWorld();
  // Every device starts from the same small tree (two top-level notes, one child), so the
  // generated operations have something shared to collide on.
  for (const parent of [null, null, 0] as const) await runOp(world, { kind: "create", client: 0, parent, fate: "deliver" });
  for (const other of world.clients.slice(1)) await other.comeOnline([]);
  try {
    for (const op of ops) await runOp(world, op);
    await world.settle();
    await awaitAllDispatchers();
    await checkInvariants(world, WS, checks);
    return world;
  } catch (error) {
    if (error instanceof Error) error.message += await failureContext(world, WS);
    throw error;
  }
}

describe.skipIf(!isTestDatabase())("multi-device sync simulator (DB)", () => {
  const seed = seedFrom("SYNC_SIM_SEED");
  const numRuns = Number(process.env.SYNC_SIM_RUNS ?? 200);
  console.log(`[sync-sim] seed=${seed} runs=${numRuns} (replay: SYNC_SIM_SEED=${seed})`);

  it(`keeps every saved line and converges (seed ${seed}, ${numRuns} runs)`, async () => {
    if (process.env.SYNC_SIM_REPLAY) {
      const ops = JSON.parse(process.env.SYNC_SIM_REPLAY) as Op[];
      console.log(plain(ops));
      await play(ops);
      return;
    }
    const tally = createTally("sync-sim");
    // Each run has some of the operations (swarm, scripts/lib/swarm.mjs): which ones comes from the seed, like the operations.
    const swarmed = swarmArbitrary(fc, SIM_KINDS, SIM_SWARM).chain((on) => fc.array(opArbitraryOf(on), { minLength: 6, maxLength: 36, size: "max" }));
    try {
      await assertAllRuns(
        "sync-sim",
        fc.asyncProperty(swarmed, async (ops) => { await countSimRun(tally, await play(ops, { strictRetry: true, strictOccurrences: true, strictGradeOnce: true, strictUndo: true }), WS, ops); }),
        { seed, numRuns, path: process.env.SYNC_SIM_PATH, endOnFailure: false, interruptAfterTimeLimit: 60 * 60_000 },
      );
    } catch (error) {
      const failure = error as Error & { counterexample?: [Op[]] };
      console.error(`\n[sync-sim] FAILED. Replay: SYNC_SIM_SEED=${seed} SYNC_SIM_RUNS=${numRuns} (add SYNC_SIM_PATH from the report below)`);
      const ops = failure.counterexample?.[0];
      if (ops) console.error(`[sync-sim] shrunk operations:\n${plain(ops)}\n[sync-sim] as JSON for SYNC_SIM_REPLAY:\n${JSON.stringify(ops)}`);
      throw error;
    }
    // A shrunk case alone (SYNC_SIM_PATH) or a few rounds cannot reach everything.
    console.log(tally.table(SIM_STATES)); // what the random rounds alone reached
    await countSimRun(tally, await play(COVERAGE_OPS), WS, COVERAGE_OPS);
    if (numRuns >= 100 && !process.env.SYNC_SIM_PATH) tally.assertTouched(SIM_STATES, `SYNC_SIM_SEED=${seed} SYNC_SIM_RUNS=${numRuns}`);
  }, 75 * 60_000);

  // Two lines typed at one point both stay, once, in the order their saves arrived: the server merges them once and every device takes its answer
  // (services/noteMerge savedByParagraphs).
  it("two lines typed at the same point both stay, in the order the devices reconnected", async () => {
    const bodyWhen = async (first: 0 | 1): Promise<string[]> => {
      const world = await play([
        { kind: "offline", client: 0 }, { kind: "offline", client: 1 },
        { kind: "edit", client: 0, note: 1, how: "insert", at: 0, fate: "deliver" },
        { kind: "edit", client: 1, note: 1, how: "insert", at: 0, fate: "deliver" },
        { kind: "online", client: first, fates: [] }, { kind: "online", client: first === 0 ? 1 : 0, fates: [] },
      ]);
      const id = [...world.ordinal].find(([, n]) => n === 2)![0]; // the second note created: "visible note #1"
      return splitLines((await serverNotes(WS, [id])).get(id)!.markdown);
    };
    const [aFirst, bFirst] = [await bodyWhen(0), await bodyWhen(1)];
    expect(aFirst.map((l) => l[0])).toEqual(["A", "B", "A"]);
    expect(bFirst).toEqual([aFirst[1], aFirst[0], aFirst[2]]);
  }, 180_000); // after the random run the database is large and each step is slower

  // TWO PEOPLE TYPING INTO ONE NOTE (owner's tablet and laptop, 2026-11-17). Typing is a whole-draft save with the base it grew from;
  // "at the same time" is two saves that grew from the same base. What the owner saw by hand, pinned here:
  // whatever is typed stays, once, whole, and every device ends on what the server holds. A line two devices typed in is one's or the other's since the
  // merge by paragraphs (accepted by the owner on #3211): the later save's stays, and the other text is in the conflict the person is asked about.
  describe("two devices typing into one note", () => {
    const BASE = "第一行 alpha\n第二行 beta\n第三行 gamma";

    /** A note both devices hold, then `scene`, then everything delivered: returns the final text per place. */
    async function twoDevices(scene: (w: World, id: string) => Promise<void>): Promise<{ w: World; id: string; server: string; shown: string[] }> {
      const w = await freshWorld();
      const id = randomUUID();
      await w.clients[0]!.create(id, "同時打字", BASE, null, "deliver");
      for (const other of w.clients.slice(1)) await other.comeOnline([]);
      await scene(w, id);
      await w.settle();
      await awaitAllDispatchers();
      const server = (await serverNotes(WS, [id])).get(id)!.markdown;
      return { w, id, server, shown: w.clients.map((c) => c.view().get(id)!.markdown) };
    }
    /** Whether the person is asked about a text that holds `typed`. */
    const askedAbout = async (id: string, typed: string) => (await conflictText(WS, id)).some((line) => line.includes(typed));
    const agree = (r: { server: string; shown: string[] }) => { for (const text of r.shown) expect(text).toBe(r.server); };

    // A1
    it("typing on different lines: both texts stay once, and both devices show the same note", async () => {
      for (const firstDevice of [0, 1] as const) {
        const r = await twoDevices(async (w, id) => {
          const [a, b] = [w.clients[firstDevice]!, w.clients[1 - firstDevice]!];
          await typeInto(a, id, { line: 0, at: "end" }, " 【平板的字】");
          await typeInto(b, id, { line: 2, at: "end" }, " 【電腦的字】"); // grew from the same base: it knows nothing of the first
        });
        expect(countOf(r.server, "【平板的字】")).toBe(1);
        expect(countOf(r.server, "【電腦的字】")).toBe(1);
        agree(r);
      }
    }, 60_000);

    // A2
    it("typing at the end of the SAME line: the later save's line stays whole, and the person is asked about the other", async () => {
      const typed = ["【平板：一二三四五】", "【電腦：甲乙丙丁戊】"] as const;
      for (const firstDevice of [0, 1] as const) {
        const r = await twoDevices(async (w, id) => {
          for (const k of [firstDevice, 1 - firstDevice]) await typeInto(w.clients[k]!, id, { line: 1, at: "end" }, typed[k]!);
        });
        expect(splitLines(r.server)[1]).toBe(`第二行 beta${typed[1 - firstDevice]}`);
        expect(countOf(r.server, typed[firstDevice])).toBe(0);
        expect(await askedAbout(r.id, typed[firstDevice])).toBe(true);
        agree(r);
      }
    }, 60_000);

    // A3
    it("one device offline typing, the other changing the same line and another line: after reconnecting the other line is there, and the same line asks", async () => {
      const r = await twoDevices(async (w, id) => {
        const [tablet, laptop] = [w.clients[0]!, w.clients[1]!];
        tablet.goOffline();
        await typeInto(tablet, id, { line: 1, at: "end" }, "【離線打的】");
        await typeInto(laptop, id, { line: 1, at: "end" }, "【電腦同一行】");
        await typeInto(laptop, id, { line: 2, at: "end" }, "【電腦另一行】");
        await tablet.comeOnline([]);
      });
      for (const part of ["【離線打的】", "【電腦另一行】"]) expect(countOf(r.server, part)).toBe(1);
      expect(countOf(r.server, "【電腦同一行】")).toBe(0);
      expect(await askedAbout(r.id, "【電腦同一行】")).toBe(true);
      agree(r);
    }, 60_000);

    // A4: "eventually", not a number of seconds. A pull stands in for the push or the poll; the device must not need a reopen.
    it("what one device types shows up on the other that has the note open, without reopening it", async () => {
      const r = await twoDevices(async (w, id) => {
        await typeInto(w.clients[0]!, id, { line: 0, at: "end" }, "【別台打的】");
        expect(await pullUntil(w.clients[1]!, () => w.clients[1]!.textOf(id).draft.includes("【別台打的】"))).toBe(true);
      });
      expect(countOf(r.server, "【別台打的】")).toBe(1);
      agree(r);
    }, 60_000);

    // The editor shows the merged text a save answers with (draftActions flushOne): what it types next grows from that.
    it("after a save the server merged, the device shows the merged text and builds its next save on it", async () => {
      await twoDevices(async (w, id) => {
        await typeInto(w.clients[0]!, id, { line: 0, at: "end" }, "【平板的字】");
        await typeInto(w.clients[1]!, id, { line: 2, at: "end" }, "【電腦的字】"); // from the old base: merged
        const merged = (await serverNotes(WS, [id])).get(id)!.markdown;
        expect(w.clients[1]!.textOf(id)).toMatchObject({ draft: merged, base: merged });
      });
    }, 60_000);

    // The same three situations with the devices, lines, order, offline stretches and lost replies drawn at random.
    type Burst = { client: 0 | 1; line: number; at: CaretAt["at"]; fate: Fate; goOffline: boolean; comeOnline: boolean };
    const burst: fc.Arbitrary<Burst> = fc.record({
      client: fc.constantFrom<0 | 1>(0, 1), line: fc.nat(3), at: fc.constantFrom<CaretAt["at"]>("end", "end", "middle", "newLine"),
      fate: fc.constantFrom<Fate>("deliver", "deliver", "deliver", "lose_response", "lose_request", "delay"),
      goOffline: fc.boolean(), comeOnline: fc.boolean(),
    });
    /** Plays `bursts` (each: maybe go offline / come back, then type a numbered token) and checks every token is there once, or asked about. */
    async function playBursts(bursts: Burst[]): Promise<void> {
      const tokens: string[] = [];
      const r = await twoDevices(async (w, id) => {
        for (const [i, b] of bursts.entries()) {
          const c = w.clients[b.client]!;
          if (b.goOffline) c.goOffline();
          else if (b.comeOnline) await c.comeOnline([]);
          const token = `【${c.name}${i}字詞${i}】`;
          tokens.push(token);
          await typeInto(c, id, { line: b.line, at: b.at }, token, b.fate);
        }
      });
      for (const token of tokens) {
        const times = countOf(r.server, token), said = `${token} in ${JSON.stringify(r.server)}`;
        expect(times, said).toBeLessThanOrEqual(1);
        if (!times) expect(await askedAbout(r.id, token), `${said}: not there, and not asked about`).toBe(true);
      }
      for (const base of splitLines(BASE)) expect(r.server).toContain(base.slice(0, 3)); // what was already there is still there
      agree(r);
    }
    const typing = (client: 0 | 1, line: number, at: CaretAt["at"], more: Partial<Burst> = {}): Burst =>
      ({ client, line, at, fate: "deliver", goOffline: false, comeOnline: false, ...more });

    // Shrunk from a random run: B saves once more while offline, A keeps typing online; B's queued save must not wipe A's text.
    it("a save queued offline on one device keeps everything the other device typed online meanwhile", async () => {
      await playBursts([
        typing(0, 0, "newLine"), typing(0, 0, "end"), typing(0, 0, "end"),
        typing(1, 0, "end", { comeOnline: true }), typing(1, 0, "end", { goOffline: true }),
        typing(0, 0, "end"), typing(0, 0, "end"), typing(0, 0, "end"), typing(0, 1, "end"), typing(0, 0, "end"), typing(0, 0, "newLine"),
      ]);
    }, 60_000);
    // The same, with the offline device's queued save also typing on the line the online device appended to.
    it("a save queued offline that types on a line the other device also typed on: nothing typed is lost unasked", async () => {
      await playBursts([
        typing(0, 1, "newLine"), typing(0, 0, "end"), typing(0, 2, "newLine"),
        typing(1, 0, "end", { comeOnline: true }), typing(1, 2, "end", { goOffline: true }),
        typing(0, 0, "end"), typing(0, 2, "end"), typing(0, 0, "end"), typing(0, 0, "end"), typing(0, 0, "end"), typing(0, 1, "newLine"),
      ]);
    }, 60_000);

    it("property: any interleaving of two devices typing (offline stretches, lost replies) ends equal everywhere with every typed text once and whole, or asked about", async () => {
      const runs = Number(process.env.SYNC_SIM_TYPING_RUNS ?? 25);
      // The run's seed (scripts/lib/testSeed.mjs); a failure prints it, and SYNC_SIM_SEED replays it.
      const seed = seedFrom("SYNC_SIM_SEED");
      try {
        await fc.assert(fc.asyncProperty(fc.array(burst, { minLength: 2, maxLength: 12 }), playBursts), { seed, numRuns: runs, path: process.env.SYNC_SIM_PATH, endOnFailure: false });
      } catch (error) {
        // The shrunk case alone: fast-check's report names its path.
        const path = /path: "([^"]+)"/.exec(error instanceof Error ? error.message : "")?.[1];
        console.error(`\n[sync-sim typing] FAILED. Replay: SYNC_SIM_SEED=${seed} SYNC_SIM_TYPING_RUNS=${runs}${path ? ` (shrunk case only: add SYNC_SIM_PATH=${path})` : ""}`);
        throw error;
      }
    }, 20 * 60_000);
  });

  describe("fixed regression cases (shrunk sequences from earlier failures)", () => {
    for (const [name, c] of Object.entries(REGRESSIONS)) {
      (c.knownFailure && !process.env.SYNC_SIM_REPRO ? itFailsBecause(/sync invariants broken:/) : it)(name, async () => { await play(c.ops, { strictRetry: c.strictRetry, strictOccurrences: c.strictOccurrences, strictUndo: c.strictUndo, strictGradeOnce: c.strictGradeOnce }); }, 60_000);
    }
  });
});
