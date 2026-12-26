// A label carried LATER than a device joined, realigned once (own-node transport N3: proposal §2.11 last part, row 5 of §6; services/labelRealign.ts). Two databases
// in one process, a centre and a device that joined from its snapshot BEFORE the label was carried, and the exchange service driven through its transport interface
// (services/peerExchange.ts), as peerExchange.integration.test.ts does. The label is the test-only one (spine/lateTestLabel.ts), switched on for this file before
// anything loads. After the join each node takes the label up on its own, the way a later version's migration does: the rows it had then get genesis stamps.
// Then one exchange: the centre reads the label whole for the device, the device pushes it whole back, and
//   - a row both had alike is one row, no conflict;
//   - a row one side changed after it took the label up shows that change, no conflict;
//   - a row whose two copies differed already (two genesis values) is a conflict on both, the same on both;
//   - a row both changed differently after the take-up is a conflict, as any two writes that had not seen each other;
//   - a row only one side had is made on the other, and listed there (sync_labels);
//   - the device is not refused for the new label (A3) and nothing else is sent whole; after it the label is an ordinary one (A3 asks it, nothing is sent whole).
// Before the fix of the merge core (stampedMerge/rows.ts valuesOf), the conflict of two genesis values was the incoming one, silently.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.ONDEN_TEST_LATE_LABEL = "two-node-realign-test"; });

import { getWorkspaceId, q, withTransaction } from "../db.js";
import { answerChunks, answerHave, answerPull, exchangeWithHub, peerCentre, takeGivenChunks, takePush, thisDevice, type Centre, type ExchangeOutcome, type HubRecord, type HubRecords, type HubTransport } from "../services/peerExchange.js";
import { deviceThrough } from "../services/peerSteps.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { confirmPairing, pairingCode, requestPairing } from "../services/peerAdmission.js";
import { ticketWithoutEvidence } from "./helpers/freshProofTicket.js";
import { sha256Hex } from "../utils.js";
import { admitSyncNode } from "../spine/stampedImport.js";
import { bundleOf } from "../spine/stampedBundle.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { localNodeId, stampTransaction } from "../spine/stamps.js";
import { CARRIED_LABELS } from "../spine/stampedMerge/index.js";
import { LATE_TEST_LABEL, lateTestLabelOn, takeUpLateTestLabel } from "../spine/lateTestLabel.js";
import type { ChangeBundlePage } from "../spine/snapshotSql.js";
import { joinPieces } from "../spine/bundlePieces.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { expectSame, peerOf, peerStateOf, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { endedByTheTest } from "./helpers/stampedEnding.js";

type ExchangePeer = Parameters<typeof answerHave>[0];
type DeviceRecord = NonNullable<Awaited<ReturnType<Centre["records"]["read"]>>>;

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0).reverse()) await n.close().catch(() => undefined); });
let switchWas: string | undefined;
beforeEach(() => { switchWas = process.env.ONDEN_PEER_TRANSPORT; process.env.ONDEN_PEER_TRANSPORT = "1"; });
afterEach(() => { if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas; });

const wire = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? String(e));

/** A centre, and one device that joined from its snapshot while this version's test label was not carried yet: its record says the snapshot carried every label
 *  but that one (what migration 299's served_labels holds for a device that joined before an upgrade added a label), and it holds nothing of the label from the
 *  centre (its sync_origins row names no such label). */
