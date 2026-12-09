// The local clean-up of a permanent delete erases only what the delete ended (permanent-delete redesign §2.1, §2.8; nodeTrash.ts forgetPurgedNotes, W31): an
// uploaded file named only by a write the delete had not held (its rescue, kept with its value on its stamp) stays on the node that keeps the rescue. A makes N, B
// gets it; B, offline, puts an image it uploaded into N's text; A deletes N for good without seeing that. B takes the delete: N goes, B's text is N's rescue, and
// the file it names is still B's (services/purgedContent.ts mediaStillReferenced). Control: a file N's text named that the delete HAD held goes with N.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const upload = (p: Peer, file: string) => onNode(p.node, () => q(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id) VALUES ($1, $2, $3)`, [file, p.ws, p.owner.id]));
const uploaded = (p: Peer, file: string) => onNode(p.node, async () => (await q(`SELECT 1 FROM media_uploads WHERE filename = $1`, [file])).rows.length);

describe.skipIf(!isTestDatabase())("the clean-up of a permanent delete keeps what its rescue names", () => {
  it("a file only B's offline text names stays on B once it takes the delete; a file the delete had held goes", async () => {
    const [a, b] = await threePeers(open);
    const seenFile = `${randomUUID().replaceAll("-", "")}.png`, offlineFile = `${randomUUID().replaceAll("-", "")}.png`;
    const note = String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title: "N", markdown: "", space_id: a!.space }))).id);
    await exchange(a!, b!);
    // seen by A: B's first text names one file, and A gets it
    await upload(b!, seenFile);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${note}`, { markdown: `![](/api/media/${seenFile})` }));
    await exchange(b!, a!);
    // not seen by A: B's next text names the other file
    await upload(b!, offlineFile);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${note}`, { markdown: `![](/api/media/${offlineFile})` }));
    await onNode(a!.node, async () => {
      await a!.call("DELETE", `/api/nodes/${note}`);
      const plan = (await a!.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
      await a!.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    });
    await exchange(a!, b!);
    expect(await onNode(b!.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [note])).rows.length), "N is gone on B").toBe(0);
    expect(await uploaded(b!, offlineFile), "the file B's rescued text names stays on B").toBe(1);
    expect(await uploaded(b!, seenFile), "control: the file of a text the delete had held goes").toBe(0);
  }, 600_000);
});
