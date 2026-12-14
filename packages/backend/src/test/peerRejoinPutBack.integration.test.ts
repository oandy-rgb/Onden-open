// 「放回這一份」 after joining again (services/peerRejoin.ts putBack; docs/research/sync-stage1-remaining-2026-12-09.md row C2): pressing it again after its answer
// was lost brings the same success, never 「已經移動」 and never a second copy; a note that changed since the owner looked is still refused. One database (a
// PGlite, or a database of the test server on a real Postgres), with the desktop's kept list in a folder of the test's own.
// SAFETY: a node database closed after each test; the folder is removed.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { differenceOf, putBack } from "../services/peerRejoin.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { openNode } from "./helpers/stampedWorld.js";
import { peerOf, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const SLOW = 120_000;

const open: RealNode[] = [];
let folder = "";
let folderWas: string | undefined;
beforeEach(() => {
  folderWas = process.env.ONDEN_DESKTOP_DATA_DIR;
  folder = mkdtempSync(join(tmpdir(), "onden-put-back-"));
  process.env.ONDEN_DESKTOP_DATA_DIR = folder;
});
afterEach(async () => {
  for (const n of open.splice(0).reverse()) await n.close().catch(() => undefined);
  if (folderWas === undefined) delete process.env.ONDEN_DESKTOP_DATA_DIR; else process.env.ONDEN_DESKTOP_DATA_DIR = folderWas;
  rmSync(folder, { recursive: true, force: true });
});

/** A desktop that joined again: the owner, a space, its `hub` row joined, and the list kept before the clearing with `notes`. */
async function joinedAgain(notes: { id: string; title: string; markdown: string }[]): Promise<Peer> {
  const node = await openNode("desktop"); open.push(node);
  const made = await onNode(node, async () => {
    const ws = await getWorkspaceId();
    const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    const space = await makeSpace(ws, `Mine ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
    await seedQ(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from)
                 VALUES ($1, 'hub', 'centre-node', 'this-node', 'Server', 'server', 'https://server.example', 'ondp_test', 0, 'centre-node')`, [ws]);
    return { ws, owner, spaceA: space };
  });
  mkdirSync(join(folder, "rejoin"), { recursive: true });
  writeFileSync(join(folder, "rejoin", "kept-20261210T000000000Z.json"), JSON.stringify({ keptAt: "2026-12-10T00:00:00.000Z", notes }));
  return peerOf("D", node, made);
}
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? String(e));
const copiesOf = (p: Peer, title: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM content_nodes WHERE workspace_id = $1 AND title = $2 AND deleted_at IS NULL`, [p.ws, title])).rows[0]!.n));

describe.skipIf(!isTestDb)("「放回這一份」 pressed again after its answer was lost (services/peerRejoin.ts putBack, C2)", () => {
  it("a note that was not here: the second press brings the same note back as the first, one copy; once the owner changed it, a press made from the old page is refused", async () => {
    const kept = { id: randomUUID(), title: "清空前寫的", markdown: "# 清空前寫的\n\n只在這台" };
    const d = await joinedAgain([kept]);
    const first = await onNode(d.node, () => putBack(d.owner, kept.id, { shownNow: null }));
    // what the page shows as "now" is the kept text (the text a person sees of the note, never an empty one)
    expect((await onNode(d.node, () => differenceOf(d.owner, kept.id))).now).toBe(kept.markdown);
    // the answer was lost: the page still says "not here" and sends the same request
    const again = await onNode(d.node, () => putBack(d.owner, kept.id, { shownNow: null }));
    expect(again).toEqual(first);
    expect(await copiesOf(d, kept.title)).toBe(1);
    // negative control: the owner edited the note put back; the old page's press is not a lost answer and must not overwrite it
    await onNode(d.node, () => d.call("PATCH", `/api/nodes/${first.id}`, { markdown: "# 清空前寫的\n\n之後又改了" }));
    expect(await onNode(d.node, () => codeOf(putBack(d.owner, kept.id, { shownNow: null })))).toBe("peer_difference_moved");
  }, SLOW);

  it("a note here with another text: the second press, from the page shown before the first, is the same success and leaves the kept text once", async () => {
    const id = randomUUID();
    const d = await joinedAgain([{ id, title: "兩台不同", markdown: "# 兩台不同\n\n清空前的版本" }]);
    await onNode(d.node, () => d.call("POST", "/api/nodes", { id, title: "兩台不同", markdown: "# 兩台不同\n\n伺服器上的版本", space_id: d.space }));
    const shown = "# 兩台不同\n\n伺服器上的版本";
    expect((await onNode(d.node, () => differenceOf(d.owner, id))).now).toBe(shown);
    const first = await onNode(d.node, () => putBack(d.owner, id, { shownNow: shown }));
    const again = await onNode(d.node, () => putBack(d.owner, id, { shownNow: shown }));
    expect([first, again]).toEqual([{ id }, { id }]);
    const body = await onNode(d.node, async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown);
    expect(body).toBe("# 兩台不同\n\n清空前的版本");
  }, SLOW);
});
