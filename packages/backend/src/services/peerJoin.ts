// The device's half of joining the owner's devices (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.1–§3.3; batches 8 and 11). The centre's half is
// services/peerAdmission.ts. The join screen calls these through routes/peer.ts (/api/peer/hub/*), signed in as the owner of this database. A device is the desktop
// app or the browser version (deviceKind); the browser version's worker (browser/peerNode.ts) runs the same functions, with two differences it installs here:
// its writes are durable only once its save loop wrote them (useDurableWrites), and its 「現在同步」 is run outside its one queue (exchangeFromOwnPage).
//
//   joinScreenState   what the screen shows: nothing started, waiting for the phone (QR text, six digits), added (ready to take the notes), joined
//   startPairing      the owner typed the centre's address: make S, ask the centre for a request, show its QR code and digits. `rebuilt`: route A of §3.6, the
//                     owner rebuilt the server from this computer's snapshot file and pairs it as joined (only after the server was seen restored, and only
//                     with the warning confirmed: `understood`)
//   collectOnce       ask the centre once whether the owner confirmed on the phone; when yes, keep the credential (the `hub` row)
//   joinHub           take the centre's snapshot into this empty database and tell the centre the cut
//   cancelPairing     forget the pairing that is waiting (S is gone; the request runs out on the centre)
//   readHubLink       this device's centre and credential
//   hubDevices        the owner's devices as the centre lists them, and removeHubDevice: removing one there with the owner's password (Settings › My devices on a device)
//   exchangeNow       one exchange with the centre (the manual 「現在同步」): services/peerExchange.ts exchangeWithHub over HTTPS, its records on the `hub` row
//   hubScheduleDeps   the same exchange for the schedule (services/peerSchedule.ts: when it runs by itself, and the backoff it keeps on the `hub` row)
//
// S IS KEPT IN THIS PROCESS'S MEMORY ONLY, never written: a request the device was restarted in the middle of is simply started again (it runs out in
// 10 minutes on the centre). The credential is kept in the `hub` row of sync_peers, next to the notes it opens: the database holds every note in plain text
// already, so a separate file would protect nothing more, and the row is what the exchange reads.
// THE HUB ROW'S JOIN: `joined_cut` and `joined_from` are written together, once the centre recorded the cut; joined means both. Until then the cut is the
// join's own record (sync_join, services/stampedSnapshotStream.ts joinedCut): a join that finished here while the device stopped or the centre's answer was
// lost is finished by telling the centre that cut again, never by taking the snapshot again.

import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { cutToUnits } from "@onden/markdown";
import { DEVICE_NAME_MAX, type PeerDevice } from "@onden/markdown/contract";
import { config } from "../config.js";
import { db } from "../dbKysely.js";
import { withTransaction } from "../db.js";
import { log } from "../logger.js";
import { requireOwnerPerson } from "../spine/authority.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { localNodeId } from "../spine/stamps.js";
import { readUnsendable, type Have } from "../spine/stampedBundle.js";
import { CodedStatusError, type RefusalStatus } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import { sha256Hex } from "../utils.js";
import { runOnHost } from "../backgroundJobs.js";
import { deviceRoomsAllowed, noteServerRooms, serverRoomsAsked } from "./deviceRooms.js";
import { callHub, centreCodeOf, centreRefused, hubAddress, unknownWordsOf } from "./hubCall.js";
import { admitRebuiltHub, pairingCode, peerTransportOn } from "./peerAdmission.js";
import { askInTurn, exchangeWithHub, type ExchangeLink, type ExchangeOutcome, type HubHave, type HubRecord, type HubRecords, type HubTransport, type Taken, type ChunksGiven } from "./peerExchange.js";
import { deviceThrough, eachThrough, straight, type StepRunner } from "./peerSteps.js";
import { heldOfOwn, hubSyncOf, keptRefusalCode, lastsUntilTheOwnerActs, OWN_STAMPS_AHEAD, scheduleAfter, unsentOf, writeCounterOf, type HubScheduleRow, type ScheduleDeps } from "./peerSchedule.js";
import type { PeerHubSync } from "@onden/markdown/contract";
import type { HistoryItem } from "../spine/historyLayer.js";
import type { WirePage } from "../spine/bundlePieces.js";
import { importSnapshotStream, joinedCut, joinedHistoryByBundles, snapshotReadiness } from "./stampedSnapshotStream.js";
import { getWorkspaceId } from "./workspaceId.js";
import { keepStuck, stuckTitles, type StuckBundle } from "./stuckBundle.js";
import { mediaSyncStatus, noteMediaSyncFailure, syncMediaWithHub } from "./mediaReplication.js";
import { deviceKind, isDesktopBackend } from "./deviceKind.js";
export { deviceKind, isDesktopBackend };

class JoinRefused extends CodedStatusError {}
const refuse = (status: RefusalStatus, code: string, message: string) => new JoinRefused(status, code, message);
/** Who may use the join screen: the owner of this database, as a person (requireOwnerPerson refuses a token or a temporary session first). */
const OWNER_ONLY = "only the owner of this computer's notes joins it to a server";

