// One exchange between a device and the centre of the owner's own devices (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.2, batch 9): the device asks what the
// centre holds (have), pulls what it lacks and takes it, then pushes what the centre lacks, which the centre takes. Reading is always readChangeBundle and taking is always
// receiveChangeBundle (the inbox, in bounded segments: spine/stampedImport.ts, §2.10), on both ends: this file adds who may ask, what must hold before anything is read or taken (§4.1 A1–A6, the sender, the clock, the turn code against
// copies), and the order. Nothing here runs while ONDEN_PEER_TRANSPORT is explicitly switched off (peerTransportOn, services/peerTransportSwitch.ts: on by default).
//
// The two ends talk through `HubTransport`, one function per step, so an exchange also runs without HTTP (the tests). On the centre, routes/peer.ts calls `answerHave`,
// `answerPull` and `takePush` with the `PeerCtx` that app.ts resolved from the device's credential (services/peerAdmission.ts) and `peerCentre`, whose device records
// are the centre's `sync_peers` rows. On the device, services/peerJoin.ts exchangeNow (the desktop's 「現在同步」, POST /api/peer/hub/exchange) calls
// `exchangeWithHub` with an HTTPS `HubTransport` (services/hubCall.ts) and `HubRecords` on its `hub` row. The turn-code rule is services/peerTurn.ts.
//
//   // on the device (the manual 「現在同步」; batch 10 adds the schedule, through the same call):
//   const outcome = await exchangeWithHub(workspaceId, { hub: httpsToTheCentre, records: hubRecordsOfThisDevice });
//   if (!outcome.done) showRefusal(outcome.code);
//   // on the centre (routes/peer.ts; POST each, as each one writes the turn code):
//   POST /api/peer/have  → answerHave(peer, peerCentre, { turn, next })
//   POST /api/peer/pull  → answerPull(peer, peerCentre, { have, turn, next })
//   POST /api/peer/push  → takePush(peer, peerCentre, { pages, turn, next })
import { isUuid } from "@onden/markdown";
import { sql } from "kysely";
import { MAX_REQUEST_BYTES } from "@onden/markdown";
import { log } from "../logger.js";
import { withReadSnapshot } from "../db.js";
import { db } from "../dbKysely.js";
import { CodedStatusError } from "../statusError.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { keepPushPages, pushRequests, wholePush } from "../spine/pushRequests.js";
import { bundleOf, haveAt, normalizeHave, readHave, type Have } from "../spine/stampedBundle.js";
import { receiveChangeBundle, dropUnfinishedPush } from "../spine/stampedImport.js";
import { cutIntoPieces, headerOf, type WirePage } from "../spine/bundlePieces.js";
import { CARRIED_LABELS, UNIT_SOURCES } from "../spine/stampedMerge/index.js";
import { rowsOutsideScope, type ChangeBundle, type ChangeBundlePage } from "../spine/snapshotSql.js";
import { localNodeId } from "../spine/stamps.js";
import { SYNC_DATA_SHAPE_VERSION } from "../spine/syncDataShape.js";
import type { ActorCtx, PeerCtx } from "../types.js";
import { assertIdRenewed, assertJoinable, assertOnlyPerson, peerTransportOn } from "./peerAdmission.js";
import { freshTurn, isTurnCode, judgeTurn } from "./peerTurn.js";
import { bundleScopeFor } from "./readPolicy.js";
import { ownerOf } from "./receivedDerivation.js";
import { goOnInBackground, inboxRunnerRunning } from "./inboxGoOn.js";
import { historyChunksWanted, readChangeBundle, readHistoryChunks, takeHistoryChunks } from "./stampedBundle.js";
import { keepStuck, stuckNotesOf, type StuckNote } from "./stuckBundle.js";
import { wantedChunks, type HistoryItem } from "../spine/historyLayer.js";
import { labelsToRealign, takeRealigning } from "./labelRealign.js";

class PeerRefused extends CodedStatusError {}
/** A refusal of a step of the exchange, with the code a device and a screen branch on (§2.5). Nothing was read for the asker or written when one is thrown.
 *    throw peerRefused("peer_assumption_members", "another person is in this workspace", 409); */
const peerRefused = (code: string, message: string, status: 403 | 404 | 409 | 413 | 422 = 409) => new PeerRefused(status, code, message);

/** How far apart the device's clock and the centre's may be before the device neither pulls nor pushes (§2.5): a receiver refuses stamps more than 10 minutes ahead of its own
 *  clock (spine/stamps.ts), so at 5 minutes apart the device stops before either end refuses the other's writes. */
const PEER_CLOCK_APART_MS = 5 * 60 * 1000;

/** The version of the exchange's own words (the steps' bodies, not the bundle's data shape, spine/syncDataShape.ts), which the centre says in every `have` answer
 *  (`exchange`) and a device keeps (HubRecord.centreExchange, migration 283). A centre refuses a request body with a word it does not know (routes/peer.ts
 *  `.strict()`), so a device sends an optional word only to a centre whose version reads it; a centre that says no version is 1.
 *    1  turn codes, `have` / `layer` (batch 9)
 *    2  the `have` step may say `duty` (services/dutyNode.ts)
 *    3  a unit past a page's limit may travel in pieces (spine/bundlePieces.ts): in a push, and in a pull whose ask says `pieces`. Neither end sends pieces to one that
 *       does not say this, so to an older peer the unit goes whole and is refused there (`bundle_too_large`), never dropped
 *    4  a push larger than a request may carry goes in several requests (spine/pushRequests.ts), each but the last saying `more`; to an older centre it is not sent
 *  BUMP IT, and add a line here, when a step's body gains a word: the device then sends it from the exchange after the one that learned the centre reads it.
 *  The order of a deploy (docs/agents/deploy.md): the server first, then the devices; a device updated first only leaves the new word out until then. */
const PEER_EXCHANGE_VERSION = 4;
/** The version from which the `have` step reads `duty`. */
const DUTY_SINCE = 2;
/** The version from which a unit may travel in pieces. */
const PIECES_SINCE = 3;
/** The version from which a push may come in several requests. */
const SEVERAL_SINCE = 4;
/** The version a centre said, or 1 when it said none (or something that is no version). */
const exchangeVersionOf = (said: unknown): number => (Number.isInteger(said) && (said as number) >= 1 ? (said as number) : 1);


// ── What the two ends keep (batch 8's `sync_peers`) ─────────────────────────────────────────────────────────────────

/** Who is asking the centre: the part of the device's `PeerCtx` (types.ts, resolved from its credential by app.ts) that the exchange reads. Never an ActorCtx: a
 *  device is not a person (§2.7 point 4). */
type ExchangePeer = Pick<PeerCtx, "workspaceId" | "peerNode">;

/**
 * What the centre keeps of one device, as far as the exchange reads and writes it (batch 8's `sync_peers` row on the centre).
 *   ownNodeAtPairing  the centre's own node id when it paired the device; another id now = the centre was restored since (A5)
 *   scope             "all" in the first stage (A1)
 *   joinedCut         the cut of the snapshot the device joined from; null until it joined (A3, A4)
 *   joinedLabels      the labels that snapshot carried: the device holds each of them from the centre at least as far as the cut (A3); a label carried later starts
 *                     at 0 and is not asked (`sync_peers.served_labels`, migration 299; recordOf says what a row from before it gives)
 *   turn              the SHA-256 of the device's current turn code (§3.7); null before its first exchange
 *   cloneSuspected    the device brought a code that was not its current one: two copies of it, or one rolled back (`clone_suspected_at`). Every step is
 *                     refused until the owner chose (batch 10)
 */
