// One exchange between a device and the centre (services/peerExchange.ts; the own-node-transport proposal, docs/architecture/proposals/own-node-transport-2026-11-22.md,
// §2.2, §2.5, §3.7, §4.1, row 9 of §6). Two databases in one process — the centre and a device that joined from the centre's snapshot — and the service driven through
// its transport interface, the centre's half on the centre's database; the last block goes through the assembled app's /api/peer/have, /pull and /push with a device
// credential, the centre's records being its real `sync_peers` row (routes/peer.ts, peerCentre). The faults of §6 that need no HTTP are injected in the transport: a page lost, a page twice, pages out of order, an answer lost, clocks apart, a copy of the device. Every refusal is checked to leave
// both databases as they were (sync-trust-line.md: "每一種拒絕都要有測試；拒絕之後資料庫沒有變").
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), closed after each test.
import { randomBytes, randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import {
  answerHave, answerPull, exchangeWithHub, takePush, thisDevice, type Centre, type ExchangeOutcome, type HubRecord, type HubRecords, type HubTransport,
} from "../services/peerExchange.js";
import { judgeTurn } from "../services/peerTurn.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { removeActor } from "../services/actors.js";
import { listMyDevices, removeMyDevice, renameMyDevice } from "../services/peerAdmission.js";
import { bundleOf } from "../spine/stampedBundle.js";
import { admitSyncNode, applyChangeBundle, receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import { readHave } from "../spine/stampedBundle.js";
import { localNodeId } from "../spine/stamps.js";
import { CARRIED_LABELS } from "../spine/stampedMerge/index.js";
import type { ChangeBundlePage } from "../spine/snapshotSql.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { endExchange, endedByTheTest } from "./helpers/stampedEnding.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { expectSame, peerOf, peerStateOf, withClockAhead, type Peer } from "./helpers/stampedBundleWorld.js";

// the assembled app (the last block) without a sign-in provider: a device's bearer is all it reads
vi.mock("../auth.js", () => ({
  auth: { handler: vi.fn(async () => new Response("noop", { status: 200 })), api: { getSession: vi.fn(async () => null) }, $context: Promise.resolve({ runMigrations: async () => {} }) },
  configuredSocialProviders: [],
}));
const { app } = await import("../app.js");

// the service's own types, as its functions take them
type ExchangePeer = Parameters<typeof answerHave>[0];
type DeviceRecord = NonNullable<Awaited<ReturnType<Centre["records"]["read"]>>>;
type TurnAsk = Parameters<HubTransport["have"]>[0];
type DeviceSteps = ReturnType<typeof thisDevice>;
/** A refusal as a centre's check throws it: what the exchange reads of it is the code. */
const peerRefused = (code: string, message: string) => Object.assign(new Error(message), { code });

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const SLOW = 180_000;

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0).reverse()) await n.close().catch(() => undefined); });
let switchWas: string | undefined;
beforeEach(() => { switchWas = process.env.ONDEN_PEER_TRANSPORT; process.env.ONDEN_PEER_TRANSPORT = "1"; });
afterEach(() => { if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas; });

/** The centre's records of its devices, as batch 8's `sync_peers` will hold them: here a map (a change is atomic: it runs synchronously). */
function centreRecords() {
  const rows = new Map<string, DeviceRecord>();
  const notes: { peer: string; step: string; code: string | null }[] = [];
  const records: Centre["records"] = {
    read: async (peer) => (rows.has(peer.peerNode) ? { ...rows.get(peer.peerNode)! } : null),
    change: async (peer, fn) => {
      const rec = rows.get(peer.peerNode);
      // a store fault, not a refusal: an unknown device is refused before its record is changed (deviceRecordOf)
      if (!rec) throw new Error("no record of this device to change");
      const { next, result } = fn({ ...rec });
      rows.set(peer.peerNode, next);
      return result;
    },
    note: async (peer, o) => { notes.push({ peer: peer.peerNode, ...o }); },
  };
  return { rows, notes, records };
}

/** A device's record of its centre (batch 8's `sync_peers` row on the device): here an object. A copy of the device's folder copies it too. */
function deviceRecords(record: HubRecord) {
  const box = { record: { ...record }, outcomes: [] as ExchangeOutcome[] };
  const records: HubRecords = {
    read: async () => ({ ...box.record }),
    keepOffer: async (_ws, code) => { box.record = { ...box.record, offered: code }; },
    keepTurn: async (_ws, code) => { box.record = { ...box.record, turn: code, offered: null }; },
    note: async (_ws, outcome) => { box.outcomes.push(outcome); },
  };
  return { box, records };
}

const newCode = () => randomBytes(32).toString("base64url");
/** One request of `d` called on the centre directly, with the turn codes the way exchangeWithHub carries them (the offer kept first, the answer makes it the turn). */
async function direct<T>(d: { box: { record: HubRecord } }, send: (turn: TurnAsk) => Promise<T>): Promise<T> {
  const next = d.box.record.offered ?? newCode();
  d.box.record = { ...d.box.record, offered: next };
  const answer = await send({ turn: d.box.record.turn, next });
  d.box.record = { ...d.box.record, turn: next, offered: null };
  return answer;
}
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? String(e));

const wire = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const lost = () => Object.assign(new Error("the answer did not arrive"), { code: "peer_unreachable" });

/** What the transport does to a step on the way (the faults of §6 that need no HTTP). `pulled`/`pushed`: the pages as they arrive; `lose`: the centre answered, the
 *  device never heard it; `centreClockMs`: how far the centre's clock is off while it answers. */
type Faults = { pulled?: (pages: ChangeBundlePage[]) => ChangeBundlePage[]; pushed?: (pages: ChangeBundlePage[]) => ChangeBundlePage[]; lose?: Set<"have" | "pull" | "push">; centreClockMs?: number };

/** The device's way to the centre in this process: each step is the centre's own function on the centre's database, through JSON as on the wire. */
function transportTo(centre: Peer, deps: Centre, peer: ExchangePeer, faults: Faults = {}): HubTransport & { calls: Record<string, number> } {
  const calls: Record<string, number> = { have: 0, pull: 0, push: 0 };
  const at = <T,>(step: "have" | "pull" | "push", run: () => Promise<T>): Promise<T> => {
    calls[step]!++;
    return withClockAhead(faults.centreClockMs ?? 0, () => onNode(centre.node, run)).then((answer) => {
      if (faults.lose?.has(step)) { faults.lose.delete(step); throw lost(); }
      return wire(answer);
    });
  };
  return {
    calls,
    have: (ask) => at("have", () => answerHave(peer, deps, wire(ask))),
    pull: (ask) => at("pull", () => answerPull(peer, deps, wire(ask))).then((pages) => (faults.pulled ? faults.pulled(pages) : pages)),
    push: (ask) => at("push", () => takePush(peer, deps, wire({ ...ask, pages: faults.pushed ? faults.pushed(ask.pages) : ask.pages }))),
  };
}

/** The device's own steps on its database; `clockMs`: how far its clock is off; `pageBytes`: the size of the pages it pushes. */
function stepsOf(device: Peer, options: { clockMs?: number; pageBytes?: number; have?: (have: Record<string, Record<string, number>>) => Record<string, Record<string, number>> } = {}): DeviceSteps {
  const own = thisDevice(device.ws);
  const at = <T,>(run: () => Promise<T>) => withClockAhead(options.clockMs ?? 0, () => onNode(device.node, run));
  return {
    nodeId: () => at(own.nodeId),
    have: () => at(own.have).then((h) => (options.have ? options.have(h) : h)),
    read: (have) => (options.pageBytes ? at(() => readChangeBundle(device.owner, device.ws, have, { pageBytes: options.pageBytes })) : at(() => own.read(have))),
    take: (bundle) => at(() => own.take(bundle)),
    now: () => Date.now() + (options.clockMs ?? 0),
  };
}

