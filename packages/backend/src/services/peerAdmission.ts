// The centre's half of admitting the owner's own devices (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.1, §3.8; batch 8). The device's half is
// services/peerJoin.ts; routes/peer.ts is a thin call of each.
//
//   requestPairing        a device asks, anonymously, to be admitted: one request, 10 minutes                       POST /api/peer/pair/request
//   readPairingRequest    the owner's page shows what the request says (never its six digits)                       GET  /api/peer/pair/:requestId
//   confirmPairing        the owner, with a fresh confirmation, admits the device                                   POST /api/peer/pair/:requestId/confirm
//   collectCredential     the device that holds the secret S takes its credential (again, while it is unused)       POST /api/peer/pair/collect
//   resolvePeerCredential a request's bearer → PeerCtx (app.ts)
//   requirePeer           a route that answers only a device's credential asks this first
//   peerSnapshot          a device that has not joined reads the whole workspace (the owner's stream, another gate) GET  /api/peer/snapshot
//   recordJoined          the device says it joined at the cut it was handed                                        POST /api/peer/joined
//   listMyDevices         the owner's list of devices, with what this centre saw of each last                       GET    /api/peer/devices
//   renameMyDevice        a device's name on that list                                                              PATCH  /api/peer/devices/:id
//   removeMyDevice        a device is lost: nothing it sends is taken any more (see the last section)               DELETE /api/peer/devices/:id
//
// WHAT A DEVICE CREDENTIAL IS: `ondp_` + 32 random bytes. Only its SHA-256 is stored (sync_peers.credential_hash); it is never logged, never in an event, never
// in a URL. It is not a person: it resolves to a PeerCtx, which no route that reads `actor` accepts (app.ts), and it reaches only /api/peer/*. It can read the
// whole workspace (a snapshot now, the exchange later), so it is handed only to a device the owner confirmed on a signed-in page with their password again.
//
// WHAT THE QR CODE CARRIES: the centre's address and the request id, never S. The request id alone collects nothing: collect needs S, whose hash only the
// request row holds. The six digits are worked out from the request id and that hash; only the device shows them, and the owner TYPES them on the phone, so
// a request the owner did not read off the device's screen cannot be admitted by pressing a button. Three wrong numbers void the request.
//
// A REQUEST THAT IS NOT OPEN answers one of three codes, to the owner's page and to the device that holds S (to anyone else every one is unknown):
//   peer_request_voided    three wrong numbers were typed for it                                     409
//   peer_request_expired   its 10 minutes ran out                                                     410
//   peer_request_unknown   no such request, it was confirmed already, or (collect) not this S         404
//
// Every refusal here changes nothing in the database (decided before the first write, or inside the one transaction that would write), except wrong six
// digits: that one counts the attempt on its request (sync_peer_requests.wrong_codes) and changes nothing else.

import { announceDeviceRevoked } from "./deviceRevoked.js";
import { dropUnfinishedPush } from "../spine/stampedImport.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { sql } from "kysely";
import { isUuid } from "@onden/markdown";
import { DEVICE_NAME_MAX, type PeerDevice } from "@onden/markdown/contract";
import { config } from "../config.js";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import { UnauthorizedError } from "../spine/actor.js";
import { AuthorityError, requireOwnerPerson, requirePerson } from "../spine/authority.js";
import { assertTablesCarried } from "../spine/carriedTables.js";
import { snapshotRows } from "../spine/snapshotSql.js";
import { CARRIED_LABELS } from "../spine/stampedMerge/index.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { admitSyncNode, revokeSyncNode } from "../spine/stampedImport.js";
import { isNodeId, localNodeId } from "../spine/stamps.js";
import { CodedStatusError, type RefusalStatus } from "../statusError.js";
import type { ActorCtx, PeerCtx } from "../types.js";
import { sha256Hex } from "../utils.js";
import { consumeFreshProof, issueFreshProof } from "./freshProof.js";
import { snapshotScopeFor } from "./readPolicy.js";
import { ownerOf } from "./receivedDerivation.js";
import { exportSnapshotStream } from "./stampedSnapshotStream.js";
import { getWorkspaceId } from "./workspaceId.js";
import { clientAddress } from "../authClientIp.js";
import { stuckTitles, type StuckBundle } from "./stuckBundle.js";

const CREDENTIAL_PREFIX = "ondp_";
const REQUEST_TTL_SECONDS = 10 * 60;
/** Open requests (not expired, not confirmed) the centre holds at once, and requests one address may make in REQUEST_TTL_SECONDS. The address is the one
 *  the proxy puts in X-Real-IP (authClientIp.ts clientAddress): behind `tailscale serve` it may be the same for every device, and then the 5 are shared. For
 *  the same reason there is no open limit per address (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.1 「已知限制」). */
const MAX_OPEN_REQUESTS = 3;
const MAX_REQUESTS_PER_ADDRESS = 5;
/** How many wrong six digits a request takes; the last of them voids it. */
const MAX_WRONG_CODES = 3;
export const PEER_KINDS = ["desktop", "browser", "server"] as const;
type PeerKind = (typeof PEER_KINDS)[number];

class PeerRefused extends CodedStatusError {}
const refuse = (status: RefusalStatus, code: string, message: string) => new PeerRefused(status, code, message);

/**
 * Refused (409 `code`) while this database's node id is one a restore kept instead of renewing (migration 224 `sync_restore_kept_node_id`: a row <=> the current
 * id was kept and the node has not joined again). The node id belongs to the whole database, and a restore writes the row only for the workspaces it held
 * (scripts/lib/renewNodeId.sql), so a row of ANY workspace stands for every workspace, a workspace made after the restore included. Such a node may number
 * writes that other nodes already hold under the same numbers with other content (spine/stampedMerge/README.md 「還原時保留了舊編號的節點不能交換」): it neither
 * exchanges (services/peerExchange.ts, both ends) nor, as a centre, takes a pairing request or serves the snapshot a device joins from.
 *   await assertIdRenewed("peer_hub_id_kept");
 */
