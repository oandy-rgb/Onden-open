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
  answerChunks, answerHave, answerPull, exchangeWithHub, PEER_PUSH_MAX_BYTES, takeGivenChunks, takePush, thisDevice, type Centre, type ExchangeOutcome, type HubRecord, type HubRecords, type HubTransport,
} from "../services/peerExchange.js";
import { judgeTurn } from "../services/peerTurn.js";
import { startResumingReceivedChangeBundles } from "../services/stampedJoin.js";
import { useInboxResume } from "../services/inboxGoOn.js";
import { stopAllPeriodicJobs, useJobRunner } from "../backgroundJobs.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { removeActor } from "../services/actors.js";
import { confirmPairing, listMyDevices, peerSnapshot, removeMyDevice, renameMyDevice, requestPairing } from "../services/peerAdmission.js";
import { unknownWordsOf } from "../services/hubCall.js";
import { bundleOf } from "../spine/stampedBundle.js";
import { admitSyncNode, applyChangeBundle, receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import { readHave } from "../spine/stampedBundle.js";
import { putInboxPage } from "../spine/stampedInbox.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { localNodeId } from "../spine/stamps.js";
import { CARRIED_LABELS } from "../spine/stampedMerge/index.js";
import type { WirePage } from "../spine/bundlePieces.js";
import type { ChangeBundlePage } from "../spine/snapshotSql.js";
import type { StuckNote } from "../services/stuckBundle.js";
import { heldOfOwn, scheduleAfter, unsentOf, versionsPast } from "../services/peerSchedule.js";
import { HISTORY_LABEL } from "../spine/historyLayer.js";
import { deriving, setReceivedDerivation } from "../spine/receivedDerivation.js";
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
  const stuck = new Map<string, StuckNote[]>();
  const duties: { peer: string; held: boolean }[] = [];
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
    keepStuck: async (peer, kept) => { if (kept) stuck.set(peer.peerNode, kept); else stuck.delete(peer.peerNode); },
    noteDuty: async (peer, held) => { duties.push({ peer: peer.peerNode, held }); },
    realigned: async (peer, labels) => { const rec = rows.get(peer.peerNode); if (rec) rows.set(peer.peerNode, { ...rec, joinedLabels: [...new Set([...rec.joinedLabels, ...labels])] }); },
  };
  return { rows, notes, stuck, duties, records };
}