type Device = { peer: Peer; id: string; ctx: ExchangePeer; box: ReturnType<typeof deviceRecords>["box"]; records: HubRecords };
type World = { centre: Peer; centreId: string; deps: Centre & { tables: { refuse: boolean } }; rows: Map<string, DeviceRecord>; devices: Device[]; space: string };

/**
 * A centre with the owner (the only person), a space of theirs and three notes, and `count` devices that joined from its snapshot, each paired the way batch 8 will:
 * the centre admits the device as a sender and keeps a record of it (joined at the snapshot's cut); the device keeps the centre's node id. `pageBytes`: of pulled pages.
 */
async function world(count = 1, pageBytes?: number): Promise<World> {
  const nc = await openNode("centre"); open.push(nc);
  const made = await onNode(nc, async () => {
    const ws = await getWorkspaceId();
    const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    // the template's shared spaces the owner is not in (a restricted one with nobody in it) would stop every exchange (A1): the owner's own workspace reads them all
    await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) SELECT id, $2, 'edit' FROM spaces WHERE workspace_id = $1 AND kind = 'shared' AND deleted_at IS NULL ON CONFLICT DO NOTHING`, [ws, owner.id]);
    const space = await makeSpace(ws, `Mine ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
    return { ws, owner, spaceA: space };
  });
  const centre = peerOf("C", nc, made);
  await onNode(nc, async () => { for (const t of ["one", "two", "three"]) await centre.call("POST", "/api/nodes", { id: randomUUID(), title: `Centre ${t}`, markdown: `# ${t}\n\nfirst`, space_id: made.spaceA }); });
  const centreId = await onNode(nc, () => localNodeId());
  const cap = await capture(nc, made, pageBytes);
  const { rows, records } = centreRecords();
  const tables = { refuse: false };
  const deps = { records, pageBytes, tables, assertTablesCarried: async () => { if (tables.refuse) throw peerRefused("peer_assumption_tables", "a table is not carried yet"); } };
  const devices: Device[] = [];
  for (let i = 1; i <= count; i++) {
    const nd = await openNode(`d${i}`); open.push(nd);
    await fillFrom(nd, made, cap);
    const peer = peerOf(`D${i}`, nd, made);
    const id = await onNode(nd, () => localNodeId());
    await onNode(nc, () => admitSyncNode(made.ws, id));
    rows.set(id, { peerNode: id, ownNodeAtPairing: centreId, scope: "all", joinedCut: cap.summary.cut, joinedLabels: CARRIED_LABELS, revoked: false, turn: null, cloneSuspected: false });
    const { box, records: hubRecords } = deviceRecords({ hubNode: centreId, ownNodeAtPairing: id, turn: null, offered: null });
    devices.push({ peer, id, ctx: { workspaceId: made.ws, peerNode: id }, box, records: hubRecords });
  }
  return { centre, centreId, deps, rows, devices, space: made.spaceA };
}

/** One exchange of `d`, through a transport with `faults`, its own steps as `steps` says. */
const exchangeOf = (w: World, d: Device, faults: Faults = {}, steps: Parameters<typeof stepsOf>[1] = {}) =>
  exchangeWithHub(d.peer.ws, { hub: transportTo(w.centre, w.deps, d.ctx, faults), records: d.records, here: stepsOf(d.peer, steps) });

/** Everything a refusal must leave as it was: rows, stamps and other heads of every carried table, what the node holds of each origin, its clock and its events. */
async function stateOf(p: Peer): Promise<string> {
  const replicated = await peerStateOf(p);
  const local = await onNode(p.node, async () => ({
    origins: (await q(`SELECT origin, vouched_by, have FROM sync_origins WHERE workspace_id = $1 ORDER BY origin`, [p.ws])).rows,
    clock: (await q(`SELECT next_seq::text, hlc_wall::text, hlc_counter, merge_batches FROM sync_clock WHERE workspace_id = $1`, [p.ws])).rows,
    events: (await q(`SELECT count(*)::text AS n FROM domain_events WHERE workspace_id = $1`, [p.ws])).rows,
  }));
  return JSON.stringify({ replicated, local });
}

