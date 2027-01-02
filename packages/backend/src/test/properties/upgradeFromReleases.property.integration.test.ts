// realPostgresAlso: the server's database is a real Postgres here (the way the owner's server runs); on PGlite it is a PGlite folder on disk.
// Upgrading a random workspace an earlier release made with its own program (issue #3357 row 216), for each of the last three releases (helpers/releaseTree.ts).
// The story of one release, with real processes over HTTP:
//   1. the release's server, on an empty database, is filled by random steps (helpers/upgradeWorkspace.ts); the release's desktop app joins it, and both
//      sides go on writing without exchanging;
//   2. one side is upgraded (the seed picks: the server as the owner updates it first, or the desktop app first): today's program starts on the same data,
//      and every row of every table the release had is there unchanged, as are the uploaded files (what a migration of the upgrade declares with
//      `-- drill: allows` may differ, scripts/drillInvariants.ts);
//   3. one old and one new exchange: with another sync data shape it is refused and neither side changes; with the same one it goes through;
//   4. the other side is upgraded the same way, the exchange goes through, and both sides hold the same notes, properties, tags, tasks, attachments and history.
// One run takes one release (the seed picks it); a long run (PROPS_RUNS set, the weekly `test:props:long`) takes all of them.
// Replay: PROPS_SEED=<n> ONDEN_UPGRADE_FROM=<release> (both in a red run's message). A red run writes its steps to test-results/traces/upgrade-<release>-<seed>.json;
// ONDEN_UPGRADE_TRACE=<that file> runs those steps without the generator. ONDEN_UPGRADE_FROM=<commit>[,…] picks the releases.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { type Dirent, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { declarations } from "../../../scripts/drillInvariants.js";
import { openPglite } from "../../dbPglite.js";
import { DERIVED_PER_NODE_COLUMNS } from "../../spine/snapshotTables.js";
import { SYNC_DATA_SHAPE_VERSION } from "../../spine/syncDataShape.js";
import { liveNodeSql } from "../../spine/nodeSql.js";
import { sha256Hex } from "../../utils.js";
import { PROPS_SEED as seed } from "../../../../../scripts/lib/testSeed.mjs";
import { buildDatabase } from "../helpers/databaseBuild.js";
import { makeRng } from "../helpers/distSim/rng.js";
import { Browser, centreAddressOf, centreEnvOf, onAFreePort, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "../helpers/peerProcesses.js";
import { releasesUnderTest, releaseTree, REPOSITORY, type ReleaseTree } from "../helpers/releaseTree.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { INCLUDE_KNOWN } from "../helpers/propsConfig.js";
import { applySteps, emptyModel, generateSteps, STEP_KINDS, type Ids, type Step } from "../helpers/upgradeWorkspace.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../../..");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const urlOf = (database: string) => { const url = new URL(process.env.DATABASE_URL!); url.pathname = `/${database}`; return url.toString(); };
const SLOW = 900_000;
const STEPS = 40; // before the devices part; each side then writes a quarter as many of its own
// One release a run (which one, the seed says), all of them in a long run (PROPS_RUNS set) or when ONDEN_UPGRADE_FROM names them.
const named = releasesUnderTest();
const releases = process.env.PROPS_RUNS || process.env.ONDEN_UPGRADE_FROM ? named : [named[seed % named.length]!];

/** This checkout, in the shape of an earlier release's tree. */
const today: ReleaseTree = { root: REPOSITORY, backend: backendDir, desktopSrc: resolve(backendDir, "../desktop/src"), file: (path) => join(REPOSITORY, path) };

