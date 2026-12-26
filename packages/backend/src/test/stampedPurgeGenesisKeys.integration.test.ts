// A tag made before any node joined (the seed's `page` tag, its reserved role given up first) has its tag schema keys stamped `genesis`: every node holds the same genesis value, named by its content
// (stampedMerge/unit.ts genesisName), and a genesis cell always travels with its value (unit.ts rejectReason: a valueless genesis cell is malformed). When the tag
// is deleted for good on one node, the deleting node's clean-up takes every key stamp of the row with it (migration 291). A node that takes the delete kept the
// genesis key cells as writes the delete had not held (its `seen` cannot name a genesis value kept on a stamp row, migration 275), without their value (a key of a
// JSON column of a row that is gone keeps none) — a genesis cell with no value, which its next full resend sent and the other node refused as `bundle_malformed`.
// Now such a cell goes with the row on the receiving node too (dbRows.ts storeTable, `keptKeyCells`): both nodes hold the same stamps, and a full resend is taken.
// The negative control puts that cell, as the receiver kept it before, into a bundle: it is refused, so the green resend above is not a resend that carried none.
// SAFETY: databases made from the migrated template (new databases on a `_test` server, or PGlite); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { readStampsOf, type BundleItem } from "../spine/snapshotSql.js";
import { bundleOf } from "../spine/stampedBundle.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { admit, exchange, peerOf, purgeAsOwner, resendAll, take, type Peer } from "./helpers/stampedBundleWorld.js";
import { endExchange, endedByTheTest } from "./helpers/stampedEnding.js";
import { seedQ } from "./helpers/seedQ.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A and B (B joined from A's snapshot, each admits the other), and the seed's `page` tag, whose schema keys are genesis stamps. */
async function twoPeersAndSeedTag(): Promise<{ a: Peer; b: Peer; tag: string }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  // the tag gives its reserved role up before the snapshot (as a tag restored from a backup that predates its key): an ordinary tag, which a person may delete
  const tag = await onNode(na, async () => {
    const id = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND reserved_key = 'page'`, [world.ws])).rows[0]!.id;
    await seedQ(`UPDATE content_nodes SET reserved_key = NULL WHERE id = $1`, [id]);
    return id;
  });
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const a = peerOf("A", na, world), b = peerOf("B", nb, world);
  await admit(a, b);
  await admit(b, a);
  for (const p of [a, b]) expect(await keyStamps(p, tag), `${p.name}: the seed tag's schema keys are genesis stamps`).toEqual(expect.arrayContaining([expect.stringMatching(/ genesis:\d+$/)]));
  return { a, b, tag };
}

/** The stamps and heads `p` holds of the tag schema keys of `row`: field, origin:seq, and whether it is a removal. */
const keyStamps = (p: Peer, row: string) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 'stamp ' || field || ' ' || origin || ':' || seq || CASE WHEN deleted THEN ' deleted' ELSE '' END AS r FROM sync_stamps
    WHERE workspace_id = $1 AND table_name = 'content_nodes.tag_schema' AND row_key = $2
   UNION ALL SELECT 'head ' || field || ' ' || origin || ':' || seq FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes.tag_schema' AND row_key = $2
   ORDER BY 1`, [p.ws, row])).rows.map((x) => x.r));

/** B trashes the tag and deletes it for good (its own purge), and the two exchange both ways. */
async function purgeOnB(a: Peer, b: Peer, tag: string): Promise<void> {
  await onNode(b.node, () => b.call("DELETE", `/api/nodes/${tag}`));
  // (a tag is not deleted for good from History, notes only: the permanent delete as this node's own purge writes it)
  expect(await onNode(b.node, () => purgeAsOwner(b, [tag]))).toBe(1);
  await exchange(b, a);
  await exchange(a, b);
}

describe.skipIf(!isTestDb)("a seed-era tag deleted for good: its genesis schema keys go with it on every node", () => {
  it("B purges the seed's page tag, both exchange: neither keeps a key stamp of it, a full resend both ways is taken, and the ending finds nothing", async () => {
    const { a, b, tag } = await twoPeersAndSeedTag();
    await purgeOnB(a, b, tag);
    // the full resends first: before, A's carried the genesis cells it kept without their value, and B refused it (bundle_malformed)
    expect((await resendAll(a, b)).stored, "A's full resend").toBe(0);
    expect((await resendAll(b, a)).stored, "B's full resend").toBe(0);
    expect(await keyStamps(b, tag), "B, which deleted it").toEqual([]);
    expect(await keyStamps(a, tag), "A, which took the delete").toEqual([]);
    await endExchange([a, b]);
    endedByTheTest();
  }, 600_000);

  it("negative control: a genesis key cell of the dead tag sent without its value (what A kept before) is refused as malformed", async () => {
    const { a, b, tag } = await twoPeersAndSeedTag();
    // a genesis key stamp of the tag as the wire carries a stamp (its value is the row's column, not on the stamp)
    const genesis = (await onNode(a.node, () => readStampsOf(a.ws, [{ label: "content_nodes.tag_schema", rowKey: tag }]))).find((x) => x.origin === "genesis");
    expect(genesis, "a genesis key stamp of the tag").toBeDefined();
    await purgeOnB(a, b, tag);
    // A's full resend (what resendAll sends), with the cell added as A kept it before
    const bundle = bundleOf(JSON.parse(JSON.stringify(await onNode(a.node, () => readChangeBundle(a.owner, a.ws, {}, { realign: [], to: null, before: null })))));
    const kept: BundleItem = { kind: "life", table: "content_nodes.tag_schema", stamp: { ...genesis!, kept: null, heads: [] }, shredded_key: null };
    await expect(take(b, { ...bundle, items: [...bundle.items, kept] })).rejects.toMatchObject({ code: "bundle_malformed" });
    endedByTheTest();
  }, 600_000);
});