/** A snapshot is read for as long as it takes to arrive (a large workspace over the owner's network), but not for ever. */
const SNAPSHOT_TIMEOUT_MS = 60 * 60 * 1000;

/** What makes this device's writes so far survive its host stopping right now. A database on disk (the desktop app) has them once they committed: nothing to do.
 *  The browser version's database is in memory until its save loop wrote it (browser/peerNode.ts installs the save). Called, inside a database step or a
 *  request, where losing the write would cost more than its own time: before the turn code it keeps is offered (a copy that comes back without it is a second
 *  copy to the centre: peerTurn.ts), after the credential is collected, and after the snapshot is taken in and before the centre is told the cut (a device that
 *  comes back empty after the centre recorded its join can never join again), and once the join is recorded here (the screen does not go back to "added"). The
 *  join screen's requests are not in the browser version's journal (browser/journal.ts isJournaled), so these are what outlive a closed tab. A write it could
 *  not keep refuses with `peer_copy_not_kept`. */
export let keepWrites: () => Promise<void> = async () => {};
/** browser/peerNode.ts, once its save loop runs. */
export function useDurableWrites(keep: () => Promise<void>): void {
  keepWrites = keep;
}

/** This device's centre, as the exchange uses it. `joinedCut`: the cut this database joined the centre at, null until `joined`; `joined`: the centre recorded
 *  that cut. */
export type HubLink = { hubUrl: string; credential: string; hubNode: string; workspaceId: string; joinedCut: number | null; joined: boolean };

type JoinScreenState =
  | { state: "none" }
  | { state: "pairing"; hubUrl: string; qr: string; code: string; expiresInSeconds: number; rebuilt: boolean }
  | { state: "added"; hubUrl: string }
  | { state: "joined"; hubUrl: string; sync: PeerHubSync };

/** `rebuilt`: route A of §3.6 (this computer pairs as joined with a server rebuilt from its snapshot file). */
type Pending = { hubUrl: string; requestId: string; secret: string; code: string; expiresAt: number; rebuilt: boolean };
let pending: Pending | null = null;

/** This device's `hub` row, or null before a credential was collected. Changes nothing.
 *    const link = await readHubLink(); if (link) await callHub(link.hubUrl, "/api/peer/have", { method: "GET", credential: link.credential }) */
export async function readHubLink(): Promise<HubLink | null> {
  const row = await db.selectFrom("sync_peers").select(["hub_url", "credential", "peer_node", "workspace_id", "joined_cut", "joined_from"])
    .where("peer_role", "=", "hub").executeTakeFirst();
  return row ? {
    hubUrl: row.hub_url!, credential: row.credential!, hubNode: row.peer_node, workspaceId: row.workspace_id,
    joinedCut: row.joined_cut === null ? null : Number(row.joined_cut), joined: row.joined_from !== null,
  } : null;
}

/** The address of the server this device joined; null before it joined. Changes nothing. */
export async function joinedHubUrl(): Promise<string | null> {
  const link = await readHubLink();
  return link?.joined ? link.hubUrl : null;
}

/** What the join screen shows now, for the owner of this database. A pairing whose 10 minutes ran out reads as nothing started; a pairing waiting comes first
 *  (a rebuilt server's pairing waits while the old link is still kept). Changes nothing.
 *    const { state } = await joinScreenState(owner) */
export async function joinScreenState(actor: ActorCtx): Promise<JoinScreenState> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const link = await readHubLink();
  if (pending && pending.expiresAt > Date.now()) {
    return { state: "pairing", hubUrl: pending.hubUrl, qr: `${pending.hubUrl}/?pair=${pending.requestId}`, code: pending.code, expiresInSeconds: Math.ceil((pending.expiresAt - Date.now()) / 1000), rebuilt: pending.rebuilt };
  }
  if (link?.joined) {
    const row = (await readScheduleRow())!;
    const sync = hubSyncOf(row);
    // the notes only while the last refusal is the derivation's: a later refusal of another kind is what the line says then
    const stuckOn = sync.refusal === "bundle_derivation_failed" ? await stuckTitles(actor, link.workspaceId, row.stuck_bundle as StuckBundle | null) : null;
    const unsent = await unsentOf(link.workspaceId, row.last_peer_have);
    const takenFrom = sync.refusal === OWN_STAMPS_AHEAD ? (await readUnsendable(link.workspaceId))[0]?.takenFrom : undefined;
    const waitUntil = takenFrom === undefined ? null : new Date(takenFrom).toISOString();
    const media = mediaSyncStatus(link.workspaceId);
    return { state: "joined", hubUrl: link.hubUrl, sync: { ...sync, stuckOn, unsent, waitUntil, mediaPending: media.pending, mediaDiffering: media.differing, mediaError: media.lastError } };
  }
  if (link) return { state: "added", hubUrl: link.hubUrl };
  return { state: "none" };
}

/** The refusals after which this computer's server is another node than the one it paired with (§3.6): it was restored from a backup (or replaced). */
export const HUB_RESTORED_CODES = new Set(["peer_hub_changed", "peer_hub_restored"]);

