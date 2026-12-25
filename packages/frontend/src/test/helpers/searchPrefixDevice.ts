// The browser-version device the searchPrefix*.metamorphic.integration.test.ts files share (the files are one suite, split so that
// they can run at once). What the suite is about and how the device is built: properties/searchPrefix.metamorphic.integration.test.ts.
import { afterAll, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

let WS = "";
let USER: { id: string; email: string; name: string } | null = null;
const ORIGIN = "http://localhost";
vi.mock("../../../../backend/src/db", async (original) => ({ ...await original<Record<string, unknown>>(), getWorkspaceId: async () => WS }));
vi.mock("../../../../backend/src/auth", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (USER ? { user: USER } : null)) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

import { CLIENT_PROTOCOL, CLIENT_PROTOCOL_HEADER } from "@onden/markdown";
import { shorterFindsAtLeastWhatLongerFound, graphemesOf, type SearchNote, type SearchWorld, type FoundRow } from "../../../../markdown/src/test/helpers/searchMetamorphic.js";
import { RealBackendWorld } from "./realBackendWorld";
import { tabContext, type Tab } from "./tabWorld";

/** One case boots a whole device (about half a second alone, two under load): the runs are capped at this, whatever PROPS_RUNS says; the report prints "capped by maxRuns". */
export const MAX_RUNS = 150;
/** The first-paint device is the same boot without the idle wait: fewer runs are enough for the same relation. */
export const FIRST_PAINT_RUNS = 60;
export const TIMEOUT = 60 * 60_000;
const realSetTimeout = globalThis.setTimeout;

type App = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
type Query = <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
type Actor = { id: string };
// Not `new URL(`…${file}.ts`, import.meta.url)`: Vite reads that as an asset URL and breaks on a file name with a slash.
const BACKEND_SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../backend/src");
const backendPath = (file: string): string => `${BACKEND_SRC}/${file}.ts`;
const backend = <T,>(file: string): Promise<T> => import(/* @vite-ignore */ backendPath(file)) as Promise<T>;
let app: App | undefined;
let q: Query;
let serverSearch: (workspaceId: string, query: string, actor: Actor, limit: number) => Promise<Array<{ id: string }>>;
let sessionActor: (user: { id: string; email: string; name: string }, workspaceId: string) => Promise<Actor>;
let awaitAllDispatchers: () => Promise<void>;

/** The database, the backend app and sql.js for the file that calls it; `enabled` is that file's own database gate. */
export function browserDeviceForFile(enabled: boolean): void {
  beforeAll(async () => {
    if (!enabled) return;
    // The browser version's backend: portable engine (ILIKE), as in PGlite. (A real Postgres with pgroonga would otherwise pick pgroonga.)
    process.env.ONDEN_SEARCH_ENGINE = "portable";
    const db = await backend<{ q: Query; migrate: () => Promise<void> }>("db");
    q = db.q;
    if (process.env.ONDEN_DB_DRIVER === "pglite") {
      const { useMigrationSource } = await backend<{ useMigrationSource: (source: () => Promise<Array<{ version: string; sql: string }>>) => void }>("dbMigrations");
      const dbFile = backendPath("db").replace(/^\/@fs/, "");
      useMigrationSource(async () => {
        const [fs, path] = await Promise.all([import("node:fs/promises"), import("node:path")]);
        const dir = path.join(path.dirname(dbFile), "../db/migrations");
        const names = (await fs.readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
        return Promise.all(names.map(async (name) => ({ version: name.replace(/\.sql$/, ""), sql: await fs.readFile(path.join(dir, name), "utf-8") })));
      });
      await db.migrate();
    }
    const present = (await q<{ t: string | null }>(`SELECT to_regclass('public.schema_migrations')::text AS t`)).rows[0]?.t;
    if (!present) return;
    app = (await backend<{ app: App }>("app")).app;
    serverSearch = (await backend<{ searchNodes: typeof serverSearch }>("services/nodeSearch")).searchNodes;
    sessionActor = (await backend<{ actorForSession: typeof sessionActor }>("services/actors")).actorForSession;
    awaitAllDispatchers = (await backend<{ awaitAllDispatchers: () => Promise<void> }>("services/dispatcherQueue")).awaitAllDispatchers;
    await (await import("sql.js")).default();
  }, 120_000);
  afterAll(async () => {
    if (enabled && app) await (await backend<{ pool: { end(): Promise<void> } }>("db")).pool.end().catch(() => {});
  });
}

async function direct(method: string, path: string, json?: unknown): Promise<{ status: number; text: string }> {
  const headers = { origin: ORIGIN, "X-Onden-Expected-User": USER!.id, [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL), ...(json !== undefined ? { "content-type": "application/json" } : {}) };
  const res = await app!.request(path, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined });
  return { status: res.status, text: await res.text() };
}

const macrotask = () => new Promise<void>((resolve) => setImmediate(resolve));
const realDelay = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));