async function world() {
  const nc = await openNode("centre"); open.push(nc);
  const made = await onNode(nc, async () => {
    const ws = await getWorkspaceId();
    const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) SELECT id, $2, 'edit' FROM spaces WHERE workspace_id = $1 AND kind = 'shared' AND deleted_at IS NULL ON CONFLICT DO NOTHING`, [ws, owner.id]);
    const space = await makeSpace(ws, `Mine ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
    return { ws, owner, spaceA: space };
  });
  const centre = peerOf("C", nc, made);
  // the table is there and empty when the device joins (the snapshot reads every table a bundle carries): the label is not taken up, no row is stamped
  await onNode(nc, () => withTransaction(() => q(`CREATE TABLE IF NOT EXISTS ${LATE_TEST_LABEL} (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name text NOT NULL, n int NOT NULL DEFAULT 0)`)));
  await onNode(nc, () => centre.call("POST", "/api/nodes", { id: randomUUID(), title: "Centre one", markdown: "# one", space_id: made.spaceA }));
  const centreId = await onNode(nc, () => localNodeId());
  const cap = await capture(nc, made);
  const nd = await openNode("d1"); open.push(nd);
  await onNode(nd, () => withTransaction(() => q(`CREATE TABLE IF NOT EXISTS ${LATE_TEST_LABEL} (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name text NOT NULL, n int NOT NULL DEFAULT 0)`)));
  await fillFrom(nd, made, cap);
  const device = peerOf("D", nd, made);
  const deviceId = await onNode(nd, () => localNodeId());
  await onNode(nc, () => admitSyncNode(made.ws, deviceId));
  // what the device holds of the centre: every label but the one carried later (a join before the upgrade wrote no number for it)
  await onNode(nd, () => q(`UPDATE sync_origins SET have = have - $3 WHERE workspace_id = $1 AND origin = $2`, [made.ws, centreId, LATE_TEST_LABEL]));
  const rows = new Map<string, DeviceRecord>([[deviceId, {
    peerNode: deviceId, ownNodeAtPairing: centreId, scope: "all", joinedCut: cap.summary.cut, joinedLabels: CARRIED_LABELS.filter((l) => l !== LATE_TEST_LABEL),
    revoked: false, turn: null, cloneSuspected: false,
  }]]);
  const records: Centre["records"] = {
    read: async (peer) => (rows.has(peer.peerNode) ? { ...rows.get(peer.peerNode)! } : null),
    change: async (peer, fn) => { const { next, result } = fn({ ...rows.get(peer.peerNode)! }); rows.set(peer.peerNode, next); return result; },
    note: async () => {},
    noteDuty: async () => {},
    keepStuck: async () => {},
    realigned: async (peer, labels) => { const rec = rows.get(peer.peerNode)!; rows.set(peer.peerNode, { ...rec, joinedLabels: [...new Set([...rec.joinedLabels, ...labels])] }); },
  };
  const deps: Centre = { records, assertTablesCarried: async () => {} };
  const ctx: ExchangePeer = { workspaceId: made.ws, peerNode: deviceId };
  const box = { record: { hubNode: centreId, ownNodeAtPairing: deviceId, turn: null, offered: null } as HubRecord };
  const hubRecords: HubRecords = {
    read: async () => ({ ...box.record }),
    keepOffer: async (_ws, code) => { box.record = { ...box.record, offered: code }; },
    keepTurn: async (_ws, code) => { box.record = { ...box.record, turn: code, offered: null }; },
    note: async () => {},
    keepCentreExchange: async (_ws, version) => { box.record = { ...box.record, centreExchange: version }; },
    keepStuck: async () => {},
  };
  /** what went over the wire in the last exchange: the pulled and pushed pages */
  const seen: { pulled: ChangeBundlePage[]; pushed: ChangeBundlePage[] } = { pulled: [], pushed: [] };
  const hub: HubTransport = {
    node: async () => null,
    have: (ask) => onNode(nc, () => answerHave(ctx, deps, wire(ask))).then(wire),
    pull: (ask) => onNode(nc, () => answerPull(ctx, deps, wire(ask))).then(wire).then((pages) => { seen.pulled = joinPieces(pages); return pages; }),
    push: (ask) => { seen.pushed = joinPieces(wire(ask.pages)); return onNode(nc, () => takePush(ctx, deps, wire(ask))).then(wire); },
    chunks: (ask) => onNode(nc, () => answerChunks(ctx, deps, wire(ask))).then(wire),
    giveChunks: (ask) => onNode(nc, () => takeGivenChunks(ctx, deps, wire(ask))).then(wire),
  };
  // the device's steps as the schedule and the browser's 「現在同步」 run them: each one through a runner (services/peerSteps.ts)
  const here = deviceThrough(made.ws, (step) => onNode(nd, step));
  const exchange = (): Promise<ExchangeOutcome> => exchangeWithHub(made.ws, { hub, records: hubRecords, here });
  return { centre, device, centreId, deviceId, rows, deps, ctx, seen, exchange, box, ws: made.ws, link: { hub, records: hubRecords, here } };
}