export async function assertIdRenewed(code: "peer_hub_id_kept" | "peer_device_id_kept"): Promise<void> {
  const kept = await db.selectFrom("sync_restore_kept_node_id").select("kept_at").limit(1).executeTakeFirst();
  if (kept) throw refuse(409, code, "this node was restored from a backup and kept its old node id: it does not exchange until it is restored with a new one or joins again");
}
const unknownRequest = () => refuse(404, "peer_request_unknown", "no such pairing request");
const voidedRequest = () => refuse(409, "peer_request_voided", "three wrong numbers: this request is no longer good");
const expiredRequest = () => refuse(410, "peer_request_expired", "this request's 10 minutes ran out");
const requireOwner = (actor: ActorCtx) => requireOwnerPerson(actor, "peer_owner_only", "only the owner of the workspace adds devices");

// The switch (peerTransportOn) lives in peerTransportSwitch.ts, a leaf that services/dutyNode.ts reads without importing this file; re-exported here
// for every other caller.
export { peerTransportOn } from "./peerTransportSwitch.js";

/** Whether batches 1–6 of the permanent-delete redesign (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §7) are all merged. Before they were,
 *  devices must not exchange: the merge did not yet do everything the redesign asks (batch 4 clears what a delete ended and wires the rescue list, batches 5–6
 *  the rest), and the first device to join would exchange writes no later batch could take back. Batches 4, 5 and 6 are made at the same time and merge in no fixed order,
 *  so none of them flipped it: once all three were merged, a pull request of that one line did (2026-12-14, owner-approved, after 「放回那天的日記」 #2708,
 *  #2697's tests #2710 and #2633's fix #2712 reached sync/next; the follow-ups the owner accepted as not blocking are listed in §7). True does not switch the
 *  transport on: ONDEN_PEER_TRANSPORT decides (services/peerTransportSwitch.ts: on unless explicitly "0" or "off"; the owner decided on 2026-12-19 that production runs
 *  with it on, docs/agents/deploy.md). */
export const PERMANENT_DELETE_BATCHES_1_TO_6_MERGED = true;
/** The one way to start with the transport on before that mark: the two-process join test (peerJoinTwoProcess.integration.test.ts) sets it on its own throwaway
 *  databases (its device process runs with the desktop app's own production settings, so the variable's exact name and value are the gate). Never set it on a
 *  server or a device (docs/agents/deploy.md). */
export const UNFINISHED_TRANSPORT_TEST = { name: "ONDEN_PEER_TRANSPORT_UNFINISHED_TEST", value: "two-process-test" } as const;
/** Why the server must not start: the transport is switched on (ONDEN_PEER_TRANSPORT on, which is the default) before batches 1–6 of the permanent-delete redesign are all merged
 *  (`batchesIn`), outside the two-process test (`testRun`). Null when it may. server.ts stops on it before anything listens or migrates.
 *    transportStartProblem(peerTransportOn())   // null while off; the reason while on */
export function transportStartProblem(transportOn: boolean, batchesIn: boolean = PERMANENT_DELETE_BATCHES_1_TO_6_MERGED,
  testRun: boolean = config.is(UNFINISHED_TRANSPORT_TEST.name, UNFINISHED_TRANSPORT_TEST.value)): string | null {
  if (!transportOn || batchesIn || testRun) return null;
  return "ONDEN_PEER_TRANSPORT is on, but batches 1–6 of the permanent-delete redesign are not all merged: devices must not exchange yet. Switch it off.";
}

/** The six digits a device shows beside its QR code, which the owner types on the phone: worked out from the request id and the SHA-256 of the device's
 *  secret (the device works them out itself, the centre from the request row), so another request has other digits.
 *    pairingCode(requestId, sha256Hex(secret))   // "482913" */
export function pairingCode(requestId: string, secretHash: string): string {
  const n = BigInt(`0x${sha256Hex(`onden-pairing:${requestId}:${secretHash}`)}`) % 1_000_000n;
  return n.toString().padStart(6, "0");
}

const isHash = (text: string) => /^[0-9a-f]{64}$/.test(text);

