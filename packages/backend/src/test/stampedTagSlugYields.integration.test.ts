// Two tags of one name under DIFFERENT parents, made on two nodes before they exchange: they are two tags, and every node takes both, with the
// same slugs. Before, a node that took both in one bundle or one snapshot refused it for ever (bundle_unique_clash): a row made from carried values was written
// with its parent EMPTY until every row was in (the `deferred` column content_nodes.parent_id), so for a moment both tags were at the top under one name, and the
// unique key of a tag's name under its parent (content_nodes_class_tag_workspace_parent_title_uq) refused the second. Since migration 265 no foreign key checks
// that column, so a row is written with the parent it carries (snapshotSql.ts columnsEmptyUntilAllIn). The slugs: a tag's slug is unique in the workspace, and
// the one rule notes have gives them on every node (spine/noteSlugs.ts, content_nodes_settle_slugs): the earlier claim keeps `tag-期中考`, the other is
// `tag-期中考-<first eight of its id>`, whatever the order of arrival.
// Control: the deferred columns a foreign key still checks are still written empty until every row is in (a workspace's owner, a paragraph's parent row).
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { exchange, expectSame, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { columnsEmptyUntilAllIn } from "../spine/snapshotSql.js";
import { SNAPSHOT_SPECS } from "../spine/snapshotTables.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const P1 = "d1d1d1d1-0000-4d1d-8d1d-d1d1d1d1d1d1", P2 = "d2d2d2d2-0000-4d2d-8d2d-d2d2d2d2d2d2";
const T1 = "e1e1e1e1-0000-4e1e-8e1e-e1e1e1e1e1e1", T2 = "e2e2e2e2-0000-4e2e-8e2e-e2e2e2e2e2e2";
const NAME = "期中考";
const makeTag = (p: Peer, id: string, name: string, parent?: string) => onNode(p.node, () => p.call("POST", "/api/tags", { id, name, ...(parent ? { parent_id: parent } : {}) }));
/** The two tags of NAME as a node holds them: id, parent and slug. */
const tagsOf = (p: Peer) => onNode(p.node, async () => (await q<{ id: string; parent: string | null; slug: string }>(
  `SELECT id::text, parent_id::text AS parent, slug FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = $2 AND deleted_at IS NULL ORDER BY id`, [p.ws, NAME])).rows);
/** A makes 「課 A」 › 期中考 (first), B makes 「課 B」 › 期中考, before they exchange. */
async function madeApart(a: Peer, b: Peer): Promise<void> {
  await makeTag(a, P1, "課 A"); await makeTag(a, T1, NAME, P1);
  await makeTag(b, P2, "課 B"); await makeTag(b, T2, NAME, P2);
}
/** Both tags, each under its parent, with the same slugs on every node: A's (the earlier claim) keeps the name, B's gives way. */
const BOTH = [{ id: T1, parent: P1, slug: `tag-${NAME}` }, { id: T2, parent: P2, slug: `tag-${NAME}-${T2.slice(0, 8)}` }];

describe.skipIf(!isTestDatabase())("two tags of one name under different parents, made apart", () => {
  for (const order of ["A to B first", "B to A first"] as const) {
    it(`two nodes, ${order}: both tags on both, each under its parent, the same slugs`, async () => {
      const [a, b] = await threePeers(open);
      await madeApart(a!, b!);
      const [x, y] = order === "A to B first" ? [a!, b!] : [b!, a!];
      await exchange(x, y); await exchange(y, x);
      for (const p of [a!, b!]) expect(await tagsOf(p), p.name).toEqual(BOTH);
      await expectSame(a!, b!, "A and B");
    }, 600_000);
  }

  for (const relay of [true, false]) {
    it(relay ? "three nodes: C takes both tags in one bundle (B relays A's): both under their parents, the same slugs on all three"
      : "three nodes: C takes A's tag, then B's: the same", async () => {
      const [a, b, c] = await threePeers(open);
      await madeApart(a!, b!);
      if (relay) { await exchange(a!, b!); await exchange(b!, c!); }
      else { await exchange(a!, c!); await exchange(b!, c!); }
      expect(await tagsOf(c!), "C").toEqual(BOTH);
      for (const [x, y] of [[c!, a!], [c!, b!], [a!, b!], [b!, a!]] as const) await exchange(x, y);
      for (const p of [a!, b!, c!]) expect(await tagsOf(p), p.name).toEqual(BOTH);
      await expectSame(a!, b!, "A and B");
      await expectSame(a!, c!, "A and C");
    }, 600_000);
  }

  it("a new node filled from a snapshot that holds both: both under their parents, the slugs of the node it came from", async () => {
    const [a, b] = await threePeers(open);
    await madeApart(a!, b!);
    await exchange(b!, a!);
    const d = await openNode("d");
    open.push(d);
    const world = { ws: a!.ws, owner: a!.owner };
    await fillFrom(d, world, await capture(a!.node, world, 12_000));
    expect(await tagsOf({ ...a!, name: "D", node: d }), "D").toEqual(BOTH);
  }, 600_000);

  it("control: the deferred columns a foreign key checks are still written empty until every row is in; a note's parent is written as carried", async () => {
    const [a] = await threePeers(open);
    const emptied = await onNode(a!.node, async () => Object.fromEntries(await Promise.all(SNAPSHOT_SPECS.filter((s) => s.deferred?.length)
      .map(async (s) => [s.table, [...await columnsEmptyUntilAllIn(s)].sort()] as const))));
    // the home note has no foreign key since migration 293: written as carried, as a note's parent
    expect(emptied).toEqual({ workspaces: ["owner_actor_id"], content_nodes: [], block_nodes: ["parent_block_id"] });
  }, 600_000);
});
