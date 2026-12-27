// Which kind of write is every write path? A path that is new and not classified turns this red.
//
// WHAT IS COVERED (eight units, each listed from the code itself, not from a copy kept here; spine/writePathClasses.json has one entry per item):
//   routes      every write route the assembled app mounts (read from the router, as the sweeps do: helpers/appRoutes.ts)
//   tools       every agent tool with access "write" (listTools())
//   systemJobs  every job of spine/systemJobs.ts SYSTEM_JOBS
//   jobs        every startPeriodicJob call in product code (the source is read; a call written, or the function imported, in a form this file cannot read turns it red)
//   outbox      every outbox effect kind: those registered while the app and the shipped modules load (each call of registerOutboxEffect is recorded, a mock of
//               services/outbox.js below) UNITED with the literal kinds every product file registers (all product sources are read, so a file only server.ts imports
//               is seen too); a registration written in a form this cannot read (a kind that is not a literal or a constant of the file) turns it red
//   boot, browserBoot, desktopBoot   what each start file takes from this package, as a list of MENTIONS: every name it imports from the package (relative imports,
//               and `const { x } = await import("./…")` / `import * as ns` members) and then mentions anywhere but the import line: called, handed on (`setTimeout(fn, …)`),
//               assigned, put in an array or object. Start files: server.ts (boot); browser/worker.ts and browser/prepareSnapshot.ts (browserBoot); the desktop's
//               desktop/src/serverEntry.mjs (desktopBoot; its two dynamic imports of the backend's db.js and server.js are named in the test, any other
//               dynamic import, default import or `require()` turns it red). A bare `import "./x.js"` (loaded for its side effect, no name) is listed too, under its own
//               text (`import "./x.js"`), so the module it loads has an entry; one with no entry turns it red. Each of the three is one list, "every step a start file takes from this package"
// WHAT IS NOT COVERED (so "every write path is registered" is never read wider than it is):
//   - a write made after a route answered, by something the route started (a restore job's own writes, the writes of an AI run the route queued): the route is
//     classed by what it does until it answers and the background work it kicks that this file waits for (backgroundSettled); an AI run's writes are the agent tools
//   - what a function a start file takes does inside, beyond the one entry it has (the lists are of the steps, not of what each reaches)
//   - POST /api/mcp/protocol (router.all, not a write method) and the better-auth routes (/api/auth/*, mocked)
//   - better-auth's own tables, created at start by `(await auth.$context).runMigrations()` (server.ts, the browser worker): an object method of the library, not a name
//     a list can hold. It is in the lists only as the `auth` value
//   - src/admin.ts (the container's admin commands: reset a password, revoke sign-ins; `node dist/admin.js <command>`, run by hand): another entry point of the backend that
//     writes better-auth's tables, no start file of the eight units takes it
//   - the desktop's Electron shell (main.mjs, startup.mjs, backendProcess.mjs, webServer.mjs, safeUpdate.mjs, aiAnswering/): they hold no database; they fork serverEntry.mjs
//   - browser/makeOldCopy.ts (builds a fixture of an old browser database; not a start path)
//   - migrations (migrations/ and the checks of spine/*.guard tests are their own)
//   - an outbox effect whose module is not loaded in this process and whose registration is not written as a literal call, and a code path that writes the database
//     from a place none of the eight units reaches (a new top-level script, a timer started outside startPeriodicJob). A listing cannot find what it has no list for.
//
// The classes (spine/AGENTS.md, own-node-transport §2.12):
//   event+stamp  writes a domain event AND a stamped row (spine/syncClasses.json): /api/sync clients and other nodes both learn of it
//   stamp-only   changes a stamped row but writes no event: other nodes get it, /api/sync clients learn of it only the way `note` says
//   event-only   writes an event but touches no stamped row: only this node's clients know; `note` says why it is not copied
//   received     takes another node's change bundle (applyChangeBundle): the events are services/receivedEvents.ts RECEIVED_EVENTS, not repeated here
//   none         neither: a read, a derived table, a setting that stays on this node, or node identity and stamp bookkeeping (sync_node, sync_clock, sync_origins, the
//                origin of stamps already held: it adds no stamp, changes no content row and writes no event); `note` says which and which rows it moves
//
// WHAT THE RUNS ARE NOT: what is in RUNS reproduces the body of a job or a step, not the registered job itself. A periodic job's pass is called directly: the leader lock
// and `onlyOnDuty` (services/dutyNode.ts) are skipped, `sweep-agent-sessions` is a closure in server.ts so its two calls are made here in its order, and `job:rss`'s
// pass includes the outbox drain this run does of the `rss_fetch` it filed (so the class of `job:rss` is that of the pass and its drain together). A job whose body
// changes in a way this file does not copy is not noticed by the run; the listing still names it.
//
// Two layers, and what each one proves:
//   1 listing (static): every item of the eight units has an entry, and every entry names an item that exists. Proves "no new write path went unnamed".
//   2 behaviour: an item that can be run here is RUN once and what it did is read from the database (new domain_events rows, new stamps of this node: sync_stamps /
//     sync_stamp_heads); that is its class, derived, then compared with the entry. Routes with a request in helpers/sweepWriteBodies.ts and write tools the sweep calls
//     are sent; what is in RUNS (an outbox kind, a boot call, a job's pass) is run once in a world of its own. Only layer 2 proves a class is right.
//   Every entry says which of the three it is, in `seen`, and the tests check it against what was run:
//     derived  it was run and the class derived from the database equals the entry's: the only value that says "this class is what the path does"
//     partial  it was run, and the request showed only part of what the path does (`notSeen` says what is missing); it is checked for doing no MORE than its entry
//              says, and is NOT counted as derived
//     static   it was not run (it needs the network, git on disk, a second node, a real browser, or it is a read, a constant or a handle with nothing to run): its
//              class is what its note says it read from the code, and `notRun` (required) says why it was not run
// The property "the same Idempotency-Key sent again moves neither the event log's head nor the clock's next number nor the stamps" is asserted on every
// route and tool of layer 2 (the whole-workspace version, every table, is idempotentRetrySweep.integration.test.ts).
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { APP_CSP_REPORT_PATH } from "@onden/markdown/contract";
import { q } from "../db.js";
import { awaitAllDispatchers, inflightNodeIds } from "../services/dispatcherQueue.js";
import { awaitOutboxDrains, drainOutbox, enqueueEffect, outboxEffectInstalled } from "../services/outbox.js";
import { MODULES, backfillModuleImports } from "../modules/index.js";
import { ensureBlockAnchor, listNoteAnchors } from "../services/blockAnchors/index.js";
import { repairBlockMarkers } from "../services/blockMarkerRepair.js";
import { expireOverdue } from "../services/agentSessions.js";
import { noteSaveMerge, runBodyShadow } from "../services/bodyShadow/index.js";
import { failInterruptedApiSessions } from "../services/agentRuntime/index.js";
import { deriveStaleNoteLinks } from "../services/wikilinkEdges.js";
import { awaitMediaRemovals, finishPendingMediaRemovals } from "../services/media.js";
import { BEING_REMOVED } from "../services/mediaCatalog.js";
import { mediaFiles } from "../services/mediaFiles.js";
import { backfillMediaHashes } from "../services/mediaHashBackfill.js";
import { enqueueDueRssFetches, sweepRssStaging } from "../modules/rss/fetch.js";
import { __setCalendarFetchForTests, refreshDueCalendars } from "../modules/external_calendars/refresh.js";
import { drainDueTasks } from "../modules/tasks/scheduler.js";
import { seedQ } from "./helpers/seedQ.js";
import { __setFeedFetchForTests, __setPageFetchForTests } from "../modules/rss/fetch.js";
import { getRestoreJob } from "../services/backupRestoreJobs.js";
import { resolvePeerCredential } from "../services/peerAdmission.js";
import { listTools } from "../services/agentTools/index.js";
import { localNodeId } from "../spine/stamps.js";
import registry from "../spine/writePathClasses.json" with { type: "json" };
import { SYNC_CLASSES } from "../spine/syncClasses.js";
import { SYSTEM_JOBS } from "../spine/systemJobs.js";
import { freshWorkspace } from "./helpers/roundTripWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { workspaceSwitch } from "./helpers/workspaceSwitch.js";
import { mountedRoutes, type MountedRoute } from "./helpers/appRoutes.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { SWEEP_SECRET_KEY, buildSweepObjects, fieldsUsed, type SweepObjects, type SweepSide } from "./helpers/sweepWriteWorld.js";
import { startFakeMessagesService, textMessage } from "./helpers/fakeMessagesService.js";
import * as webpush from "web-push";
import { createToken } from "../services/agentTokens.js";
import { addCredential } from "../services/aiCredentials.js";
import { WRITE_CONTENT, NO_POSITIVE, SWEEP_OWNER_PASSWORD, type SweepRequest } from "./helpers/sweepWriteBodies.js";
import { fillPath } from "./helpers/sweepFillPath.js";

registerShippedModules();

// The bookmark routes fetch the page for its title (test/nodesSpine.integration.test.ts does the same): not the network
vi.mock("../services/pageMeta.js", async (original) => ({
  ...await original<typeof import("../services/pageMeta.js")>(),
  fetchPageMeta: async () => ({ title: "Example", description: "", imageUrl: null }),
}));
const session = vi.hoisted(() => ({ externalId: null as string | null, claimsOff: false }));
/** The kinds every module registers through services/outbox.js (recorded; the registry itself has no list to read, and the product gets no new export for a test). */
const REGISTERED_KINDS = vi.hoisted(() => new Set<string>());
vi.mock("../services/outbox.js", async (original) => {
  const real = await original<typeof import("../services/outbox.js")>();
  return { ...real, registerOutboxEffect: ((effect) => { REGISTERED_KINDS.add(effect.kind); real.registerOutboxEffect(effect); }) as typeof real.registerOutboxEffect };
});
/** The logins that have a password here (D's owner: removing one of the owner's devices from another device asks the owner's password, services/peerAdmission.ts). */
const PASSWORD_LOGINS = vi.hoisted(() => new Set<string>());
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (session.externalId ? { user: { id: session.externalId, name: "Classes", email: `${session.externalId}@classes.test` } } : null)) },
    $context: Promise.resolve({
      runMigrations: async () => {},
      internalAdapter: { findAccounts: async (login: string) => (PASSWORD_LOGINS.has(login) ? [{ providerId: "credential", password: "classes-hash" }] : []) },
      password: { verify: async ({ hash, password }: { hash: string; password: string }) => hash === "classes-hash" && password === SWEEP_OWNER_PASSWORD },
    }),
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

