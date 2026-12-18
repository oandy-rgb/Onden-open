// A retry with the same Idempotency-Key writes nothing more — for EVERY write route of the assembled app.
//
// The app's middleware (app.ts) answers {deduped:true} to a key it finds committed, and a write claims its key in the
// same transaction (spine/idempotency.ts). A route that writes without claiming the key, or answers "nothing to do"
// without spending it, lets a retry after a lost reply run again (docs/architecture/proposals/online-op-idempotency-2026-12-06.md,
// T12). The routes are read from the router (helpers/appRoutes.ts) and each is sent with the request of the write
// sweep (helpers/sweepWriteBodies.ts, complete or crossWorkspaceWriteSweep fails), as the workspace owner:
//
//   1. send with key K → 2xx
//   2. send the same request with K again → the workspace's rows are exactly as after (1)
//   3. a route whose first send wrote something: send the same request with a fresh key K2. When that one changes
//      nothing (the "already like that" branch), K2 must be spent all the same — otherwise a retry of it after a lost
//      reply would run against whatever changed in between.
//
// A control switches the claim off for one route and expects the sweep to see it.
//
// SAFETY: only runs against a *_test database; skips otherwise.
// realPostgresAlso: a route that finishes its work after answering (an approved effect, a new feed's first fetch) only
// showed up on real Postgres; each send waits for that work (backgroundSettled) before the rows are compared.

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { APP_CSP_REPORT_PATH } from "@onden/markdown/contract";
import { q } from "../db.js";
import { awaitAllDispatchers, inflightNodeIds } from "../services/dispatcherQueue.js";
import { awaitOutboxDrains } from "../services/outbox.js";
import { __setFeedFetchForTests } from "../modules/rss/fetch.js";
import { getRestoreJob } from "../services/backupRestoreJobs.js";
import { committedIdempotencyKey } from "../spine/idempotency.js";
import { resolvePeerCredential } from "../services/peerAdmission.js";
import { freshWorkspace } from "./helpers/roundTripWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { workspaceSwitch } from "./helpers/workspaceSwitch.js";
import { mountedRoutes, type MountedRoute } from "./helpers/appRoutes.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { snapshot, diffSnapshots } from "./helpers/workspaceSnapshot.js";
import { SWEEP_SECRET_KEY, buildSweepObjects, fieldsUsed, type SweepSide } from "./helpers/sweepWriteWorld.js";
import { startFakeMessagesService } from "./helpers/fakeMessagesService.js";
import { WRITE_CONTENT, NO_POSITIVE, type SweepRequest } from "./helpers/sweepWriteBodies.js";

registerShippedModules();