/** The codes with which a snapshot's history part stops without anything being refused (services/stampedSnapshotStream.ts): the stream was cut short, or the
 *  centre gave up half way. Any other `historyRefused` is a refusal of what the centre sent. */
const HISTORY_STREAM_STOPPED = new Set(["join_history_file_cut", "join_history_source_failed"]);

/** This database's node id; a database that never wrote has none yet and takes one the way every first write does (migration 190 sync_lock_clock). */
async function ownNodeId(): Promise<string> {
  const known = await localNodeId().catch(() => null);
  if (known) return known;
  const workspaceId = await getWorkspaceId();
  return withTransaction(async () => (await sql<{ node_id: string }>`SELECT node_id FROM sync_lock_clock(${workspaceId}::uuid)`.execute(db)).rows[0]!.node_id);
}

/** The centre's refusal `body` (status `status`), passed on with the centre's own code so the screen words it like any other (hubCall.ts centreCodeOf: a 5xx
 *  other than busy is `peer_unreachable`, 503). A 404 or 410 keeps its status; every other refusal is 409.
 *    throw centreRefusal(response.status, await response.json().catch(() => null)) */
function centreRefusal(status: number, body: unknown): JoinRefused {
  const code = centreCodeOf(status, body, "peer_hub_refused");
  if (code === "peer_unreachable") return refuse(503, code, "the server failed to answer");
  return refuse(status === 404 || status === 410 ? status : 409, code, "the server refused");
}

/** Read the centre's JSON answer; a refusal throws centreRefusal. */
async function answerOf<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (response.ok && body) return body as T;
  throw centreRefusal(response.status, body);
}

/** Start pairing: this database must be empty (it will hold the centre's notes; `join_not_empty` and the other answers of GET /api/snapshot/readiness), and
 *  not paired yet (`peer_already_paired`). Makes S, asks the centre at `hubUrl` for a request (POST /api/peer/pair/request), and answers what the screen
 *  shows: the QR text (the centre's address and the request id; never S) and the six digits. A pairing already waiting is replaced.
 *  ROUTE A OF §3.6 (`rebuilt`): the owner's server was restored from a backup, and instead of joining again (route B, services/peerRejoin.ts) the owner
 *  rebuilt the server from this computer's snapshot file. This computer is not empty then and keeps its notes: it pairs as joined. Allowed only when its last
 *  exchange found the server restored (`peer_hub_not_restored` otherwise), and only with the warning confirmed (`understood`: the server's version history,
 *  older handwriting, pictures and files are gone, this computer has none of them; `peer_rebuild_unconfirmed` otherwise). The old link stays until the
 *  centre answers (collectOnce replaces it).
 *    const shown = await startPairing(owner, { hubUrl: "https://onden.tail1234.ts.net", name: "辦公室的筆電" })
 *    const again = await startPairing(owner, { hubUrl, name, rebuilt: true, understood: true }) */
export async function startPairing(actor: ActorCtx, input: { hubUrl: string; name: string; rebuilt?: boolean; understood?: boolean }): Promise<JoinScreenState> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const hubUrl = hubAddress(input.hubUrl);
  const rebuilt = input.rebuilt === true;
  if (rebuilt) {
    if (input.understood !== true) throw refuse(422, "peer_rebuild_unconfirmed", "rebuilding the server from this computer loses the server's history and files: confirm the warning first");
    const row = await readScheduleRow();
    if (!row?.joined_from || !HUB_RESTORED_CODES.has(row.last_refusal_code ?? "")) throw refuse(409, "peer_hub_not_restored", "this computer's server was not seen restored from a backup");
  } else {
    if (await readHubLink()) throw refuse(409, "peer_already_paired", "this computer is joined to a server already");
    const readiness = await snapshotReadiness(actor);
    if (!readiness.ready) throw refuse(409, readiness.code, "this computer cannot take another server's notes now");
  }
  const secret = randomBytes(32).toString("base64url");
  const secretHash = sha256Hex(secret);
  const answer = await answerOf<{ requestId: string; expiresInSeconds: number }>(await callHub(hubUrl, "/api/peer/pair/request", {
    method: "POST", json: { node: await ownNodeId(), kind: deviceKind() ?? "desktop", name: input.name, secretHash },
  }));
  pending = { hubUrl, requestId: answer.requestId, secret, code: pairingCode(answer.requestId, secretHash), expiresAt: Date.now() + answer.expiresInSeconds * 1000, rebuilt };
  return joinScreenState(actor);
}

/** Ask the centre once whether the owner confirmed (POST /api/peer/pair/collect with S). Confirmed: the credential is kept in the `hub` row and S is
 *  forgotten (state `added`). Not yet: the state is unchanged. Any other answer forgets the pairing and is passed on: the request was voided by three wrong
 *  numbers (409 `peer_request_voided`), its time ran out (410 `peer_request_expired`), or the centre no longer knows it (404 `peer_request_unknown`). A lost
 *  answer is harmless: asking again collects a new credential, and the lost one opens nothing. A route-A pairing (startPairing `rebuilt`) replaces the link to
 *  the restored server with the rebuilt one, joined already, and admits it as a sender here (services/peerAdmission.ts admitRebuiltHub).
 *    const next = await collectOnce(owner)   // the screen asks every 2 seconds while it shows the QR code */
