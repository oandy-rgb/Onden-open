// realPostgresAlso: the centre's database is a real Postgres here (the way the owner's server runs), and a centre killed mid-push recovers the way Postgres does.
// A DEVICE (OR ITS CENTRE) KILLED IN THE MIDDLE OF JOINING OR EXCHANGING, at a point chosen by a seed (owner 2026-12-14, after the first real-device join: a join
// that failed left a device that took writes, and the retry met a database that was no longer empty). Two real processes over HTTP, as in peerJoinTwoProcess
// and peerExchangeTwoProcess: a centre (server.ts through helpers/peerCentreEntry.ts, restartable on its database: a real Postgres, or a PGlite folder) and
// the desktop app's own backend entry (packages/desktop/src/serverEntry.mjs, PGlite on disk), with a proxy between them per device. A process dies either at
// a statement of its own database work (helpers/chaosSql.ts: SIGKILL, or the PGlite engine stopping and the process ending without closing it), or by a
// SIGKILL from here at a point of the conversation (a request held, an answer held, a stream stalled after N pages, a random moment).
//
// JOIN (each run a fresh device, paired, then killed while it joins; started again): it either finishes on the next press, or it is back to a clean empty
// database that waits for the join (readiness `ready: true, waiting: true`, nothing held, none of the centre's notes), never a half-filled one; while the join
// runs no write is taken and the readiness answer is `join_in_progress`; the press after the restart joins, takes no second snapshot when the first one was
// in, and the device then holds what the centre holds (the snapshot digests are equal, and so are those of the earlier versions: a kill after the notes were
// in and before their earlier versions all were leaves those `join_history_arriving` until that press, and the exchanges after the join bring the rest:
// services/peerJoin.ts joinHub); the centre lists one entry per device, each synced; a person who
// starts over with a new folder instead leaves one entry that says `joining` and is removed.
// EXCHANGE (one joined device; each run writes on both sides, then one 「現在同步」 with a kill on either side): after the killed side starts again, exchanging
// until nothing moves ends with both sides holding every write once (no write lost, none twice) and equal digests, with no refusal that repeats.
//
//   CHAOS_SEED=<n>            the seed (a new one each run when unset; printed, and every failure prints the command that replays it)
//   CHAOS_JOIN_RUNS=<n>       how many join runs (default 1), CHAOS_EXCHANGE_RUNS=<n> how many exchange runs (default 2)
//   CHAOS_ONLY=join:<i>|exchange:<i>   only that run of the seed (what a replay command names); the others of its kind are skipped
//   CHAOS_BULK_KB=<n>         how much text the centre holds before the joins (default 6000 KiB: two pages of a snapshot)
// The nightly run (npm run test:kill-chaos) asks for more runs of each; a pull request's full suite runs the defaults.
import { seedFrom } from "./helpers/propsConfig.js";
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
import { Browser, centreEnvOf, ExchangeGate, freePort, GATE_CLOSED, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "./helpers/peerProcesses.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { AcceptedTexts } from "./helpers/historyKeeps.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const chaosSql = pathToFileURL(join(here, "helpers/chaosSql.ts")).href;
/** Every backend process of this file answers the stored-form check over IPC (helpers/canonicalStoreIpc.ts), asked at the end of the exchange runs. */
const canonicalIpc = pathToFileURL(join(here, "helpers/canonicalStoreIpc.ts")).href;
/** Storing every unit again as it reads changes nothing on that process's database (helpers/canonicalStoreCore.ts): the stored form is a function of what it holds. */
async function expectCanonicalStore(proc: ChildProcess, who: string): Promise<void> {
  const id = randomUUID();
  const answer = await new Promise<{ rows: number; units: number; total: number; problems: string[]; error?: string }>((resolve, reject) => {
    const on = (m: unknown) => { const a = m as { type?: string; id?: string }; if (a?.type === "canonical-store:answer" && a.id === id) { proc.off("message", on); resolve(m as never); } };
    proc.on("message", on);
    setTimeout(() => { proc.off("message", on); reject(new Error(`${who}: no answer to the stored-form check`)); }, 120_000).unref();
    proc.send({ type: "canonical-store:check", id });
  });
  if (answer.error) throw new Error(`${who}: the stored-form check failed: ${answer.error}`);
  expect(answer.problems, `${who}: storing every unit again as it reads (${answer.units} units of ${answer.rows} rows) changed the database`).toEqual([]);
  console.log(`[kill-chaos] ${who}: stored form checked over ${answer.units} units of ${answer.rows} rows`);
}
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const centreDb = `peerchaos_${randomUUID().replaceAll("-", "").slice(0, 10)}_test`;
const urlOf = (database: string) => { const url = new URL(process.env.DATABASE_URL!); url.pathname = `/${database}`; return url.toString(); };
const SLOW = 1_800_000;

const SEED = seedFrom("CHAOS_SEED");
const JOIN_RUNS = Number(process.env.CHAOS_JOIN_RUNS ?? 1);
const EXCHANGE_RUNS = Number(process.env.CHAOS_EXCHANGE_RUNS ?? 2);
const ONLY = process.env.CHAOS_ONLY ?? null;
const BULK_KB = Number(process.env.CHAOS_BULK_KB ?? 6000);
/** How many runs of `kind` this process walks: CHAOS_ONLY=<kind>:<i> walks as far as run i, whatever the count of runs says. */
const runsOf = (kind: string, runs: number) => {
  const only = ONLY?.match(new RegExp(`^${kind}:(\\d+)$`));
  return only ? Number(only[1]) + 1 : runs;
};
const replay = (only: string) =>
  `CHAOS_SEED=${SEED} CHAOS_ONLY=${only} CHAOS_BULK_KB=${BULK_KB} ${onPglite ? "ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test" : "DATABASE_URL=<a _test database>"} npx vitest run src/test/peerKillChaos.integration.test.ts`;

/** A small seeded generator (mulberry32): the same seed, the same runs. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]! };
}
const runSeed = (kind: string, i: number) => (SEED ^ Math.imul(i + 1, 0x9e3779b1) ^ (kind === "join" ? 0x1234567 : 0x7654321)) >>> 0;

async function admin<T>(fn: (c: pg.Client) => Promise<T>, database?: string): Promise<T> {
  const c = new pg.Client({ connectionString: database ? urlOf(database) : process.env.DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What helpers/chaosSql.ts reads (ONDEN_TEST_CHAOS). */
type Chaos = { marks?: { name: string; match: string }[]; kill?: { match: string; nth?: number; when?: "before" | "afterCommit"; how?: "sigkill" | "engine"; armed?: boolean } };
/** The statements of a join a kill aims at (spine/stampedImport.ts). */
const SQL = { begin: "INSERT INTO sync_join", page: "UPDATE sync_join SET page_hashes", done: "UPDATE sync_join SET state = 'done'" } as const;
const PAGE_MARK: Chaos["marks"] = [{ name: "page", match: SQL.page }];

// ── processes ───────────────────────────────────────────────────────────────────────────────────────────────────────

type Running = { proc: ChildProcess; log: string[] };
const exited = (r: Running, ms = 60_000) => r.proc.exitCode !== null || r.proc.signalCode !== null ? Promise.resolve(true)
  : new Promise<boolean>((ok) => { const t = setTimeout(() => ok(false), ms); r.proc.once("exit", () => { clearTimeout(t); ok(true); }); });
const stopClean = async (r: Running | null) => {
  if (!r || r.proc.exitCode !== null || r.proc.signalCode !== null) return;
  const left = exited(r);
  r.proc.kill("SIGTERM");
  if (!await left) { r.proc.kill("SIGKILL"); await exited(r); }
};
const killNow = async (r: Running | null) => {
  if (!r || r.proc.exitCode !== null || r.proc.signalCode !== null) return;
  const left = exited(r);
  r.proc.kill("SIGKILL");
  await left;
};
const tail = (r: Running | null) => (r?.log.join("") ?? "").split("\n").filter((l) => l.length < 2000).join("\n").slice(-4000);
const marksOf = (r: Running, name: string) => (r.log.join("").match(new RegExp(`\\[chaos\\] mark ${name} `, "g")) ?? []).length;
const killFired = (r: Running) => r.log.join("").includes("[chaos] kill ");
async function untilMarks(r: Running, name: string, n: number, ms = 120_000) {
  const end = Date.now() + ms;
  while (marksOf(r, name) < n) {
    if (Date.now() > end || r.proc.exitCode !== null) throw new Error(`no mark ${name} ${n} (saw ${marksOf(r, name)}):\n${tail(r)}`);
    await pause(100);
  }
}

// ── the proxy: one per device, so the centre sees each device at an address of its own (X-Real-IP, as nginx sets it) ─────────────────────────

type Action =
  | { kind: "hold"; then: () => Promise<void> } // the request never reaches the centre; `then` runs, then the connection goes
  | { kind: "cutRequest"; after: number; then: () => Promise<void> } // the centre gets the first `after` bytes, then `then`, then the connection goes
  | { kind: "holdAnswer"; then: () => Promise<void> } // the centre answers; the device never hears it
  | { kind: "stall"; afterLines: number; then: () => Promise<void> } // the answer stops after `afterLines` lines (a snapshot: the hello and N pages)
  | { kind: "during"; then: () => Promise<void> } // passed on; `then` runs while the centre works on it
  | { kind: "delivered"; then: () => Promise<void> }; // the answer reaches the device whole, then `then` runs

/** Between a device and the centre: exchanges pass only while the test asks for one (ExchangeGate). One action per path, used once. */
class Proxy {
  server!: Server;
  port = 0;
  private actions = new Map<string, Action>();
  readonly gate = new ExchangeGate();
  readonly passed: string[] = [];
  readonly fired: string[] = [];
  constructor(private readonly target: () => number, private readonly address: string) {}
  on(path: string, action: Action) { this.actions.set(path, action); }
  clear() { this.actions.clear(); }
  async start() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => void this.handle(req, res, Buffer.concat(chunks)).catch(() => req.socket.destroy()));
    });
    this.port = await new Promise<number>((ok) => this.server.listen(0, "127.0.0.1", () => ok((this.server.address() as { port: number }).port)));
  }
  private async handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, body: Buffer) {
    const path = req.url ?? "";
    if (!this.gate.lets(path)) {
      res.writeHead(409, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: GATE_CLOSED }));
      return;
    }
    const action = this.actions.get(path);
    if (action) this.actions.delete(path);
    if (action?.kind === "hold") { this.fired.push(`hold ${path}`); await action.then().catch(() => undefined); req.socket.destroy(); return; }
    this.passed.push(path);
    const headers = { ...req.headers, "content-length": String(body.length), "x-real-ip": this.address };
    const out = httpRequest({ host: "127.0.0.1", port: this.target(), path, method: req.method, headers });
    out.on("error", () => req.socket.destroy());
    if (action?.kind === "cutRequest") {
      await new Promise<void>((ok) => out.write(body.subarray(0, action.after), () => ok()));
      this.fired.push(`cutRequest ${path}`);
      await action.then().catch(() => undefined);
      out.destroy(); req.socket.destroy();
      return;
    }
    out.end(body);
    if (action?.kind === "during") { this.fired.push(`during ${path}`); void action.then().catch(() => undefined); }
    out.on("response", (answer) => {
      if (action?.kind === "holdAnswer") {
        answer.resume();
        answer.on("end", () => { this.fired.push(`holdAnswer ${path}`); void action.then().catch(() => undefined).finally(() => req.socket.destroy()); });
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      let lines = 0;
      let stalled = false;
      answer.on("data", (chunk: Buffer) => {
        if (stalled) return;
        if (action?.kind === "stall") {
          for (let at = 0; at < chunk.length; at++) {
            if (chunk[at] !== 10) continue;
            lines += 1;
            if (lines === action.afterLines) {
              res.write(chunk.subarray(0, at + 1));
              stalled = true;
              answer.pause();
              this.fired.push(`stall ${path} ${action.afterLines}`);
              void action.then().catch(() => undefined).finally(() => { answer.destroy(); req.socket.destroy(); });
              return;
            }
          }
        }
        res.write(chunk);
      });
      answer.on("end", () => {
        if (stalled) return;
        res.end();
        if (action?.kind === "delivered") { this.fired.push(`delivered ${path}`); void action.then().catch(() => undefined); }
      });
      answer.on("error", () => req.socket.destroy());
    });
  }
}