type DeviceRecord = {
  peerNode: string; ownNodeAtPairing: string; scope: string; joinedCut: number | null; joinedLabels: readonly string[]; revoked: boolean;
  turn: string | null; cloneSuspected: boolean;
};

/**
 * The centre's store of device records.
 *   read    the record as the ambient transaction or read snapshot sees it (through q()): inside the transaction that accepts a push it is the record as of the
 *           workspace's event lock. Removing a device and the owner's choice of a copy (batch 10) take that same lock (withEventTransaction on the workspace), so a
 *           removal and an acceptance never overlap: a push is accepted before the removal commits (and then taken whole), or refused after it.
 *   change  runs `fn` on the record as it is and keeps `next`, atomically (one row lock, `SELECT … FOR UPDATE`: two requests of one device never both read the old turn)
 *   note    keeps the last outcome of a step for the device list (last success, last refusal code); best effort, a failure to note never changes the step's outcome
 *   noteDuty  keeps whether the device holds the jobs with outside effects, as its `have` step said (services/dutyNode.ts)
 *   keepStuck keeps which notes the device's last bundle got stuck on (services/stuckBundle.ts; null: its last push was taken), after the take rolled back
 *    const verdict = await records.change(peer, (rec) => ({ next: { ...rec, turn: sha256Hex(next) }, result: true }));
 */
type DeviceRecords = {
  read(peer: ExchangePeer): Promise<DeviceRecord | null>;
  change<T>(peer: ExchangePeer, fn: (rec: DeviceRecord) => { next: DeviceRecord; result: T }): Promise<T>;
  note(peer: ExchangePeer, outcome: { step: HubStep; code: string | null }): Promise<void>;
  noteDuty(peer: ExchangePeer, held: boolean): Promise<void>;
  keepStuck(peer: ExchangePeer, notes: StuckNote[] | null): Promise<void>;
  /** `labels` were realigned with the device (its whole copy of each was taken here, services/labelRealign.ts): they join its joinedLabels, so A3 asks them and
   *  no later pull reads them whole. Under the workspace's event lock, like every other write of the record. */
  realigned(peer: ExchangePeer, labels: readonly string[]): Promise<void>;
};

/** What the centre needs besides its records. `assertTablesCarried`: A6, every table a snapshot carries is carried by bundles or declared derived (batch 5's check, put in
 *  the product by batch 8); it throws `peer_assumption_tables`. `pageBytes`: the size of a page of a pulled bundle (default: readBundlePages'). */
export type Centre = { records: DeviceRecords; assertTablesCarried: () => Promise<void>; pageBytes?: number };

type DeviceRow = { peer_node: string; own_node_at_pairing: string; scope: string; joined_cut: string | null; served_labels: string[] | null; revoked_at: Date | null; turn: string | null; clone_suspected_at: Date | null };
const DEVICE_COLUMNS = ["peer_node", "own_node_at_pairing", "scope", "joined_cut", "served_labels", "revoked_at", "turn", "clone_suspected_at"] as const;
const deviceRow = (peer: ExchangePeer) => db.selectFrom("sync_peers").select(DEVICE_COLUMNS)
  .where("workspace_id", "=", peer.workspaceId).where("peer_role", "=", "device").where("peer_node", "=", peer.peerNode);
/** `joinedLabels` is the labels of the snapshot the device joined from (`served_labels`: a device joins at `served_cut` only, services/peerAdmission.ts recordJoined,
 *  and the two are written together; a device the centre was rebuilt from, §3.6 route A, gets the labels the centre carried when it was added). A row without them (served before migration 299, or added that way before migration 302) gives the
 *  labels this centre carries now: a label an upgrade added since then asks the device to hold it as far as the cut, which it cannot, and the pull is refused
 *  `peer_assumption_full_resend` (the device joins again). That errs on the side of refusing; it never lets a device through that lacks what its join gave it. */
// a label this centre no longer carries (a later version dropped or renamed it) is in no device's `have`: it is not asked
const recordOf = (row: DeviceRow): DeviceRecord => ({
  peerNode: row.peer_node, ownNodeAtPairing: row.own_node_at_pairing, scope: row.scope, joinedCut: row.joined_cut === null ? null : Number(row.joined_cut),
  joinedLabels: (row.served_labels ?? CARRIED_LABELS).filter((l) => CARRIED_LABELS.includes(l)), revoked: row.revoked_at !== null, turn: row.turn, cloneSuspected: row.clone_suspected_at !== null,
});

/**
 * DeviceRecords on the centre's `sync_peers` row of the device (peer_role 'device'; migration 233). Every read goes through the typed `db`, so it is the ambient
 * transaction's or read snapshot's. `change` locks the row (FOR UPDATE) and writes only what the turn code changes: `turn` and, the first time a copy is seen,
 * `clone_suspected_at`. `note` writes the last attempt, success or refusal code (columns batch 10's device list reads). Both write under the workspace's event
 * lock (withEventTransaction), like every other `sync_peers` write (services/peerAdmission.ts): a removal of the device takes that lock too, so it never lands
 * between the read of the record and its write. No event is written: the row is node-local (src/spine/syncClasses.json).
 */
const syncPeerRecords: DeviceRecords = {
  read: async (peer) => {
    const row = await deviceRow(peer).executeTakeFirst();
    return row ? recordOf(row) : null;
  },
  change: (peer, fn) => withEventTransaction(peer.workspaceId, async () => {
    const row = await deviceRow(peer).forUpdate().executeTakeFirst();
    if (!row) throw peerRefused("peer_unknown", "this device is not one of the owner's devices", 403);
    const { next, result } = fn(recordOf(row));
    await db.updateTable("sync_peers")
      .set({ turn: next.turn, clone_suspected_at: next.cloneSuspected ? (row.clone_suspected_at ?? new Date()) : null })
      .where("workspace_id", "=", peer.workspaceId).where("peer_role", "=", "device").where("peer_node", "=", peer.peerNode).execute();
    return result;
  }),
  note: (peer, { code }) => withEventTransaction(peer.workspaceId, async () => {
    const now = new Date();
    // a device added as joined (the one this centre was built from, §3.6 route A) takes no snapshot, so its first exchange is its credential's first use
    const firstUse = { credential_used_at: sql<Date>`COALESCE(credential_used_at, now())` };
    await db.updateTable("sync_peers")
      .set(code === null ? { last_attempt_at: now, last_success_at: now, ...firstUse } : { last_attempt_at: now, last_refusal_code: code, last_refusal_at: now, ...firstUse })
      .where("workspace_id", "=", peer.workspaceId).where("peer_role", "=", "device").where("peer_node", "=", peer.peerNode).execute();
  }),
  noteDuty: (peer, held) => withEventTransaction(peer.workspaceId, async () => {
    // only a change is written: a device says its word at every `have`
    await db.updateTable("sync_peers").set({ duty_taken_at: held ? sql<Date>`now()` : null })
      .where("workspace_id", "=", peer.workspaceId).where("peer_role", "=", "device").where("peer_node", "=", peer.peerNode)
      .where("duty_taken_at", held ? "is" : "is not", null).execute();
  }),
  keepStuck: (peer, notes) => keepStuck(peer.workspaceId, { device: peer.peerNode }, notes),
  realigned: (peer, labels) => withEventTransaction(peer.workspaceId, async () => {
    // a row without served_labels gives every label the centre carries (recordOf): nothing to add, and none was realigned
    await db.updateTable("sync_peers").set({ served_labels: sql<string[]>`ARRAY(SELECT DISTINCT l FROM unnest(served_labels || ${[...labels]}::text[]) AS l ORDER BY l)` })
      .where("workspace_id", "=", peer.workspaceId).where("peer_role", "=", "device").where("peer_node", "=", peer.peerNode).where("served_labels", "is not", null).execute();
  }),
};

