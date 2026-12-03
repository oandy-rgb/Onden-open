// The device's half of joining the owner's devices (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.1, §3.2; batch 8). The centre's half is
// services/peerAdmission.ts. The desktop's join screen calls these through routes/peer.ts (/api/peer/hub/*), signed in as the owner of this database.
//
//   joinScreenState   what the screen shows: nothing started, waiting for the phone (QR text, six digits), added (ready to take the notes), joined
//   startPairing      the owner typed the centre's address: make S, ask the centre for a request, show its QR code and digits
//   collectOnce       ask the centre once whether the owner confirmed on the phone; when yes, keep the credential (the `hub` row)
//   joinHub           take the centre's snapshot into this empty database and tell the centre the cut
//   cancelPairing     forget the pairing that is waiting (S is gone; the request runs out on the centre)
//   readHubLink       this device's centre and credential, for the exchange (batch 9)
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
import { DEVICE_NAME_MAX } from "@onden/markdown/contract";
import { config } from "../config.js";
import { db } from "../dbKysely.js";
import { withTransaction } from "../db.js";
import { log } from "../logger.js";
import { requireOwnerPerson } from "../spine/authority.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { localNodeId } from "../spine/stamps.js";
import { CodedStatusError, type RefusalStatus } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import { sha256Hex } from "../utils.js";
import { callHub, hubAddress } from "./hubCall.js";
import { pairingCode } from "./peerAdmission.js";
import { importSnapshotStream, joinedCut, snapshotReadiness } from "./stampedSnapshotStream.js";
import { getWorkspaceId } from "./workspaceId.js";

class JoinRefused extends CodedStatusError {}
const refuse = (status: RefusalStatus, code: string, message: string) => new JoinRefused(status, code, message);
/** Who may use the join screen: the owner of this database, as a person (requireOwnerPerson refuses a token or a temporary session first). */
const OWNER_ONLY = "only the owner of this computer's notes joins it to a server";

/** A snapshot is read for as long as it takes to arrive (a large workspace over the owner's network), but not for ever. */
const SNAPSHOT_TIMEOUT_MS = 60 * 60 * 1000;

/** Whether this backend is a device with a join screen: the desktop app, whose shell starts the backend with ONDEN_DESKTOP_DATA_DIR
 *  (packages/desktop/src/backendProcess.mjs). Asked once, when routes/peer.ts is loaded: a server is a centre, and the join screen's routes are not
 *  mounted on it at all (the browser version comes later). The own-node switch is still asked at every request (routes/peer.ts).
 *    if (isDesktopBackend()) router.get("/hub", …) */
export function isDesktopBackend(): boolean {
  return Boolean(config.str("ONDEN_DESKTOP_DATA_DIR"));
}

/** This device's centre, as the exchange uses it. `joinedCut`: the cut this database joined the centre at, null until `joined`; `joined`: the centre recorded
 *  that cut. */
type HubLink = { hubUrl: string; credential: string; hubNode: string; workspaceId: string; joinedCut: number | null; joined: boolean };

type JoinScreenState =
  | { state: "none" }
  | { state: "pairing"; hubUrl: string; qr: string; code: string; expiresInSeconds: number }
  | { state: "added"; hubUrl: string }
  | { state: "joined"; hubUrl: string };

type Pending = { hubUrl: string; requestId: string; secret: string; code: string; expiresAt: number };
let pending: Pending | null = null;

/** This device's `hub` row, or null before a credential was collected. Changes nothing.
 *    const link = await readHubLink(); if (link) await callHub(link.hubUrl, "/api/peer/have", { method: "GET", credential: link.credential }) */
async function readHubLink(): Promise<HubLink | null> {
  const row = await db.selectFrom("sync_peers").select(["hub_url", "credential", "peer_node", "workspace_id", "joined_cut", "joined_from"])
    .where("peer_role", "=", "hub").executeTakeFirst();
  return row ? {
    hubUrl: row.hub_url!, credential: row.credential!, hubNode: row.peer_node, workspaceId: row.workspace_id,
    joinedCut: row.joined_cut === null ? null : Number(row.joined_cut), joined: row.joined_from !== null,
  } : null;
}

/** What the join screen shows now, for the owner of this database. A pairing whose 10 minutes ran out reads as nothing started. Changes nothing.
 *    const { state } = await joinScreenState(owner) */
export async function joinScreenState(actor: ActorCtx): Promise<JoinScreenState> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const link = await readHubLink();
  if (link) return link.joined ? { state: "joined", hubUrl: link.hubUrl } : { state: "added", hubUrl: link.hubUrl };
  if (pending && pending.expiresAt > Date.now()) {
    return { state: "pairing", hubUrl: pending.hubUrl, qr: `${pending.hubUrl}/?pair=${pending.requestId}`, code: pending.code, expiresInSeconds: Math.ceil((pending.expiresAt - Date.now()) / 1000) };
  }
  return { state: "none" };
}

/** This database's node id; a database that never wrote has none yet and takes one the way every first write does (migration 190 sync_lock_clock). */
async function ownNodeId(): Promise<string> {
  const known = await localNodeId().catch(() => null);
  if (known) return known;
  const workspaceId = await getWorkspaceId();
  return withTransaction(async () => (await sql<{ node_id: string }>`SELECT node_id FROM sync_lock_clock(${workspaceId}::uuid)`.execute(db)).rows[0]!.node_id);
}

