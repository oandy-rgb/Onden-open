// A bundle this node could not take because working out what follows from its rows failed (docs/research/sync-stage1-remaining-2026-12-09.md row A71;
// spine/receivedDerivation.ts `deriving`, code `bundle_derivation_failed`). Such a failure is a fault of this node's code, not of the bundle: every offer of the
// same bundle fails the same way until this node runs a version without the fault. So the node keeps, per peer, which bundle is stuck and on which notes
// (migration 283 `sync_peers.stuck_bundle`: on the centre the sending device's row, on a device its `hub` row), the owner's screens show the notes, and the
// device's schedule offers the bundle again with backoff (services/peerSchedule.ts AFTER_A_FIX_CODES) instead of stopping for good: after an update of the
// failing end the next offer goes through, and that take clears the record.
//
//   const notes = stuckNotesOf(err, bundle);            // null: not a derivation failure; [] when the failing step named no note
//   await records.keepStuck(peer, notes);               // services/peerExchange.ts, after the take rolled back; null after a take that went through
//   const titles = await stuckTitles(owner, workspaceId, row.stuck_bundle);   // the screens: null when nothing is stuck
import { isUuid } from "@onden/markdown";
import { db } from "../dbKysely.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ChangeBundle } from "../spine/snapshotSql.js";
import { DerivationFailed } from "../spine/receivedDerivation.js";
import type { ActorCtx } from "../types.js";
import { readableTitles } from "./agentSessionMemory.js";

/** One note a failing step named: its id (never shown) and its title as the bundle carried it (null when the bundle did not carry the note's row). */
export type StuckNote = { id: string; title: string | null };
/** What `sync_peers.stuck_bundle` holds: when the last offer failed, how many offers in a row failed, and the notes the failing step named (at most 3). */
export type StuckBundle = { at: string; tries: number; notes: StuckNote[] };

/** The notes a refusal of taking `bundle` got stuck on, or null when `err` is not a derivation failure (any other refusal is kept as the refusal code only).
 *  Titles come from the bundle's own rows: a note the bundle makes is not on this node, whose take rolled back. Pure.
 *    stuckNotesOf(err, bundle)   // [{ id: "…", title: "讀書計畫" }] */
export function stuckNotesOf(err: unknown, bundle: Pick<ChangeBundle, "items">): StuckNote[] | null {
  if (!(err instanceof DerivationFailed)) return null;
  return err.notes.map((id) => {
    const row = bundle.items.find((item) => item.kind === "row" && item.table === "content_nodes" && item.stamps.some((st) => st.label === "content_nodes" && st.rowKey === id));
    const title = row?.kind === "row" ? row.values.title : null;
    return { id, title: typeof title === "string" ? title : null };
  });
}

/** The record after one more failed offer of a stuck bundle (`notes`), or null after a take that went through (`notes` null). Pure.
 *    stuckAfter({ at, tries: 2, notes }, notes, new Date())   // { at: "…", tries: 3, notes } */
function stuckAfter(before: StuckBundle | null, notes: StuckNote[] | null, now: Date): StuckBundle | null {
  if (notes === null) return null;
  return { at: now.toISOString(), tries: (before?.tries ?? 0) + 1, notes };
}

/**
 * The titles of the notes a stuck bundle named, for the owner's screen: the title the owner reads on this node now (services/agentSessionMemory.ts readableTitles),
 * else the title the bundle carried, else "" (the screen says 「未命名」; an id is never shown). Null when nothing is stuck.
 *   await stuckTitles(owner, workspaceId, row.stuck_bundle)   // ["讀書計畫"]
 */
export async function stuckTitles(actor: ActorCtx, workspaceId: string, stuck: StuckBundle | null): Promise<string[] | null> {
  if (!stuck) return null;
  const notes = Array.isArray(stuck.notes) ? stuck.notes.filter((n) => isUuid(n.id)) : [];
  const here = await readableTitles(actor, workspaceId, notes.map((n) => n.id));
  return notes.map((n) => here.get(n.id) ?? n.title ?? "");
}

/**
 * Keep on the peer's `sync_peers` row which notes its last bundle got stuck on (`notes`), or that nothing is stuck (null): the centre's row of the device that
 * pushed (`{ device: node }`), or a device's `hub` row (`{ hub: true }`). Under the workspace's event lock like every write of sync_peers, in a transaction of its
 * own (the take it is about has rolled back); no event, the row is node-local. A take that went through and finds nothing stuck writes nothing.
 *   await keepStuck(workspaceId, { device: peer.peerNode }, stuckNotesOf(err, bundle));
 */
export async function keepStuck(workspaceId: string, row: { device: string } | { hub: true }, notes: StuckNote[] | null): Promise<void> {
  const rowOf = () => {
    const peers = db.selectFrom("sync_peers").where("workspace_id", "=", workspaceId);
    return "device" in row ? peers.where("peer_role", "=", "device").where("peer_node", "=", row.device) : peers.where("peer_role", "=", "hub");
  };
  if (notes === null && !(await rowOf().select("stuck_bundle").where("stuck_bundle", "is not", null).executeTakeFirst())) return;
  await withEventTransaction(workspaceId, async () => {
    const held = await rowOf().select(["id", "stuck_bundle"]).forUpdate().executeTakeFirst();
    if (!held) return;
    const next = stuckAfter(held.stuck_bundle as StuckBundle | null, notes, new Date());
    await db.updateTable("sync_peers").set({ stuck_bundle: next === null ? null : JSON.stringify(next) }).where("id", "=", held.id).execute();
  });
}