/** Each node takes the label up on its own (what the later version's migration does on each): `rows` are what it had before, given genesis stamps. */
const takeUp = (p: Peer, rows: { id: string; name: string; n?: number }[]) => onNode(p.node, () => withTransaction(() => withEventTransaction(p.ws, async () => {
  await stampTransaction(p.ws, p.owner.id, { system: false, notAPerson: false });
  await takeUpLateTestLabel(p.ws, rows);
})));
const lateRows = (p: Peer) => onNode(p.node, async () => (await q<{ id: string; name: string }>(`SELECT id::text, name FROM ${LATE_TEST_LABEL} ORDER BY id`)).rows);
/** The values each node keeps of a row's `name`: the shown one first, then the other heads (genesis heads by their content, so the list is the same on both). */
const namesOf = (p: Peer, id: string) => onNode(p.node, async () => {
  const shown = (await q<{ name: string }>(`SELECT name FROM ${LATE_TEST_LABEL} WHERE id = $1`, [id])).rows[0]?.name ?? null;
  const heads = (await q<{ value: string | null }>(`SELECT value FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = 'name' ORDER BY value`, [p.ws, LATE_TEST_LABEL, id])).rows.map((r) => r.value);
  return { shown, others: heads };
});
const edit = (p: Peer, id: string, name: string) => onNode(p.node, () => writeAsOwner(p, `UPDATE ${LATE_TEST_LABEL} SET name = $2 WHERE id = $1`, [id, name]));
/** What a node noted of the labels it took whole (sync_labels): label, the node it took it from, the rows that node had and this one did not. */
const listRealigned = (p: Peer) => onNode(p.node, async () => (await q<{ label: string; peer_node: string; extra_rows: string[] }>(
  `SELECT label, peer_node, extra_rows FROM sync_labels WHERE workspace_id = $1 ORDER BY label, peer_node`, [p.ws])).rows.map((r) => [r.label, r.peer_node, r.extra_rows]));
const itemsOf = (pages: ChangeBundlePage[], table: string) => bundleOf(pages).items.filter((i) => i.table === table);