/** The centre as the routes run it: the device records on `sync_peers`, and A6 as a join asks it (services/peerAdmission.ts assertJoinable).
 *    return c.json(await answerHave(requirePeer(c.get("peer"), c.get("actor")), peerCentre, body)); */
export const peerCentre: Centre = { records: syncPeerRecords, assertTablesCarried: assertJoinable };

/** What a device keeps of its centre (batch 8's `sync_peers` row on the device). `hubNode`: the centre's node id at pairing (A5); `ownNodeAtPairing`: the device's own;
 *  `turn`: its current turn code, as it is (null before its first exchange); `offered`: the next code, offered in a request whose answer has not arrived (batch 8's
 *  `turn_pending` column on the device's row), null when none is; `duty`: the owner moved the jobs with outside effects to this device (services/dutyNode.ts),
 *  which the `have` step tells the centre; `centreExchange`: the exchange version the centre said in its last `have` answer (null: none yet, PEER_EXCHANGE_VERSION). */
export type HubRecord = { hubNode: string; ownNodeAtPairing: string; turn: string | null; offered: string | null; duty: boolean; centreExchange: number | null };

/** The device's store of its centre record. Both writes are durable before they return: a code the centre may have taken is never lost by the device (the clone check
 *  relies on it, §3.7). `keepOffer`: the next code, before the request that offers it is sent. `keepTurn`: a request was answered, its offered code is now the turn
 *  (`turn` := code, `offered` := null). `note` keeps the outcome of the last exchange (for the schedule and screens of batch 10).
 *    await records.keepOffer(workspaceId, next); const answer = await hub.have({ turn, next }); await records.keepTurn(workspaceId, next); */
export type HubRecords = {
  read(workspaceId: string): Promise<HubRecord | null>;
  keepOffer(workspaceId: string, code: string): Promise<void>;
  keepTurn(workspaceId: string, code: string): Promise<void>;
  note(workspaceId: string, outcome: ExchangeOutcome): Promise<void>;
  /** The exchange version the centre said in a `have` answer, kept when it differs from the record's. */
  keepCentreExchange(workspaceId: string, version: number | null): Promise<void>;
  /** Which notes the centre's last bundle got stuck on here (services/stuckBundle.ts; null: it was taken), after the take rolled back. */
  keepStuck(workspaceId: string, notes: StuckNote[] | null): Promise<void>;
};

// ── The steps on the wire ───────────────────────────────────────────────────────────────────────────────────────────

/** The turn codes every request carries (§3.7): `turn`, the device's current code (null before its first exchange), and `next`, the code that becomes its turn. */
type TurnAsk = { turn: string | null; next: string };
/** The `have` step also says whether the device holds the jobs with outside effects (services/dutyNode.ts); a device that does not say leaves the centre's record. */
type HaveAsk = TurnAsk & { duty?: boolean };
/** The centre's answer to `have`: its node id, what it holds, its data shape, its clock (ms) and the version of the exchange's words it reads
 *  (PEER_EXCHANGE_VERSION; absent from a centre older than the number). */
export type HubHave = { node: string; have: Have; dataShape: number; wall: number; exchange?: number };
/** `layer`: which layer of the exchange (§2.9); only "changes" (the change bundle) is done, anything else is `peer_layer_not_done`. */
/** `pieces`: the device joins units cut into pieces. */
type PullAsk = TurnAsk & { have: Have; layer?: string; pieces?: boolean };
/** `more`: further requests of this push follow. */
type PushAsk = TurnAsk & { pages: WirePage[]; layer?: string; more?: boolean };
/** What taking a bundle did, as one end tells the other: how many units it wrote and how far it now holds each origin it holds further than before. `want` (the
 *  centre's answer to a push): the chunks of drawing versions it still lacks after taking it (history-replication §3.4: a bundle carries a drawing's manifest, its
 *  chunks come by hash), which the device gives next (`giveChunks`). */
export type Taken = { stored: number; advanced: Record<string, Record<string, number>>; want?: ChunkRef[] };
/** A chunk of a drawing's earlier value, by its note and its hash (spine/historyLayer.ts wantedChunks). */
type ChunkRef = { noteId: string; hash: string };
/** `want`: the chunks the device lacks (its own wantedChunks), at most MAX_CHUNKS_ASKED; the centre answers those it holds, up to a fetch's bytes. */
type ChunksAsk = TurnAsk & { want: ChunkRef[] };
/** `items`: chunks the centre asked for (Taken.want, ChunksGiven.want), up to a fetch's bytes. */
type GiveAsk = TurnAsk & { items: HistoryItem[] };
/** What giving chunks did on the centre: chunks stored, versions they completed, versions found broken (spine/historyLayer.ts writeChunks), and what it still lacks. */
export type ChunksGiven = { stored: number; promoted: number; broken: number; want: ChunkRef[] };
/** The most chunks one request asks for (a list of a note id and a hash each); the rest in the next round. */
const MAX_CHUNKS_ASKED = 2_000;
/** The most rounds of chunks one exchange runs in each direction; what is left comes in the next exchange (the versions wait meanwhile, holding the number back). */
const MAX_CHUNK_ROUNDS = 32;

/** The device's way to its centre, one function per step (services/peerJoin.ts: HTTPS to the centre it paired with; tests: the functions below, on the centre's database). A refusal
 *  arrives as a thrown error with a `code` (the centre's code as it sent it; a connection that failed: `peer_unreachable`) and, for a body the centre refused for
 *  words it does not know, `unknownWords` (hubCall.ts unknownWordsOf); anything else is a fault of the caller and is thrown on.
 *    const answer = await hub.have({ turn: record.turn, next }); */
export type HubTransport = {
  have(ask: HaveAsk): Promise<HubHave>;
  pull(ask: PullAsk): Promise<WirePage[]>;
  push(ask: PushAsk): Promise<Taken>;
  /** POST /api/peer/chunks: the chunks of `want` the centre holds (after a pull, for the drawing versions that wait on the device) */
  chunks(ask: ChunksAsk): Promise<HistoryItem[]>;
  /** POST /api/peer/chunks/give: chunks the centre asked for (after a push), taken there; answers what it still lacks */
  giveChunks(ask: GiveAsk): Promise<ChunksGiven>;
  /** The centre's node id now, asked without the credential (GET /api/peer/node); null when it has none or did not answer. Asked only after the centre no
   *  longer knew the credential (`CREDENTIAL_REFUSED`), to tell "removed" from "restored from a backup older than the pairing". */
  node(): Promise<string | null>;
};

