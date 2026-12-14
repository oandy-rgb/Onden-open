// Which of the owner's nodes runs the jobs with outside effects (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.13, N8): fetching feeds,
// refreshing outside calendars, pushing reminders and the task scheduler. A desktop runs the same server.js as the server, so without this every joined
// desktop would run them too: a reminder pushed twice, outside calendars written on two nodes.
//
//   onlyOnDuty(run)    wrap a job's pass: it runs only while this node is on duty (modules/rss/fetch.ts, modules/external_calendars/refresh.ts,
//                      modules/tasks/pushReminders.ts, modules/tasks/scheduler.ts). Asked at every pass, so a node that hands the duty over stops at its next pass.
//   onDuty()           the rule (below), which onlyOnDuty asks, and so does the outbox's drain for the effects that leave this node (services/outbox.ts
//                      `onDutyOnly`: the GitHub backup push): pending while off duty, sent once on duty again
//   dutyState(owner)   what the owner's screen says (@onden/markdown/contract PeerDuty)
//   takeDuty(owner, here)   on a desktop: 「改在這台跑」 (true) or 「改回伺服器」 (false)
//   takeDutyBack(owner, id) on the centre: 「改回這台伺服器跑」, for a device that holds the duty and will not say otherwise (below)
//
// THE RULE, read off this node's own sync_peers rows (migration 263 `duty_taken_at`, node-local):
//   the switch off             on duty (every node is on its own, as before the transport)
//   a device (has a `hub` row) on duty only while the owner took the duty over here (`duty_taken_at` on the hub row)
//   a centre or a lone node    on duty unless a device it has not removed holds it (its `device` row's `duty_taken_at`, which the device's last `have`
//                              step set or cleared: services/peerExchange.ts answerHave)
// THE DEVICE'S WORD TRAVELS IN THE EXCHANGE: a centre that was away learns the duty moved at the device's next exchange and stops then. Until that exchange
// both may run once (the proposal's §2.13 accepts the same of its replicated design: a reminder may come twice; a repeating task is not made twice, its next
// id is worked out). A device the owner removes loses its word with its row, and the centre takes the duty back by itself.
// A DEVICE THAT CANNOT SAY IT LET GO: a computer cleared to join again (services/peerRejoin.ts) comes back under a new node id, and its old row on the centre
// keeps the duty it last said: the centre is not told (a computer away too long, or with two copies seen, is refused before or after its `have` step and is
// not removed). So the centre's owner can take the duty back there (takeDutyBack): every device row's word is cleared. A device that still holds the duty
// says so again at its next exchange and has it again; the owner's screen on the centre says that.

import type { PeerDuty } from "@onden/markdown/contract";
import { db } from "../dbKysely.js";
import { daysBetween, localDayId } from "../localDay.js";
import { log } from "../logger.js";
import { requireOwnerPerson } from "../spine/authority.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { CodedStatusError } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import { peerTransportOn } from "./peerTransportSwitch.js";
import { getWorkspaceId } from "./workspaceId.js";


type DutyRow = { id: string; peer_role: string; name: string; duty_taken_at: Date | null; revoked_at: Date | null; last_success_at: Date | null; last_refusal_code: string | null;
  last_refusal_at: Date | null; created_at: Date };

async function dutyRows(): Promise<DutyRow[]> {
  return db.selectFrom("sync_peers").select(["id", "peer_role", "name", "duty_taken_at", "revoked_at", "last_success_at", "last_refusal_code", "last_refusal_at", "created_at"]).execute();
}

/** Who holds the duty, from this node's rows (see the top). Pure. */
function holderOf(rows: DutyRow[]): { onDuty: boolean; device: DutyRow | null; hub: DutyRow | null } {
  const hub = rows.find((r) => r.peer_role === "hub") ?? null;
  if (hub) return { onDuty: hub.duty_taken_at !== null, device: null, hub };
  const device = rows.find((r) => r.peer_role === "device" && r.revoked_at === null && r.duty_taken_at !== null) ?? null;
  return { onDuty: device === null, device, hub: null };
}

/** Whether this node runs the jobs with outside effects now (the rule at the top). One small read.
 *    if (!(await onDuty())) return; */
export async function onDuty(): Promise<boolean> {
  if (!peerTransportOn()) return true;
  return holderOf(await dutyRows()).onDuty;
}

/** A job's pass that runs only while this node is on duty (the rule at the top); a pass off duty does nothing. A failure to read the rule skips the pass:
 *  the job runs again at its next pass, and never on a node that may not be on duty.
 *    startPeriodicJob({ name: "rss", everyMs, exclusive: true }, onlyOnDuty(async () => { … })) */