export async function collectOnce(actor: ActorCtx): Promise<JoinScreenState> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const asked = pending;
  if (!asked) return joinScreenState(actor);
  const response = await callHub(asked.hubUrl, "/api/peer/pair/collect", { method: "POST", json: { requestId: asked.requestId, secret: asked.secret } });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    if (response.status === 409 && body?.error === "peer_not_confirmed") return joinScreenState(actor);
    if (pending === asked) pending = null;
    throw centreRefusal(response.status, body);
  }
  const { credential, hubNode, workspaceId, rebuilt } = await answerOf<{ credential: string; hubNode: string; workspaceId: string; rebuilt?: boolean }>(response);
  const name = cutToUnits(new URL(asked.hubUrl).hostname, DEVICE_NAME_MAX);
  const ownNode = await ownNodeId();
  const ownWorkspace = await getWorkspaceId();
  // route A: the centre must say it was built from this computer, in this computer's workspace. It cannot say otherwise for a request this computer made
  // (a node it was not built from and already holds is refused as peer_node_known), so this only guards a centre that answers wrongly
  if (asked.rebuilt && (rebuilt !== true || workspaceId !== ownWorkspace)) {
    if (pending === asked) pending = null;
    throw refuse(409, "peer_not_rebuilt", "that server was not built from this computer's notes");
  }
  // under this database's event lock, as every write of it is
  await withEventTransaction(ownWorkspace, async () => {
    if (asked.rebuilt) {
      // the link to the restored server becomes the link to the rebuilt one, joined from the start (this computer holds its notes), with nothing of the old
      // exchanges kept (turn codes, outcomes, backoff, the duty), and the rebuilt server is admitted as a sender of this workspace
      await admitRebuiltHub(workspaceId, hubNode);
      await db.updateTable("sync_peers").set({
        workspace_id: workspaceId, peer_node: hubNode, own_node_at_pairing: ownNode, name, kind: "server", hub_url: asked.hubUrl, credential, joined_cut: "0", joined_from: hubNode,
        turn: null, turn_pending: null, last_success_at: null, last_attempt_at: null, last_refusal_code: null, last_refusal_at: null, last_peer_have: null,
        next_try_at: null, failures: 0, duty_taken_at: null, letting_go_at: null, centre_exchange: null, stuck_bundle: null,
      }).where("peer_role", "=", "hub").execute();
      return;
    }
    await db.insertInto("sync_peers")
      .values({ workspace_id: workspaceId, peer_role: "hub", peer_node: hubNode, own_node_at_pairing: ownNode, name, kind: "server", hub_url: asked.hubUrl, credential })
      .execute();
  });
  await keepWrites();
  if (pending === asked) pending = null;
  log.info("peer", "this computer was added to the owner's devices", {});
  return joinScreenState(actor);
}

/** Take the centre's whole workspace into this empty database (GET /api/peer/snapshot into importSnapshotStream, the same join as a snapshot file) and tell
 *  the centre the cut it joined at (POST /api/peer/joined). A join cut midway leaves the empty database as it was (the import abandons it): call again. A
 *  join that finished here while the centre's answer was lost, or before this computer stopped, is not taken again: the cut is read back from the join's
 *  record and only told again. The earlier versions of the notes come after them in the same stream; when they did not all arrive (the stream stopped there, or
 *  this computer stopped), the rest comes by the exchanges after the join (stampedJoin.ts historyByBundles). After it the workspace is the centre's, and the page reloads.
 *    const { pages } = await joinHub(owner) */