/** The centre's answers when it does not know or no longer accepts this device's credential. The same answers come from a centre restored from a backup
 *  made before the device paired (its sync_peers row is not in the backup), so the device asks the centre's node id once more before it believes it was
 *  removed (§3.6; a restored centre has another node id, scripts/restore.sh). */
const CREDENTIAL_REFUSED = new Set(["unauthorized", "peer_unknown", "peer_revoked"]);

/** The device's own steps, on its own database (`thisDevice`); a test runs them on a database of its choice. */
type DeviceSteps = {
  nodeId(): Promise<string>;
  /** Refuses (`peer_device_id_kept`) while this device's id is one a restore kept (assertIdRenewed). */
  refuseIfIdKept(): Promise<void>;
  have(): Promise<Have>;
  /** `realign`: the labels to read whole (those the centre's pull realigned: services/labelRealign.ts). */
  read(have: Have, realign: readonly string[]): Promise<ChangeBundlePage[]>;
  /** Takes the pages of the centre's bundle (a refusal, including `peer_busy` while this device's inbox holds a bundle, leaves nothing taken). */
  take(pages: WirePage[]): Promise<Taken>;
  /** the chunks the device lacks for its waiting drawing versions; the chunks of `want` it holds (bounded); take chunks it was given */
  chunksWanted(): Promise<ChunkRef[]>;
  readChunks(want: readonly ChunkRef[]): Promise<HistoryItem[]>;
  takeChunks(items: readonly HistoryItem[]): Promise<{ stored: number; promoted: number }>;
  now(): number;
};

type HubStep = "have" | "pull" | "push" | "chunks" | "give";
type ExchangeStep = "check" | HubStep | "take";
/** How an exchange ended. Not done: the step it stopped at and the refusal's code; for the clock, both clocks (the screen shows the centre's time, §5.1); `detail`, for
 *  the log only, never shown (§2.5). Nothing after that step happened (a pull that was taken stays taken: the push is what did not happen). */
export type ExchangeOutcome =
  /** `centreHolds`: how far the centre now holds this device's own writes, per label (what it held at the `have` step, and how far taking the push moved it): what
   *  the device keeps to count what it has not sent yet (services/peerSchedule.ts unsentOf). */
  | { done: true; pulled: Taken; pushed: Taken; centreHolds: Record<string, number> }
  | { done: false; step: ExchangeStep; code: string; detail?: string; clock?: { hubWall: number; ownWall: number } };


// ── The centre's half ───────────────────────────────────────────────────────────────────────────────────────────────

/** Refused when the device is removed, a copy of it was seen, or the centre was restored since it paired (A5). */
async function assertStanding(rec: DeviceRecord): Promise<void> {
  if (rec.revoked) throw peerRefused("peer_revoked", "this device was removed from the owner's devices", 403);
  if (rec.cloneSuspected) throw peerRefused("peer_clone_suspected", "two copies of this device were seen; the owner has to choose one");
  if (rec.ownNodeAtPairing !== (await localNodeId())) throw peerRefused("peer_hub_restored", "this server was restored from a backup after the device paired");
}

/** The device's record, refused when the switch is off, this centre kept its id at a restore (assertIdRenewed), the device is unknown, or it does not stand (assertStanding). The check before the turn code is judged: a
 *  restored centre holds an older turn, and would take its device for a copy. */
async function deviceRecordOf(peer: ExchangePeer, centre: Centre): Promise<DeviceRecord> {
  if (!peerTransportOn()) throw peerRefused("peer_transport_off", "exchanging with your own devices is not switched on", 404);
  await assertIdRenewed("peer_hub_id_kept");
  const rec = await centre.records.read(peer);
  if (!rec) throw peerRefused("peer_unknown", "this device is not one of the owner's devices", 403);
  await assertStanding(rec);
  return rec;
}

/**
 * The record again, read inside the read snapshot or the taking transaction (DeviceRecords.read), and what it must say for a pull or a push: the device stands, has
 * joined (A4) and exchanges the whole workspace (A1, scope); for a pull, it asks for no label the snapshot gave it below the cut (A3).
 */
async function assertRecordAllows(peer: ExchangePeer, centre: Centre, have: Have | null): Promise<DeviceRecord> {
  const rec = await centre.records.read(peer);
  if (!rec) throw peerRefused("peer_unknown", "this device is not one of the owner's devices", 403);
  await assertStanding(rec);
  if (rec.joinedCut === null) throw peerRefused("peer_assumption_not_joined", "the device has not finished joining");
  if (rec.scope !== "all") throw peerRefused("peer_assumption_scope", "the device exchanges the whole workspace only");
  if (have) {
    const hub = await localNodeId();
    const below = rec.joinedLabels.filter((l) => (haveAt(have, l, hub) ?? 0) < rec.joinedCut!);
    if (below.length) throw peerRefused("peer_assumption_full_resend", `the device asks for more than it can lack after joining (${below.join(", ")}): it has to join again`);
  }
  return rec;
}

/** Judge the request's turn codes under the record's lock and keep the verdict; a suspected copy is refused (the suspicion is kept before the refusal). */
async function takeTurn(peer: ExchangePeer, centre: Centre, ask: TurnAsk): Promise<void> {
  if (!isTurnCode(ask.next) || (ask.turn !== null && !isTurnCode(ask.turn))) throw peerRefused("peer_turn_malformed", "a turn code is 43 characters of base64url", 422);
  const ok = await centre.records.change(peer, (rec) => {
    const v = judgeTurn(rec, ask.turn, ask.next);
    return { next: { ...rec, ...v.next }, result: v.ok };
  });
  if (!ok) throw peerRefused("peer_clone_suspected", "the device brought a turn code that is not its current one: two copies of it, or one rolled back");
}

/** The step's outcome noted on the device's record, success or refusal; the refusal is thrown on. Noting is best effort: the step has committed (or refused) by then,
 *  and a failure to note is logged, never turned into the step's outcome. */
async function noted<T>(peer: ExchangePeer, centre: Centre, step: HubStep, run: () => Promise<T>): Promise<T> {
  const note = (code: string | null) => centre.records.note(peer, { step, code }).catch((err: unknown) => log.warn("peer", "the outcome of a step was not noted on the device's record", { err, step }));
  try {
    const result = await run();
    await note(null);
    return result;
  } catch (e) {
    const code = codeOf(e);
    if (code && code !== "peer_transport_off" && code !== "peer_unknown") await note(code);
    throw e;
  }
}

const onlyChanges = (layer: string | undefined): void => {
  if ((layer ?? "changes") !== "changes") throw peerRefused("peer_layer_not_done", "only the change bundle is exchanged for now (history and attachments are not)", 422);
};

/**
 * The attachments (routes/peer.ts /media) travel under the conditions the notes do: the device's record (the switch, standing, joined, the whole workspace: deviceRecordOf and
 * assertRecordAllows) and the workspace (A2, A1, A6: assertOwnNodeTransport), refused with the same codes. A sync asks for many files, and the scope query (A1) reads every table, so
 * the manifest, which opens a sync, asks all of it (`full`); each file asked for after it asks the record and A2 only (a person who comes in between is still seen at once).
 *   await assertMediaMayTravel(peer, peerCentre, { full: true });
 */
