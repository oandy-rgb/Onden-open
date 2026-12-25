// The proof of §2.13 (docs/architecture/proposals/own-node-transport-2026-11-22.md; services/dutyNode.ts, services/outbox.ts `onDutyOnly`): TWO REAL
// PROCESSES over HTTP, a centre (server.ts through helpers/peerCentreEntry.ts, PGlite in memory) and a device (the desktop app's own server entry,
// packages/desktop/src/serverEntry.mjs, PGlite on disk, with the desktop's environment), run through a day and a half of simulated time, and every outside
// effect is counted where it lands: the lock-screen reminders at the injected sender, the GitHub backup in one fake repository both processes push to
// (helpers/outsideEffectsCounter.ts). The duty moves to the device and back on the way.
// What is proved:
//   1. each reminder is pushed once, by the node on duty at its moment; the other node's pass at the same simulated hour pushes nothing
//   2. each change of a note is committed to the backup repository once: the node off duty keeps its intents pending (it queued them for its own writes
//      and for the ones it took by change bundle), sends them once the duty is there, and a text the repository already holds makes no second commit
//   3. KNOWN GAP (pinned as it is): when the duty moves within 12 hours after a reminder's moment, the node that takes it pushes that reminder again: the record of
//      what was pushed (push_reminder_sent) and the subscriptions (push_subscriptions) are each node's own (spine/syncClasses.json: undecided), so the new
//      node catches up the last 12 hours for its own subscriptions. Which node pushes to which phone is the owner's to decide (the PR's description).
// Simulated time: the reminders' moments lie weeks ahead of the real clock, and each pass is asked for one simulated hour (`at`); the processes' own
// every-minute pass (the real clock) finds none of them due. The outbox drains on its own every 5 seconds, as in production.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as webpush from "web-push";
import { gitBlobSha } from "../utils.js";
import { Browser, centreEnvOf, freePort, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "./helpers/peerProcesses.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const counter = pathToFileURL(join(here, "helpers/outsideEffectsCounter.ts")).href;
const SLOW = 1_500_000;
const HOUR = 3_600_000;

/** A GitHub repository with one branch, answering the calls a backup push makes (services/githubBackup.ts: getContent, then octokit-commit-multiple-files:
 *  getRef, createBlob, createTree, createCommit, updateRef). Every commit is kept with the files it changed. */
class FakeGithub {
  server!: Server;
  port = 0;
  readonly commits: { message: string; files: string[] }[] = [];
  readonly unknown: string[] = [];
  private blobs = new Map<string, Buffer>();
  private trees = new Map<string, Map<string, string>>(); // tree id → path → blob id
  private commitTree = new Map<string, string>();
  private head = "c0";
  constructor() { this.trees.set("t0", new Map()); this.commitTree.set("c0", "t0"); }
  private files(): Map<string, string> { return this.trees.get(this.commitTree.get(this.head)!)!; }
  async start() {
    this.server = createServer((req, res) => { void this.answer(req).then(([status, body]) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); }); });
    this.port = await new Promise<number>((ok) => this.server.listen(0, "127.0.0.1", () => ok((this.server.address() as { port: number }).port)));
  }
  private async answer(req: IncomingMessage): Promise<[number, unknown]> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any> : {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    const url = new URL(req.url!, "http://x");
    const path = decodeURIComponent(url.pathname).replace(/^\/repos\/[^/]+\/[^/]+/, "");
    const step = `${req.method} ${path}`;
    if (step === "GET /git/ref/heads/main") return [200, { ref: "refs/heads/main", object: { sha: this.head, type: "commit" } }];
    if (req.method === "GET" && path.startsWith("/contents/")) {
      const blob = this.files().get(path.slice("/contents/".length));
      return blob ? [200, { type: "file", sha: blob }] : [404, { message: "Not Found" }];
    }
    if (step === "POST /git/blobs") {
      const content = Buffer.from(body.content as string, "base64");
      const sha = gitBlobSha(content);
      this.blobs.set(sha, content);
      return [201, { sha }];
    }
    if (step === "POST /git/trees") {
      const base = new Map(this.trees.get(this.commitTree.get(body.base_tree as string) ?? (body.base_tree as string)) ?? []);
      for (const item of body.tree as { path: string; sha: string }[]) base.set(item.path, item.sha);
      const sha = `t${this.trees.size}`;
      this.trees.set(sha, base);
      return [201, { sha }];
    }
    if (step === "POST /git/commits") {
      const sha = `c${this.commitTree.size}`;
      const before = this.trees.get(this.commitTree.get((body.parents as string[])[0]!)!)!;
      const after = this.trees.get(body.tree as string)!;
      this.commitTree.set(sha, body.tree as string);
      this.commits.push({ message: body.message as string, files: [...after].filter(([p, b]) => before.get(p) !== b).map(([p]) => p) });
      return [201, { sha }];
    }
    if (step === "PATCH /git/refs/heads/main") { this.head = body.sha as string; return [200, { object: { sha: this.head } }]; }
    this.unknown.push(step);
    return [500, { message: `the fake repository does not answer ${step}` }];
  }
  /** What the branch holds at `path`, as text. */
  text(path: string): string | null { const b = this.files().get(path); return b ? this.blobs.get(b)!.toString("utf8") : null; }
}