export async function joinHub(actor: ActorCtx): Promise<{ pages: number; rows: number }> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const link = await readHubLink();
  if (!link) throw refuse(409, "peer_not_added", "this computer has not been added on the phone yet");
  if (link.joined) throw refuse(409, "peer_already_joined", "this computer has joined already");
  let result = { pages: 0, rows: 0 };
  let historyRefused: string | null = null;
  let cut = await joinedCut(link.workspaceId);
  if (cut === null) {
    const response = await callHub(link.hubUrl, "/api/peer/snapshot", { method: "GET", credential: link.credential, timeoutMs: SNAPSHOT_TIMEOUT_MS });
    if (!response.ok || !response.body) await answerOf(response);
    // a stream that stopped half way (the connection dropped, the time ran out) is the network's, not a refusal: said so, and the import already abandoned the join
    const taken = await importSnapshotStream(actor, response.body).catch((error: unknown) => {
      throw error instanceof CodedStatusError ? error : refuse(503, "peer_unreachable", "the server's notes stopped arriving");
    });
    result = { pages: taken.pages, rows: taken.rows };
    historyRefused = taken.historyRefused ?? null;
    cut = await joinedCut(link.workspaceId);
    if (cut === null) throw refuse(503, "peer_unreachable", "the server's notes stopped arriving");
  }
  // the notes are in and their earlier versions are not all (the stream stopped or was refused in its history part, now or before this device stopped): the
  // rest comes by the exchanges after the join, never by another snapshot (stampedJoin.ts historyByBundles). Before the centre is told: told first and stopped
  // after, this press would not come again (peer_already_joined) and the device would take no version from any bundle
  if (await joinedHistoryByBundles(link.workspaceId)) {
    // a stream that stopped (cut short, the centre gave up) is the network's; any other code is a refusal of what the centre sent (a digest that differs, a
    // page changed), which the exchanges do not hide: said where the owner's log reads it
    const network = historyRefused === null || HISTORY_STREAM_STOPPED.has(historyRefused);
    log[network ? "info" : "warn"]("peer", `the earlier versions of the centre's notes come by the next exchanges${network ? "" : `; the centre's history part was refused (${historyRefused})`}`,
      { workspaceId: link.workspaceId, historyRefused });
  }
  // kept before the centre hears of it, whether the snapshot came in now or at an earlier press whose keeping failed (its cut is then in memory only): told first and
  // lost after, this device would come back empty to a centre that sends it no snapshot again
  await keepWrites();
  await answerOf(await callHub(link.hubUrl, "/api/peer/joined", { method: "POST", credential: link.credential, json: { cut } }));
  await withEventTransaction(await getWorkspaceId(), async () => {
    await db.updateTable("sync_peers").set({ joined_cut: String(cut), joined_from: link.hubNode }).where("peer_role", "=", "hub").execute();
  });
  await keepWrites();
  // the pages opened next already hear whether the server offers live editing
  await learnServerRooms(straight);
  log.info("peer", "this computer joined the owner's server", { workspaceId: link.workspaceId, pages: result.pages });
  return result;
}

/** The owner's devices as this device's centre lists them (Settings › My devices on a device; services/peerAdmission.ts listMyDevicesForDevice): asked with this
 *  device's credential. Refused before anything is asked when this device has not joined (`peer_not_joined`); no answer is `peer_unreachable`.
 *    const devices = await hubDevices(owner) */
export async function hubDevices(actor: ActorCtx): Promise<PeerDevice[]> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const link = await joinedLink();
  return (await answerOf<{ devices: PeerDevice[] }>(await callHub(link.hubUrl, "/api/peer/owner-devices", { method: "POST", credential: link.credential, json: {} }))).devices;
}

/** Remove one of the owner's devices on the centre, from this device: `password` is the owner's password on the centre, which this device forwards once and
 *  keeps nowhere (services/peerAdmission.ts removeMyDeviceForDevice checks it). A refusal is the centre's code (a wrong password: `fresh_proof_wrong_password`).
 *    await removeHubDevice(owner, id, typedPassword)   // { removed: true } */
export async function removeHubDevice(actor: ActorCtx, id: string, password: string): Promise<{ removed: true }> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const link = await joinedLink();
  return answerOf(await callHub(link.hubUrl, `/api/peer/owner-devices/${encodeURIComponent(id)}/remove`, { method: "POST", credential: link.credential, json: { password } }));
}

/** Only the owner of this database asks the centre for the owner's devices. Its route asks it before it reads the body (routes/peer.ts), as every route asks who
 *  is calling first. */
export async function requireDeviceOwner(actor: ActorCtx): Promise<void> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
}

/** This device's centre, once joined; refused otherwise. */
async function joinedLink(): Promise<HubLink> {
  const link = await readHubLink();
  if (!link?.joined) throw refuse(409, "peer_not_joined", "this computer has not joined a server yet");
  return link;
}

/** Forget the pairing that is waiting. The centre's request runs out by itself; a credential collected already is not touched.
 *    await cancelPairing(owner) */
export async function cancelPairing(actor: ActorCtx): Promise<void> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  pending = null;
}

// ── The exchange, on the device ─────────────────────────────────────────────────────────────────────────────────────

/** A pull or a push carries a bundle, which may be large: it is bounded like a snapshot, not like a small call. */
const BUNDLE_TIMEOUT_MS = SNAPSHOT_TIMEOUT_MS;

/** The device's way to its centre: each step one call of callHub with the device's credential. A refusal arrives as the centre's code (`code`); no answer is
 *  `peer_unreachable` (callHub). */
