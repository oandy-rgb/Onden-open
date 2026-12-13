// realPostgresAlso: the centre's database is a real Postgres here (the way the owner's server runs); on PGlite the centre is a PGlite folder on disk.
// A label carried LATER than the device joined, realigned once, with TWO REAL PROCESSES over HTTP (own-node transport N3: proposal §2.11 last part, row 5 of §6;
// services/labelRealign.ts): a centre (server.ts through test/helpers/peerCentreEntry.ts) and the desktop app's own backend entry (packages/desktop/src/
// serverEntry.mjs, PGlite on disk), paired and joined the way the owner does it while neither carries the test label (spine/lateTestLabel.ts). Then both are
// stopped and started again as the version that carries it: each takes the label up as it starts (the rows it had then, ONDEN_TEST_LATE_ROWS, get genesis
// stamps), as a later version's migration would. One 「現在同步」 on the device, and on both:
//   - the row both had alike is one row, no conflict;
//   - the row whose two copies differed keeps both values, a conflict, the same on both;
//   - the row only one side had is on both, and the side that took it lists it (sync_labels);
//   - the device is not refused for the label its snapshot did not carry (A3), and the centre marks it realigned (served_labels);
// and the next exchange stores nothing. The databases are read straight once the processes are stopped (a PGlite folder belongs to its process).
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { buildDatabase } from "./helpers/databaseBuild.js";
import { Browser, centreEnvOf, freePort, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "./helpers/peerProcesses.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { LATE_TEST_LABEL } from "../spine/lateTestLabel.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const centreDb = `peerlate_${randomUUID().replaceAll("-", "").slice(0, 10)}_test`;
const urlOf = (database: string) => { const url = new URL(process.env.DATABASE_URL!); url.pathname = `/${database}`; return url.toString(); };
const SLOW = 900_000;

async function admin<T>(fn: (c: pg.Client) => Promise<T>, database?: string): Promise<T> {
  const c = new pg.Client({ connectionString: database ? urlOf(database) : process.env.DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;
/** Read a stopped node's database: the centre's Postgres, or a PGlite folder (opened with the extensions the backend opens it with, src/dbPglite.ts). */
async function readStopped<T>(where: { database: string } | { folder: string }, fn: (query: Query) => Promise<T>): Promise<T> {
  if ("database" in where) return admin((c) => fn(async (text, params) => (await c.query(text, params)).rows), where.database);
  const [{ PGlite }, { vector }, { pgcrypto }, { pg_trgm }] = await Promise.all([
    import("@electric-sql/pglite"), import("@electric-sql/pglite-pgvector"), import("@electric-sql/pglite/contrib/pgcrypto"), import("@electric-sql/pglite/contrib/pg_trgm")]);
  const db = new PGlite(where.folder, { extensions: { vector, pgcrypto, pg_trgm } });
  try { return await fn(async (text, params) => (await db.query(text, params)).rows as never); } finally { await db.close(); }
}

/** Between the device and the centre: the exchange steps pass only for the test's own 「現在同步」 (`allowOne` just before it), so the device's schedule
 *  (services/peerSchedule.ts) exchanges nothing in between (the gate answers it with a code it does not know, which stops it until an exchange by hand). */
class Proxy {
  server!: Server;
  port = 0;
  private tickets = 0;
  private admitted = false;
  allowOne() { this.tickets = 1; }
  closeGate() { this.tickets = 0; }
  constructor(private readonly target: number) {}
  async start() {
    this.server = createServer((req, res) => {
      const path = req.url ?? "";
      const step = ["/api/peer/have", "/api/peer/pull", "/api/peer/push"].includes(path);
      if (path === "/api/peer/have") { this.admitted = this.tickets > 0; this.tickets = 0; }
      if (step && !this.admitted) { res.writeHead(409, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "test_gate_closed" })); req.resume(); return; }
      const out = httpRequest({ host: "127.0.0.1", port: this.target, path, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      out.on("error", () => req.socket.destroy());
      req.pipe(out);
    });
    this.port = await new Promise<number>((ok) => this.server.listen(0, "127.0.0.1", () => ok((this.server.address() as { port: number }).port)));
  }
}

type Running = { proc: ChildProcess; log: string[] };

describe.skipIf(!isTestDatabase())("a label carried after the device joined, realigned between two processes over HTTP", () => {
  const procs: ChildProcess[] = [];
  const dirs: string[] = [];
  let proxy: Proxy;
  let centre: Browser, device: Browser;
  let centreEnv: NodeJS.ProcessEnv, deviceEnv: NodeJS.ProcessEnv;
  let centrePort: number, devicePort: number;
  let centreFolder: string;
  let layout: { root: string; data: string; pgdata: string };
  let centreProc: Running | null = null, deviceProc: Running | null = null;
  const stop = async (running: Running | null) => {
    if (!running || running.proc.exitCode !== null) return;
    const left = new Promise<void>((ok) => running.proc.once("exit", () => ok()));
    running.proc.kill("SIGTERM");
    await left;
  };
  /** The label, switched on with the rows this node had before it carried it; none: the version before the label. */
  const lateEnv = (rows?: { id: string; name: string }[]): NodeJS.ProcessEnv => rows ? { ONDEN_TEST_LATE_LABEL: "two-node-realign-test", ONDEN_TEST_LATE_ROWS: JSON.stringify(rows) } : {}; // the variables of spine/lateTestLabel.ts
  const startCentre = async (rows?: { id: string; name: string }[]) => {
    const env: NodeJS.ProcessEnv = { ...centreEnv, ...lateEnv(rows) };
    if (onPglite) { env.ONDEN_DB_DRIVER = "pglite"; env.ONDEN_PGLITE_DIR = centreFolder; delete env.ONDEN_PGLITE_SNAPSHOT; } else env.DATABASE_URL = urlOf(centreDb);
    const log: string[] = [];
    const proc = fork(join(here, "helpers/peerCentreEntry.ts"), [], { cwd: backendDir, env, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    centreProc = { proc, log };
    await waitForHealth(`http://127.0.0.1:${centrePort}`, proc, log);
  };
  const startDevice = async (rows?: { id: string; name: string }[]) => {
    const log: string[] = [];
    const proc = fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], {
      cwd: layout.data, env: { ...deviceEnv, ...lateEnv(rows) }, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    deviceProc = { proc, log };
    await waitForHealth(`http://127.0.0.1:${devicePort}`, proc, log);
  };
  const exchange = async () => {
    proxy.allowOne();
    const res = await device.call("/api/peer/hub/exchange", { method: "POST" }).finally(() => proxy.closeGate());
    expect(res.status, res.text).toBe(200);
    return res.json as { done: boolean; step?: string; code?: string; detail?: string; pulled?: { stored: number }; pushed?: { stored: number } };
  };
  const centreWhere = () => (onPglite ? { folder: centreFolder } : { database: centreDb });

  beforeAll(async () => {
    const parent = mkdtempSync(join(tmpdir(), "onden-peer-late-"));
    dirs.push(parent);
    centreFolder = join(parent, "centre");
    if (!onPglite) {
      await admin((c) => c.query(`CREATE DATABASE "${centreDb}"`));
      await admin((c) => buildDatabase(c), centreDb);
    }
    centrePort = await freePort();
    devicePort = await freePort();
    centreEnv = centreEnvOf(centrePort);
    const desktop = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> };
    const layoutOf = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => typeof layout; ensureDataDirs: (l: unknown) => void };
    layout = layoutOf.dataLayout(join(parent, "userData"));
    layoutOf.ensureDataDirs(layout);
    deviceEnv = {
      ...desktop.backendEnv({ layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: devicePort, origin: `http://127.0.0.1:${devicePort}`, timezone: "UTC" }),
      ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
    };
    // the version before the label: neither process carries it
    await Promise.all([startCentre(), startDevice()]);
    proxy = new Proxy(centrePort);
    await proxy.start();
    centre = new Browser(`http://127.0.0.1:${centrePort}`);
    device = new Browser(`http://127.0.0.1:${devicePort}`);
    await centre.signUp("owner@centre.test");
    await device.signUp("owner@device.test");
    // paired through the owner's phone and joined, as the owner does it (peerJoinTwoProcess proves each step of this)
    const made = await centre.call("/api/nodes", { method: "POST", body: { title: "Before the join", markdown: "x" } });
    expect(made.status, made.text).toBeLessThan(300);
    const hubUrl = `http://127.0.0.1:${proxy.port}`;
    const shown = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電" } });
    expect([shown.status, shown.json.state], shown.text).toEqual([200, "pairing"]);
    const requestId = new URL(shown.json.qr as string).searchParams.get("pair")!;
    const confirmed = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await centre.ticket("admit_node") } });
    expect(confirmed.status, confirmed.text).toBe(200);
    expect((await device.call("/api/peer/hub/collect", { method: "POST" })).json.state).toBe("added");
    const joined = await device.call("/api/peer/hub/join", { method: "POST" });
    expect(joined.status, joined.text).toBe(200);
    const first = await exchange();
    expect(first.done, JSON.stringify(first)).toBe(true);
  }, SLOW);

  afterAll(async () => {
    proxy?.server.close();
    for (const p of procs) if (p.exitCode === null) p.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    if (!onPglite) await admin((c) => c.query(`DROP DATABASE IF EXISTS "${centreDb}" WITH (FORCE)`));
  }, 120_000);

  it("after an upgrade that carries a new label, one exchange realigns it: alike stays one, different stays both, a row only one side had reaches the other and is listed there", async () => {
    // the joined device's record names the labels of the snapshot it joined from: not the test label
    await stop(centreProc); await stop(deviceProc);
    const served = await readStopped(centreWhere(), (query) => query<{ served_labels: string[]; peer_node: string }>(`SELECT served_labels, peer_node FROM sync_peers WHERE peer_role = 'device'`));
    expect(served).toHaveLength(1);
    expect(served[0]!.served_labels).toContain("content_nodes");
    expect(served[0]!.served_labels).not.toContain(LATE_TEST_LABEL);
    const deviceNode = served[0]!.peer_node;

    // the upgrade: each takes the label up as it starts, with the rows it had before
    const same = randomUUID(), differed = randomUUID(), onlyCentre = randomUUID(), onlyDevice = randomUUID();
    await startCentre([{ id: same, name: "貓" }, { id: differed, name: "狗" }, { id: onlyCentre, name: "樹" }]);
    await startDevice([{ id: same, name: "貓" }, { id: differed, name: "犬" }, { id: onlyDevice, name: "鳥" }]);
    const realigned = await exchange();
    expect(realigned.done, JSON.stringify(realigned)).toBe(true);
    const again = await exchange();
    expect(again.done, JSON.stringify(again)).toBe(true);
    expect([again.pulled?.stored, again.pushed?.stored]).toEqual([0, 0]);
    await stop(centreProc); await stop(deviceProc);

    const stateOf = (query: Query) => (async () => ({
      rows: await query<{ id: string; name: string }>(`SELECT id::text, name FROM ${LATE_TEST_LABEL} ORDER BY id`),
      stamps: await query<{ row_key: string; field: string; origin: string }>(`SELECT row_key, field, origin FROM sync_stamps WHERE table_name = $1 ORDER BY row_key, field`, [LATE_TEST_LABEL]),
      heads: await query<{ row_key: string; field: string; value: string }>(`SELECT row_key, field, value FROM sync_stamp_heads WHERE table_name = $1 ORDER BY row_key, field, value`, [LATE_TEST_LABEL]),
      listed: await query<{ label: string; peer_node: string; extra_rows: string[] }>(`SELECT label, peer_node, extra_rows FROM sync_labels ORDER BY label, peer_node`),
    }))();
    const c = await readStopped(centreWhere(), stateOf);
    const d = await readStopped({ folder: layout.pgdata }, stateOf);
    const centreNode = await readStopped(centreWhere(), async (query) => (await query<{ node_id: string }>(`SELECT node_id FROM sync_node WHERE singleton`))[0]!.node_id);

    // the same rows, values, stamps and heads on both
    expect(d.rows).toEqual(c.rows);
    expect(d.stamps).toEqual(c.stamps);
    expect(d.heads).toEqual(c.heads);
    expect(c.rows.map((r) => r.id)).toEqual([same, differed, onlyCentre, onlyDevice].sort());
    expect(c.rows.find((r) => r.id === same)!.name).toBe("貓");
    expect(c.rows.find((r) => r.id === onlyCentre)!.name).toBe("樹");
    expect(c.rows.find((r) => r.id === onlyDevice)!.name).toBe("鳥");
    // alike: no head beside it; different from the start: the other genesis value kept beside the one shown (both values on both)
    expect(c.heads.filter((h) => h.row_key === same)).toEqual([]);
    const shownDiffered = c.rows.find((r) => r.id === differed)!.name;
    expect([shownDiffered, ...c.heads.filter((h) => h.row_key === differed && h.field === "name").map((h) => h.value)].sort()).toEqual(["犬", "狗"].sort());
    // every stamp of the label is a genesis one: nothing was written by the realign itself
    expect(new Set(c.stamps.map((s) => s.origin))).toEqual(new Set(["genesis"]));
    // each side lists the row the other had
    expect(c.listed).toEqual([{ label: LATE_TEST_LABEL, peer_node: deviceNode, extra_rows: [onlyDevice] }]);
    expect(d.listed).toEqual([{ label: LATE_TEST_LABEL, peer_node: centreNode, extra_rows: [onlyCentre] }]);
    // the centre marked the label realigned for the device: A3 asks it from now on
    const after = await readStopped(centreWhere(), (query) => query<{ served_labels: string[] }>(`SELECT served_labels FROM sync_peers WHERE peer_role = 'device'`));
    expect(after[0]!.served_labels).toContain(LATE_TEST_LABEL);
  }, SLOW);
});