/** Whether the digits the owner typed are the request's, compared in constant time (both are six ASCII digits; anything of another length is not). */
function sameCode(expected: string, typed: unknown): boolean {
  if (typeof typed !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(typed);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The node a request names must be new to this centre, or be the node this centre was built from (route A of §3.6). A joiner is an empty database whose
 *  node id was just made, so an id this centre already holds in sync_origins is another thing: this centre's own id from before a restore (`self-restore`), an
 *  origin a snapshot or another node brought, or a sender already admitted. Admitting it would raise an id no node uses any more to a sender, or (a
 *  `self-restore` row, which spine/stampedImport.ts admitSyncNode leaves as it is) answer "added" for a device whose every bundle is then refused as
 *  `bundle_unknown_sender`. Refused with 409 `peer_node_known`, before anything is written. Two ids already held pass:
 *    "new"      a device's own, admitted by an earlier confirmation whose credential was never used: that device asks again (it lost S, or its answer) and is
 *               paired again in place
 *    "rebuilt"  the node this centre's own join came from (sync_join done, `source_node`): the owner opened that device's snapshot file on this empty server
 *               (§3.6 route A), so the device holds this centre's notes already and pairs as joined, with no snapshot (`confirmPairing`). Its sync_origins
 *               row is the join's ('snapshot'), so its bundles are taken without admitting it again.
 *    const kind = await pairingKindOf(workspaceId, request.node)   // "new" | "rebuilt" */
async function pairingKindOf(workspaceId: string, node: string): Promise<"new" | "rebuilt"> {
  const known = await db.selectFrom("sync_origins").select("vouched_by").where("workspace_id", "=", workspaceId).where("origin", "=", node).executeTakeFirst();
  if (!known) return "new";
  if (known.vouched_by === "snapshot" && await builtFrom(workspaceId) === node) return "rebuilt";
  const unusedPairing = known.vouched_by === "admitted" && await db.selectFrom("sync_peers").select("id")
    .where("workspace_id", "=", workspaceId).where("peer_role", "=", "device").where("peer_node", "=", node)
    .where("credential_used_at", "is", null).where("revoked_at", "is", null).executeTakeFirst();
  if (!unusedPairing) throw refuse(409, "peer_node_known", "this server knows that device's id already; the device starts afresh");
  return "new";
}

/** The node this centre's workspace was filled from by a finished snapshot join (sync_join), or null when it was not. Reads only. */
async function builtFrom(workspaceId: string): Promise<string | null> {
  const join = await db.selectFrom("sync_join").select(["source_node", "state"]).where("workspace_id", "=", workspaceId).executeTakeFirst();
  return join?.state === "done" ? join.source_node : null;
}

type PairingRequestInput = { node: string; kind: PeerKind; name: string; secretHash: string };

/** The waiting request `node` itself made from `fromAddress`: a new one from it takes that one's place (the device shows only the newest). */
const sameAsker = (node: string, fromAddress: string | null) => sql<boolean>`(node = ${node} AND from_address IS NOT DISTINCT FROM ${fromAddress})`;
const isOpen = sql<boolean>`(confirmed_at IS NULL AND expires_at > now() AND wrong_codes < ${MAX_WRONG_CODES})`;

/** How many requests are open now (the one `node` is about to replace is not counted), and how many `fromAddress` made in the last REQUEST_TTL_SECONDS;
 *  refuses at either limit. Reads only. */
async function assertRoomForRequest(workspaceId: string, fromAddress: string | null, node: string): Promise<void> {
  const counts = (await sql<{ open: string; mine: string }>`
    SELECT count(*) FILTER (WHERE ${isOpen} AND NOT ${sameAsker(node, fromAddress)})::text AS open,
           count(*) FILTER (WHERE from_address IS NOT DISTINCT FROM ${fromAddress} AND created_at > now() - make_interval(secs => ${REQUEST_TTL_SECONDS}))::text AS mine
      FROM sync_peer_requests WHERE workspace_id = ${workspaceId}::uuid`.execute(db)).rows[0]!;
  if (Number(counts.open) >= MAX_OPEN_REQUESTS || Number(counts.mine) >= MAX_REQUESTS_PER_ADDRESS) {
    throw refuse(409, "peer_requests_full", "too many pairing requests are waiting: try again in a few minutes");
  }
}

/** Step 2 of §3.1, anonymous: a device asks to be admitted. Writes one request good for 10 minutes (by the database's clock) and answers its id, which the
 *  device puts in its QR code. Refused, with nothing written, when the input is not what a device sends (400), when this centre kept its node id at a restore (409
 *  `peer_hub_id_kept`, assertIdRenewed), when the node is this centre itself (409
 *  `peer_node_is_self`), when this centre knows the node already (409 `peer_node_known`, `pairingKindOf`; the node this centre was built from passes), or when this centre holds 3 open requests or the request's address (authClientIp.ts clientAddress of `headers`) made 5 in the last 10 minutes (409 `peer_requests_full`). A node asking again from the same address replaces its own open request, which then reads as run out. Those checks run
 *  once before the workspace's event lock is taken (a flood of requests does not queue behind it) and the limits again under it (two at once do not both pass).
 *    const { requestId, expiresInSeconds } = await requestPairing({ node, kind: "desktop", name: "辦公室的筆電", secretHash }, c.req.raw.headers) */
export async function requestPairing(input: PairingRequestInput, headers: Headers): Promise<{ requestId: string; expiresInSeconds: number }> {
  const fromAddress = clientAddress(headers);
  const name = input.name.trim();
  if (!isNodeId(input.node) || !PEER_KINDS.includes(input.kind) || name.length < 1 || name.length > DEVICE_NAME_MAX || !isHash(input.secretHash)) {
    throw refuse(400, "peer_request_malformed", `a pairing request names a node id, a kind, a name of 1 to ${DEVICE_NAME_MAX} characters and the SHA-256 of a secret`);
  }
  if (input.node === (await localNodeId().catch(() => null))) throw refuse(409, "peer_node_is_self", "this server is not paired with itself");
  await assertIdRenewed("peer_hub_id_kept");
  const workspaceId = await getWorkspaceId();
  await pairingKindOf(workspaceId, input.node);
  await assertRoomForRequest(workspaceId, fromAddress, input.node);
  return withEventTransaction(workspaceId, async () => {
    await assertRoomForRequest(workspaceId, fromAddress, input.node);
    await sql`UPDATE sync_peer_requests SET expires_at = now() WHERE workspace_id = ${workspaceId}::uuid AND ${sameAsker(input.node, fromAddress)} AND ${isOpen}`.execute(db);
    const row = await db.insertInto("sync_peer_requests")
      .values({ workspace_id: workspaceId, node: input.node, kind: input.kind, name, secret_hash: input.secretHash, from_address: fromAddress,
        expires_at: sql<Date>`now() + make_interval(secs => ${REQUEST_TTL_SECONDS})` })
      .returning("id").executeTakeFirstOrThrow();
    return { requestId: row.id, expiresInSeconds: REQUEST_TTL_SECONDS };
  });
}

type RequestRow = { id: string; node: string; kind: PeerKind; name: string; secret_hash: string; expires_in: number; made_ago: number; wrong_codes: number; confirmed: boolean; live: boolean };

/** The request `requestId` of this workspace as it is now; `lock` takes the row (FOR UPDATE) for the confirmation. Null for a malformed or unknown id. */
async function requestRow(workspaceId: string, requestId: string, lock: boolean): Promise<RequestRow | null> {
  if (!isUuid(requestId)) return null;
  return (await sql<RequestRow>`
    SELECT id::text, node, kind, name, secret_hash, ceil(extract(epoch FROM expires_at - now()))::int AS expires_in,
           floor(extract(epoch FROM now() - created_at))::int AS made_ago, wrong_codes,
           confirmed_at IS NOT NULL AS confirmed, expires_at > now() AS live
      FROM sync_peer_requests WHERE id = ${requestId}::uuid AND workspace_id = ${workspaceId}::uuid
      ${lock ? sql`FOR UPDATE` : sql``}`.execute(db)).rows[0] ?? null;
}

/** `row` while it is open; else the refusal that says why not (see the top). A voided request is said to be voided though its time ran out too. */
function requireOpen(row: RequestRow | null): RequestRow {
  if (!row || row.confirmed) throw unknownRequest();
  if (row.wrong_codes >= MAX_WRONG_CODES) throw voidedRequest();
  if (!row.live) throw expiredRequest();
  return row;
}

/** Step 4, for the owner's signed-in page: what the request says (the name and kind the device gave), how long ago it was made and how long it is good for,
 *  by the database's clock. How long ago is there so an owner sent a link to someone else's request can tell it is not the one they just started. Never its
 *  six digits (the owner reads them on the device and types them), its address or its node id. `rebuilt`: the device is the one this server was built from
 *  (§3.6 route A), so it is added as joined and takes no notes (the page words it so). A request that is not open answers why (see the top); 403 for anyone but
 *  the owner. Changes nothing.
 *    const { name, kind, madeSecondsAgo, expiresInSeconds } = await readPairingRequest(owner, requestId) */
export async function readPairingRequest(actor: ActorCtx, requestId: string): Promise<{ name: string; kind: PeerKind; madeSecondsAgo: number; expiresInSeconds: number; rebuilt: boolean }> {
  await requireOwner(actor);
  const workspaceId = await getWorkspaceId();
  const request = requireOpen(await requestRow(workspaceId, requestId, false));
  const rebuilt = await builtFrom(workspaceId) === request.node;
  return { name: request.name, kind: request.kind, madeSecondsAgo: Math.max(0, request.made_ago), expiresInSeconds: request.expires_in, rebuilt };
}

/** Assumption A6 (spine/carriedTables.ts), asked before a device is admitted, before it is handed a snapshot, and inside every pull and push of the exchange
 *  (services/peerExchange.ts peerCentre). */
export async function assertJoinable(): Promise<void> {
  await assertTablesCarried();
}

/** Step 5: the owner admits the device the request names. `code` is the six digits the owner typed, read off the device's screen. All of it runs in one
 *  transaction under the workspace's event lock, with the request row locked, so attempts at once are taken one after another:
 *    1. the request must be open (see the top); a voided one is not compared again
 *    2. the digits are compared; other digits count one wrong attempt (the third voids the request) and that count is committed while the confirmation is
 *       refused: 409 `peer_code_mismatch`, or `peer_request_voided` for the attempt that voided it. At most MAX_WRONG_CODES comparisons fail per request.
 *    3. A6 (`peer_assumption_tables`), a node already paired and used (`peer_already_paired`), and a node this centre knows otherwise (`peer_node_known`,
 *       `pairingKindOf`: asked again here, as the request may have been made before the id came to be known)
 *    4. the fresh confirmation (purpose `admit_node`) is spent, so wrong digits or a refusal above never use it up
 *    5. the node is admitted as a sender (spine/stampedImport.ts admitSyncNode, the one way a node becomes one), its sync_peers row is written with a credential
 *       hash nobody holds (collect makes the credential), and the request is marked confirmed. A device paired before whose credential was never used is paired
 *       again in place (its old row is replaced). The device this centre was built from (§3.6 route A, `pairingKindOf` "rebuilt") is not admitted again (it is
 *       the join's source already) and its row is written joined: it takes no snapshot.
 *    await confirmPairing(owner, requestId, "482913", c.req.header(FRESH_PROOF_HEADER)) */
export async function confirmPairing(actor: ActorCtx, requestId: string, code: string, freshProofTicket: string | null | undefined): Promise<{ name: string; kind: PeerKind }> {
  await requireOwner(actor);
  // a request made before a restore that kept the id is in the restored database too
  await assertIdRenewed("peer_hub_id_kept");
  const workspaceId = await getWorkspaceId();
  const outcome = await withEventTransaction(workspaceId, async (): Promise<{ admitted: RequestRow } | { wrong: PeerRefused }> => {
    const request = requireOpen(await requestRow(workspaceId, requestId, true));
    if (!sameCode(pairingCode(request.id, request.secret_hash), code)) {
      const counted = await db.updateTable("sync_peer_requests").set({ wrong_codes: sql<number>`wrong_codes + 1` })
        .where("id", "=", request.id).returning("wrong_codes").executeTakeFirstOrThrow();
      return { wrong: counted.wrong_codes >= MAX_WRONG_CODES ? voidedRequest() : refuse(409, "peer_code_mismatch", "the six digits are not the ones the device shows") };
    }
    const paired = await db.selectFrom("sync_peers").select(["credential_used_at", "revoked_at"])
      .where("workspace_id", "=", workspaceId).where("peer_role", "=", "device").where("peer_node", "=", request.node).executeTakeFirst();
    if (paired && (paired.credential_used_at !== null || paired.revoked_at !== null)) {
      throw refuse(409, "peer_already_paired", "this device was added before; to add it again it starts afresh");
    }
    const pairing = await pairingKindOf(workspaceId, request.node);
    await assertJoinable();
    await consumeFreshProof(actor, "admit_node", freshProofTicket);
    const own = await localNodeId();
    // a device this centre was built from holds its notes already: no snapshot, joined at cut 0 (it lacks no write this centre made: A3 asks nothing of it),
    // and its bundles are the join source's, taken without admitting it again. It holds every label this centre carries now (the centre was made from it),
    // so those are its served labels: a label a later version carries is realigned with it like with any device (services/labelRealign.ts), not taken as held
    const joined = pairing === "rebuilt"
      ? { joined_cut: "0", joined_from: request.node, served_labels: [...CARRIED_LABELS] }
      : { joined_cut: null, joined_from: null, served_labels: null };
    if (pairing === "new") await admitSyncNode(workspaceId, request.node);
    // a hash nobody holds: the device's first collect replaces it with the hash of the credential it is handed
    const unheld = sha256Hex(randomBytes(32).toString("base64url"));
    const peer = await db.insertInto("sync_peers")
      .values({ workspace_id: workspaceId, peer_role: "device", peer_node: request.node, own_node_at_pairing: own, name: request.name, kind: request.kind, credential_hash: unheld, ...joined })
      .onConflict((oc) => oc.columns(["workspace_id", "peer_role", "peer_node"]).doUpdateSet({ own_node_at_pairing: own, name: request.name, kind: request.kind, credential_hash: unheld, served_cut: null, ...joined }))
      .returning("id").executeTakeFirstOrThrow();
    await db.updateTable("sync_peer_requests").set({ confirmed_at: sql<Date>`now()`, confirmed_by: actor.id, peer_id: peer.id }).where("id", "=", request.id).execute();
    return { admitted: request };
  });
  if ("wrong" in outcome) throw outcome.wrong;
  log.info("peer", "the owner added a device", { workspaceId, actorId: actor.id });
  return { name: outcome.admitted.name, kind: outcome.admitted.kind };
}

/** Step 6, anonymous: the device that holds S takes its credential once the owner confirmed. Each call makes a NEW credential and stores only its hash, so a
 *  credential whose answer was lost is collected again and the lost one opens nothing. Refused once the credential was first used (409
 *  `peer_credential_used`), while the owner has not confirmed (409 `peer_not_confirmed`), for a voided or expired request (see the top), and as an unknown
 *  request (404) for a wrong S or an unknown id: a photographed QR code (the id without S) learns nothing.
 *  `rebuilt`: the device is the one this centre was built from and is added as joined (`confirmPairing`); the device then takes no snapshot.
 *    const { credential, hubNode, workspaceId, rebuilt } = await collectCredential(requestId, secret) */
export async function collectCredential(requestId: string, secret: string): Promise<{ credential: string; hubNode: string; workspaceId: string; rebuilt: boolean }> {
  if (!isUuid(requestId) || typeof secret !== "string" || secret.length < 32 || secret.length > 256) throw unknownRequest();
  const workspaceId = await getWorkspaceId();
  // under the workspace's event lock, as confirmPairing writes the row: a collect and a confirmation at once are taken one after the other
  return withEventTransaction(workspaceId, async () => {
    const row = (await sql<{ peer_id: string | null; confirmed: boolean; live: boolean; wrong_codes: number }>`
      SELECT peer_id::text, confirmed_at IS NOT NULL AS confirmed, expires_at > now() AS live, wrong_codes FROM sync_peer_requests
       WHERE id = ${requestId}::uuid AND workspace_id = ${workspaceId}::uuid AND secret_hash = ${sha256Hex(secret)} FOR UPDATE`.execute(db)).rows[0];
    if (!row) throw unknownRequest();
    if (!row.confirmed && row.wrong_codes >= MAX_WRONG_CODES) throw voidedRequest();
    if (!row.live) throw expiredRequest();
    if (!row.confirmed || !row.peer_id) throw refuse(409, "peer_not_confirmed", "the owner has not added this device yet");
    const credential = CREDENTIAL_PREFIX + randomBytes(32).toString("base64url");
    const updated = await db.updateTable("sync_peers").set({ credential_hash: sha256Hex(credential) })
      .where("id", "=", row.peer_id).where("credential_used_at", "is", null).where("revoked_at", "is", null).returning(["peer_node", "joined_from"]).executeTakeFirst();
    if (!updated) throw refuse(409, "peer_credential_used", "this device's credential was used already; to add it again it starts afresh");
    return { credential, hubNode: await localNodeId(), workspaceId, rebuilt: updated.joined_from === updated.peer_node };
  });
}

/** app.ts: a bearer that is a device credential of this workspace → its PeerCtx; null for any other text and for a removed device. Changes nothing (the
 *  first USE is recorded where it is used, `joinablePeer`).
 *    const peer = bearer.startsWith("ondp_") ? await resolvePeerCredential(bearer) : null */
export async function resolvePeerCredential(bearer: string): Promise<PeerCtx | null> {
  if (!bearer.startsWith(CREDENTIAL_PREFIX)) return null;
  const workspaceId = await getWorkspaceId();
  const row = await db.selectFrom("sync_peers").select(["id", "peer_node"])
    .where("credential_hash", "=", sha256Hex(bearer)).where("peer_role", "=", "device").where("workspace_id", "=", workspaceId).where("revoked_at", "is", null)
    .executeTakeFirst();
  return row ? { kind: "peer", peerId: row.id, peerNode: row.peer_node, workspaceId } : null;
}

/** app.ts, for a bearer resolvePeerCredential refused: it is the credential a removed device held. Only its holder can ask this; it opens nothing. A server that
 *  does not know a credential at all says nothing of the kind (services/peerLetGo.ts erases a copy only on this answer).
 *    const removed = await removedPeerCredential(bearer);   // then app.ts answers `peer_revoked` */
export async function removedPeerCredential(bearer: string): Promise<boolean> {
  if (!bearer.startsWith(CREDENTIAL_PREFIX)) return false;
  return !!(await db.selectFrom("sync_peers").select("id")
    .where("removed_credential_hash", "=", sha256Hex(bearer)).where("peer_role", "=", "device").where("workspace_id", "=", await getWorkspaceId()).where("revoked_at", "is not", null)
    .executeTakeFirst());
}

/** A route that answers only a device's credential calls this first. Nothing presented: 401. A token or a temporary session: requirePerson's refusal (403),
 *  as every route a person alone may use answers them. A signed-in person: 403 `peer_device`, a person is not a device.
 *    const peer = requirePeer(c.get("peer"), c.get("actor")) */
export function requirePeer(peer: PeerCtx | null | undefined, actor: ActorCtx | null | undefined): PeerCtx {
  if (peer) return peer;
  if (!actor) throw new UnauthorizedError();
  requirePerson(actor, "peer_device");
  throw new AuthorityError("peer_device", "this answers only a device the owner added");
}

type PeerRow = { joined_cut: string | null; own_node_at_pairing: string; served_cut: string | null };

/** The device's row, locked, while it may still join: not removed, paired with this centre as it is now (a centre restored since has another node id:
 *  `peer_hub_restored`), not joined yet (`peer_already_joined`). Reads only; its callers write, in the same transaction under the workspace's event lock,
 *  the first use of the credential (FIRST_USE): collect is refused from then on. */
async function joinablePeer(peer: PeerCtx): Promise<PeerRow> {
  const row = (await sql<PeerRow>`SELECT joined_cut::text, own_node_at_pairing, served_cut::text FROM sync_peers
                                   WHERE id = ${peer.peerId}::uuid AND revoked_at IS NULL FOR UPDATE`.execute(db)).rows[0];
  if (!row) throw new UnauthorizedError();
  if (row.own_node_at_pairing !== (await localNodeId())) throw refuse(409, "peer_hub_restored", "this server was restored since the device was added; the device joins again");
  if (row.joined_cut !== null) throw refuse(409, "peer_already_joined", "this device has joined already");
  return row;
}

/** The credential's first use, kept as it was on every later one. */
const FIRST_USE = { credential_used_at: sql<Date>`COALESCE(credential_used_at, now())` };

/** A2: the workspace's owner is its only person (an unclaimed invitation is a person; an AI helper or a temporary session is not). Nothing of the workspace leaves
 *  for a device while another is in it, not even the ids of what they deleted: asked before the snapshot (`peerSnapshot`) and by every step of the exchange
 *  and its attachments (services/peerExchange.ts).
 *    await assertOnlyPerson(workspaceId, owner) */
export async function assertOnlyPerson(workspaceId: string, owner: ActorCtx): Promise<void> {
  const another = await db.selectFrom("actors").select("id").where("workspace_id", "=", workspaceId).where("type", "=", "human").where("id", "<>", owner.id).limit(1).executeTakeFirst();
  if (another) throw refuse(409, "peer_assumption_members", "another person (or an invitation to one) is in this workspace");
}

/** Whether the owner is the workspace's only person, as a question (assertOnlyPerson's rule): a browser asks before it starts keeping its own copy. */
export async function isOnlyPerson(workspaceId: string, owner: ActorCtx): Promise<boolean> {
  return assertOnlyPerson(workspaceId, owner).then(() => true, (error: unknown) => {
    if (error instanceof CodedStatusError && error.code === "peer_assumption_members") return false;
    throw error;
  });
}

/** A1 at the join refused: these live spaces of the workspace are outside what its owner reads, so the owner's snapshot would leave them out. The code is the
 *  one the exchange uses for the same case (`peer_assumption_scope`); the answer carries the space ids (`spaces`) for the screen to name them, never to show. */
export class PeerScopeRefused extends CodedStatusError {
  constructor(readonly spaces: string[]) {
    super(409, "peer_assumption_scope", `the owner does not read ${spaces.length} space(s) of this workspace, so a copy of it would leave them out`);
  }
}

/** A1 (§4.1) as a join needs it: every live shared space of the workspace is one `owner`'s snapshot reads (services/readPolicy.ts snapshotScopeFor, the rule
 *  the read itself uses: the system space is the owner's by that rule, not by membership). Another person's own space is not asked here: that person is A2's
 *  matter, which the exchange checks before every step and which stops it until they leave (owner's decision 8 of the proposal). Reads only; run inside the
 *  snapshot's own read (the gate's `check`), it judges the very state the device is handed.
 *    await assertOwnerReadsEverySpace(workspaceId, owner) */
async function assertOwnerReadsEverySpace(workspaceId: string, owner: ActorCtx): Promise<void> {
  const live = (await db.selectFrom("spaces").select("id").where("workspace_id", "=", workspaceId).where("deleted_at", "is", null).where("kind", "<>", "personal")
    .execute()).map((s) => s.id);
  if (live.length === 0) return;
  // the read rule's text takes the workspace as $1, as every snapshot read hands it; the ids go as one array literal
  const params: unknown[] = [workspaceId, `{${live.join(",")}}`];
  const readable = (await snapshotScopeFor(owner))(params).space("s.id");
  const read = new Set((await snapshotRows<{ id: string }>(`SELECT s.id::text FROM spaces s WHERE s.id = ANY($2::uuid[]) AND (${readable})`, params)).rows.map((r) => r.id));
  const outside = live.filter((id) => !read.has(id)).sort();
  if (outside.length > 0) throw new PeerScopeRefused(outside);
}

/** GET /api/peer/snapshot: the whole workspace for a device that has not joined yet, through the owner's own stream (services/stampedSnapshotStream.ts), read
 *  as the workspace's owner; only the gate differs. Refused before anything is read when this centre kept its node id at a restore (`peer_hub_id_kept`), when A6 does not hold, when another person is in the
 *  workspace (A2) or the owner does not read every space (A1, `PeerScopeRefused`; both asked first, and again inside the read itself), or when the device may not join (`joinablePeer`). A device may read it again until it
 *  says it joined (a join cut midway starts again); each stream that reaches its end records its cut, which `recordJoined` then requires.
 *    return new Response(await peerSnapshot(requirePeer(c.get("peer"), c.get("actor")))) */
export async function peerSnapshot(peer: PeerCtx): Promise<ReadableStream<Uint8Array>> {
  await assertIdRenewed("peer_hub_id_kept");
  await assertJoinable();
  const owner = await ownerOf(peer.workspaceId);
  // A2 before A1, as in the exchange: "another person" is the reason the owner can act on
  const assertMayLeave = async (reader: ActorCtx) => {
    await assertOnlyPerson(peer.workspaceId, reader);
    await assertOwnerReadsEverySpace(peer.workspaceId, reader);
  };
  await assertMayLeave(owner);
  return exportSnapshotStream(owner, peer.workspaceId, {
    spend: () => withEventTransaction(peer.workspaceId, async () => {
      await joinablePeer(peer);
      await db.updateTable("sync_peers").set(FIRST_USE).where("id", "=", peer.peerId).execute();
    }),
    check: assertMayLeave,
    served: (cut) => withEventTransaction(peer.workspaceId, async () => {
      // the labels this snapshot carried, kept with its cut (migration 299): once the device joins at this cut, A3 asks each of them (services/peerExchange.ts)
      await db.updateTable("sync_peers").set({ served_cut: String(cut), served_labels: [...CARRIED_LABELS] }).where("id", "=", peer.peerId).where("joined_cut", "is", null).execute();
    }),
    reader: "an added device",
  });
}

/** POST /api/peer/joined: the device finished its join at `cut`, which must be the cut of the last snapshot handed to it (`peer_cut_unknown` otherwise: a
 *  device may not say it holds what it was not sent). Records joined_cut and joined_from (this centre); from then the snapshot route refuses the device.
 *  The same cut told again once it is recorded is answered as done and changes nothing: the device did not hear the first answer (it stopped, or the answer
 *  was lost). Another cut after the join is `peer_already_joined`.
 *    await recordJoined(peer, 1042) */
export async function recordJoined(peer: PeerCtx, cut: number): Promise<void> {
  const recorded = await withEventTransaction(peer.workspaceId, async () => {
    const done = (await sql<{ joined_cut: string | null; joined_from: string | null }>`SELECT joined_cut::text, joined_from FROM sync_peers
                                                                                     WHERE id = ${peer.peerId}::uuid AND revoked_at IS NULL FOR UPDATE`.execute(db)).rows[0];
    if (done && done.joined_cut !== null && Number(done.joined_cut) === cut && done.joined_from === (await localNodeId())) return false;
    const row = await joinablePeer(peer);
    if (!Number.isSafeInteger(cut) || row.served_cut === null || Number(row.served_cut) !== cut) {
      throw refuse(409, "peer_cut_unknown", "this is not the cut of the snapshot this device was given");
    }
    await db.updateTable("sync_peers").set({ ...FIRST_USE, joined_cut: String(cut), joined_from: await localNodeId() }).where("id", "=", peer.peerId).execute();
    return true;
  });
  if (recorded) log.info("peer", "an added device finished joining", { workspaceId: peer.workspaceId });
}

// ── The owner's list of devices (batch 10) ───────────────────────────────────────────────────────────────────────────
// Settings › My devices on the server's page (§3.5, §5.2): the workspace owner's sign-in only.
// REMOVING IS FINAL FOR THAT DEVICE'S NODE ID. Its row keeps `revoked_at` (resolvePeerCredential then refuses its credential: 401), its credential hash is
// replaced by one nobody holds, and its sync_origins row says 'revoked' (spine/stampedImport.ts revokeSyncNode: applyChangeBundle refuses its bundles whatever
// way they come). Nothing it wrote before is taken back: it stays in the workspace like every write. The same id is never admitted again; the device comes back
// by joining again from an empty database, which takes a new node id (§3.5). Removing asks no fresh confirmation: it only takes access away.
// THE SAME LOCK AS AN EXCHANGE: the removal runs under the workspace's event lock, which a push takes too (services/peerExchange.ts takePush), so a push is either
// taken before the removal commits or refused after it, never half.
// What the list says of each device is read off its row only (no call to the device: the centre never calls a device, §2.1). The screen words it; no id, code
// or time in milliseconds reaches the page (decisions/ui-no-technical-details.md): `id` is only the handle of the rename and remove buttons.

const unknownDevice = () => refuse(404, "peer_device_unknown", "no such device among the owner's devices");

/**
 * Where a device stands, as the centre last saw it (the screen has one sentence for each, §5.1):
 *   joining     added on the phone, has not finished taking the notes
 *   synced      its last step with the centre went through (`lastSyncAt`)
 *   refused     its last step was refused (`refusal`: the code, for the screen to choose its sentence; never shown)
 *   two_copies  two copies of it were seen, or one rolled back (§3.7); every step is refused until it joins again
 *   restored    this server was restored from a backup after the device was added (§3.6); the device joins again
 */
type DeviceStanding = PeerDevice["standing"];

type DeviceRow = {
  id: string; name: string; kind: string; joined_cut: string | null; own_node_at_pairing: string; clone_suspected_at: Date | null;
  last_success_at: Date | null; last_refusal_code: string | null; last_refusal_at: Date | null;
};

/** One device's standing from its row; `ownNode` is this centre's node id now. Pure. */
function standingOf(row: DeviceRow, ownNode: string): DeviceStanding {
  if (row.own_node_at_pairing !== ownNode) return "restored";
  if (row.clone_suspected_at !== null) return "two_copies";
  if (row.joined_cut === null) return "joining";
  const refusedLast = row.last_refusal_at !== null && row.last_refusal_code !== null && (row.last_success_at === null || row.last_refusal_at > row.last_success_at);
  return refusedLast ? "refused" : "synced";
}

const LIST_COLUMNS = ["id", "name", "kind", "joined_cut", "own_node_at_pairing", "clone_suspected_at", "last_success_at", "last_refusal_code", "last_refusal_at", "stuck_bundle"] as const;

/** The devices the owner added and has not removed, oldest first. Changes nothing.
 *    const devices = await listMyDevices(owner)   // [{ id, name: "辦公室的筆電", kind: "desktop", standing: "synced", lastSyncAt: "2026-12-07T…", refusal: null }] */
export async function listMyDevices(actor: ActorCtx): Promise<PeerDevice[]> {
  await requireOwner(actor);
  const workspaceId = await getWorkspaceId();
  const [rows, ownNode] = await Promise.all([
    db.selectFrom("sync_peers").select(LIST_COLUMNS).where("workspace_id", "=", workspaceId).where("peer_role", "=", "device").where("revoked_at", "is", null)
      .orderBy("created_at").orderBy("id").execute(),
    localNodeId(),
  ]);
  return Promise.all(rows.map(async (row) => {
    const standing = standingOf(row, ownNode);
    return {
      id: row.id, name: row.name, kind: row.kind as PeerDevice["kind"], standing, lastSyncAt: row.last_success_at?.toISOString() ?? null,
      refusal: standing === "refused" ? row.last_refusal_code : null,
      // the notes only while the last refusal is the derivation's (a later refusal of another kind is what the list says then)
      stuckOn: standing === "refused" && row.last_refusal_code === "bundle_derivation_failed" ? await stuckTitles(actor, workspaceId, row.stuck_bundle as StuckBundle | null) : null,
    };
  }));
}

/** Give device `id` the name `name` (trimmed, 1 to DEVICE_NAME_MAX characters: 400 `peer_device_name` otherwise). A removed or unknown device is 404.
 *    await renameMyDevice(owner, id, "家裡的電腦") */
export async function renameMyDevice(actor: ActorCtx, id: string, name: string): Promise<{ name: string }> {
  await requireOwner(actor);
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > DEVICE_NAME_MAX) throw refuse(400, "peer_device_name", `a device's name is 1 to ${DEVICE_NAME_MAX} characters`);
  const workspaceId = await getWorkspaceId();
  // under the workspace's event lock, like every write of sync_peers
  const renamed = await withEventTransaction(workspaceId, () => db.updateTable("sync_peers").set({ name: trimmed })
    .where("id", "=", id).where("workspace_id", "=", workspaceId).where("peer_role", "=", "device").where("revoked_at", "is", null)
    .returning("id").executeTakeFirst());
  if (!renamed) throw unknownDevice();
  return { name: trimmed };
}

/** Remove device `id` (see the top). Removing one that is removed already answers the same and changes nothing (the answer to the first may have been lost);
 *  an id that was never one of the owner's devices is 404.
 *    await removeMyDevice(owner, id)   // { removed: true } */
export async function removeMyDevice(actor: ActorCtx, id: string): Promise<{ removed: true }> {
  await requireOwner(actor);
  const workspaceId = await getWorkspaceId();
  await withEventTransaction(workspaceId, async () => {
    const row = await db.selectFrom("sync_peers").select(["peer_node", "revoked_at"])
      .where("id", "=", id).where("workspace_id", "=", workspaceId).where("peer_role", "=", "device").forUpdate().executeTakeFirst();
    if (!row) throw unknownDevice();
    if (row.revoked_at !== null) return;
    await revokeDevice(workspaceId, id, row.peer_node);
  });
  log.info("peer", "the owner removed a device", { workspaceId, actorId: actor.id });
  return { removed: true };
}

// ── The same list, asked by one of the owner's devices (docs/architecture/proposals/local-node-account-mode-2026-12-07.md §10, question 2) ──────────────
// Once every client is a device there is no signed-in page of the server left to remove a lost phone from. A device asks for the owner with its credential:
// the list (names and where each stands, never a credential) on the credential alone; removing one only with the owner's password of THIS server, checked
// the way every fresh confirmation is (services/freshProof.ts: counted, locked after wrong ones), so a device credential taken off a lost phone cannot remove
// the owner's other devices. The device's backend forwards the owner's typed password and keeps nothing (services/peerJoin.ts hubDevices).
// Two things are new with it: the device credential alone reads the names and standings of all the owner's devices (before, only the owner's sign-in did);
// and wrong passwords sent with it count against the owner's confirmations (services/freshProof.ts: counted per person, whatever the purpose), so whoever
// holds a lost device's credential can lock the owner's fresh confirmations for a while — the owner removes that device on this server's page, signed in.

/** The owner's devices, as one of them asks (its credential: `peer`).
 *    const devices = await listMyDevicesForDevice(peer) */
export async function listMyDevicesForDevice(peer: PeerCtx): Promise<PeerDevice[]> {
  const devices = await listMyDevices(await ownerOf(peer.workspaceId));
  return devices.map((device) => (device.id === peer.peerId ? { ...device, self: true as const } : device));
}

/** Remove device `id` for the owner, as one of their devices asks: `password` is the owner's password on this server (a wrong one is 403
 *  `fresh_proof_wrong_password`, several lock it: `fresh_proof_locked`; nothing is removed). Removing the asking device itself is allowed: the owner chose it.
 *    await removeMyDeviceForDevice(peer, id, typedPassword)   // { removed: true } */
export async function removeMyDeviceForDevice(peer: PeerCtx, id: string, password: string): Promise<{ removed: true }> {
  const owner = await ownerOf(peer.workspaceId);
  // an id that is no device of the owner's is refused before the password is checked: no attempt is counted for it (the list is the credential's to read anyway)
  const known = await db.selectFrom("sync_peers").select("id").where("id", "=", id).where("workspace_id", "=", peer.workspaceId).where("peer_role", "=", "device").executeTakeFirst();
  if (!known) throw unknownDevice();
  const { ticket } = await issueFreshProof(owner, "remove_device", { kind: "password", password });
  await consumeFreshProof(owner, "remove_device", ticket);
  return removeMyDevice(owner, id);
}

/** Remove one device row (see the top): its credential opens nothing, and its node's bundles are refused. Under the workspace's event lock. */
async function revokeDevice(workspaceId: string, id: string, peerNode: string): Promise<void> {
  // a hash nobody holds: the credential the device has opens nothing, even to a check that forgot revoked_at
  // (the SET reads the row as it was, so removed_credential_hash keeps the hash the device presents: removedPeerCredential)
  await db.updateTable("sync_peers").set((eb) => ({ revoked_at: new Date(), removed_credential_hash: eb.ref("credential_hash"), credential_hash: sha256Hex(randomBytes(32).toString("base64url")) }))
    .where("id", "=", id).execute();
  await revokeSyncNode(workspaceId, peerNode);
  // a push of its still waiting for further requests would hold other devices at `peer_busy`: its next request is 401 and never reaches the push to clear it
  await dropUnfinishedPush(workspaceId, peerNode);
  announceDeviceRevoked(workspaceId, peerNode);
}

/**
 * The workspace changed hands (services/ownerTransfer.ts): every device the previous owner added is removed, as removeMyDevice removes one. A workspace's
 * devices are its owner's own (§3.5), and the owner is each node's own column (test/carriedColumns.integration.test.ts PER_NODE): a device that went on
 * exchanging would hold the previous owner for ever. The new owner adds their own devices. Inside the transfer's transaction (the event lock held).
 * Returns how many were removed.
 *   await removeDevicesOfPreviousOwner(workspaceId)
 */
export async function removeDevicesOfPreviousOwner(workspaceId: string): Promise<number> {
  const rows = await db.selectFrom("sync_peers").select(["id", "peer_node"])
    .where("workspace_id", "=", workspaceId).where("peer_role", "=", "device").where("revoked_at", "is", null).forUpdate().execute();
  for (const row of rows) await revokeDevice(workspaceId, row.id, row.peer_node);
  return rows.length;
}

/** Whether this database is a device that joined a centre (it holds a `hub` row): the owner a device holds is the one it joined under, so the workspace is
 *  handed over on the centre only (services/ownerTransfer.ts). */
export async function joinedACentre(workspaceId: string): Promise<boolean> {
  return !!(await db.selectFrom("sync_peers").select("id").where("workspace_id", "=", workspaceId).where("peer_role", "=", "hub").executeTakeFirst());
}

// ── Restored centres (batch 10, second part; §3.6) ───────────────────────────────────────────────────────────────────

/** GET /api/peer/node, a public path while the switch is on: this centre's node id now (null before its first write). A device asks it only after the centre
 *  stopped accepting its credential (401, services/peerExchange.ts CREDENTIAL_REFUSED): the same id as at pairing means the device was removed; another id means
 *  the centre was restored from a backup (a restore always takes a new id, scripts/restore.sh), possibly one older than the pairing, which holds no row of the
 *  device. The id names this server among the owner's nodes; it opens nothing (a credential does) and pair/request is public on the same network already.
 *    return c.json({ node: await centreNode() }) */
export async function centreNode(): Promise<string | null> {
  return localNodeId().catch(() => null);
}

/** On a device that pairs as joined (§3.6 route A, services/peerJoin.ts collectOnce): admit the centre `hubNode` as a sender of this device's workspace. A
 *  centre this device was joined to by a snapshot is the join's source ('snapshot'); a centre rebuilt from this device's own snapshot file is not, and without
 *  this every bundle it sends would be refused as `bundle_unknown_sender`. The caller runs it in the transaction that writes the new `hub` row, under the
 *  workspace's event lock. spine/stampedImport.ts admitSyncNode is the one way a node becomes a sender; this file is where admitting is done.
 *    await admitRebuiltHub(workspaceId, hubNode) */
export async function admitRebuiltHub(workspaceId: string, hubNode: string): Promise<void> {
  await admitSyncNode(workspaceId, hubNode);
}