function hubTransportOf(link: HubLink): HubTransport {
  const post = async <T>(step: "have" | "pull" | "push" | "chunks" | "chunks/give", json: unknown, timeoutMs?: number): Promise<T> => {
    const res = await callHub(link.hubUrl, `/api/peer/${step}`, { method: "POST", credential: link.credential, json, timeoutMs });
    const body = await res.json().catch(() => null) as { error?: unknown } | null;
    // the exchange reads only the code (it becomes the outcome, exchangeWithHub). A 5xx other than busy, whatever its body says, is the server failing for now,
    // not a refusal of this device (§2.5: backed off like no answer); so is an answer without a code, which no centre route gives (hubCall.ts centreCodeOf)
    // `unknownWords`: the words of the body the centre does not know, which the exchange reads to tell a centre older than its words (peerExchange.ts)
    if (res.status !== 200) throw Object.assign(refuse(409, centreCodeOf(res.status, body, "peer_unreachable"), `the server refused the ${step} (${res.status})`), { unknownWords: unknownWordsOf(res.status, body) });
    // a success whose body did not arrive whole (the time ran out while it streamed) is no answer either
    if (body === null) throw refuse(503, "peer_unreachable", `the server's answer to the ${step} did not arrive whole`);
    return body as T;
  };
  return {
    have: (ask) => post<HubHave>("have", ask),
    pull: (ask) => post<WirePage[]>("pull", ask, BUNDLE_TIMEOUT_MS),
    push: (ask) => post<Taken>("push", ask, BUNDLE_TIMEOUT_MS),
    chunks: (ask) => post<HistoryItem[]>("chunks", ask, BUNDLE_TIMEOUT_MS),
    giveChunks: (ask) => post<ChunksGiven>("chunks/give", ask, BUNDLE_TIMEOUT_MS),
    // without the credential: the centre no longer knows it (a public path, services/peerAdmission.ts centreNode)
    node: async () => {
      const res = await callHub(link.hubUrl, "/api/peer/node", { method: "GET" });
      const body = await res.json().catch(() => null) as { node?: unknown } | null;
      return res.ok && typeof body?.node === "string" ? body.node : null;
    },
  };
}

/** What this device keeps of its centre for the exchange, on its `hub` row: `turn` is the device's current turn code as it is, `turn_pending` the next one,
 *  written before the request that offers it is sent (services/peerExchange.ts HubRecords). Each write commits before it returns, under the workspace's event
 *  lock (withEventTransaction) like the row's other writes (collectOnce, joinHub); no event: the row is node-local (src/spine/syncClasses.json). */
const hubRowRecords: HubRecords = {
  read: async (): Promise<HubRecord | null> => {
    const row = await db.selectFrom("sync_peers").select(["peer_node", "own_node_at_pairing", "turn", "turn_pending", "duty_taken_at", "centre_exchange"]).where("peer_role", "=", "hub").executeTakeFirst();
    return row ? { hubNode: row.peer_node, ownNodeAtPairing: row.own_node_at_pairing, turn: row.turn, offered: row.turn_pending, duty: row.duty_taken_at !== null, centreExchange: row.centre_exchange } : null;
  },
  keepOffer: async (workspaceId, code) => { await writeHubRow(workspaceId, { turn_pending: code }); await keepWrites(); },
  keepTurn: (workspaceId, code) => writeHubRow(workspaceId, { turn: code, turn_pending: null }),
  note: (workspaceId, outcome) => noteOnHubRow(workspaceId, outcome),
  keepCentreExchange: (workspaceId, version) => writeHubRow(workspaceId, { centre_exchange: version }),
  keepStuck: (workspaceId, notes) => keepStuck(workspaceId, { hub: true }, notes),
};

/** Keep an exchange's outcome on the `hub` row: the last attempt, success or refusal code, and the schedule's next try and failures in a row
 *  (services/peerSchedule.ts scheduleAfter; `null`: a fault that was thrown, counted like no answer). One transaction, the row locked, so the count is read and
 *  written together. */
async function noteOnHubRow(workspaceId: string, outcome: ExchangeOutcome | null): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    const row = await db.selectFrom("sync_peers").select("failures").where("peer_role", "=", "hub").forUpdate().executeTakeFirst();
    if (!row) return;
    const now = new Date();
    const next = scheduleAfter(outcome, row.failures, now.getTime());
    // the owner's request to be removed (services/peerLetGo.ts letting_go_at) is called off by an exchange that goes through (still on the list) and by a
    // server restored since pairing (what it holds says nothing of what was sent); any other failure leaves it, the refusal kept as the server said it
    const callsOffLettingGo = outcome !== null && (outcome.done || HUB_RESTORED_CODES.has(outcome.code));
    // a success keeps how far the centre now holds this device's own writes (for what is not sent yet: services/peerSchedule.ts unsentOf)
    const result = outcome?.done
      ? { last_success_at: now, last_peer_have: JSON.stringify(heldOfOwn(outcome.centreHolds, await localNodeId())) }
      : { last_refusal_code: outcome ? keptRefusalCode(outcome) : "peer_unreachable", last_refusal_at: now };
    await db.updateTable("sync_peers").set({ last_attempt_at: now, ...result, ...(callsOffLettingGo ? { letting_go_at: null } : {}), next_try_at: next.nextTryAt, failures: next.failures }).where("peer_role", "=", "hub").execute();
  });
}

/** The `hub` row's columns the schedule and the screen read; null before a credential was collected. */
async function readScheduleRow(): Promise<(HubScheduleRow & { stuck_bundle: unknown; last_peer_have: unknown }) | null> {
  return (await db.selectFrom("sync_peers")
    .select(["joined_from", "last_success_at", "last_attempt_at", "last_refusal_code", "last_refusal_at", "next_try_at", "failures", "stuck_bundle", "last_peer_have"])
    .where("peer_role", "=", "hub").executeTakeFirst()) ?? null;
}