const titlesOf = (p: Peer) => onNode(p.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE workspace_id = $1 AND node_type = 'content' AND source_type = 'manual' AND deleted_at IS NULL ORDER BY title`, [p.ws])).rows.map((r) => r.title));
const write = (p: Peer, title: string, space: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: randomUUID(), title, markdown: `# ${title}`, space_id: space }));
const refused = (o: ExchangeOutcome) => (o.done ? "done" : `${o.step}:${o.code}`);
/** The exchange went through (the message names the refusal and its detail when it did not). */
const expectDone = (o: ExchangeOutcome) => expect(refused(o), o.done ? "" : o.detail).toBe("done");

/** Asserts `run` ends in `expected` (`step:code`) and changes neither database. */
async function refusedUnchanged(w: World, d: Device, expected: string, run: () => Promise<ExchangeOutcome>): Promise<void> {
  const [c0, d0] = [await stateOf(w.centre), await stateOf(d.peer)];
  expect(refused(await run())).toBe(expected);
  expect(await stateOf(w.centre)).toBe(c0);
  expect(await stateOf(d.peer)).toBe(d0);
}

/** A push of `d`'s bundle called on the centre directly (after a have, as the device would): its refusal code, or null when it was taken. */
async function pushedDirectly(w: World, d: Device): Promise<string | null> {
  const { have } = await onNode(w.centre.node, () => direct(d, (t) => answerHave(d.ctx, w.deps, t)));
  const pages = await stepsOf(d.peer).read(have);
  return onNode(w.centre.node, () => codeOf(direct(d, (t) => takePush(d.ctx, w.deps, { ...t, pages: wire(pages) }))));
}

describe.skipIf(!isTestDb)("one exchange between a device and the centre (services/peerExchange.ts)", () => {
  it("brings each side what the other wrote while they were apart; once both have everything, another exchange stores nothing and the two hold the same", async () => {
    const w = await world();
    const [d] = w.devices;
    await write(w.centre, "Written on the centre", w.space);
    await write(d!.peer, "Written on the device", w.space);
    const first = await exchangeOf(w, d!);
    expectDone(first);
    expect(await titlesOf(d!.peer)).toContain("Written on the centre");
    expect(await titlesOf(w.centre)).toContain("Written on the device");
    // taking a bundle writes nothing that has to travel back: the very next exchange already stores nothing at either end
    const quiet = await exchangeOf(w, d!);
    expect(quiet).toMatchObject({ done: true, pulled: { stored: 0 }, pushed: { stored: 0 } });
    await expectSame(w.centre, d!.peer, "after the exchanges");
    expect(d!.box.outcomes.every((o) => o.done)).toBe(true);
  }, SLOW);

  it("with the switch off, every step on either end refuses and nothing is read or written", async () => {
    const w = await world();
    const [d] = w.devices;
    await write(d!.peer, "Not sent", w.space);
    delete process.env.ONDEN_PEER_TRANSPORT;
    await refusedUnchanged(w, d!, "check:peer_transport_off", () => exchangeOf(w, d!));
    const codes = await onNode(w.centre.node, async () => Promise.all([
      codeOf(answerHave(d!.ctx, w.deps, { turn: null, next: newCode() })),
      codeOf(answerPull(d!.ctx, w.deps, { have: {}, turn: null, next: newCode() })),
      codeOf(takePush(d!.ctx, w.deps, { pages: [], turn: null, next: newCode() })),
    ]));
    expect(codes).toEqual(["peer_transport_off", "peer_transport_off", "peer_transport_off"]);
    expect(w.rows.get(d!.id)).toMatchObject({ turn: null });
    expect(d!.box.outcomes).toEqual([]);
  }, SLOW);

  describe("pages on the way (pull and push)", () => {
    const small = 600;
    it("a page of the pull lost, or twice: the device takes nothing; in another order: taken as it is", async () => {
      const w = await world(1, small);
      const [d] = w.devices;
      for (const t of ["a", "b", "c", "d"]) await write(w.centre, `Centre late ${t} ${"x".repeat(200)}`, w.space);
      await refusedUnchanged(w, d!, "take:bundle_page_missing", () => exchangeOf(w, d!, { pulled: (pages) => { expect(pages.length).toBeGreaterThan(2); return pages.filter((p) => p.page !== 2); } }));
      await refusedUnchanged(w, d!, "take:bundle_pages_differ", () => exchangeOf(w, d!, { pulled: (pages) => [...pages, pages[1]!] }));
      expectDone(await exchangeOf(w, d!, { pulled: (pages) => [...pages].reverse() }));
      expect(await titlesOf(d!.peer)).toEqual(expect.arrayContaining(["a", "b", "c", "d"].map((t) => `Centre late ${t} ${"x".repeat(200)}`)));
    }, SLOW);

    it("a page of the push lost, or twice: the centre takes nothing; in another order: taken as it is", async () => {
      const w = await world();
      const [d] = w.devices;
      for (const t of ["a", "b", "c", "d"]) await write(d!.peer, `Device late ${t} ${"x".repeat(200)}`, w.space);
      const c0 = await stateOf(w.centre);
      expect(refused(await exchangeOf(w, d!, { pushed: (pages) => { expect(pages.length).toBeGreaterThan(2); return pages.filter((p) => p.page !== 2); } }, { pageBytes: small }))).toBe("push:bundle_page_missing");
      expect(await stateOf(w.centre)).toBe(c0);
      expect(refused(await exchangeOf(w, d!, { pushed: (pages) => [pages[0]!, ...pages] }, { pageBytes: small }))).toBe("push:bundle_pages_differ");
      expect(await stateOf(w.centre)).toBe(c0);
      expectDone(await exchangeOf(w, d!, { pushed: (pages) => [...pages].reverse() }, { pageBytes: small }));
      expect(await titlesOf(w.centre)).toEqual(expect.arrayContaining(["a", "b", "c", "d"].map((t) => `Device late ${t} ${"x".repeat(200)}`)));
    }, SLOW);
  });

  describe("clocks apart (N4)", () => {
    for (const [how, ms] of [["ahead", 30 * 60_000], ["behind", -30 * 60_000]] as const) {
      it(`a device whose clock is 30 minutes ${how} of the centre's neither pulls nor pushes, and says both times`, async () => {
        const w = await world();
        const [d] = w.devices;
        await write(w.centre, "On the centre", w.space);
        await write(d!.peer, "On the device", w.space);
        await refusedUnchanged(w, d!, "have:peer_clock_apart", () => exchangeOf(w, d!, {}, { clockMs: ms }));
        const last = d!.box.outcomes.at(-1)!;
        expect(last.done === false && last.clock && Math.round((last.clock.ownWall - last.clock.hubWall) / 60_000)).toBe(ms / 60_000);
        // set right, the exchange goes on from where it was
        expectDone(await exchangeOf(w, d!));
      }, SLOW);
    }

    it("clocks that agree with each other but are both 30 minutes behind: the device cannot take the centre's writes (stamp_clock_ahead), and so pushes nothing", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(w.centre, "Written at the true time", w.space);
      await write(d!.peer, "Waits on the device", w.space);
      const pushes = transportTo(w.centre, w.deps, d!.ctx, { centreClockMs: -30 * 60_000 });
      const [c0, d0] = [await stateOf(w.centre), await stateOf(d!.peer)];
      const o = await exchangeWithHub(d!.peer.ws, { hub: pushes, records: d!.records, here: stepsOf(d!.peer, { clockMs: -30 * 60_000 }) });
      expect(refused(o)).toBe("take:stamp_clock_ahead");
      expect(pushes.calls.push).toBe(0);
      expect(await stateOf(w.centre)).toBe(c0);
      expect(await stateOf(d!.peer)).toBe(d0);
    }, SLOW);
  });

  describe("copies of the device (N5, §3.7)", () => {
    it("a copy of the device's folder that exchanges after the device did is refused, its database and the centre's unchanged; from then on both copies are refused", async () => {
      const w = await world();
      const [d] = w.devices;
      expectDone(await exchangeOf(w, d!));
      // the folder copied: the same database (node id and all) and the same record of the centre
      const copyNode = await RealNode.open("d1 copy", d!.peer.node!);
      const copy: Device = { ...d!, peer: { ...d!.peer, name: "D1 copy", node: copyNode }, ...(() => { const r = deviceRecords(d!.box.record); return { box: r.box, records: r.records }; })() };
      try {
        await write(copy.peer, "Written on the copy", w.space);
        // the device exchanges on; its answer to the pull is lost on the way, after the centre took its new turn code (the device takes nothing, so no node holds two ids' worth)
        expect(refused(await exchangeOf(w, d!, { lose: new Set(["pull"]) }))).toBe("pull:peer_unreachable");
        await refusedUnchanged(w, copy, "have:peer_clone_suspected", () => exchangeOf(w, copy));
        expect(w.rows.get(d!.id)!.cloneSuspected).toBe(true);
      } finally {
        // the owner keeps the device; the copy is thrown away before anything else is taken (the copy never took nor sent anything: nothing of it to end)
        await copyNode.close();
      }
      const centreBefore = await stateOf(w.centre);
      expect(refused(await exchangeOf(w, d!))).toBe("have:peer_clone_suspected");
      expect(await stateOf(w.centre)).toBe(centreBefore);
    }, SLOW);

    it("an answer lost on the way (have, pull or push) is no copy: the next exchange goes on, and what was taken is not stored twice", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Before the losses", w.space);
      for (const step of ["have", "pull", "push"] as const) {
        expect(refused(await exchangeOf(w, d!, { lose: new Set([step]) }))).toBe(`${step}:peer_unreachable`);
        const next = await exchangeOf(w, d!);
        expectDone(next);
        expect(w.rows.get(d!.id)!.cloneSuspected).toBe(false);
      }
      expect(await exchangeOf(w, d!)).toMatchObject({ done: true, pulled: { stored: 0 }, pushed: { stored: 0 } });
    }, SLOW);

    it("a hundred triggers at once on one device: one exchange runs, the others share the one after it; no copy is suspected", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "One of many", w.space);
      const hub = transportTo(w.centre, w.deps, d!.ctx);
      const link = { hub, records: d!.records, here: stepsOf(d!.peer) };
      const outcomes = await Promise.all(Array.from({ length: 100 }, () => exchangeWithHub(d!.peer.ws, link)));
      expect([...new Set(outcomes.map(refused))]).toEqual(["done"]);
      expect(hub.calls.have).toBeLessThanOrEqual(2);
      expect(w.rows.get(d!.id)!.cloneSuspected).toBe(false);
      expect(await titlesOf(w.centre)).toContain("One of many");
    }, SLOW);

    it("a copy that asks between the device's own steps (both ask have, then both pull and push): the copy is refused at its first request, the device at its next, and the copy's writes never reach the centre", async () => {
      const w = await world();
      const [d] = w.devices;
      expectDone(await exchangeOf(w, d!));
      const copyNode = await RealNode.open("d1 copy", d!.peer.node!);
      try {
        const copy: { peer: Peer; box: { record: HubRecord } } = { peer: { ...d!.peer, name: "D1 copy", node: copyNode }, box: deviceRecords(d!.box.record).box };
        await write(d!.peer, "Written on the device", w.space);
        await write(copy.peer, "Written on the copy", w.space);
        const centreOnly = (p: Peer, run: () => Promise<unknown>) => codeOf(onNode(w.centre.node, run)).then((code) => `${p.name}:${code ?? "taken"}`);
        const haveOf = async (who: { box: { record: HubRecord } }) => direct(who, (t) => onNode(w.centre.node, () => answerHave(d!.ctx, w.deps, t)));
        const c0 = await stateOf(w.centre);
        // the order the review found: the device asks, the copy asks, then each pulls and each pushes
        const deviceHave = await haveOf(d!);
        const copyHave = await codeOf(haveOf(copy));
        const steps = [
          copyHave === null ? "D1 copy:taken" : `D1 copy:${copyHave}`,
          await centreOnly(d!.peer, async () => direct(d!, (t) => answerPull(d!.ctx, w.deps, { ...t, have: deviceHave.have }))),
          await centreOnly(copy.peer, async () => direct(copy, (t) => answerPull(d!.ctx, w.deps, { ...t, have: deviceHave.have }))),
          await stepsOf(d!.peer).read(deviceHave.have).then((pages) => centreOnly(d!.peer, async () => direct(d!, (t) => takePush(d!.ctx, w.deps, { ...t, pages: wire(pages) })))),
          await stepsOf(copy.peer).read(deviceHave.have).then((pages) => centreOnly(copy.peer, async () => direct(copy, (t) => takePush(d!.ctx, w.deps, { ...t, pages: wire(pages) })))),
        ];
        expect(steps).toEqual(["D1 copy:peer_clone_suspected", "D1:peer_clone_suspected", "D1 copy:peer_clone_suspected", "D1:peer_clone_suspected", "D1 copy:peer_clone_suspected"]);
        expect(w.rows.get(d!.id)!.cloneSuspected).toBe(true);
        expect(await stateOf(w.centre)).toBe(c0);
        expect(await titlesOf(w.centre)).not.toContain("Written on the copy");
      } finally {
        await copyNode.close();
      }
    }, SLOW);

    it("a copy made in the one window (after the device kept the offer for its push, before it sent it): the device's push carries only what both hold, the copy goes on, and the device is refused at its next exchange", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Before the copy", w.space);
      let copyNode: RealNode | null = null;
      let copyBox: HubRecord | null = null;
      let offers = 0;
      const keepOffer = d!.records.keepOffer;
      // the third offer of the exchange is the push's: the folder is copied right after it is kept
      const records: HubRecords = { ...d!.records, keepOffer: async (ws, code) => {
        await keepOffer(ws, code);
        if (++offers === 3) {
          copyNode = await RealNode.open("d1 copy", d!.peer.node!);
          copyBox = { ...d!.box.record };
          // the device writes on right after the copy: its push, read before the offer was kept, does not carry it
          await write(d!.peer, "The device after the copy", w.space);
        }
      } };
      try {
        expectDone(await exchangeWithHub(d!.peer.ws, { hub: transportTo(w.centre, w.deps, d!.ctx), records, here: stepsOf(d!.peer) }));
        expect(copyNode).not.toBeNull();
        const { box, records: copyRecords } = deviceRecords(copyBox!);
        const copy: Device = { ...d!, peer: { ...d!.peer, name: "D1 copy", node: copyNode }, box, records: copyRecords };
        await write(copy.peer, "The copy after the copy", w.space);
        // the copy offers the code the device's push already made current: taken as a lost answer, and the copy goes on from there
        expectDone(await exchangeOf(w, copy));
        expect(refused(await exchangeOf(w, d!))).toBe("have:peer_clone_suspected");
        const titles = await titlesOf(w.centre);
        expect(titles).toEqual(expect.arrayContaining(["Before the copy", "The copy after the copy"]));
        expect(titles).not.toContain("The device after the copy");
        // the owner keeps the copy (batch 10's choice): the centre and the copy end as any two nodes do; the device, thrown away, is left out
        await endExchange([w.centre, copy.peer]);
        endedByTheTest();
      } finally {
        await (copyNode as RealNode | null)?.close();
      }
    }, SLOW);

    it("the turn code: each request brings the current code and the next; the next becomes current; an offer already current is a lost answer; anything else is a copy (judgeTurn)", () => {
      const s0 = { turn: null, cloneSuspected: false };
      const a = judgeTurn(s0, null, "c1");
      expect(a).toMatchObject({ ok: true, next: { cloneSuspected: false } });
      expect(a.next.turn).not.toBe("c1");
      // the answer was lost: the device offers c1 again, with the turn it still holds
      expect(judgeTurn(a.next, null, "c1")).toEqual({ ok: true, next: a.next });
      const b = judgeTurn(a.next, "c1", "c2");
      expect(b.ok).toBe(true);
      expect(judgeTurn(b.next, "c1", "c2")).toEqual({ ok: true, next: b.next });
      // a copy that holds c1 offers a code of its own: suspected, and kept so
      const copy = judgeTurn(b.next, "c1", "c9");
      expect(copy).toMatchObject({ ok: false, next: { cloneSuspected: true } });
      expect(judgeTurn(b.next, null, "c9").ok).toBe(false); // nothing, from a device that has had a code
      expect(judgeTurn(copy.next, "c2", "c3").ok).toBe(false); // from then on even the current code is refused
    });

    it("two copies under every order of their steps, lost answers and the instant of the copy: the writes of at most one copy made after the copy reach the centre (a model of exchangeOnce on judgeTurn; fresh seed)", () => {
      const seed = randomBytes(4).readUInt32LE(0);
      let r = seed;
      const rnd = () => { r = (r + 0x6d2b79f5) >>> 0; let t = r; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
      let made = 0;
      const fresh = () => `code${++made}`;
      type Dev = { name: string; turn: string | null; offered: string | null; at: 0 | 1 | 2; phase: "start" | "read" | "sent"; readAfterCopy: boolean; copied: boolean };
      for (let play = 0; play < 3000; play++) {
        let centre = { turn: null as string | null, cloneSuspected: false };
        const pushedAfterCopy = new Set<string>();
        /** One action of the device as exchangeOnce does it: the push reads its bundle, then keeps an offer if none is out, then sends; an answer lost or a refusal ends the exchange. */
        const act = (d: Dev) => {
          if (d.at === 2 && d.phase === "start") { d.phase = "read"; d.readAfterCopy = d.copied; return; }
          if (d.offered === null) { d.offered = fresh(); return; }
          const v = judgeTurn(centre, d.turn, d.offered);
          centre = { ...centre, ...v.next };
          if (v.ok && d.at === 2 && d.readAfterCopy) pushedAfterCopy.add(d.name);
          if (!v.ok || rnd() < 0.25) { d.at = 0; d.phase = "start"; return; }
          [d.turn, d.offered] = [d.offered, null];
          d.at = ((d.at + 1) % 3) as 0 | 1 | 2;
          d.phase = "start";
        };
        const x: Dev = { name: "x", turn: null, offered: null, at: 0, phase: "start", readAfterCopy: false, copied: false };
        for (let i = Math.floor(rnd() * 25); i > 0; i--) act(x);
        // the copy: what the device keeps (its turn and offer), starting an exchange; the device goes on from where it was
        const y: Dev = { name: "y", turn: x.turn, offered: x.offered, at: 0, phase: "start", readAfterCopy: false, copied: true };
        x.copied = true;
        for (let i = 0; i < 60; i++) act(rnd() < 0.5 ? x : y);
        expect(pushedAfterCopy.size, `seed ${seed}, play ${play}`).toBeLessThanOrEqual(1);
      }
    });
  });

  describe("the sender (§3.8)", () => {
    it("a device's credential pushing another device's bundle is refused, and the centre is unchanged", async () => {
      const w = await world(2);
      const [d1, d2] = w.devices;
      await write(d1!.peer, "Only D1's", w.space);
      const pages = await stepsOf(d1!.peer).read(await onNode(w.centre.node, () => direct(d1!, (t) => answerHave(d1!.ctx, w.deps, t))).then((a) => a.have));
      const c0 = await stateOf(w.centre);
      const code = await onNode(w.centre.node, async () => {
        await direct(d2!, (t) => answerHave(d2!.ctx, w.deps, t));
        return codeOf(direct(d2!, (t) => takePush(d2!.ctx, w.deps, { ...t, pages: wire(pages) })));
      });
      expect(code).toBe("peer_sender_mismatch");
      expect(await stateOf(w.centre)).toBe(c0);
      // D1 sends it itself
      expectDone(await exchangeOf(w, d1!));
      expect(await titlesOf(w.centre)).toContain("Only D1's");
    }, SLOW);

    it("pulled pages that name another sender than the centre the device paired with: the device takes nothing", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(w.centre, "From the centre", w.space);
      // a node id of the right form that is not the centre's: the device's own
      await refusedUnchanged(w, d!, "take:peer_sender_mismatch", () => exchangeOf(w, d!, { pulled: (pages) => pages.map((p) => ({ ...p, sender: d!.id })) }));
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(d!.peer)).toContain("From the centre");
    }, SLOW);
  });

  /** A bundle half taken into one end's inbox (spine/stampedInbox.ts: a process stopped between segments): that end takes and reads no other bundle (`peer_busy`). */
  describe("a bundle in an inbox (peer_busy)", () => {
    class Killed extends Error {}
    /** Pages of `from`'s bundle for `to`, taken into `to`'s inbox up to the first segment of four rows and stopped there; the inbox is left holding the rest. */
    async function halfTaken(from: Peer, to: Peer): Promise<void> {
      for (let i = 0; i < 6; i++) await write(from, `Half from ${from.name} ${i}`, from.space);
      const have = await onNode(to.node, () => readHave(to.ws));
      const pages = await onNode(from.node, () => readChangeBundle(from.owner, from.ws, have));
      await onNode(to.node, () => receiveChangeBundle(to.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => { if (n === 1) throw new Killed("stopped"); } }))
        .catch((e: unknown) => { if (!(e instanceof Killed)) throw e; });
      expect((await onNode(to.node, () => q(`SELECT count(*)::int AS n FROM sync_inbox WHERE workspace_id = $1`, [to.ws]))).rows[0]).not.toEqual({ n: 0 });
    }

    it("on the centre: the pull and a push are peer_busy, both databases unchanged and no copy suspected; once the centre takes its inbox, the exchange goes on", async () => {
      const w = await world(2);
      const [d1, d2] = w.devices;
      await halfTaken(d2!.peer, w.centre);
      await write(d1!.peer, "Waiting on D1", w.space);
      await refusedUnchanged(w, d1!, "pull:peer_busy", () => exchangeOf(w, d1!));
      const c0 = await stateOf(w.centre);
      expect(await pushedDirectly(w, d1!)).toBe("peer_busy");
      expect(await stateOf(w.centre)).toBe(c0);
      expect(w.rows.get(d1!.id)!.cloneSuspected).toBe(false);
      expect(d1!.box.outcomes.at(-1)).toMatchObject({ done: false, step: "pull", code: "peer_busy" });
      expect((await onNode(w.centre.node, () => resumeChangeBundles({ startup: true }))).map((r) => r.outcome)).toEqual(["taken"]);
      expectDone(await exchangeOf(w, d1!));
      expect(await titlesOf(w.centre)).toContain("Waiting on D1");
      expect(w.rows.get(d1!.id)!.cloneSuspected).toBe(false);
    }, SLOW);

    it("on the device: the centre's bundle is not taken (take:peer_busy) and nothing is pushed, both databases unchanged; once the device takes its inbox, the exchange goes on", async () => {
      const w = await world();
      const [d] = w.devices;
      await halfTaken(w.centre, d!.peer);
      await write(w.centre, "Waiting on the centre", w.space);
      await write(d!.peer, "Waiting on the device", w.space);
      await refusedUnchanged(w, d!, "take:peer_busy", () => exchangeOf(w, d!));
      expect(w.rows.get(d!.id)!.cloneSuspected).toBe(false);
      expect((await onNode(d!.peer.node, () => resumeChangeBundles({ startup: true }))).map((r) => r.outcome)).toEqual(["taken"]);
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(d!.peer)).toContain("Waiting on the centre");
      expect(await titlesOf(w.centre)).toContain("Waiting on the device");
    }, SLOW);
  });

  describe("the assumptions of the first stage (§4.1): each one that fails stops the exchange with nothing changed, and when it holds again the exchange goes on", () => {
    it("A1: a row of the workspace outside what the owner reads (a space they are not in), until they are in it", async () => {
      const w = await world();
      const [d] = w.devices;
      const hidden = await onNode(w.centre.node, async () => {
        const space = await makeSpace(w.centre.ws, "Not the owner's", []);
        await seedQ(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES (gen_random_uuid(), $1, 'manual', 'content', 'Out of reach', $2, 'x', $3)`, [w.centre.ws, `out-${randomUUID()}`, space]);
        return space;
      });
      await write(d!.peer, "Waiting", w.space);
      await refusedUnchanged(w, d!, "pull:peer_assumption_scope", () => exchangeOf(w, d!));
      // the push is checked too, in the transaction that takes it
      const c0 = await stateOf(w.centre);
      expect(await pushedDirectly(w, d!)).toBe("peer_assumption_scope");
      expect(await stateOf(w.centre)).toBe(c0);
      await onNode(w.centre.node, () => seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [hidden, w.centre.owner.id]));
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(d!.peer)).toContain("Out of reach");
      expect(await titlesOf(w.centre)).toContain("Waiting");
    }, SLOW);

    it("A1: a device record whose scope is not the whole workspace", async () => {
      const w = await world();
      const [d] = w.devices;
      w.rows.set(d!.id, { ...w.rows.get(d!.id)!, scope: "spaces" });
      await refusedUnchanged(w, d!, "pull:peer_assumption_scope", () => exchangeOf(w, d!));
      await write(d!.peer, "Waiting", w.space);
      const c0 = await stateOf(w.centre);
      expect(await pushedDirectly(w, d!)).toBe("peer_assumption_scope");
      expect(await stateOf(w.centre)).toBe(c0);
    }, SLOW);

    it("A2: another person, or an invitation to one, until they are removed; their personal space, left with nobody in it, then stops it under A1 until the owner joins it", async () => {
      const w = await world();
      const [d] = w.devices;
      const friend = await onNode(w.centre.node, async () => (await seedQ<{ id: string }>(
        `INSERT INTO actors (workspace_id, name, type, invite_email) VALUES ($1, 'Friend', 'human', 'friend@example.test') RETURNING id::text`, [w.centre.ws])).rows[0]!.id);
      await write(d!.peer, "Waiting", w.space);
      await refusedUnchanged(w, d!, "pull:peer_assumption_members", () => exchangeOf(w, d!));
      // the push is checked too, in the transaction that takes it
      const c0 = await stateOf(w.centre);
      expect(await pushedDirectly(w, d!)).toBe("peer_assumption_members");
      expect(await stateOf(w.centre)).toBe(c0);
      await onNode(w.centre.node, () => removeActor(w.centre.owner, friend));
      const orphaned = await onNode(w.centre.node, async () => (await q<{ id: string }>(
        `SELECT s.id::text FROM spaces s WHERE s.workspace_id = $1 AND s.kind = 'shared' AND s.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM space_members m WHERE m.space_id = s.id)`, [w.centre.ws])).rows.map((r) => r.id));
      expect(orphaned).toHaveLength(1);
      await refusedUnchanged(w, d!, "pull:peer_assumption_scope", () => exchangeOf(w, d!));
      await onNode(w.centre.node, () => seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [orphaned[0], w.centre.owner.id]));
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(w.centre)).toContain("Waiting");
    }, SLOW);

    it("A3: a device that asks as if it held less of the centre than the snapshot it joined from gave it (a whole resend), in any one label the snapshot carried, is refused; a label carried later starts at 0", async () => {
      const w = await world();
      const [d] = w.devices;
      const [first] = CARRIED_LABELS;
      const lowered = (label: string) => (h: Record<string, Record<string, number>>) => ({ ...h, [label]: { ...(h[label] ?? {}), [w.centreId]: 0 } });
      // every other label as it should be
      await refusedUnchanged(w, d!, "pull:peer_assumption_full_resend", () => exchangeOf(w, d!, {}, { have: lowered(first!) }));
      // the same label, when the snapshot the device joined from did not carry it yet
      w.rows.set(d!.id, { ...w.rows.get(d!.id)!, joinedLabels: CARRIED_LABELS.filter((l) => l !== first) });
      expectDone(await exchangeOf(w, d!, {}, { have: lowered(first!) }));
    }, SLOW);

    it("A4: a device that has not finished joining", async () => {
      const w = await world();
      const [d] = w.devices;
      const cut = w.rows.get(d!.id)!.joinedCut;
      w.rows.set(d!.id, { ...w.rows.get(d!.id)!, joinedCut: null });
      await refusedUnchanged(w, d!, "pull:peer_assumption_not_joined", () => exchangeOf(w, d!));
      await write(d!.peer, "Waiting", w.space);
      const c0 = await stateOf(w.centre);
      expect(await pushedDirectly(w, d!)).toBe("peer_assumption_not_joined");
      expect(await stateOf(w.centre)).toBe(c0);
      w.rows.set(d!.id, { ...w.rows.get(d!.id)!, joinedCut: cut });
      expectDone(await exchangeOf(w, d!));
    }, SLOW);

    it("A5: a centre restored since the device paired (another node id than at pairing), seen from either end", async () => {
      const w = await world();
      const [d] = w.devices;
      w.rows.set(d!.id, { ...w.rows.get(d!.id)!, ownNodeAtPairing: randomUUID() });
      await refusedUnchanged(w, d!, "have:peer_hub_restored", () => exchangeOf(w, d!));
      w.rows.set(d!.id, { ...w.rows.get(d!.id)!, ownNodeAtPairing: w.centreId });
      d!.box.record = { ...d!.box.record, hubNode: randomUUID() };
      await refusedUnchanged(w, d!, "have:peer_hub_changed", () => exchangeOf(w, d!));
      d!.box.record = { ...d!.box.record, hubNode: w.centreId, ownNodeAtPairing: randomUUID() };
      await refusedUnchanged(w, d!, "check:peer_device_restored", () => exchangeOf(w, d!));
    }, SLOW);

    it("a device that has no record of a centre, and a centre whose data shape is another, are not exchanged with", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Waiting", w.space);
      const unpaired: HubRecords = { ...d!.records, read: async () => null };
      await refusedUnchanged(w, d!, "check:peer_not_paired", () => exchangeWithHub(d!.peer.ws, { hub: transportTo(w.centre, w.deps, d!.ctx), records: unpaired, here: stepsOf(d!.peer) }));
      const hub = transportTo(w.centre, w.deps, d!.ctx);
      const otherShape: HubTransport = { ...hub, have: (ask) => hub.have(ask).then((a) => ({ ...a, dataShape: a.dataShape + 1 })) };
      await refusedUnchanged(w, d!, "have:bundle_data_shape", () => exchangeWithHub(d!.peer.ws, { hub: otherShape, records: d!.records, here: stepsOf(d!.peer) }));
      expectDone(await exchangeOf(w, d!));
    }, SLOW);

    it("A6: a table a snapshot carries that bundles do not", async () => {
      const w = await world();
      const [d] = w.devices;
      w.deps.tables.refuse = true;
      await write(d!.peer, "Waiting", w.space);
      await refusedUnchanged(w, d!, "pull:peer_assumption_tables", () => exchangeOf(w, d!));
      const c0 = await stateOf(w.centre);
      expect(await pushedDirectly(w, d!)).toBe("peer_assumption_tables");
      expect(await stateOf(w.centre)).toBe(c0);
      w.deps.tables.refuse = false;
      expectDone(await exchangeOf(w, d!));
    }, SLOW);

    it("a removed device, a device the centre does not know, and a layer that is not done are refused", async () => {
      const w = await world();
      const [d] = w.devices;
      w.rows.set(d!.id, { ...w.rows.get(d!.id)!, revoked: true });
      await refusedUnchanged(w, d!, "have:peer_revoked", () => exchangeOf(w, d!));
      w.rows.delete(d!.id);
      await refusedUnchanged(w, d!, "have:peer_unknown", () => exchangeOf(w, d!));
      w.rows.set(d!.id, { peerNode: d!.id, ownNodeAtPairing: w.centreId, scope: "all", joinedCut: 0, joinedLabels: CARRIED_LABELS, revoked: false, turn: null, cloneSuspected: false });
      d!.box.record = { ...d!.box.record, turn: null, offered: null };
      const code = await onNode(w.centre.node, () => codeOf(answerPull(d!.ctx, w.deps, { have: {}, turn: null, next: newCode(), layer: "history" })));
      expect(code).toBe("peer_layer_not_done");
      // a turn code not of the form the device makes is refused before anything is judged
      expect(await onNode(w.centre.node, () => codeOf(answerHave(d!.ctx, w.deps, { turn: null, next: "short" })))).toBe("peer_turn_malformed");
      expect(w.rows.get(d!.id)).toMatchObject({ turn: null, cloneSuspected: false });
    }, SLOW);

    it("the device's record is read again inside the read snapshot and the taking transaction: a device removed, or a copy of it seen, after its turn code was taken is refused, nothing read for it or taken from it", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Waiting", w.space);
      const change = w.deps.records.change;
      // what the owner does while the request waits: the record changes right after the turn code was taken
      const meanwhile = (what: Partial<DeviceRecord>) => {
        w.deps.records.change = async (peer, fn) => {
          const result = await change(peer, fn);
          w.rows.set(d!.id, { ...w.rows.get(d!.id)!, ...what });
          w.deps.records.change = change;
          return result;
        };
      };
      for (const [what, code] of [[{ revoked: true }, "peer_revoked"], [{ cloneSuspected: true }, "peer_clone_suspected"]] as const) {
        const { have: centreHas } = await onNode(w.centre.node, () => direct(d!, (t) => answerHave(d!.ctx, w.deps, t)));
        const [deviceHas, pages] = [await stepsOf(d!.peer).have(), await stepsOf(d!.peer).read(centreHas)];
        const c0 = await stateOf(w.centre);
        meanwhile(what);
        expect(await onNode(w.centre.node, () => codeOf(direct(d!, (t) => answerPull(d!.ctx, w.deps, { ...t, have: deviceHas }))))).toBe(code);
        w.rows.set(d!.id, { ...w.rows.get(d!.id)!, revoked: false, cloneSuspected: false });
        meanwhile(what);
        expect(await onNode(w.centre.node, () => codeOf(direct(d!, (t) => takePush(d!.ctx, w.deps, { ...t, pages: wire(pages) }))))).toBe(code);
        expect(await stateOf(w.centre)).toBe(c0);
        w.rows.set(d!.id, { ...w.rows.get(d!.id)!, revoked: false, cloneSuspected: false });
      }
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(w.centre)).toContain("Waiting");
    }, SLOW);

    it("a record of the outcome that fails to be kept does not change the step's outcome: the push was taken and the exchange is done", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Taken all the same", w.space);
      w.deps.records.note = async () => { throw new Error("the device list could not be written"); };
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(w.centre)).toContain("Taken all the same");
    }, SLOW);
  });

  describe("through /api/peer with a device credential (routes/peer.ts, the centre's sync_peers row)", () => {
    const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
    /** The device added on the centre the way pairing leaves it after the join: its sync_peers row with the hash of its credential and the cut it joined at. */
    async function added(w: World, d: Device): Promise<string> {
      const credential = `ondp_${randomBytes(32).toString("base64url")}`;
      await onNode(w.centre.node, () => seedQ(
        `INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, credential_used_at, served_cut, joined_cut, joined_from)
         VALUES ($1, 'device', $2, $3, 'Laptop', 'desktop', $4, now(), $5, $5, $3)`, [d.peer.ws, d.id, w.centreId, sha256(credential), w.rows.get(d.id)!.joinedCut]));
      return credential;
    }
    /** The device's way to the centre over the centre's own app: a refusal arrives as the code the route answered. */
    const overHttp = (w: World, credential: string): HubTransport => {
      const post = (step: string, body: unknown) => onNode(w.centre.node, async () => {
        const res = await app.request(`/api/peer/${step}`, { method: "POST", headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: JSON.stringify(body) });
        const json = await res.json() as { error?: string; detail?: string };
        if (res.status !== 200) throw Object.assign(new Error(json.detail ?? json.error ?? String(res.status)), { code: json.error, status: res.status });
        return json as never;
      });
      return { have: (a) => post("have", a), pull: (a) => post("pull", a), push: (a) => post("push", a) };
    };
    const rowOf = (w: World, d: Device) => onNode(w.centre.node, async () => (await q<{ turn: string | null; clone: boolean; success: boolean; refusal: string | null }>(
      `SELECT turn, clone_suspected_at IS NOT NULL AS clone, last_success_at IS NOT NULL AS success, last_refusal_code AS refusal FROM sync_peers WHERE peer_node = $1`, [d.id])).rows[0]!);
    let waived: string | undefined;
    beforeEach(() => { waived = process.env.ONDEN_TEST_PEER_TABLES_WAIVED; process.env.ONDEN_TEST_PEER_TABLES_WAIVED = "1"; });
    afterEach(() => { if (waived === undefined) delete process.env.ONDEN_TEST_PEER_TABLES_WAIVED; else process.env.ONDEN_TEST_PEER_TABLES_WAIVED = waived; });

    it("an exchange both ways; the turn code and the last success are kept on the device's row", async () => {
      const w = await world();
      const [d] = w.devices;
      const credential = await added(w, d!);
      await write(w.centre, "Centre, over HTTP", w.space);
      await write(d!.peer, "Device, over HTTP", w.space);
      expectDone(await exchangeWithHub(d!.peer.ws, { hub: overHttp(w, credential), records: d!.records, here: stepsOf(d!.peer) }));
      expect(await titlesOf(w.centre)).toContain("Device, over HTTP");
      expect(await titlesOf(d!.peer)).toContain("Centre, over HTTP");
      expect(await rowOf(w, d!)).toEqual({ turn: sha256(d!.box.record.turn!), clone: false, success: true, refusal: null });
      expectDone(await exchangeWithHub(d!.peer.ws, { hub: overHttp(w, credential), records: d!.records, here: stepsOf(d!.peer) }));
      await expectSame(w.centre, d!.peer);
    }, SLOW);

    it("a code that is not the device's current one: 409 with the code only, clone_suspected_at kept, and the device's next exchange refused with both databases as they were", async () => {
      const w = await world();
      const [d] = w.devices;
      const credential = await added(w, d!);
      expectDone(await exchangeWithHub(d!.peer.ws, { hub: overHttp(w, credential), records: d!.records, here: stepsOf(d!.peer) }));
      const copy = await codeOf(overHttp(w, credential).have({ turn: newCode(), next: newCode() }));
      expect(copy).toBe("peer_clone_suspected");
      expect(await rowOf(w, d!)).toMatchObject({ clone: true, refusal: "peer_clone_suspected" });
      await write(d!.peer, "After the copy was seen", w.space);
      await refusedUnchanged(w, d!, "have:peer_clone_suspected", () => exchangeWithHub(d!.peer.ws, { hub: overHttp(w, credential), records: d!.records, here: stepsOf(d!.peer) }));
    }, SLOW);

    /** The centre's sync_peers id of device `d`, the handle of the owner's list (services/peerAdmission.ts). */
    const peerIdOf = (w: World, d: Device) => onNode(w.centre.node, async () => (await q<{ id: string }>(`SELECT id::text FROM sync_peers WHERE peer_node = $1`, [d.id])).rows[0]!.id);
    const overHttpOf = (w: World, d: Device, credential: string) => exchangeWithHub(d.peer.ws, { hub: overHttp(w, credential), records: d.records, here: stepsOf(d.peer) });

    it("removing a device (batch 10, §3.5): every step it sends is refused, its bundle is refused whatever way it comes, the centre's database is unchanged; removing again changes nothing", async () => {
      const w = await world();
      const [d] = w.devices;
      const credential = await added(w, d!);
      expectDone(await overHttpOf(w, d!, credential));
      const id = await peerIdOf(w, d!);
      expect((await onNode(w.centre.node, () => listMyDevices(w.centre.owner))).map((x) => [x.id, x.standing])).toEqual([[id, "synced"]]);

      await write(d!.peer, "Written on the lost laptop", w.space);
      expect(await onNode(w.centre.node, () => removeMyDevice(w.centre.owner, id))).toEqual({ removed: true });
      const origin = await onNode(w.centre.node, async () => (await q<{ vouched_by: string }>(`SELECT vouched_by FROM sync_origins WHERE origin = $1`, [d!.id])).rows[0]!.vouched_by);
      expect(origin).toBe("revoked");

      const [c0, d0] = [await stateOf(w.centre), await stateOf(d!.peer)];
      // over the centre's routes: its credential opens nothing any more (resolvePeerCredential: 401)
      const outcome = await overHttpOf(w, d!, credential);
      expect(refused(outcome)).toBe("have:unauthorized");
      // its bundle handed to the one way a bundle is taken: refused as an unknown sender (sync_origins says 'revoked')
      const pages = await stepsOf(d!.peer).read(await onNode(w.centre.node, () => readHave(d!.peer.ws)));
      expect(await onNode(w.centre.node, () => codeOf(applyChangeBundle(d!.peer.ws, bundleOf(wire(pages)))))).toBe("bundle_unknown_sender");
      expect(await stateOf(w.centre)).toBe(c0);
      expect(await titlesOf(w.centre)).not.toContain("Written on the lost laptop");
      // the device keeps what it has: nothing on it was touched (except the outcome it noted on its own records, which stateOf does not read)
      expect(await stateOf(d!.peer)).toBe(d0);

      expect(await onNode(w.centre.node, () => removeMyDevice(w.centre.owner, id))).toEqual({ removed: true });
      expect(await stateOf(w.centre)).toBe(c0);
      expect(await onNode(w.centre.node, () => listMyDevices(w.centre.owner))).toEqual([]);
      expect(await onNode(w.centre.node, () => codeOf(renameMyDevice(w.centre.owner, id, "Found again")))).toBe("peer_device_unknown");
      expect(await onNode(w.centre.node, () => codeOf(removeMyDevice(w.centre.owner, randomUUID())))).toBe("peer_device_unknown");
      // the removed device holds a write the centre never takes, on purpose: the ending settles the centre alone
      await endExchange([w.centre]);
      endedByTheTest();
    }, SLOW);

    it("a removed device joins again as a new node: its new id is admitted and exchanges; admitting its old id again changes nothing, and the old credential stays refused", async () => {
      const w = await world();
      const [d] = w.devices;
      const oldCredential = await added(w, d!);
      expectDone(await overHttpOf(w, d!, oldCredential));
      await onNode(w.centre.node, async () => removeMyDevice(w.centre.owner, await peerIdOf(w, d!)));
      // the same id admitted again (a pairing that slipped through) stays revoked: admitSyncNode never turns 'revoked' back
      await onNode(w.centre.node, () => admitSyncNode(d!.peer.ws, d!.id));
      expect(await onNode(w.centre.node, async () => (await q<{ vouched_by: string }>(`SELECT vouched_by FROM sync_origins WHERE origin = $1`, [d!.id])).rows[0]!.vouched_by)).toBe("revoked");

      // joining again: an empty database (a new node id: sync_take_node_id at its first write) takes the centre's snapshot, and the owner adds it on the phone
      const made = { ws: w.centre.ws, owner: w.centre.owner, spaceA: w.space };
      const fresh = await openNode("again"); open.push(fresh);
      await fillFrom(fresh, made, await capture(w.centre.node, made));
      const again = peerOf("D1 again", fresh, made);
      const newId = await onNode(fresh, () => localNodeId());
      expect(newId).not.toBe(d!.id);
      await onNode(w.centre.node, () => admitSyncNode(made.ws, newId));
      const { box, records } = deviceRecords({ hubNode: w.centreId, ownNodeAtPairing: newId, turn: null, offered: null });
      w.rows.set(newId, { ...w.rows.get(d!.id)!, peerNode: newId, revoked: false, turn: null });
      const rejoined: Device = { peer: again, id: newId, ctx: { workspaceId: made.ws, peerNode: newId }, box, records };
      const newCredential = await added(w, rejoined);

      await write(again, "Written after joining again", w.space);
      await write(w.centre, "Centre, after the removal", w.space);
      expectDone(await overHttpOf(w, rejoined, newCredential));
      expect(await titlesOf(w.centre)).toContain("Written after joining again");
      expect(await titlesOf(again)).toContain("Centre, after the removal");
      expect(refused(await overHttpOf(w, d!, oldCredential))).toBe("have:unauthorized");
      expect((await onNode(w.centre.node, () => listMyDevices(w.centre.owner))).map((x) => x.standing)).toEqual(["synced"]);
      // the old node is removed: the ending settles the centre and the device as it joined again
      await endExchange([w.centre, again]);
      endedByTheTest();
    }, SLOW);

    it("the owner's list says where each device stands, and names it as the owner renamed it", async () => {
      const w = await world();
      const [d] = w.devices;
      const credential = await added(w, d!);
      const id = await peerIdOf(w, d!);
      const list = () => onNode(w.centre.node, () => listMyDevices(w.centre.owner));
      expect((await list())[0]).toMatchObject({ name: "Laptop", kind: "desktop", standing: "synced", lastSyncAt: null, refusal: null });
      expectDone(await overHttpOf(w, d!, credential));
      expect((await list())[0]!.lastSyncAt).not.toBeNull();
      expect(await onNode(w.centre.node, () => renameMyDevice(w.centre.owner, id, "  辦公室的筆電  "))).toEqual({ name: "辦公室的筆電" });
      for (const bad of ["   ", "x".repeat(81)]) expect(await onNode(w.centre.node, () => codeOf(renameMyDevice(w.centre.owner, id, bad)))).toBe("peer_device_name");
      expect((await list())[0]!.name).toBe("辦公室的筆電");
      // a copy seen: two_copies, refused from then on (the owner removes it and it joins again)
      expect(await codeOf(overHttp(w, credential).have({ turn: newCode(), next: newCode() }))).toBe("peer_clone_suspected");
      expect((await list())[0]).toMatchObject({ standing: "two_copies" });
      await onNode(w.centre.node, () => seedQ(`UPDATE sync_peers SET clone_suspected_at = NULL, last_refusal_code = 'peer_assumption_members', last_refusal_at = now() + interval '1 second' WHERE id = $1`, [id]));
      expect((await list())[0]).toMatchObject({ standing: "refused", refusal: "peer_assumption_members" });
      await onNode(w.centre.node, () => seedQ(`UPDATE sync_peers SET own_node_at_pairing = $2 WHERE id = $1`, [id, randomUUID()]));
      expect((await list())[0]).toMatchObject({ standing: "restored" });
    }, SLOW);

    it("a device that has not joined, and a body of the wrong shape, are refused before anything is read or written", async () => {
      const w = await world();
      const [d] = w.devices;
      const credential = await added(w, d!);
      await onNode(w.centre.node, () => seedQ(`UPDATE sync_peers SET joined_cut = NULL WHERE peer_node = $1`, [d!.id]));
      await refusedUnchanged(w, d!, "pull:peer_assumption_not_joined", () => exchangeWithHub(d!.peer.ws, { hub: overHttp(w, credential), records: d!.records, here: stepsOf(d!.peer) }));
      const hub = overHttp(w, credential);
      const c0 = await stateOf(w.centre);
      // a push straight after, with the device's own bundle: the not-joined record is read in the taking transaction too
      const { have } = await direct(d!, (t) => hub.have(t));
      const pages = await stepsOf(d!.peer).read(have);
      expect(await codeOf(direct(d!, (t) => hub.push({ ...t, pages })))).toBe("peer_assumption_not_joined");
      for (const bad of [{ turn: null }, { turn: null, next: "x".repeat(65) }, { turn: null, next: newCode(), extra: 1 }]) {
        expect(await codeOf(hub.have(bad as never))).toBe("bad_request");
      }
      expect(await codeOf(hub.push({ turn: null, next: newCode(), pages: [null] } as never))).toBe("bad_request");
      expect(await stateOf(w.centre)).toBe(c0);
    }, SLOW);
  });
});