export function onlyOnDuty(run: () => Promise<void> | void): () => Promise<void> {
  return async () => {
    const here = await onDuty().catch((err: unknown) => { log.warn("peer", "could not read which node is on duty; this pass is skipped", { err }); return false; });
    if (here) await run();
  };
}

/** Days (of the workspace's calendar, localDay.ts) since this device last reached its server, while its last exchange found no answer; null while it
 *  reaches it (or has not tried yet). */
function daysAway(hub: DutyRow, now: number): number | null {
  const unreachable = hub.last_refusal_code === "peer_unreachable" && hub.last_refusal_at !== null
    && (hub.last_success_at === null || hub.last_refusal_at > hub.last_success_at);
  if (!unreachable) return null;
  return daysBetween(localDayId(hub.last_success_at ?? hub.created_at), localDayId(new Date(now)));
}

/** GET /api/peer/duty: where the duty is, for the owner's screen (@onden/markdown/contract PeerDuty). Changes nothing.
 *    const duty = await dutyState(owner)   // { node: "desktop", where: "server", serverAwayDays: 5 } */
export async function dutyState(actor: ActorCtx, now: number = Date.now()): Promise<PeerDuty> {
  await requireOwnerPerson(actor, "peer_owner_only", "only the owner moves the jobs between their devices");
  const { onDuty: here, device, hub } = holderOf(await dutyRows());
  if (hub) return { node: "desktop", where: here ? "here" : "server", serverAwayDays: daysAway(hub, now) };
  return { node: "server", where: here ? "here" : "device", deviceName: device?.name ?? null, deviceId: device?.id ?? null };
}

/**
 * POST /api/peer/hub/duty: on a desktop that joined, the owner moves the duty here (`here: true`, 「改在這台跑」, offered when its server has been out of reach
 * for days) or back to the server (`here: false`). Written on this computer's `hub` row at once; the server hears it at the next exchange and stops (or starts)
 * then. Refused on a node that is not a joined device (`peer_not_joined`).
 *   await takeDuty(owner, true)   // { node: "desktop", where: "here", … }
 */
export async function takeDuty(actor: ActorCtx, here: boolean): Promise<PeerDuty> {
  await requireOwnerPerson(actor, "peer_owner_only", "only the owner moves the jobs between their devices");
  const changed = await withEventTransaction(await getWorkspaceId(), async () => db.updateTable("sync_peers")
    .set({ duty_taken_at: here ? new Date() : null }).where("peer_role", "=", "hub").where("joined_from", "is not", null).returning("id").executeTakeFirst());
  if (!changed) throw new CodedStatusError(409, "peer_not_joined", "this computer has not joined a server yet");
  log.info("peer", here ? "the owner moved the jobs with outside effects to this computer" : "the owner moved the jobs with outside effects back to the server", {});
  return dutyState(actor);
}

/**
 * POST /api/peer/devices/:id/duty-back: on the centre, the owner takes the jobs with outside effects back to this server from device `deviceId`, the holder
 * dutyState names (「改回這台伺服器跑」): that row's word is cleared (see the top: a computer cleared to join again cannot clear its old row's word). Any device
 * row of this workspace may be named, a removed one too (its word already counts for nothing; the answer is the same); another id is 404
 * `peer_device_unknown`. Refused on a desktop that joined (`peer_is_device`: it moves the duty with takeDuty).
 *   await takeDutyBack(owner, duty.deviceId)   // { node: "server", where: "here", deviceName: null, deviceId: null }
 */
export async function takeDutyBack(actor: ActorCtx, deviceId: string): Promise<PeerDuty> {
  await requireOwnerPerson(actor, "peer_owner_only", "only the owner moves the jobs between their devices");
  const hub = await db.selectFrom("sync_peers").select("id").where("peer_role", "=", "hub").executeTakeFirst();
  if (hub) throw new CodedStatusError(409, "peer_is_device", "this computer is one of your devices: move the jobs from its own screen");
  const workspaceId = await getWorkspaceId();
  const cleared = await withEventTransaction(workspaceId, async () => db.updateTable("sync_peers")
    .set({ duty_taken_at: null }).where("id", "=", deviceId).where("workspace_id", "=", workspaceId).where("peer_role", "=", "device").returning("id").executeTakeFirst());
  if (!cleared) throw new CodedStatusError(404, "peer_device_unknown", "no such device among the owner's devices");
  log.info("peer", "the owner moved the jobs with outside effects back to this server", {});
  return dutyState(actor);
}