/** One write of the exchange columns of this device's `hub` row (hubRowRecords). */
async function writeHubRow(workspaceId: string, columns: HubRowColumns): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    await db.updateTable("sync_peers").set(columns).where("peer_role", "=", "hub").execute();
  });
}
type HubRowColumns = { turn?: string; turn_pending?: string | null; centre_exchange?: number | null };

/** What the owner's screen is told of an exchange: the outcome without its `detail`, which is for the log only (never shown). */
type ExchangeReport = Omit<Extract<ExchangeOutcome, { done: false }>, "detail"> | Omit<Extract<ExchangeOutcome, { done: true }>, "centreHolds">;

/**
 * POST /api/peer/hub/exchange: one exchange of this device with its centre, for the owner of this database (the manual 「現在同步」; batch 10 adds the
 * schedule and the screen). Refused before anything is sent when this device has not joined (`peer_not_joined`). A refusal of the exchange itself is not an
 * error of this call: it is the report (`done: false`, the step and the code), which the screen shows.
 *    const report = await exchangeNow(owner);   // { done: true, pulled: { stored: 2, … }, pushed: { stored: 1, … } }
 */
export async function exchangeNow(actor: ActorCtx): Promise<ExchangeReport> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  return reportOf(await runHubExchange(straight));
}

/** The browser version's 「現在同步」 (browser/worker.ts answers POST /api/peer/hub/exchange with this, outside its one queue): exchangeNow's report, its database
 *  steps each through that queue (as the schedule's), so the page's other requests go on while it waits for the centre. Only for a host whose one caller is
 *  the owner's own page: the worker answers nothing else, and its page is always signed in as the one person of its copy, its owner (browser/localSession.ts);
 *  a server never calls it.
 *    const report = await exchangeFromOwnPage(); */
export async function exchangeFromOwnPage(): Promise<ExchangeReport> {
  return reportOf(await runHubExchange(runOnHost));
}

function reportOf(outcome: ExchangeOutcome | null): ExchangeReport {
  if (!outcome) throw refuse(409, "peer_not_joined", "this computer has not joined a server yet");
  // what the centre holds is the device's own bookkeeping (the `hub` row), not the screen's
  if (outcome.done) { const { centreHolds: _held, ...report } = outcome; return report; }
  const { detail: _detail, ...report } = outcome;
  return report;
}

/** One exchange of this device with its centre, by hand or by the schedule; null when this device has not joined. Its outcome is kept on the `hub` row
 *  (hubRowRecords.note), and a refusal is logged with its detail (the log only). `run`: how its database steps run (StepRunner); the calls to the centre run
 *  between them, outside it. */
async function runHubExchange(run: StepRunner, heard?: (centreHas: Have) => void): Promise<ExchangeOutcome | null> {
  const link = await run(readHubLink);
  if (!link?.joined) return null;
  const outcome = await exchangeOver(link, run, heard);
  if (outcome.done) {
    try {
      await syncMediaWithHub(link.workspaceId, link.hubUrl, link.credential);
    } catch (error) {
      noteMediaSyncFailure(link.workspaceId, error);
      log.warn("peer", "the note exchange succeeded but media replication did not", { err: error });
    }
  }
  if (outcome.done && deviceRoomsAllowed()) await askServerRooms(link);
  if (!outcome.done) log.info("peer", "an exchange with the server stopped", { step: outcome.step, code: outcome.code, detail: outcome.detail });
  return outcome;
}

function exchangeOver(link: HubLink, run: StepRunner, heard?: (centreHas: Have) => void): Promise<ExchangeOutcome> {
  const hub = hubTransportOf(link);
  const exchange: ExchangeLink = { hub: { ...hub, have: async (ask) => { const answer = await hub.have(ask); heard?.(answer.have); return answer; } }, records: eachThrough(hubRowRecords, run), here: deviceThrough(link.workspaceId, run) };
  return exchangeWithHub(link.workspaceId, exchange);
}

/** One exchange of this device with its centre, and what the centre said it held as that exchange began (null when it was not this call's own link that asked:
 *  exchanges asked for together share one). Null outcome: not joined.
 *    const { outcome, centreHas } = await exchangeHearingCentre(runOnHost) */
export async function exchangeHearingCentre(run: StepRunner): Promise<{ outcome: ExchangeOutcome | null; centreHas: Have | null }> {
  let centreHas: Have | null = null;
  const outcome = await runHubExchange(run, (has) => { centreHas = has; });
  return { outcome, centreHas };
}

/** How long the first read waits to hear whether the server's rooms are open: it holds up the page's opening once. */
const ASK_ROOMS_MS = 1_500;

/** Whether the server's rooms are open to this device (the route exists only while its switch is on). Only an answer about this device changes it: no
 *  answer, or one that is the server failing for now (hubCall.ts centreRefused), keeps what was said before, and counts as closed when nothing was. */
async function askServerRooms(link: HubLink): Promise<void> {
  const res = await callHub(link.hubUrl, "/api/peer/collab/open", { method: "GET", credential: link.credential, timeoutMs: ASK_ROOMS_MS }).catch(() => null);
  if (res && (res.ok || centreRefused(res.status))) noteServerRooms(res.ok);
  else if (!serverRoomsAsked()) noteServerRooms(false);
}

