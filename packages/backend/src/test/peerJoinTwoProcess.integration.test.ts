// realPostgresAlso: the centre's database is a real Postgres here (the way the owner's server runs); on PGlite both processes hold an in-memory PGlite.
// Pairing and joining between TWO REAL PROCESSES over HTTP, from the desktop app's first open (transport batch 8; docs/architecture/proposals/own-node-transport-2026-11-22.md §3.1, §3.2, row 8 of
// §6): a centre (the backend's server.ts, on its own database) and a device (the desktop app's own server entry, packages/desktop/src/serverEntry.mjs, on
// PGlite on disk, with the desktop's environment). Between them a proxy this test controls, to lose an answer, cut a stream or hold a request the way a
// network or a stopped computer does. What is proved: a photographed QR code (the request id without S) collects nothing; another request's six digits are
// refused; a lost collect answer is collected again; a join cut midway leaves the device's empty database and is started again; a device that stops after
// its import and before it told the centre finishes the join after a restart without taking the snapshot again; after the join the device holds the centre's
// notes, and one exchange (the device's 「現在同步」) brings what each side wrote after the join to the other; on a real Postgres also that a request runs out after 10 minutes and that each refusal leaves the centre's tables as they were.
//
// Both processes run the backend from source with tsx, as the other two-process tests do: the device starts in its own data folder, so tsx is pointed at the
// backend's tsconfig (TSX_TSCONFIG_PATH), whose paths read @onden/markdown and the other workspace packages from their sources (no build needed).
import { fork, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { buildDatabase } from "./helpers/databaseBuild.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { UNFINISHED_TRANSPORT_TEST } from "../services/peerAdmission.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const centreDb = `peerjoin_${randomUUID().replaceAll("-", "").slice(0, 10)}_test`;
const urlOf = (database: string) => { const url = new URL(process.env.DATABASE_URL!); url.pathname = `/${database}`; return url.toString(); };
const PASSWORD = "a long password for the owner";

async function admin<T>(fn: (c: pg.Client) => Promise<T>, database?: string): Promise<T> {
  const c = new pg.Client({ connectionString: database ? urlOf(database) : process.env.DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}

async function waitForHealth(base: string, proc: ChildProcess, log: string[]): Promise<void> {
  const end = Date.now() + 600_000;
  while (Date.now() < end) {
    if (proc.exitCode !== null) throw new Error(`the process left (${proc.exitCode}):\n${log.join("").slice(-4000)}`);
    try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no answer from ${base}:\n${log.join("").slice(-4000)}`);
}

/** A person's browser on one server: keeps the sign-in cookie. */
class Browser {
  private cookies = new Map<string, string>();
  constructor(readonly base: string) {}
  async call(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const res = await fetch(`${this.base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(path.startsWith("/api/auth/") ? { origin: this.base } : {}),
        ...init.headers,
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const at = pair!.indexOf("="); this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1)); }
    const text = await res.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  }
  async signUp(email: string) {
    const res = await this.call("/api/auth/sign-up/email", { method: "POST", body: { email, password: PASSWORD, name: "Owner" } });
    expect(res.status, res.text).toBe(200);
    expect((await this.call("/api/bootstrap")).status).toBe(200); // the first request as the person makes their actor (the owner: first sign-up)
  }
}

/** What the app's first open does that could write (frontend hooks/useLandingNote.ts: today's note; hooks/useUnseenChanges.ts: the newest change marked
 *  seen for a new account): it asks the backend whether the database waits for another device's notes (lib/data reads.workspace.waitingForJoin) and makes
 *  them only when it does not. The frontend's own tests check that the hooks ask; this replays the same requests, so the device's answer decides. */
async function appFirstOpen(browser: Browser): Promise<{ made: string[] }> {
  const asked = await browser.call("/api/snapshot/readiness");
  if (asked.json?.ready === true && asked.json.waiting === true) return { made: [] };
  const today = await browser.call("/api/nodes", { method: "POST", body: { title: new Date().toISOString().slice(0, 10), markdown: "" } });
  expect(today.status, today.text).toBeLessThan(300);
  const seen = await browser.call("/api/me/prefs/changesSeen", { method: "PUT", body: { value: "2026-12-05-first-open" } });
  expect(seen.status, seen.text).toBe(200);
  return { made: ["today's note", "changesSeen"] };
}

/** Between the device and the centre: passes every request on, and can lose the next answer of a path, or cut its answer after some bytes. */
class Proxy {
  server!: Server;
  port = 0;
  private faults = new Map<string, { kind: "lose" } | { kind: "cut"; after: number } | { kind: "hold"; then: () => Promise<void> }>();
  /** The faults that did happen, in order ("lose /api/…", "cut /api/…", "hold /api/…"): a step that failed for another reason did not prove what it meant to. */
  readonly fired: string[] = [];
  /** Every path that reached the centre through here, in order. */
  readonly passed: string[] = [];
  constructor(private readonly target: number) {}
  async start() {
    this.server = createServer((req, res) => {
      const fault = this.faults.get(req.url ?? "");
      if (fault) this.faults.delete(req.url ?? "");
      // the request never reaches the centre: `then` runs first (it stops the device), then the connection goes
      if (fault?.kind === "hold") { this.fired.push(`hold ${req.url}`); void fault.then().finally(() => req.socket.destroy()); return; }
      this.passed.push(req.url ?? "");
      const out = httpRequest({ host: "127.0.0.1", port: this.target, path: req.url, method: req.method, headers: req.headers }, (answer) => {
        if (fault?.kind === "lose") { answer.resume(); answer.on("end", () => { this.fired.push(`lose ${req.url}`); req.socket.destroy(); }); return; } // the centre answered; the device never hears it
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        let sent = 0;
        answer.on("data", (chunk: Buffer) => {
          if (fault?.kind === "cut" && sent + chunk.length > fault.after) { res.write(chunk.subarray(0, Math.max(0, fault.after - sent))); this.fired.push(`cut ${req.url}`); answer.destroy(); req.socket.destroy(); return; }
          sent += chunk.length;
          res.write(chunk);
        });
        answer.on("end", () => res.end());
      });
      out.on("error", () => req.socket.destroy());
      req.pipe(out);
    });
    this.port = await new Promise<number>((ok) => this.server.listen(0, "127.0.0.1", () => ok((this.server.address() as { port: number }).port)));
  }
  lose(path: string) { this.faults.set(path, { kind: "lose" }); }
  cut(path: string, after: number) { this.faults.set(path, { kind: "cut", after }); }
  hold(path: string, then: () => Promise<void>) { this.faults.set(path, { kind: "hold", then }); }
}

/** The centre's own tables of pairing, read straight from its database (a real Postgres only: an in-memory PGlite belongs to its process). */
const centreTables = () => admin(async (c) => JSON.stringify({
  requests: (await c.query(`SELECT * FROM sync_peer_requests ORDER BY id`)).rows,
  peers: (await c.query(`SELECT * FROM sync_peers ORDER BY id`)).rows,
  origins: (await c.query(`SELECT * FROM sync_origins ORDER BY workspace_id, origin`)).rows,
}), centreDb);

describe.skipIf(!isTestDatabase())("pairing and joining between two processes over HTTP", () => {
  const procs: ChildProcess[] = [];
  const dirs: string[] = [];
  let proxy: Proxy;
  let centre: Browser, device: Browser;
  /** Start the device's process (again: on the same data folder and port), and stop it the way the desktop shell does (SIGTERM: it closes its database). */
  let startDevice: () => Promise<void>;
  let stopDevice: () => Promise<void>;

  beforeAll(async () => {
    if (!onPglite) {
      await admin((c) => c.query(`CREATE DATABASE "${centreDb}"`));
      await admin((c) => buildDatabase(c), centreDb);
    }
    const centrePort = await freePort(), devicePort = await freePort();
    const quiet = { VITEST: "", VITEST_WORKER_ID: "", ONDEN_TEST_DB_KEEP: "", NODE_DISABLE_COMPILE_CACHE: "1", LOG_LEVEL: "warn" };
    const centreBase = `http://127.0.0.1:${centrePort}`;
    const centreEnv: NodeJS.ProcessEnv = {
      ...process.env, ...quiet,
      // not "test": server.ts does not boot under NODE_ENV=test
      NODE_ENV: "development",
      // the transport is refused at start until batches 1–6 of the permanent-delete redesign are merged (peerAdmission.ts transportStartProblem); this test's own
      // throwaway databases are the one place it runs before then
      ONDEN_PEER_TRANSPORT: "1", [UNFINISHED_TRANSPORT_TEST.name]: UNFINISHED_TRANSPORT_TEST.value, PORT: String(centrePort), ONDEN_LISTEN_HOST: "127.0.0.1",
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), ONDEN_SECRET_KEY: randomBytes(32).toString("hex"),
      BETTER_AUTH_URL: centreBase, CORS_ORIGIN: centreBase, ONDEN_SIGNUP: "first-only",
    };
    if (onPglite) { centreEnv.ONDEN_PGLITE_DIR = "memory://"; } else centreEnv.DATABASE_URL = urlOf(centreDb);
    const centreLog: string[] = [];
    const c = spawn("npx", ["tsx", "src/server.ts"], { cwd: backendDir, env: centreEnv });
    c.stdout.on("data", (d: Buffer) => centreLog.push(String(d))); c.stderr.on("data", (d: Buffer) => centreLog.push(String(d)));
    procs.push(c);

    // the device: the desktop app's own entry and environment (packages/desktop/src/backendProcess.mjs backendEnv), the backend run from source
    const desktop = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> };
    const layoutOf = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => { root: string; data: string; pgdata: string }; ensureDataDirs: (l: unknown) => void };
    // the desktop keeps a record next to its data folder (dataLayout nodeRecord), so the folder goes inside one of this test's own
    const parent = mkdtempSync(join(tmpdir(), "onden-peer-device-"));
    dirs.push(parent);
    const layout = layoutOf.dataLayout(join(parent, "userData"));
    layoutOf.ensureDataDirs(layout);
    // the desktop's own PGlite in its data folder, migrated from nothing as the desktop's is: NOT from the run's migrated copy, which carries one node id, so a
    // centre and a device made from it would be one node (the centre refuses that pairing: peer_node_is_self). On disk, so a restart keeps it.
    const deviceEnv = {
      ...desktop.backendEnv({ layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: devicePort, origin: `http://127.0.0.1:${devicePort}`, timezone: "UTC" }),
      ...quiet, ONDEN_PEER_TRANSPORT: "1", [UNFINISHED_TRANSPORT_TEST.name]: UNFINISHED_TRANSPORT_TEST.value, TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
    };
    const deviceLog: string[] = [];
    // tsx by its file (the process starts in the device's data folder, where the package name resolves to nothing)
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    let d: ChildProcess | null = null;
    startDevice = async () => {
      const started = fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], { cwd: layout.data, env: deviceEnv, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] });
      started.stdout!.on("data", (x: Buffer) => deviceLog.push(String(x))); started.stderr!.on("data", (x: Buffer) => deviceLog.push(String(x)));
      procs.push(started);
      d = started;
      await waitForHealth(`http://127.0.0.1:${devicePort}`, started, deviceLog);
    };
    stopDevice = async () => {
      const running = d;
      if (!running || running.exitCode !== null) return;
      const left = new Promise<void>((ok) => running.once("exit", () => ok()));
      running.kill("SIGTERM");
      await left;
    };

    await Promise.all([waitForHealth(centreBase, c, centreLog), startDevice()]);
    proxy = new Proxy(centrePort);
    await proxy.start();
    centre = new Browser(centreBase);
    device = new Browser(`http://127.0.0.1:${devicePort}`);
    await centre.signUp("owner@centre.test");
    await device.signUp("owner@device.test");
  }, 900_000);

  afterAll(async () => {
    proxy?.server.close();
    for (const p of procs) p.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    if (!onPglite) await admin((c) => c.query(`DROP DATABASE IF EXISTS "${centreDb}" WITH (FORCE)`));
  }, 120_000);

  it("from the desktop app's first open (which makes nothing on its own), pairs through the owner's phone, survives a lost answer, a join cut midway and a stop before the centre heard of the join, and the device then holds the centre's notes", async () => {
    // The first open, and a second one, leave the database still taking a join. A step of this story and not a test of its own: the join below ends
    // the waiting, so a separate test would pass only when it happened to run first.
    for (const open of ["first", "again"]) {
      expect(await appFirstOpen(device), `${open} open`).toEqual({ made: [] });
      const readiness = await device.call("/api/snapshot/readiness");
      expect(readiness.json, `${open} open`).toEqual({ ready: true, holds: { own_notes: 0, trash: 0, own_tags: 0, spaces: 0, files: 0, prefs: 0 }, waiting: true });
    }
    const titles = ["第一則", "Second note", "第三則：有內文"];
    const made: string[] = [];
    for (const title of titles) {
      const res = await centre.call("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n內文 ${randomUUID()}` } });
      expect(res.status, res.text).toBeLessThan(300);
      made.push(res.json.id ?? res.json.node?.id);
    }
    const hubUrl = `http://127.0.0.1:${proxy.port}`;
    expect((await device.call("/api/peer/hub")).json).toEqual({ state: "none" });
    // the join screen is the device's own owner's: nobody signed in gets past the door on any of its routes
    const passerby = new Browser(device.base);
    for (const [method, path] of [["GET", "/api/peer/hub"], ["POST", "/api/peer/hub/pair"], ["POST", "/api/peer/hub/collect"], ["POST", "/api/peer/hub/join"], ["POST", "/api/peer/hub/cancel"], ["POST", "/api/peer/hub/exchange"]] as const) {
      expect((await passerby.call(path, { method, body: method === "GET" ? undefined : {} })).status, `${method} ${path} anonymous on the device`).toBe(401);
    }
    // a pairing started and cancelled: the screen is back to nothing started (the centre's request runs out by itself)
    const started = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "取消的那次" } });
    expect([started.status, started.json.state]).toEqual([200, "pairing"]);
    const cancelled = await device.call("/api/peer/hub/cancel", { method: "POST" });
    expect([cancelled.status, cancelled.json]).toEqual([200, { cancelled: true }]);
    expect((await device.call("/api/peer/hub")).json).toEqual({ state: "none" });

    if (!onPglite) {
      // a request runs out after 10 minutes (the centre's clock): moved back by 10 minutes on the centre, the device's next ask forgets the pairing
      const early = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電" } });
      expect(early.json.state).toBe("pairing");
      await admin((c) => c.query(`UPDATE sync_peer_requests SET created_at = created_at - interval '10 minutes', expires_at = expires_at - interval '10 minutes'`), centreDb);
      const ran = await device.call("/api/peer/hub/collect", { method: "POST" });
      expect([ran.status, ran.json.error]).toEqual([410, "peer_request_expired"]);
      expect((await device.call("/api/peer/hub")).json).toEqual({ state: "none" });
    }

    const shown = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電" } });
    expect(shown.status, shown.text).toBe(200);
    expect(shown.json).toMatchObject({ state: "pairing", hubUrl, code: expect.stringMatching(/^\d{6}$/) });
    const qr = new URL(shown.json.qr as string);
    const requestId = qr.searchParams.get("pair")!;
    expect(`${qr.origin}`).toBe(hubUrl);
    expect(shown.json.qr).not.toMatch(/secret|ondp_/);

    // a photographed QR code: the request id, without S, collects nothing (before the confirmation and after it)
    const before = onPglite ? null : await centreTables();
    const thief = new Browser(centre.base);
    const stolen = await thief.call("/api/peer/pair/collect", { method: "POST", body: { requestId, secret: randomBytes(32).toString("base64url") } });
    expect([stolen.status, stolen.json.error]).toEqual([404, "peer_request_unknown"]);
    if (!onPglite) expect(await centreTables()).toEqual(before);

    // the owner's phone: the page shows the device's name and kind but not its six digits; the owner types them. Another number is refused and counted on the
    // request (nothing else changes); the digits the device shows, with the password, admit it
    const page = await centre.call(`/api/peer/pair/${requestId}`);
    expect(page.json).toMatchObject({ name: "辦公室的筆電", kind: "desktop" });
    expect(page.text).not.toContain(shown.json.code);
    const ticketFor = async () => (await centre.call("/api/fresh-proof", { method: "POST", body: { purpose: "admit_node", evidence: { kind: "password", password: PASSWORD } } })).json.ticket as string;
    const otherDigits = String((Number(shown.json.code) + 1) % 1_000_000).padStart(6, "0");
    const wrong = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: otherDigits }, headers: { "x-onden-fresh-proof": await ticketFor() } });
    expect([wrong.status, wrong.json.error]).toEqual([409, "peer_code_mismatch"]);
    if (!onPglite) {
      const after = JSON.parse(await centreTables()), was = JSON.parse(before!);
      expect(after.requests.map((r: { id: string; wrong_codes: number }) => [r.id === requestId, r.wrong_codes])).toEqual(was.requests.map((r: { id: string }) => [r.id === requestId, r.id === requestId ? 1 : 0]));
      expect({ ...after, requests: after.requests.map(({ wrong_codes: _, ...r }: Record<string, unknown>) => r) }).toEqual({ ...was, requests: was.requests.map(({ wrong_codes: _, ...r }: Record<string, unknown>) => r) });
    }
    const added = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await ticketFor() } });
    expect(added.status, added.text).toBe(200);
    expect((await thief.call("/api/peer/pair/collect", { method: "POST", body: { requestId, secret: randomBytes(32).toString("base64url") } })).json.error).toBe("peer_request_unknown");

    // the device asks; the centre's answer is lost on the way: the device is still waiting, and its next ask collects (another credential)
    proxy.lose("/api/peer/pair/collect");
    const lost = await device.call("/api/peer/hub/collect", { method: "POST" });
    expect([lost.status, lost.json.error]).toEqual([503, "peer_unreachable"]);
    expect((await device.call("/api/peer/hub")).json.state).toBe("pairing");
    const collected = await device.call("/api/peer/hub/collect", { method: "POST" });
    expect(collected.json).toEqual({ state: "added", hubUrl });
    expect(proxy.fired).toEqual(["lose /api/peer/pair/collect"]);
    // A1 does not hold the join up on a server just set up: its owner, the first to sign up, is in its one shared space, and the empty owner-only space an
    // older migration made before anyone signed up is gone (migration 233); nobody adds the owner to a space here
    const overview = (await centre.call("/api/spaces/overview")).json as { owner_id: string; spaces: Array<{ members: Array<{ actor_id: string }> }> };
    expect(overview.spaces.length).toBeGreaterThan(0);
    expect(overview.spaces.filter((s) => !s.members.some((m) => m.actor_id === overview.owner_id))).toEqual([]);

    // the join is cut midway: the device keeps its empty database (it can join again), the centre has not recorded a join
    proxy.cut("/api/peer/snapshot", 3000);
    const cut = await device.call("/api/peer/hub/join", { method: "POST" });
    expect(cut.status, cut.text).toBeGreaterThanOrEqual(400);
    expect(proxy.fired.at(-1)).toBe("cut /api/peer/snapshot"); // it failed because the stream was cut, not for anything before it
    expect((await device.call("/api/peer/hub")).json.state).toBe("added");
    expect((await device.call("/api/snapshot/readiness")).json.ready).toBe(true);
    if (!onPglite) expect(JSON.parse(await centreTables()).peers.map((p: { joined_cut: unknown }) => p.joined_cut)).toEqual([null]);

    // again, whole, but the device stops after its import and before the centre hears of it (the request never reaches the centre). After a restart the
    // device is still `added`, and finishing the join tells the centre the cut the device's own join record holds: no second snapshot is taken
    proxy.hold("/api/peer/joined", stopDevice);
    const stopped = await device.call("/api/peer/hub/join", { method: "POST" }).then((r) => r.status, () => "the device stopped");
    expect(stopped).toBe("the device stopped");
    expect(proxy.fired.at(-1)).toBe("hold /api/peer/joined");
    if (!onPglite) expect(JSON.parse(await centreTables()).peers.map((p: { joined_cut: unknown }) => p.joined_cut)).toEqual([null]);
    await startDevice();
    expect((await device.call("/api/peer/hub")).json.state).toBe("added");
    // added, not joined: no exchange yet, and nothing is sent to the centre
    const early = proxy.passed.length;
    expect((await device.call("/api/peer/hub/exchange", { method: "POST" })).json.error).toBe("peer_not_joined");
    expect(proxy.passed.length).toBe(early);
    const snapshotsTaken = proxy.passed.filter((p) => p === "/api/peer/snapshot").length;
    const joined = await device.call("/api/peer/hub/join", { method: "POST" });
    expect(joined.status, joined.text).toBe(200);
    expect(joined.json).toEqual({ pages: 0, rows: 0 });
    expect(proxy.passed.filter((p) => p === "/api/peer/snapshot").length).toBe(snapshotsTaken);
    expect(proxy.passed.at(-1)).toBe("/api/peer/joined");
    expect((await device.call("/api/peer/hub")).json).toMatchObject({ state: "joined", hubUrl });
    for (const [i, id] of made.entries()) {
      const there = await centre.call(`/api/nodes/${id}`), here = await device.call(`/api/nodes/${id}`);
      expect(here.status, `note ${i} on the device`).toBe(200);
      expect([here.json.title, here.json.markdown]).toEqual([there.json.title, there.json.markdown]);
    }
    if (!onPglite) {
      const peers = JSON.parse(await centreTables()).peers as Array<{ joined_cut: string | null; credential_used_at: string | null }>;
      expect(peers).toHaveLength(1);
      expect(peers[0]!.joined_cut).not.toBeNull();
      expect(peers[0]!.credential_used_at).not.toBeNull();
    }
    // joined once: asking again is refused, the notes stay
    expect((await device.call("/api/peer/hub/join", { method: "POST" })).json.error).toBe("peer_already_joined");

    // then one exchange over the network, the owner's 「現在同步」 on the device (services/peerJoin.ts exchangeNow → the centre's /api/peer/have, /pull, /push):
    // what each side wrote after the join reaches the other, and asking again goes through as well
    const onCentre = await centre.call("/api/nodes", { method: "POST", body: { title: "寫在伺服器", markdown: `伺服器 ${randomUUID()}` } });
    const onDevice = await device.call("/api/nodes", { method: "POST", body: { title: "寫在這台電腦", markdown: `這台 ${randomUUID()}` } });
    expect(onCentre.status, onCentre.text).toBeLessThan(300);
    expect(onDevice.status, onDevice.text).toBeLessThan(300);
    const passedBefore = proxy.passed.length;
    const exchanged = await device.call("/api/peer/hub/exchange", { method: "POST" });
    expect([exchanged.status, exchanged.json.done], exchanged.text).toEqual([200, true]);
    // exchanges run one at a time (the schedule's first one after the join may come first, services/peerSchedule.ts): each is these three in this order
    expect(proxy.passed.slice(passedBefore, passedBefore + 3)).toEqual(["/api/peer/have", "/api/peer/pull", "/api/peer/push"]);
    const centreNote = onCentre.json.id ?? onCentre.json.node?.id, deviceNote = onDevice.json.id ?? onDevice.json.node?.id;
    expect((await device.call(`/api/nodes/${centreNote}`)).json.title).toBe("寫在伺服器");
    expect((await centre.call(`/api/nodes/${deviceNote}`)).json.title).toBe("寫在這台電腦");
    const again = await device.call("/api/peer/hub/exchange", { method: "POST" });
    expect([again.status, again.json.done], again.text).toEqual([200, true]);

    // by itself (services/peerSchedule.ts, batch 10): a write on the device reaches the centre once it has been quiet for 5 seconds, with no 「現在同步」
    const byItself = await device.call("/api/nodes", { method: "POST", body: { title: "自己送出", markdown: `自己 ${randomUUID()}` } });
    expect(byItself.status, byItself.text).toBeLessThan(300);
    const byItselfNote = byItself.json.id ?? byItself.json.node?.id;
    const deadline = Date.now() + 30_000;
    let reached = false;
    while (!reached && Date.now() < deadline) {
      reached = (await centre.call(`/api/nodes/${byItselfNote}`)).status === 200;
      if (!reached) await new Promise((r) => setTimeout(r, 500));
    }
    expect(reached, "the schedule pushed the write within 30 seconds").toBe(true);
    expect((await device.call("/api/peer/hub")).json.sync).toMatchObject({ standing: "synced", refusal: null });
  }, 900_000);
});
