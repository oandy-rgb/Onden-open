// The ways back between the owner's own devices, with REAL PROCESSES over HTTP (transport batch 10, second part; docs/architecture/proposals/own-node-transport-2026-11-22.md
// §3.5, §3.6, §2.13 and row 10 of §6): a centre (server.ts, through test/helpers/peerCentreEntry.ts so it can be stopped cleanly and its database copied like a
// backup), the desktop app's own backend entry (packages/desktop/src/serverEntry.mjs, PGlite on disk, the desktop's environment), and a second and a third
// centre on the same address: the first one restored from a backup made before the device was added, then a server set up afresh. At most three run at once.
// What is proved, in order:
//   1. removed, then joined again: a removed device's sync says "removed" (the centre's id did not change) and the centre takes nothing more from it; it keeps its
//      notes in a list, is cleared as it opens again (the whole database kept in backups/), joins with a NEW node id (the centre refuses the old one), lists the
//      note the centre never got, and 「放回這一份」 sends it
//   2. route B: the centre restored from a backup older than the pairing answers the device's credential with 401; the device asks the centre's id and says
//      "your server was restored", not "removed"; it joins again and lists what the restored centre lacks
//   3. route A: a server set up afresh opens the device's snapshot file; pairing as joined is refused until the warning is confirmed, then the device pairs without
//      taking any notes, and the two exchange both ways
//   4. the jobs with outside effects: moved to the device, only the device runs them (the centre hears it at the exchange); moved back, only the centre
// Every centre here is a PGlite folder on disk, in every run mode: a restore is a copy of a stopped centre's folder plus the node renewal every restore runs.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, centreEnvOf, freePort, QUIET_CHILD, TRANSPORT_ON_IN_TEST, waitForHealth } from "./helpers/peerProcesses.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../..");
const desktopSrc = resolve(backendDir, "../desktop/src");
const renewalSql = resolve(backendDir, "../../scripts/lib/renewNodeId.sql");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const SLOW = 1_500_000;

type Running = { proc: ChildProcess; log: string[] };
const idOf = (json: { id?: string; node?: { id?: string } }) => json.id ?? json.node!.id!;