/** Run the device until `promise` settles: storage requests complete, the wire is answered, time moves when nothing else can. */
async function drive<T>(w: RealBackendWorld, promise: Promise<T>): Promise<T> {
  let settled = false;
  let idle = 0;
  promise.then(() => { settled = true; }, () => { settled = true; });
  for (let step = 0; step < 4000; step++) {
    await macrotask();
    if (settled) return promise;
    const stored = w.idb.io.shift();
    if (stored) { tabContext.run(stored.tab as Tab, stored.run); continue; }
    await macrotask();
    if (settled) return promise;
    if (w.idb.io.length) continue;
    const open = w.backend.inflight[0];
    if (open) { await w.backend.respond(open, "deliver"); idle = 0; continue; }
    if (++idle < 4) { await realDelay(1); continue; }
    idle = 0;
    await vi.advanceTimersByTimeAsync(1000);
  }
  throw new Error("drive: the operation never finished");
}

// ── the browser-version device ───────────────────────────────────────────────

export type Device = SearchWorld & {
  w: RealBackendWorld;
  /** The server's engine behind the route, asked as the route's service. */
  serverEngine(query: string): Promise<number[]>;
  /** This device's own index (localCopy.search) over the mirror the boot filled. */
  localEngine(query: string): Promise<number[]>;
  /** The whole outcome of `searchNotes` (the offline flags included). */
  outcome(query: string): Promise<{ rows: Array<{ index: number }>; offline: boolean; bodiesMayBeMissing: boolean }>;
  /** Whether the query went to the wire. */
  asked(query: string): Promise<boolean>;
  bodiesInMirror(): Promise<number>;
};

