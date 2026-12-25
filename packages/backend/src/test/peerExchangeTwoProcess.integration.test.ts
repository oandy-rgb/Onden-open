// realPostgresAlso: the centre's database is a real Postgres here (the way the owner's server runs); on PGlite the centre is a PGlite folder on disk.
// The faults of the exchange between the owner's own devices, with TWO REAL PROCESSES over HTTP (transport batch 9, what was left; docs/architecture/proposals/
// own-node-transport-2026-11-22.md §2.2, §2.5, §2.10 and row 9 of §6): a centre (server.ts through test/helpers/peerCentreEntry.ts, so it can be stopped and
// started again on its database) and the desktop app's own backend entry (packages/desktop/src/serverEntry.mjs, PGlite on disk, the desktop's environment),
// paired and joined the way the owner does it. Between them a proxy this test controls, which does to a request or its answer what a network or a machine can.
// Each exchange is the device's 「現在同步」 (POST /api/peer/hub/exchange). What is proved, each in its own test after the one pairing:
//   1. cut midway: the pull's answer cut (the device takes nothing), the push's request cut (the centre takes nothing), the push's answer lost (the centre
//      took it; the next push stores nothing again); the next exchange brings everything, once
//   2. the same piece twice: a push request sent again as it was (the centre stores nothing more), a page twice in a push (refused, nothing taken)
//   3. pages out of order, both ways (bundles of more than one page): taken as they are
//   4. clocks more than 10 minutes apart, both ways: neither pulls nor pushes; a write made while a clock was ahead is refused by the other side
//      (stamp_clock_ahead, nothing taken) until real time catches up with it, then it goes through
//   6. a push of more than a request may carry goes in several requests: cut at the second, the centre takes nothing; the next exchange brings it all
//   5. one side put back: the device's data folder put back to a copy made before its last exchange. With the record the desktop keeps beside it, the copy
//      is not seen on the device and the centre takes it for a copy of the device (peer_clone_suspected), taking nothing; without it, the desktop takes a new
//      node id as it opens and the device asks the centre nothing (peer_device_restored). (The centre restored from a backup: peerHubRestoreThreeProcess.)
// The steps are one story in one test: the tests of a file run shuffled (vitest.config.ts), and each step leaves the two processes where the next starts.
// Every refusal leaves the other side as it was: on a real Postgres the centre's tables are read straight from its database (every row, stamp, origin, clock
// and event; not sync_peers, where the turn code and the last outcome are kept, nor sync_inbox, where a refused bundle's outcome is kept); on PGlite, and for
// the device, through the notes each side answers.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { buildDatabase } from "./helpers/databaseBuild.js";
import { Browser, centreEnvOf, EXCHANGE_STEPS, ExchangeGate, freePort, GATE_CLOSED, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "./helpers/peerProcesses.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const clockOffset = pathToFileURL(join(here, "helpers/clockOffset.ts")).href;
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const centreDb = `peerfault_${randomUUID().replaceAll("-", "").slice(0, 10)}_test`;
const urlOf = (database: string) => { const url = new URL(process.env.DATABASE_URL!); url.pathname = `/${database}`; return url.toString(); };
const SLOW = 900_000;
/** More than the 10 minutes a receiver allows a stamp ahead of its clock (spine/stamps.ts), by 30 seconds: a write made that far ahead is refused for 30
 *  seconds after the clock is set right, then taken. */
const AHEAD_MS = 10.5 * 60_000;

async function admin<T>(fn: (c: pg.Client) => Promise<T>, database?: string): Promise<T> {
  const c = new pg.Client({ connectionString: database ? urlOf(database) : process.env.DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

type Rewrite = (json: any) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Fault =
  | { kind: "cutAnswer"; after: number }
  | { kind: "cutRequest"; after: number }
  | { kind: "loseAnswer" }
  | { kind: "sendTwice" }
  | { kind: "rewriteRequest"; fn: Rewrite }
  | { kind: "rewriteAnswer"; fn: Rewrite };

/** Between the device and the centre. Every request is read whole and passed on; the next request of a path can have one fault done to it.
 *  Exchanges pass only while the test asks for one (ExchangeGate). */
class Proxy {
  server!: Server;
  port = 0;
  private faults = new Map<string, Fault & { skip?: number }>();
  readonly gate = new ExchangeGate();
  /** Every exchange step that reached this proxy, in order (gated or not). */
  readonly asked: string[] = [];
  /** The faults that did happen, in order ("<kind> <path>"): a step that failed for another reason did not prove what it meant to. */
  readonly fired: string[] = [];
  /** What the centre answered a request sent the second time (sendTwice). */
  readonly second: { status: number; body: string }[] = [];
  /** How many pages each rewritten body had (a rewrite of the order proves nothing on one page). */
  readonly pagesSeen: number[] = [];
  constructor(private readonly target: number) {}

  private forward(method: string, path: string, headers: IncomingHttpHeaders, body: Buffer): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
    return new Promise((ok, fail) => {
      const out = httpRequest({ host: "127.0.0.1", port: this.target, path, method, headers: { ...headers, "content-length": String(body.length) } }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (c: Buffer) => chunks.push(c));
        answer.on("end", () => ok({ status: answer.statusCode ?? 502, headers: answer.headers, body: Buffer.concat(chunks) }));
        answer.on("error", fail);
      });
      out.on("error", fail);
      out.end(body);
    });
  }

  async start() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => void (async () => {
        const path = req.url ?? "";
        if (EXCHANGE_STEPS.has(path)) this.asked.push(path);
        if (!this.gate.lets(path)) {
          res.writeHead(409, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: GATE_CLOSED }));
          return;
        }
        let fault = this.faults.get(path);
        if (fault?.skip) { fault.skip--; fault = undefined; } else if (fault) this.faults.delete(path);
        let body = Buffer.concat(chunks);
        try {
          if (fault?.kind === "cutRequest") {
            // the centre gets part of the body and then the connection goes; the device never hears an answer
            this.fired.push(`cutRequest ${path}`);
            await new Promise<void>((ok) => {
              const out = httpRequest({ host: "127.0.0.1", port: this.target, path, method: req.method, headers: req.headers }, () => ok());
              out.on("error", () => ok());
              out.write(body.subarray(0, fault.after), () => { setTimeout(() => { out.destroy(); ok(); }, 300); });
            });
            req.socket.destroy();
            return;
          }
          if (fault?.kind === "rewriteRequest") {
            const json = JSON.parse(body.toString("utf8"));
            this.pagesSeen.push(Array.isArray(json.pages) ? json.pages.length : -1);
            body = Buffer.from(JSON.stringify(fault.fn(json)));
            this.fired.push(`rewriteRequest ${path}`);
          }
          const answer = await this.forward(req.method ?? "GET", path, req.headers, body);
          if (fault?.kind === "sendTwice") {
            const again = await this.forward(req.method ?? "GET", path, req.headers, body);
            this.second.push({ status: again.status, body: again.body.toString("utf8") });
            this.fired.push(`sendTwice ${path}`);
          }
          if (fault?.kind === "loseAnswer") { this.fired.push(`loseAnswer ${path}`); req.socket.destroy(); return; }
          let out = answer.body;
          if (fault?.kind === "rewriteAnswer" && answer.status === 200) {
            const json = JSON.parse(out.toString("utf8"));
            this.pagesSeen.push(Array.isArray(json) ? json.length : -1);
            out = Buffer.from(JSON.stringify(fault.fn(json)));
            this.fired.push(`rewriteAnswer ${path}`);
          }
          const headers = { ...answer.headers, "content-length": String(out.length) };
          delete headers["transfer-encoding"];
          res.writeHead(answer.status, headers);
          if (fault?.kind === "cutAnswer") {
            res.write(out.subarray(0, fault.after));
            this.fired.push(`cutAnswer ${path}`);
            req.socket.destroy();
            return;
          }
          res.end(out);
        } catch {
          req.socket.destroy();
        }
      })());
    });
    this.port = await new Promise<number>((ok) => this.server.listen(0, "127.0.0.1", () => ok((this.server.address() as { port: number }).port)));
  }
  /** The next request of `path` (after `skip` of them) has `fault` done to it. */
  next(path: string, fault: Fault & { skip?: number }) { this.faults.set(path, fault); }
}