const session = vi.hoisted(() => ({ externalId: null as string | null, claimsOff: false }));
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (session.externalId ? { user: { id: session.externalId, name: "Retry", email: `${session.externalId}@retry.test` } } : null)) },
    $context: Promise.resolve({ runMigrations: async () => {}, internalAdapter: { findAccounts: async () => [] } }),
  },
}));
vi.mock("../db.js", async (original) => {
  const { workspaceSwitch } = await import("./helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});
vi.mock("../services/workspaceId.js", async (original) => {
  const { workspaceSwitch } = await import("./helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../services/workspaceId.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});
// The control: while `claimsOff`, a write runs without claiming its key (as a route that never records it would).
vi.mock("../spine/idempotency.js", async (original) => {
  const real = await original<typeof import("../spine/idempotency.js")>();
  return {
    ...real,
    withIdempotencyClaim: ((ws, run, key) => (session.claimsOff ? run(async () => {}) : real.withIdempotencyClaim(ws, run, key))) as typeof real.withIdempotencyClaim,
    spendIdempotencyKey: ((ws) => (session.claimsOff ? Promise.resolve() : real.spendIdempotencyKey(ws))) as typeof real.spendIdempotencyKey,
  };
});

const { app } = await import("../app.js");
const enabled = isTestDatabase();
const STAMP = `${Date.now()}`;

const SKIP = (path: string) => path.startsWith("/api/auth") || path === APP_CSP_REPORT_PATH;
const keyOf = (r: MountedRoute) => `${r.method} ${r.path}`;
const asList = <T,>(x: T | T[]): T[] => (Array.isArray(x) ? x : [x]);
/** As the write sweep: these are accepted only where the owner is the only person (crossWorkspaceWriteSweep ONE_PERSON). */
const ONE_PERSON = ["POST /api/peer/pull", "POST /api/peer/push", "POST /api/peer/chunks", "POST /api/peer/chunks/give"];

async function sideOf(label: string): Promise<SweepSide> {
  const w = await freshWorkspace(label);
  await setModulesOn(w.ws, null);
  const ext = `retry-${label}-${STAMP}`;
  await q(`UPDATE actors SET external_id = $2 WHERE id = $1`, [w.actor.id, ext]);
  return { ws: w.ws, owner: w.actor, ownerExternalId: ext };
}

function fillPath(route: string, params: Record<string, string> = {}): string {
  return route.replace(/:([A-Za-z_]+)(?:\{[^}]*\})?/g, (_m, name: string) => {
    const v = params[name];
    if (v === undefined) throw new Error(`no value for :${name} in ${route}`);
    return encodeURIComponent(v);
  });
}

type Sent = { status: number; text: string };
async function send(who: SweepSide, method: string, route: string, req: SweepRequest, key?: string): Promise<Sent> {
  workspaceSwitch.ws = who.ws;
  session.externalId = who.ownerExternalId;
  const qs = req.query ? `?${new URLSearchParams(req.query).toString()}` : "";
  const headers: Record<string, string> = { ...req.headers, ...(key ? { "idempotency-key": key } : {}) };
  let body: BodyInit | undefined;
  if (req.raw) { headers["content-type"] = req.raw.contentType; body = req.raw.bytes as unknown as BodyInit; }
  else if (req.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(req.json); }
  try {
    const res = await Promise.race([
      app.request(fillPath(route, req.params) + qs, { method, headers, body }),
      new Promise<Response>((_, reject) => setTimeout(() => reject(new Error(`${method} ${route} did not answer within 15s`)), 15_000)),
    ]);
    const text = await res.text();
    if (res.status === 202) await waitForRestoreJob(who, text);
    await backgroundSettled();
    return { status: res.status, text };
  } finally {
    session.externalId = null;
  }
}

/** A restore runs as a job after the request answered 202; it must end before the rows are compared. */
async function waitForRestoreJob(who: SweepSide, text: string): Promise<void> {
  let job: { id: string } | undefined;
  try { job = (JSON.parse(text) as { job?: { id: string } }).job; } catch { return; }
  if (!job) return;
  for (let waited = 0; waited < 60_000; waited += 50) {
    const now = await getRestoreJob(who.owner.id, job.id);
    if (!now || now.status !== "running") return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the restore job did not finish within 60s");
}

/** A publish names the preview it publishes: ask for it once, without a key, so both sends carry the same request. */
async function settled(who: SweepSide, method: string, route: string, req: SweepRequest): Promise<SweepRequest> {
  if (method !== "POST" || route !== "/api/publish" || !req.json || typeof req.json !== "object" || "preview_hash" in req.json) return req;
  const preview = await send(who, "POST", "/api/publish/preview", { json: req.json });
  const hash = preview.status === 200 ? (JSON.parse(preview.text) as { hash?: string }).hash : undefined;
  return hash ? { ...req, json: { ...req.json, preview_hash: hash } } : req;
}

async function isDeviceRequest(who: SweepSide, req: SweepRequest): Promise<boolean> {
  workspaceSwitch.ws = who.ws;
  const bearer = /^Bearer (.+)$/.exec(req.headers?.authorization ?? "")?.[1];
  return bearer !== undefined && (await resolvePeerCredential(bearer)) !== null;
}

/** Work a request started and did not wait for: its cascades, and the outbox drains a route kicks after answering
 *  (an approved effect, a new feed's first fetch). A drain lasts as long as its effect (a DNS lookup, a fetch), so
 *  watching the rows for a quiet moment does not see it; waiting for the drain does. Each can start the other. */
async function backgroundSettled(): Promise<void> {
  do {
    await awaitAllDispatchers();
    await awaitOutboxDrains();
  } while (inflightNodeIds().length > 0);
}

/** The workspace's rows once nothing more lands: some routes start their work after answering, and that is the first
 *  send's doing, not the retry's. */
async function settledSnapshot(ws: string): Promise<Map<string, string>> {
  await backgroundSettled();
  let last = await snapshot(ws);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 25));
    await backgroundSettled();
    const now = await snapshot(ws);
    if (diffSnapshots(last, now).length === 0) return now;
    last = now;
  }
  throw new Error("the workspace did not settle within about a second");
}

const ok = (s: Sent) => s.status >= 200 && s.status < 300;
const isWrite = (m: string) => ["POST", "PUT", "PATCH", "DELETE"].includes(m);

/** Steps 1–3 for one route; what went wrong, one line each. */
async function retryFailures(r: MountedRoute, side: SweepSide, label: string): Promise<string[]> {
  const content = WRITE_CONTENT[keyOf(r)]!;
  const failures: string[] = [];
  const own = await buildSweepObjects(side, label, fieldsUsed(content));
  for (const raw of asList(content(own, own))) {
    const req = await settled(side, r.method, r.path, raw);
    const name = keyOf(r) + (req.params?.toolName ? ` [${req.params.toolName}]` : "");
    // The middleware takes a key only from an actor. A device of the own-node transport is not one (app.ts): its
    // exchange answers a lost reply with its own turn codes (services/peerExchange.ts), not with a key.
    if (await isDeviceRequest(side, req)) continue;
    const key = randomUUID();
    const start = await settledSnapshot(side.ws);
    const first = await send(side, r.method, r.path, req, key);
    if (!ok(first)) { failures.push(`${name}: the first send answered ${first.status} ${first.text.slice(0, 160)}`); continue; }
    const afterFirst = await settledSnapshot(side.ws);
    const wrote = diffSnapshots(start, afterFirst).length > 0;
    const again = await send(side, r.method, r.path, req, key);
    if (!ok(again)) failures.push(`${name}: the retry with the same key answered ${again.status} ${again.text.slice(0, 160)}`);
    const changed = diffSnapshots(afterFirst, await settledSnapshot(side.ws));
    if (changed.length) failures.push(`${name}: the retry with the same key wrote again (${changed.join(", ")})`);
    if (!wrote) continue; // a read, or nothing to do from the start: step 3 has nothing to compare against
    const freshKey = randomUUID();
    const beforeFresh = await settledSnapshot(side.ws);
    const fresh = await send(side, r.method, r.path, req, freshKey);
    if (ok(fresh) && diffSnapshots(beforeFresh, await settledSnapshot(side.ws)).length === 0
      && !(await committedIdempotencyKey(side.ws, freshKey))) {
      failures.push(`${name}: answered ${fresh.status} with nothing to do, and left its key unspent`);
    }
  }
  return failures;
}

describe.skipIf(!enabled)("a retry with the same idempotency key writes once, on every write route (real app, DB)", { timeout: 600_000 }, () => {
  let writes: MountedRoute[] = [];
  let D: SweepSide; let E: SweepSide;
  let aiService: Awaited<ReturnType<typeof startFakeMessagesService>> | undefined;

  beforeAll(async () => {
    process.env.ONDEN_SECRET_KEY = SWEEP_SECRET_KEY;
    aiService = await startFakeMessagesService();
    process.env.ONDEN_AI_BASE_URL_OVERRIDE = aiService.url;
    process.env.ONDEN_PEER_TRANSPORT = "1";
    [D, E] = [await sideOf("rtD"), await sideOf("rtE")];
    writes = mountedRoutes(app, isWrite).filter((r) => !SKIP(r.path));
  }, 120_000);

  afterAll(async () => {
    workspaceSwitch.ws = ""; session.claimsOff = false;
    delete process.env.ONDEN_SECRET_KEY; delete process.env.ONDEN_AI_BASE_URL_OVERRIDE; delete process.env.ONDEN_PEER_TRANSPORT;
    await aiService?.close();
  });

  it("every write route: the same key twice writes once, and a no-op spends its key", async () => {
    const swept = writes.filter((r) => WRITE_CONTENT[keyOf(r)] && !NO_POSITIVE.some((e) => e.route === keyOf(r)));
    expect(swept.length).toBeGreaterThan(100);
    const failures: string[] = [];
    // The owner transfer goes last: after it D's caller is no longer the owner.
    for (const r of [...swept].sort((a, b) => Number(keyOf(a).includes("owner-transfer")) - Number(keyOf(b).includes("owner-transfer")))) {
      const side = ONE_PERSON.includes(keyOf(r)) ? E : D;
      failures.push(...await retryFailures(r, side, side === E ? "E" : "D"));
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("an 'already like that' answer, a change by someone else, then its retry: the change stays", async () => {
    const side = await sideOf("rtNoop");
    const own = await buildSweepObjects(side, "N", new Set(["fnTag"] as const));
    const fn = `/api/tags/:id/functions/:functionId`;
    const holds = async () => (await q(`SELECT 1 FROM function_refs WHERE holder_node_id = $1 AND function_id = 'skills'`, [own.fnTag])).rows.length > 0;
    const key = randomUUID();
    expect(await holds()).toBe(true);
    expect((await send(side, "PUT", fn, { params: { id: own.fnTag, functionId: "skills" }, json: {} }, key)).status).toBe(200); // already there
    expect((await send(side, "DELETE", fn, { params: { id: own.fnTag, functionId: "skills" } }, randomUUID())).status).toBe(200);
    expect(JSON.parse((await send(side, "PUT", fn, { params: { id: own.fnTag, functionId: "skills" }, json: {} }, key)).text)).toEqual({ deduped: true });
    expect(await holds()).toBe(false);

    const time = "/api/workspace/time";
    const hour = async () => (await q<{ h: number }>(`SELECT day_start_hour AS h FROM workspaces WHERE id = $1`, [side.ws])).rows[0]!.h;
    const timeKey = randomUUID();
    const was = await hour();
    expect((await send(side, "PATCH", time, { json: { day_start_hour: was } }, timeKey)).status).toBe(200); // unchanged
    expect((await send(side, "PATCH", time, { json: { day_start_hour: (was + 1) % 7 } }, randomUUID())).status).toBe(200);
    expect(JSON.parse((await send(side, "PATCH", time, { json: { day_start_hour: was } }, timeKey)).text)).toEqual({ deduped: true });
    expect(await hour()).toBe((was + 1) % 7);
  });

  it("control: a feed's first fetch that ends after the reply counts as the first send's", async () => {
    // POST /api/rss/opml answers, then fetches each new feed on the outbox (subscriptions.ts importOpml). A slow fetch
    // whose failure mark (outbox attempts, the source's last_error) landed after the reply was read as the retry
    // writing again (#2484). The fetch here takes far longer than a quiet moment between two snapshots.
    const side = await sideOf("rtLateDrain");
    const route = writes.find((r) => keyOf(r) === "POST /api/rss/opml")!;
    const url = `https://feed.test/late-${STAMP}.xml`;
    const req: SweepRequest = { json: { opml: `<?xml version="1.0"?><opml version="2.0"><body><outline text="Late" xmlUrl="${url}"/></body></opml>` } };
    __setFeedFetchForTests(async () => {
      await new Promise((r) => setTimeout(r, 1_500));
      throw new Error("feed unreachable");
    });
    try {
      expect((await send(side, route.method, route.path, req, randomUUID())).status).toBe(200);
      await settledSnapshot(side.ws);
      const marked = await q<{ last_error: string | null }>(`SELECT last_error FROM rss_subscriptions WHERE workspace_id = $1 AND url = $2`, [side.ws, url]);
      expect(marked.rows).toEqual([{ last_error: "feed unreachable" }]);
      expect(await retryFailures(route, side, "L")).toEqual([]);
    } finally {
      __setFeedFetchForTests(null);
    }
  });

  it("control: a route that does not record its key is caught", async () => {
    const side = await sideOf("rtControl");
    const route = writes.find((r) => keyOf(r) === "POST /api/nodes")!;
    session.claimsOff = true;
    try {
      const failures = await retryFailures(route, side, "C");
      expect(failures.join("\n")).toContain("the retry with the same key wrote again");
    } finally {
      session.claimsOff = false;
    }
    // and with the claim back, the same route passes
    expect(await retryFailures(route, side, "C2")).toEqual([]);
  });
});
