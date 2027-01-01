// "Stop keeping a copy here" on one of the owner's devices (the browser version; docs/architecture/proposals/device-mode-choice-2026-12-24.md §3): whether this
// database may be erased, and taking the device off the server's list. Nothing here erases anything: `removed` is the only answer after which the page may.
//
//   const seen = await checkLetGo(owner, run)                  // one exchange, then: {state: "ready"}, {state: "left", left} or {state: "refused", code}
//   const done = await letCopyGo(owner, typedPassword, run)    // the same check again, then the server removes this device: {state: "removed"}
//
// NOTHING IS LEFT when, after an exchange that went through: no row this device changed is missing on the server (unsentOf), none of its earlier versions is
// (versionsPast: rows do not count them), and this round's attachments all arrived with the same bytes. The last count and the removal are one queue job, so
// no write of this device comes between them. What only the page holds (drafts, refused writes) is the page's to check (frontend lib/data/letGo.ts).
// Removed from the list is final, so the `hub` row's `letting_go_at` is set before the server is asked: when its answer is lost, or the erase fails, asking
// again finds the device already gone and answers `removed`, as long as nothing was written here since and the server is still the node it was paired with.
// WHICH SERVER: every removal, and every check that leans on an earlier request, first asks the server's node id (GET /api/peer/node). A server restored from a
// backup has a new one and may still take this device's credential and password while missing what was sent after that backup: then the mark is called off
// and the answer is `peer_hub_changed`; no answer there is `peer_unreachable`. When in doubt nothing is erasable.
import type { LetGoLeft, LetGoState, PeerDevice } from "@onden/markdown/contract";
import { db } from "../dbKysely.js";
import { requireOwnerPerson } from "../spine/authority.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { HISTORY_LABEL } from "../spine/historyLayer.js";
import { localNodeId } from "../spine/stamps.js";
import type { ActorCtx } from "../types.js";
import { CodedStatusError } from "../statusError.js";
import { callHub, centreCodeOf } from "./hubCall.js";
import { mediaSyncStatus } from "./mediaReplication.js";
import { exchangeHearingCentre, HUB_RESTORED_CODES, keepWrites, readHubLink, type HubLink } from "./peerJoin.js";
import { unsentOf, versionsPast } from "./peerSchedule.js";
import type { StepRunner } from "./peerSteps.js";

class LetGoRefused extends CodedStatusError {}
/** The one answer that says this device was removed (services/peerAdmission.ts removedPeerCredential). A server that only does not know the credential
 *  (`unauthorized`: put back to before the pairing, say) proves nothing, so nothing is erasable then. */
const REMOVED_HERE = "peer_revoked";

type Verified = Exclude<LetGoState, { state: "removed" }>;

async function joinedLink(actor: ActorCtx, run: StepRunner): Promise<HubLink> {
  await run(() => requireOwnerPerson(actor, "peer_owner_only", "only the owner of this device's notes may stop keeping them"));
  const link = await run(readHubLink);
  if (!link?.joined) throw new LetGoRefused(409, "peer_not_joined", "this device has not joined a server");
  return link;
}

const hubRow = () => db.selectFrom("sync_peers").select(["letting_go_at", "last_peer_have"]).where("peer_role", "=", "hub").executeTakeFirst();
/** Sets (`on`) or calls off this device's request to be removed (`letting_go_at`). Kept before it returns. */
async function markRow(workspaceId: string, on: boolean): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    await db.updateTable("sync_peers").set({ letting_go_at: on ? new Date() : null }).where("peer_role", "=", "hub").execute();
  });
  await keepWrites();
}

/** Whether the server at `link.hubUrl` is still the node this device paired with: "other" after a restore (a new node id), "unknown" without an answer. */
async function whichServer(link: HubLink): Promise<"paired" | "other" | "unknown"> {
  const answer = await callHub(link.hubUrl, "/api/peer/node", { method: "GET" }).then((res) => (res.ok ? res.json() : null)).catch(() => null) as { node?: unknown } | null;
  if (typeof answer?.node !== "string") return "unknown";
  return answer.node === link.hubNode ? "paired" : "other";
}

const nothing = (left: LetGoLeft) => left.unsent === 0 && left.versions === 0 && left.attachments === 0 && left.differing === 0;