export async function assertMediaMayTravel(peer: ExchangePeer, centre: Centre, opts: { full: boolean }): Promise<void> {
  await deviceRecordOf(peer, centre);
  await assertRecordAllows(peer, centre, null);
  const owner = await ownerOf(peer.workspaceId);
  if (opts.full) await assertOwnNodeTransport(peer.workspaceId, owner, centre);
  else await assertOnlyPerson(peer.workspaceId, owner);
}

/**
 * What must hold of the workspace before the centre reads a bundle for a device or takes one from it (§4.1), checked INSIDE the read snapshot or the taking transaction,
 * so nothing (a new member, a note moved into a space the owner is not in) commits between the check and the read or the take. `owner` is the owner as read in that
 * snapshot or transaction.
 *   A2  peer_assumption_members  the owner is the only person (an unclaimed invitation is a person; an AI helper or a temporary session is not)
 *   A1  peer_assumption_scope    no row a reader of the whole workspace is given is left out of the owner's bundle
 *   A6  peer_assumption_tables   `centre.assertTablesCarried`
 * (A3, A4, A5 and the record's scope are read off the device's record: assertRecordAllows, deviceRecordOf.)
 *   await assertOwnNodeTransport(workspaceId, owner, centre);
 */
async function assertOwnNodeTransport(workspaceId: string, owner: ActorCtx, centre: Centre): Promise<void> {
  // A2 before A1: another person's personal space is also a row the owner does not read, and "another person" is the reason the owner can act on
  await assertOnlyPerson(workspaceId, owner);
  const left = await rowsOutsideScope([...new Set(UNIT_SOURCES.map((s) => s.table))], workspaceId, await bundleScopeFor(owner));
  if (Object.keys(left).length) throw peerRefused("peer_assumption_scope", `rows of the workspace are outside what its owner reads (${Object.entries(left).map(([t, n]) => `${t}: ${n}`).join(", ")})`);
  await centre.assertTablesCarried();
}
/**
 * GET /api/peer/have: the centre's node id, what it holds, its data shape and clock. Writes the turn code, and whether the device holds the jobs with outside
 * effects when it says (`duty`: the centre stops running them while a device it has not removed holds them, services/dutyNode.ts).
 *   const answer = await answerHave({ workspaceId, peerNode }, centre, { turn: null, next });
 */
export async function answerHave(peer: ExchangePeer, centre: Centre, ask: HaveAsk): Promise<HubHave> {
  return noted(peer, centre, "have", async () => {
    await deviceRecordOf(peer, centre);
    await takeTurn(peer, centre, ask);
    // an exchange starts with this step and a device runs one at a time: a push of its still waiting for further requests stopped, and it sends the whole again
    await dropUnfinishedPush(peer.workspaceId, peer.peerNode);
    if (ask.duty !== undefined) await centre.records.noteDuty(peer, ask.duty);
    const { node, have } = await withReadSnapshot(async () => ({ node: await localNodeId(), have: await readHave(peer.workspaceId) }));
    return { node, have, dataShape: SYNC_DATA_SHAPE_VERSION, wall: Date.now(), exchange: PEER_EXCHANGE_VERSION };
  });
}

/**
 * POST /api/peer/pull: the pages of the bundle of what the device lacks (`ask.have`), read as the workspace owner (readChangeBundle). In the same read snapshot, before
 * anything is read: the device's record (assertRecordAllows: removed, a copy seen, A3, A4, A5, scope) and the workspace (A1, A2, A6). Writes the turn code only.
 * A removal that commits after the snapshot began is not seen: the pull reads the workspace as it was before the removal.
 *   const pages = await answerPull(peer, centre, { have: await readHave(workspaceId), turn, next });
 */
export async function answerPull(peer: ExchangePeer, centre: Centre, ask: PullAsk): Promise<WirePage[]> {
  return goingOnWhenBusy(peer.workspaceId, () => noted(peer, centre, "pull", async () => {
    await deviceRecordOf(peer, centre);
    onlyChanges(ask.layer);
    const have = normalizeHave(ask.have);
    await takeTurn(peer, centre, ask);
    const owner = await ownerOf(peer.workspaceId);
    let joined: readonly string[] = CARRIED_LABELS;
    const pages = await readChangeBundle(owner, peer.workspaceId, have, {
      pageBytes: centre.pageBytes,
      to: peer.peerNode,
      before: async (actor) => { joined = (await assertRecordAllows(peer, centre, have)).joinedLabels; await assertOwnNodeTransport(peer.workspaceId, actor, centre); },
      // the labels the device's snapshot did not carry: read whole, until its push of them is taken (services/labelRealign.ts)
      realign: async () => labelsToRealign(joined),
    });
    return ask.pieces ? cutIntoPieces(pages) : pages;
  }));
}

/** A pull or a push refused `peer_busy`: this node's inbox holds a bundle, and while it does every exchange is refused. On a host that runs the inbox's runner it is
 *  gone on with now (services/inboxGoOn.ts goOnSoon; it leaves alone a bundle a request of this process is taking), so the device's next try finds the node
 *  free, not after the runner's five-minute pass. The refusal is answered as it was.
 *    return goingOnWhenBusy(workspaceId, () => noted(peer, centre, "pull", read)); */
async function goingOnWhenBusy<T>(workspaceId: string, exchangeStep: () => Promise<T>): Promise<T> {
  try {
    return await exchangeStep();
  } catch (e) {
    if (e instanceof CodedStatusError && e.code === "peer_busy" && inboxRunnerRunning()) goOnInBackground(workspaceId);
    throw e;
  }
}

/** The most bytes one push request may carry: the general request bound (@onden/markdown MAX_REQUEST_BYTES), which nginx also holds every /api/ path to
 *  (docker/nginx/nginx.conf `client_max_body_size`), so a larger push is refused here with a code (routes/peer.ts, 413 `peer_push_too_large`) and never by the
 *  proxy's own page, which a device could only read as no answer (and offer again for ever). The device measures its push before it sends it (exchangeOnce) and
 *  stops with the same code. A bundle larger than this goes in several requests (spine/pushRequests.ts) to a centre that reads them; what is still refused is a
 *  push to an older centre, or one page that alone does not fit. */
export const PEER_PUSH_MAX_BYTES = MAX_REQUEST_BYTES;

/** The refusal of a push larger than PEER_PUSH_MAX_BYTES (`bytes`: its size, when it is known), on the device before it sends one and on the centre's route.
 *    throw pushTooLarge(null) */
export const pushTooLarge = (bytes: number | null) =>
  peerRefused("peer_push_too_large", `the push is ${bytes === null ? "" : `${bytes} bytes, `}more than the ${PEER_PUSH_MAX_BYTES} bytes a request may carry`, 413);

/** A request of a push refused, whichever it is and wherever in the step: what waits of the push (spine/pushRequests.ts) is dropped with it, so it does not hold other
 *  exchanges at `peer_busy`. `peer_busy` itself is left: the device offers this again. */
async function givingUpOnRefusal<T>(peer: ExchangePeer, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (e) {
    if (e instanceof CodedStatusError && e.code !== "peer_busy") await dropUnfinishedPush(peer.workspaceId, peer.peerNode);
    throw e;
  }
}