const idOf = (json: { id?: string; node?: { id?: string } }) => json.id ?? json.node!.id!;
/** What a snapshot of a side says (GET /api/snapshot, the owner with a fresh confirmation): the manifest's digest, what its history part adds up to (the
 *  earlier versions: `history.digests`), and its notes (id → title, markdown, deleted). A side whose earlier versions are still arriving makes no snapshot. */
async function snapshotOf(who: Browser): Promise<{ digest: unknown; history: unknown; notes: Map<string, { title: string; markdown: string; deleted: boolean }>; rows: number }> {
  const res = await who.call("/api/snapshot", { headers: { "x-onden-fresh-proof": await who.ticket("snapshot_export") } });
  expect(res.status, res.text.slice(0, 500)).toBe(200);
  let digest: unknown = null, history: unknown = null;
  const notes = new Map<string, { title: string; markdown: string; deleted: boolean }>();
  let rows = 0;
  for (const text of res.text.split("\n")) {
    if (!text.trim()) continue;
    const message = JSON.parse(text) as { kind: string; digest?: unknown; history?: { digests?: unknown }; page?: { items: Array<{ kind: string; table: string; values?: Record<string, unknown> }> } };
    if (message.kind === "manifest") { digest = message.digest; history = message.history?.digests ?? null; }
    if (message.kind === "error") throw new Error(`the snapshot stopped: ${text}`);
    for (const item of message.page?.items ?? []) {
      if (item.kind !== "row") continue;
      rows += 1;
      if (item.table !== "content_nodes") continue;
      const v = item.values!;
      if (notes.has(String(v.id))) throw new Error(`the note ${String(v.id)} is twice in one snapshot`);
      notes.set(String(v.id), { title: String(v.title ?? ""), markdown: String(v.markdown ?? ""), deleted: v.deleted_at !== null && v.deleted_at !== undefined });
    }
  }
  expect(digest, "the snapshot ended with a manifest").not.toBeNull();
  expect(history, "the manifest says what the earlier versions add up to").not.toBeNull();
  return { digest, history, notes, rows };
}