type WriteClass = "event+stamp" | "stamp-only" | "event-only" | "received" | "none";
/** `finding`: an inconsistency this path shows that the PR reports and does not fix (the test lets it stand, and says so, instead of turning red forever). `notSeen`: what the sweep's request does not show of this path (it changes nothing in the sweep's world); the path is then checked only for not doing MORE than its entry says. */
type Verified = "derived" | "partial" | "static";
type Entry = { class: WriteClass; seen: Verified; note?: string; notSeen?: string; notRun?: string; finding?: string };
type Registry = { routes: Record<string, Entry>; tools: Record<string, Entry>; systemJobs: Record<string, Entry>; jobs: Record<string, Entry>; outbox: Record<string, Entry>; boot: Record<string, Entry>; browserBoot: Record<string, Entry>; desktopBoot: Record<string, Entry> };
const REGISTRY = registry as unknown as Registry;
const CLASSES: readonly WriteClass[] = ["event+stamp", "stamp-only", "event-only", "received", "none"];
const VERIFIED: readonly Verified[] = ["derived", "partial", "static"];
/** The labels services/receivedEvents.ts RECEIVED_EVENTS marks `notThroughSync` (read from its source: the table is not exported, and the product gets no export for a test). */
const NOT_THROUGH_SYNC: ReadonlySet<string> = new Set(
  [...readFileSync(join(import.meta.dirname, "../services/receivedEvents.ts"), "utf8").matchAll(/^\s*(?:"([^"]+)"|([A-Za-z_][\w.]*))\s*:\s*\{\s*notThroughSync\b/gm)].map((m) => (m[1] ?? m[2])!));
const NAMED_IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["'];?/g;
/** Lines that are only a comment are blanked, so a mention in a doc comment is not a use. */
const blankComments = (src: string): string => src.split("\n").map((l) => (/^\s*(\*|\/\/|\/\*)/.test(l) ? "" : l)).join("\n");
/** The calls of registerOutboxEffect that hand over a variable, with why the kinds behind them are still seen: modules/index.ts registers each `outboxEffects` entry of
 *  a module it loads (the test loads every shipped module, and the mock records each registration). */
const OUTBOX_GENERIC_SITES: ReadonlyArray<{ file: string; call: string }> = [{ file: join("modules", "index.ts"), call: "(effect)" }];
/** Every entry of every section, with the name it has among the observed ones ("METHOD /path", "tool:<n>", "outbox:<k>", "boot:<f>", or the bare name for jobs). */
function everyEntry(): Array<{ section: string; name: string; observedAs: string; entry: Entry }> {
  const prefix: Record<string, string> = { tools: "tool:", systemJobs: "systemJob:", jobs: "job:", outbox: "outbox:", boot: "boot:", browserBoot: "browserBoot:", desktopBoot: "desktopBoot:" };
  return (Object.entries(REGISTRY) as Array<[string, Record<string, Entry>]>).flatMap(([section, entries]) =>
    Object.entries(entries).map(([name, entry]) => ({ section, name, observedAs: `${prefix[section] ?? ""}${name}`, entry })));
}

/** /api/auth/* is better-auth's own (mocked); the CSP report writes a log line only (cspReport.test.ts). */
const SKIP = (path: string) => path.startsWith("/api/auth") || path === APP_CSP_REPORT_PATH;
const keyOf = (r: MountedRoute) => `${r.method} ${r.path}`;
const isWrite = (m: string) => ["POST", "PUT", "PATCH", "DELETE"].includes(m);
const asList = <T,>(x: T | T[]): T[] => (Array.isArray(x) ? x : [x]);
/** As the write sweep: accepted only where the owner is the only person. */
const ONE_PERSON = ["POST /api/peer/pull", "POST /api/peer/push", "POST /api/peer/chunks", "POST /api/peer/chunks/give", "PUT /api/peer/media/:filename", "POST /api/peer/media/manifest"];
/** The route that carries every agent tool: its operations are the tools, listed under `tools`, so the route itself has no entry. */
const TOOL_GATEWAY = "POST /api/mcp/tools/:toolName";

const claimLink = { token: "" };
const runner = { resident: "", token: "" };
const PUSH_DEVICE = { endpoint: "https://fcm.googleapis.com/fcm/send/classes-device", p256dh: "classes-p256dh", auth: "classes-auth" };
/** The server's push keys (a pair made here) for the length of the request; what puts the environment back is returned. */
async function withPushKeys(): Promise<() => void> {
  const keys = webpush.generateVAPIDKeys();
  const was = { pub: process.env.VAPID_PUBLIC_KEY, priv: process.env.VAPID_PRIVATE_KEY, sub: process.env.VAPID_SUBJECT };
  process.env.VAPID_PUBLIC_KEY = keys.publicKey; process.env.VAPID_PRIVATE_KEY = keys.privateKey; process.env.VAPID_SUBJECT = "mailto:classes@classes.test";
  return () => {
    for (const [k, v] of [["VAPID_PUBLIC_KEY", was.pub], ["VAPID_PRIVATE_KEY", was.priv], ["VAPID_SUBJECT", was.sub]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  };
}

/** The scripted model service of this file (started in beforeAll): an api session's run asks it. */
let fakeAi: Awaited<ReturnType<typeof startFakeMessagesService>> | undefined;

/** The runner's side of a session over HTTP: the agent's resident token (issued by the owner), and the session token a claim hands out. */
async function residentOf(side: SweepSide, own: SweepObjects): Promise<string> {
  return (await createToken(own.agent, { name: "resident", access: "write", issuedBy: side.owner.id, allowedTools: null, expiresAt: null, sessionId: null })).plaintext;
}
async function claimedOf(side: SweepSide, own: SweepObjects): Promise<{ resident: string; token: string }> {
  const resident = await residentOf(side, own);
  const claimed = await send(side, "POST", "/api/mcp/sessions/:id/claim", { params: { id: own.session }, headers: { authorization: `Bearer ${resident}` }, json: {} });
  if (claimed.status !== 200) throw new Error(`the claim answered ${claimed.status}: ${claimed.text.slice(0, 100)}`);
  return { resident, token: (JSON.parse(claimed.text) as { mcp: { token: string } }).mcp.token };
}

/** The feed the stand-in answers with, and the page; returns what puts the real fetch back. */
function standInFeed(): () => void {
  __setFeedFetchForTests(async () => ({ title: "A feed", etag: null, lastModified: null, notModified: false, items: [{ guid: "classes-1", title: "First", url: null, publishedAt: null, contentHtml: "<p>text</p>" }] }));
  return () => __setFeedFetchForTests(null);
}
function standInPage(): () => void {
  __setPageFetchForTests(async () => "<html><body><article><p>The whole article</p></article></body></html>");
  return () => __setPageFetchForTests(null);
}
/** Paths whose request in helpers/sweepWriteBodies.ts changes nothing in the sweep's world (a delete of what is not there, a switch already on): the request this
 *  file sends instead, after the requests in `before` (each sent without a key, as the same caller). Kept short: a path that cannot be shown doing its work says so in
 *  its entry (`notSeen`). */
const INSTEAD: Record<string, {
  before?: Array<{ method: string; route: string; req: (own: SweepObjects) => SweepRequest }>;
  /** Puts the world into the state the request needs (rows by SQL, a stand-in for the network); what it returns undoes the stand-in afterwards. */
  around?: (side: SweepSide, own: SweepObjects) => Promise<(() => void) | void>;
  /** What shows the request did its work (a request that was answered 200 and changed nothing would look like class none). */
  verify?: (side: SweepSide, own: SweepObjects) => Promise<string | null>;
  req: (own: SweepObjects) => SweepRequest;
}> = {
  // a feed and a page the test fetches from a stand-in that every module has for it (modules/rss/fetch.ts: NODE_ENV=test only), not from the network
  "POST /api/rss/subscribe": {
    around: async () => standInFeed(),
    verify: async (side) => ((await q<{ n: string }>(`SELECT count(*)::text AS n FROM rss_staging WHERE workspace_id = $1 AND guid = 'classes-1'`, [side.ws])).rows[0]!.n === "0" ? "no article was staged" : null), req: () => ({ json: { url: "https://feed.test/classes-new.xml" } }) },
  "POST /api/rss/sources/:id/refresh": {
    around: async () => standInFeed(),
    verify: async (_s, o) => ((await q<{ n: string }>(`SELECT count(*)::text AS n FROM rss_staging WHERE subscription_id = $1 AND guid = 'classes-1'`, [o.feed])).rows[0]!.n === "0" ? "no article was staged" : null), req: (o) => ({ params: { id: o.feed }, json: {} }) },
  "POST /api/rss/items/:id/fulltext": {
    around: async (_s, o) => { await seedQ(`UPDATE rss_staging SET url = 'https://article.test/classes' WHERE id = $1`, [o.article]); return standInPage(); },
    verify: async (_s, o) => ((await q<{ b: string }>(`SELECT body AS b FROM rss_staging WHERE id = $1`, [o.article])).rows[0]!.b.includes("The whole article") ? null : "the article's full text was not stored"),
    req: (o) => ({ params: { id: o.article }, json: {} }),
  },
  // a focus that is still running
  "POST /api/tasks/focus/:id/end": { around: async (_s, o) => { await seedQ(`UPDATE focus_sessions SET ended_at = NULL WHERE id = $1`, [o.focus]); }, req: (o) => ({ params: { id: o.focus }, json: {} }) },
  // a note whose body is one embed line of its child
  "POST /api/nodes/:id/expand-child": {
    around: async (_s, o) => {
      const title = (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [o.child])).rows[0]!.title;
      await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [o.note, `![[${title}]]`]);
    },
    req: (o) => ({ params: { id: o.note }, json: { child_id: o.child } }),
  },
  // a paragraph at the posted offset
  "POST /api/nodes/:id/block-links": {
    around: async (_s, o) => { await seedQ(`UPDATE content_nodes SET markdown = 'A part to link to' WHERE id = $1`, [o.note]); },
    req: (o) => ({ params: { id: o.note }, json: { source_note_id: o.child, at: 0, seen_text: "A part to link to" } }),
  },
  // a person's last grade, then undone
  "POST /api/review/:nodeId/undo-grade": { before: [{ method: "POST", route: "/api/review/:nodeId/grade", req: (o) => ({ params: { nodeId: o.reviewNote }, json: { rating: 3 } }) }], req: (o) => ({ params: { nodeId: o.reviewNote }, json: {} }) },
  // a third @mention in the note, not yet sent
  "POST /api/agent-sessions": {
    around: async (_s, o) => { await seedQ(`UPDATE content_nodes SET markdown = markdown || $2 WHERE id = $1`, [o.aiNote, `\n\n@${o.handle} third request please tidy`]); },
    req: (o) => ({ json: { node_id: o.aiNote, block_text: `@${o.handle} third request please tidy` } }),
  },
  // the password as evidence (the stand-in of this file checks it): the proof is a node-local ticket; the only event is the lock after repeated wrong passwords
  "POST /api/fresh-proof": { req: () => ({ json: { purpose: "snapshot_export", evidence: { kind: "password", password: SWEEP_OWNER_PASSWORD } } }) },
  // the page fetch is a stand-in (vi.mock of services/pageMeta.js above)
  "POST /api/bookmark": { req: () => ({ json: { url: "https://example.test/classes" } }) },
  "POST /api/bookmark/preview": { req: () => ({ json: { url: "https://example.test/classes" } }) },
  // a person who has not signed in: the member of the world, as an invite leaves them
  "POST /api/actors/:id/invite": {
    around: async (_s, o) => { await seedQ(`UPDATE actors SET external_id = NULL, invite_email = $2 WHERE id = $1`, [o.member, `waiting-${STAMP}@classes.test`]); },
    req: (o) => ({ params: { id: o.member } }),
  },
  // a new login (its address is `<login>@classes.test`, as the sign-in stand-in answers) that arrives with the owner's link: the middleware claims the invited member
  "POST /api/invites/claim": {
    around: async (side) => {
      const login = `claimer-${randomUUID().slice(0, 8)}`;
      const made = await send(side, "POST", "/api/actors", { json: { name: "Claimer", type: "human", email: `${login}@classes.test` } });
      if (made.status !== 201) throw new Error(`the invite was not made (${made.status}): ${made.text.slice(0, 100)}`);
      claimLink.token = (JSON.parse(made.text) as { invite_token: string }).invite_token;
      const owner = side.ownerExternalId;
      side.ownerExternalId = login;
      return () => { side.ownerExternalId = owner; };
    },
    req: () => ({ json: { token: claimLink.token } }),
  },
  // the runner's side of a session: the agent's own tokens, not a person's
  "POST /api/mcp/sessions/:id/claim": {
    around: async (side, o) => { runner.resident = await residentOf(side, o); },
    req: (o) => ({ params: { id: o.session }, headers: { authorization: `Bearer ${runner.resident}` }, json: {} }),
    verify: async (_s, o) => { const st = (await q<{ status: string }>(`SELECT status FROM agent_sessions WHERE id = $1`, [o.session])).rows[0]!.status; return st === "delivered" ? null : `the session is ${st}, not delivered`; },
  },
  "POST /api/mcp/sessions/:id/events": {
    around: async (side, o) => { runner.token = (await claimedOf(side, o)).token; },
    req: (o) => ({ params: { id: o.session }, headers: { authorization: `Bearer ${runner.token}` }, json: { seq: 1, kind: "ack", text: "working" } }),
    verify: async (_s, o) => { const st = (await q<{ status: string }>(`SELECT status FROM agent_sessions WHERE id = $1`, [o.session])).rows[0]!.status; return st === "running" ? null : `the session is ${st}, not running`; },
  },
  "POST /api/mcp/sessions/:id/finish": {
    around: async (side, o) => {
      runner.token = (await claimedOf(side, o)).token;
      const acked = await send(side, "POST", "/api/mcp/sessions/:id/events", { params: { id: o.session }, headers: { authorization: `Bearer ${runner.token}` }, json: { seq: 1, kind: "ack", text: "working" } });
      if (acked.status !== 200) throw new Error(`the first line answered ${acked.status}`);
    },
    req: (o) => ({ params: { id: o.session }, headers: { authorization: `Bearer ${runner.token}` }, json: { status: "completed", result_markdown: "Done" } }),
  },
  // a server with push keys (a generated pair); the person's device is a push service address
  "POST /api/push/subscriptions": {
    around: withPushKeys, req: () => ({ json: PUSH_DEVICE }),
    verify: async () => ((await q<{ n: string }>(`SELECT count(*)::text AS n FROM push_subscriptions WHERE endpoint = $1`, [PUSH_DEVICE.endpoint])).rows[0]!.n === "1" ? null : "the device was not stored"),
  },
  "DELETE /api/push/subscriptions": {
    around: async (side) => { const off = await withPushKeys(); await send(side, "POST", "/api/push/subscriptions", { json: PUSH_DEVICE }); return off; },
    req: () => ({ json: { endpoint: PUSH_DEVICE.endpoint } }),
    verify: async () => ((await q<{ n: string }>(`SELECT count(*)::text AS n FROM push_subscriptions WHERE endpoint = $1`, [PUSH_DEVICE.endpoint])).rows[0]!.n === "0" ? null : "the device is still stored"),
  },
  "DELETE /api/review/cards/:nodeId": { before: [{ method: "PUT", route: "/api/review/cards/:nodeId", req: (o) => ({ params: { nodeId: o.note } }) }], req: (o) => ({ params: { nodeId: o.note } }) },
  "DELETE /api/review/settings/:tagId": { before: [{ method: "PUT", route: "/api/review/settings/:tagId", req: (o) => ({ params: { tagId: o.tag }, json: { maximum_interval_days: 5 } }) }], req: (o) => ({ params: { tagId: o.tag } }) },
  "PATCH /api/tags/:id/functions/:functionId": { req: (o) => ({ params: { id: o.fnTag, functionId: "skills" }, json: { config: { sweepKey: "changed" } } }) },
  "PATCH /api/tags/:id/schema": { req: (o) => ({ params: { id: o.tag }, json: { fields: [{ name: "sweepfield", type: "text" }] } }) },
  "PATCH /api/workspace/modules": { req: () => ({ json: { module: "review", imported: false } }) },
};

/** Agent tools the sweep's own requests (helpers/sweepWriteBodies.ts) do not call: sent through the same gateway, once with a key and once again. */
const EXTRA_TOOLS: Array<{ tool: string; world: Array<keyof SweepObjects>; args: (side: SweepSide, own: SweepObjects) => Promise<Record<string, unknown>> }> = [
  { tool: "proposeTagPack", world: [], args: async () => ({ name: `classespack${STAMP}`, fields: [{ name: "kind", type: "text" }] }) },
  {
    tool: "suggestEdit", world: ["note"],
    args: async (_side, own) => {
      const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [own.note])).rows[0]!.markdown;
      return { id: own.note, markdown: `${body}\n\nA line the agent suggests`, base_markdown: body };
    },
  },
];

/** The paragraphs of a note whose anchors are looked up again when most of them go (test/anchorPath.integration.test.ts). */
const PARAGRAPHS = [
  "二分搜尋要先排序，再比較中間值，找不到就縮小範圍。", "雜湊表用鍵直接算出位置，碰撞要另外處理，例如鏈結法。", "圖的最短路徑可以用 Dijkstra，但是邊的權重不能是負數。",
  "動態規劃要先找出子問題，再記下答案避免重算。", "堆積可以快速取出最大值，插入和刪除都是對數時間。", "排序演算法裡快速排序平均最快，但最壞情況很慢。",
  "字串比對可以用 KMP，先建立失敗函式再掃描文字。", "平衡二元樹靠旋轉維持高度，查詢時間才穩定。",
];
const dayOffset = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** One thing that is not a route or a tool, run once in a world of its own: what it is a run of (`keys`: the names it is observed under), what the world holds before
 *  (`prepare`, not measured), the run, and what shows it really did its work (`verify`: a run that did nothing would show "nothing written" and look like class none). */
type Run = {
  keys: string[];
  world?: Array<keyof SweepObjects>;
  prepare?: (c: { side: SweepSide; own: SweepObjects }) => Promise<Record<string, unknown>>;
  run: (c: { side: SweepSide; own: SweepObjects; data: Record<string, unknown> }) => Promise<Record<string, unknown> | void>;
  verify?: (c: { side: SweepSide; own: SweepObjects; data: Record<string, unknown>; ran: Record<string, unknown> | void }) => Promise<string | null>;
};

/** Enqueue one intent of `kind` and drain exactly that row; the row must end done. */
async function drainEffect(side: SweepSide, kind: string, payload: Record<string, unknown>): Promise<void> {
  await awaitOutboxDrains();
  const id = await enqueueEffect({ workspaceId: side.ws, kind, dedupKey: `wc:${kind}:${randomUUID()}`, payload });
  await drainOutbox({ workspaceId: side.ws, id });
  await backgroundSettled();
  const row = (await q<{ status: string; last_error: string | null }>(`SELECT status, last_error FROM outbox WHERE id = $1`, [id])).rows[0];
  if (row?.status !== "done") throw new Error(`its intent ended ${row?.status ?? "missing"} (${row?.last_error ?? "no error"})`);
}
const outboxKindsOf = async (ws: string): Promise<string[]> => (await q<{ k: string }>(`SELECT DISTINCT effect_kind AS k FROM outbox WHERE workspace_id = $1 ORDER BY 1`, [ws])).rows.map((r) => r.k);

const RUNS: Run[] = [
  { // a pack is enqueued as the owner's approval would, and the install runs
    keys: ["outbox:tag_pack"],
    run: async ({ side }) => { await drainEffect(side, "tag_pack", { workspaceId: side.ws, pack: { name: `wcpack${STAMP}`, fields: [] }, requestedByActorId: side.owner.id, requestedByActorType: "user" }); },
  },
  { // eight paragraphs anchored, six of them deleted by one save: the anchors the save had no budget to look up are pending, and the effect looks them up
    keys: ["outbox:block_anchor_recover", "systemJob:anchor-recovery"],
    prepare: async ({ side }) => {
      const made = await send(side, "POST", "/api/nodes", { json: { title: `Anchors ${STAMP}`, markdown: PARAGRAPHS.join("\n\n") } });
      const id = (JSON.parse(made.text) as { id: string }).id;
      const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
      for (const p of PARAGRAPHS) await ensureBlockAnchor(side.ws, id, body, body.indexOf(p), { actor: side.owner });
      await send(side, "PATCH", "/api/nodes/:id", { params: { id }, json: { markdown: PARAGRAPHS.slice(0, 2).join("\n\n") } });
      const pending = (await listNoteAnchors(side.ws, id)).filter((a) => a.recoveryPending).length;
      if (pending === 0) throw new Error("the world has no anchor waiting to be looked up");
      return { noteId: id, pending };
    },
    run: async ({ side, data }) => { await drainEffect(side, "block_anchor_recover", { workspace_id: side.ws, note_id: data.noteId }); },
    verify: async ({ side, data }) => ((await listNoteAnchors(side.ws, data.noteId as string)).some((a) => a.recoveryPending) ? "an anchor is still waiting after the pass" : null),
  },
  { // the first library run with a confirm-once module in use (the world has none: an empty list has no unit to stamp)
    keys: ["boot:backfillModuleImports", "browserBoot:backfillModuleImports"],
    prepare: async ({ side }) => { await q(`UPDATE workspaces SET modules_confirmed = NULL WHERE id = $1`, [side.ws]); return {}; },
    run: async ({ side }) => { await backfillModuleImports({ workspaceId: side.ws, modules: MODULES.filter((m) => m.library?.confirmOnce).map((m) => ({ ...m, library: { ...m.library!, inUse: async () => true } })) }); },
    verify: async ({ side }) => ((await q<{ m: unknown }>(`SELECT modules_confirmed AS m FROM workspaces WHERE id = $1`, [side.ws])).rows[0]!.m === null ? "modules_confirmed is still empty" : null),
  },
  { // a note as the Android bug left it (test/blockMarkerRepair.integration.test.ts): a split `{…} ^id` marker, its row hidden
    keys: ["systemJob:block-marker-repair", "job:block-marker-repair", "boot:repairBlockMarkers"],
    prepare: async ({ side }) => {
      const noteId = randomUUID(), ref = `${randomUUID().replace(/\D/g, "").slice(0, 3)}ab1`;
      await seedQ(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, anchor_form) VALUES ($1, $2, 'manual', 'content', $3, $4, $5, 0)`,
        [noteId, side.ws, `Broken ${noteId.slice(0, 6)}`, `broken-${noteId.slice(0, 8)}`, `我發現不 {複習} ^${ref}\n新打的字\n\n後面的段落\n`]);
      await seedQ(`INSERT INTO block_nodes (workspace_id, note_id, block_ref, kind, label, text_cache, hidden_at) VALUES ($1, $2, $3, 'paragraph', '我發現不', '我發現不', now())`, [side.ws, noteId, ref]);
      return { noteId };
    },
    run: async ({ side }) => ({ report: await repairBlockMarkers({ workspaceId: side.ws }) }),
    verify: async ({ ran }) => ((ran as { report: { notesRepaired: number } }).report.notesRepaired >= 1 ? null : "no note was repaired"),
  },
  { // a merged save waiting to be replayed: the shadow mode's pass takes it up
    keys: ["job:body-shadow", "boot:runBodyShadow"],
    world: ["note"],
    prepare: async ({ own }) => {
      await q(`DELETE FROM body_shadow_merges WHERE outcome IS NULL`); // a pass takes a bounded number, oldest first: what earlier test files left could fill it
      await noteSaveMerge(own.note as string, { writerKey: "s:shadow:1:1", baseHash: "a", headHash: "b", conflict: false });
      return {};
    },
    run: async () => { await runBodyShadow(); return {}; },
    verify: async ({ own }) => ((await q(`SELECT 1 FROM body_shadow_merges WHERE note_id = $1 AND outcome IS NOT NULL`, [own.note])).rows.length === 1 ? null : "the waiting merge was not taken up"),
  },
  { // a task that repeats daily and was left three days ago
    keys: ["systemJob:task-scheduler", "job:task-scheduler"],
    prepare: async ({ side }) => {
      await send(side, "POST", "/api/tasks", { json: { id: randomUUID(), title: "Makes the tasks tag" } });
      const made = await send(side, "POST", "/api/tasks", { json: { id: randomUUID(), title: "Roll me", when_date: dayOffset(-3), recur: "1d" } });
      if (made.status !== 201) throw new Error(`the task was not made (${made.status})`);
      return {};
    },
    run: async () => ({ rolled: (await drainDueTasks({ today: dayOffset(0) })).rolled }),
    verify: async ({ ran }) => ((ran as { rolled: number }).rolled >= 1 ? null : "no task was rolled"),
  },
  { // a site published, then asked to be rebuilt: the effect files the two outputs again
    keys: ["outbox:site_rebuild"],
    world: ["note"],
    prepare: async ({ side, own }) => {
      const req = await settled(side, "POST", "/api/publish", { json: { title: "Run site", home_node_id: own.note } });
      const published = await send(side, "POST", "/api/publish", req);
      if (published.status >= 300) throw new Error(`the site was not published (${published.status})`);
      await awaitOutboxDrains();
      await q(`DELETE FROM outbox WHERE workspace_id = $1 AND effect_kind IN ('pages_push', 'site_bundle')`, [side.ws]);
      return {};
    },
    run: async ({ side }) => { await drainEffect(side, "site_rebuild", { workspaceId: side.ws, actorId: side.owner.id, actorType: "human" }); },
    verify: async ({ side }) => { const kinds = await outboxKindsOf(side.ws); return kinds.includes("pages_push") && kinds.includes("site_bundle") ? null : `the rebuild filed ${kinds.join(", ") || "nothing"}`; },
  },
  { // a session of the world past its deadline: the sweep ends it as timed out
    keys: ["boot:expireOverdue"],
    world: ["session"],
    prepare: async ({ own }) => { await seedQ(`UPDATE agent_sessions SET deadline_at = now() - interval '1 minute' WHERE id = $1`, [own.session]); return {}; },
    run: async () => ({ ended: await expireOverdue() }),
    verify: async ({ own }) => { const r = (await q<{ status: string; fail_code: string | null }>(`SELECT status, fail_code FROM agent_sessions WHERE id = $1`, [own.session])).rows[0]!; return r.status === "failed" && r.fail_code === "timed_out" ? null : `the session ended ${r.status}/${r.fail_code}`; },
  },
  { // an api session still running that no process of this server is running: the sweep's second call ends it as interrupted (the sweep is a closure in server.ts: its two calls, in its order)
    keys: ["boot:failInterruptedApiSessions", "job:sweep-agent-sessions"],
    world: ["session"],
    prepare: async ({ own }) => { await seedQ(`UPDATE agent_sessions SET runtime = 'api', write_mode = 'suggest', model = 'a-model', status = 'running' WHERE id = $1`, [own.session]); return {}; },
    run: async () => { const timedOut = await expireOverdue(); return { timedOut, interrupted: await failInterruptedApiSessions() }; },
    verify: async ({ own }) => { const r = (await q<{ status: string; fail_code: string | null }>(`SELECT status, fail_code FROM agent_sessions WHERE id = $1`, [own.session])).rows[0]!; return r.status === "failed" && r.fail_code === "interrupted" ? null : `the session ended ${r.status}/${r.fail_code}`; },
  },
  { // a note whose link-index row is stale (the start-up pass derives its links)
    keys: ["boot:deriveStaleNoteLinks", "browserBoot:deriveStaleNoteLinks"],
    world: ["note"],
    prepare: async ({ own }) => { await seedQ(`UPDATE note_link_index SET stale = true WHERE note_id = $1`, [own.note]); return {}; },
    run: async ({ side }) => ({ looked: await deriveStaleNoteLinks({ workspaceId: side.ws }) }),
    verify: async ({ own, ran }) => {
      if ((ran as { looked: number }).looked < 1) return "no note was looked at";
      return (await q<{ stale: boolean }>(`SELECT stale FROM note_link_index WHERE note_id = $1`, [own.note])).rows[0]?.stale === false ? null : "the note's link index is still stale";
    },
  },
  { // a media file catalogued before its hash was kept (migration 344): its row has no hash, its bytes are here
    keys: ["boot:backfillMediaHashes", "browserBoot:backfillMediaHashes"],
    prepare: async ({ side }) => {
      const filename = `${randomUUID()}.pdf`;
      await mediaFiles().write(filename, Buffer.from("bytes from before the hash"));
      await seedQ(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin) VALUES ($1, $2, '.pdf', $3, 'upload')`, [side.ws, filename, side.owner.id]);
      return { filename };
    },
    run: async () => { await backfillMediaHashes(); },
    verify: async ({ side, data }) => {
      const row = (await q<{ sha256: string | null; held: boolean }>(
        `SELECT f.sha256, EXISTS (SELECT 1 FROM media_held h WHERE h.workspace_id = f.workspace_id AND h.filename = f.filename) AS held
           FROM media_files f WHERE f.workspace_id = $1 AND f.filename = $2`, [side.ws, data.filename])).rows[0]!;
      await mediaFiles().remove(data.filename as string);
      return row.sha256 && row.held ? null : `hash ${row.sha256}, held ${row.held}`;
    },
  },
  { // a removal the disk refused (its mark is still there, its bytes too): the retry deletes both
    keys: ["job:finish-media-removals", "boot:finishPendingMediaRemovals", "browserBoot:finishPendingMediaRemovals"],
    prepare: async ({ side }) => {
      const filename = `${randomUUID().replace(/-/g, "")}.pdf`;
      await mediaFiles().write(filename, Buffer.from("bytes a refused removal left"));
      await seedQ(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin, released_at) VALUES ($1, $2, '.pdf', $3, 'upload', now())`, [side.ws, filename, BEING_REMOVED]);
      return { filename };
    },
    run: async () => { await finishPendingMediaRemovals(); await awaitMediaRemovals(); },
    verify: async ({ side, data }) => {
      const marked = (await q(`SELECT 1 FROM media_files WHERE workspace_id = $1 AND filename = $2`, [side.ws, data.filename])).rows.length > 0;
      const bytes = await mediaFiles().info(data.filename as string);
      return !marked && !bytes ? null : `mark ${marked ? "still there" : "gone"}, bytes ${bytes ? "still there" : "gone"}`;
    },
  },
  { // a subscription due now: the sweep files the fetch, the effect performs it against a stand-in feed, the retention sweep follows
    keys: ["job:rss", "outbox:rss_fetch"],
    world: ["feed"],
    prepare: async ({ own }) => { await seedQ(`UPDATE rss_subscriptions SET last_fetched_at = NULL WHERE id = $1`, [own.feed]); return {}; },
    run: async ({ side }) => {
      const restore = standInFeed();
      try {
        const filed = await enqueueDueRssFetches();
        await drainOutbox({ workspaceId: side.ws });
        await backgroundSettled();
        await sweepRssStaging();
        return { filed };
      } finally { restore(); }
    },
    verify: async ({ own, ran }) => {
      if ((ran as { filed: number }).filed < 1) return "the sweep filed no fetch";
      const n = (await q<{ n: string }>(`SELECT count(*)::text AS n FROM rss_staging WHERE subscription_id = $1 AND guid = 'classes-1'`, [own.feed])).rows[0]!.n;
      return n === "0" ? "no article was staged" : null;
    },
  },
  { // a calendar due now, fetched from a stand-in
    keys: ["job:external-calendars"],
    world: ["calendar"],
    prepare: async ({ own }) => { await seedQ(`UPDATE external_calendars SET last_attempt_at = NULL WHERE id = $1`, [own.calendar]); return {}; },
    run: async () => {
      const day = dayOffset(7).replaceAll("-", "");
      __setCalendarFetchForTests(async () => ({ status: 200, text: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VEVENT\r\nUID:e1\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:${day}T090000Z\r\nDTEND:${day}T100000Z\r\nSUMMARY:A meeting\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n` }));
      try { return { done: await refreshDueCalendars() }; } finally { __setCalendarFetchForTests(null); }
    },
    verify: async ({ own }) => ((await q<{ n: string }>(`SELECT count(*)::text AS n FROM external_calendar_events WHERE calendar_id = $1`, [own.calendar])).rows[0]!.n === "0" ? "no event was stored" : null),
  },
  { // an api session queued for the agent: the effect claims it and starts the run, which asks the model service of this file (scripted: one answer) and ends the session
    keys: ["outbox:agent_session_run"],
    world: ["session"],
    prepare: async ({ side, own }) => {
      const credential = await addCredential(side.ws, { label: "classes key", apiKey: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789WXYZ", baseUrl: fakeAi!.url, protocol: "v1_messages" }, { actor: side.owner });
      await seedQ(`UPDATE agent_runners SET default_runtime = 'api', api_credential_id = $2, api_model = 'test-model', api_cap_choice = 'unlimited' WHERE actor_id = $1`, [own.agent, credential.id]);
      await seedQ(`UPDATE agent_sessions SET runtime = 'api', write_mode = 'suggest', model = 'test-model' WHERE id = $1`, [own.session]);
      fakeAi!.state.script.length = 0;
      fakeAi!.state.script.push(() => textMessage("Tidied"));
      return {};
    },
    run: async ({ side, own }) => {
      await drainEffect(side, "agent_session_run", { session_id: own.session });
      for (let waited = 0; waited < 20_000; waited += 100) {
        const st = (await q<{ status: string }>(`SELECT status FROM agent_sessions WHERE id = $1`, [own.session])).rows[0]!.status;
        if (st === "completed" || st === "failed") break;
        await new Promise((r) => setTimeout(r, 100));
      }
      await backgroundSettled();
    },
    verify: async ({ own }) => {
      const r = (await q<{ status: string; fail_code: string | null; reply_markdown: string | null }>(`SELECT status, fail_code, reply_markdown FROM agent_sessions WHERE id = $1`, [own.session])).rows[0]!;
      return r.status === "completed" && r.reply_markdown === "Tidied" ? null : `the run ended ${r.status}/${r.fail_code}`;
    },
  },
  { // the note's body embedded by the stub embedder (EMBEDDING_MODE is stub under test), then its suggestions refreshed
    keys: ["outbox:embed"],
    world: ["note"],
    run: async ({ side, own }) => { await drainEffect(side, "embed", { workspaceId: side.ws, nodeId: own.note, text: "A note about binary search and sorting" }); },
    verify: async ({ own }) => ((await q<{ n: string }>(`SELECT count(*)::text AS n FROM node_embeddings WHERE node_id = $1`, [own.note])).rows[0]!.n === "0" ? "no embedding was stored" : null),
  },
  { // the first batch of the backfill: the notes without an embedding get one
    keys: ["outbox:embed_backfill"],
    world: ["note"],
    prepare: async ({ side, own }) => {
      // the note is embedded first, then its embedding is taken away: what the backfill finds to do
      await drainEffect(side, "embed", { workspaceId: side.ws, nodeId: own.note, text: "A note about binary search and sorting" });
      await seedQ(`DELETE FROM node_embeddings WHERE node_id = $1`, [own.note]);
      return {};
    },
    run: async ({ side, own }) => {
      const had = (await q<{ n: string }>(`SELECT count(*)::text AS n FROM node_embeddings WHERE node_id = $1`, [own.note])).rows[0]!.n;
      if (had !== "0") throw new Error("the note still has its embedding: the backfill has nothing to do");
      await drainEffect(side, "embed_backfill", { workspaceId: side.ws, phase: "embed", after: null });
    },
    verify: async ({ own }) => ((await q<{ n: string }>(`SELECT count(*)::text AS n FROM node_embeddings WHERE node_id = $1`, [own.note])).rows[0]!.n === "0" ? "no embedding was stored" : null),
  },
];

async function sideOf(label: string): Promise<SweepSide> {
  const w = await freshWorkspace(label);
  await setModulesOn(w.ws, null);
  const ext = `classes-${label}-${STAMP}`;
  await q(`UPDATE actors SET external_id = $2 WHERE id = $1`, [w.actor.id, ext]);
  return { ws: w.ws, owner: w.actor, ownerExternalId: ext };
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

/** A restore runs as a job after the request answered 202; it must end before the rows are read. */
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

/** Work a request started and did not wait for: its cascades and the outbox drains a route kicks after answering. Each can start the other. */
async function backgroundSettled(): Promise<void> {
  do {
    await awaitAllDispatchers();
    await awaitOutboxDrains();
  } while (inflightNodeIds().length > 0);
}

/** A publish names the preview it publishes: ask for it once, without a key, so the observed send is the publish alone. */
async function settled(who: SweepSide, method: string, route: string, req: SweepRequest): Promise<SweepRequest> {
  if (method !== "POST" || route !== "/api/publish" || !req.json || typeof req.json !== "object" || "preview_hash" in req.json) return req;
  const preview = await send(who, "POST", "/api/publish/preview", { json: req.json });
  const hash = preview.status === 200 ? (JSON.parse(preview.text) as { hash?: string }).hash : undefined;
  return hash ? { ...req, json: { ...req.json, preview_hash: hash } } : req;
}

/** A device of the own-node transport is not an actor: the key middleware (app.ts) takes none from it. */
async function isDeviceRequest(who: SweepSide, req: SweepRequest): Promise<boolean> {
  workspaceSwitch.ws = who.ws;
  const bearer = /^Bearer (.+)$/.exec(req.headers?.authorization ?? "")?.[1];
  return bearer !== undefined && (await resolvePeerCredential(bearer)) !== null;
}

/** What one workspace's event log, clock and stamps look like at a moment. */
type Standing = { head: number; nextSeq: number; stamps: number };
async function standing(ws: string): Promise<Standing> {
  const row = (await q<{ head: string; next_seq: string | null; stamps: string }>(
    `SELECT COALESCE((SELECT MAX(id) FROM domain_events WHERE workspace_id = $1), 0)::text AS head,
            (SELECT next_seq FROM sync_clock WHERE workspace_id = $1)::text AS next_seq,
            ((SELECT count(*) FROM sync_stamps WHERE workspace_id = $1) + (SELECT count(*) FROM sync_stamp_heads WHERE workspace_id = $1))::text AS stamps`, [ws])).rows[0]!;
  return { head: Number(row.head), nextSeq: Number(row.next_seq ?? 0), stamps: Number(row.stamps) };
}

type Seen = { events: string[]; labels: string[] };
/** What a write recorded since `before`: the kinds of the events it appended, and the labels (tables) of the stamps THIS node made for it. */
async function seenSince(ws: string, before: Standing, node: string): Promise<Seen> {
  const events = (await q<{ t: string }>(`SELECT event_type AS t FROM domain_events WHERE workspace_id = $1 AND id > $2 ORDER BY id`, [ws, before.head])).rows.map((r) => r.t);
  const labels = (await q<{ t: string }>(
    `SELECT table_name AS t FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq >= $3
     UNION SELECT table_name FROM sync_stamp_heads WHERE workspace_id = $1 AND origin = $2 AND seq >= $3 ORDER BY 1`, [ws, node, before.nextSeq])).rows.map((r) => r.t);
  return { events: [...new Set(events)], labels };
}

/** The class a write is, from what it recorded. */
function classOf(seen: Seen): WriteClass {
  if (seen.events.length > 0) return seen.labels.length > 0 ? "event+stamp" : "event-only";
  return seen.labels.length > 0 ? "stamp-only" : "none";
}

/** The entry of an observed name: a route ("METHOD /path"), "tool:<name>", "outbox:<kind>" or "boot:<function>". */
function entryOf(name: string): Entry | undefined {
  return REGISTRY.routes[name] ?? everyEntry().find((e) => e.section !== "routes" && e.observedAs === name)?.entry;
}

/** What every path of layer 2 did: its derived class, what it recorded, and (when it took a key) whether the same key sent again moved nothing. */
type Observed = { class: WriteClass; seen: Seen; retryMoved?: string };

describe.skipIf(!enabled)("every write path has a class, and the class is what it does (real app, DB)", { timeout: 600_000 }, () => {
  let writes: MountedRoute[] = [];
  let D: SweepSide; let E: SweepSide;
  let node = "";
  let aiService: Awaited<ReturnType<typeof startFakeMessagesService>> | undefined;
  /** "METHOD /path" (and "tool:<name>" for the agent tools) -> what it did. */
  const observed = new Map<string, Observed>();
  const sendFailures: string[] = [];

  beforeAll(async () => {
    process.env.ONDEN_SECRET_KEY = SWEEP_SECRET_KEY;
    aiService = fakeAi = await startFakeMessagesService();
    process.env.ONDEN_AI_BASE_URL_OVERRIDE = aiService.url;
    process.env.ONDEN_PEER_TRANSPORT = "1";
    [D, E] = [await sideOf("wcD"), await sideOf("wcE")];
    PASSWORD_LOGINS.add(D.ownerExternalId);
    node = await localNodeId();
    writes = mountedRoutes(app, isWrite).filter((r) => !SKIP(r.path));
    await observeAll();
  }, 590_000);

  afterAll(async () => {
    workspaceSwitch.ws = "";
    delete process.env.ONDEN_SECRET_KEY; delete process.env.ONDEN_AI_BASE_URL_OVERRIDE; delete process.env.ONDEN_PEER_TRANSPORT;
    await aiService?.close();
  });

  it("listing: every mounted write route and every write agent tool has an entry, and every entry is a path that exists", () => {
    const routes = new Set(writes.map(keyOf));
    const tools = new Set(listTools().filter((t) => t.access === "write").map((t) => t.name));
    const unlisted = [...[...routes].filter((k) => k !== TOOL_GATEWAY && !(k in REGISTRY.routes)), ...[...tools].filter((t) => !(t in REGISTRY.tools)).map((t) => `tool ${t}`)];
    expect(unlisted, "a new write path: add it to spine/writePathClasses.json with the class it is (event+stamp needs no note; any other class says why)").toEqual([]);
    const gone = [...Object.keys(REGISTRY.routes).filter((k) => !routes.has(k)), ...Object.keys(REGISTRY.tools).filter((t) => !tools.has(t)).map((t) => `tool ${t}`)];
    expect(gone, "an entry of spine/writePathClasses.json names a path that is no longer there: remove it").toEqual([]);
    expect(routes.has(TOOL_GATEWAY), `${TOOL_GATEWAY} is the route that carries the agent tools`).toBe(true);
    expect(TOOL_GATEWAY in REGISTRY.routes, "the tool gateway has no entry of its own: its operations are the tools").toBe(false);
  });

  it("listing: an entry names one of the classes, a class other than event+stamp says why, and every entry of the registry is of a section that exists", () => {
    const sections = Object.entries(REGISTRY) as Array<[string, Record<string, Entry>]>;
    expect(sections.map(([s]) => s).sort()).toEqual(["boot", "browserBoot", "desktopBoot", "jobs", "outbox", "routes", "systemJobs", "tools"]);
    const bad: string[] = [];
    for (const [section, entries] of sections) {
      for (const [name, e] of Object.entries(entries)) {
        if (!VERIFIED.includes(e.seen)) bad.push(`${section} ${name}: seen "${String(e.seen)}" is not one of ${VERIFIED.join(", ")}`);
        if (!CLASSES.includes(e.class)) bad.push(`${section} ${name}: class "${e.class}" is not one of ${CLASSES.join(", ")}`);
        else if (e.class !== "event+stamp" && e.class !== "received" && !e.note?.trim()) bad.push(`${section} ${name}: class ${e.class} needs a note saying why`);
        else if (e.class === "received" && !e.note?.includes("RECEIVED_EVENTS")) bad.push(`${section} ${name}: a received path points at services/receivedEvents.ts RECEIVED_EVENTS in its note, and repeats none of it`);
      }
    }
    expect(bad).toEqual([]);
  });


  /** The request once with a key, what it recorded, then the same request with the same key again (a device of the own-node transport sends none) and whether that moved anything. */
  async function sendTwice(side: SweepSide, method: string, route: string, req: SweepRequest, device: boolean): Promise<Observed | string> {
    const key = randomUUID();
    const before = await standing(side.ws);
    const first = await send(side, method, route, req, device ? undefined : key);
    if (first.status < 200 || first.status >= 300) return `answered ${first.status} ${first.text.slice(0, 120)} (the request of the sweep no longer succeeds)`;
    const afterFirst = await standing(side.ws);
    const seen = await seenSince(side.ws, before, node);
    const result: Observed = { class: classOf(seen), seen };
    if (!device) {
      await send(side, method, route, req, key);
      const again = await standing(side.ws);
      const moved = (["head", "nextSeq", "stamps"] as const).filter((k) => again[k] !== afterFirst[k]).map((k) => `${k} ${afterFirst[k]} -> ${again[k]}`);
      if (moved.length) result.retryMoved = moved.join(", ");
    }
    return result;
  }

  /** Layer 2: send each path once (and its retry) and record what it did. The tests below read `observed` (tests run in a random order, so the sending is not one of them). */
  async function observeAll(): Promise<void> {
    // a received path (POST /api/peer/push) is not sent: a bundle of nothing new shows nothing, and the ending of the stamped tests (helpers/stampedEnding.ts) wants a second node for any bundle taken
    const swept = writes.filter((r) => (WRITE_CONTENT[keyOf(r)] && !NO_POSITIVE.some((e) => e.route === keyOf(r)) || INSTEAD[keyOf(r)]) && REGISTRY.routes[keyOf(r)]?.class !== "received");
    // The owner transfer goes last: after it D's caller is no longer the owner.
    for (const r of [...swept].sort((a, b) => Number(keyOf(a).includes("owner-transfer")) - Number(keyOf(b).includes("owner-transfer")))) {
      const side = ONE_PERSON.includes(keyOf(r)) ? E : D;
      const instead = INSTEAD[keyOf(r)];
      const fields = new Set([...(WRITE_CONTENT[keyOf(r)] ? fieldsUsed(WRITE_CONTENT[keyOf(r)]!) : []), ...(instead ? fieldsUsed((o) => [instead.req(o), ...(instead.before ?? []).map((b) => b.req(o))]) : [])]);
      const own = await buildSweepObjects(side, side === E ? "E" : "D", fields);
      for (const step of instead?.before ?? []) await send(side, step.method, step.route, step.req(own));
      const undo = await instead?.around?.(side, own);
      try {
      for (const raw of instead ? [instead.req(own)] : asList(WRITE_CONTENT[keyOf(r)]!(own, own))) {
        const req = await settled(side, r.method, r.path, raw);
        const tool = r.path === "/api/mcp/tools/:toolName" ? req.params?.toolName : undefined;
        const name = tool !== undefined ? `tool:${tool}` : keyOf(r);
        const device = await isDeviceRequest(side, req);
        const result = await sendTwice(side, r.method, r.path, req, device);
        if (typeof result === "string") { sendFailures.push(`${name}: ${result}`); continue; }
        observed.set(name, result);
      }
      const problem = await instead?.verify?.(side, own);
      if (problem) { sendFailures.push(`${keyOf(r)}: ${problem}`); observed.delete(keyOf(r)); }
      } finally { undo?.(); }
    }
    for (const extra of EXTRA_TOOLS) {
      const own = await buildSweepObjects(D, "D", new Set(extra.world));
      const result = await sendTwice(D, "POST", "/api/mcp/tools/:toolName", { params: { toolName: extra.tool }, json: await extra.args(D, own) }, false);
      if (typeof result === "string") sendFailures.push(`tool:${extra.tool}: ${result}`); else observed.set(`tool:${extra.tool}`, result);
    }
    await observeRuns();
    if (process.env.WRITE_PATH_DUMP) writeFileSync(process.env.WRITE_PATH_DUMP, JSON.stringify(Object.fromEntries(observed), null, 1));
  }

  /** Each of RUNS, once, in a world of its own; what it recorded is read the same way as a route's. */
  async function observeRuns(): Promise<void> {
    let n = 0;
    for (const r of RUNS) {
      const name = r.keys[0]!;
      try {
        const side = await sideOf(`wcR${n++}`);
        const own = await buildSweepObjects(side, "R", new Set<keyof SweepObjects>(r.world ?? []));
        const data = (await r.prepare?.({ side, own })) ?? {};
        await backgroundSettled();
        const before = await standing(side.ws);
        const ran = await r.run({ side, own, data });
        await backgroundSettled();
        const seen = await seenSince(side.ws, before, node);
        const problem = await r.verify?.({ side, own, data, ran });
        if (problem) { sendFailures.push(`${name}: ${problem}`); continue; }
        for (const key of r.keys) observed.set(key, { class: classOf(seen), seen });
      } catch (error) {
        sendFailures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  it("behaviour: the same Idempotency-Key sent again moves neither the event log's head, nor the clock's next number, nor the stamps", () => {
    expect(sendFailures, sendFailures.join("\n")).toEqual([]);
    expect(observed.size).toBeGreaterThan(150);
    const moved = [...observed].filter(([, o]) => o.retryMoved).map(([n, o]) => `${n}: ${o.retryMoved}`);
    expect(moved, "a retry with the same key must not append an event, take a sequence number or file a stamp").toEqual([]);
    // the property is only proved for the paths that took a key: a device of the own-node transport sends none (it answers a lost reply with its own turn codes)
    expect([...observed.values()].filter((o) => o.retryMoved === undefined).length).toBeGreaterThan(100);
  });

  it("behaviour: every path the sweep can send does what its entry says (the class is derived from the event log and the stamps, then compared)", () => {
    const failures: string[] = [];
    for (const [name, o] of observed) {
      const entry = entryOf(name);
      if (!entry) continue; // the listing test names it
      if (entry.class === "received") continue; // a bundle of nothing new changes nothing to see: named by the test below
      const shown = `events: ${o.seen.events.join(", ") || "none"}; stamps: ${o.seen.labels.join(", ") || "none"}`;
      if (!entry.notSeen) {
        if (entry.class !== o.class) failures.push(`${name}: registered ${entry.class}, but it did ${o.class} (${shown})`);
        continue;
      }
      // Its request shows only part of what the path does: it must not show MORE than the entry says, and the entry's reason goes when the request shows all of it.
      const mayEvent = entry.class === "event+stamp" || entry.class === "event-only", mayStamp = entry.class === "event+stamp" || entry.class === "stamp-only";
      if (o.seen.events.length > 0 && !mayEvent) failures.push(`${name}: registered ${entry.class}, but it wrote an event (${shown})`);
      if (o.seen.labels.length > 0 && !mayStamp) failures.push(`${name}: registered ${entry.class}, but it filed a stamp (${shown})`);
      if (o.class === entry.class) failures.push(`${name}: its request now shows everything the entry says: remove notSeen ("${entry.notSeen}")`);
    }
    // the labels a stamp is filed under are `<table>` or `<table>.<part>`: the table of each is one spine/syncClasses.json says is stamped
    const notStamped = [...observed].flatMap(([n, o]) => o.seen.labels.filter((l) => SYNC_CLASSES[l.split(".")[0]!]?.class !== "stamped").map((l) => `${n}: ${l}`));
    expect(notStamped, "a stamp was filed for a table that spine/syncClasses.json does not call stamped").toEqual([]);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("behaviour: a path that stamps a row and writes no event only changes what /api/sync never ships (RECEIVED_EVENTS says so, label by label)", () => {
    // A stamp-only path is copied to the other nodes (the stamp) and is never learned by this node's /api/sync clients (no event). That is only right for a
    // label whose readers use their own routes: services/receivedEvents.ts RECEIVED_EVENTS names those `notThroughSync`, with the route that reads them.
    const reaching = [...observed].filter(([name, o]) => o.class === "stamp-only" && !entryOf(name)?.finding).flatMap(([name, o]) =>
      o.seen.labels.filter((l) => !NOT_THROUGH_SYNC.has(l)).map((l) => `${name}: ${l}`));
    expect(reaching, "a stamp-only path changed a table the /api/sync delta ships: its clients never hear of the change").toEqual([]);
    // and the registry says the same of a stamp-only entry that was not run
    // ... and names the label (a RECEIVED_EVENTS key marked notThroughSync) it changes, not only the word
    expect(NOT_THROUGH_SYNC.size, "the labels RECEIVED_EVENTS marks notThroughSync, read from its source").toBeGreaterThan(5);
    const labels = [...NOT_THROUGH_SYNC];
    const unnamed = everyEntry()
      .filter(({ entry: e }) => e.class === "stamp-only" && e.seen === "static" && !e.notRun && !labels.some((l) => e.note?.includes(l)))
      .map(({ section, name }) => `${section} ${name}`);
    expect(unnamed, "an unrun stamp-only path names the label (a RECEIVED_EVENTS key marked notThroughSync) that says its readers use their own routes, or says why not (notRun)").toEqual([]);
  });

  it("behaviour: what the listing alone covers is named, so 'has an entry' is never read as 'was seen doing it'", () => {
    const unseenRoutes = Object.keys(REGISTRY.routes).filter((k) => !observed.has(k));
    const reasons = (k: string) => NO_POSITIVE.find((e) => e.route === k)?.reason ?? (REGISTRY.routes[k]?.class === "received" ? "a received path" : undefined);
    const unexplained = unseenRoutes.filter((k) => !reasons(k));
    expect(unexplained, "a route that was not sent: the sweep's request fails (NO_POSITIVE) or it is received").toEqual([]);
    // Every entry that was not run says (note) what its class was read from: the sections that are only listed need it for every class, event+stamp too.
    const bare = everyEntry().filter(({ section, entry: e }) => section !== "routes" && section !== "tools" && e.seen === "static" && !e.note?.trim()).map(({ section, name }) => `${section} ${name}`);
    expect(bare, "an entry that was not run needs a note: what its class was read from").toEqual([]);
    // a run names entries that exist
    const missing = RUNS.flatMap((r) => r.keys).filter((k) => !everyEntry().some((e) => e.observedAs === k));
    expect(missing, "RUNS names a key with no entry").toEqual([]);
  });

  it("behaviour: every entry says in `seen` how far it was checked, and that is what the run was (derived / partial / static)", () => {
    const wrong: string[] = [];
    for (const { section, name, observedAs, entry: e } of everyEntry()) {
      const ran = observed.has(observedAs);
      if (e.seen === "static" && ran) wrong.push(`${section} ${name}: seen static, but it was run: say derived (or partial, with notSeen)`);
      if (e.seen !== "static" && !ran) wrong.push(`${section} ${name}: seen ${e.seen}, but it was not run`);
      if (e.seen === "derived" && e.notSeen) wrong.push(`${section} ${name}: seen derived has notSeen: a partly seen path is partial`);
      if (e.seen === "partial" && !e.notSeen?.trim()) wrong.push(`${section} ${name}: seen partial needs notSeen: what the run did not show`);
      if (e.seen !== "partial" && e.notSeen) wrong.push(`${section} ${name}: notSeen belongs to a partial entry`);
      if (e.seen !== "static" && e.notRun) wrong.push(`${section} ${name}: notRun belongs to a static entry`);
      if (e.seen === "static" && !e.notRun?.trim()) wrong.push(`${section} ${name}: seen static needs notRun: why it was not run`);
    }
    expect(wrong, wrong.join("\n")).toEqual([]);
    // the number of paths whose class was derived: the claim "the class is what the path does" is made for these and only these
    const derived = everyEntry().filter(({ entry }) => entry.seen === "derived");
    expect(derived.length, "entries whose class was derived").toBeGreaterThan(190);
    expect(derived.length + everyEntry().filter(({ entry }) => entry.seen === "partial").length).toBe(observed.size);
  });

  /** The product source (not the tests), comments blanked: so a mention in a doc comment is not a call. */
  function productSources(): Array<{ file: string; text: string }> {
    const SRC = join(import.meta.dirname, "..");
    const found: Array<{ file: string; text: string }> = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, name.name);
        if (name.isDirectory()) { if (name.name !== "test" && name.name !== "node_modules") walk(path); continue; }
        if (!/\.ts$/.test(name.name) || /\.test\.ts$/.test(name.name)) continue;
        const text = blankComments(readFileSync(path, "utf8"));
        found.push({ file: path.slice(SRC.length + 1), text });
      }
    };
    walk(SRC);
    return found;
  }

  /** The text of the `{ … }` that starts at `from` (balanced; a string with a brace in it is not expected in a job's options). */
  function braced(text: string, from: number): string | null {
    if (text[from] !== "{") return null;
    let depth = 0;
    for (let i = from; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) return text.slice(from, i + 1);
    }
    return null;
  }

  it("listing: every periodic job started in product code has an entry under jobs, and every job entry is one that is started (a call, or an import of the function, written in a form this cannot read is red)", () => {
    const started = new Set<string>();
    const unreadable: string[] = [];
    for (const { file, text } of productSources()) {
      // the module that holds the function may only be imported by name, without `as` on startPeriodicJob: any other way in (`import * as`, a default import, `import()`,
      // `export … from`) hides the name from the scan below, so it is red
      let rest = text.replace(NAMED_IMPORT, (whole, names: string, from: string) => {
        if (!/backgroundJobs(\.js)?$/.test(from)) return "";
        if (/\bstartPeriodicJob\s+as\b/.test(names)) unreadable.push(`${file}: startPeriodicJob imported under another name (${whole.replace(/\s+/g, " ").slice(0, 80)})`);
        return "";
      });
      for (const m of rest.matchAll(/["'`][^"'`\n]*backgroundJobs(?:\.js)?["'`]/g)) unreadable.push(`${file}: the module of startPeriodicJob taken in another form (${m[0]})`);
      rest = rest.replace(/export function startPeriodicJob\b/g, "");
      for (const m of rest.matchAll(/\bstartPeriodicJob\b/g)) {
        const after = rest.slice(m.index! + m[0].length);
        const open = /^\(\s*(?=\{)/.exec(after);
        const options = open ? braced(after, open[0].length) : null;
        const name = options ? /\bname\s*:\s*"([^"]+)"/.exec(options)?.[1] : undefined;
        if (name === undefined) unreadable.push(`${file}: ${after.slice(0, 60).replace(/\s+/g, " ")}`);
        else started.add(name);
      }
    }
    expect(unreadable, "startPeriodicJob used in a form this test cannot read (it reads `import { startPeriodicJob } from \"…/backgroundJobs.js\"` and a call whose first argument is a literal { name: \"…\", … }): write it so, or teach the scan").toEqual([]);
    expect(started.size).toBeGreaterThan(10);
    expect([...started].filter((j) => !(j in REGISTRY.jobs)), "a periodic job that is new: add it to spine/writePathClasses.json under jobs").toEqual([]);
    expect(Object.keys(REGISTRY.jobs).filter((j) => !started.has(j)), "an entry under jobs names a job that is no longer started").toEqual([]);
  });

  it("listing: every outbox effect kind has an entry under outbox: the kinds recorded while loading, and the kinds every product file registers (a call written in a form this cannot read is red)", () => {
    const sources = productSources();
    // `const NAME = "literal"`: a kind given by a constant (ANCHOR_RECOVER_EFFECT, API_RUN_EFFECT, …)
    const constants = new Map<string, string>();
    for (const { text } of sources) for (const m of text.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*"([^"]+)"/g)) constants.set(m[1]!, m[2]!);
    const scanned = new Set<string>();
    const unreadable: string[] = [];
    for (const { file, text } of sources) {
      const rest = text.replace(NAMED_IMPORT, "").replace(/export function registerOutboxEffect\b/g, "");
      for (const m of rest.matchAll(/\bregisterOutboxEffect\b/g)) {
        const after = rest.slice(m.index! + m[0].length);
        const literal = /^(?:<[^>]*>)?\(\s*\{\s*kind\s*:\s*(?:"([^"]+)"|([A-Z][A-Z0-9_]*))/.exec(after);
        const kind = literal ? (literal[1] ?? constants.get(literal[2]!)) : undefined;
        if (kind !== undefined) scanned.add(kind);
        else if (OUTBOX_GENERIC_SITES.some((g) => g.file === file && after.startsWith(g.call))) continue;
        else unreadable.push(`${file}: ${after.slice(0, 50).replace(/\s+/g, " ")}`);
      }
    }
    expect(unreadable, "registerOutboxEffect called in a form this test cannot read (it reads `registerOutboxEffect({ kind: \"…\" | CONSTANT, … })`; a call that hands over a variable is listed in OUTBOX_GENERIC_SITES with the reason its kinds are still seen): write it so, or teach the scan").toEqual([]);
    const kinds = [...new Set([...REGISTERED_KINDS, ...scanned])].sort();
    expect(kinds.filter((k) => REGISTERED_KINDS.has(k) && !outboxEffectInstalled(k)), "a kind recorded but not in the registry").toEqual([]);
    expect(kinds.length, "the effects of the app and of the shipped modules").toBeGreaterThan(8);
    expect(kinds.filter((k) => !(k in REGISTRY.outbox)), "an outbox effect kind that is new: add it to spine/writePathClasses.json under outbox (what its perform writes, and the class)").toEqual([]);
    expect(Object.keys(REGISTRY.outbox).filter((k) => !kinds.includes(k)), "an entry under outbox names a kind that is no longer registered").toEqual([]);
  });

  /** What a start file takes from this package and then mentions beyond its import line (a call, an argument, an assignment, an array): each is a step of the start.
   *  Taken only by name (`import { x } from "./…"`, or `const { x } = await import("./…")`, or `const ns = await import("./…")` with `ns.x` used); any other form
   *  (`import * as`, a default import, `export … from`, an `import()` the list below does not name) is returned in `otherForms`, so it cannot go by unlisted. */
  function startMentions(text: string, allowedDynamic: ReadonlyArray<{ call: string; reason: string }> = []): { names: string[]; otherForms: string[] } {
    const otherForms: string[] = [];
    // `import "./x.js"`: no name to mention, the module runs when it loads. Listed under its own text, so the module a start file loads for its side effect has an entry
    const loaded = [...text.matchAll(/^\s*import\s*["'](\.[^"']*)["']/gm)].map((m) => `import "${m[1]}"`);
    const taken = new Set<string>();
    const local = (part: string) => part.trim().split(/\s+as\s+|\s*:\s*/).pop()!.trim();
    for (const m of text.matchAll(/\bimport\s+([^;]*?)\s+from\s*["'](\.[^"']*)["']/g)) {
      const clause = m[1]!.trim();
      if (!/^(?:type\s+)?\{[^}]*\}$/.test(clause)) otherForms.push(`import ${clause.slice(0, 40)} from "${m[2]}"`);
      else if (!clause.startsWith("type ")) for (const part of clause.slice(clause.indexOf("{") + 1, -1).split(",")) if (part.trim() && !part.trim().startsWith("type ")) taken.add(local(part));
    }
    for (const m of text.matchAll(/\bexport\s+(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s*from\s*["']\./g)) otherForms.push(m[0].replace(/\s+/g, " ").slice(0, 60));
    let body = text.replace(/\bimport\s+([^;]*?)\s+from\s*["'][^"']+["'];?/g, "").replace(/^\s*import\s*["'][^"']+["'];?/gm, "");
    const namespaces: string[] = [];
    body = body.replace(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*await\s+import\(\s*["'](\.[^"']*)["']\s*\)/g, (_w, names: string) => {
      for (const part of names.split(",")) if (part.trim()) taken.add(local(part));
      return "";
    }).replace(/\b(?:const|let|var)\s+(\w+)\s*=\s*await\s+import\(\s*["'](\.[^"']*)["']\s*\)/g, (_w, ns: string) => { namespaces.push(ns); return ""; });
    for (const m of body.matchAll(/\b(?:import|require)\s*\(/g)) {
      const snippet = body.slice(m.index!, m.index! + 80).replace(/\s+/g, " ");
      if (!allowedDynamic.some((a) => snippet.includes(a.call))) otherForms.push(snippet.slice(0, 50));
    }
    const members = new Set<string>();
    for (const ns of namespaces) for (const m of body.matchAll(new RegExp(`\\b${ns}\\.([A-Za-z_$][\\w$]*)`, "g"))) members.add(m[1]!);
    const mentioned = [...new Set([...[...taken].filter((n) => new RegExp(`(?<![\\w$])(?<![^.]\\.)${n.replace(/\$/g, "\\$")}(?![\\w$])`).test(body)), ...members])].sort();
    return { names: [...mentioned, ...loaded].sort(), otherForms };
  }

  const START_UNITS: Array<{ section: "boot" | "browserBoot" | "desktopBoot"; files: () => Array<{ file: string; text: string }>; exclude: readonly string[]; dynamic: ReadonlyArray<{ call: string; reason: string }> }> = [
    { section: "boot", files: () => productSources().filter((f) => f.file === "server.ts"), exclude: ["startPeriodicJob"], dynamic: [] },
    { section: "browserBoot", files: () => productSources().filter((f) => f.file === join("browser", "worker.ts") || f.file === join("browser", "prepareSnapshot.ts")), exclude: ["startPeriodicJob"], dynamic: [] },
    {
      section: "desktopBoot",
      files: () => ["serverEntry.mjs"].map((f) => ({ file: f, text: blankComments(readFileSync(join(import.meta.dirname, "../../../desktop/src", f), "utf8")) })),
      exclude: [],
      dynamic: [
        { call: "import(pathToFileURL(join(distDir, \"db.js\"))", reason: "the backend's own db.js: the pool this file queries (renewBeforeBoot, recordNodeState) and closes" },
        { call: "import(pathToFileURL(join(distDir, \"server.js\"))", reason: "server.js is the `boot` section's file" },
      ],
    },
  ];

  it("listing: every step a start file takes from this package (server.ts, the browser worker's start, the desktop's step before server.js) has an entry, and every entry is one it still takes", () => {
    for (const unit of START_UNITS) {
      const files = unit.files();
      expect(files.length, `${unit.section}: the start files are found`).toBeGreaterThan(0);
      const otherForms = files.flatMap((f) => startMentions(f.text, unit.dynamic).otherForms.map((o) => `${f.file}: ${o}`));
      expect(otherForms, `${unit.section}: a start file takes a function in a form the list cannot read (use \`import { name } from "./…"\`, or teach this scan)`).toEqual([]);
      const names = [...new Set(files.flatMap((f) => startMentions(f.text, unit.dynamic).names))].filter((n) => !unit.exclude.includes(n)).sort();
      expect(names.length, `${unit.section}: the steps`).toBeGreaterThan(3);
      const entries = REGISTRY[unit.section];
      expect(names.filter((n) => !(n in entries)), `a step a start file takes (called, handed on, assigned or listed): add it to spine/writePathClasses.json under ${unit.section}`).toEqual([]);
      expect(Object.keys(entries).filter((n) => !names.includes(n)), `an entry under ${unit.section} names a step no start file mentions any more`).toEqual([]);
    }
  });

  it("listing: every system job (spine/systemJobs.ts) has an entry, and what it declares agrees with the class: events only for the classes that write them", () => {
    const ids = Object.keys(SYSTEM_JOBS);
    expect(ids.filter((j) => !(j in REGISTRY.systemJobs)), "a system job that is new: add it to spine/writePathClasses.json under systemJobs").toEqual([]);
    expect(Object.keys(REGISTRY.systemJobs).filter((j) => !ids.includes(j)), "an entry under systemJobs names a job that is gone").toEqual([]);
    const disagree = Object.entries(REGISTRY.systemJobs).flatMap(([id, e]) => {
      const declared = (SYSTEM_JOBS as Record<string, { events: readonly string[] }>)[id]?.events.length ?? 0;
      const writesEvents = e.class === "event+stamp" || e.class === "event-only";
      return writesEvents === declared > 0 ? [] : [`${id}: registered ${e.class}, but it declares ${declared} event kind(s)`];
    });
    expect(disagree).toEqual([]);
  });

  it("control: a path that does not record its key is caught by the retry property, and passes again with the claim back", async () => {
    const route = "/api/nodes";
    const side = await sideOf("wcCtl");
    const own = await buildSweepObjects(side, "C", fieldsUsed(WRITE_CONTENT["POST /api/nodes"]!));
    const req = asList(WRITE_CONTENT["POST /api/nodes"]!(own, own))[0]!;
    session.claimsOff = true;
    try {
      const without = await sendTwice(side, "POST", route, req, false);
      expect(typeof without === "string" ? without : without.retryMoved, "with no claim, the same key sent again writes again").toMatch(/head .* -> /);
    } finally {
      session.claimsOff = false;
    }
    const withClaim = await sendTwice(side, "POST", route, req, false);
    expect(typeof withClaim === "string" ? withClaim : withClaim.retryMoved).toBeUndefined();
  });
});