export async function checkLetGo(actor: ActorCtx, run: StepRunner): Promise<Verified> {
  const link = await joinedLink(actor, run);
  const ws = link.workspaceId;
  // already asked to be removed (its answer lost, or the erase failed): kept only while nothing was written here since
  const asked = await run(async () => {
    const row = await hubRow();
    if (!row?.letting_go_at) return false;
    if (await unsentOf(ws, row.last_peer_have) === 0) return true;
    await markRow(ws, false);
    return false;
  });
  if (asked) {
    const server = await whichServer(link);
    if (server === "unknown") return { state: "refused", code: "peer_unreachable" };
    if (server === "other") {
      await run(() => markRow(ws, false));
      return { state: "refused", code: "peer_hub_changed" };
    }
  }
  const started = new Date().toISOString();
  // the first exchange sends; the second hears how far the server then holds this device's versions
  let centreHas = null;
  for (let pass = 0; pass < 3 && (pass < 2 || !centreHas); pass++) {
    const heard = await exchangeHearingCentre(run);
    if (!heard.outcome) throw new LetGoRefused(409, "peer_not_joined", "this device has not joined a server");
    if (!heard.outcome.done) {
      const { code } = heard.outcome;
      // the same server says it removed this device, which had asked for that, and nothing was written here since: the removal went through
      if (asked && code === REMOVED_HERE) return { state: "ready" };
      if (HUB_RESTORED_CODES.has(code)) await run(() => markRow(ws, false));
      return { state: "refused", code };
    }
    centreHas = heard.centreHas;
  }
  if (!centreHas) return { state: "refused", code: "peer_busy" };
  const media = mediaSyncStatus(ws);
  if (media.lastError !== null || media.checkedAt === null || media.checkedAt < started) return { state: "refused", code: media.lastError?.startsWith("peer_") ? media.lastError : "peer_unreachable" };
  const heldVersions = centreHas[HISTORY_LABEL]?.[await run(localNodeId)] ?? 0;
  const left = await run(() => countLeft(ws, heldVersions, media));
  return nothing(left) ? { state: "ready" } : { state: "left", left };
}

async function countLeft(workspaceId: string, heldVersions: number, media: { pending: number; differing: number }): Promise<LetGoLeft> {
  return { unsent: await unsentOf(workspaceId, (await hubRow())?.last_peer_have), versions: await versionsPast(workspaceId, heldVersions), attachments: media.pending, differing: media.differing };
}

export async function letCopyGo(actor: ActorCtx, password: string, run: StepRunner): Promise<LetGoState> {
  const seen = await checkLetGo(actor, run);
  if (seen.state !== "ready") return seen;
  const link = await joinedLink(actor, run);
  return run(async () => {
    const unsent = await unsentOf(link.workspaceId, (await hubRow())?.last_peer_have);
    if (unsent > 0) {
      await markRow(link.workspaceId, false);
      return { state: "left", left: { unsent, versions: 0, attachments: 0, differing: 0 } };
    }
    await markRow(link.workspaceId, true);
    await removeThisDevice(link, password);
    return { state: "removed" };
  });
}

/** Ask the server to remove this device (with the owner's password of it). Returns once the server removed it. It first asks which server it
 *  is, every time: a server that is another node than the one paired with (restored) proves nothing about what it holds. A refusal that leaves the device on
 *  the list calls the letting go off; no answer leaves it as it is (the next request asks again). */
async function removeThisDevice(link: HubLink, password: string): Promise<void> {
  const server = await whichServer(link);
  if (server === "unknown") throw new LetGoRefused(503, "peer_unreachable", "the server did not say which node it is");
  if (server === "other") {
    await markRow(link.workspaceId, false);
    throw new LetGoRefused(409, "peer_hub_changed", "the server is another node than the one this device paired with");
  }
  const ask = async (path: string, json: unknown): Promise<{ body: unknown } | "gone"> => {
    const res = await callHub(link.hubUrl, path, { method: "POST", credential: link.credential, json });
    const body = await res.json().catch(() => null) as unknown;
    if (res.ok && body !== null) return { body };
    // taken, and the answer did not arrive whole: no refusal, so the mark stays and the next request asks again
    if (res.ok) throw new LetGoRefused(503, "peer_unreachable", "the server's answer did not arrive whole");
    const code = centreCodeOf(res.status, body, "peer_hub_refused");
    // the node was asked just before: the paired server itself says it removed this device
    if (code === REMOVED_HERE) return "gone";
    if (code === "peer_unreachable") throw new LetGoRefused(503, code, "the server failed to answer");
    await markRow(link.workspaceId, false);
    throw new LetGoRefused(409, code, "the server refused");
  };
  const list = await ask("/api/peer/owner-devices", {});
  if (list === "gone") return;
  const self = (list.body as { devices?: PeerDevice[] }).devices?.find((device) => device.self);
  // the server took the credential and yet lists no device as this one: nothing says it was removed
  if (!self) {
    await markRow(link.workspaceId, false);
    throw new LetGoRefused(409, "peer_hub_refused", "the server's list has no device that is this one");
  }
  await ask(`/api/peer/owner-devices/${encodeURIComponent(self.id)}/remove`, { password });
}