/** A code a centre answers is passed on only when it looks like one of ours; anything else is `peer_hub_refused`. */
const CENTRE_CODE = /^[a-z_]{1,64}$/;

/** The centre's refusal `body` (status `status`), passed on with the centre's own code so the screen words it like any other. A 404 or 410 keeps its status;
 *  every other refusal is 409.
 *    throw centreRefusal(response.status, await response.json().catch(() => null)) */
function centreRefusal(status: number, body: unknown): JoinRefused {
  const error = (body as { error?: unknown } | null)?.error;
  const code = typeof error === "string" && CENTRE_CODE.test(error) ? error : "peer_hub_refused";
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
 *    const shown = await startPairing(owner, { hubUrl: "https://onden.tail1234.ts.net", name: "辦公室的筆電" }) */
export async function startPairing(actor: ActorCtx, input: { hubUrl: string; name: string }): Promise<JoinScreenState> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const hubUrl = hubAddress(input.hubUrl);
  if (await readHubLink()) throw refuse(409, "peer_already_paired", "this computer is joined to a server already");
  const readiness = await snapshotReadiness(actor);
  if (!readiness.ready) throw refuse(409, readiness.code, "this computer cannot take another server's notes now");
  const secret = randomBytes(32).toString("base64url");
  const secretHash = sha256Hex(secret);
  const answer = await answerOf<{ requestId: string; expiresInSeconds: number }>(await callHub(hubUrl, "/api/peer/pair/request", {
    method: "POST", json: { node: await ownNodeId(), kind: "desktop", name: input.name, secretHash },
  }));
  pending = { hubUrl, requestId: answer.requestId, secret, code: pairingCode(answer.requestId, secretHash), expiresAt: Date.now() + answer.expiresInSeconds * 1000 };
  return joinScreenState(actor);
}

/** Ask the centre once whether the owner confirmed (POST /api/peer/pair/collect with S). Confirmed: the credential is kept in the `hub` row and S is
 *  forgotten (state `added`). Not yet: the state is unchanged. Any other answer forgets the pairing and is passed on: the request was voided by three wrong
 *  numbers (409 `peer_request_voided`), its time ran out (410 `peer_request_expired`), or the centre no longer knows it (404 `peer_request_unknown`). A lost
 *  answer is harmless: asking again collects a new credential, and the lost one opens nothing.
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
  const { credential, hubNode, workspaceId } = await answerOf<{ credential: string; hubNode: string; workspaceId: string }>(response);
  const name = cutToUnits(new URL(asked.hubUrl).hostname, DEVICE_NAME_MAX);
  const ownNode = await ownNodeId();
  // under this database's event lock, as every write of it is
  await withEventTransaction(await getWorkspaceId(), async () => {
    await db.insertInto("sync_peers")
      .values({ workspace_id: workspaceId, peer_role: "hub", peer_node: hubNode, own_node_at_pairing: ownNode, name, kind: "server", hub_url: asked.hubUrl, credential })
      .execute();
  });
  if (pending === asked) pending = null;
  log.info("peer", "this computer was added to the owner's devices", {});
  return joinScreenState(actor);
}

/** Take the centre's whole workspace into this empty database (GET /api/peer/snapshot into importSnapshotStream, the same join as a snapshot file) and tell
 *  the centre the cut it joined at (POST /api/peer/joined). A join cut midway leaves the empty database as it was (the import abandons it): call again. A
 *  join that finished here while the centre's answer was lost, or before this computer stopped, is not taken again: the cut is read back from the join's
 *  record and only told again. After it the workspace is the centre's, and the page reloads.
 *    const { pages } = await joinHub(owner) */
export async function joinHub(actor: ActorCtx): Promise<{ pages: number; rows: number }> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const link = await readHubLink();
  if (!link) throw refuse(409, "peer_not_added", "this computer has not been added on the phone yet");
  if (link.joined) throw refuse(409, "peer_already_joined", "this computer has joined already");
  let result = { pages: 0, rows: 0 };
  let cut = await joinedCut(link.workspaceId);
  if (cut === null) {
    const response = await callHub(link.hubUrl, "/api/peer/snapshot", { method: "GET", credential: link.credential, timeoutMs: SNAPSHOT_TIMEOUT_MS });
    if (!response.ok || !response.body) await answerOf(response);
    // a stream that stopped half way (the connection dropped, the time ran out) is the network's, not a refusal: said so, and the import already abandoned the join
    result = await importSnapshotStream(actor, response.body).catch((error: unknown) => {
      throw error instanceof CodedStatusError ? error : refuse(503, "peer_unreachable", "the server's notes stopped arriving");
    });
    cut = await joinedCut(link.workspaceId);
    if (cut === null) throw refuse(503, "peer_unreachable", "the server's notes stopped arriving");
  }
  await answerOf(await callHub(link.hubUrl, "/api/peer/joined", { method: "POST", credential: link.credential, json: { cut } }));
  await withEventTransaction(await getWorkspaceId(), async () => {
    await db.updateTable("sync_peers").set({ joined_cut: String(cut), joined_from: link.hubNode }).where("peer_role", "=", "hub").execute();
  });
  log.info("peer", "this computer joined the owner's server", { workspaceId: link.workspaceId, pages: result.pages });
  return result;
}

/** Forget the pairing that is waiting. The centre's request runs out by itself; a credential collected already is not touched.
 *    await cancelPairing(owner) */
export async function cancelPairing(actor: ActorCtx): Promise<void> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  pending = null;
}