/**
 * POST /api/peer/push: the device's bundle, taken through the inbox in bounded segments (receiveChangeBundle, §2.10), never in one transaction under the event lock.
 * The device's record (removed, a copy seen, A4, A5, scope) and the workspace (A1, A2, A6), with the owner as of then, are checked twice under the workspace's
 * event lock: before a page is kept (a device that does not stand leaves nothing behind), and again in the transaction that accepts the planned bundle
 * (SegmentOptions.admit): a removal of the device or a change of members commits either before that acceptance, and the push is refused with nothing taken, or
 * after it, and the bundle accepted before it is taken whole (as a push taken before a removal committed was). The answer comes once every segment is in.
 * The sender check: the bundle's header names the device that asks (`peer_sender_mismatch`). The stamps inside are not checked against their origin here: a device
 * passes on the writes of other origins it took from the centre, which the centre already holds and skips; a device that puts another origin's stamps in its bundle on
 * purpose is a lying admitted node, which sync-trust-line.md (third layer) does not defend against. The bundle's own checks (a clash with a stamp held, `upTo`
 * beyond `holds`, an unknown sender) apply to every stamp. While this centre holds another bundle in its inbox the push is `peer_busy`.
 * A push in several requests: each but the last (`ask.more`) only keeps its pages, under the same checks, and answers that nothing was stored or advanced; the last
 * one takes all of them as one bundle.
 *   const taken = await takePush(peer, centre, { pages, turn, next });
 */
export async function takePush(peer: ExchangePeer, centre: Centre, ask: PushAsk): Promise<Taken & { want: ChunkRef[] }> {
  return goingOnWhenBusy(peer.workspaceId, () => noted(peer, centre, "push", () => givingUpOnRefusal(peer, async () => {
    await deviceRecordOf(peer, centre);
    onlyChanges(ask.layer);
    await takeTurn(peer, centre, ask);
    const assertSender = (sender: string) => { if (sender !== peer.peerNode) throw peerRefused("peer_sender_mismatch", "the bundle's sender is not the device that sends it", 403); };
    if (ask.more) {
      ask.pages.forEach((page) => assertSender(headerOf(page).sender));
      await withEventTransaction(peer.workspaceId, async () => {
        await assertRecordAllows(peer, centre, null);
        await assertOwnNodeTransport(peer.workspaceId, await ownerOf(peer.workspaceId), centre);
      });
      await keepPushPages(peer.workspaceId, ask.pages);
      return { stored: 0, advanced: {}, want: [] };
    }
    const pages = await wholePush(peer.workspaceId, peer.peerNode, ask.pages);
    const bundle = bundleOf(pages);
    assertSender(bundle.sender);
    // the record and the owner as of the transaction they are read in, under the lock that a removal of the device and a change of members take too
    const admit = async () => {
      const rec = await assertRecordAllows(peer, centre, null);
      // a label sent whole that this centre did not read whole for the device (it was realigned already, or the device's snapshot carried it): not this device's to realign
      const unasked = bundle.realign.filter((l) => !labelsToRealign(rec.joinedLabels).includes(l));
      if (unasked.length) throw peerRefused("peer_realign_unasked", `the push carries labels whole that this centre did not ask the device to realign (${unasked.join(", ")})`, 422);
      await assertOwnNodeTransport(peer.workspaceId, await ownerOf(peer.workspaceId), centre);
    };
    return keepingStuck(bundle, (notes) => centre.records.keepStuck(peer, notes), async () => {
      await withEventTransaction(peer.workspaceId, admit);
      const report = await takeRealigning(peer.workspaceId, pages, () => receiveChangeBundle(peer.workspaceId, pages, { admit }));
      // the device's whole copy of each label is taken: from now on an ordinary label of this device
      if (bundle.realign.length) await centre.records.realigned(peer, bundle.realign);
      // the chunks the centre lacks now for the drawing versions the bundle brought (and earlier ones): the device gives them next
      return { stored: report.stored, advanced: report.advanced, want: await wantedChunks(peer.workspaceId, MAX_CHUNKS_ASKED) };
    });
  })));
}

/** `want` as the wire brings it, checked: a list of at most MAX_CHUNKS_ASKED pairs of a note id and a sha256. */
function chunkRefsOf(want: unknown): ChunkRef[] {
  const ok = Array.isArray(want) && want.length <= MAX_CHUNKS_ASKED && want.every((w) => typeof w === "object" && w !== null
    && typeof (w as ChunkRef).noteId === "string" && isUuid((w as ChunkRef).noteId) && typeof (w as ChunkRef).hash === "string" && /^[0-9a-f]{64}$/.test((w as ChunkRef).hash));
  if (!ok) throw peerRefused("peer_turn_malformed", "the chunks asked for are a list of a note id and a sha256 each", 422);
  return (want as ChunkRef[]).map((w) => ({ noteId: w.noteId, hash: w.hash }));
}

/**
 * POST /api/peer/chunks: the chunks of drawing versions the device asks for (`ask.want`: what waits on it after a pull), those the centre holds, read as the workspace
 * owner in one read snapshot (services/stampedBundle.ts readHistoryChunks), up to a fetch's bytes: the device asks again for the rest. The same checks as a pull.
 *   const items = await answerChunks(peer, centre, { want, turn, next });
 */
export async function answerChunks(peer: ExchangePeer, centre: Centre, ask: ChunksAsk): Promise<HistoryItem[]> {
  return noted(peer, centre, "chunks", async () => {
    await deviceRecordOf(peer, centre);
    const want = chunkRefsOf(ask.want);
    await takeTurn(peer, centre, ask);
    const owner = await ownerOf(peer.workspaceId);
    return readHistoryChunks(owner, peer.workspaceId, want, {
      before: async (actor) => { await assertRecordAllows(peer, centre, null); await assertOwnNodeTransport(peer.workspaceId, actor, centre); },
    });
  });
}

/**
 * POST /api/peer/chunks/give: chunks the centre asked for (Taken.want), taken in one transaction under the workspace's event lock (services/stampedBundle.ts
 * takeHistoryChunks: each checked against its hash, only those a waiting version lists are kept); answers what the centre still lacks. The same checks as a push.
 */
export async function takeGivenChunks(peer: ExchangePeer, centre: Centre, ask: GiveAsk): Promise<ChunksGiven> {
  return noted(peer, centre, "give", async () => {
    await deviceRecordOf(peer, centre);
    if (!Array.isArray(ask.items)) throw peerRefused("peer_turn_malformed", "the chunks given are a list", 422);
    await takeTurn(peer, centre, ask);
    return withEventTransaction(peer.workspaceId, async () => {
      await assertRecordAllows(peer, centre, null);
      await assertOwnNodeTransport(peer.workspaceId, await ownerOf(peer.workspaceId), centre);
      const taken = await takeHistoryChunks(peer.workspaceId, ask.items);
      return { stored: taken.stored, promoted: taken.promoted, broken: taken.broken, want: await wantedChunks(peer.workspaceId, MAX_CHUNKS_ASKED) };
    });
  });
}

/** Take `bundle` by `take` and keep on the sender's record whether it got stuck (services/stuckBundle.ts): after a derivation failure, once the take rolled
 *  back, the notes the failing step named; after a take that went through, nothing. The one way both ends take a bundle in an exchange (the centre's push, the
 *  device's take). Keeping is best effort, like `noted`: the take's outcome is never changed by it.
 *    return keepingStuck(bundle, (notes) => records.keepStuck(peer, notes), () => receiveChangeBundle(workspaceId, pages)); */