async function admin<T>(fn: (c: pg.Client) => Promise<T>, database?: string): Promise<T> {
  const c = new pg.Client({ connectionString: database ? urlOf(database) : process.env.DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

// ── what a database holds ─────────────────────────────────────────────────────────────────────────────────────────

type Query = (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
/** Every row of every table, as JSON text per column. */
type Held = Map<string, Record<string, string>[]>;

async function held(query: Query): Promise<Held> {
  await query("SET TIME ZONE 'UTC'"); // two sides are compared as text
  const tables = (await query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).rows;
  const out: Held = new Map();
  for (const { table_name } of tables) {
    const rows = (await query(`SELECT to_jsonb(t) AS row FROM "${table_name as string}" t`)).rows;
    out.set(table_name as string, rows.map((r) => Object.fromEntries(Object.entries(r.row as object).map(([k, v]) => [k, JSON.stringify(v)]))));
  }
  return out;
}

const canonical = (row: Record<string, string>, columns: string[]) => columns.map((c) => `${c}=${row[c]}`).join(" · ");

/** The rows of `before` that are gone or changed and the rows that are new, per table, over the columns `before` has. */
function changes(before: Held, after: Held, tables: string[], ignored: (table: string, column: string) => boolean): string[] {
  const out: string[] = [];
  for (const table of tables) {
    const rows = before.get(table) ?? [];
    const later = after.get(table);
    if (!later) { out.push(`${table}: the table is gone`); continue; }
    const columns = Object.keys(rows[0] ?? later[0] ?? {}).filter((c) => !ignored(table, c)).sort();
    const left = new Map<string, number>();
    for (const row of later) left.set(canonical(row, columns), (left.get(canonical(row, columns)) ?? 0) + 1);
    for (const row of rows) {
      const key = canonical(row, columns);
      const n = left.get(key) ?? 0;
      if (n) left.set(key, n - 1);
      else out.push(`${table}: gone or changed: ${key.slice(0, 600)}`);
    }
    for (const [key, n] of left) if (n) out.push(`${table}: new (${n}): ${key.slice(0, 600)}`);
  }
  return out;
}

/** Tables whose rows a start of the server writes by itself: who is signed in and how often it was asked. */
const OPERATIONAL = new Set(["schema_migrations", "session", "rate_limits"]);
/** The names a migration may declare (`-- drill: allows <name>`) and the columns each then lets differ. A declaration of another name allows nothing here
 *  until it is given its columns: the run goes red and says what changed. */
const DECLARED_COLUMNS: Record<string, [string, string]> = {
  "note-bodies": ["content_nodes", "markdown"],
  "note-titles": ["content_nodes", "title"],
};

/** Columns the first start of a new program writes by itself, to note work it did: the views of notes with two versions are worked out once under a new
 *  merge rule, and the rule noted (migration 327). The views it changes are not rows of this comparison: the workspaces filled here have none. */
const NOTED_BY_A_START: ReadonlyArray<readonly [string, string]> = [["sync_node", "shown_views_rule"]];

/** A table a migration took apart, read back out of the tables its rows went to: it is compared like the rest, row by row. */
const TAKEN_APART: Record<string, { by: string; from: (after: Held) => Record<string, string>[] }> = {
  // 344: an upload is a media_files row with its note as the one claim, a page the server made is a generated_media row
  media_uploads: {
    by: "344_media_catalog",
    from: (after) => {
      const claimed = new Map((after.get("media_claims") ?? []).map((c) => [`${c.workspace_id} ${c.filename}`, c.node_id!]));
      const uploads = (after.get("media_files") ?? []).filter((f) => f.origin === JSON.stringify("upload"));
      return [
        ...uploads.map((f) => ({ ...f, node_id: claimed.get(`${f.workspace_id} ${f.filename}`) ?? "null" })),
        ...(after.get("generated_media") ?? []).map((g) => ({ ...g, released_at: "null" })),
      ];
    },
  },
};

function expectUpgradedAsDeclared(before: Held, after: Held): void {
  const had = new Set(before.get("schema_migrations")!.map((r) => r.version));
  const applied = after.get("schema_migrations")!.filter((r) => !had.has(r.version)).map((r) => JSON.parse(r.version!) as string);
  const allowed = [...declarations(join(backendDir, "db/migrations"), applied).keys()].map((name) => DECLARED_COLUMNS[name]).filter(Boolean);
  const tables = [...before.keys()].filter((t) => !OPERATIONAL.has(t));
  const readBack = Object.entries(TAKEN_APART).filter(([, { by }]) => applied.includes(by)).map(([table, { from }]) => [table, from(after)] as const);
  expect(changes(before, new Map([...after, ...readBack]), tables, (table, column) => [...allowed, ...NOTED_BY_A_START].some(([t, c]) => t === table && c === column)), `upgraded with ${applied.join(", ") || "no migration"}`).toEqual([]);
}

/** The live notes whose links a start has still to work out. It does that without being waited for (server.ts, deriveStaleNoteLinks), so a database is compared
 *  only once none is left. A device that joined by snapshot has all of them left until its next start: #3627, pinned in receivedDerivation.integration. */
const UNDERIVED = `SELECT count(*)::int AS n FROM note_link_index i JOIN content_nodes s ON s.id = i.note_id WHERE i.stale AND ${liveNodeSql("s")}`;

/** What two of the owner's devices must hold alike (notes, tags being notes, properties, tags on notes, task and view references, history, the bytes of bodies),
 *  and the columns each device keeps of its own (snapshotTables.json `derived`, the one list) or that never leave it. */
const SHARED_TABLES = ["content_nodes", "node_attributes", "node_tags", "note_versions", "blobs", "function_refs", "sync_stamp_heads"];
const NEVER_SENT: Record<string, string[]> = { blobs: ["created_at"], content_nodes: ["deleted_by_event_id", "anchor_form"] };
const perDevice = (table: string, column: string) => DERIVED_PER_NODE_COLUMNS[table]?.[column] !== undefined || !!NEVER_SENT[table]?.includes(column);

/** The uploaded files of a backend whose working folder is `cwd`, as `name sha256`. */
function uploaded(cwd: string): string[] {
  const folder = join(cwd, "content/media");
  if (!existsSync(folder)) return [];
  return (readdirSync(folder, { recursive: true, withFileTypes: true }) as Dirent[]).filter((entry) => entry.isFile())
    .map((entry) => `${entry.name} ${sha256Hex(readFileSync(join(entry.parentPath, entry.name)))}`).sort();
}

/** KNOWN, pinned in test/attachmentInOtherVersion.integration.test.ts (#3574): a file named only by a version a note does not show (the other side of an undecided conflict) is not
 *  copied to the device. Those names: in a body head, in no note body and no property. PROPS_INCLUDE_KNOWN=1 asks for them too. */
function onlyInOtherVersions(rows: Held): Set<string> {
  const namesIn = (table: string, column: string) => new Set((rows.get(table) ?? []).flatMap((row) => row[column]?.match(/[0-9a-f]{32}\.[a-z0-9]+/g) ?? []));
  const current = new Set([...namesIn("content_nodes", "markdown"), ...namesIn("node_attributes", "value")]);
  return new Set([...namesIn("sync_stamp_heads", "value")].filter((name) => !current.has(name)));
}

// ── the story ─────────────────────────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!isTestDatabase())("a workspace an earlier release made, upgraded to today's program", () => {
  const procs: ChildProcess[] = [];
  const dirs: string[] = [];
  const databases: string[] = [];

  const stop = async (proc: ChildProcess) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const left = new Promise<void>((ok) => proc.once("exit", () => ok()));
    proc.kill("SIGTERM");
    await left;
  };
  const start = async (args: [entry: string, argv: string[]], cwd: string, env: NodeJS.ProcessEnv, port: number) => {
    const log: string[] = [];
    const proc = fork(args[0], args[1], { cwd, env, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    await waitForHealth(`http://127.0.0.1:${port}`, proc, log);
    return { proc, log };
  };

  afterAll(async () => {
    for (const p of procs) await Promise.race([stop(p), new Promise((r) => setTimeout(r, 10_000))]);
    for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
    for (const database of databases) await admin((c) => c.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`));
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it.each(releases.map((r) => [r.commit.slice(0, 9), r] as const))("from %s: every row as it was, and old and new devices exchange", async (name, release) => {
    const scratch = mkdtempSync(join(tmpdir(), "onden-upgrade-"));
    dirs.push(scratch);
    const old = releaseTree(release, scratch);
    const oldShape = Number(/SYNC_DATA_SHAPE_VERSION = (\d+)/.exec(readFileSync(old.file("packages/backend/src/spine/syncDataShape.ts"), "utf8"))![1]);

    // the steps: made by the seed, or read from the trace of an earlier red run
    const rng = makeRng(seed);
    const model = emptyModel();
    const trace: { first: "server" | "device"; before: Step[]; centre: Step[]; device: Step[] } = process.env.ONDEN_UPGRADE_TRACE
      ? JSON.parse(readFileSync(process.env.ONDEN_UPGRADE_TRACE, "utf8"))
      : (() => {
          const before = generateSteps(rng, model, STEPS);
          // each side then goes on from its own copy of the same workspace, with names of its own
          const centre = generateSteps(rng, structuredClone(model), Math.ceil(STEPS / 4), "c-");
          const device = generateSteps(rng, structuredClone(model), Math.ceil(STEPS / 4), "d-");
          return { first: rng.chance(0.5) ? "server" as const : "device" as const, before, centre, device };
        })();

    try {
      // ── the release's server and desktop app ──
      const centreCwd = join(scratch, "centre");
      mkdirSync(centreCwd);
      // each port is chosen by its process's first start, and kept: the two know each other by these addresses from the pairing on
      let centrePort = 0;
      let devicePort = 0;
      const centreEnv: NodeJS.ProcessEnv = { ...centreEnvOf(centrePort), ONDEN_TEST_DISABLE_PEER_SCHEDULE: "1" };
      delete centreEnv.ONDEN_PGLITE_SNAPSHOT;
      const database = `upgrade_${randomUUID().replaceAll("-", "").slice(0, 10)}_test`;
      const pgdata = join(centreCwd, "pgdata");
      if (onPglite) Object.assign(centreEnv, { ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: pgdata });
      else {
        await admin((c) => c.query(`CREATE DATABASE "${database}"`));
        databases.push(database);
        // as an install of that release did: its schema.sql, then its own newer migrations
        await admin((c) => buildDatabase(c, true, old.file("packages/backend/db")), database);
        centreEnv.DATABASE_URL = urlOf(database);
      }
      const startCentre = (tree: ReleaseTree) => start(
        [join(tree.backend, "src/test/helpers/peerCentreEntry.ts"), []], centreCwd, { ...centreEnv, TSX_TSCONFIG_PATH: join(tree.backend, "tsconfig.json") }, centrePort);

      const desktopOf = async (tree: ReleaseTree) => ({
        backend: await import(pathToFileURL(join(tree.desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> },
        layout: await import(pathToFileURL(join(tree.desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => { data: string; pgdata: string }; ensureDataDirs: (l: unknown) => void },
      });
      const oldDesktop = await desktopOf(old);
      const layout = oldDesktop.layout.dataLayout(join(scratch, "device"));
      oldDesktop.layout.ensureDataDirs(layout);
      const secrets = { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") };
      const startDevice = async (tree: ReleaseTree) => {
        const { backend } = await desktopOf(tree);
        const env = {
          ...backend.backendEnv({ layout, secrets, backendPort: devicePort, origin: `http://127.0.0.1:${devicePort}`, timezone: "UTC" }),
          ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, ONDEN_TEST_DISABLE_PEER_SCHEDULE: "1", TSX_TSCONFIG_PATH: join(tree.backend, "tsconfig.json"),
        };
        return start([join(tree.desktopSrc, "serverEntry.mjs"), [join(tree.backend, "src")]], layout.data, env, devicePort);
      };

      const firstCentre = await onAFreePort((port) => {
        centrePort = port;
        Object.assign(centreEnv, centreAddressOf(port));
        return startCentre(old);
      });
      let server = firstCentre.started;
      const centre = new Browser(`http://127.0.0.1:${centrePort}`);
      const ids: Ids = { notes: [], tags: [] };
      // the desktop app makes its database while the server is being filled
      const [firstDesktop] = await Promise.all([
        onAFreePort((port) => { devicePort = port; return startDevice(old); }),
        centre.signUp("owner@centre.test").then(() => applySteps(centre, trace.before, ids)),
      ]);
      let desktop = firstDesktop.started;
      const device = new Browser(`http://127.0.0.1:${devicePort}`);
      await device.signUp("owner@device.test");

      // paired through the owner's phone and joined, as the owner does it (peerJoinTwoProcess proves each step of this)
      const shown = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl: centre.base, name: "筆電" } });
      expect(shown.status, shown.text).toBe(200);
      const requestId = new URL(shown.json.qr as string).searchParams.get("pair")!;
      const confirmed = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await centre.ticket("admit_node") } });
      expect(confirmed.status, confirmed.text).toBe(200);
      expect((await device.call("/api/peer/hub/collect", { method: "POST" })).json.state).toBe("added");
      const joined = await device.call("/api/peer/hub/join", { method: "POST" });
      expect(joined.status, joined.text).toBe(200);

      const exchange = async () => {
        const res = await device.call("/api/peer/hub/exchange", { method: "POST" });
        expect(res.status, res.text).toBe(200);
        return res.json as { done: boolean; step?: string; code?: string };
      };
      expect(await exchange()).toMatchObject({ done: true });
      // the owner closes the desktop app and opens it again, as it was: that start works out the links of what it joined with (UNDERIVED), while the server goes on
      await stop(desktop.proc);
      [desktop] = await Promise.all([startDevice(old), applySteps(centre, trace.centre, { notes: [...ids.notes], tags: [...ids.tags] })]);
      await applySteps(device, trace.device, { notes: [...ids.notes], tags: [...ids.tags] });
      await stop(server.proc);
      await stop(desktop.proc);

      // ── what each held, and holds once upgraded ──
      const onDisk = async <T>(folder: string, read: (query: Query) => Promise<T>) => {
        const db = await openPglite({ dataDir: folder });
        try { return await read((sql) => db.query(sql) as ReturnType<Query>); } finally { await db.close(); }
      };
      const centreRead = <T>(read: (query: Query) => Promise<T>) => (onPglite ? onDisk(pgdata, read) : admin((c) => read((sql) => c.query(sql)), database));
      const deviceRead = <T>(read: (query: Query) => Promise<T>) => onDisk(layout.pgdata, read);
      const centreSide = { cwd: centreCwd, start: startCentre, read: centreRead, held: () => centreRead(held) };
      const deviceSide = { cwd: layout.data, start: startDevice, read: deviceRead, held: () => deviceRead(held) };
      type Side = typeof centreSide;
      const underived = (side: Side) => side.read(async (query) => Number((await query(UNDERIVED)).rows[0]!.n));
      /** `tree`'s program runs on the side's data until no link is left to work out. A PGlite folder is read only between runs, so it is run again while any is. */
      const runUntilDerived = async (side: Side, tree: ReleaseTree) => {
        for (let run = 1; ; run++) {
          const { proc } = await side.start(tree);
          await new Promise((r) => setTimeout(r, 300 * run));
          await stop(proc);
          const left = await underived(side);
          if (!left) return;
          expect(run, `${left} notes still have their links to work out`).toBeLessThan(5);
        }
      };

      // the run means something: the workspace holds each kind of thing the upgrade is checked over
      const filled = await centreSide.held();
      for (const table of [...SHARED_TABLES.filter((t) => t !== "sync_stamp_heads"), "domain_events"]) expect(filled.get(table)?.length ?? 0, table).toBeGreaterThan(0);
      expect(uploaded(centreSide.cwd).length, "uploaded files").toBeGreaterThan(0);
      expect(uploaded(deviceSide.cwd).length, "uploaded files on the device").toBeGreaterThan(0);

      /** Today's program starts on the side's data and stops: everything is as it was. */
      const upgrade = async (side: Side) => {
        if (await underived(side)) await runUntilDerived(side, old); // what the old program had still to do is not the upgrade's change
        const [rows, files] = [await side.held(), uploaded(side.cwd)];
        await runUntilDerived(side, today);
        expectUpgradedAsDeclared(rows, await side.held());
        expect(uploaded(side.cwd), "uploaded files").toEqual(files);
      };
      const [upgraded, left] = trace.first === "server" ? [centreSide, deviceSide] : [deviceSide, centreSide];
      await upgrade(upgraded);

      // ── one old, one new ──
      const before = { centre: await centreSide.held(), device: await deviceSide.held() };
      [server, desktop] = await Promise.all([startCentre(upgraded === centreSide ? today : old), startDevice(upgraded === deviceSide ? today : old)]);
      const mixed = await exchange();
      const what = `${trace.first} upgraded first; old data shape ${oldShape}, today ${SYNC_DATA_SHAPE_VERSION}`;
      if (oldShape === SYNC_DATA_SHAPE_VERSION) expect(mixed, what).toMatchObject({ done: true });
      else expect(mixed, what).toMatchObject({ done: false, code: "bundle_data_shape" });
      await stop(server.proc);
      await stop(desktop.proc);
      if (oldShape !== SYNC_DATA_SHAPE_VERSION) {
        expect(changes(before.device, await deviceSide.held(), SHARED_TABLES, () => false), `${what}: the refused exchange changed the device`).toEqual([]);
        expect(changes(before.centre, await centreSide.held(), SHARED_TABLES, () => false), `${what}: the refused exchange changed the server`).toEqual([]);
      }

      // ── both new ──
      const startToday = (side: Side) => side.start(today);
      const [, first] = await Promise.all([upgrade(left), startToday(upgraded)]);
      const second = await startToday(left);
      [server, desktop] = upgraded === centreSide ? [first, second] : [second, first];
      // twice: what one side merged in the first exchange reaches the other in the second
      expect(await exchange(), what).toMatchObject({ done: true });
      expect(await exchange(), what).toMatchObject({ done: true });
      await stop(server.proc);
      await stop(desktop.proc);
      expect(changes(await centreSide.held(), await deviceSide.held(), SHARED_TABLES, perDevice), "the two sides differ").toEqual([]);
      const onDevice = uploaded(deviceSide.cwd);
      const missing = INCLUDE_KNOWN ? new Set<string>() : onlyInOtherVersions(await deviceSide.held());
      expect(onDevice, "uploaded files on the device").toEqual(uploaded(centreSide.cwd).filter((f) => onDevice.includes(f) || !missing.has(f.split(" ")[0]!)));
    } catch (error) {
      // where CI uploads a run's results from (ignored by git); not the run's temporary folder, which is removed with the run
      const file = join(REPOSITORY, "test-results/traces", `upgrade-${name}-${seed}.json`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(trace, null, 1));
      (error as Error).message = `release ${name}, seed ${seed} (replay: PROPS_SEED=${seed} ONDEN_UPGRADE_FROM=${name}, or add ONDEN_UPGRADE_TRACE=${file})\n${(error as Error).message}`;
      throw error;
    }
  }, SLOW);

  it("the steps of a run reach every kind of step", () => {
    const kinds = new Set(generateSteps(makeRng(seed), emptyModel(), 600).map((s) => s.k));
    expect([...STEP_KINDS].filter((k) => !kinds.has(k)), `seed ${seed}`).toEqual([]);
  });
});