type Running = { proc: ChildProcess; log: string[] };
const idOf = (json: { id?: string; node?: { id?: string } }) => json.id ?? json.node!.id!;

describe.skipIf(!isTestDatabase())("the faults of an exchange between two processes over HTTP", () => {
  const procs: ChildProcess[] = [];
  const dirs: string[] = [];
  let proxy: Proxy;
  let centre: Browser, device: Browser;
  let centreEnv: NodeJS.ProcessEnv, deviceEnv: NodeJS.ProcessEnv;
  let centrePort: number, devicePort: number;
  let centreFolder: string;
  let layout: { root: string; data: string; pgdata: string; nodeRecord: string };
  let centreProc: Running | null = null, deviceProc: Running | null = null;

  const stop = async (running: Running | null) => {
    if (!running || running.proc.exitCode !== null) return;
    const left = new Promise<void>((ok) => running.proc.once("exit", () => ok()));
    running.proc.kill("SIGTERM");
    await left;
  };
  const execArgv = (offsetMs: number) => ["--import", tsx, ...(offsetMs ? ["--import", clockOffset] : [])];
  /** The centre's process (again: on the same database), its clock `offsetMs` off. */
  const startCentre = async (offsetMs = 0) => {
    const env: NodeJS.ProcessEnv = { ...centreEnv, ONDEN_TEST_CLOCK_OFFSET_MS: String(offsetMs) };
    if (onPglite) { env.ONDEN_DB_DRIVER = "pglite"; env.ONDEN_PGLITE_DIR = centreFolder; delete env.ONDEN_PGLITE_SNAPSHOT; } else env.DATABASE_URL = urlOf(centreDb);
    const log: string[] = [];
    const proc = fork(join(here, "helpers/peerCentreEntry.ts"), [], { cwd: process.cwd(), env, execArgv: execArgv(offsetMs), stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    centreProc = { proc, log };
    await waitForHealth(`http://127.0.0.1:${centrePort}`, proc, log);
  };
  /** The device's process (again: on the same data folder and port), its clock `offsetMs` off. */
  const startDevice = async (offsetMs = 0) => {
    const log: string[] = [];
    const proc = fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], {
      cwd: layout.data, env: { ...deviceEnv, ONDEN_TEST_CLOCK_OFFSET_MS: String(offsetMs) }, execArgv: execArgv(offsetMs), stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    deviceProc = { proc, log };
    await waitForHealth(`http://127.0.0.1:${devicePort}`, proc, log);
  };

  /** One 「現在同步」 on the device: its report (`done`, or the step and the code where it stopped). */
  const exchange = async () => {
    const res = await proxy.gate.during(() => device.call("/api/peer/hub/exchange", { method: "POST" }));
    expect(res.status, res.text).toBe(200);
    if (process.env.DEBUG_PEER && !res.json.done) console.log("EXCHANGE", JSON.stringify(res.json), "\nDEVICE LOG", deviceProc?.log.join("").slice(-3000));
    return res.json as { done: boolean; step?: string; code?: string; pulled?: { stored: number }; pushed?: { stored: number } };
  };
  const stopped = (r: { done: boolean; step?: string; code?: string }) => (r.done ? "done" : `${r.step}:${r.code}`);
  const write = async (who: Browser, title: string, body = "") => {
    const res = await who.call("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n${body || randomUUID()}` } });
    expect(res.status, res.text).toBeLessThan(300);
    return idOf(res.json);
  };
  /** Whether `who` holds note `id` (alive), with its title. */
  const holds = async (who: Browser, id: string) => {
    const res = await who.call(`/api/nodes/${id}`);
    return res.status === 200 ? (res.json.title as string) : null;
  };
  /** The centre's replicated state and its own bookkeeping, read straight from its database (a real Postgres); on PGlite null (its folder belongs to its process). */
  const centreState = async (): Promise<string | null> => onPglite ? null : admin(async (c) => JSON.stringify({
    notes: (await c.query(`SELECT id, title, markdown, deleted_at, parent_id, space_id FROM content_nodes ORDER BY id`)).rows,
    stamps: (await c.query(`SELECT count(*)::text AS n, md5(string_agg(table_name || row_key || field || origin || seq::text || hlc_wall::text, ',' ORDER BY table_name, row_key, field, origin, seq)) AS h FROM sync_stamps`)).rows,
    origins: (await c.query(`SELECT workspace_id, origin, vouched_by, have FROM sync_origins ORDER BY workspace_id, origin`)).rows,
    clock: (await c.query(`SELECT workspace_id, next_seq::text, hlc_wall::text, hlc_counter, merge_batches::text FROM sync_clock ORDER BY workspace_id`)).rows,
    events: (await c.query(`SELECT count(*)::text AS n FROM domain_events`)).rows,
  }), centreDb);

  beforeAll(async () => {
    const parent = mkdtempSync(join(tmpdir(), "onden-peer-faults-"));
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
      ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, ONDEN_TEST_DISABLE_PEER_SCHEDULE: "1", TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
    };
    await Promise.all([startCentre(), startDevice()]);
    proxy = new Proxy(centrePort);
    await proxy.start();
    centre = new Browser(`http://127.0.0.1:${centrePort}`);
    device = new Browser(`http://127.0.0.1:${devicePort}`);
    await centre.signUp("owner@centre.test");
    await device.signUp("owner@device.test");

    // paired through the owner's phone and joined, as the owner does it (peerJoinTwoProcess proves each step of this)
    const hubUrl = `http://127.0.0.1:${proxy.port}`;
    await write(centre, "Before the join");
    const shown = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電" } });
    expect([shown.status, shown.json.state], shown.text).toEqual([200, "pairing"]);
    const requestId = new URL(shown.json.qr as string).searchParams.get("pair")!;
    const confirmed = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await centre.ticket("admit_node") } });
    expect(confirmed.status, confirmed.text).toBe(200);
    expect((await device.call("/api/peer/hub/collect", { method: "POST" })).json.state).toBe("added");
    const joined = await device.call("/api/peer/hub/join", { method: "POST" });
    expect(joined.status, joined.text).toBe(200);
    if (!onPglite) {
      // the labels of the snapshot it joined from are kept with its cut (migration 299): A3 asks those, not what a later version of the centre carries
      const row = await admin(async (c) => (await c.query(`SELECT served_cut::text, joined_cut::text, served_labels FROM sync_peers WHERE peer_role = 'device'`)).rows[0] as { served_cut: string; joined_cut: string; served_labels: string[] }, centreDb);
      expect(row.joined_cut).toBe(row.served_cut);
      expect(row.served_labels).toContain("content_nodes");
    }
    expect(stopped(await exchange())).toBe("done");
  }, SLOW);

  afterAll(async () => {
    proxy?.server.close();
    for (const p of procs) if (p.exitCode === null) p.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    if (!onPglite) await admin((c) => c.query(`DROP DATABASE IF EXISTS "${centreDb}" WITH (FORCE)`));
  }, 120_000);

  const step1 = async () => { // cut midway: a pull's answer cut, a push's request cut, a push's answer lost; nothing half taken, and the next exchange brings everything once
    const c1 = await write(centre, "Centre, before the cut");
    const d1 = await write(device, "Device, before the cut");
    let c0 = await centreState();
    proxy.next("/api/peer/pull", { kind: "cutAnswer", after: 200 });
    expect(stopped(await exchange())).toBe("pull:peer_unreachable");
    expect(proxy.fired.at(-1)).toBe("cutAnswer /api/peer/pull");
    expect(await holds(device, c1)).toBeNull();
    expect(await holds(centre, d1)).toBeNull();
    expect(await centreState()).toBe(c0);

    // the push's request reaches the centre only in part: the centre takes nothing (the pull before it went through: the device holds the centre's note now)
    proxy.next("/api/peer/push", { kind: "cutRequest", after: 300 });
    expect(stopped(await exchange())).toBe("push:peer_unreachable");
    expect(proxy.fired.at(-1)).toBe("cutRequest /api/peer/push");
    expect(await holds(device, c1)).toBe("Centre, before the cut");
    expect(await holds(centre, d1)).toBeNull();

    // the push's answer lost: the centre took it, the device does not know; the next push carries nothing the centre lacks and stores nothing
    proxy.next("/api/peer/push", { kind: "loseAnswer" });
    expect(stopped(await exchange())).toBe("push:peer_unreachable");
    expect(proxy.fired.at(-1)).toBe("loseAnswer /api/peer/push");
    expect(await holds(centre, d1)).toBe("Device, before the cut");
    c0 = await centreState();
    const again = await exchange();
    expect(stopped(again)).toBe("done");
    expect([again.pulled?.stored, again.pushed?.stored]).toEqual([0, 0]);
    expect(await centreState()).toBe(c0);
  };

  const step2 = async () => { // the same piece twice: a push sent again as it was stores nothing more; a page twice in one push is refused and nothing of it taken
    const d2 = await write(device, "Device, sent twice");
    proxy.next("/api/peer/push", { kind: "sendTwice" });
    expect(stopped(await exchange())).toBe("done");
    expect(proxy.fired.at(-1)).toBe("sendTwice /api/peer/push");
    // the second time carries the same turn codes: an answer the device never heard, not a copy of it (services/peerTurn.ts); the bundle is all held already
    expect(proxy.second.at(-1)!.status, proxy.second.at(-1)!.body).toBe(200);
    expect(JSON.parse(proxy.second.at(-1)!.body).stored).toBe(0);
    expect(await holds(centre, d2)).toBe("Device, sent twice");
    const c0 = await centreState();
    expect(stopped(await exchange())).toBe("done");
    expect(await centreState()).toBe(c0);

    const d3 = await write(device, "Device, a page twice");
    const before = await centreState();
    proxy.next("/api/peer/push", { kind: "rewriteRequest", fn: (body) => ({ ...body, pages: [...body.pages, body.pages[0]] }) });
    const twice = await exchange();
    expect(twice.done).toBe(false);
    expect(twice.step).toBe("push");
    expect(await holds(centre, d3)).toBeNull();
    expect(await centreState()).toBe(before);
    expect(stopped(await exchange())).toBe("done");
    expect(await holds(centre, d3)).toBe("Device, a page twice");
  };

  const step3 = async () => { // pages out of order, both ways: a pull's pages and a push's pages reversed are taken as they are
    // bundles of more than one page (a page is at most 4 MB: spine/stampedBundle.ts PAGE_BYTES): three notes of about 1.5 MB on each side
    const big = (n: number) => `${"大".repeat(500_000)} ${n}`;
    const onCentre = [await write(centre, "Big on the centre 1", big(1)), await write(centre, "Big on the centre 2", big(2)), await write(centre, "Big on the centre 3", big(3))];
    const onDevice = [await write(device, "Big on the device 1", big(4)), await write(device, "Big on the device 2", big(5)), await write(device, "Big on the device 3", big(6))];
    proxy.next("/api/peer/pull", { kind: "rewriteAnswer", fn: (pages) => [...pages].reverse() });
    proxy.next("/api/peer/push", { kind: "rewriteRequest", fn: (body) => ({ ...body, pages: [...body.pages].reverse() }) });
    const seen = proxy.pagesSeen.length;
    expect(stopped(await exchange())).toBe("done");
    expect(proxy.fired.slice(-2)).toEqual(["rewriteAnswer /api/peer/pull", "rewriteRequest /api/peer/push"]);
    for (const n of proxy.pagesSeen.slice(seen)) expect(n).toBeGreaterThan(1);
    for (const [i, id] of onCentre.entries()) expect(await holds(device, id)).toBe(`Big on the centre ${i + 1}`);
    for (const [i, id] of onDevice.entries()) expect(await holds(centre, id)).toBe(`Big on the device ${i + 1}`);
  };

  const stepSeveralRequests = async () => { // more than 25 MB of changes on the device: several push requests, cut at the second and offered again
    // three notes of about 9 MB each as their row carries them, and a short one
    const large = [await write(device, "Very large 1", "長".repeat(1_500_000)), await write(device, "Very large 2", "寬".repeat(1_500_000)), await write(device, "Very large 3", "高".repeat(1_500_000))];
    const short = await write(device, "Short beside the very large");
    proxy.next("/api/peer/push", { kind: "cutRequest", after: 1_000_000, skip: 1 });
    expect(stopped(await exchange())).toBe("push:peer_unreachable");
    expect(proxy.fired.at(-1)).toBe("cutRequest /api/peer/push");
    for (const id of [...large, short]) expect(await holds(centre, id)).toBeNull();
    const before = proxy.asked.filter((p) => p === "/api/peer/push").length;
    expect(stopped(await exchange())).toBe("done");
    expect(proxy.asked.filter((p) => p === "/api/peer/push").length - before).toBeGreaterThan(1);
    for (const [i, id] of large.entries()) expect(await holds(centre, id)).toBe(`Very large ${i + 1}`);
    expect(await holds(centre, short)).toBe("Short beside the very large");
  };

  const stepMedia = async () => {
    // The note exchange and the byte rail are separate: prove both directions with
    // real centre/device processes, authenticated peer routes, and the stored bytes.
    const centreBytes = Buffer.from("ID3 ONDEN CENTRE MEDIA ROUNDTRIP");
    const uploadedCentre = await centre.upload("/api/media", "centre.mp3", centreBytes);
    expect(uploadedCentre.status, uploadedCentre.text).toBe(200);
    const centreUrl = uploadedCentre.json.url as string;
    expect(centreUrl).toMatch(/^\/api\/media\/[0-9a-f]{32}\.mp3$/);
    await write(centre, "Centre attachment", `![centre](${centreUrl})`);
    expect(stopped(await exchange())).toBe("done");
    const pulled = await device.call(centreUrl);
    expect(pulled.status, pulled.text).toBe(200);
    expect(Buffer.from(pulled.text).equals(centreBytes)).toBe(true);
    expect((await device.call("/api/peer/hub")).json.sync.mediaPending).toBe(0);
    expect((await device.call("/api/peer/hub")).json.sync.mediaError).toBeNull();

    const deviceBytes = Buffer.from("ID3 ONDEN DEVICE MEDIA ROUNDTRIP");
    const uploadedDevice = await device.upload("/api/media", "device.mp3", deviceBytes);
    expect(uploadedDevice.status, uploadedDevice.text).toBe(200);
    const deviceUrl = uploadedDevice.json.url as string;
    expect(deviceUrl).toMatch(/^\/api\/media\/[0-9a-f]{32}\.mp3$/);
    await write(device, "Device attachment", `![device](${deviceUrl})`);
    expect(stopped(await exchange())).toBe("done");
    const pushed = await centre.call(deviceUrl);
    expect(pushed.status, pushed.text).toBe(200);
    expect(Buffer.from(pushed.text).equals(deviceBytes)).toBe(true);
  };

  const stepMediaDiffers = async () => {
    // One attachment name with other bytes on each side (names are random, so nothing can say which is right): the exchange
    // leaves both files as they are, says so, and the next exchange says the same. The device's file is written into its
    // own media folder, the centre's through its upload route and then replaced on disk with the other bytes.
    const centreMedia = join(process.cwd(), "content", "media");
    const deviceMedia = join(layout.data, "content", "media");
    mkdirSync(deviceMedia, { recursive: true });
    const centreBytes = Buffer.from("ID3 ONDEN BYTES HELD BY THE CENTRE");
    const deviceBytes = Buffer.from("ID3 ONDEN OTHER BYTES HELD BY THE DEVICE");
    const uploaded = await centre.upload("/api/media", "differs.mp3", centreBytes);
    expect(uploaded.status, uploaded.text).toBe(200);
    const url = uploaded.json.url as string;
    const file = url.split("/").pop()!;
    try {
      writeFileSync(join(deviceMedia, file), deviceBytes);
      await write(centre, "Attachment that differs", `![x](${url})`);
      for (let round = 0; round < 2; round++) {
        expect(stopped(await exchange())).toBe("done");
        const sync = (await device.call("/api/peer/hub")).json.sync;
        expect([sync.mediaPending, sync.mediaDiffering, sync.mediaError]).toEqual([0, 1, null]);
        expect(Buffer.from((await device.call(url)).text).equals(deviceBytes)).toBe(true);
        expect(Buffer.from((await centre.call(url)).text).equals(centreBytes)).toBe(true);
      }
    } finally {
      rmSync(join(centreMedia, file), { force: true });
    }
  };

  const step4 = async () => { // clocks more than 10 minutes apart, both ways: nothing is pulled or pushed; a write made ahead is refused by the other side, nothing taken, until real time catches up
    // the device's clock ahead: it neither pulls nor pushes, and says so
    await stop(deviceProc);
    await startDevice(AHEAD_MS);
    const ahead = await write(device, "Written on a clock ahead");
    const fromCentre = await write(centre, "Centre, while the device's clock is ahead");
    let c0 = await centreState();
    expect(stopped(await exchange())).toBe("have:peer_clock_apart");
    expect(await holds(device, fromCentre)).toBeNull();
    expect(await centreState()).toBe(c0);
    // set right: the write keeps the reading it was made with, which the centre refuses (more than 10 minutes ahead of its clock); the pull goes through
    await stop(deviceProc);
    await startDevice(0);
    const setRightAt = Date.now();
    c0 = await centreState();
    expect(stopped(await exchange())).toBe("push:stamp_clock_ahead");
    expect(await holds(device, fromCentre)).toBe("Centre, while the device's clock is ahead");
    expect(await holds(centre, ahead)).toBeNull();
    expect(await centreState()).toBe(c0);
    // once real time is less than 10 minutes behind the write, it goes through
    await new Promise((r) => setTimeout(r, Math.max(0, AHEAD_MS - 10 * 60_000 + 5_000 - (Date.now() - setRightAt))));
    expect(stopped(await exchange())).toBe("done");
    expect(await holds(centre, ahead)).toBe("Written on a clock ahead");

    // the centre's clock ahead: the device neither pulls nor pushes; set right, the centre's write is refused by the device, which takes nothing and pushes nothing
    await stop(centreProc);
    await startCentre(AHEAD_MS);
    const centreAhead = await write(centre, "Written on the centre's clock ahead");
    const fromDevice = await write(device, "Device, while the centre's clock is ahead");
    c0 = await centreState();
    expect(stopped(await exchange())).toBe("have:peer_clock_apart");
    expect(await holds(device, centreAhead)).toBeNull();
    expect(await centreState()).toBe(c0);
    await stop(centreProc);
    await startCentre(0);
    const centreSetRightAt = Date.now();
    expect(stopped(await exchange())).toBe("take:stamp_clock_ahead");
    expect(await holds(device, centreAhead)).toBeNull();
    expect(await holds(centre, fromDevice)).toBeNull();
    await new Promise((r) => setTimeout(r, Math.max(0, AHEAD_MS - 10 * 60_000 + 5_000 - (Date.now() - centreSetRightAt))));
    expect(stopped(await exchange())).toBe("done");
    expect(await holds(device, centreAhead)).toBe("Written on the centre's clock ahead");
    expect(await holds(centre, fromDevice)).toBe("Device, while the centre's clock is ahead");
  };

  // One side put back to an older copy. The desktop recognises a data folder put back behind its record (<userData>.node-record.json, packages/desktop/src/
  // nodeRenewal.mjs) and takes a new node id before anything else: the device then stops before asking the centre anything (peer_device_restored). Put back
  // WITH its record (or another way it cannot see) it brings an old turn code, which the centre takes for a copy of the device (§3.7): refused, nothing taken.
  const step5 = async () => {
    await stop(deviceProc);
    const copy = join(dirname(layout.pgdata), "pgdata-copy"), recordCopy = `${layout.nodeRecord}.copy`;
    cpSync(layout.pgdata, copy, { recursive: true });
    cpSync(layout.nodeRecord, recordCopy);
    await startDevice(0);
    await write(device, "After the copy was made");
    expect(stopped(await exchange())).toBe("done");
    const putBack = async (withRecord: boolean) => {
      await stop(deviceProc);
      rmSync(layout.pgdata, { recursive: true, force: true });
      cpSync(copy, layout.pgdata, { recursive: true });
      if (withRecord) cpSync(recordCopy, layout.nodeRecord);
      await startDevice(0);
    };

    // with its record: not seen on the device; the centre sees an old turn code
    await putBack(true);
    const onTheCopy = await write(device, "Written on the copy");
    let c0 = await centreState();
    expect(stopped(await exchange())).toBe("have:peer_clone_suspected");
    expect(await holds(centre, onTheCopy)).toBeNull();
    expect(await centreState()).toBe(c0);
    if (!onPglite) {
      const row = await admin(async (c) => (await c.query(`SELECT clone_suspected_at IS NOT NULL AS clone, last_refusal_code FROM sync_peers WHERE peer_role = 'device'`)).rows[0], centreDb);
      expect(row).toEqual({ clone: true, last_refusal_code: "peer_clone_suspected" });
    }

    // without it: the desktop takes a new node id as it opens, and the device asks the centre nothing
    await putBack(false);
    const asked = proxy.asked.length;
    c0 = await centreState();
    expect(stopped(await exchange())).toBe("check:peer_device_restored");
    expect(proxy.asked.length).toBe(asked);
    expect(await centreState()).toBe(c0);
  };

  it("one story, in this order (the tests of a file run shuffled, and each step leaves the two processes where the next one starts): cut midway; the same piece twice; pages out of order; a push in several requests; attachment bytes both ways; an attachment with other bytes on each side; clocks apart both ways; one side put back", async () => {
    for (const [name, step] of [["cut midway", step1], ["the same piece twice", step2], ["pages out of order", step3], ["several requests", stepSeveralRequests], ["attachment bytes", stepMedia], ["attachment that differs", stepMediaDiffers], ["clocks apart", step4], ["one side put back", step5]] as const) {
      try { await step(); } catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { message: `${name}: ${e instanceof Error ? e.message : String(e)}` }); }
    }
  }, 2_400_000);
});