async function keepingStuck<T>(bundle: ChangeBundle, keep: (notes: StuckNote[] | null) => Promise<void>, take: () => Promise<T>): Promise<T> {
  const kept = (notes: StuckNote[] | null) => keep(notes).catch((err: unknown) => log.warn("peer", "whether a bundle is stuck was not kept", { err }));
  let taken: T;
  try {
    taken = await take();
  } catch (e) {
    const notes = stuckNotesOf(e, bundle);
    if (notes) await kept(notes);
    throw e;
  }
  await kept(null);
  return taken;
}

// ── Whose turn it is on the device ──────────────────────────────────────────────────────────────────────────────────

// A device's turn code (peerTurn.ts) is one value, and whoever moves it holds a copy of it from its first request to its last: a second mover in between would look
// like a copy of the device. So everything that moves it runs in this line, one at a time per workspace in this process, in the order asked. A step that never ends
// would hold every later one back: each call to the centre has a deadline of its own (callHub) and the device's own steps are database calls under its statement timeout.
const lines = new Map<string, Promise<unknown>>();
function inTurn<T>(workspaceId: string, step: () => Promise<T>): Promise<T> {
  const run = (lines.get(workspaceId) ?? Promise.resolve()).then(step);
  lines.set(workspaceId, run.catch(() => undefined));
  return run;
}

/** The requests of one turn that move the code, starting from `codes` (read in that turn; kept up to date). The next code is kept before `send` gets it, and is
 *  offered again until an answer that `taken` says the centre took makes it the turn. */
function turnRequests(workspaceId: string, records: HubRecords, codes: { turn: string | null; offered: string | null }) {
  return async <T>(send: (turn: TurnAsk) => Promise<T>, taken: (answer: T) => boolean = () => true): Promise<T> => {
    if (codes.offered === null) {
      const next = freshTurn();
      await records.keepOffer(workspaceId, next);
      codes.offered = next;
    }
    const answer = await send({ turn: codes.turn, next: codes.offered });
    if (taken(answer)) {
      await records.keepTurn(workspaceId, codes.offered);
      [codes.turn, codes.offered] = [codes.offered, null];
    }
    return answer;
  };
}

/** One request that moves the turn code outside an exchange (a live-editing join), in its turn, on a paired device. `taken`: whether the centre's answer says it
 *  took the code.
 *    const res = await askInTurn(workspaceId, records, (turn) => post("/join", turn), (r) => r.ok); */
export function askInTurn<T>(workspaceId: string, records: HubRecords, send: (turn: TurnAsk) => Promise<T>, taken: (answer: T) => boolean): Promise<T> {
  return inTurn(workspaceId, async () => {
    const { turn, offered } = (await records.read(workspaceId))!;
    return turnRequests(workspaceId, records, { turn, offered })(send, taken);
  });
}

// ── The device's half ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The device's own steps on this process's database: what it holds (readHave), a bundle of what the centre lacks read as the workspace owner (readChangeBundle), taking
 * the centre's bundle (receiveChangeBundle: in bounded segments, so a save on this device waits at most one segment, §2.10), this node's id and this machine's clock.
 *   await exchangeWithHub(workspaceId, { hub, records, here: thisDevice(workspaceId) });   // the default
 */
export function thisDevice(workspaceId: string): DeviceSteps {
  return {
    nodeId: () => localNodeId(),
    refuseIfIdKept: async () => { await assertIdRenewed("peer_device_id_kept"); },
    have: () => withReadSnapshot(() => readHave(workspaceId)),
    read: async (have, realign) => readChangeBundle(await ownerOf(workspaceId), workspaceId, have, { realign, to: "centre", before: null }),
    take: async (pages) => { const r = await takeRealigning(workspaceId, pages, () => receiveChangeBundle(workspaceId, pages)); return { stored: r.stored, advanced: r.advanced }; },
    chunksWanted: () => historyChunksWanted(workspaceId, MAX_CHUNKS_ASKED),
    readChunks: async (want) => readHistoryChunks(await ownerOf(workspaceId), workspaceId, want, { before: null }),
    takeChunks: (items) => takeHistoryChunks(workspaceId, items),
    now: () => Date.now(),
  };
}

/** The code of a refusal (a CodedStatusError, or what a transport threw with a `code`), or null for anything else. Refusal codes are lower-case words
 *  (`peer_revoked`); a database's SQLSTATE (`57014`, `40P01`) or a system error (`ECONNRESET`) also has a `code` and is a fault, not a refusal: it is thrown on, and
 *  the schedule backs off (services/peerSchedule.ts). */
const codeOf = (e: unknown): string | null => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[a-z][a-z_]*$/.test(code) ? code : null;
};

/** Run `step`; a refusal becomes the outcome (what stopped the exchange), anything else is thrown on. */
async function stepOf<T>(step: ExchangeStep, run: () => Promise<T>): Promise<{ value: T } | { refused: ExchangeOutcome }> {
  try {
    return { value: await run() };
  } catch (e) {
    const code = codeOf(e);
    if (code === null) throw e;
    return { refused: { done: false, step, code, detail: (e as Error).message } };
  }
}

/** A request that carries the optional `word` (null: none). Refused for nothing but that word, the centre runs an older version than it said (a deploy rolled back):
 *  `peer_centre_older`. Any other refusal, a body refused for something else included, stays what it is. */
async function saying<T>(word: "duty" | "pieces" | "more" | null, send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (e) {
    const unknown = (e as { unknownWords?: unknown }).unknownWords;
    if (word !== null && Array.isArray(unknown) && unknown.length > 0 && unknown.every((w) => w === word)) {
      throw peerRefused("peer_centre_older", "the centre refused a word of the version it said it reads: it runs an older version now", 422);
    }
    throw e;
  }
}

/** One exchange of this device with its centre, in the order of §2.2: ask, pull and take, then push. Every check that needs no centre answer comes first; nothing is
 *  pulled or pushed when the device was renumbered since it paired, the centre is another node than the one it paired with (A5), the data shapes differ, or the clocks
 *  are more than PEER_CLOCK_APART_MS apart (N4). Each request carries the current turn code and the next (§3.7, judgeTurn): the next one is kept before the request is
 *  sent and offered again until an answer arrives; an answer makes it the turn. */
