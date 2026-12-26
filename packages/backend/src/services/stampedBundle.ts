// Reading a change bundle as an actor (the spine half is spine/stampedBundle.ts, which holds the format and the cut). The same operator rule as the snapshot's export
// (services/stampedSnapshot.ts): a person, the owner of the workspace, in ONE read snapshot in which the actor's authority is read again; the rows the bundle carries are the rows the
// owner's snapshot carries (`snapshotScopeFor`), so a node that was joined by snapshot is never sent a row its snapshot left out, and the deleted spaces the owner is a
// member of with what is in them (`bundleScopeFor`): their deletion must reach a node that holds them. A limited reader's bundle (per-space scopes) is not
// done: it needs the per-scope `have` and the tombstone cut of docs/research/sync-design-vs-literature-2026-11-16.md, "做「同步哪些空間」之前".
import { CodedStatusError } from "../statusError.js";
import { isWorkspaceOwner, requirePerson } from "../spine/authority.js";
import { readBundlePages, type Have } from "../spine/stampedBundle.js";
import { readChunks, wantedChunks, writeChunks, type HistoryItem } from "../spine/historyLayer.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ChangeBundlePage } from "../spine/snapshotSql.js";
import type { ActorCtx } from "../types.js";
import { withActorReadSnapshot } from "./actorReadSnapshot.js";
import { bundleScopeFor } from "./readPolicy.js";
// The receiving half needs what follows from received rows: loading the bundle's service fills spine/receivedDerivation.ts (applyChangeBundle refuses without it).
import "./receivedDerivation.js";

class BundleOwnerOnly extends CodedStatusError {
  constructor() { super(403, "bundle_owner_only", "only the owner of the workspace reads a change bundle (a bundle for a limited reader is not done)"); }
}

/** The pages of the bundle of what `have` lacks, as `authenticated` may read it. See spine/stampedBundle.ts for what a bundle says. `realign`: labels read whole,
 *  genesis rows included (spine/stampedBundle.ts realignedLabels). `before`: a check that must see the
 *  same moment as the bundle (services/peerExchange.ts, the assumptions of the own-node transport), run in the read snapshot with the actor as read there; it throws to refuse. */
export async function readChangeBundle(authenticated: ActorCtx, workspaceId: string, have: Have, options: { pageBytes?: number; to: string | null; realign: readonly string[] | ((actor: ActorCtx) => Promise<readonly string[]>); afterCut?: () => Promise<void>; before: ((actor: ActorCtx) => Promise<void>) | null }): Promise<ChangeBundlePage[]> {
  requirePerson(authenticated, "read a change bundle");
  return withActorReadSnapshot(authenticated, workspaceId, async (actor) => {
    if (!(await isWorkspaceOwner(actor))) throw new BundleOwnerOnly();
    await options.before?.(actor);
    // the labels read whole: given, or decided in this read snapshot (the centre reads the device's record here: services/peerExchange.ts)
    const realign = typeof options.realign === "function" ? await options.realign(actor) : options.realign;
    return readBundlePages(workspaceId, have, await bundleScopeFor(actor), { ...options, realign });
  });
}

/** The chunks of drawing versions a receiver asks for by (note, hash) (historyChunksWanted there; the own-node exchange's chunk steps, services/peerExchange.ts; history-replication proposal §3.4: a drawing's
 *  earlier value travels in a bundle as its manifest, its chunks afterwards), those this node holds of notes `authenticated` may read, in one read snapshot. The same
 *  operator rule as a bundle: a person, the owner of the workspace. */
export async function readHistoryChunks(authenticated: ActorCtx, workspaceId: string, wanted: readonly { noteId: string; hash: string }[], options: { before: ((actor: ActorCtx) => Promise<void>) | null }): Promise<HistoryItem[]> {
  requirePerson(authenticated, "read the chunks of earlier drawings");
  return withActorReadSnapshot(authenticated, workspaceId, async (actor) => {
    if (!(await isWorkspaceOwner(actor))) throw new BundleOwnerOnly();
    await options.before?.(actor);
    return readChunks(workspaceId, await bundleScopeFor(actor), wanted);
  });
}

/** The chunks this node lacks for the drawing versions it received in bundles (spine/historyLayer.ts wantedChunks): what it asks a sender for by hash
 *  (readHistoryChunks there). Asked again after a cut-off fetch, only what is still missing. */
export async function historyChunksWanted(workspaceId: string, limit: number | null = null): Promise<{ noteId: string; hash: string }[]> {
  return withEventTransaction(workspaceId, () => wantedChunks(workspaceId, limit));
}

/**
 * Take fetched chunks of drawing versions (history-replication proposal §3.4): each checked against its hash and size, only those a waiting version lists are stored,
 * and every version whose content is complete now moves into the version list and stops holding the history number back. ONE transaction under the workspace's
 * event lock; a bad chunk refuses the whole call (`bundle_history_hash`, `bundle_history_shape`) and nothing is written. Who may send is the transport's to decide,
 * as for spine/stampedImport.ts applyChangeBundle: what arrives is checked against what this node is waiting for, never trusted.
 */
export async function takeHistoryChunks(workspaceId: string, items: readonly HistoryItem[]): Promise<{ stored: number; unwanted: number; promoted: number; broken: number }> {
  return withEventTransaction(workspaceId, () => writeChunks(workspaceId, items));
}
