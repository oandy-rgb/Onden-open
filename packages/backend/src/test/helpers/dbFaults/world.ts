// The processes of the database-fault test (dbFaults.integration.test.ts): a centre (the backend's server.ts through peerCentreEntry.ts) on a database of
// its own on the real Postgres of DATABASE_URL, and the owner's desktop devices (packages/desktop/src/serverEntry.mjs, PGlite on disk), each paired and
// joined to the centre the way the owner does it (peerJoinTwoProcess proves each step). The centre can be killed (SIGKILL: no shutdown, a transaction cut
// wherever it was) and started again on the same database, port and folder; whether it is still running is asked after every fault.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDatabase } from "../databaseBuild.js";
import { quotedIdentifier, urlOfDatabase, withServer } from "../distSim/nodeDatabaseNames.js";
import { Browser, centreEnvOf, freePort, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "../peerProcesses.js";
import { onDatabase } from "./postgresFaults.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../../../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

export type Running = { proc: ChildProcess; log: string[] };

export const tail = (log: string[], chars = 4000) => log.join("").split("\n").filter((l) => l.length < 2000).join("\n").slice(-chars);
export const idOf = (json: { id?: string; node?: { id?: string } }) => json.id ?? json.node!.id!;

/** A process's way of ending, for a message: "running", "exit 1", "signal SIGKILL". */
export const exitOf = (p: ChildProcess) => (p.exitCode !== null ? `exit ${p.exitCode}` : p.signalCode ? `signal ${p.signalCode}` : "running");

export class Centre {
  /** `dbfault_<seconds since 1970>_<random>_test`: the time lets a later run drop what a crashed one left (dropStaleFaultDatabases). */
  readonly database = `dbfault_${Math.floor(Date.now() / 1000)}_${randomUUID().replaceAll("-", "").slice(0, 8)}_test`;
  readonly folder: string;
  port = 0;
  running: Running | null = null;
  /** Every process this centre has been, oldest first (their logs say what happened before a restart). */
  readonly lives: Running[] = [];
  browser!: Browser;
  private env!: NodeJS.ProcessEnv;
  constructor(parent: string) { this.folder = join(parent, "centre"); }

  async create(): Promise<void> {
    await dropStaleFaultDatabases();
    await withServer((c) => c.query(`CREATE DATABASE ${quotedIdentifier(this.database)}`));
    await onDatabase(this.database, (c) => buildDatabase(c));
    this.port = await freePort();
    // the backup store (git.ts STORE) is <cwd>/content: each centre writes its own, in the test's folder
    mkdirSync(this.folder, { recursive: true });
    this.env = {
      ...centreEnvOf(this.port), DATABASE_URL: urlOfDatabase(this.database), TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
      // a request that cannot get a connection says so in 5 s instead of 10: the outage is the test's, the wait is not what it measures
      PG_CONNECT_TIMEOUT_MS: "5000",
    };
    delete this.env.ONDEN_DB_DRIVER;
    delete this.env.ONDEN_PGLITE_SNAPSHOT;
    await this.start();
    this.browser = new Browser(`http://127.0.0.1:${this.port}`);
  }

  async start(): Promise<void> {
    const log: string[] = [];
    const proc = fork(join(here, "../peerCentreEntry.ts"), [], { cwd: this.folder, env: this.env, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    this.running = { proc, log };
    this.lives.push(this.running);
    await waitForHealth(`http://127.0.0.1:${this.port}`, proc, log);
  }

  /** SIGKILL: what a power cut or the OOM killer does, mid-transaction or not. */
  async kill(): Promise<void> {
    const r = this.running;
    if (!r || r.proc.exitCode !== null || r.proc.signalCode !== null) return;
    const left = new Promise<void>((ok) => r.proc.once("exit", () => ok()));
    r.proc.kill("SIGKILL");
    await left;
  }

  alive(): boolean { return !!this.running && this.running.proc.exitCode === null && this.running.proc.signalCode === null; }

  async drop(): Promise<void> {
    for (const life of this.lives) if (life.proc.exitCode === null && life.proc.signalCode === null) life.proc.kill("SIGKILL");
    await withServer((c) => c.query(`DROP DATABASE IF EXISTS ${quotedIdentifier(this.database)} WITH (FORCE)`)).catch(() => undefined);
  }
}

/** The databases of runs that ended more than an hour ago without dropping theirs (a killed runner): no session on them, made before that hour. A run of now, on
 *  this server or another runner's, is never older than its own timeout and holds sessions while it runs. */
async function dropStaleFaultDatabases(): Promise<void> {
  const hourAgo = Math.floor(Date.now() / 1000) - 3600;
  await withServer(async (c) => {
    const rows = (await c.query<{ datname: string; sessions: string }>(
      `SELECT d.datname, (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname)::text AS sessions FROM pg_database d WHERE d.datname LIKE 'dbfault\\_%\\_test'`)).rows;
    for (const { datname, sessions } of rows) {
      // dbfault_<seconds>_<random>_test; an older name without the time (before it was added) is dropped once idle
      const made = Number(datname.split("_")[1]);
      if (Number(sessions) === 0 && (!Number.isInteger(made) || made < hourAgo)) await c.query(`DROP DATABASE IF EXISTS ${quotedIdentifier(datname)} WITH (FORCE)`);
    }
  });
}

export class Device {
  port = 0;
  running: Running | null = null;
  browser!: Browser;
  joined = false;
  /** The pairing the device shows: its request and the six digits the owner types on the centre. */
  private pairing: { requestId: string; code: string } | null = null;
  private env!: NodeJS.ProcessEnv;
  private layout!: { root: string; data: string };
  constructor(readonly name: string, private readonly parent: string) {}

  async create(): Promise<void> {
    this.port = await freePort();
    const desktop = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> };
    const layoutOf = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => { root: string; data: string }; ensureDataDirs: (l: unknown) => void };
    const parent = mkdtempSync(join(this.parent, `${this.name}-`));
    this.layout = layoutOf.dataLayout(join(parent, "userData"));
    layoutOf.ensureDataDirs(this.layout);
    this.env = {
      ...desktop.backendEnv({ layout: this.layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: this.port, origin: `http://127.0.0.1:${this.port}`, timezone: "UTC" }),
      ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
    };
    const log: string[] = [];
    const proc = fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], { cwd: this.layout.data, env: this.env, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    this.running = { proc, log };
    await waitForHealth(`http://127.0.0.1:${this.port}`, proc, log);
    this.browser = new Browser(`http://127.0.0.1:${this.port}`);
    await this.browser.signUp(`owner@${this.name}.test`);
  }

  /** Pair with the centre through the owner's phone and join (the device's own first open makes nothing: the join is its first content). Throws with what
   *  stopped it; the caller tries again after the centre is back. */
  async join(centre: Centre): Promise<void> {
    const hubUrl = centre.browser.base;
    const hub = (await this.browser.call("/api/peer/hub")).json as { state: string };
    if (hub.state === "none") {
      const shown = await this.browser.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: this.name } });
      if (shown.status !== 200) throw new Error(`pair: ${shown.status} ${shown.text}`);
      this.pairing = { requestId: new URL(shown.json.qr as string).searchParams.get("pair")!, code: shown.json.code as string };
    }
    if ((await this.browser.call("/api/peer/hub")).json.state === "pairing") {
      // the owner types the six digits on the phone; when that did not go through (the centre's database went away) they type them again. A confirmation whose
      // answer was lost may have gone through: the device's collect tells
      let notConfirmed = "";
      if (this.pairing) {
        const ticket = await centre.browser.ticket("admit_node").catch((e: Error) => { notConfirmed = `ticket: ${e.message.slice(0, 120)}`; return null; });
        const confirmed = ticket ? await centre.browser.call(`/api/peer/pair/${this.pairing.requestId}/confirm`, { method: "POST", body: { code: this.pairing.code }, headers: { "x-onden-fresh-proof": ticket } }) : null;
        if (confirmed && confirmed.status !== 200) notConfirmed = `confirm: ${confirmed.status} ${confirmed.text.slice(0, 120)}`;
      }
      const collected = await this.browser.call("/api/peer/hub/collect", { method: "POST" });
      if (collected.json?.state !== "added") throw new Error(`collect: ${collected.status} ${collected.text.slice(0, 120)}${notConfirmed ? ` (${notConfirmed})` : ""}`);
    }
    if ((await this.browser.call("/api/peer/hub")).json.state === "added") {
      const joined = await this.browser.call("/api/peer/hub/join", { method: "POST" });
      if (joined.status !== 200) throw new Error(`join: ${joined.status} ${joined.text}`);
    }
    const state = (await this.browser.call("/api/peer/hub")).json.state;
    if (state !== "joined") throw new Error(`after the join the device says ${state}`);
    this.joined = true;
  }

  /** One 「現在同步」: its report. */
  async exchange(): Promise<{ done: boolean; step?: string; code?: string; pulled?: { stored: number }; pushed?: { stored: number } }> {
    const res = await this.browser.call("/api/peer/hub/exchange", { method: "POST" });
    if (res.status !== 200) return { done: false, step: "http", code: String(res.status) };
    return res.json;
  }

  alive(): boolean { return !!this.running && this.running.proc.exitCode === null && this.running.proc.signalCode === null; }

  stop(): void { if (this.alive()) this.running!.proc.kill("SIGKILL"); }
}

/** A folder for one run's processes, removed by `cleanUp`. */
export function runFolder(): { parent: string; cleanUp: () => void } {
  const parent = mkdtempSync(join(tmpdir(), "onden-db-faults-"));
  return { parent, cleanUp: () => rmSync(parent, { recursive: true, force: true }) };
}
