// A label carried LATER than a device joined, realigned once between the device and the centre (own-node transport §2.11 last part, N3; the format and the read are
// spine/stampedBundle.ts realignedLabels and realignExtras, the merge is the core's: stampedMerge/README 「一個單位怎麼合」).
//
// WHO DECIDES WHICH LABELS: the centre, from the device's record. A device that joined from a snapshot holds, from the centre, every label that snapshot carried
// (sync_peers.served_labels, migration 299; A3 asks each of them). A label this version carries and that list does not name was taken up by both nodes on their own
// (each node's migration gave its rows genesis stamps), so the centre reads it WHOLE for that device's pull, and the device pushes it whole back. Once the centre has
// taken the device's whole copy the label joins the device's served_labels: from then it is an ordinary label of that device (A3 asks it, nothing is sent whole).
//
// WHAT EACH SIDE KEEPS: the node that took a realigning bundle writes a row of sync_labels (migration 302) per label: when, with which node, and the rows the other
// node had that this one did not (made here by the take): the list the owner is shown, because a row deleted on one node before the label was carried comes back.
//
//   const pages = await readChangeBundle(owner, ws, have, { realign: labelsToRealign(record.joinedLabels) });            // the centre, for a pull
//   const taken = await takeRealigning(ws, pages, () => receiveChangeBundle(ws, pages));                                 // either end, taking a bundle
//   SELECT label, peer_node, extra_rows FROM sync_labels   -- what each side took whole, and the rows the other node had (no screen reads it yet)
import { sql } from "kysely";
import { withReadSnapshot } from "../db.js";
import { db } from "../dbKysely.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { bundleOf, realignExtras, realignExtrasMade } from "../spine/stampedBundle.js";
import { CARRIED_LABELS } from "../spine/stampedMerge/index.js";
import type { ChangeBundlePage } from "../spine/snapshotSql.js";

/** The labels a device has to realign: those this version carries that the snapshot it joined from did not (`joined`, its record's joinedLabels), sorted. */
export const labelsToRealign = (joined: readonly string[]): string[] => CARRIED_LABELS.filter((l) => !joined.includes(l)).sort();

/**
 * Take the pages of a bundle by `take`; when the bundle realigns labels, first note which of their rows it will make here (read before the take: afterwards they are
 * here), and after the take went through keep them (keepRealigned). A take that fails keeps nothing: the next exchange realigns again, which takes nothing twice.
 * The list is read in its own snapshot just before the take and kept only for the rows that are here after it (a row this node deleted since stays deleted and is
 * not listed). A row written here in between is still listed as the other node's; and a process that stops between the take and the keeping keeps nothing, so
 * the next realign (the rows are here by then) lists none of them. It is a list for the owner to look at, never read to decide anything: the batch that shows it
 * on a screen has to make it exact (keep it in the take's own last transaction).
 */
export async function takeRealigning<T>(workspaceId: string, pages: readonly ChangeBundlePage[], take: () => Promise<T>): Promise<T> {
  const bundle = bundleOf(pages);
  // a header without the list (or not a list) is the take's to refuse, with its code (spine/stampedImport.ts checkBundleShape)
  if (!Array.isArray(bundle.realign) || bundle.realign.length === 0) return take();
  const extras = await withReadSnapshot(() => realignExtras(workspaceId, bundle));
  const taken = await take();
  await keepRealigned(workspaceId, bundle.sender, bundle.realign, extras);
  return taken;
}

/** Note that `labels` were realigned with `peerNode` now, with the rows of each that it had and this node did not (added to those noted before). Under the
 *  workspace's event lock, like every write of the exchange's node-local tables (sync_peers: services/peerExchange.ts); no event: the row is node-local. */
async function keepRealigned(workspaceId: string, peerNode: string, labels: readonly string[], extras: Readonly<Record<string, readonly string[]>>): Promise<void> {
  await withEventTransaction(workspaceId, async () => { const made = await realignExtrasMade(workspaceId, extras); for (const label of labels) {
    const rows = made[label] ?? [];
    await db.insertInto("sync_labels").values({ workspace_id: workspaceId, label, peer_node: peerNode, extra_rows: rows })
      .onConflict((oc) => oc.columns(["workspace_id", "label", "peer_node"]).doUpdateSet({
        realigned_at: sql`now()`,
        extra_rows: sql`ARRAY(SELECT DISTINCT r FROM unnest(sync_labels.extra_rows || excluded.extra_rows) AS r ORDER BY r)`,
      }))
      .execute();
  } });
}