describe.skipIf(!isTestDatabase())("the ways back between the owner's devices, three processes over HTTP", () => {
  const procs: ChildProcess[] = [];
  const dirs: string[] = [];
  let parent: string;
  let centrePort: number, devicePort: number;
  let centreEnv: NodeJS.ProcessEnv;
  let centreProc: Running | null = null;
  let deviceProc: Running | null = null;
  let deviceEnv: NodeJS.ProcessEnv;
  let layout: { root: string; data: string; pgdata: string; backups: string };
  let hubUrl: string;

  const stop = async (running: Running | null) => {
    if (!running || running.proc.exitCode !== null) return;
    const left = new Promise<void>((ok) => running.proc.once("exit", () => ok()));
    running.proc.kill("SIGTERM");
    await left;
  };
  /** A centre on `folder` (PGlite on disk), at the one address every centre here has; `restored`: it takes a new node id first, as every restore does. */
  const startCentre = async (folder: string, restored = false) => {
    const env: NodeJS.ProcessEnv = { ...centreEnv, ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: folder, ...(restored ? { ONDEN_TEST_RENEW_AFTER_RESTORE: renewalSql } : {}) };
    delete env.ONDEN_PGLITE_SNAPSHOT; // this run's migrated template: a centre here starts from its own folder
    const log: string[] = [];
    const proc = fork(join(here, "helpers/peerCentreEntry.ts"), [], { cwd: process.cwd(), env, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    centreProc = { proc, log };
    await waitForHealth(hubUrl, proc, log);
  };
  /** The device's process (again: on the same data folder and port). Its entry clears the database first when the owner asked to join again. */
  const startDevice = async () => {
    const log: string[] = [];
    const proc = fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], { cwd: layout.data, env: deviceEnv, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
    procs.push(proc);
    deviceProc = { proc, log };
    await waitForHealth(`http://127.0.0.1:${devicePort}`, proc, log);
  };

  /** The device pairs with the centre at hubUrl through the owner's phone (`phone`, signed in there) and, unless `rebuilt`, takes its notes. */
  async function pair(device: Browser, phone: Browser, opts: { rebuilt?: boolean } = {}) {
    const shown = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電", ...(opts.rebuilt ? { rebuilt: true, understood: true } : {}) } });
    expect([shown.status, shown.json.state], shown.text).toEqual([200, "pairing"]);
    const requestId = new URL(shown.json.qr as string).searchParams.get("pair")!;
    const page = await phone.call(`/api/peer/pair/${requestId}`);
    expect(page.json, page.text).toMatchObject({ name: "辦公室的筆電", rebuilt: opts.rebuilt === true });
    const confirmed = await phone.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await phone.ticket("admit_node") } });
    expect(confirmed.status, confirmed.text).toBe(200);
    const collected = await device.call("/api/peer/hub/collect", { method: "POST" });
    expect(collected.json.state, collected.text).toBe(opts.rebuilt ? "joined" : "added");
    if (opts.rebuilt) return;
    const joined = await device.call("/api/peer/hub/join", { method: "POST" });
    expect(joined.status, joined.text).toBe(200);
  }
  const exchange = async (device: Browser) => (await device.call("/api/peer/hub/exchange", { method: "POST" })).json as { done: boolean; code?: string };
  const write = async (who: Browser, title: string) => {
    const res = await who.call("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n${randomUUID()}` } });
    expect(res.status, res.text).toBeLessThan(300);
    return idOf(res.json);
  };
  /** Keep this computer's notes, open Onden again (the entry clears it), and sign up on the empty database as the desktop's first open asks. */
  async function joinAgainFromEmpty(device: Browser): Promise<Browser> {
    const left = await device.call("/api/peer/hub/leave", { method: "POST" });
    expect([left.status, left.json.reopen], left.text).toEqual([200, true]);
    // the shell's part once its window has closed (desktop/src/main.mjs): only then does the next start clear this computer
    const { settleRejoin } = await import(pathToFileURL(join(desktopSrc, "rejoin.mjs")).href) as { settleRejoin: (l: typeof layout, leave: boolean) => void };
    settleRejoin(layout, true);
    await stop(deviceProc);
    const before = existsSync(layout.backups) ? readdirSync(layout.backups).length : 0;
    await startDevice();
    // the whole database is kept as one backup, and the new one is empty
    expect(readdirSync(layout.backups).filter((n) => n.startsWith("before-rejoin-")).length).toBe(before + 1);
    const fresh = new Browser(device.base);
    await fresh.signUp(`owner+${randomUUID().slice(0, 6)}@device.test`);
    expect((await fresh.call("/api/peer/hub")).json).toEqual({ state: "none" });
    expect((await fresh.call("/api/snapshot/readiness")).json.ready).toBe(true);
    return fresh;
  }

  beforeAll(async () => {
    parent = mkdtempSync(join(tmpdir(), "onden-hub-restore-"));
    dirs.push(parent);
    centrePort = await freePort();
    devicePort = await freePort();
    hubUrl = `http://127.0.0.1:${centrePort}`;
    // one server's settings for every centre on this address: a restored server keeps its settings file, so the owner's sign-in from before the backup holds
    centreEnv = centreEnvOf(centrePort);
    const desktop = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href) as { backendEnv: (o: unknown) => Record<string, string> };
    const layoutOf = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href) as { dataLayout: (root: string) => typeof layout; ensureDataDirs: (l: unknown) => void };
    layout = layoutOf.dataLayout(join(parent, "userData"));
    layoutOf.ensureDataDirs(layout);
    deviceEnv = {
      ...desktop.backendEnv({ layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: devicePort, origin: `http://127.0.0.1:${devicePort}`, timezone: "UTC" }),
      ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
    };
  }, SLOW);

  afterAll(async () => {
    for (const p of procs) if (p.exitCode === null) p.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it("removed then joined again with a new id; route B after a restore from an older backup (401 is not 'removed'); route A behind its warning; the jobs run on one node", async () => {
    const c1 = join(parent, "centre-1"), backup = join(parent, "centre-1-backup");
    await startCentre(c1);
    const phone = new Browser(hubUrl);
    await phone.signUp("owner@centre.test");
    const beforeBackup = await write(phone, "在備份之前");
    // the server's backup, made BEFORE the device is added: a stopped centre's folder copied whole
    await stop(centreProc);
    cpSync(c1, backup, { recursive: true });
    await startCentre(c1);

    await startDevice();
    let device = new Browser(`http://127.0.0.1:${devicePort}`);
    await device.signUp("owner@device.test");
    await pair(device, phone);
    expect((await device.call(`/api/nodes/${beforeBackup}`)).status).toBe(200);
    const onDevice = await write(device, "寫在這台");
    expect((await exchange(device)).done).toBe(true);
    expect((await phone.call(`/api/nodes/${onDevice}`)).status).toBe(200);

    // ── 1. removed, then joined again ──
    const listed = (await phone.call("/api/peer/devices")).json.devices as Array<{ id: string }>;
    expect(listed).toHaveLength(1);
    expect((await phone.call(`/api/peer/devices/${listed[0]!.id}`, { method: "DELETE" })).json).toEqual({ removed: true });
    const afterRemoval = await write(device, "移除之後寫的");
    const refused = await exchange(device);
    expect(refused.done).toBe(false);
    // the centre's id did not change: the device was removed, and says so (not "restored")
    const removedState = (await device.call("/api/peer/hub")).json;
    expect(removedState.sync.standing).toBe("stopped");
    expect(["unauthorized", "peer_unknown", "peer_revoked"]).toContain(removedState.sync.refusal);
    expect((await phone.call(`/api/nodes/${afterRemoval}`)).status).toBe(404);

    device = await joinAgainFromEmpty(device);
    // the centre knows the old id as removed and refuses it (peer_node_known): this pairing goes through only because the cleared database took a new one
    await pair(device, phone);
    expect(((await phone.call("/api/peer/devices")).json.devices as unknown[]).length).toBe(1);
    const diff1 = (await device.call("/api/peer/hub/differences")).json.differences as { notes: Array<{ id: string; title: string; kind: string }> };
    expect(diff1.notes.find((n) => n.id === afterRemoval)).toMatchObject({ title: "移除之後寫的", kind: "missing" });
    const both = await device.call(`/api/peer/hub/differences/${afterRemoval}`);
    expect(both.json.now).toBeNull();
    // the text kept before the clearing is the note's own (never an empty one), and that is what goes back
    expect(both.json.kept).toMatch(/^移除之後寫的\n\n[0-9a-f-]{36}$/);
    const putBack = await device.call(`/api/peer/hub/differences/${afterRemoval}/put-back`, { method: "POST", body: { shownNow: null } });
    expect(putBack.status, putBack.text).toBe(200);
    // the same note put back again (the page opened again before 「都看完了」, or an answer lost): the same success, never a second copy (C2); and it is not listed again
    const again = await device.call(`/api/peer/hub/differences/${afterRemoval}/put-back`, { method: "POST", body: { shownNow: null } });
    expect([again.status, again.json.id]).toEqual([200, putBack.json.id]);
    const diffAfter = (await device.call("/api/peer/hub/differences")).json.differences as { notes: Array<{ id: string }> };
    expect(diffAfter.notes.find((n) => n.id === afterRemoval)).toBeUndefined();
    expect((await device.call(`/api/peer/hub/differences/${afterRemoval}`)).json.now).toBe(both.json.kept);
    expect((await exchange(device)).done).toBe(true);
    const back = await phone.call(`/api/nodes/${putBack.json.id}`);
    expect([back.status, back.json.title, back.json.markdown]).toEqual([200, "移除之後寫的", both.json.kept]);
    expect((await device.call("/api/peer/hub/differences/done", { method: "POST" })).json).toEqual({ done: true });
    expect((await device.call("/api/peer/hub/differences")).json.differences).toBeNull();

    // ── 2. route B: the centre restored from the backup made before the device was added ──
    await stop(centreProc);
    const c2 = join(parent, "centre-2");
    cpSync(backup, c2, { recursive: true });
    await startCentre(c2, true);
    const restoredRefusal = await exchange(device);
    expect(restoredRefusal.done).toBe(false);
    // the restored centre has no row of this device (401), but another node id: "your server was restored", never "removed"
    expect((await device.call("/api/peer/hub")).json.sync).toMatchObject({ standing: "stopped", refusal: "peer_hub_changed" });
    // route A is not open without the warning confirmed
    const unconfirmed = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電", rebuilt: true } });
    expect([unconfirmed.status, unconfirmed.json.error]).toEqual([422, "peer_rebuild_unconfirmed"]);
    device = await joinAgainFromEmpty(device);
    await pair(device, phone); // the owner's sign-in on the server was made before its backup
    const diff2 = (await device.call("/api/peer/hub/differences")).json.differences as { notes: Array<{ id: string; kind: string }> };
    expect(diff2.notes.find((n) => n.id === onDevice)).toMatchObject({ kind: "missing" });
    expect(diff2.notes.find((n) => n.id === beforeBackup)).toBeUndefined(); // the backup has it: not a difference
    expect((await exchange(device)).done).toBe(true);

    // ── 3. route A: a server set up afresh, rebuilt from this computer's file ──
    await stop(centreProc);
    await startCentre(join(parent, "centre-3"));
    const phone3 = new Browser(hubUrl);
    await phone3.signUp("owner@centre.test");
    expect((await exchange(device)).done).toBe(false);
    expect((await device.call("/api/peer/hub")).json.sync.refusal).toBe("peer_hub_changed");
    const noTick = await device.call("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "辦公室的筆電", rebuilt: true, understood: false } });
    expect([noTick.status, noTick.json.error]).toEqual([422, "peer_rebuild_unconfirmed"]);
    const file = await device.call("/api/snapshot", { headers: { "x-onden-fresh-proof": await device.ticket("snapshot_export") } });
    expect(file.status, file.text.slice(0, 400)).toBe(200);
    const opened = await phone3.call("/api/snapshot", { method: "POST", raw: file.text, headers: { "content-type": "application/x-ndjson" } });
    expect(opened.status, opened.text).toBe(200);
    // the person who opened the file stays signed in as the owner of the workspace it brought (the same as a device that takes a snapshot)
    // (the note written on the device before route B was not put back, so the device holds the backup's note and what came after)
    const phoneRebuilt = phone3;
    expect((await phoneRebuilt.call(`/api/nodes/${beforeBackup}`)).status).toBe(200);
    await pair(device, phoneRebuilt, { rebuilt: true });
    expect((await device.call("/api/peer/hub")).json).toMatchObject({ state: "joined", hubUrl });
    expect((await exchange(device)).done).toBe(true);
    const onRebuilt = await write(phoneRebuilt, "重建之後寫在伺服器");
    const fromDevice = await write(device, "重建之後寫在這台");
    expect((await exchange(device)).done).toBe(true);
    expect((await device.call(`/api/nodes/${onRebuilt}`)).status).toBe(200);
    expect((await phoneRebuilt.call(`/api/nodes/${fromDevice}`)).status).toBe(200);

    // ── 4. the jobs with outside effects run on one node ──
    expect((await phoneRebuilt.call("/api/peer/duty")).json).toEqual({ node: "server", where: "here", deviceName: null, deviceId: null });
    expect((await device.call("/api/peer/duty")).json).toMatchObject({ node: "desktop", where: "server" });
    expect((await device.call("/api/peer/hub/duty", { method: "POST", body: { here: true } })).json).toMatchObject({ where: "here" });
    expect((await exchange(device)).done).toBe(true);
    expect((await phoneRebuilt.call("/api/peer/duty")).json).toMatchObject({ node: "server", where: "device", deviceName: "辦公室的筆電" });
    expect((await device.call("/api/peer/duty")).json).toMatchObject({ where: "here" });
    expect((await device.call("/api/peer/hub/duty", { method: "POST", body: { here: false } })).json).toMatchObject({ where: "server" });
    expect((await exchange(device)).done).toBe(true);
    expect((await phoneRebuilt.call("/api/peer/duty")).json).toMatchObject({ where: "here" });
  }, SLOW);
});