type Running = { proc: ChildProcess; log: string[] };
type Answer = { pushed?: { endpoint: string; tag: string }[]; rows?: { note: string; status: string; attempts: number }[]; error?: string };

/** Ask a process (helpers/outsideEffectsCounter.ts) and wait for its answer. */
function ask(running: Running, message: { type: string; at?: string }): Promise<Answer> {
  const id = randomUUID();
  return new Promise((ok, fail) => {
    const on = (m: unknown) => {
      const a = m as Answer & { type?: string; id?: string };
      if (a?.type !== "duty-proof:answer" || a.id !== id) return;
      running.proc.off("message", on);
      if (a.error) fail(new Error(a.error)); else ok(a);
    };
    running.proc.on("message", on);
    running.proc.send({ ...message, id });
  });
}

describe.skipIf(!isTestDatabase())("§2.13: the outside effects of two processes over a day and a half of simulated time happen once", () => {
  const procs: ChildProcess[] = [];
  const dirs: string[] = [];
  const github = new FakeGithub();
  let centre: Running, device: Running;
  let phone: Browser, desktop: Browser;
  const PHONE = "https://fcm.googleapis.com/fcm/send/the-owners-phone";
  const DESKTOP = "https://fcm.googleapis.com/fcm/send/the-desktop-window";
  /** Midnight (UTC) of the first simulated day: weeks after the real clock, so the processes' own passes find nothing due. */
  const day0 = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) + 40 * 24 * HOUR;
  const at = (hours: number) => new Date(day0 + hours * HOUR).toISOString();

  const exchange = async () => {
    // the desktop also exchanges by itself (services/peerSchedule.ts): one exchange at a time, so a 「現在同步」 that finds one running is asked again
    for (let i = 0; i < 20; i++) {
      const r = (await desktop.call("/api/peer/hub/exchange", { method: "POST" })).json as { done: boolean; code?: string };
      if (r.done) return;
      await new Promise((ok) => setTimeout(ok, 1_000));
    }
    throw new Error("the device could not exchange with the centre");
  };
  /** The notes this test wrote: the backups it waits for are theirs. (A standalone task is a note with no text, and its backup is refused by the
   *  commit plugin at every attempt, "No file contents provided": a fault of its own, before this change, left to the PR's description.) */
  const written: string[] = [];
  const note = async (who: Browser, title: string) => {
    const res = await who.call("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n${randomUUID()}` } });
    expect(res.status, res.text).toBeLessThan(300);
    written.push((res.json as { id: string }).id);
    return res.json as { id: string; slug: string; space_id: string };
  };
  const reminder = async (who: Browser, title: string, hours: number) => {
    const res = await who.call("/api/tasks", { method: "POST", body: { id: randomUUID(), title, remind_at: at(hours) } });
    expect(res.status, res.text).toBe(201);
    return (res.json as { id: string }).id;
  };
  /** Both processes' reminder pass at simulated hour `hours`: the pushes each made. */
  const hour = async (hours: number) => {
    const [c, d] = await Promise.all([ask(centre, { type: "duty-proof:reminders", at: at(hours) }), ask(device, { type: "duty-proof:reminders", at: at(hours) })]);
    return { centre: c.pushed!, device: d.pushed! };
  };
  const backups = async (running: Running) => (await ask(running, { type: "duty-proof:backups" })).rows!.filter((r) => written.includes(r.note));
  /** Wait until `check` holds (the outbox drains on its own every 5 seconds). */
  const eventually = async (check: () => Promise<boolean>, what: string) => {
    const end = Date.now() + 120_000;
    while (Date.now() < end) { if (await check()) return; await new Promise((ok) => setTimeout(ok, 1_000)); }
    const tail = (r: Running) => r.log.join("").split("\n").filter((l) => l.length < 2000).slice(-30).join("\n");
    throw new Error(`still not so after two minutes: ${what}\nthe server's backups: ${JSON.stringify(await backups(centre))}\nthe desktop's: ${JSON.stringify(await backups(device))}`
      + `\nthe repository was asked: ${JSON.stringify(github.unknown)}; commits ${JSON.stringify(github.commits)}\nthe server said:\n${tail(centre)}\nthe desktop said:\n${tail(device)}`);
  };
  /** Long enough for two of a process's own drain passes (every 5 seconds). */
  const twoDrainPasses = () => new Promise((ok) => setTimeout(ok, 12_000));
  const timeline: { centre: { endpoint: string; tag: string }[]; device: { endpoint: string; tag: string }[] }[] = [];

  beforeAll(async () => {
    await github.start();
    const parent = mkdtempSync(join(tmpdir(), "onden-duty-proof-"));
    dirs.push(parent);
    const centrePort = await freePort(), devicePort = await freePort();
    const hubUrl = `http://127.0.0.1:${centrePort}`;
    const vapid = webpush.generateVAPIDKeys();
    const outside = {
      VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "mailto:owner@example.test",
      GITHUB_BACKUP_TOKEN: "test-token", GITHUB_BACKUP_REPO: "owner/notes-backup", ONDEN_TEST_FAKE_GITHUB: `http://127.0.0.1:${github.port}`,
    };
    const execArgv = ["--import", tsx, "--import", counter];

    const centreEnv: NodeJS.ProcessEnv = { ...centreEnvOf(centrePort), ...outside, ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: "memory://" };
    delete centreEnv.ONDEN_PGLITE_SNAPSHOT; // migrated from nothing: the run's template carries one node id, and the device must not share it
    const centreLog: string[] = [];
    const c = fork(join(here, "helpers/peerCentreEntry.ts"), [], { cwd: process.cwd(), env: centreEnv, execArgv, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    c.stdout!.on("data", (x: Buffer) => centreLog.push(String(x))); c.stderr!.on("data", (x: Buffer) => centreLog.push(String(x)));
    procs.push(c);
    centre = { proc: c, log: centreLog };

    const desktopMod = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> };
    const layoutOf = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => { data: string }; ensureDataDirs: (l: unknown) => void };
    const layout = layoutOf.dataLayout(join(parent, "userData"));
    layoutOf.ensureDataDirs(layout);
    const deviceEnv = {
      ...desktopMod.backendEnv({ layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: devicePort, origin: `http://127.0.0.1:${devicePort}`, timezone: "UTC" }),
      ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, ...outside, TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
    };
    const deviceLog: string[] = [];
    const d = fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], { cwd: layout.data, env: deviceEnv, execArgv, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    d.stdout!.on("data", (x: Buffer) => deviceLog.push(String(x))); d.stderr!.on("data", (x: Buffer) => deviceLog.push(String(x)));
    procs.push(d);
    device = { proc: d, log: deviceLog };
    await Promise.all([waitForHealth(hubUrl, c, centreLog), waitForHealth(`http://127.0.0.1:${devicePort}`, d, deviceLog)]);

    // the owner: signed up on the server (the phone) and on the desktop, which then joins the server (as helpers of peerHubRestoreThreeProcess do)
    phone = new Browser(hubUrl);
    await phone.signUp("owner@centre.test");
    desktop = new Browser(`http://127.0.0.1:${devicePort}`);
    await desktop.signUp("owner@device.test");
    const shown = await desktop.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電" } });
    expect(shown.json.state, shown.text).toBe("pairing");
    const requestId = new URL(shown.json.qr as string).searchParams.get("pair")!;
    const confirmed = await phone.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await phone.ticket("admit_node") } });
    expect(confirmed.status, confirmed.text).toBe(200);
    expect((await desktop.call("/api/peer/hub/collect", { method: "POST" })).json.state).toBe("added");
    const joined = await desktop.call("/api/peer/hub/join", { method: "POST" });
    expect(joined.status, joined.text).toBe(200);

    // each subscribes to lock-screen reminders where it is signed in: the phone on the server, the desktop's window on the desktop (each node's own list)
    for (const [who, endpoint] of [[phone, PHONE], [desktop, DESKTOP]] as const) {
      const sub = await who.call("/api/push/subscriptions", { method: "POST", body: { endpoint, p256dh: "key", auth: "auth" } });
      expect(sub.status, sub.text).toBe(200);
    }
  }, SLOW);

  afterAll(async () => {
    for (const p of procs) if (p.exitCode === null) p.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    await new Promise((ok) => github.server?.close(() => ok(undefined)));
  }, 120_000);

  it("every reminder is pushed once, by the node on duty at its moment; every change of a note is committed to the backup once, wherever it was written", async () => {
    // the backup: the space the owner's notes go to backs up (its switch is on), on both nodes
    const first = await note(desktop, "寫在筆電");
    expect((await phone.call(`/api/spaces/${first.space_id}`, { method: "PATCH", body: { capabilities: { backup: true } } })).status).toBeLessThan(300);
    await exchange();
    const onServer = await note(phone, "寫在伺服器");
    const onDesktop = await note(desktop, "也寫在筆電");
    await exchange();
    // three reminders: 08:00 on the first day (made on the desktop), 03:00 and 18:00 on the second (made on the server, then on the desktop)
    const r1 = await reminder(desktop, "早上的提醒", 8);
    const r2 = await reminder(phone, "半夜的提醒", 27);
    const r3 = await reminder(desktop, "傍晚的提醒", 42);
    await exchange();

    // ── the duty on the server (the default) ──
    await eventually(async () => (await backups(centre)).every((r) => r.status === "done"), "the server sent its backups");
    await twoDrainPasses();
    // the desktop queued a push for every save it holds, its own and the ones it took, and holds them all: untouched, no attempt used
    const held = await backups(device);
    expect(held.map((r) => r.note)).toEqual(expect.arrayContaining([first.id, onServer.id, onDesktop.id]));
    expect(held.every((r) => r.status === "pending" && r.attempts === 0)).toBe(true);
    for (let h = 0; h <= 20; h++) timeline.push(await hour(h));

    // ── the owner moves the duty to the desktop at 21:00; the server hears it at the exchange ──
    expect((await desktop.call("/api/peer/hub/duty", { method: "POST", body: { here: true } })).json).toMatchObject({ where: "here" });
    await exchange();
    // the desktop sends what it held: the repository already has those texts, so nothing is committed again
    await eventually(async () => (await backups(device)).every((r) => r.status === "done"), "the desktop sent what it held");
    const later = await note(desktop, "值班時寫在筆電");
    await eventually(async () => (await backups(device)).every((r) => r.status === "done"), "the desktop sent its new backup");
    await exchange();
    for (let h = 21; h <= 39; h++) timeline.push(await hour(h));

    // ── the duty back to the server at 16:00 of the second day ──
    expect((await desktop.call("/api/peer/hub/duty", { method: "POST", body: { here: false } })).json).toMatchObject({ where: "server" });
    await exchange();
    await eventually(async () => (await backups(centre)).every((r) => r.status === "done"), "the server sent what it held");
    for (let h = 40; h <= 47; h++) timeline.push(await hour(h));

    // 1. each reminder once, from the node on duty at its moment, to that node's subscriptions
    const pushes = timeline.flatMap((t, h) => [...t.centre.map((p) => ({ h, from: "server", ...p })), ...t.device.map((p) => ({ h, from: "desktop", ...p }))]);
    expect(pushes.map(({ h, from, endpoint, tag }) => ({ h, from, endpoint, tag }))).toEqual([
      { h: 8, from: "server", endpoint: PHONE, tag: expect.stringContaining(r1) },
      { h: 27, from: "desktop", endpoint: DESKTOP, tag: expect.stringContaining(r2) },
      { h: 42, from: "server", endpoint: PHONE, tag: expect.stringContaining(r3) },
    ]);
    // 2. each note's change committed once; what the repository holds is the note's text
    expect(github.unknown).toEqual([]);
    const committed = github.commits.flatMap((c) => c.files);
    const fileOf = (n: { slug: string }) => (f: string) => f.split("/").pop() === `${n.slug}.md`; // notes/<space>/<slug>.md (services/outbox.ts backupTarget)
    for (const n of [first, onServer, onDesktop, later]) expect(committed.filter(fileOf(n)), n.slug).toHaveLength(1);
    expect(github.commits).toHaveLength(committed.length); // one file per commit
    expect(github.text(committed.find(fileOf(onDesktop))!)).toMatch(/^也寫在筆電\n\n/);
  }, SLOW);

  // Pinned as it is now, not with it.fails: it.fails would pass on any error on the way (a failed exchange). The day the owner decides the two push tables
  // travel, this goes red and its expectation becomes ["server"].
  it("KNOWN GAP: the duty moved within 12 hours after a reminder's moment: the node that takes it pushes that reminder again, to its own subscriptions", async () => {
    // hours of its own, days after the other test's (the tests of a file run in a shuffled order): neither catches up the other's reminders
    const r4 = await reminder(phone, "移交之前的提醒", 104); // the fifth day, 08:00, the server on duty
    await exchange();
    const pushes: { from: string; tag: string }[] = [];
    const keep = (t: Awaited<ReturnType<typeof hour>>) => pushes.push(...t.centre.map((p) => ({ from: "server", tag: p.tag })), ...t.device.map((p) => ({ from: "desktop", tag: p.tag })));
    try {
      for (let h = 100; h <= 105; h++) keep(await hour(h));
      expect((await desktop.call("/api/peer/hub/duty", { method: "POST", body: { here: true } })).json).toMatchObject({ where: "here" });
      await exchange();
      for (let h = 106; h <= 108; h++) keep(await hour(h));
    } finally {
      // the duty back on the server, as the other test starts
      await desktop.call("/api/peer/hub/duty", { method: "POST", body: { here: false } });
      await exchange();
    }
    expect(pushes.filter((p) => p.tag.includes(r4)).map((p) => p.from)).toEqual(["server", "desktop"]);
  }, SLOW);
});