/** A device's record of its centre (batch 8's `sync_peers` row on the device): here an object. A copy of the device's folder copies it too. */
function deviceRecords(record: HubRecord) {
  const box = { record: { ...record }, outcomes: [] as ExchangeOutcome[], stuck: null as StuckNote[] | null };
  const records: HubRecords = {
    read: async () => ({ ...box.record }),
    keepOffer: async (_ws, code) => { box.record = { ...box.record, offered: code }; },
    keepTurn: async (_ws, code) => { box.record = { ...box.record, turn: code, offered: null }; },
    note: async (_ws, outcome) => { box.outcomes.push(outcome); },
    keepCentreExchange: async (_ws, version) => { box.record = { ...box.record, centreExchange: version }; },
    keepStuck: async (_ws, notes) => { box.stuck = notes; },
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
type Faults = { pulled?: (pages: WirePage[]) => WirePage[]; pushed?: (pages: WirePage[]) => WirePage[]; lose?: Set<"have" | "pull" | "push" | "chunks" | "give">; centreClockMs?: number };

/** The device's way to the centre in this process: each step is the centre's own function on the centre's database, through JSON as on the wire. */
function transportTo(centre: Peer, deps: Centre, peer: ExchangePeer, faults: Faults = {}): HubTransport & { calls: Record<string, number> } {
  const calls: Record<string, number> = { have: 0, pull: 0, push: 0, chunks: 0, give: 0 };
  const at = <T,>(step: "have" | "pull" | "push" | "chunks" | "give", run: () => Promise<T>): Promise<T> => {
    calls[step]!++;
    return withClockAhead(faults.centreClockMs ?? 0, () => onNode(centre.node, run)).then((answer) => {
      if (faults.lose?.has(step)) { faults.lose.delete(step); throw lost(); }
      return wire(answer);
    });
  };
  return {
    calls,
    node: async () => null,
    have: (ask) => at("have", () => answerHave(peer, deps, wire(ask))),
    pull: (ask) => at("pull", () => answerPull(peer, deps, wire(ask))).then((pages) => (faults.pulled ? faults.pulled(pages) : pages)),
    push: (ask) => at("push", () => takePush(peer, deps, wire({ ...ask, pages: faults.pushed ? faults.pushed(ask.pages) : ask.pages }))),
    chunks: (ask) => at("chunks", () => answerChunks(peer, deps, wire(ask))),
    giveChunks: (ask) => at("give", () => takeGivenChunks(peer, deps, wire(ask))),
  };
}

/** The device's own steps on its database; `clockMs`: how far its clock is off; `pageBytes`: the size of the pages it pushes. */
function stepsOf(device: Peer, options: { clockMs?: number; pageBytes?: number; have?: (have: Record<string, Record<string, number>>) => Record<string, Record<string, number>> } = {}): DeviceSteps {
  const own = thisDevice(device.ws);
  const at = <T,>(run: () => Promise<T>) => withClockAhead(options.clockMs ?? 0, () => onNode(device.node, run));
  return {
    nodeId: () => at(own.nodeId),
    refuseIfIdKept: () => at(own.refuseIfIdKept),
    have: () => at(own.have).then((h) => (options.have ? options.have(h) : h)),
    read: (have, realign) => (options.pageBytes ? at(() => readChangeBundle(device.owner, device.ws, have, { pageBytes: options.pageBytes, realign, to: null, before: null })) : at(() => own.read(have, realign))),
    take: (bundle) => at(() => own.take(bundle)),
    chunksWanted: () => at(own.chunksWanted),
    readChunks: (want) => at(() => own.readChunks(want)),
    takeChunks: (items) => at(() => own.takeChunks(items)),
    now: () => Date.now() + (options.clockMs ?? 0),
  };
}

type Device = { peer: Peer; id: string; ctx: ExchangePeer; box: ReturnType<typeof deviceRecords>["box"]; records: HubRecords };
type World = {
  centre: Peer; centreId: string; deps: Centre & { tables: { refuse: boolean } }; rows: Map<string, DeviceRecord>; devices: Device[]; space: string;
  /** what the centre's records kept: the notes each device's last bundle got stuck on, and every `duty` word a `have` carried */
  stuck: Map<string, StuckNote[]>; duties: { peer: string; held: boolean }[];
};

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
  const { rows, records, stuck, duties } = centreRecords();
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
    const { box, records: hubRecords } = deviceRecords({ hubNode: centreId, ownNodeAtPairing: id, turn: null, offered: null, duty: false, centreExchange: null });
    devices.push({ peer, id, ctx: { workspaceId: made.ws, peerNode: id }, box, records: hubRecords });
  }
  return { centre, centreId, deps, rows, devices, space: made.spaceA, stuck, duties };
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
  const pages = await stepsOf(d.peer).read(have, []);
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

  it("a drawing's earlier value crosses both ways: its manifest with the bundle, its chunks asked for (pull) and given (push) in the same exchange; none is left waiting", async () => {
    const w = await world();
    const [d] = w.devices;
    const big = (n: number) => JSON.stringify({ v: 1, strokes: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, points: [[i, i], [i + 1, i + 2]] })) });
    /** a note with a drawing of ~10,000 strokes drawn over with a small one: the big value is an EARLIER version, stored as chunks (the current one travels with the row) */
    const drawn = (p: Peer) => onNode(p.node, async () => {
      const id = randomUUID();
      await p.call("POST", "/api/nodes", { id, title: `Sketch ${p.name}`, markdown: "", space_id: w.space });
      await p.call("PUT", `/api/nodes/${id}/attributes/ink_data`, { value: big(10_000) });
      await p.call("PUT", `/api/nodes/${id}/attributes/ink_data`, { value: big(1) });
      return id;
    });
    const onCentre = await drawn(w.centre), onDevice = await drawn(d!.peer);
    const inkVersions = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ k: string }>(`SELECT version_key AS k FROM note_versions WHERE note_id = $1 AND unit = 'ink_data' ORDER BY 1`, [note])).rows.map((r) => r.k));
    const waiting = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM note_versions_waiting WHERE workspace_id = $1`, [p.ws])).rows[0]!.n));
    const hub = transportTo(w.centre, w.deps, d!.ctx);
    expectDone(await exchangeWithHub(d!.peer.ws, { hub, records: d!.records, here: stepsOf(d!.peer) }));
    expect(hub.calls.chunks).toBeGreaterThan(0);
    expect(hub.calls.give).toBeGreaterThan(0);
    expect(await inkVersions(d!.peer, onCentre)).toEqual(await inkVersions(w.centre, onCentre));
    expect(await inkVersions(w.centre, onDevice)).toEqual(await inkVersions(d!.peer, onDevice));
    expect([await waiting(w.centre), await waiting(d!.peer)]).toEqual([0, 0]);
    // the next exchange asks for no chunk
    const quiet = transportTo(w.centre, w.deps, d!.ctx);
    expectDone(await exchangeWithHub(d!.peer.ws, { hub: quiet, records: d!.records, here: stepsOf(d!.peer) }));
    expect([quiet.calls.chunks, quiet.calls.give]).toEqual([0, 0]);
  }, SLOW);

  it("what the device has not sent (services/peerSchedule.ts unsentOf): every change made here before the first exchange, none once it went through, and a note changed twice counts once", async () => {
    const w = await world();
    const [d] = w.devices;
    const unsent = (held: unknown) => onNode(d!.peer.node, () => unsentOf(d!.peer.ws, held));
    expect(await unsent(null)).toBe(0);
    const id = randomUUID();
    await onNode(d!.peer.node, () => d!.peer.call("POST", "/api/nodes", { id, title: "Written on the device", markdown: "# one", space_id: w.space }));
    const afterOne = await unsent(null);
    expect(afterOne).toBeGreaterThan(0);
    // the same note changed again: the same rows, nothing more to send
    await onNode(d!.peer.node, () => d!.peer.call("PATCH", `/api/nodes/${id}`, { title: "Written on the device, again" }));
    expect(await unsent(null)).toBe(afterOne);
    const first = await exchangeOf(w, d!);
    expectDone(first);
    const held = heldOfOwn((first as Extract<ExchangeOutcome, { done: true }>).centreHolds, d!.id);
    expect(await unsent(held)).toBe(0);
    // a change after the exchange is not sent until the next one
    await write(d!.peer, "Written after the exchange", w.space);
    expect(await unsent(held)).toBeGreaterThan(0);
    const second = await exchangeOf(w, d!);
    expectDone(second);
    expect(await unsent(heldOfOwn((second as Extract<ExchangeOutcome, { done: true }>).centreHolds, d!.id))).toBe(0);
  }, SLOW);

  // what 「改回連著伺服器」 may erase (services/peerLetGo.ts): a version made here whose content the server does not have yet is not counted as unsent
  it("an earlier drawing the server has not been given all of: nothing is `unsent`, yet its versions are past what the server holds; given, none is", async () => {
    const w = await world();
    const [d] = w.devices;
    const big = (n: number) => JSON.stringify({ v: 1, strokes: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, points: [[i, i], [i + 1, i + 2]] })) });
    const id = randomUUID();
    await onNode(d!.peer.node, async () => {
      await d!.peer.call("POST", "/api/nodes", { id, title: "Sketch", markdown: "", space_id: w.space });
      await d!.peer.call("PUT", `/api/nodes/${id}/attributes/ink_data`, { value: big(10_000) });
      await d!.peer.call("PUT", `/api/nodes/${id}/attributes/ink_data`, { value: big(1) });
    });
    /** How far the centre holds this device's versions, as it says at the start of the next exchange. */
    let centreHas = 0;
    const listening = (hub: ReturnType<typeof transportTo>): HubTransport => ({ ...hub, have: async (ask) => { const answer = await hub.have(ask); centreHas = answer.have[HISTORY_LABEL]?.[d!.id] ?? 0; return answer; } });
    const past = () => onNode(d!.peer.node, () => versionsPast(d!.peer.ws, centreHas));
    /** The centre takes each give (the turn codes go on) and none of its chunks. */
    const starved = () => { const hub = transportTo(w.centre, w.deps, d!.ctx); return { ...hub, giveChunks: (ask: Parameters<HubTransport["giveChunks"]>[0]) => hub.giveChunks({ ...ask, items: [] }) }; };
    // the exchange goes through all the same
    const first = await exchangeWithHub(d!.peer.ws, { hub: starved(), records: d!.records, here: stepsOf(d!.peer) });
    expectDone(first);
    expect(await onNode(d!.peer.node, () => unsentOf(d!.peer.ws, heldOfOwn((first as Extract<ExchangeOutcome, { done: true }>).centreHolds, d!.id)))).toBe(0);
    expectDone(await exchangeWithHub(d!.peer.ws, { hub: listening(starved()), records: d!.records, here: stepsOf(d!.peer) }));
    expect(await past()).toBeGreaterThan(0);
    // the chunks get there: the exchange after hears that the centre holds every version made here
    expectDone(await exchangeOf(w, d!));
    expectDone(await exchangeWithHub(d!.peer.ws, { hub: listening(transportTo(w.centre, w.deps, d!.ctx)), records: d!.records, here: stepsOf(d!.peer) }));
    expect(await past()).toBe(0);
  }, SLOW);

  it("with the switch off, every step on either end refuses and nothing is read or written", async () => {
    const w = await world();
    const [d] = w.devices;
    await write(d!.peer, "Not sent", w.space);
    process.env.ONDEN_PEER_TRANSPORT = "0"; // explicitly off: unset now means on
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
          await stepsOf(d!.peer).read(deviceHave.have, []).then((pages) => centreOnly(d!.peer, async () => direct(d!, (t) => takePush(d!.ctx, w.deps, { ...t, pages: wire(pages) })))),
          await stepsOf(copy.peer).read(deviceHave.have, []).then((pages) => centreOnly(copy.peer, async () => direct(copy, (t) => takePush(d!.ctx, w.deps, { ...t, pages: wire(pages) })))),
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
      const pages = await stepsOf(d1!.peer).read(await onNode(w.centre.node, () => direct(d1!, (t) => answerHave(d1!.ctx, w.deps, t))).then((a) => a.have), []);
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
      const pages = await onNode(from.node, () => readChangeBundle(from.owner, from.ws, have, { realign: [], to: null, before: null }));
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

    it("on the device, through the job every host starts (server.ts; the browser version's startPeerNode, through its one queue): the half-taken bundle is taken and the exchange goes on", async () => {
      const w = await world();
      const [d] = w.devices;
      await halfTaken(w.centre, d!.peer);
      await write(w.centre, "Waiting on the centre", w.space);
      await refusedUnchanged(w, d!, "take:peer_busy", () => exchangeOf(w, d!));
      // as the browser worker does (useJobRunner: every pass of a job without ownSteps runs through its queue); the first pass starts at once
      const passes: Promise<void>[] = [];
      useJobRunner((job) => { const p = job(); passes.push(p); return p; });
      try {
        await onNode(d!.peer.node, async () => { startResumingReceivedChangeBundles(); await Promise.all(passes); });
      } finally {
        stopAllPeriodicJobs();
        useInboxResume(null); // the job's other half: left registered, a later test's peer_busy starts it a second later, on whichever node the handle is at
        useJobRunner((job) => job());
      }
      expect(passes).toHaveLength(1);
      expect((await onNode(d!.peer.node, () => q(`SELECT count(*)::int AS n FROM sync_inbox WHERE workspace_id = $1`, [d!.peer.ws]))).rows[0]).toEqual({ n: 0 });
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(d!.peer)).toContain("Waiting on the centre");
    }, SLOW);
  });

  describe("taken through the inbox, in segments, with a bounded push (row 9 of §6, what was left)", () => {
    /** Counts, per node, the transactions in which what follows from received rows was worked out (spine/receivedDerivation.ts `after`: once per transaction that
     *  merges rows, rehearsal or segment). A bundle taken in one piece is ONE such transaction; through the inbox it is one per segment (and its rehearsal). */
    async function countingDerivations<T>(run: (counts: Map<string, number>) => Promise<T>): Promise<T> {
      const real = setReceivedDerivation(null)!;
      const counts = new Map<string, number>();
      setReceivedDerivation({
        ...real,
        after: async (prepared, bundle) => { const node = await localNodeId(); counts.set(node, (counts.get(node) ?? 0) + 1); return real.after(prepared, bundle); },
      });
      try { return await run(counts); } finally { setReceivedDerivation(real); }
    }

    it("a push of 150 notes is taken by the centre in segments, not in one transaction; so is the device's take of the centre's 150 (each a transaction of at most a segment, under the event lock)", async () => {
      const w = await world();
      const [d] = w.devices;
      for (let i = 0; i < 150; i++) await write(d!.peer, `Many from the device ${i}`, w.space);
      for (let i = 0; i < 150; i++) await write(w.centre, `Many from the centre ${i}`, w.space);
      await countingDerivations(async (counts) => {
        expectDone(await exchangeOf(w, d!));
        // 150 notes each way at 100 rows a segment: at least 2 segments, each rehearsed once and taken once; the bundle in one piece would be 1
        expect(counts.get(w.centreId) ?? 0).toBeGreaterThanOrEqual(4);
        expect(counts.get(d!.id) ?? 0).toBeGreaterThanOrEqual(4);
      });
      for (const p of [w.centre, d!.peer]) expect((await onNode(p.node, () => q(`SELECT count(*)::int AS n FROM sync_inbox WHERE workspace_id = $1`, [p.ws]))).rows[0]).toEqual({ n: 0 });
      await expectSame(w.centre, d!.peer);
    }, SLOW);

    it("a refused bundle changes nothing, its merge counter included: a push the centre cannot work out what follows from leaves sync_clock as it was", async () => {
      const w = await world();
      const [d] = w.devices;
      const id = randomUUID();
      await onNode(d!.peer.node, () => d!.peer.call("POST", "/api/nodes", { id, title: "Refused whole", markdown: "# Refused whole", space_id: w.space }));
      const real = setReceivedDerivation(null)!;
      setReceivedDerivation({ ...real, after: async (prepared, bundle) => {
        if ((await localNodeId()) === w.centreId) await deriving("the links out", [id], async () => { throw new Error("a fault of this version"); });
        return real.after(prepared, bundle);
      } });
      try {
        const c0 = await stateOf(w.centre);
        expect(refused(await exchangeOf(w, d!))).toBe("push:bundle_derivation_failed");
        expect(await stateOf(w.centre)).toBe(c0);
      } finally { setReceivedDerivation(real); }
    }, SLOW);

    it("a device removed while its pages wait for the centre to accept them is refused at the acceptance, and nothing of its bundle is taken", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Sent before the removal", w.space);
      const { have } = await onNode(w.centre.node, () => direct(d!, (t) => answerHave(d!.ctx, w.deps, t)));
      const pages = await stepsOf(d!.peer).read(have, []);
      // the reads of the record during the push: the step's own, the one before a page is kept, and the one in the transaction that accepts the bundle; the
      // owner removes the device between the second and the third
      const read = w.deps.records.read;
      let reads = 0;
      w.deps.records.read = async (peer) => {
        const rec = await read(peer);
        if (++reads === 2) w.rows.set(d!.id, { ...w.rows.get(d!.id)!, revoked: true });
        return rec;
      };
      try {
        const c0 = await stateOf(w.centre);
        expect(await onNode(w.centre.node, () => codeOf(direct(d!, (t) => takePush(d!.ctx, w.deps, { ...t, pages: wire(pages) }))))).toBe("peer_revoked");
        expect(reads).toBe(3);
        expect(await stateOf(w.centre)).toBe(c0);
        expect(await titlesOf(w.centre)).not.toContain("Sent before the removal");
      } finally { w.deps.records.read = read; }
    }, SLOW);

    it("a push whose pages were kept but whose plan was not accepted (the centre restarted, or planning failed): the timer, which cannot check the device, gives it up unplanned and takes nothing; the device's next push goes through", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Kept before a restart", w.space);
      const { have } = await onNode(w.centre.node, () => direct(d!, (t) => answerHave(d!.ctx, w.deps, t)));
      const pages = await stepsOf(d!.peer).read(have, []);
      const c0 = await stateOf(w.centre);
      // what takePush leaves when the process stops after the pages and before the plan: the pages, marked as needing the device's check
      await onNode(w.centre.node, async () => { for (const page of wire(pages)) await withEventTransaction(w.centre.ws, () => putInboxPage(w.centre.ws, page, true)); });
      expect(await onNode(w.centre.node, () => resumeChangeBundles({ startup: true }))).toEqual([{ workspaceId: w.centre.ws, outcome: "given up", code: "inbox_sender_unchecked" }]);
      expect(await stateOf(w.centre)).toBe(c0);
      expect((await onNode(w.centre.node, () => q(`SELECT kind FROM sync_inbox WHERE workspace_id = $1 ORDER BY kind`, [w.centre.ws]))).rows).toEqual([{ kind: "outcome" }]);
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(w.centre)).toContain("Kept before a restart");
    }, SLOW);

    it("a push larger than a request may carry is not sent: the device stops with peer_push_too_large, nothing was asked of the centre for it, both databases unchanged", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Too large to send", w.space);
      const transport = transportTo(w.centre, w.deps, d!.ctx);
      const own = stepsOf(d!.peer);
      // the device's own bundle, made larger than the bound by a field of its first page (the centre would never see it: the push is not sent)
      const big: DeviceSteps = { ...own, read: async (have) => { const pages = await own.read(have, []); return [{ ...pages[0]!, pad: "x".repeat(PEER_PUSH_MAX_BYTES) } as ChangeBundlePage, ...pages.slice(1)]; } };
      await refusedUnchanged(w, d!, "push:peer_push_too_large", () => exchangeWithHub(d!.peer.ws, { hub: transport, records: d!.records, here: big }));
      expect(transport.calls.push).toBe(0);
      expectDone(await exchangeOf(w, d!));
      expect(await titlesOf(w.centre)).toContain("Too large to send");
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
      d!.box.record = { ...d!.box.record, turn: null, offered: null, duty: false, centreExchange: null };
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
        const [deviceHas, pages] = [await stepsOf(d!.peer).have(), await stepsOf(d!.peer).read(centreHas, [])];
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

  // one note whose unit is past what the receiver takes in one page (stampedInbox's 8 MB): it crosses in pieces, and nothing else waits for it
  describe("a unit larger than a page of the inbox", () => {
    // within a note's 2,000,000 characters: the row carries the text twice (its column and its unit's value), so the one unit is past 8 MB
    const bigBody = (mark: string) => `# ${mark}\n\n${`${mark} "quoted" \\ 😀 ${"長".repeat(100)}\n`.repeat(14_000)}`;
    const writeBig = async (p: Peer, title: string, space: string) => {
      const markdown = bigBody(title);
      expect(Buffer.byteLength(markdown)).toBeGreaterThan(4 * 1024 * 1024);
      await onNode(p.node, () => p.call("POST", "/api/nodes", { id: randomUUID(), title, markdown, space_id: space }));
    };
    const bodiesOf = (p: Peer, titles: string[]) => onNode(p.node, async () => Object.fromEntries((await q<{ title: string; markdown: string }>(
      `SELECT title, markdown FROM content_nodes WHERE workspace_id = $1 AND title = ANY($2::text[])`, [p.ws, titles])).rows.map((r) => [r.title, sha(r.markdown)])));
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    const TITLES = ["Big", "Short"];

    it("from the centre to the device and from the device to the centre: the large note and the short one both arrive", async () => {
      for (const from of ["centre", "device"] as const) {
        const w = await world();
        const [d] = w.devices;
        const [source, target] = from === "centre" ? [w.centre, d!.peer] : [d!.peer, w.centre];
        await writeBig(source, "Big", w.space);
        await write(source, "Short", w.space);
        expectDone(await exchangeOf(w, d!));
        expect(await bodiesOf(target, TITLES), from).toEqual(await bodiesOf(source, TITLES));
        expect(Object.keys(await bodiesOf(target, TITLES)).sort()).toEqual(TITLES);
      }
    }, SLOW);

    it("two units each within a page's limit but past it together do not share a page", async () => {
      const w = await world();
      const [d] = w.devices;
      // the rows are read in the order of their ids: the smaller one is already on the page when the larger one comes
      for (const [id, title, chars] of [["00000000-0000-4000-8000-000000000001", "Big", 600_000], ["ffffffff-ffff-4000-8000-000000000001", "Short", 900_000]] as const) {
        await onNode(d!.peer.node, () => d!.peer.call("POST", "/api/nodes", { id, title, markdown: "長".repeat(chars), space_id: w.space }));
      }
      expectDone(await exchangeOf(w, d!));
      expect(await bodiesOf(w.centre, TITLES)).toEqual(await bodiesOf(d!.peer, TITLES));
    }, SLOW);

    it("an exchange cut while the pieces travel, and a process that died with part of them in its inbox: the next exchange brings everything", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeBig(w.centre, "Big", w.space);
      await write(w.centre, "Short", w.space);
      expect(refused(await exchangeOf(w, d!, { lose: new Set(["pull"]) }))).toBe("pull:peer_unreachable");
      expect(await bodiesOf(d!.peer, TITLES)).toEqual({});
      // the device kept some pages and stopped: at its next start the half bundle is given up, and the sender sends it again
      let pages: WirePage[] = [];
      expect(refused(await exchangeOf(w, d!, { pulled: (p) => { pages = p; return p.slice(0, 2); } }))).toBe("take:bundle_page_missing");
      await onNode(d!.peer.node, async () => {
        for (const page of pages.slice(0, 2)) await withEventTransaction(d!.peer.ws, () => putInboxPage(d!.peer.ws, page, false));
        expect((await resumeChangeBundles({ startup: true })).map((r) => `${r.outcome}:${r.code}`)).toEqual(["given up:bundle_page_missing"]);
        expect((await q(`SELECT 1 FROM sync_inbox WHERE workspace_id = $1 AND kind <> 'outcome'`, [d!.peer.ws])).rows).toEqual([]);
      });
      expectDone(await exchangeOf(w, d!));
      expect(await bodiesOf(d!.peer, TITLES)).toEqual(await bodiesOf(w.centre, TITLES));
    }, SLOW);

    it("a piece missing, or a page twice: nothing is taken; pages in another order: taken", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeBig(d!.peer, "Big", w.space);
      await write(d!.peer, "Short", w.space);
      const c0 = await stateOf(w.centre);
      const pieces = (pages: WirePage[]) => pages.filter((p) => "piece" in p);
      expect(refused(await exchangeOf(w, d!, { pushed: (pages) => { expect(pieces(pages).length).toBeGreaterThan(1); return pages.filter((p) => p !== pieces(pages)[1]); } }))).toBe("push:bundle_page_missing");
      expect(refused(await exchangeOf(w, d!, { pushed: (pages) => [...pages, pieces(pages)[0]!] }))).toBe("push:bundle_pages_differ");
      expect(await stateOf(w.centre)).toBe(c0);
      expectDone(await exchangeOf(w, d!, { pushed: (pages) => [...pages].reverse() }));
      expect(await bodiesOf(w.centre, TITLES)).toEqual(await bodiesOf(d!.peer, TITLES));
    }, SLOW);

    it("an older peer is sent no pieces and says the bundle is too large; nothing of it is taken", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeBig(d!.peer, "Big", w.space);
      // an older centre: its `have` says the version before pieces
      const now = transportTo(w.centre, w.deps, d!.ctx, { pushed: (pages) => { expect(pages.some((p) => "piece" in p)).toBe(false); return pages; } });
      const older: HubTransport = { ...now, have: async (ask) => ({ ...(await now.have(ask)), exchange: 2 }), pull: async (ask) => { expect(ask).not.toHaveProperty("pieces"); return now.pull(ask); } };
      const c0 = await stateOf(w.centre);
      expect(refused(await exchangeWithHub(d!.peer.ws, { hub: older, records: d!.records, here: stepsOf(d!.peer) }))).toBe("push:bundle_too_large");
      expect(await stateOf(w.centre)).toBe(c0);
      // a centre rolled back between its `have` answer and the pull: the refused word is told apart from a bad body, so the schedule tries again
      const rolledBack: HubTransport = { ...now, pull: async () => { throw Object.assign(new Error("unrecognized keys: pieces"), { code: "bad_request", unknownWords: ["pieces"] }); } };
      expect(refused(await exchangeWithHub(d!.peer.ws, { hub: rolledBack, records: d!.records, here: stepsOf(d!.peer) }))).toBe("pull:peer_centre_older");
      // an older device: its pull does not say it joins pieces
      await writeBig(w.centre, "Centre big", w.space);
      const held = await onNode(d!.peer.node, () => readHave(d!.peer.ws));
      const pages = await onNode(w.centre.node, () => direct(d!, (t) => answerPull(d!.ctx, w.deps, { ...t, have: held })));
      expect(pages.some((p) => "piece" in p)).toBe(false);
      expect(await onNode(d!.peer.node, () => codeOf(receiveChangeBundle(d!.peer.ws, wire(pages))))).toBe("bundle_too_large");
    }, SLOW);
  });

  describe("a push larger than a request may carry goes in several requests", () => {
    const TITLES = ["Big 1", "Big 2", "Big 3", "Short"];
    // three notes within a note's 2,000,000 characters, about 9 MB each as their row carries them: together well past 25 MB, none alone past a request
    const writeAll = async (p: Peer, space: string) => {
      for (const title of TITLES) {
        const markdown = title === "Short" ? "# Short\n\nfirst" : `# ${title}\n\n${"長".repeat(1_500_000)}`;
        await onNode(p.node, () => p.call("POST", "/api/nodes", { id: randomUUID(), title, markdown, space_id: space }));
      }
    };
    const bodiesOf = (p: Peer) => onNode(p.node, async () => Object.fromEntries((await q<{ title: string; markdown: string }>(
      `SELECT title, markdown FROM content_nodes WHERE workspace_id = $1 AND title = ANY($2::text[])`, [p.ws, TITLES])).rows.map((r) => [r.title, createHash("sha256").update(r.markdown).digest("hex")])));
    const haveOf = (p: Peer) => onNode(p.node, async () => JSON.stringify(await readHave(p.ws)));
    /** The device's way to the centre, noting the size of each push request; `around(n, send)` stands for the network at push request n (from 1). */
    const pushing = (w: World, d: Device, around: (n: number, send: () => Promise<Awaited<ReturnType<HubTransport["push"]>>>) => ReturnType<HubTransport["push"]> = (_n, send) => send()) => {
      const through = transportTo(w.centre, w.deps, d.ctx);
      const sizes: number[] = [];
      const hub: HubTransport = { ...through, push: (ask) => { sizes.push(Buffer.byteLength(JSON.stringify(ask))); return around(sizes.length, () => through.push(ask)); } };
      return { sizes, run: () => exchangeWithHub(d.peer.ws, { hub, records: d.records, here: stepsOf(d.peer) }) };
    };

    it("more than 25 MB reaches the centre, every request within the bound, the large notes and the short one", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeAll(d!.peer, w.space);
      const t = pushing(w, d!);
      expectDone(await t.run());
      expect(t.sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(25 * 1024 * 1024);
      expect(t.sizes.length).toBeGreaterThan(1);
      for (const size of t.sizes) expect(size).toBeLessThanOrEqual(PEER_PUSH_MAX_BYTES);
      expect(await bodiesOf(w.centre)).toEqual(await bodiesOf(d!.peer));
      expect(Object.keys(await bodiesOf(w.centre)).sort()).toEqual(TITLES);
      await expectSame(w.centre, d!.peer);
    }, SLOW);

    it("cut at the second request, three times (before the centre has it, or its answer lost): nothing is taken and what the centre holds does not move; the fourth exchange brings all", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeAll(d!.peer, w.space);
      const held = await haveOf(w.centre);
      for (const cut of ["request", "answer", "request"] as const) {
        const t = pushing(w, d!, async (n, send) => {
          if (n !== 2) return send();
          if (cut === "answer") await send();
          throw lost();
        });
        expect(refused(await t.run()), cut).toBe("push:peer_unreachable");
        if (t.sizes.length > 2) throw new Error("no request follows a cut one");
        // the last request is never the second of these, so the centre has taken nothing
        expect(await bodiesOf(w.centre), cut).toEqual({});
        expect(await haveOf(w.centre), cut).toBe(held);
      }
      expectDone(await pushing(w, d!).run());
      expect(await bodiesOf(w.centre)).toEqual(await bodiesOf(d!.peer));
      await expectSame(w.centre, d!.peer);
    }, SLOW);

    it("between two requests the pages wait: the inbox runner does not give them up, and another exchange is told peer_busy without harm to them", async () => {
      const w = await world(2);
      const [d, other] = w.devices;
      await writeAll(d!.peer, w.space);
      const t = pushing(w, d!, async (n, send) => {
        const answer = await send();
        if (n === 1) {
          expect(await onNode(w.centre.node, () => resumeChangeBundles({ feedEnded: w.centre.ws }))).toEqual([]);
          // asked of the centre directly: a second exchangeWithHub of this process would wait for the first (one workspace)
          const have = await onNode(other!.peer.node, () => readHave(other!.peer.ws));
          expect(await onNode(w.centre.node, () => codeOf(direct(other!, (turn) => answerPull(other!.ctx, w.deps, { ...turn, have }))))).toBe("peer_busy");
        }
        return answer;
      });
      expectDone(await t.run());
      expect(await bodiesOf(w.centre)).toEqual(await bodiesOf(d!.peer));
    }, SLOW);

    it("a later request that is refused (the last one with a page missing, or any from a device removed meanwhile) leaves nothing waiting", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeAll(d!.peer, w.space);
      const waiting = () => onNode(w.centre.node, async () => (await q(`SELECT 1 FROM sync_inbox WHERE workspace_id = $1 AND kind <> 'outcome'`, [w.centre.ws])).rows.length);
      for (const [why, code] of [["a page missing", "bundle_page_missing"], ["removed", "peer_revoked"]] as const) {
        const through = transportTo(w.centre, w.deps, d!.ctx);
        const hub: HubTransport = { ...through, push: async (ask) => {
          if (ask.more) return through.push(ask);
          expect(await waiting(), why).toBeGreaterThan(0);
          if (why === "removed") { w.rows.set(d!.id, { ...w.rows.get(d!.id)!, revoked: true }); return through.push(ask); }
          return through.push({ ...ask, pages: ask.pages.slice(1) });
        } };
        expect(refused(await exchangeWithHub(d!.peer.ws, { hub, records: d!.records, here: stepsOf(d!.peer) })), why).toBe(`push:${code}`);
        expect(await waiting(), why).toBe(0);
      }
    }, SLOW);

    it("a centre restarted between two requests drops what waited: the push ends bundle_page_missing, which is tried again by itself, and the next brings all", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeAll(d!.peer, w.space);
      const t = pushing(w, d!, async (n, send) => {
        const answer = await send();
        if (n === 1) await onNode(w.centre.node, () => resumeChangeBundles({ startup: true }));
        return answer;
      });
      const outcome = await t.run();
      expect(refused(outcome)).toBe("push:bundle_page_missing");
      expect(scheduleAfter(outcome, 0, Date.now()).nextTryAt).not.toBeNull();
      expectDone(await pushing(w, d!).run());
      expect(await bodiesOf(w.centre)).toEqual(await bodiesOf(d!.peer));
    }, SLOW);

    it("a centre of the version before is sent one request as before: too large, nothing asked of it", async () => {
      const w = await world();
      const [d] = w.devices;
      await writeAll(d!.peer, w.space);
      const t = transportTo(w.centre, w.deps, d!.ctx);
      const older: HubTransport = { ...t, have: async (ask) => ({ ...(await t.have(ask)), exchange: 3 }) };
      expect(refused(await exchangeWithHub(d!.peer.ws, { hub: older, records: d!.records, here: stepsOf(d!.peer) }))).toBe("push:peer_push_too_large");
      expect(t.calls.push).toBe(0);
    }, SLOW);
  });

  describe("stage 1 before the switch (docs/research/sync-stage1-remaining-2026-12-09.md C1, A71, A72)", () => {
    /** A centre of a version before PEER_EXCHANGE_VERSION 2 (before PR #2502): its routes refuse a body with a word they do not know (`.strict()`, 400
     *  `bad_request`), and its `have` answer says no version. Otherwise the centre's own functions, as transportTo. */
    const olderCentre = (w: World, d: Device): HubTransport & { asked: TurnAsk[] } => {
      const now = transportTo(w.centre, w.deps, d.ctx);
      const asked: TurnAsk[] = [];
      const strict = (ask: object) => {
        const unknown = Object.keys(ask).filter((k) => !["turn", "next", "have", "pages", "layer"].includes(k));
        if (unknown.length) throw Object.assign(new Error(`unrecognized keys: ${unknown.join(", ")}`), { code: "bad_request", unknownWords: unknown });
      };
      return {
        asked,
        node: async () => null,
        have: async (ask) => { asked.push(ask); strict(ask); const { exchange: _e, ...answer } = await now.have(ask); return answer; },
        pull: async (ask) => { strict(ask); return now.pull(ask); },
        push: async (ask) => { strict(ask); return now.push(ask); },
        chunks: (ask) => now.chunks(ask),
        giveChunks: (ask) => now.giveChunks(ask),
      };
    };

    it("C1: a device that holds the jobs with outside effects still exchanges with a centre older than the `duty` word; once the centre says it reads it, the device tells it", async () => {
      const w = await world();
      const [d] = w.devices;
      d!.box.record = { ...d!.box.record, duty: true };
      await write(d!.peer, "Written before the server was updated", w.space);
      const older = olderCentre(w, d!);
      expectDone(await exchangeWithHub(d!.peer.ws, { hub: older, records: d!.records, here: stepsOf(d!.peer) }));
      expect(older.asked.map((a) => Object.keys(a).sort().join(","))).toEqual(["next,turn"]);
      expect(d!.box.record.centreExchange ?? null).toBeNull();
      expect(await titlesOf(w.centre)).toContain("Written before the server was updated");
      // the server is updated: its first answer says its version (this exchange does not carry the word yet), the next one carries it
      expectDone(await exchangeOf(w, d!));
      expect(d!.box.record.centreExchange).toBe(4);
      expect(w.duties).toEqual([]);
      expectDone(await exchangeOf(w, d!));
      expect(w.duties).toEqual([{ peer: d!.id, held: true }]);
      // a server put back to the older version (a deploy rolled back): the one exchange that still carries the word is refused and the device forgets the
      // version (asked again in a minute, not stopped); the next one leaves the word out and goes through
      const rolledBack = olderCentre(w, d!);
      const once = await exchangeWithHub(d!.peer.ws, { hub: rolledBack, records: d!.records, here: stepsOf(d!.peer) });
      expect(refused(once)).toBe("have:peer_centre_older");
      // counted with the backoff (a centre that keeps saying a version it does not read is not asked again and again)
      expect(scheduleAfter(once, 2, 0)).toEqual({ nextTryAt: new Date(2 * 60_000), failures: 3 });
      expect(d!.box.record.centreExchange).toBeNull();
      expectDone(await exchangeWithHub(d!.peer.ws, { hub: rolledBack, records: d!.records, here: stepsOf(d!.peer) }));
    }, SLOW);

    it("C1 negative control: a body refused for anything but the optional word alone is that refusal, and the version the device kept stays", async () => {
      const w = await world();
      const [d] = w.devices;
      d!.box.record = { ...d!.box.record, duty: true, centreExchange: 2 };
      const realCentre = transportTo(w.centre, w.deps, d!.ctx);
      for (const unknownWords of [[], ["duty", "extra"], ["extra"]]) {
        const refusing: HubTransport = { ...realCentre, have: async () => { throw Object.assign(new Error("bad body"), { code: "bad_request", unknownWords }); } };
        const outcome = await exchangeWithHub(d!.peer.ws, { hub: refusing, records: d!.records, here: stepsOf(d!.peer) });
        expect(refused(outcome), JSON.stringify(unknownWords)).toBe("have:bad_request");
        expect(d!.box.record.centreExchange).toBe(2);
      }
      expectDone(await exchangeWithHub(d!.peer.ws, { hub: realCentre, records: d!.records, here: stepsOf(d!.peer) }));
    }, SLOW);

    /** The derivation of received rows on the node `broken.node`, failing in `deriving` for `note` while `broken.on` (a fault of that node's code: what an update
     *  fixes); every other node derives as it does. */
    async function withBrokenDerivation<T>(broken: { on: boolean; note: string; node: string }, run: () => Promise<T>): Promise<T> {
      const real = setReceivedDerivation(null)!;
      setReceivedDerivation({
        ...real,
        after: async (prepared, bundle) => {
          if (broken.on && (await localNodeId()) === broken.node) await deriving("the links out", [broken.note], async () => { throw new Error("a fault of this version"); });
          return real.after(prepared, bundle);
        },
      });
      try { return await run(); } finally { setReceivedDerivation(real); }
    }
    const writeWithId = async (p: Peer, title: string, space: string) => {
      const id = randomUUID();
      await onNode(p.node, () => p.call("POST", "/api/nodes", { id, title, markdown: `# ${title}`, space_id: space }));
      return id;
    };

    it("A71: the centre cannot work out what follows from a device's bundle: the push is refused, the centre keeps which notes it is stuck on (titles from the bundle), the device offers it again with the backoff; after a fix it goes through and nothing is stuck", async () => {
      const w = await world();
      const [d] = w.devices;
      const note = await writeWithId(d!.peer, "Stuck on the centre", w.space);
      const broken = { on: true, note, node: w.centreId };
      await withBrokenDerivation(broken, async () => {
        const c0 = await stateOf(w.centre);
        const outcome = await exchangeOf(w, d!);
        expect(refused(outcome)).toBe("push:bundle_derivation_failed");
        expect(await stateOf(w.centre)).toBe(c0);
        expect(w.stuck.get(d!.id)).toEqual([{ id: note, title: "Stuck on the centre" }]);
        expect(scheduleAfter(outcome, 0, 0).nextTryAt).not.toBeNull();
        // offered again while the fault is there: still refused, still kept
        expect(refused(await exchangeOf(w, d!))).toBe("push:bundle_derivation_failed");
        expect(w.stuck.get(d!.id)).toHaveLength(1);
        broken.on = false;
        expectDone(await exchangeOf(w, d!));
      });
      expect(w.stuck.has(d!.id)).toBe(false);
      expect(await titlesOf(w.centre)).toContain("Stuck on the centre");
      await expectSame(w.centre, d!.peer);
    }, SLOW);

    it("A71: the device cannot work out what follows from the centre's bundle: it takes nothing and pushes nothing, keeps which notes it is stuck on, and goes on after a fix; any other refusal keeps nothing stuck (negative control)", async () => {
      const w = await world();
      const [d] = w.devices;
      const note = await writeWithId(w.centre, "Stuck on the device", w.space);
      await write(d!.peer, "Waits on the device", w.space);
      const broken = { on: true, note, node: d!.id };
      await withBrokenDerivation(broken, async () => {
        await refusedUnchanged(w, d!, "take:bundle_derivation_failed", () => exchangeOf(w, d!));
        expect(d!.box.stuck).toEqual([{ id: note, title: "Stuck on the device" }]);
        broken.on = false;
        expectDone(await exchangeOf(w, d!));
      });
      expect(d!.box.stuck).toBeNull();
      expect(await titlesOf(d!.peer)).toContain("Stuck on the device");
      expect(await titlesOf(w.centre)).toContain("Waits on the device");
      // a refusal that is no derivation failure (a page lost) is kept as its code only
      await write(w.centre, `Later ${"x".repeat(300)}`, w.space);
      await write(w.centre, `Later again ${"x".repeat(300)}`, w.space);
      w.deps.pageBytes = 300;
      expect(refused(await exchangeOf(w, d!, { pulled: (pages) => pages.slice(1) }))).toBe("take:bundle_page_missing");
      expect(d!.box.stuck).toBeNull();
    }, SLOW);

    it("A72: a device whose node id a restore kept does not exchange (nothing is asked of the centre); once it no longer says so, it goes on", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "From a device that kept its id", w.space);
      await onNode(d!.peer.node, () => seedQ(`INSERT INTO sync_restore_kept_node_id (workspace_id, node_id, reason) VALUES ($1, $2, 'no-origins-table')`, [d!.peer.ws, d!.id]));
      const hub = transportTo(w.centre, w.deps, d!.ctx);
      await refusedUnchanged(w, d!, "check:peer_device_id_kept", () => exchangeWithHub(d!.peer.ws, { hub, records: d!.records, here: stepsOf(d!.peer) }));
      expect(hub.calls).toEqual({ have: 0, pull: 0, push: 0, chunks: 0, give: 0 });
      // negative control: the same device without the row (it joined again or was restored with a new id) exchanges
      await onNode(d!.peer.node, () => seedQ(`DELETE FROM sync_restore_kept_node_id WHERE workspace_id = $1`, [d!.peer.ws]));
      expectDone(await exchangeOf(w, d!));
      // the node id is the database's: a row of another workspace (the restore wrote rows only for the workspaces it held) stops this one too
      const other = randomUUID();
      await onNode(d!.peer.node, async () => {
        await seedQ(`INSERT INTO workspaces (id, name, slug) VALUES ($1, 'Made after the restore', $2)`, [other, `after-${other}`]);
        await seedQ(`INSERT INTO sync_restore_kept_node_id (workspace_id, node_id, reason) VALUES ($1, $2, 'no-origins-table')`, [other, d!.id]);
      });
      await refusedUnchanged(w, d!, "check:peer_device_id_kept", () => exchangeOf(w, d!));
    }, SLOW);

    it("A72: a centre whose node id a restore kept answers no step (have, pull, push), both databases as they were", async () => {
      const w = await world();
      const [d] = w.devices;
      await write(d!.peer, "Not for a centre that kept its id", w.space);
      await onNode(w.centre.node, () => seedQ(`INSERT INTO sync_restore_kept_node_id (workspace_id, node_id, reason) VALUES ($1, $2, 'no-origins-table')`, [w.centre.ws, w.centreId]));
      await refusedUnchanged(w, d!, "have:peer_hub_id_kept", () => exchangeOf(w, d!));
      const codes = await onNode(w.centre.node, async () => Promise.all([
        codeOf(answerPull(d!.ctx, w.deps, { have: {}, turn: null, next: newCode() })),
        codeOf(takePush(d!.ctx, w.deps, { pages: [], turn: null, next: newCode() })),
      ]));
      expect(codes).toEqual(["peer_hub_id_kept", "peer_hub_id_kept"]);
      // nor does it take a pairing request, confirm one, or serve the snapshot a device joins from
      const newDevice = { node: randomUUID(), kind: "desktop" as const, name: "New laptop", secretHash: "a".repeat(64) };
      const ctx = { kind: "peer" as const, peerId: randomUUID(), peerNode: newDevice.node, workspaceId: w.centre.ws } as unknown as Parameters<typeof peerSnapshot>[0];
      expect(await onNode(w.centre.node, async () => [
        await codeOf(requestPairing(newDevice, new Headers())),
        await codeOf(confirmPairing(w.centre.owner, randomUUID(), "123456", null)),
        await codeOf(peerSnapshot(ctx)),
      ])).toEqual(["peer_hub_id_kept", "peer_hub_id_kept", "peer_hub_id_kept"]);
      await onNode(w.centre.node, () => seedQ(`DELETE FROM sync_restore_kept_node_id WHERE workspace_id = $1`, [w.centre.ws]));
      expectDone(await exchangeOf(w, d!));
      // negative control: without the row the same request is taken
      expect(await onNode(w.centre.node, async () => codeOf(requestPairing(newDevice, new Headers())))).toBeNull();
    }, SLOW);
  });

  describe("through /api/peer with a device credential (routes/peer.ts, the centre's sync_peers row)", () => {
    const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
    /** The device added on the centre the way pairing leaves it after the join: its sync_peers row with the hash of its credential and the cut it joined at. */
    async function added(w: World, d: Device, servedLabels: readonly string[] | null = CARRIED_LABELS): Promise<string> {
      const credential = `ondp_${randomBytes(32).toString("base64url")}`;
      await onNode(w.centre.node, () => seedQ(
        `INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, credential_used_at, served_cut, served_labels, joined_cut, joined_from)
         VALUES ($1, 'device', $2, $3, 'Laptop', 'desktop', $4, now(), $5, $6, $5, $3)`, [d.peer.ws, d.id, w.centreId, sha256(credential), w.rows.get(d.id)!.joinedCut, servedLabels === null ? null : [...servedLabels]]));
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
      return { node: async () => null, have: (a) => post("have", a), pull: (a) => post("pull", a), push: (a) => post("push", a), chunks: (a) => post("chunks", a), giveChunks: (a) => post("chunks/give", a) };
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

    it("a push body larger than a request may carry: 413 peer_push_too_large before it is read; the centre's database, the device's turn code and its row unchanged", async () => {
      const w = await world();
      const [d] = w.devices;
      const credential = await added(w, d!);
      const c0 = await stateOf(w.centre);
      const body = JSON.stringify({ turn: null, next: newCode(), pages: [{ page: 1, items: [], pad: "x".repeat(PEER_PUSH_MAX_BYTES) }] });
      const res = await onNode(w.centre.node, async () => app.request("/api/peer/push", { method: "POST", headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body }));
      expect([res.status, ((await res.json()) as { error?: string }).error]).toEqual([413, "peer_push_too_large"]);
      expect(await stateOf(w.centre)).toBe(c0);
      expect(await rowOf(w, d!)).toEqual({ turn: null, clone: false, success: false, refusal: null });
      expectDone(await overHttpOf(w, d!, credential));
    }, SLOW);

    it("A3 asks the labels the device's snapshot carried (served_labels, migration 299): a label the centre carries since is not asked; a row from before the column asks every label the centre carries", async () => {
      const later = CARRIED_LABELS.at(-1)!;
      const without = (have: Record<string, Record<string, number>>, hub: string) => ({ ...have, [later]: Object.fromEntries(Object.entries(have[later] ?? {}).filter(([o]) => o !== hub)) });
      for (const [served, expected] of [[CARRIED_LABELS.filter((l) => l !== later), "done"], [null, "pull:peer_assumption_full_resend"]] as const) {
        const w = await world();
        const [d] = w.devices;
        const credential = await added(w, d!, served);
        // the device holds nothing of the centre in that one label, as a device that joined before the centre carried it
        const asked = await exchangeWithHub(d!.peer.ws, { hub: overHttp(w, credential), records: d!.records, here: stepsOf(d!.peer, { have: (h) => without(h, w.centreId) }) });
        expect(refused(asked), `served_labels ${served === null ? "NULL" : "without the label"}`).toBe(expected);
      }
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

    /** One request of a push that says more are to come: its pages only wait. */
    const part = (w: World, d: Device, pages: ReturnType<typeof wire<Awaited<ReturnType<ReturnType<typeof stepsOf>["read"]>>>>) =>
      onNode(w.centre.node, () => codeOf(direct(d, (t) => takePush(d.ctx, w.deps, { ...t, pages, more: true }))));
    const waitingAt = (w: World) => onNode(w.centre.node, async () => (await q(`SELECT 1 FROM sync_inbox WHERE workspace_id = $1 AND kind <> 'outcome'`, [w.centre.ws])).rows.length);
    const halfPush = async (w: World, d: Device) => {
      await added(w, d);
      await write(d.peer, "Half a push", w.space);
      return wire(await stepsOf(d.peer).read(await onNode(w.centre.node, () => readHave(d.peer.ws)), []));
    };

    it("removing a device drops what waits of its push at once: its next request is 401, so never reaches the push", async () => {
      const w = await world();
      const [d] = w.devices;
      expect(await part(w, d!, await halfPush(w, d!))).toBeNull();
      expect(await waitingAt(w)).toBeGreaterThan(0);
      const id = await peerIdOf(w, d!);
      await onNode(w.centre.node, () => removeMyDevice(w.centre.owner, id));
      expect(await waitingAt(w)).toBe(0);
      await endExchange([w.centre]);
      endedByTheTest();
    }, SLOW);

    it("a page beyond the bundle's last is not kept to wait for more", async () => {
      const w = await world();
      const [d] = w.devices;
      const pages = await halfPush(w, d!);
      expect(await part(w, d!, [{ ...pages[0]!, page: pages[0]!.pages + 1 }])).toBe("bundle_pages_differ");
      expect(await waitingAt(w)).toBe(0);
      await endExchange([w.centre]);
      endedByTheTest();
    }, SLOW);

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
      expect(refused(outcome)).toBe("have:peer_revoked");
      // its bundle handed to the one way a bundle is taken: refused as an unknown sender (sync_origins says 'revoked')
      const pages = await stepsOf(d!.peer).read(await onNode(w.centre.node, () => readHave(d!.peer.ws)), []);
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
      const { box, records } = deviceRecords({ hubNode: w.centreId, ownNodeAtPairing: newId, turn: null, offered: null, duty: false, centreExchange: null });
      w.rows.set(newId, { ...w.rows.get(d!.id)!, peerNode: newId, revoked: false, turn: null });
      const rejoined: Device = { peer: again, id: newId, ctx: { workspaceId: made.ws, peerNode: newId }, box, records };
      const newCredential = await added(w, rejoined);

      await write(again, "Written after joining again", w.space);
      await write(w.centre, "Centre, after the removal", w.space);
      expectDone(await overHttpOf(w, rejoined, newCredential));
      expect(await titlesOf(w.centre)).toContain("Written after joining again");
      expect(await titlesOf(again)).toContain("Centre, after the removal");
      expect(refused(await overHttpOf(w, d!, oldCredential))).toBe("have:peer_revoked");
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

    it("A71 on the real row: a bundle the centre cannot take is kept on the device's row with the titles of its notes, the owner's list shows them, and a take after a fix clears them", async () => {
      const w = await world();
      const [d] = w.devices;
      const credential = await added(w, d!);
      const list = () => onNode(w.centre.node, () => listMyDevices(w.centre.owner));
      const note = randomUUID();
      await onNode(d!.peer.node, () => d!.peer.call("POST", "/api/nodes", { id: note, title: "卡住的那一則", markdown: "# 卡住的那一則", space_id: w.space }));
      const real = setReceivedDerivation(null)!;
      const broken = { on: true };
      setReceivedDerivation({ ...real, after: async (p, b) => { if (broken.on && (await localNodeId()) === w.centreId) await deriving("the links out", [note], async () => { throw new Error("a fault of this version"); }); return real.after(p, b); } });
      try {
        expect(refused(await overHttpOf(w, d!, credential))).toBe("push:bundle_derivation_failed");
        expect((await list())[0]).toMatchObject({ standing: "refused", refusal: "bundle_derivation_failed", stuckOn: ["卡住的那一則"] });
        expect(refused(await overHttpOf(w, d!, credential))).toBe("push:bundle_derivation_failed");
        const kept = await onNode(w.centre.node, async () => (await q<{ stuck: { tries: number } }>(`SELECT stuck_bundle AS stuck FROM sync_peers WHERE peer_node = $1`, [d!.id])).rows[0]!.stuck);
        expect(kept.tries).toBe(2);
        // a later refusal of another kind is what the list says then, not the notes of the stuck bundle
        await onNode(w.centre.node, () => seedQ(`UPDATE sync_peers SET last_refusal_code = 'peer_assumption_members', last_refusal_at = last_refusal_at + interval '1 millisecond' WHERE peer_node = $1`, [d!.id]));
        expect((await list())[0]).toMatchObject({ standing: "refused", refusal: "peer_assumption_members", stuckOn: null });
        broken.on = false;
        expectDone(await overHttpOf(w, d!, credential));
      } finally { setReceivedDerivation(real); }
      expect((await list())[0]).toMatchObject({ standing: "synced", stuckOn: null });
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
      const pages = await stepsOf(d!.peer).read(have, []);
      expect(await codeOf(direct(d!, (t) => hub.push({ ...t, pages })))).toBe("peer_assumption_not_joined");
      // what the device reads of such a refusal (hubCall.ts unknownWordsOf): the unknown words of a body refused for them alone, nothing for any other refusal
      const answerTo = (body: unknown) => onNode(w.centre.node, async () => {
        const res = await app.request("/api/peer/have", { method: "POST", headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: JSON.stringify(body) });
        return unknownWordsOf(res.status, await res.json());
      });
      expect(await answerTo({ turn: null, next: newCode(), extra: 1 })).toEqual(["extra"]);
      expect(await answerTo({ turn: null, extra: 1 })).toEqual([]);
      expect(await answerTo({ turn: null, next: "x".repeat(65) })).toEqual([]);
      for (const bad of [{ turn: null }, { turn: null, next: "x".repeat(65) }, { turn: null, next: newCode(), extra: 1 }]) {
        expect(await codeOf(hub.have(bad as never))).toBe("bad_request");
      }
      expect(await codeOf(hub.push({ turn: null, next: newCode(), pages: [null] } as never))).toBe("bad_request");
      expect(await stateOf(w.centre)).toBe(c0);
    }, SLOW);
  });
});