/** `settled`: wait for the bodies (the world checks they are all in the local copy). Otherwise stop right after the first paint. */
export async function openDevice(notes: SearchNote[], { settled }: { settled: boolean }): Promise<Device> {
  WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Search prefix metamorphic', $1) RETURNING id::text`, [`mr-search-${randomUUID()}`])).rows[0]!.id;
  USER = { id: `user-${randomUUID()}`, email: `owner-${randomUUID()}@example.test`, name: "Owner" };
  // The first person to sign in to an empty workspace is its owner.
  const first = await direct("GET", "/api/bootstrap?bodies=none");
  if (first.status !== 200) throw new Error(`sign-in failed: ${first.status} ${first.text}`);
  const spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
  const ids: string[] = notes.map(() => randomUUID());
  for (const [at, note] of notes.entries()) {
    const made = await direct("POST", "/api/nodes", { id: ids[at], title: note.title, markdown: note.body, source_type: "manual", node_type: "content", space_id: spaceId });
    if (made.status !== 201) throw new Error(`creating note ${at} failed: ${made.status} ${made.text}`);
  }
  // What a save starts after it answers (derived work) must be done before anything is searched.
  await awaitAllDispatchers();
  const actor = await sessionActor(USER, WS);
  const w = new RealBackendWorld(app!, { userId: USER.id, origin: ORIGIN });
  w.install();
  const tab = await w.createTab("device", `dev-${USER.id}`);
  // Imported in the tab's registry (createTab ended with its modules; nothing has reset the registry since).
  // The app registers its modules when it loads; a workspace that lists its modules asks that registry (shellFeatures).
  await import("../../modules");
  const { searchNotes } = await import("../../lib/data/noteSearch");
  const run = <T,>(fn: () => Promise<T>): Promise<T> => drive(w, tabContext.run(tab, fn));
  await run(() => tab.mods.syncEngine.boot());
  const mirrorBodies = async (): Promise<number> => {
    let have = 0;
    for (const [at, note] of notes.entries()) {
      const stored = await run(() => tab.mods.localDb.getStoredBody(ids[at]!));
      if ((stored ?? "") === note.body && (note.body !== "" || stored !== null)) have++;
    }
    return have;
  };
  if (settled) {
    // The idle slot (1.2 s of page time) fetches the bodies; the offline download follows. Time passes while the wire is answered.
    await run(() => new Promise<void>((resolve) => setTimeout(resolve, 30_000)));
    const have = await mirrorBodies();
    const held = tab.mods.appStore.getAppState().data.nodes.filter((n) => ids.includes(n.id)).length;
    if (have !== notes.length || held !== notes.length) throw new Error(`the world is not settled: ${have} of ${notes.length} bodies in the local copy, ${held} notes in the page mirror`);
  }
  const indexOf = (id: string): number => ids.indexOf(id);
  const device: Device = {
    w,
    async search(query) {
      const before = w.backend.handled.length;
      const outcome = await run(() => searchNotes(query));
      const wire = w.backend.handled.slice(before).filter((h) => h.path.startsWith("/api/nodes/search"));
      const fromServer = new Set<string>(wire.flatMap((h) => (h.status === 200 ? (JSON.parse(h.reply) as Array<{ id: string }>).map((row) => row.id) : [])));
      return outcome.rows.flatMap((row): FoundRow[] => {
        const index = indexOf(row.id);
        if (index < 0) return [];
        return [{ index, source: "titleRanges" in row ? "fuzzy" : fromServer.has(row.id) ? "server" : "local" }];
      });
    },
    async outcome(query) {
      const outcome = await run(() => searchNotes(query));
      return { rows: outcome.rows.map((row) => ({ index: ids.indexOf(row.id) })), offline: outcome.offline, bodiesMayBeMissing: outcome.bodiesMayBeMissing };
    },
    async asked(query) {
      const before = w.backend.handled.length;
      await run(() => searchNotes(query));
      return w.backend.handled.slice(before).some((h) => h.path.startsWith("/api/nodes/search"));
    },
    async serverEngine(query) { return (await serverSearch(WS, query, actor, 30)).map((hit) => indexOf(hit.id)).filter((at) => at >= 0).sort((a, b) => a - b); },
    async localEngine(query) { return (await run(() => tab.mods.localDb.searchNodes(query))).map((hit) => indexOf(hit.id)).filter((at) => at >= 0).sort((a, b) => a - b); },
    bodiesInMirror: mirrorBodies,
  };
  return device;
}
export const closeDevice = (device: Device): void => { device.w.uninstall(); };

/** Both the server's engine and the device's index read a query as all-precomposed or all-decomposed; text that mixes both spellings inside one word is found by neither. */
export const MIXED = "text that mixes precomposed and decomposed spellings inside one word (documented)";
export const mixedSpelling = (text: string): boolean => text !== text.normalize("NFC") && text !== text.normalize("NFD");

/** One walk (MR-S1) over a fixed corpus, on a device that is settled or has only painted. */
async function walk(notes: SearchNote[], fragment: string, settled: boolean): Promise<void> {
  const device = await openDevice(notes, { settled });
  try {
    const verdict = await shorterFindsAtLeastWhatLongerFound(device, { notes, fragment: graphemesOf(fragment), home: { note: 0, field: "body" }, swap: "嗨" });
    if (verdict !== null) throw new Error(typeof verdict === "string" ? verdict : `skipped: ${verdict.skipped}`);
  } finally { closeDevice(device); }
}

// Exported under names of their own: the plain ones are taken by other helpers (dup:names).
export { walk as walkFixedCorpus };