const zeroHolds = { own_notes: 0, trash: 0, own_tags: 0, spaces: 0, files: 0, prefs: 0 };

describe.skipIf(!isTestDatabase())(`a device or its centre killed while joining or exchanging (CHAOS_SEED=${SEED})`, () => {
  const procs: ChildProcess[] = [];
  const dirs: string[] = [];
  let parent: string;
  let centreEnv: NodeJS.ProcessEnv;
  let centrePort: number;
  let centreFolder: string;
  let centreProc: Running | null = null;
  let centre: Browser;
  /** The notes the centre holds before any join (the bulk that makes several pages, and a few small ones). */
  const centreNotes = new Map<string, { title: string; markdown: string }>();
  let calibration: { pages: number; joinMs: number } = { pages: 0, joinMs: 0 };
  let joinedDevice: Device | null = null;
  let devicesMade = 0;

  const startCentre = async (chaos?: Chaos) => {
    const env: NodeJS.ProcessEnv = { ...centreEnv, ONDEN_TEST_CHAOS: chaos ? JSON.stringify(chaos) : "" };
    if (onPglite) { env.ONDEN_DB_DRIVER = "pglite"; env.ONDEN_PGLITE_DIR = centreFolder; delete env.ONDEN_PGLITE_SNAPSHOT; } else env.DATABASE_URL = urlOf(centreDb);
    const log: string[] = [];
    const proc = fork(join(here, "helpers/peerCentreEntry.ts"), [], { cwd: process.cwd(), env, execArgv: ["--import", tsx, "--import", canonicalIpc, ...(chaos ? ["--import", chaosSql] : [])], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    centreProc = { proc, log };
    await waitForHealth(`http://127.0.0.1:${centrePort}`, proc, log);
  };

  /** One desktop device: its own data folder, port, proxy and browser. */
  class Device {
    proc: Running | null = null;
    browser!: Browser;
    proxy!: Proxy;
    private env!: NodeJS.ProcessEnv;
    private layout!: { root: string; data: string; pgdata: string };
    private port = 0;
    constructor(readonly name: string) {}
    async make() {
      const desktop = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> };
      const layoutOf = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => Device["layout"]; ensureDataDirs: (l: unknown) => void };
      this.layout = layoutOf.dataLayout(join(parent, `device-${devicesMade++}`, "userData"));
      layoutOf.ensureDataDirs(this.layout);
      this.port = await freePort();
      this.env = {
        ...desktop.backendEnv({ layout: this.layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: this.port, origin: `http://127.0.0.1:${this.port}`, timezone: "UTC" }),
        ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
      };
      this.proxy = new Proxy(() => centrePort, `10.77.0.${devicesMade}`);
      await this.proxy.start();
      this.browser = new Browser(`http://127.0.0.1:${this.port}`);
      await this.start();
      await this.browser.signUp(`owner@${this.name}.test`);
      return this;
    }
    async start(chaos?: Chaos) {
      const log: string[] = [];
      const proc = fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], {
        cwd: this.layout.data, env: { ...this.env, ONDEN_TEST_CHAOS: chaos ? JSON.stringify(chaos) : "" },
        execArgv: ["--import", tsx, "--import", canonicalIpc, ...(chaos ? ["--import", chaosSql] : [])], stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
      procs.push(proc);
      this.proc = { proc, log };
      await waitForHealth(this.browser?.base ?? `http://127.0.0.1:${this.port}`, proc, log);
    }
    alive() { return this.proc !== null && this.proc.proc.exitCode === null && this.proc.proc.signalCode === null; }
    async pair() {
      const hubUrl = `http://127.0.0.1:${this.proxy.port}`;
      const shown = await this.browser.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: this.name } });
      expect([shown.status, shown.json?.state], shown.text).toEqual([200, "pairing"]);
      const requestId = new URL(shown.json.qr as string).searchParams.get("pair")!;
      const confirmed = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await centre.ticket("admit_node") } });
      expect(confirmed.status, confirmed.text).toBe(200);
      expect((await this.browser.call("/api/peer/hub/collect", { method: "POST" })).json.state).toBe("added");
    }
    /** POST /api/peer/hub/join: its status, or "no answer" when the process died under it. */
    async join(): Promise<number | "no answer"> {
      return this.browser.call("/api/peer/hub/join", { method: "POST" }).then((r) => r.status, () => "no answer" as const);
    }
    async state(): Promise<string> { return (await this.browser.call("/api/peer/hub")).json.state as string; }
    async readiness() { return (await this.browser.call("/api/snapshot/readiness")).json as Record<string, unknown>; }
  }

  /** The device holds every note the centre held before the joins, as the centre holds it. */
  const holdsCentreNotes = async (d: Device) => {
    for (const [id, note] of centreNotes) {
      const here = await d.browser.call(`/api/nodes/${id}`);
      expect(here.status, `the centre's note ${note.title} on ${d.name}`).toBe(200);
      expect([here.json.title, here.json.markdown === note.markdown], `${note.title} on ${d.name}`).toEqual([note.title, true]);
    }
  };
  /** The device holds none of the centre's notes. */
  const holdsNoneOfThem = async (d: Device) => {
    for (const [id, note] of centreNotes) expect((await d.browser.call(`/api/nodes/${id}`)).status, `the centre's note ${note.title} on ${d.name}, which is not joined`).toBe(404);
  };
  /** What the app's first open makes when the database does not wait for a join (peerJoinTwoProcess appFirstOpen): here only the question, since every
   *  answer that is checked says it waits. */
  const waitsForJoin = (r: Record<string, unknown>) => r.ready === true && r.waiting === true;

  beforeAll(async () => {
    parent = mkdtempSync(join(tmpdir(), "onden-peer-chaos-"));
    dirs.push(parent);
    centreFolder = join(parent, "centre");
    if (!onPglite) {
      await admin((c) => c.query(`CREATE DATABASE "${centreDb}"`));
      await admin((c) => buildDatabase(c), centreDb);
    }
    centrePort = await freePort();
    centreEnv = centreEnvOf(centrePort);
    await startCentre();
    centre = new Browser(`http://127.0.0.1:${centrePort}`);
    await centre.signUp("owner@centre.test");
    // the bulk: notes of about 300 KiB each, so a snapshot has several pages (a page closes at about 4 MiB, services/stampedSnapshot.ts)
    const r = rng(SEED);
    for (let kb = 0, i = 0; kb < BULK_KB; kb += 300, i++) {
      const title = `大筆記 ${i}`;
      const markdown = `${title}\n\n${Array.from({ length: 300 }, () => `${randomBytes(768).toString("base64")}\n`).join("")}`;
      const res = await centre.call("/api/nodes", { method: "POST", body: { title, markdown } });
      expect(res.status, res.text).toBeLessThan(300);
      centreNotes.set(idOf(res.json), { title, markdown: (await centre.call(`/api/nodes/${idOf(res.json)}`)).json.markdown });
    }
    for (const title of ["第一則", "Second note", `第三則 ${r.int(0, 999)}`]) {
      const res = await centre.call("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n內文 ${randomUUID()}` } });
      expect(res.status, res.text).toBeLessThan(300);
      centreNotes.set(idOf(res.json), { title, markdown: (await centre.call(`/api/nodes/${idOf(res.json)}`)).json.markdown });
    }
    // calibration: one clean join, counting its pages and its time; that device is the one the exchange runs use
    const d = await new Device("calibration").make();
    await d.pair();
    await stopClean(d.proc);
    await d.start({ marks: PAGE_MARK });
    const t0 = Date.now();
    expect(await d.join()).toBe(200);
    calibration = { pages: marksOf(d.proc!, "page"), joinMs: Date.now() - t0 };
    expect(calibration.pages, "the centre's snapshot has more than one page").toBeGreaterThan(1);
    await holdsCentreNotes(d);
    joinedDevice = d;
    console.log(`[kill-chaos] CHAOS_SEED=${SEED}: the centre's snapshot is ${calibration.pages} pages, a clean join took ${calibration.joinMs} ms (${onPglite ? "PGlite" : "real Postgres"} centre)`);
  }, SLOW);

  afterAll(async () => {
    for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill("SIGTERM");
    await pause(1500);
    for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    if (!onPglite) await admin((c) => c.query(`DROP DATABASE IF EXISTS "${centreDb}" WITH (FORCE)`));
  }, 120_000);

  // ── joining ─────────────────────────────────────────────────────────────────────────────────────────────────────

  const JOIN_KINDS = ["sql-begin", "sql-page", "sql-page-in", "sql-done", "sql-done-in", "stall-page", "hold-joined", "lose-joined", "timed"] as const;
  type JoinKind = typeof JOIN_KINDS[number];
  /** Whether each run's kill happened (a SQL kill aimed past the last statement, or a timed one after the end, does not): `atLeastHalfFired`. */
  const joinFired: boolean[] = [], exchangeFired: boolean[] = [];
  /** With four runs or more (the nightly run), at least half the kills must have happened, or the runs proved little more than clean joins and exchanges. */
  const atLeastHalfFired = (what: string, fired: boolean[]) => {
    const n = fired.filter(Boolean).length;
    console.log(`[kill-chaos] CHAOS_SEED=${SEED}: ${n} of ${fired.length} ${what} kills happened`);
    if (fired.length >= 4) expect(n, `${what} kills that happened (CHAOS_SEED=${SEED})`).toBeGreaterThanOrEqual(fired.length / 2);
  };

  /** Every join run, whatever kills it: while the join request is out, ask what the app asks, and when the answer is `join_in_progress` try a write. A write
   *  taken while the answer said so before AND after it is a write taken mid-join (`accepted`); one taken between a join's end and the next ask is not: the
   *  snapshot was all in by then, and it is this device's own note (`keptAfter`), which the run then follows to the centre. */
  const probeWhileJoining = (d: Device) => {
    let stop = false;
    const seen = { inProgress: 0, refused: 0, accepted: [] as number[], keptAfter: [] as string[] };
    const inProgress = async () => (await d.readiness().catch(() => null))?.code === "join_in_progress";
    const loop = (async () => {
      while (!stop) {
        if (await inProgress()) {
          seen.inProgress += 1;
          const write = await d.browser.call("/api/nodes", { method: "POST", body: { title: "寫在加入中", markdown: "不該被收下" } }).catch(() => null);
          if (write && write.status < 300) { if (await inProgress()) seen.accepted.push(write.status); else seen.keptAfter.push(idOf(write.json)); }
          else if (write && write.status >= 400) seen.refused += 1;
        }
        await pause(100);
      }
    })();
    return { seen, done: async () => { stop = true; await loop; } };
  };

  /** One join run: a fresh device, paired, killed while it joins at the point `kind` names; started again; the invariants at the top. */
  async function joinRun(i: number): Promise<string> {
    const r = rng(runSeed("join", i));
    const kind: JoinKind = r.pick(JOIN_KINDS);
    const how = r.pick(["sigkill", "engine"] as const);
    const n = r.int(1, calibration.pages);
    const delayMs = r.int(0, Math.max(1, calibration.joinMs));
    const story = `join run ${i}: ${kind}${kind.startsWith("sql") ? ` ${how}` : ""}${kind.includes("page") ? ` page ${n}/${calibration.pages}` : ""}${kind === "timed" ? ` after ${delayMs} ms` : ""}`;
    const d = await new Device(`join-${i}`).make();
    try {
      await d.pair();
      expect(waitsForJoin(await d.readiness()), "an added device waits for its join").toBe(true);
      // the kill, armed
      const chaos: Chaos = { marks: PAGE_MARK };
      if (kind === "sql-begin") chaos.kill = { match: SQL.begin, when: "before", how };
      if (kind === "sql-page") chaos.kill = { match: SQL.page, nth: n, when: "before", how };
      if (kind === "sql-page-in") chaos.kill = { match: SQL.page, nth: n, when: "afterCommit", how };
      if (kind === "sql-done") chaos.kill = { match: SQL.done, when: "before", how };
      if (kind === "sql-done-in") chaos.kill = { match: SQL.done, when: "afterCommit", how };
      await stopClean(d.proc);
      await d.start(chaos);
      let probed: { readiness: Record<string, unknown>; write: number; pref: number } | null = null;
      if (kind === "stall-page") {
        // the stream stops after the hello and n - 1 pages (n = 1: before the first page); once they are in, the device is asked what the app asks, and to write
        d.proxy.on("/api/peer/snapshot", { kind: "stall", afterLines: n, then: async () => {
          await untilMarks(d.proc!, "page", n - 1);
          const write = await d.browser.call("/api/nodes", { method: "POST", body: { title: "寫在加入中", markdown: "不該被收下" } });
          const pref = await d.browser.call("/api/me/prefs/changesSeen", { method: "PUT", body: { value: "2026-12-14-first-open" } });
          probed = { readiness: await d.readiness(), write: write.status, pref: pref.status };
          await killNow(d.proc);
        } });
      }
      // the snapshot is all in and the centre not yet told (hold-joined), or told with its answer lost (lose-joined): the readiness answer is no longer
      // `join_in_progress`, and the app may write. Such a write is this device's own, kept over the kill and carried to the centre by the next exchange
      // (asserted below), every time instead of only when the probe's write lands in this window by chance.
      const writtenBeforeTold: string[] = [];
      const writeThenKill = async () => {
        const write = await d.browser.call("/api/nodes", { method: "POST", body: { title: `寫在告知中心前 ${i}`, markdown: "加入已在這台完成" } });
        if (write.status < 300) writtenBeforeTold.push(idOf(write.json));
        await killNow(d.proc);
      };
      if (kind === "hold-joined") d.proxy.on("/api/peer/joined", { kind: "hold", then: writeThenKill });
      if (kind === "lose-joined") d.proxy.on("/api/peer/joined", { kind: "holdAnswer", then: writeThenKill });
      if (kind === "timed") void pause(delayMs).then(() => killNow(d.proc));
      const prober = probeWhileJoining(d);
      const pressed = await d.join();
      const died = await exited(d.proc!, 30_000);
      await prober.done();
      expect(prober.seen.accepted, `${story}: writes taken while the readiness answer said the join runs (before and after the write)`).toEqual([]);
      const fired = kind.startsWith("sql") ? killFired(d.proc!) : kind === "timed" ? died : d.proxy.fired.length > 0;
      joinFired.push(fired && died);
      if (!fired || !died) {
        // a timed kill that came after the join finished proves nothing more than a clean join; anything else not firing is this test's fault
        expect(kind === "timed" && pressed === 200, `${story}: the kill did not happen (answer ${pressed})\n${tail(d.proc)}`).toBe(true);
        await stopClean(d.proc);
      }
      if (probed) {
        const p = probed as { readiness: Record<string, unknown>; write: number; pref: number };
        expect(p.readiness, `${story}: while the join runs, the readiness answer`).toEqual({ ready: false, code: "join_in_progress" });
        expect(p.write, `${story}: a note written while the join runs`).toBeGreaterThanOrEqual(400);
        expect(p.pref, `${story}: a first-open mark written while the join runs`).toBeGreaterThanOrEqual(400);
      }
      // started again, without the kill
      const snapshotsBefore = d.proxy.passed.filter((p) => p === "/api/peer/snapshot").length;
      await d.start();
      const state = await d.state();
      const readiness = await d.readiness();
      let resumed = false;
      if (state === "added") {
        if (waitsForJoin(readiness)) {
          // clean: the empty database again, waiting, and none of the centre's notes
          expect(readiness, `${story}: after the restart`).toEqual({ ready: true, holds: zeroHolds, waiting: true });
          await holdsNoneOfThem(d);
        } else {
          // the notes were all in before the kill: the join is done here and only the centre was not told; the device holds the centre's notes already. Their
          // earlier versions come after them in the same stream (history batch 3): a kill right after the notes were in (sql-done-in), or at a moment inside
          // the history part (timed), leaves them arriving; a kill after the whole stream (hold-joined, lose-joined) leaves them in
          const after = kind === "sql-done-in" ? ["join_history_arriving"] : kind === "timed" ? ["join_history_arriving", "join_already_done"] : ["join_already_done"];
          expect(readiness.ready === false && after.includes(String(readiness.code)), `${story}: after the restart (${JSON.stringify(readiness)}), one of ${after.join(", ")}`).toBe(true);
          await holdsCentreNotes(d);
          resumed = true;
        }
        const again = await d.join();
        expect(again, `${story}: the join pressed again after the restart\n${tail(d.proc)}`).toBe(200);
        if (resumed) expect(d.proxy.passed.filter((p) => p === "/api/peer/snapshot").length, `${story}: no second snapshot`).toBe(snapshotsBefore);
      } else {
        expect(state, `${story}: after the restart the screen says (${JSON.stringify(readiness)})`).toBe("joined");
      }
      expect(await d.state(), story).toBe("joined");
      await holdsCentreNotes(d);
      // joined, the earlier versions are no longer arriving: what did not come with the snapshot comes by the exchanges (services/peerJoin.ts joinHub)
      const joinedReadiness = await d.readiness();
      expect([joinedReadiness.ready, joinedReadiness.code], `${story}: joined (${JSON.stringify(joinedReadiness)})`).toEqual([false, "join_already_done"]);
      // the device's own notes written after its snapshot was in (above): still here after the kill, and on the centre after exchanging to quiet; and the
      // earlier versions a cut history part left out reach the device. Exchanged to quiet every time (once at least): the digests below are then equal.
      const ownNotes = [...prober.seen.keptAfter, ...writtenBeforeTold];
      for (let n = 0, quiet = false; !quiet; n++) {
        expect(n, `${story}: exchanging the device's own notes never went quiet`).toBeLessThan(5);
        const next = await exchange(d);
        quiet = next.done && next.pulled!.stored === 0 && next.pushed!.stored === 0;
        if (!next.done) await pause(1000);
      }
      const [here, there] = await Promise.all([snapshotOf(d.browser), snapshotOf(centre)]);
      for (const id of ownNotes) {
        expect(here.notes.has(id), `${story}: a note the device took after its snapshot was in, on the device`).toBe(true);
        expect(there.notes.get(id), `${story}: that note on the centre`).toEqual(here.notes.get(id));
      }
      expect(here.digest, `${story}: the joined device's digest is the centre's${ownNotes.length ? " (after exchanging its own notes)" : ""}`).toEqual(there.digest);
      expect(here.history, `${story}: the joined device's earlier versions add up to the centre's`).toEqual(there.history);
      // the device takes writes again
      const after = await d.browser.call("/api/nodes", { method: "POST", body: { title: `加入後 ${i}`, markdown: "寫得進去" } });
      expect(after.status, after.text).toBeLessThan(300);
      return `${story}${prober.seen.inProgress ? ` (mid-join: ${prober.seen.inProgress} asks said it runs, ${prober.seen.refused} writes refused)` : ""}${ownNotes.length ? ` (${ownNotes.length} own notes taken after the snapshot was in, exchanged to the centre)` : ""}: ${resumed ? "finished on the next press, no second snapshot" : state === "joined" ? "joined already" : "started over clean, joined on the next press"}`;
    } catch (error) {
      throw new Error(`${story} FAILED. Replay: ${replay(`join:${i}`)}\n${error instanceof Error ? error.message : String(error)}\n--- device log ---\n${tail(d.proc)}`, { cause: error });
    } finally {
      await stopClean(d.proc);
    }
  }

  it("a join killed at a seeded point resumes or starts over clean, never half-filled, and the centre's list keeps no unusable entry", async () => {
    const seen: string[] = [];
    for (let i = 0; i < runsOf("join", JOIN_RUNS); i++) {
      if (ONLY && ONLY !== `join:${i}`) continue;
      seen.push(await joinRun(i));
    }
    // starting over instead: the half-joined folder is left, a new one joins; the centre lists the left one as joining, and it is removed
    if (!ONLY || ONLY === "join:over") {
      const left = await new Device("left-behind").make();
      await left.pair();
      // every time (not only when a seed picks it): with the hello and one page in, the signed-in page asks whether it waits, and tries to write
      let during: unknown[] = [];
      await stopClean(left.proc);
      await left.start({ marks: PAGE_MARK });
      left.proxy.on("/api/peer/snapshot", { kind: "stall", afterLines: 2, then: async () => {
        await untilMarks(left.proc!, "page", 1);
        during = [await left.readiness(), (await left.browser.call("/api/nodes", { method: "POST", body: { title: "寫在加入中", markdown: "x" } })).status >= 400];
        await killNow(left.proc);
      } });
      expect(await left.join()).toBe("no answer");
      expect(during, "while the join runs: the readiness answer, and a write refused").toEqual([{ ready: false, code: "join_in_progress" }, true]);
      const listed = (await centre.call("/api/peer/devices")).json.devices as Array<{ id: string; name: string; standing: string }>;
      const leftEntry = listed.find((x) => x.name === "left-behind");
      expect(leftEntry?.standing, "a device that never finished its join").toBe("joining");
      const fresh = await new Device("started-over").make();
      await fresh.pair();
      expect(await fresh.join()).toBe(200);
      await holdsCentreNotes(fresh);
      await stopClean(fresh.proc);
      expect((await centre.call(`/api/peer/devices/${leftEntry!.id}`, { method: "DELETE" })).status).toBe(200);
      expect(((await centre.call("/api/peer/devices")).json.devices as Array<{ id: string }>).some((x) => x.id === leftEntry!.id), "the removed entry").toBe(false);
      seen.push("started over in a new folder; the left entry said joining and was removed");
    }
    const listed = (await centre.call("/api/peer/devices")).json.devices as Array<{ name: string; standing: string }>;
    // every entry is a device that joined (synced, or refused only by this test's closed gate), none waits for a join that will never come
    expect(listed.filter((x) => x.standing === "joining"), "entries that never finished joining").toEqual([]);
    expect(new Set(listed.map((x) => x.name)).size, "one entry per device").toBe(listed.length);
    console.log(`[kill-chaos] CHAOS_SEED=${SEED}\n  ${seen.join("\n  ")}`);
    atLeastHalfFired("join", joinFired);
  }, SLOW);

  // ── exchanging ──────────────────────────────────────────────────────────────────────────────────────────────────

  const EXCHANGE_KINDS = ["push-held", "push-cut", "push-answer-lost", "pull-apply-sql", "pull-apply-timed", "device-sql", "centre-push-sql", "centre-timed"] as const;
  type ExchangeKind = typeof EXCHANGE_KINDS[number];
  type Model = Map<string, { title: string; markdown: string; deleted: boolean; contested: boolean }>;

  /** One 「現在同步」 on the device: its report. */
  const exchange = async (d: Device) => {
    const res = await d.proxy.gate.during(() => d.browser.call("/api/peer/hub/exchange", { method: "POST" }));
    expect(res.status, res.text).toBe(200);
    return res.json as { done: boolean; step?: string; code?: string; pulled?: { stored: number }; pushed?: { stored: number } };
  };

  /** Every text either side answered "saved" to, of the notes `asked`, is a row of that note's history on both sides. */
  async function expectHistoryKept(d: Device, kept: AcceptedTexts, asked: (noteId: string) => boolean, story: string): Promise<void> {
    for (const [side, who] of [["device", d.browser], ["centre", centre]] as const) {
      const bodies = async (id: string) => {
        const res = await who.call(`/api/nodes/${id}/versions?raw=1`);
        expect(res.status, `${story}: the history of ${id} on the ${side}: ${res.text.slice(0, 200)}`).toBe(200);
        return (res.json as { markdown: string }[]).map((v) => v.markdown);
      };
      expect(await kept.unreadableIn(bodies, asked), `${story}: history on the ${side}`).toEqual([]);
    }
  }

  async function exchangeRun(i: number, d: Device, model: Model, kept: AcceptedTexts): Promise<string> {
    const r = rng(runSeed("exchange", i));
    const kind: ExchangeKind = r.pick(EXCHANGE_KINDS);
    const how = r.pick(["sigkill", "engine"] as const);
    const nth = r.int(1, 12);
    const delayMs = r.int(0, 400);
    const story = `exchange run ${i}: ${kind}${kind.endsWith("sql") ? ` ${kind === "centre-push-sql" ? "sigkill" : how} at statement ${nth}` : ""}${kind.endsWith("timed") ? ` after ${delayMs} ms` : ""}`;
    try {
      // the writes of this run: new notes on both sides, edits of earlier notes (each by one side), now and then one note edited on both, and a delete
      const writeOn = async (who: Browser, side: string) => {
        for (let k = r.int(1, 3); k > 0; k--) {
          const title = `${side} ${i}.${k} ${randomUUID().slice(0, 8)}`;
          const markdown = `${title}\n\n${randomBytes(r.int(10, 4000)).toString("base64")}`;
          const res = await who.call("/api/nodes", { method: "POST", body: { title, markdown } });
          expect(res.status, res.text).toBeLessThan(300);
          kept.accept(idOf(res.json), markdown, `${side} ${title}`);
          model.set(idOf(res.json), { title, markdown: (await who.call(`/api/nodes/${idOf(res.json)}`)).json.markdown, deleted: false, contested: false });
        }
      };
      // what earlier runs wrote is on both sides by now (each run ends quiet): only those are edited or deleted, on either side
      const live = [...model].filter(([, n]) => !n.deleted && !n.contested);
      await writeOn(d.browser, "裝置");
      await writeOn(centre, "中心");
      for (let k = r.int(0, 2); k > 0 && live.length > 0; k--) {
        const [id, note] = live.splice(r.int(0, live.length - 1), 1)[0]!;
        const who = r.next() < 0.5 ? d.browser : centre;
        const markdown = `${note.title}\n\n改過 ${i}.${k} ${randomUUID()}`;
        const res = await who.call(`/api/nodes/${id}`, { method: "PATCH", body: { markdown } });
        expect(res.status, res.text).toBeLessThan(300);
        kept.accept(id, markdown, `run ${i} edit of ${note.title}`);
        note.markdown = (await who.call(`/api/nodes/${id}`)).json.markdown;
      }
      if (live.length > 0 && r.next() < 0.3) {
        const [id, note] = live.splice(r.int(0, live.length - 1), 1)[0]!;
        for (const who of [d.browser, centre]) {
          const markdown = `${note.title}\n\n兩邊都改 ${randomUUID()}`;
          expect((await who.call(`/api/nodes/${id}`, { method: "PATCH", body: { markdown } })).status).toBeLessThan(300);
          kept.accept(id, markdown, `run ${i} edit of ${note.title} on both sides`);
        }
        note.contested = true;
      }
      if (live.length > 0 && r.next() < 0.3) {
        const [id, note] = live.splice(r.int(0, live.length - 1), 1)[0]!;
        expect((await (r.next() < 0.5 ? d.browser : centre).call(`/api/nodes/${id}`, { method: "DELETE" })).status).toBeLessThan(300);
        note.deleted = true;
      }

      // the kill, armed
      let killed: "device" | "centre" | null = null;
      const killDevice = async () => { killed = "device"; await killNow(d.proc); };
      const killCentre = async () => { killed = "centre"; await killNow(centreProc); };
      if (kind === "push-held") d.proxy.on("/api/peer/push", { kind: "hold", then: killDevice });
      if (kind === "push-cut") d.proxy.on("/api/peer/push", { kind: "cutRequest", after: r.int(1, 200), then: killDevice });
      if (kind === "push-answer-lost") d.proxy.on("/api/peer/push", { kind: "holdAnswer", then: killDevice });
      if (kind === "pull-apply-timed") d.proxy.on("/api/peer/pull", { kind: "delivered", then: async () => { await pause(delayMs); await killDevice(); } });
      if (kind === "centre-timed") d.proxy.on(r.pick(["/api/peer/pull", "/api/peer/push"]), { kind: "during", then: async () => { await pause(delayMs); await killCentre(); } });
      if (kind === "pull-apply-sql" || kind === "device-sql") {
        // the device's own bookkeeping and what it takes in: the inbox of a pulled bundle, or anything of the exchange's records and origins
        await stopClean(d.proc);
        await d.start({ kill: { match: kind === "pull-apply-sql" ? "sync_inbox|INSERT INTO content_nodes|sync_stamps" : "sync_peers|sync_inbox|sync_origins|sync_clock", nth, how, armed: false } });
        d.proc!.proc.send({ type: "chaos-arm" });
        killed = "device";
      }
      if (kind === "centre-push-sql") {
        await stopClean(centreProc);
        await startCentre({ kill: { match: "sync_inbox|sync_origins|INSERT INTO content_nodes", nth, how: "sigkill", armed: false } });
        centreProc!.proc.send({ type: "chaos-arm" });
        killed = "centre";
      }
      const report = await exchange(d).catch((e: unknown) => ({ done: false, step: "none", code: `no answer: ${e instanceof Error ? e.message : String(e)}` }));
      const deviceDied = !d.alive() || await exited(d.proc!, 2000);
      const centreDied = centreProc!.proc.exitCode !== null || centreProc!.proc.signalCode !== null || await exited(centreProc!, 1000);
      const fired = (killed === "device" && deviceDied) || (killed === "centre" && centreDied);
      // a kill aimed at a statement past what this exchange ran, or a timed one after it ended, did not happen: the run is then an exchange with no kill
      exchangeFired.push(fired);
      const note = fired ? "" : ` (the kill did not happen; the exchange answered ${report.done ? "done" : `${report.step}:${report.code}`})`;
      d.proxy.clear();
      // started again, without the kill: whichever side died, or was started with one armed
      if (killed === "device" || deviceDied) { await stopClean(d.proc); await d.start(); }
      if (killed === "centre" || centreDied) { await stopClean(centreProc); await startCentre(); }
      // exchanging until nothing moves; no refusal repeats
      const reports: string[] = [];
      let quiet = false;
      for (let k = 0; k < 8 && !quiet; k++) {
        const next = await exchange(d);
        reports.push(next.done ? `done(pulled ${next.pulled!.stored}, pushed ${next.pushed!.stored})` : `${next.step}:${next.code}`);
        quiet = next.done && next.pulled!.stored === 0 && next.pushed!.stored === 0;
        if (!next.done) await pause(1000);
      }
      expect(quiet, `${story}: exchanging after the restart never went quiet: ${reports.join(", ")}`).toBe(true);
      // both sides hold every write once, as written; the digests are equal
      const [here, there] = await Promise.all([snapshotOf(d.browser), snapshotOf(centre)]);
      for (const [id, want] of model) {
        for (const [side, snap] of [["device", here], ["centre", there]] as const) {
          const got = snap.notes.get(id);
          expect(got, `${story}: ${want.title} on the ${side}`).toBeDefined();
          expect(got!.deleted, `${story}: ${want.title} deleted on the ${side}`).toBe(want.deleted);
          if (!want.contested) expect([got!.title, got!.markdown === want.markdown], `${story}: ${want.title} on the ${side}`).toEqual([want.title, true]);
        }
        expect(here.notes.get(id), `${story}: ${want.title} is the same on both sides`).toEqual(there.notes.get(id));
      }
      const titles = (snap: typeof here) => [...snap.notes.values()].map((n) => n.title).filter((t) => /^(裝置|中心) /.test(t));
      for (const [side, snap] of [["device", here], ["centre", there]] as const) {
        const all = titles(snap);
        expect(all.length, `${story}: notes written once are held once on the ${side}`).toBe(new Set(all).size);
      }
      expect(here.digest, `${story}: the digests after exchanging to quiet`).toEqual(there.digest);
      // history keeps every word: whatever either side answered "saved" to is a version on both, the conflicting notes' too (a deleted note's are
      // asked once it is undeleted, after the last run: expectHistoryKept)
      await expectHistoryKept(d, kept, (id) => !model.get(id)?.deleted, story);
      return `${story}${note}: quiet after ${reports.join(", ")}`;
    } catch (error) {
      throw new Error(`${story} FAILED. Replay: ${replay(`exchange:${i}`)}\n${error instanceof Error ? error.message : String(error)}\n--- device log ---\n${tail(d.proc)}\n--- centre log ---\n${tail(centreProc)}`, { cause: error });
    }
  }

  it("an exchange killed at a seeded point on either side loses no write, takes none twice, and ends with both sides the same", async () => {
    const d = joinedDevice!;
    expect(d.alive() ? true : (await d.start(), true)).toBe(true);
    const first = await exchange(d);
    expect(first.done, JSON.stringify(first)).toBe(true);
    const model: Model = new Map();
    const kept = new AcceptedTexts();
    const seen: string[] = [];
    for (let i = 0; i < runsOf("exchange", EXCHANGE_RUNS); i++) {
      // a replayed run needs the runs before it (they wrote what it exchanges): it runs them too, and only checks its own
      if (ONLY && !ONLY.startsWith("exchange:")) break;
      seen.push(await exchangeRun(i, d, model, kept));
      if (ONLY === `exchange:${i}`) break;
    }
    console.log(`[kill-chaos] CHAOS_SEED=${SEED}\n  ${seen.join("\n  ")}`);
    // the deleted notes, brought back: every version they had is still theirs, on both sides
    const deleted = [...model].filter(([, n]) => n.deleted).map(([id]) => id);
    console.log(`[kill-chaos] CHAOS_SEED=${SEED}: asking the history of ${deleted.length} deleted notes after their undelete`);
    for (const id of deleted) expect((await centre.call(`/api/nodes/${id}/undelete`, { method: "POST" })).status).toBeLessThan(300);
    for (let k = 0, quiet = false; deleted.length > 0 && !quiet; k++) {
      expect(k, `the undeletes of CHAOS_SEED=${SEED} never went quiet`).toBeLessThan(8);
      const next = await exchange(d);
      quiet = next.done && next.pulled!.stored === 0 && next.pushed!.stored === 0;
    }
    await expectHistoryKept(d, kept, () => true, `after the undeletes (CHAOS_SEED=${SEED})`);
    // both sides quiet: the stored form of each is a function of what it holds (a kill mid-store must not leave a form no read would write)
    await expectCanonicalStore(d.proc!.proc, "the device");
    await expectCanonicalStore(centreProc!.proc, "the centre");
    atLeastHalfFired("exchange", exchangeFired);
  }, SLOW);
});