describe.skipIf(!isTestDatabase())("a label carried after a device joined is realigned once (N3)", () => {
  it("the test label is switched on in this file", () => {
    expect(lateTestLabelOn()).toBe(true);
    expect(CARRIED_LABELS).toContain(LATE_TEST_LABEL);
  });

  it("unchanged, changed on one side, different from the start, changed differently on both, and rows only one side had: one exchange, the same on both", async () => {
    const w = await world();
    const same = randomUUID(), differed = randomUUID(), oneSide = randomUUID(), bothChanged = randomUUID(), onlyCentre = randomUUID(), onlyDevice = randomUUID();
    await takeUp(w.centre, [{ id: same, name: "貓", n: 1 }, { id: differed, name: "狗" }, { id: oneSide, name: "魚" }, { id: bothChanged, name: "花" }, { id: onlyCentre, name: "樹" }]);
    await takeUp(w.device, [{ id: same, name: "貓", n: 1 }, { id: differed, name: "犬" }, { id: oneSide, name: "魚" }, { id: bothChanged, name: "花" }, { id: onlyDevice, name: "鳥" }]);
    // after the take-up: the device changes one row, both change another differently (real writes, each over the genesis value it had)
    await edit(w.device, oneSide, "金魚");
    await edit(w.centre, bothChanged, "紅花");
    await edit(w.device, bothChanged, "白花");
    // and an ordinary write elsewhere on the centre: it reaches the device as usual, by number, not whole
    await onNode(w.centre.node, () => w.centre.call("POST", "/api/nodes", { id: randomUUID(), title: "Centre two", markdown: "# two", space_id: w.centre.space }));

    const first = await w.exchange();
    expect(first.done, first.done ? "" : `${first.step}:${first.code} ${first.detail}`).toBe(true);
    // the device was not refused for the label its snapshot did not carry (A3), and the centre read only that label whole: every row of it, and of every other table
    // only what changed (the note of "Centre two", and nothing of the notes the device holds since its join)
    expect(bundleOf(w.seen.pulled).realign).toEqual([LATE_TEST_LABEL]);
    const names = (pages: ChangeBundlePage[]) => itemsOf(pages, LATE_TEST_LABEL).map((i) => (i.kind === "row" ? i.values.name : null)).sort();
    expect(names(w.seen.pulled)).toEqual(["樹", "狗", "紅花", "貓", "魚"].sort());
    expect(itemsOf(w.seen.pulled, "content_nodes").map((i) => (i.kind === "row" ? i.values.title : null))).toEqual(["Centre two"]);
    expect(bundleOf(w.seen.pushed).realign).toEqual([LATE_TEST_LABEL]);
    // pushed after the pull was taken: every row the device holds, the one it took from the centre with them (taking it again stores nothing); the row whose two
    // genesis values differ shows the same one on both (genesis against genesis is ordered by content), with the other kept beside it
    expect(itemsOf(w.seen.pushed, LATE_TEST_LABEL)).toHaveLength(6);

    for (const p of [w.centre, w.device]) {
      expect(await lateRows(p), p.name).toEqual([same, differed, oneSide, bothChanged, onlyCentre, onlyDevice].sort().map((id) => expect.objectContaining({ id })));
      expect(await namesOf(p, same), `${p.name}: alike on both`).toEqual({ shown: "貓", others: [] });
      expect(await namesOf(p, oneSide), `${p.name}: changed on one side after the take-up`).toEqual({ shown: "金魚", others: [] });
      expect(await namesOf(p, onlyCentre), p.name).toEqual({ shown: "樹", others: [] });
      expect(await namesOf(p, onlyDevice), p.name).toEqual({ shown: "鳥", others: [] });
    }
    // different from the start: both genesis values stay, the same one shown on both (genesis against genesis is ordered by content)
    const differedC = await namesOf(w.centre, differed);
    expect(differedC.others).toHaveLength(1);
    expect([differedC.shown, ...differedC.others].sort()).toEqual(["犬", "狗"].sort());
    expect(await namesOf(w.device, differed)).toEqual(differedC);
    // changed differently on both after the take-up: a conflict of two writes, as anywhere
    const bothC = await namesOf(w.centre, bothChanged);
    expect([bothC.shown, ...bothC.others].sort()).toEqual(["白花", "紅花"].sort());
    expect(await namesOf(w.device, bothChanged)).toEqual(bothC);
    await expectSame(w.centre, w.device, "after the realign");

    // each side lists the rows the other had and it did not
    expect(await listRealigned(w.device)).toEqual([[LATE_TEST_LABEL, w.centreId, [onlyCentre]]]);
    expect(await listRealigned(w.centre)).toEqual([[LATE_TEST_LABEL, w.deviceId, [onlyDevice]]]);
    // the label is an ordinary one of the device now: A3 asks it, and the next exchange sends nothing whole and stores nothing
    expect(w.rows.get(w.deviceId)!.joinedLabels).toContain(LATE_TEST_LABEL);
    const second = await w.exchange();
    expect(second.done).toBe(true);
    expect(bundleOf(w.seen.pulled).realign).toEqual([]);
    expect(bundleOf(w.seen.pushed).realign).toEqual([]);
    expect(second.done && [second.pulled.stored, second.pushed.stored]).toEqual([0, 0]);
    expect(itemsOf(w.seen.pulled, LATE_TEST_LABEL)).toEqual([]);
    // and a write to the label after it travels as any write
    await edit(w.centre, same, "小貓");
    expect((await w.exchange()).done).toBe(true);
    expect(await namesOf(w.device, same)).toEqual({ shown: "小貓", others: [] });
    await expectSame(w.centre, w.device, "after an ordinary write to the label");
  }, 600_000);

  it("without the realign (a record that says the snapshot carried the label), rows only one side had never arrive and two different values stay different in silence", async () => {
    const w = await world();
    const differed = randomUUID(), onlyCentre = randomUUID();
    await takeUp(w.centre, [{ id: differed, name: "狗" }, { id: onlyCentre, name: "樹" }]);
    await takeUp(w.device, [{ id: differed, name: "犬" }]);
    // what the device held of the label at its join, had its snapshot carried it: the cut
    await onNode(w.device.node, () => q(`UPDATE sync_origins SET have = have || jsonb_build_object($3::text, $4::bigint) WHERE workspace_id = $1 AND origin = $2`, [w.device.ws, w.centreId, LATE_TEST_LABEL, w.rows.get(w.deviceId)!.joinedCut]));
    w.rows.set(w.deviceId, { ...w.rows.get(w.deviceId)!, joinedLabels: CARRIED_LABELS });
    const outcome = await w.exchange();
    expect(outcome.done).toBe(true);
    expect(bundleOf(w.seen.pulled).realign).toEqual([]);
    endedByTheTest(); // the negative control: its two nodes are left different on purpose
    expect((await lateRows(w.device)).map((r) => r.id)).toEqual([differed]);
    expect(await namesOf(w.device, differed)).toEqual({ shown: "犬", others: [] });
    expect(await namesOf(w.centre, differed)).toEqual({ shown: "狗", others: [] });
  }, 600_000);

  it("a device whose earlier exchange left the label's old rows out of its push sends them at the next one: the centre had not marked the label realigned", async () => {
    const w = await world();
    const onlyDevice = randomUUID();
    await takeUp(w.centre, []);
    await takeUp(w.device, [{ id: onlyDevice, name: "鳥" }]);
    // what such a device did: asked to read the label whole, it read an ordinary bundle
    const dropped = await exchangeWithHub(w.ws, { ...w.link, here: { ...w.link.here, read: (have) => w.link.here.read(have, []) } });
    expect(dropped.done).toBe(true);
    expect(await lateRows(w.centre)).toEqual([]);
    expect(w.rows.get(w.deviceId)!.joinedLabels).not.toContain(LATE_TEST_LABEL);
    const next = await w.exchange();
    expect(next.done, next.done ? "" : `${next.step}:${next.code} ${next.detail}`).toBe(true);
    expect((await lateRows(w.centre)).map((r) => r.id)).toEqual([onlyDevice]);
    expect(w.rows.get(w.deviceId)!.joinedLabels).toContain(LATE_TEST_LABEL);
  }, 600_000);

  it("a push that sends a label whole the centre did not ask for is refused, and the centre is left as it was", async () => {
    const w = await world();
    await takeUp(w.centre, [{ id: randomUUID(), name: "樹" }]);
    await takeUp(w.device, [{ id: randomUUID(), name: "鳥" }]);
    expect((await w.exchange()).done).toBe(true);
    const before = await peerStateOf(w.centre);
    // the label is realigned now: a device that pushes it whole again (out of step) is refused
    const have = (await onNode(w.centre.node, () => answerHave(w.ctx, w.deps, { turn: w.box.record.turn, next: "a".repeat(43) }))).have;
    w.box.record = { ...w.box.record, turn: "a".repeat(43) };
    const pages = await onNode(w.device.node, () => readChangeBundle(w.device.owner, w.device.ws, wire(have), { realign: [LATE_TEST_LABEL], to: null, before: null }));
    expect(await codeOf(onNode(w.centre.node, () => takePush(w.ctx, w.deps, wire({ turn: w.box.record.turn, next: "b".repeat(43), pages }))))).toBe("peer_realign_unasked");
    expect(await peerStateOf(w.centre)).toEqual(before);
  }, 600_000);

  it("a bundle that does not say which labels it carries whole, or names one a bundle does not carry, is refused at the door", async () => {
    const w = await world();
    const have = await onNode(w.device.node, () => thisDevice(w.device.ws).have());
    const pages = wire(await onNode(w.centre.node, () => readChangeBundle(w.centre.owner, w.centre.ws, have, { realign: [], to: null, before: null })));
    const without = pages.map(({ realign: _r, ...p }) => p) as unknown as ChangeBundlePage[];
    const before = await peerStateOf(w.device);
    expect(await codeOf(onNode(w.device.node, () => thisDevice(w.device.ws).take(without)))).toBe("bundle_malformed");
    expect(await codeOf(onNode(w.device.node, () => thisDevice(w.device.ws).take(pages.map((p) => ({ ...p, realign: ["no_such_table"] })))))).toBe("bundle_malformed");
    expect(await codeOf(onNode(w.device.node, () => thisDevice(w.device.ws).take(pages.map((p) => ({ ...p, realign: [LATE_TEST_LABEL, LATE_TEST_LABEL] })))))).toBe("bundle_malformed");
    expect(await peerStateOf(w.device)).toEqual(before);
  }, 600_000);
  it("a device the centre was rebuilt from (§3.6 route A) holds the labels of that moment: a label carried later is realigned with it too", async () => {
    // the device holds the workspace; the centre is filled from its snapshot, then the owner pairs the device as the one the centre was built from
    const nd = await openNode("device"); open.push(nd);
    const made = await onNode(nd, async () => {
      const ws = await getWorkspaceId();
      const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
      await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) SELECT id, $2, 'edit' FROM spaces WHERE workspace_id = $1 AND kind = 'shared' AND deleted_at IS NULL ON CONFLICT DO NOTHING`, [ws, owner.id]);
      return { ws, owner, spaceA: await makeSpace(ws, `Mine ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]) };
    });
    const device = peerOf("D", nd, made);
    const table = `CREATE TABLE IF NOT EXISTS ${LATE_TEST_LABEL} (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name text NOT NULL, n int NOT NULL DEFAULT 0)`;
    await onNode(nd, () => withTransaction(() => q(table)));
    const cap = await capture(nd, made);
    const nc = await openNode("centre"); open.push(nc);
    await onNode(nc, () => withTransaction(() => q(table)));
    await fillFrom(nc, made, cap);
    const centre = peerOf("C", nc, made);
    const [deviceId, centreId] = [await onNode(nd, () => localNodeId()), await onNode(nc, () => localNodeId())];
    // the centre takes the label up before the pairing (A6 asks every carried label to be wired when a device is added: this file carries the test label from
    // the start); the device after it. The record is then put back to what a version before the label wrote, below
    const same = randomUUID(), differed = randomUUID(), onlyDevice = randomUUID();
    await takeUp(centre, [{ id: same, name: "貓" }, { id: differed, name: "狗" }]);
    const secretHash = sha256Hex(randomUUID());
    await onNode(nc, async () => {
      const { requestId } = await requestPairing({ node: deviceId, kind: "desktop", name: "辦公室的筆電", secretHash }, new Headers());
      await confirmPairing(centre.owner, requestId, pairingCode(requestId, secretHash), await ticketWithoutEvidence(centre.owner, "admit_node"));
    });
    // what a version before the label wrote for it: every label it carried then (never "none", which A3 and the realign read as every label carried now)
    const served = await onNode(nc, async () => (await q<{ served_labels: string[] | null; joined_cut: string }>(`SELECT served_labels, joined_cut::text FROM sync_peers WHERE peer_role = 'device'`)).rows[0]!);
    expect([served.joined_cut, served.served_labels]).toEqual(["0", [...CARRIED_LABELS]]);
    await onNode(nc, () => q(`UPDATE sync_peers SET served_labels = array_remove(served_labels, $1) WHERE peer_role = 'device'`, [LATE_TEST_LABEL]));
    await onNode(nd, () => admitSyncNode(made.ws, centreId));
    await takeUp(device, [{ id: same, name: "貓" }, { id: differed, name: "犬" }, { id: onlyDevice, name: "鳥" }]);
    const ctx: ExchangePeer = { workspaceId: made.ws, peerNode: deviceId };
    const deps: Centre = { records: peerCentre.records, assertTablesCarried: async () => {} };
    const box = { record: { hubNode: centreId, ownNodeAtPairing: deviceId, turn: null, offered: null } as HubRecord };
    const hubRecords: HubRecords = {
      read: async () => ({ ...box.record }), keepOffer: async (_ws, code) => { box.record = { ...box.record, offered: code }; },
      keepTurn: async (_ws, code) => { box.record = { ...box.record, turn: code, offered: null }; }, note: async () => {},
      keepCentreExchange: async (_ws, version) => { box.record = { ...box.record, centreExchange: version }; }, keepStuck: async () => {},
    };
    const hub: HubTransport = {
      node: async () => null,
      have: (ask) => onNode(nc, () => answerHave(ctx, deps, wire(ask))).then(wire),
      pull: (ask) => onNode(nc, () => answerPull(ctx, deps, wire(ask))).then(wire),
      push: (ask) => onNode(nc, () => takePush(ctx, deps, wire(ask))).then(wire),
      chunks: (ask) => onNode(nc, () => answerChunks(ctx, deps, wire(ask))).then(wire),
      giveChunks: (ask) => onNode(nc, () => takeGivenChunks(ctx, deps, wire(ask))).then(wire),
    };
    const here = deviceThrough(made.ws, (step) => onNode(nd, step));
    const outcome = await exchangeWithHub(made.ws, { hub, records: hubRecords, here });
    expect(outcome.done, outcome.done ? "" : `${outcome.step}:${outcome.code} ${outcome.detail}`).toBe(true);
    for (const p of [centre, device]) expect((await lateRows(p)).map((r) => r.id), p.name).toEqual([same, differed, onlyDevice].sort());
    const d = await namesOf(centre, differed);
    expect([d.shown, ...d.others].sort()).toEqual(["犬", "狗"].sort());
    expect(await namesOf(device, differed)).toEqual(d);
    expect(await listRealigned(centre)).toEqual([[LATE_TEST_LABEL, deviceId, [onlyDevice]]]);
    expect((await onNode(nc, async () => (await q<{ served_labels: string[] }>(`SELECT served_labels FROM sync_peers WHERE peer_role = 'device'`)).rows[0]!.served_labels))).toContain(LATE_TEST_LABEL);
    await expectSame(centre, device, "after the realign of a rebuilt pairing");
  }, 600_000);
});
