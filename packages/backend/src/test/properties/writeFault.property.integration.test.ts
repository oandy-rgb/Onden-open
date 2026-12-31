// A database that fails in the middle of a write: every write route of the assembled app, a random route order, a random
// writing statement of the request and a random failure there (disk full, statement timeout, the connection cut, the
// answer to a statement lost — helpers/statementFaults.ts). The routes and requests are the write sweep's
// (helpers/sweepWriteBodies.ts). Each route is sent once clean on objects of its own (what a whole write changes, and how
// many writing statements it has), then on fresh objects with the fault:
//
//   all or nothing  an answer that is not 2xx left either nothing changed and the key unspent, or the whole write with its
//                   key spent. Never some of it;
//   it is said      a failed request answers with an error (or did the whole write), and never repeats the database's text;
//   retry           sending it again with the same key ends with exactly one whole write.
//
// Replay (the failure prints it): PROPS_SEED=<seed> WRITE_FAULT_ROUTE="POST /api/nodes" npx vitest run src/test/properties/writeFault.property.integration.test.ts
// The routes fit a time budget on each run (the order is the seed's, so every route is met over runs); PROPS_RUNS above
// its default (test:props:long) sends every route.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { APP_CSP_REPORT_PATH } from "@onden/markdown/contract";
import { dbDriver, q } from "../../db.js";
import { committedIdempotencyKey } from "../../spine/idempotency.js";
import { resolvePeerCredential } from "../../services/peerAdmission.js";
import { drainOutbox } from "../../services/outbox.js";
import { workspaceSwitch } from "../helpers/workspaceSwitch.js";
import { mountedRoutes, type MountedRoute } from "../helpers/appRoutes.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { diffSnapshots } from "../helpers/workspaceSnapshot.js";
import { sweepSender, type Sent } from "../helpers/sweepSend.js";
import { SWEEP_SECRET_KEY, buildSweepObjects, fieldsUsed, type SweepSide } from "../helpers/sweepWriteWorld.js";
import { startFakeMessagesService } from "../helpers/fakeMessagesService.js";
import { WRITE_CONTENT, NO_POSITIVE, type SweepRequest } from "../helpers/sweepWriteBodies.js";
import { FAULT_MESSAGE, installStatementFaults, underFault, type FaultKind } from "../helpers/statementFaults.js";
import { INCLUDE_KNOWN, PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { makeRng } from "../helpers/distSim/rng.js";
import { log } from "../../logger.js";

registerShippedModules();

const session = vi.hoisted(() => ({ externalId: null as string | null }));
vi.mock("../../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (session.externalId ? { user: { id: session.externalId, name: "Fault", email: `${session.externalId}@fault.test` } } : null)) },
    $context: Promise.resolve({ runMigrations: async () => {}, internalAdapter: { findAccounts: async () => [] } }),
  },
}));
vi.mock("../../db.js", async (original) => {
  const { workspaceSwitch } = await import("../helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});
vi.mock("../../services/workspaceId.js", async (original) => {
  const { workspaceSwitch } = await import("../helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../../services/workspaceId.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});

await installStatementFaults();
const { app } = await import("../../app.js");
const enabled = isTestDatabase();
const { sideOf, send, settled, settledSnapshot } = sweepSender(app, session, `f${Date.now()}`);

const ONLY = process.env.WRITE_FAULT_ROUTE;
/** A long run (PROPS_RUNS raised) sends every route; otherwise the routes that fit in this many milliseconds. */
const EVERY_ROUTE = !!process.env.PROPS_RUNS && PROPS_RUNS > 100;
const BUDGET_MS = 18_000;
const KINDS: FaultKind[] = ["disk_full", "timeout", "lost_reply", ...(dbDriver === "pglite" ? [] : ["cut" as const])];

const keyOf = (r: MountedRoute) => `${r.method} ${r.path}`;
const ok = (s: Sent) => s.status >= 200 && s.status < 300;
const asList = <T,>(x: T | T[]): T[] => (Array.isArray(x) ? x : [x]);
/** Routes that write outside `mutate`, so their key is spent by the boundary after the write (app.ts), not inside it: a
 *  failure between the two leaves the whole write and a free key, and a retry runs it again. None of them is a person's
 *  words: an upload is then a file nothing points at, a registration or sign-in request one more that expires unused,
 *  a pairing request takes the place of the one before it (services/peerAdmission.ts requestPairing),
 *  pairing, removing a device, stopping and cancelling are already done. */
const SPENDS_KEY_AFTERWARDS = [
  "/api/media", "/api/peer/pair/request", "/api/peer/pair/collect", "/api/peer/pair/:requestId/confirm", "/api/peer/devices/:id", "/api/snapshot/history/stop",
  "/api/oauth/register", "/api/oauth/device_authorization", "/api/oauth/requests/read", "/api/oauth/requests/answer", "/api/agent-sessions/:id/cancel",
];
/** Answers that say the one thing the request used can be used once: a proof of who is asking is spent by the attempt
 *  whatever became of it; a program's connection request, once answered, is gone and the program starts again. */
const USED_ONCE = ['"fresh_proof_used"', '"connect_request_gone"', '"peer_request_unknown"', '"join_history_not_arriving"'];
/** Their objects (a note a device sent that the server could not take) have fixed ids, so only one workspace of a run can
 *  hold them, and this test needs two. */
const ONE_WORKSPACE_ONLY = (route: string) => route.includes("/api/history/rescues/");
const RESTORE_APPLY = "/api/backup/restore/:id/apply";
/** #3688: routes that commit in several transactions and their key with an early one. */
const SPENDS_KEY_EARLY = ["/api/import/obsidian"];
const FOLDER_IMPORT = "/api/import/obsidian";
const TAG_MERGE = "/api/tags/:sourceId/merge";
const hashOf = (text: string) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5);

/** Rows added, removed and rewritten, table by table (a row rewritten is one line gone and one come). */
type Shape = Map<string, { added: number; removed: number; rewritten: number }>;
function shapeOf(before: Map<string, string>, after: Map<string, string>): Shape {
  const shape: Shape = new Map();
  for (const table of written(before, after)) {
    const left = new Map<string, number>();
    for (const row of rowsOf(before, table)) left.set(row, (left.get(row) ?? 0) + 1);
    let come = 0;
    for (const row of rowsOf(after, table)) {
      const n = left.get(row) ?? 0;
      if (n) left.set(row, n - 1);
      else come++;
    }
    const gone = [...left.values()].reduce((a, b) => a + b, 0);
    const rewritten = Math.min(come, gone);
    shape.set(table, { added: come - rewritten, removed: gone - rewritten, rewritten });
  }
  return shape;
}
/** Tables whose row counts depend on more than the request: named one by one, with why. Only that they changed is compared. */
const COUNTS_VARY: Record<string, string> = {
  sync_stamps: "a row left unstamped (built with plain SQL, or by an earlier route) is stamped by the next write that comes by",
  dispatcher_pending: "the mark of background work still to do: a failure after the write leaves it for the next pass",
  outbox: "an effect still pending under the same dedup key takes the new one in, so the rows a write adds depend on what earlier routes left queued",
};
const sayRows = (s: Shape, table: string) => { const n = s.get(table); return n ? `+${n.added} -${n.removed} ~${n.rewritten}` : "unchanged"; };
/** Where `got` is not the whole write `whole`: nothing when every table has the same rows added, removed and rewritten. */
function unlike(whole: Shape, got: Shape): string[] {
  return [...new Set([...whole.keys(), ...got.keys()])]
    .filter((table) => table !== "idempotency_keys" && (COUNTS_VARY[table] ? whole.has(table) && !got.has(table) : sayRows(whole, table) !== sayRows(got, table)))
    .map((table) => `${table} (${sayRows(got, table)}, a whole write ${sayRows(whole, table)})`);
}

/** Rows that are no part of any request's write, table by table: the audit of an agent's tool call, written apart from the
 *  call on purpose and best effort (services/agentTools/registry.ts), and what the background derives from whatever text
 *  is still waiting, this request's or an earlier one's: suggested links and vectors (every vector row, a JSON object). */
const NOT_THE_WRITE: Record<string, string[]> = {
  domain_events: ['"AGENT_TOOL_FAILED"', '"AGENT_TOOL_CALLED"'], node_edges: ['"edge_type":"suggested_link"'], node_embeddings: ["{"],
};
const rowsOf = (snap: Map<string, string>, table: string) =>
  (snap.get(table) ?? "").split("\n").filter((row) => row && !NOT_THE_WRITE[table]?.some((mark) => row.includes(mark)));
/** The tables a request changed. */
function written(before: Map<string, string>, after: Map<string, string>): string[] {
  return diffSnapshots(before, after).filter((table) => rowsOf(before, table).join("\n") !== rowsOf(after, table).join("\n"));
}

/** What one route did wrong under its fault; null when it has nothing to fault (it wrote nothing by itself). */
async function faultFailures(r: MountedRoute, clean: SweepSide, side: SweepSide): Promise<{ failures: string[]; fired: boolean } | null> {
  const content = WRITE_CONTENT[keyOf(r)]!;
  const rng = makeRng((PROPS_SEED ^ hashOf(keyOf(r))) >>> 0);
  // a route with several requests draws the same one both times; the clean run has a workspace of its own, so what it
  // made (a tag by name, a path) is not already there when the faulted one runs
  const pick = rng.int(1 << 30);
  const sample = await buildOne(clean, pick);
  if (await isDevice(clean, sample)) return null;
  const cleanStart = await settledSnapshot(clean.ws);
  const cleanKey = randomUUID();
  const reference = await faulted(clean, 0, "disk_full", sample, cleanKey);
  // a request with nobody signed in (a program registering itself, a device collecting its credential) never spends a key
  const keyed = (await committedIdempotencyKey(clean.ws, cleanKey)) !== null;
  // spending the key is the boundary's best effort for a request that claimed none itself (app.ts), so it is no part of the
  // write an answer promises; a route that writes nothing else has nothing to fault
  const cleanEnd = await settledSnapshot(clean.ws);
  const whole = shapeOf(cleanStart, cleanEnd);
  whole.delete("idempotency_keys");
  if (!ok(reference.value) || !reference.writes || !whole.size) return null;
  if (keyed) {
    const again = await writtenAgain(clean, sample, cleanKey, cleanEnd);
    if (again.length) return { failures: [`${keyOf(r)} [no fault] sent again with the key of a write that succeeded, wrote again: ${again.join(", ")}\n  replay: ${replay()}`], fired: false };
  }

  const req = await buildOne(side, pick);
  // every third time the last writing statement, mostly the COMMIT: where a full disk shows, and where a failure has the
  // most behind it
  const at = rng.chance(0.35) ? reference.writes : 1 + rng.int(reference.writes);
  const kind = KINDS[rng.int(KINDS.length)]!;
  // #3680: the record of a restore job is written, its answer lost: the job stays "running" with nothing running it (its own
  // case below; PROPS_INCLUDE_KNOWN=1 sends it here too)
  if (!INCLUDE_KNOWN && r.path === RESTORE_APPLY && kind === "lost_reply" && at === 1) return { failures: [], fired: false };
  const key = randomUUID();
  const before = await settledSnapshot(side.ws);
  const warnings = vi.spyOn(log, "warn");
  const run = await faulted(side, at, kind, req, key);
  // a module's hook records its follow-up work (the site's rebuild) in a savepoint of its own; when that write fails and
  // nothing is taken off the site, the person's change commits without it (a takedown fails whole: its own case below)
  const hookLost = warnings.mock.calls.some(([where]) => where === "nodeHooks");
  warnings.mockRestore();
  if (!run.fired) return { failures: [], fired: false };
  const first = run.value;
  let after = await settledSnapshot(side.ws);
  const spent = await committedIdempotencyKey(side.ws, key);
  // a request whose answer was lost after its COMMIT never kicked the effects it queued: the outbox reconciler's next pass
  // is part of that write
  if (spent && unlike(whole, shapeOf(before, after)).length) {
    await drainOutbox({ workspaceId: side.ws, limit: 1000 });
    after = await settledSnapshot(side.ws);
  }
  const changed = written(before, after);
  const failures: string[] = [];
  const say = (what: string) => failures.push(`${keyOf(r)} [${kind} at write ${at}/${reference.writes}: ${run.fired}] ${what}\n  answered ${first.status} ${first.text.slice(0, 200)}\n  replay: ${replay()}`);
  const short = unlike(whole, shapeOf(before, after));
  // #3688: a later failure spends the key on part of the write (its own case below; PROPS_INCLUDE_KNOWN=1 reports it here)
  const knownPart = !INCLUDE_KNOWN && SPENDS_KEY_EARLY.includes(r.path) && spent !== null;
  if (first.text.includes(FAULT_MESSAGE)) say("the answer repeats the database's own words");
  if (ok(first)) {
    const onlyHookWork = hookLost && short.every((line) => line.startsWith("outbox "));
    if (short.length && !onlyHookWork) say(`answered success, but the write is not the whole one: ${short.join("; ")}`);
    if (spent) await sentAgain(key);
    return { failures, fired: true };
  }
  const wholeUnkeyed = !short.length && (!keyed || SPENDS_KEY_AFTERWARDS.includes(r.path));
  if (changed.length && !spent && !wholeUnkeyed) say(`failed and left part of the write behind, its key unspent: ${changed.join(", ")}`);
  if (knownPart && short.length) return { failures, fired: true };
  if (spent && short.length) say(`spent its key on part of the write: ${short.join("; ")}`);
  const retry = await send(side, r.method, r.path, req, key);
  if (!ok(retry) && !USED_ONCE.some((code) => retry.text.includes(code))) say(`the retry with the same key answered ${retry.status} ${retry.text.slice(0, 160)}`);
  // a whole write whose key was left free runs again by design: nothing to hold the second one to
  if (ok(retry) && !(wholeUnkeyed && changed.length)) {
    const now = unlike(whole, shapeOf(before, await settledSnapshot(side.ws)));
    if (now.length) say(`after the retry the write is not the whole one: ${now.join("; ")}`);
    if (await committedIdempotencyKey(side.ws, key)) await sentAgain(key);
  }
  return { failures, fired: true };

  /** A write that succeeded, sent once more with its key: nothing more may be written. */
  async function sentAgain(key: string): Promise<void> {
    const again = await writtenAgain(side, req, key, await settledSnapshot(side.ws));
    if (again.length) say(`sent again with the key of a write that succeeded, wrote again: ${again.join(", ")}`);
  }

  async function writtenAgain(who: SweepSide, request: SweepRequest, key: string, done: Map<string, string>): Promise<string[]> {
    await send(who, r.method, r.path, request, key);
    return diffSnapshots(done, await settledSnapshot(who.ws));
  }

  function replay(): string {
    const db = dbDriver === "pglite" ? "ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test" : "DATABASE_URL=<a real Postgres …_test>";
    return `${db} PROPS_SEED=${PROPS_SEED} WRITE_FAULT_ROUTE="${keyOf(r)}" npx vitest run src/test/properties/writeFault.property.integration.test.ts`;
  }

  /** The request, its `at`-th writing statement failing (0: none, only counted). */
  async function faulted(side: SweepSide, at: number, kind: FaultKind, req: SweepRequest, key: string) {
    let counted = { writes: 0, fired: null as string | null };
    const value = await send(side, r.method, r.path, req, key, async (answer) => {
      const run = await underFault(at, kind, answer);
      counted = run;
      return run.value;
    });
    return { value, writes: counted.writes, fired: counted.fired };
  }

  async function buildOne(side: SweepSide, n: number): Promise<SweepRequest> {
    const own = await buildSweepObjects(side, "F", fieldsUsed(content));
    const requests = asList(content(own, own));
    return settled(side, r.method, r.path, requests[n % requests.length]!);
  }
}

async function isDevice(side: SweepSide, req: SweepRequest): Promise<boolean> {
  workspaceSwitch.ws = side.ws;
  const bearer = /^Bearer (.+)$/.exec(req.headers?.authorization ?? "")?.[1];
  return bearer !== undefined && (await resolvePeerCredential(bearer)) !== null;
}

describe.skipIf(!enabled)("a database failure in the middle of a write (real app, DB)", { timeout: 1_800_000 }, () => {
  let side: SweepSide;
  let clean: SweepSide;
  let routes: MountedRoute[] = [];
  let aiService: Awaited<ReturnType<typeof startFakeMessagesService>> | undefined;

  beforeAll(async () => {
    process.env.ONDEN_SECRET_KEY = SWEEP_SECRET_KEY;
    aiService = await startFakeMessagesService();
    process.env.ONDEN_AI_BASE_URL_OVERRIDE = aiService.url;
    [clean, side] = [await sideOf("wfClean"), await sideOf("wf")];
    routes = mountedRoutes(app, (m) => ["POST", "PUT", "PATCH", "DELETE"].includes(m)).filter((r) =>
      !r.path.startsWith("/api/auth") && r.path !== APP_CSP_REPORT_PATH && WRITE_CONTENT[keyOf(r)]
      && !NO_POSITIVE.some((e) => e.route === keyOf(r)) && !keyOf(r).includes("owner-transfer") && !ONE_WORKSPACE_ONLY(r.path));
  }, 120_000);

  afterAll(async () => {
    workspaceSwitch.ws = "";
    delete process.env.ONDEN_SECRET_KEY; delete process.env.ONDEN_AI_BASE_URL_OVERRIDE;
    await aiService?.close();
  });

  it("every write leaves all of itself or none of it, says so, and a retry completes it once", async () => {
    const rng = makeRng(PROPS_SEED);
    const order = routes.map((r) => ({ r, at: rng.next() })).sort((a, b) => a.at - b.at).map((x) => x.r).filter((r) => !ONLY || keyOf(r) === ONLY);
    const failures: string[] = [];
    let faulted = 0;
    const end = Date.now() + BUDGET_MS;
    for (const r of order) {
      // past the budget, but not before enough faults have landed to mean something (a slow machine)
      if (!ONLY && !EVERY_ROUTE && Date.now() > end && faulted > 5) break;
      try {
        const result = await faultFailures(r, clean, side);
        if (result?.fired) faulted++;
        failures.push(...result?.failures ?? []);
      } catch (error) {
        failures.push(`${keyOf(r)} threw: ${(error as Error).stack?.slice(0, 600)}\n  replay: PROPS_SEED=${PROPS_SEED} WRITE_FAULT_ROUTE="${keyOf(r)}"`);
      }
    }
    console.log(`[write-fault] ${faulted} routes took a fault`);
    // a run in which no fault lands proves nothing (a filter that stopped matching)
    if (!ONLY) expect(faulted).toBeGreaterThan(EVERY_ROUTE ? 80 : 5);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  itFailsBecause(/expected 'running' not to be 'running'/)("KNOWN #3680: the answer to recording a restore job is lost: the job is not left running with nothing running it", async () => {
    const route = routes.find((r) => r.path === RESTORE_APPLY)!;
    const content = WRITE_CONTENT[keyOf(route)]!;
    const own = await buildSweepObjects(side, "K", fieldsUsed(content));
    const request = asList(content(own, own))[0]!;
    const run = await underFault(1, "lost_reply", () => send(side, route.method, route.path, request, randomUUID()));
    expect(run.fired).toContain("INSERT INTO backup_restore_jobs");
    const job = (await q<{ status: string }>(`SELECT status FROM backup_restore_jobs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1`, [side.ws])).rows[0]!;
    expect(job.status).not.toBe("running");
  });

  itFailsBecause(/expected true to be false/)("KNOWN #3688: a folder import that fails part way does not keep its key", async () => {
    const route = routes.find((r) => r.path === FOLDER_IMPORT)!;
    const content = WRITE_CONTENT[keyOf(route)]!;
    const requestOn = async (who: SweepSide) => {
      const own = await buildSweepObjects(who, "M", fieldsUsed(content));
      return asList(content(own, own))[0]!;
    };
    const counted = async (at: number, who: SweepSide, request: SweepRequest, key: string) => {
      const before = await settledSnapshot(who.ws);
      let writes = 0;
      const answer = await send(who, route.method, route.path, request, key, async (run) => {
        const under = await underFault(at, "disk_full", run);
        writes = under.writes;
        return under.value;
      });
      return { answer, writes, shape: shapeOf(before, await settledSnapshot(who.ws)) };
    };
    const whole = await counted(0, clean, await requestOn(clean), randomUUID());
    const key = randomUUID();
    const failed = await counted(whole.writes - 3, side, await requestOn(side), key);
    expect(ok(failed.answer)).toBe(false);
    const spent = (await committedIdempotencyKey(side.ws, key)) !== null;
    expect(spent && unlike(whole.shape, failed.shape).length > 0).toBe(false);
  });

  it("a failed site rebuild request after trashing a tag is not answered as done", async () => {
    const route = routes.find((r) => r.path === TAG_MERGE)!;
    const content = WRITE_CONTENT[keyOf(route)]!;
    const who = await sideOf("wfHook");
    const own = await buildSweepObjects(who, "H", fieldsUsed(content));
    // a public site: with none, there is nothing a lost request would leave up
    await q(`INSERT INTO publish_snapshots (workspace_id, title, event_cursor, payload) VALUES ($1, 'Site', 0, '{"nodes": []}')`, [who.ws]);
    const rebuilds = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM outbox WHERE workspace_id = $1 AND effect_kind = 'site_rebuild'`, [who.ws])).rows[0]!.n);
    const before = await rebuilds();
    let fired: string | null = null;
    const answer = await send(who, route.method, route.path, asList(content(own, own))[0]!, randomUUID(), async (work) => {
      const run = await underFault(1, "disk_full", work, /INSERT INTO outbox/);
      fired = run.fired;
      return run.value;
    });
    expect(fired).toContain("INSERT INTO outbox");
    expect(ok(answer)).toBe(false);
    expect(await rebuilds()).toBe(before);
  });
});
