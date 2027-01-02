// realPostgresAlso: the server's database is a real Postgres here (the way the owner's server runs); on PGlite it is a PGlite folder on disk.
// Live editing on a device that joined a server (modules/collab/hubForward.ts): TWO REAL BACKENDS over HTTP, the server (server.ts) and the desktop app's own
// backend (PGlite), paired and joined as the owner does it, with one real room on the server and a proxy between them that this test cuts. The "pages" here are
// a few lines of this file: they speak the routes of /api/collab as the editor does (the web page on the server, the device's page on its own backend).
//
// What is pinned: the device's page is in the server's room; `saved` (and a hand-back's `stored`) is said only when the device's own note has the text; nothing
// is joined unless the room's text is what the device shows; a cut anywhere never costs the device its turn code; a removed device's stream ends; and after
// random cuts while both type, both notes are the same and every typed word is there exactly once.
//
// COLLAB_FORWARD_SEED replays the random story; COLLAB_FORWARD_MEASURE=<seconds> also types for that long and prints how often the device exchanged.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EditorState } from "@codemirror/state";
import type { CollabFrame, CollabJoin } from "@onden/contract";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOM_LIMITS } from "../modules/collab/limits.js";
import { buildDatabase } from "./helpers/databaseBuild.js";
import { Browser, centreEnvOf, freePort, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "./helpers/peerProcesses.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { clientEngineFor } from "../../../frontend/src/modules/collab/engine.js";
import { FOLLOWS } from "./helpers/engineTyping.js";

/** The merge engine of the browser's page (frontend modules/collab/engine.ts). */
const ENGINE = await clientEngineFor("eg-walker");

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const centreDb = `collabfwd_${randomUUID().replaceAll("-", "").slice(0, 10)}_test`;
const urlOf = (database: string) => { const url = new URL(process.env.DATABASE_URL!); url.pathname = `/${database}`; return url.toString(); };
const SLOW = 900_000;
const BOTH_ON = { ONDEN_REALTIME_COLLAB: "1", ONDEN_PEER_COLLAB: "1" };

async function admin<T>(fn: (c: pg.Client) => Promise<T>, database?: string): Promise<T> {
  const c = new pg.Client({ connectionString: database ? urlOf(database) : process.env.DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
async function until<T>(what: string, check: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

/** Between the device and the server: passes streams through as they come; a path can be refused at the door (`blocked`) or kept waiting there (`hold`), or
 *  its next answer lost. */
class Proxy {
  server!: Server;
  port = 0;
  blocked: (path: string) => boolean = () => false;
  loseAnswerOf: RegExp | null = null;
  /** Requests of these paths wait at the door until released, oldest first. */
  hold: (path: string) => boolean = () => false;
  readonly held: { path: string; release: () => void }[] = [];
  /** The next request of this path is answered by a server that failed at it. */
  failOn: RegExp | null = null;
  /** Requests of this path are refused with this code, as the server's own door would. */
  refuse: { path: RegExp; code: string } | null = null;
  readonly asked: { path: string; at: number; ms: number }[] = [];
  constructor(private readonly target: number) {}
  async start() {
    const pass = (req: IncomingMessage, res: ServerResponse) => {
      const path = req.url ?? "";
      if (this.blocked(path)) { req.socket.destroy(); return; }
      const entry = { path, at: Date.now(), ms: 0 };
      this.asked.push(entry);
      if (this.refuse?.path.test(path)) { res.writeHead(409, { "content-type": "application/json" }); res.end(JSON.stringify({ error: this.refuse.code })); return; }
      if (this.failOn?.test(path)) { this.failOn = null; res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "internal" })); return; }
      const out = httpRequest({ host: "127.0.0.1", port: this.target, path, method: req.method, headers: req.headers }, (answer) => {
        if (this.loseAnswerOf?.test(path)) { this.loseAnswerOf = null; answer.resume(); answer.on("end", () => req.socket.destroy()); return; }
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        res.flushHeaders();
        answer.pipe(res);
        answer.on("end", () => { entry.ms = Date.now() - entry.at; });
        answer.on("error", () => res.destroy());
      });
      out.on("error", () => req.socket.destroy());
      res.on("close", () => out.destroy());
      req.pipe(out);
    };
    this.server = createServer((req, res) => {
      const path = req.url ?? "";
      if (this.hold(path)) this.held.push({ path, release: () => pass(req, res) }); else pass(req, res);
    });
    this.port = await new Promise<number>((ok) => this.server.listen(0, "127.0.0.1", () => ok((this.server.address() as { port: number }).port)));
  }
  /** Every connection through here goes, streams too. */
  cutAll() { this.server.closeAllConnections(); }
}

/** One editor of one note: what it holds of the room and what it has typed that the room has not given back. */
class Page {
  joined!: CollabJoin;
  private state = EditorState.create();
  readonly saved: { version: number; holds: Promise<string> }[] = [];
  closed: string | null = null;
  ended = false;
  private abort = new AbortController();
  get version() { return ENGINE.confirmedVersion(this.state); }
  get doc() { return this.state.doc; }
  /** Not given back by the room yet, as the page sends it (made against `version`). */
  get unconfirmed() { return ENGINE.unconfirmed(this.state); }
  constructor(readonly who: Browser, readonly note: string) {}
  private path(tail: string) { return `/api/collab/notes/${this.note}${tail}`; }
  post(tail: string, body: unknown, headers: Record<string, string> = {}) { return this.who.call(this.path(tail), { method: "POST", body, headers }); }
  async join() {
    const res = await this.post("/join", { engines: FOLLOWS });
    if (res.status !== 200) return res;
    this.joined = res.json as CollabJoin;
    this.state = EditorState.create({ doc: this.joined.doc, extensions: [ENGINE.extension({ version: this.joined.version, clientID: this.joined.client_id, history: this.joined.history })] });
    return res;
  }
  async listen() {
    const cookies = (this.who as unknown as { cookies: Map<string, string> }).cookies;
    const res = await fetch(`${this.who.base}${this.path(`/stream?client_id=${this.joined.client_id}&since=${this.version}`)}`, {
      headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") }, signal: this.abort.signal,
    });
    if (!res.ok || !res.body) { this.ended = true; return res.status; }
    const reader = res.body.getReader();
    void (async () => {
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        text += decoder.decode(value, { stream: true });
        for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
          const data = /^data: (.*)$/m.exec(text.slice(0, end))?.[1];
          text = text.slice(end + 2);
          if (data) this.take(JSON.parse(data) as CollabFrame);
        }
      }
    })().catch(() => undefined).finally(() => { this.ended = true; });
    return res.status;
  }
  private take(frame: CollabFrame) {
    if (frame.kind === "updates") {
      frame.updates.forEach((u, i) => {
        if (frame.from + i < this.version) return;
        this.state = ENGINE.receive(this.state, { clientID: u.client_id, changes: u.changes }).transaction.state;
      });
    }
    if (frame.kind === "heartbeat") void this.post("/cursor", { client_id: this.joined.client_id }).catch(() => undefined);
    // what the note of this page's own backend holds at the moment it is told "saved"
    if (frame.kind === "saved") this.saved.push({ version: frame.version, holds: noteOf(this.who, this.note) });
    if (frame.kind === "closed") this.closed = frame.reason;
  }
  /** Types `words` at the end and waits for the room to give them back; false when they did not get there (the caller hands them back). */
  async type(words: string): Promise<boolean> {
    this.state = this.state.update({ changes: { from: this.doc.length, insert: words } }).state;
    const res = await this.post("/updates", { client_id: this.joined.client_id, version: this.version, updates: this.sending() }, { "Idempotency-Key": randomUUID() });
    if (res.status !== 200) return false;
    await until("the room to give the words back", () => this.unconfirmed === null || this.ended, 5_000).catch(() => undefined);
    return this.unconfirmed === null;
  }
  private sending() { return (this.unconfirmed ?? []).map((changes) => ({ changes })); }
  handBack() { return this.post("/handback", { client_id: this.joined.client_id, version: this.version, updates: this.sending() }); }
  stop() { this.abort.abort(); }
}

