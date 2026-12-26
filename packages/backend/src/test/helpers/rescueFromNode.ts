// A row of the rescue list (「最近刪除」's 「救回」, services/noteRescues.ts) in the write-route sweep's world (helpers/sweepWriteWorld.ts), which runs the app on
// this process's own database. The rename that becomes the rescue is made on a second node with a database of its own (a RealNode that joined the workspace
// from this database's snapshot), so the bundle this database takes comes from a node with a database the ending (helpers/stampedEnding.ts: one more round, a full
// resend, the same units on both) can compare, and nothing is skipped. noteRescueActions.integration.test.ts proves the
// rescue itself between two such nodes; this only gives the sweep its row.
//
// The steps are the product's: the node joins (startJoin … finishJoin, as helpers/stampedWorld.ts fillFrom drives them), this database admits it as a sender
// (admitSyncNode), it renames the note or writes its text (updateNode), this database deletes the note for good without having seen that (trashNode, purgeDeleted),
// then takes the node's bundle (applyChangeBundle, what POST /api/peer/push calls): the change arrives after the purge and is kept as the note's rescue
// (spine/stampedMerge/dbDismiss.ts). Every step on this database runs in onNode(null, …), so on PGlite too it runs here and not on the node last entered.
// The ending is run right after (endExchange) and the node is closed: it takes part in nothing more.
//
//   await rescueFromNode(owner, ws, { note, change: { title: "renamed on the other node" } });   // rescuesOfDeadNotes(ws, [note]) lists it
import { readChangeBundle } from "../../services/stampedBundle.js";
import { updateNode } from "../../services/nodeUpdate.js";
import { purgeDeleted, purgePreview, trashNode } from "../../services/nodeTrash.js";
import { bundleOf, readHave } from "../../spine/stampedBundle.js";
import { admitSyncNode, applyChangeBundle } from "../../spine/stampedImport.js";
import { rescuesOfDeadNotes } from "../../spine/stampedMerge/index.js";
import { localNodeId } from "../../spine/stamps.js";
import type { ActorCtx } from "../../types.js";
import { onNode } from "./distSim/realNode.js";
import { admit, peerOf } from "./stampedBundleWorld.js";
import { endExchange, endedWith } from "./stampedEnding.js";
import { capture, fillFrom, openNode } from "./stampedWorld.js";

/** `note` (live, the owner's, on this database) changed on another node (`change`: a new title, or a new text) and deleted for good here before that change
 *  arrives: afterwards the note is gone here and its rescue holds the change. Throws when no rescue came of it. */
export async function rescueFromNode(owner: ActorCtx, workspaceId: string, { note, change }: { note: string; change: { title: string } | { markdown: string } }): Promise<void> {
  const world = { ws: workspaceId, owner };
  const here = <T>(fn: () => Promise<T>) => onNode(null, fn);
  const other = await openNode("rescue sender");
  try {
    await fillFrom(other, world, await capture(null, world));
    const otherId = await onNode(other, () => localNodeId());
    await here(() => admitSyncNode(workspaceId, otherId));
    await onNode(other, () => updateNode(workspaceId, note, change, { actor: owner }));
    const have = await here(async () => {
      await trashNode(owner, workspaceId, note);
      await purgeDeleted(owner, workspaceId, note, { expected: (await purgePreview(owner, workspaceId, note)).ids });
      return readHave(workspaceId);
    });
    const pages = await onNode(other, () => readChangeBundle(owner, workspaceId, have, { realign: [], to: null, before: null }));
    await here(async () => {
      await applyChangeBundle(workspaceId, bundleOf(JSON.parse(JSON.stringify(pages))));
      if (!(await rescuesOfDeadNotes(workspaceId, [note])).length) throw new Error("rescueFromNode: the other node's rename left no rescue");
    });
    // the ending, now: the sweep goes on writing this workspace (more worlds, people among them), and a person reaches another node only by joining, never by a
    // bundle (spine/actorsInBundles.ts), so an ending after the test would be refused for what the node never took part in. Here the two hold everything both
    // wrote; the ending is run whole (both directions, one more round, a full resend, the same stamps, heads and units) and fails the test on any difference
    const [own, sender] = [peerOf("own", null, { ws: workspaceId, owner, spaceA: "" }), peerOf("rescue sender", other, { ws: workspaceId, owner, spaceA: "" })];
    await admit(sender, own); // the sender took nothing from this database by a bundle yet: it admits it, as the ending does for a direction the test never sent in
    await endExchange([own, sender]);
    await endedWith(other);
  } finally {
    await other.close();
    await here(async () => undefined); // the sweep goes on on this database: the handle is left pointing here
  }
}