/** The first time only: what bootstrap says of live editing (deviceRooms.ts roomsOffered) is then the server's word from the first page on. Every
 *  exchange asks again.
 *    await learnServerRooms(runOnHost) */
export async function learnServerRooms(run: StepRunner): Promise<void> {
  if (serverRoomsAsked() || !deviceRoomsAllowed()) return;
  const link = await run(readHubLink);
  if (link?.joined) await askServerRooms(link);
}

/** The centre's live-editing rooms (/api/peer/collab) as this joined device reaches them: its credential, its turn code and its exchanges stay in here
 *  (modules/collab/hubForward.ts is the caller). `path` is below /api/peer/collab. Each answers the centre's response whatever its status; no answer throws
 *  503 `peer_unreachable` (hubCall.ts). */
export type HubRooms = {
  /** One request under the device's current turn code, leaving it as it is. A code the centre calls stale is not held against the device: an exchange or a join
   *  may just have moved it, so it is read again and the request sent again. */
  request(path: string, init: { method: "GET" | "POST"; json?: unknown; headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response>;
  /** POST a join, which rotates the code as a step of an exchange does: the next code is kept before it is sent and offered again until a success comes back. */
  join(path: string, body: object): Promise<Response>;
  /** One exchange that begins after this call. Anything but "done": this device may not have what the centre holds; "refused": and will not
   *  get it until the owner does something (peerSchedule.ts lastsUntilTheOwnerActs). */
  exchange(): Promise<"done" | "not_yet" | "refused">;
};

/** Null while this device has not joined a server. `run`: how its database steps run (StepRunner); the calls to the centre run between them.
 *    const rooms = await hubRooms(); if (rooms) await rooms.request(`/notes/${id}/cursor`, { method: "POST", json: { client_id } }) */
export async function hubRooms(run: StepRunner = straight): Promise<HubRooms | null> {
  const link = await run(readHubLink);
  if (!link?.joined) return null;
  const records = eachThrough(hubRowRecords, run);
  const exchange = async (): Promise<"done" | "not_yet" | "refused"> => {
    try {
      const outcome = await exchangeOver(link, run);
      // what the exchange took is this device's only once its host keeps it (the browser version's save loop)
      if (outcome.done) await run(() => keepWrites());
      return outcome.done ? "done" : lastsUntilTheOwnerActs(outcome.code) ? "refused" : "not_yet";
    } catch (error) {
      log.warn("peer", "an exchange for a live-editing room failed", { err: error });
      return "not_yet";
    }
  };
  const send = (path: string, init: Parameters<HubRooms["request"]>[1], turn: string | null) => callHub(link.hubUrl, `/api/peer/collab${path}`, {
    ...init, credential: link.credential, headers: { ...init.headers, ...(turn === null ? {} : { "X-Onden-Peer-Turn": turn }) },
  });
  /** The answer as it came, and whether it says the code sent was not the current one. */
  const judged = async (res: Response) => {
    if (res.status !== 409) return { response: res, stale: false };
    const text = await res.text().catch(() => "");
    let code: unknown;
    try { code = (JSON.parse(text) as { error?: unknown }).error; } catch { /* not ours */ }
    return { response: new Response(text, res), stale: code === "peer_turn_stale" };
  };
  return {
    exchange,
    async request(path, init) {
      const under = async () => {
        const codes = (await records.read(link.workspaceId))!;
        const first = await judged(await send(path, init, codes.turn));
        // the centre took the offered code and its answer has not come back yet
        return first.stale && codes.offered !== null ? judged(await send(path, init, codes.offered)) : first;
      };
      const answer = await under();
      if (!answer.stale) return answer.response;
      // an exchange or a join is moving the code: this one waits its turn behind it and settles which code is current
      await exchange();
      return (await under()).response;
    },
    join: (path, body) => askInTurn(link.workspaceId, records,
      (turn) => callHub(link.hubUrl, `/api/peer/collab${path}`, { method: "POST", credential: link.credential, json: { ...body, ...turn } }),
      (response) => response.ok),
  };
}

/** The schedule of this device (services/peerSchedule.ts startPeerSchedule; server.ts starts it on a desktop's backend, browser/peerNode.ts on the browser
 *  version): the same exchange as 「現在同步」, the `hub` row, and this database's write counter. Its pass is not run through the host as a whole (the schedule's
 *  job is `ownSteps`): each database step is (runOnHost), and the calls to the centre run between them.
 *    startPeerSchedule(hubScheduleDeps) */
export const hubScheduleDeps: ScheduleDeps = {
  on: peerTransportOn,
  readRow: () => runOnHost(readScheduleRow),
  writeCounter: () => runOnHost(async () => writeCounterOf(await getWorkspaceId())),
  exchange: () => runHubExchange(runOnHost),
  noteFault: () => runOnHost(async () => noteOnHubRow((await readHubLink())?.workspaceId ?? await getWorkspaceId(), null)),
  now: () => Date.now(),
};