async function noteOf(who: Browser, id: string): Promise<string> {
  const res = await who.call(`/api/nodes/${id}`);
  expect(res.status, res.text).toBe(200);
  return res.json.markdown as string;
}

type Running = { proc: ChildProcess; log: string[] };

describe.skipIf(!isTestDatabase())("a joined device's page in the server's live-editing room", () => {
  const procs: ChildProcess[] = [];
  const pages: Page[] = [];
  let dir = "";
  let proxy: Proxy;
  let centre: Browser, device: Browser;
  let centreEnv: NodeJS.ProcessEnv, deviceEnv: NodeJS.ProcessEnv;
  let centrePort: number, devicePort: number;
  let layout: { root: string; data: string; pgdata: string };
  let centreProc: Running | null = null, deviceProc: Running | null = null;

  const stop = async (running: Running | null) => {
    if (!running || running.proc.exitCode !== null) return;
    const left = new Promise<void>((ok) => running.proc.once("exit", () => ok()));
    running.proc.kill("SIGTERM");
    await left;
  };
  const logged = (proc: ChildProcess) => {
    const log: string[] = [];
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    return { proc, log };
  };
  const startCentre = async () => {
    const env: NodeJS.ProcessEnv = { ...centreEnv };
    if (onPglite) { env.ONDEN_DB_DRIVER = "pglite"; env.ONDEN_PGLITE_DIR = join(dir, "centre"); delete env.ONDEN_PGLITE_SNAPSHOT; } else env.DATABASE_URL = urlOf(centreDb);
    centreProc = logged(fork(join(here, "helpers/peerCentreEntry.ts"), [], { cwd: process.cwd(), env, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] }));
    await waitForHealth(`http://127.0.0.1:${centrePort}`, centreProc.proc, centreProc.log);
  };
  const startDevice = async () => {
    deviceProc = logged(fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], { cwd: layout.data, env: deviceEnv, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] }));
    await waitForHealth(`http://127.0.0.1:${devicePort}`, deviceProc.proc, deviceProc.log);
  };
  const exchange = async () => (await device.call("/api/peer/hub/exchange", { method: "POST" })).json as { done: boolean; code?: string };
  /** A note made on the server and taken by the device. */
  const newNote = async (body = "start") => {
    const res = await centre.call("/api/nodes", { method: "POST", body: { title: `Shared ${randomUUID()}`, markdown: body } });
    expect(res.status, res.text).toBeLessThan(300);
    const id = (res.json.id ?? res.json.node.id) as string;
    expect((await exchange()).done).toBe(true);
    return id;
  };
  const inRoom = async (who: Browser, note: string) => {
    const page = new Page(who, note);
    pages.push(page);
    const res = await page.join();
    expect(res.status, res.text).toBe(200);
    expect(await page.listen()).toBe(200);
    return page;
  };
  const savedHolds = async (page: Page, text: string) => {
    for (;;) {
      const frame = await until(`a saved frame holding ${JSON.stringify(text)}`, () => page.saved.shift());
      const holds = await frame.holds;
      if (holds.includes(text)) return;
    }
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "onden-collab-forward-"));
    if (!onPglite) {
      await admin((c) => c.query(`CREATE DATABASE "${centreDb}"`));
      await admin((c) => buildDatabase(c), centreDb);
    }
    centrePort = await freePort();
    devicePort = await freePort();
    centreEnv = { ...centreEnvOf(centrePort), ...BOTH_ON };
    const desktop = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> };
    const layoutOf = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => typeof layout; ensureDataDirs: (l: unknown) => void };
    layout = layoutOf.dataLayout(join(dir, "userData"));
    layoutOf.ensureDataDirs(layout);
    deviceEnv = {
      ...desktop.backendEnv({ layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: devicePort, origin: `http://127.0.0.1:${devicePort}`, timezone: "UTC" }),
      ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, ...BOTH_ON, ONDEN_TEST_DISABLE_PEER_SCHEDULE: "1", TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
    };
    await Promise.all([startCentre(), startDevice()]);
    proxy = new Proxy(centrePort);
    await proxy.start();
    centre = new Browser(`http://127.0.0.1:${centrePort}`);
    device = new Browser(`http://127.0.0.1:${devicePort}`);
    await centre.signUp("owner@centre.test");
    await device.signUp("owner@device.test");
  }, SLOW);

  afterAll(async () => {
    for (const page of pages) page.stop();
    for (const p of procs) if (p.exitCode === null) p.kill("SIGTERM");
    await sleep(1500);
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    proxy?.server.closeAllConnections();
    proxy?.server.close();
    rmSync(dir, { recursive: true, force: true });
    if (!onPglite) await admin((c) => c.query(`DROP DATABASE IF EXISTS "${centreDb}" WITH (FORCE)`));
  }, 120_000);

  // One story: each step leaves the two processes where the next starts.
  it("is in the server's room, is told saved only when it has the text, and survives every cut", async () => {
    // not joined yet: a device has no room of its own, offers none, and asks no server
    const local = await new Page(device, randomUUID()).join();
    expect(local.status).toBe(404);
    expect(await offered()).toBeUndefined();
    expect(proxy.asked).toEqual([]);
    await join_();
    expect(await offered()).toBe(true);
    await together();
    await wordsStuckWhileOthersType();
    await whoIsAhead();
    await exchangeFails();
    await joinRefused();
    await joinCut();
    await joinWaitsItsTurn();
    await turnCodes();
    await streamCut();
    await streamReopens();
    await rejoinsAfterCuts();
    await randomStory();
    await measure();
    await exchangeRefused();
    await serverRestart();
    await aDayAway();
    await serverSwitch();
    await removed();
  }, SLOW);

  async function join_() {
    const hubUrl = `http://127.0.0.1:${proxy.port}`;
    const shown = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "Laptop" } });
    expect([shown.status, shown.json.state], shown.text).toEqual([200, "pairing"]);
    const requestId = new URL(shown.json.qr as string).searchParams.get("pair")!;
    const confirmed = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await centre.ticket("admit_node") } });
    expect(confirmed.status, confirmed.text).toBe(200);
    expect((await device.call("/api/peer/hub/collect", { method: "POST" })).json.state).toBe("added");
    const joined = await device.call("/api/peer/hub/join", { method: "POST" });
    expect(joined.status, joined.text).toBe(200);
  }

  async function together() {
    const note = await newNote();
    const web = await inRoom(centre, note);
    const mine = await inRoom(device, note);
    expect(mine.doc.toString()).toBe("start");
    // the device's page is told it keeps a copy of its own; the web page is not
    expect([mine.joined.own_copy, web.joined.own_copy]).toEqual([true, undefined]);
    expect(await mine.type(" from the device")).toBe(true);
    await until("the web page to see it", () => web.doc.toString().includes("from the device"));
    await savedHolds(mine, "from the device");
    expect(await web.type(" from the web")).toBe(true);
    await until("the device page to see it", () => mine.doc.toString().includes("from the web"));
    await savedHolds(mine, "from the web");
    expect(await noteOf(centre, note)).toBe("start from the device from the web");
    mine.stop(); web.stop();
    await mine.post("/leave", { client_id: mine.joined.client_id });
    await web.post("/leave", { client_id: web.joined.client_id });
  }

  /** What the device's screens hear of live editing (bootstrap `features.realtime_collab`). */
  async function offered() {
    const res = await device.call("/api/bootstrap?nodes=none");
    expect(res.status, res.text).toBe(200);
    return res.json.features.realtime_collab as boolean | undefined;
  }

  /** The words this device typed cannot be sent while the web page types twice; they are handed back afterwards: in once, after what the room took meanwhile. */
  async function wordsStuckWhileOthersType() {
    const note = await newNote();
    const web = await inRoom(centre, note);
    const mine = await inRoom(device, note);
    proxy.blocked = (path) => path.endsWith("/updates");
    expect(await mine.type(" mine")).toBe(false);
    expect(await web.type(" one")).toBe(true);
    expect(await web.type(" two")).toBe(true);
    await until("the device page to take both", () => mine.doc.toString().includes("two"));
    proxy.blocked = () => false;
    for (let i = 0; i < 2; i++) {
      const back = await mine.handBack();
      expect([back.status, back.json], back.text).toEqual([200, { stored: true }]);
      expect(await noteOf(device, note)).toBe("start one two mine");
    }
    expect(await noteOf(centre, note)).toBe("start one two mine");
    mine.stop(); web.stop();
  }

  /** Joining when the two copies differ (proposal §3.3, the first three rows): the exchange comes first, and only the same text is joined. */
  async function whoIsAhead() {
    const write = async (who: Browser, note: string, markdown: string) => {
      const res = await who.call(`/api/nodes/${note}`, { method: "PATCH", body: { markdown } });
      expect(res.status, res.text).toBe(200);
    };
    const joinedWith = async (note: string) => {
      const page = await inRoom(device, note);
      page.stop();
      await page.post("/leave", { client_id: page.joined.client_id });
      return page.joined.doc;
    };
    // this device has a change it cannot send: not joined; sent, it is
    const unsent = await newNote();
    proxy.blocked = (path) => path === "/api/peer/push";
    await write(device, unsent, "start unsent");
    const refused = await new Page(device, unsent).join();
    expect([refused.status, refused.json]).toEqual([409, { error: "room_closed" }]);
    proxy.blocked = () => false;
    expect(await joinedWith(unsent)).toBe("start unsent");
    // this device is behind: it takes the server's text first
    const behind = await newNote();
    await write(centre, behind, "start from the server");
    expect(await joinedWith(behind)).toBe("start from the server");
    expect(await noteOf(device, behind)).toBe("start from the server");
    // this device is ahead: its text goes up first
    const ahead = await newNote();
    await write(device, ahead, "start from the device");
    expect(await joinedWith(ahead)).toBe("start from the device");
    expect(await noteOf(centre, ahead)).toBe("start from the device");
  }

  async function exchangeFails() {
    const note = await newNote();
    const web = await inRoom(centre, note);
    const mine = await inRoom(device, note);
    proxy.blocked = (path) => path === "/api/peer/pull";
    expect(await mine.type(" one")).toBe(true);
    expect(await web.type(" two")).toBe(true);
    await until("the server to store", async () => (await noteOf(centre, note)) === "start one two");
    await sleep(3_000);
    expect(mine.saved, "no saved frame while the device cannot take the text").toEqual([]);
    expect(mine.doc.toString()).toBe("start one two"); // the typing itself still arrives
    // a hand-back is not answered "stored" either
    expect((await mine.handBack()).status).toBe(502);
    proxy.blocked = () => false;
    await savedHolds(mine, "start one two");
    const back = await mine.handBack();
    expect([back.status, back.json], back.text).toEqual([200, { stored: true }]);
    // a server that answers with its own failure reads as one, as on its web page (the page asks a few times, then reads the note)
    proxy.failOn = /handback$/;
    expect((await mine.handBack()).status).toBe(500);
    mine.stop(); web.stop();
  }

  async function joinRefused() {
    // the room holds typing the server has not stored: not what the device shows
    const note = await newNote();
    const web = await inRoom(centre, note);
    expect(await web.type(" unstored")).toBe(true);
    const early = await new Page(device, note).join();
    // (the server may have stored it by now: then the join is right, and its text is the note's)
    if (early.status === 200) expect((early.json as CollabJoin).doc).toBe("start unstored");
    else expect([early.status, early.json]).toEqual([409, { error: "room_closed" }]);
    web.stop();
    // the device cannot exchange: it may be behind
    const other = await newNote();
    proxy.blocked = (path) => path === "/api/peer/pull";
    const offline = await new Page(device, other).join();
    expect([offline.status, offline.json]).toEqual([409, { error: "room_closed" }]);
    proxy.blocked = () => false;
  }

  async function joinCut() {
    for (const lose of [/\/api\/peer\/collab\/.*\/join$/, /\/api\/peer\/have$/]) {
      const note = await newNote();
      proxy.loseAnswerOf = lose;
      const first = await new Page(device, note).join();
      expect(first.status, first.text).not.toBe(200);
      expect(proxy.loseAnswerOf, "the answer was lost").toBeNull();
      const again = await inRoom(device, note);
      again.stop();
      // the server never saw a second copy of the device
      expect(await exchange()).toMatchObject({ done: true });
    }
  }

  /** A join moves the turn code, so it never goes out while an exchange holds its own copy of it. The first exchange is the join's own; the one asked for
   *  meanwhile runs before the join goes out, and is held after its `have`. */
  async function joinWaitsItsTurn() {
    const note = await newNote();
    const joins = () => proxy.asked.filter((a) => a.path.includes(`${note}/join`)).length;
    const pulls = () => proxy.held.length;
    proxy.hold = (path) => path === "/api/peer/pull";
    const joining = new Page(device, note).join();
    await until("the join's exchange to reach its pull", () => pulls() === 1);
    const other = exchange();
    await sleep(500); // the other exchange is asked for, and waits
    proxy.held.shift()!.release();
    await until("the other exchange to reach its pull", () => pulls() === 1);
    await sleep(1_500);
    expect(joins(), "no join goes out while an exchange runs").toBe(0);
    proxy.hold = () => false;
    proxy.held.shift()!.release();
    expect((await joining).status).toBe(200);
    expect(await other).toMatchObject({ done: true });
    expect(joins()).toBe(1);
  }

  async function turnCodes() {
    const note = await newNote();
    const mine = await inRoom(device, note);
    const work: Promise<unknown>[] = [];
    for (let i = 0; i < 6; i++) {
      work.push(exchange().then((r) => expect(r).toMatchObject({ done: true })));
      work.push(new Page(device, note).join().then((r) => expect([200, 409], r.text).toContain(r.status)));
      for (let k = 0; k < 4; k++) work.push(mine.post("/cursor", { client_id: mine.joined.client_id }).then((r) => expect(r.status, r.text).toBe(200)));
    }
    await Promise.all(work);
    expect(await exchange()).toMatchObject({ done: true });
    mine.stop();
  }

  async function streamCut() {
    const note = await newNote();
    const mine = await inRoom(device, note);
    proxy.blocked = (path) => path.endsWith("/updates");
    expect(await mine.type(" held")).toBe(false);
    proxy.cutAll();
    await until("the page's stream to end with the server's", () => mine.ended);
    proxy.blocked = () => false;
    // handed back after the cut, twice: taken once
    for (let i = 0; i < 2; i++) {
      const back = await mine.handBack();
      expect([back.status, back.json], back.text).toEqual([200, { stored: true }]);
      expect(await noteOf(device, note)).toBe("start held");
    }
    expect(await noteOf(centre, note)).toBe("start held");
  }

  /** A browser's EventSource gives up for good on any answer but a 200: a short cut must not be answered with one. */
  async function streamReopens() {
    const note = await newNote();
    const mine = new Page(device, note);
    pages.push(mine);
    expect((await mine.join()).status).toBe(200);
    proxy.blocked = (path) => path.includes("/stream");
    const opened = mine.listen();
    await sleep(2_500);
    proxy.blocked = () => false;
    expect(await opened).toBe(200);
    mine.stop();
    await streamLeft();
  }

  /** The link drops and the device's page joins again, more times than one device may have editors in a room, inside the time a dropped editor keeps
   *  its place; no leave gets through. It is always let in: the places it lost are given to it again. */
  async function rejoinsAfterCuts() {
    const note = await newNote();
    for (let i = 0; i <= ROOM_LIMITS.editorsPerPersonInRoom; i++) {
      const mine = await inRoom(device, note);
      proxy.cutAll();
      await until("the page's stream to end with the server's", () => mine.ended);
    }
  }

  /** A page that leaves while its stream is still being asked for: the server is not given a stream nobody reads. */
  async function streamLeft() {
    const note = await newNote();
    const mine = new Page(device, note);
    pages.push(mine);
    expect((await mine.join()).status).toBe(200);
    proxy.blocked = (path) => path.includes("/stream");
    const opened = mine.listen().catch(() => "left");
    await sleep(1_500);
    mine.stop();
    await opened;
    await sleep(500);
    proxy.blocked = () => false;
    await sleep(3_000);
    expect(proxy.asked.filter((a) => a.path.includes(`${note}/stream`))).toEqual([]);
  }

  /** The web page and the device's page type by turns while the link between device and server is cut at random. */
  async function randomStory() {
    const seed = Number(process.env.COLLAB_FORWARD_SEED ?? randomBytes(4).readUInt32LE());
    let state = seed >>> 0;
    const rand = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
    const note = await newNote();
    let web = await inRoom(centre, note);
    let mine: Page | null = await inRoom(device, note);
    const typed: string[] = [];
    const log: string[] = [];
    /** The page that lost its room hands back what it had, waiting out a server it cannot reach (roomLeave.ts). */
    const leaveAndReturn = async () => {
      const gone = mine!;
      gone.stop();
      proxy.blocked = () => false;
      const back = await until("a hand-back to be answered", async () => { const r = await gone.handBack(); return r.status === 200 ? r : null; });
      // why a room could not store is in the server's log and in what it told its editors as it ended
      const why = () => `device's page: ${gone.closed}, web page: ${web.closed}\n${centreProc!.log.join("").split("\n").slice(-15).join("\n")}`;
      expect(back.json, `seed ${seed}\n${log.join("\n")}\n${back.json.stored ? "" : why()}`).toEqual({ stored: true });
      log.push("handed back");
      const next = new Page(device, note);
      // until the room's text is stored and taken, the page edits the ordinary way
      // paced under the server's limit of joins in ten seconds, which the page asked for next shares
      await until("the device to join again", async () => (await next.join()).status === 200 || (await sleep(600), false));
      expect(await next.listen()).toBe(200);
      pages.push(next);
      return next;
    };
    for (let i = 0; i < 40; i++) {
      const word = ` w${i}`;
      switch (rand(6)) {
        case 0: log.push(`web ${word}`); expect(await web.type(word)).toBe(true); typed.push(word); break;
        case 1: case 2:
          log.push(`device ${word}`);
          typed.push(word);
          if (!(await mine!.type(word))) mine = await leaveAndReturn();
          break;
        case 3: log.push("cut all"); proxy.cutAll(); await until("the device's stream to end", () => mine!.ended); mine = await leaveAndReturn(); break;
        case 4: {
          const what = ["/updates", "/api/peer/pull", "/api/peer/have", "/api/peer/push"][rand(4)]!;
          log.push(`block ${what}`);
          proxy.blocked = (path) => path.endsWith(what);
          break;
        }
        default: log.push("unblock"); proxy.blocked = () => false; proxy.loseAnswerOf = rand(3) === 0 ? /updates$/ : null;
      }
    }
    proxy.blocked = () => false;
    proxy.loseAnswerOf = null;
    mine = await leaveAndReturn();
    await until("both notes to be one", async () => (await exchange()).done && (await noteOf(device, note)) === (await noteOf(centre, note)));
    const text = await noteOf(centre, note);
    for (const word of typed) expect(text.split(new RegExp(`${word}(?!\\d)`)).length - 1, `${word} once; seed ${seed}\n${text}\n${log.join("\n")}`).toBe(1);
    mine.stop(); web.stop();
  }

  async function measure() {
    const seconds = Number(process.env.COLLAB_FORWARD_MEASURE ?? 0);
    if (!seconds) return;
    const note = await newNote();
    const mine = await inRoom(device, note);
    const from = proxy.asked.length;
    let typed = 0;
    let saves = 0;
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) { await mine.type("x"); typed++; saves += mine.saved.splice(0).length; await sleep(200); }
    const asked = proxy.asked.slice(from);
    const starts = asked.filter((a) => a.path === "/api/peer/have");
    const times = starts.map((a) => (asked.find((b) => b.path === "/api/peer/push" && b.at >= a.at)?.at ?? a.at) - a.at).sort((a, b) => a - b);
    console.log("MEASURE", JSON.stringify({ seconds, typed, saves, exchanges: starts.length, haveToPushMs: { median: times[times.length >> 1], p95: times[Math.floor(times.length * 0.95)], max: times.at(-1) } }));
    mine.stop();
  }

  /** The room still takes the typing while every exchange is refused until the owner acts: the page is not left waiting for a "saved". */
  async function exchangeRefused() {
    const note = await newNote();
    const mine = await inRoom(device, note);
    proxy.refuse = { path: /\/api\/peer\/have$/, code: "peer_assumption_tables" };
    expect(await mine.type(" kept")).toBe(true);
    await until("the device page to be told the room is over", () => mine.closed !== null && mine.ended);
    const given = await mine.handBack();
    expect([given.status, given.json], given.text).toEqual([409, { error: "room_closed" }]);
    proxy.refuse = null;
    await until("an exchange to go through again", async () => (await exchange()).done);
  }

  async function serverRestart() {
    const note = await newNote();
    const mine = await inRoom(device, note);
    expect(await mine.type(" before")).toBe(true);
    await savedHolds(mine, " before");
    await stop(centreProc);
    await until("the device page's stream to end", () => mine.ended);
    expect((await mine.handBack()).status).toBe(502);
    await startCentre();
    const back = await mine.handBack();
    // the room went with the server: it cannot tell, and the device's note is the server's
    expect([back.status, back.json], back.text).toEqual([200, { stored: false }]);
    expect(await noteOf(device, note)).toBe("start before");
  }

  /** Away for so long that the server's room is gone, with words never sent: no room can tell, and the note is left as the server has it. */
  async function aDayAway() {
    const note = await newNote();
    const mine = await inRoom(device, note);
    proxy.blocked = (path) => path.includes("/api/peer/");
    proxy.cutAll();
    await until("the device page's stream to end", () => mine.ended);
    expect(await mine.type(" yesterday")).toBe(false);
    await stop(centreProc);
    await startCentre();
    const moved = await centre.call(`/api/nodes/${note}`, { method: "PATCH", body: { markdown: "start today" } });
    expect(moved.status, moved.text).toBe(200);
    proxy.blocked = () => false;
    const back = await mine.handBack();
    expect([back.status, back.json], back.text).toEqual([200, { stored: false }]);
    expect(await noteOf(device, note)).toBe("start today");
  }

  /** The server's switch decides: turned off, the device offers no live editing and joins nothing, with its own switch still on. */
  async function serverSwitch() {
    const note = await newNote();
    const on = centreEnv;
    for (const [env, says] of [[{ ...on, ONDEN_PEER_COLLAB: "0" }, undefined], [on, true]] as const) {
      await stop(centreProc);
      centreEnv = env;
      await startCentre();
      expect((await exchange()).done).toBe(true);
      expect(await offered()).toBe(says);
      const res = await new Page(device, note).join();
      expect(res.status, res.text).toBe(says ? 200 : 404);
    }
  }

  async function removed() {
    const note = await newNote();
    const web = await inRoom(centre, note);
    const mine = await inRoom(device, note);
    // a second person stops the device's exchanges until the owner undoes it: a hand-back does not wait for that either
    const invite = await centre.call("/api/actors", { method: "POST", body: { name: "Second", type: "human", email: "second@centre.test" } });
    expect(invite.status, invite.text).toBeLessThan(300);
    const kept = await mine.handBack();
    expect([kept.status, kept.json], kept.text).toEqual([409, { error: "room_closed" }]);
    const devices = (await centre.call("/api/peer/devices")).json as { devices: { id: string }[] };
    const res = await centre.call(`/api/peer/devices/${devices.devices[0]!.id}`, { method: "DELETE" });
    expect(res.status, res.text).toBe(200);
    await until("the device page to be told", () => mine.closed === "removed" && mine.ended);
    const after = await mine.post("/updates", { client_id: mine.joined.client_id, version: mine.version, updates: [] }, {});
    expect(after.status, after.text).not.toBe(401);
    // no exchange will ever succeed again: the hand-back is answered as a room that closed, not as a server to wait for
    const given = await mine.handBack();
    expect([given.status, given.json], given.text).toEqual([409, { error: "room_closed" }]);
    expect(web.closed).toBeNull();
    web.stop();
  }
});