async function exchangeOnce(workspaceId: string, link: ExchangeLink): Promise<ExchangeOutcome> {
  const here = link.here ?? thisDevice(workspaceId);
  const stop = (step: ExchangeStep, code: string, extra: Partial<Extract<ExchangeOutcome, { done: false }>> = {}): ExchangeOutcome => ({ done: false, step, code, ...extra });
  if (!peerTransportOn()) return stop("check", "peer_transport_off");
  const rec = await link.records.read(workspaceId);
  if (!rec) return stop("check", "peer_not_paired");
  if ((await here.nodeId()) !== rec.ownNodeAtPairing) return stop("check", "peer_device_restored");
  const kept = await stepOf("check", () => here.refuseIfIdKept());
  if ("refused" in kept) return kept.refused;

  const codes = { turn: rec.turn, offered: rec.offered };
  const ask = turnRequests(workspaceId, link.records, codes);

  // an optional word only to a centre that said it reads it (PEER_EXCHANGE_VERSION): an older centre refuses a body with a word it does not know
  const tellsDuty = rec.duty !== undefined && exchangeVersionOf(rec.centreExchange) >= DUTY_SINCE;
  const asked = await stepOf("have", () => ask((turn) => saying(tellsDuty ? "duty" : null, () => link.hub.have(tellsDuty ? { ...turn, duty: rec.duty } : turn))));
  if ("refused" in asked) {
    const refused = asked.refused as Extract<ExchangeOutcome, { done: false }>;
    // forget the centre's version, so the next exchange (with the backoff: services/peerSchedule.ts) leaves the word out until the centre says it again
    if (refused.code === "peer_centre_older") await link.records.keepCentreExchange(workspaceId, null);
    // a centre that no longer knows the credential and answers with another node id was restored, not told to remove this device
    if (CREDENTIAL_REFUSED.has(refused.code)) {
      const now = await link.hub.node().catch(() => null);
      if (now !== null && now !== rec.hubNode) return stop("have", "peer_hub_changed", { detail: `the centre refused the credential (${refused.code}) and is another node now` });
    }
    return refused;
  }
  const answer = asked.value;
  if (answer.node !== rec.hubNode) return stop("have", "peer_hub_changed");
  const speaks = answer.exchange === undefined ? null : exchangeVersionOf(answer.exchange);
  if (speaks !== (rec.centreExchange ?? null)) await link.records.keepCentreExchange(workspaceId, speaks);
  if (answer.dataShape !== SYNC_DATA_SHAPE_VERSION) return stop("have", "bundle_data_shape");
  const ownWall = here.now();
  if (Math.abs(ownWall - answer.wall) > PEER_CLOCK_APART_MS) return stop("have", "peer_clock_apart", { clock: { hubWall: answer.wall, ownWall } });

  const pieces = speaks !== null && speaks >= PIECES_SINCE;
  const pulled = await stepOf("pull", async () => { const have = await here.have(); return ask((turn) => saying(pieces ? "pieces" : null, () => link.hub.pull({ ...turn, have, ...(pieces ? { pieces } : {}) }))); });
  if ("refused" in pulled) return pulled.refused;
  /** the labels the centre read whole for this device: pushed whole back in the same exchange (services/labelRealign.ts) */
  let realign: readonly string[] = [];
  const took = await stepOf("take", async () => {
    const bundle = bundleOf(pulled.value);
    realign = bundle.realign;
    if (bundle.sender !== rec.hubNode) throw peerRefused("peer_sender_mismatch", "the bundle is not the centre's", 403);
    return keepingStuck(bundle, (notes) => link.records.keepStuck(workspaceId, notes), () => here.take(pulled.value));
  });
  if ("refused" in took) return took.refused;
  // the drawing versions the centre's bundle brought as manifests wait for their chunks: asked for by hash until none is missing (or a round brings nothing)
  for (let round = 0; round < MAX_CHUNK_ROUNDS; round++) {
    const want = await here.chunksWanted();
    if (want.length === 0) break;
    const got = await stepOf("chunks", async () => { const items = await ask((turn) => link.hub.chunks({ ...turn, want })); return items.length ? here.takeChunks(items) : null; });
    if ("refused" in got) return got.refused;
    if (!got.value || (got.value.stored === 0 && got.value.promoted === 0)) break;
  }

  // read before the next code is kept (judgeTurn: a copy made after the offer was kept pushes only what this bundle holds)
  const pushed = await stepOf("push", async () => {
    const read = await here.read(answer.have, realign);
    const pages = pieces ? cutIntoPieces(read) : read;
    const requests = speaks !== null && speaks >= SEVERAL_SINCE ? pushRequests(pages, PEER_PUSH_MAX_BYTES) : [{ pages }];
    // each measured as it will be carried, before the first is sent: a push the centre would refuse for its size is not sent, and no code is offered
    for (const request of requests) {
      const bytes = Buffer.byteLength(JSON.stringify({ turn: codes.turn ?? freshTurn(), next: codes.offered ?? freshTurn(), ...request }));
      if (bytes > PEER_PUSH_MAX_BYTES) throw pushTooLarge(bytes);
    }
    // the centre takes the bundle with the last request, and only its answer says what was taken
    let taken!: Taken;
    for (const request of requests) taken = await ask((turn) => saying(request.more ? "more" : null, () => link.hub.push({ ...turn, ...request })));
    return taken;
  });
  if ("refused" in pushed) return pushed.refused;
  // and the chunks the centre lacks for the drawing versions this device's bundle brought it
  let want = pushed.value.want ?? [];
  for (let round = 0; round < MAX_CHUNK_ROUNDS && want.length > 0; round++) {
    const items = await here.readChunks(want);
    if (items.length === 0) break;
    const given = await stepOf("give", () => ask((turn) => link.hub.giveChunks({ ...turn, items })));
    if ("refused" in given) return given.refused;
    if (given.value.stored === 0 && given.value.promoted === 0) break;
    want = given.value.want;
  }
  return { done: true, pulled: took.value, pushed: pushed.value, centreHolds: centreHoldsOf(answer.have, pushed.value, rec.ownNodeAtPairing) };
}

/** How far the centre holds `own` origin's writes after an exchange, per label: what it said at the `have` step, moved on by what its take of the push says it
 *  advanced. A label the centre names nothing of is 0. Pure.
 *    centreHoldsOf({ content_nodes: { [own]: 40 } }, { stored: 2, advanced: { content_nodes: { [own]: 42 } } }, own)   // { content_nodes: 42, … every other label: 0 } */
function centreHoldsOf(had: Have, pushed: Taken, own: string): Record<string, number> {
  return Object.fromEntries(CARRIED_LABELS.map((label) => [label, Math.max(haveAt(had, label, own) ?? 0, pushed.advanced[label]?.[own] ?? 0)]));
}

/** How a device reaches its centre and what it keeps of it; `here`: the device's own steps (default `thisDevice`). */
export type ExchangeLink = { hub: HubTransport; records: HubRecords; here?: DeviceSteps };

/** The exchange asked for and not yet begun, per workspace: every call made meanwhile shares it. */
const waiting = new Map<string, Promise<ExchangeOutcome>>();

/**
 * One exchange of this device with its centre (the manual 「現在同步」; the schedule of batch 10 calls the same). It runs in its turn (inTurn): a call while one runs
 * waits for it and then runs the next one, which every call made meanwhile shares (with the link of the first of them; in a device there is one). So the outcome is of
 * an exchange that began after the call. It is noted on the device's record (HubRecords.note) and returned; a fault that is no refusal is thrown.
 *   const outcome = await exchangeWithHub(workspaceId, { hub, records });   // { done: true, pulled: { stored: 3, … }, pushed: { stored: 1, … } }
 */
export function exchangeWithHub(workspaceId: string, link: ExchangeLink): Promise<ExchangeOutcome> {
  let next = waiting.get(workspaceId);
  if (!next) {
    next = inTurn(workspaceId, async () => {
      waiting.delete(workspaceId);
      const outcome = await exchangeOnce(workspaceId, link);
      if (outcome.done || (outcome.code !== "peer_transport_off" && outcome.code !== "peer_not_paired")) await link.records.note(workspaceId, outcome);
      return outcome;
    });
    waiting.set(workspaceId, next);
  }
  return next;
}
