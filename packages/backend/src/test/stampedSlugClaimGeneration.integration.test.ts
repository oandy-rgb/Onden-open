// Which of two live notes that want one name keeps it (content_nodes_settle_slugs; spine/noteSlugs.ts claimOf for a move here): the earlier claim, a claim being
// the latest write of the note's creation, slug, deletion and space IN THE GENERATION IT IS IN. A field that follows the note's creation keeps, beside it, the
// writes of earlier generations nothing ended (their rescue) and those of a later one whose creation has not arrived; its stamp row is then one of those
// (dbUnits.ts latestGenerationFirst). Read as a claim, a rename made in the note's first generation on a node whose clock was ahead made the note made again
// later look newer than a note made after it, and the note made first gave its name away. Real databases: a PGlite each, or a database of the test server on a
// real Postgres; dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, expectSame, threePeers, withClockAhead, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const NAME = "Lecture notes";
const SLUG = "lecture-notes";
const make = (p: Peer, id: string | undefined, title: string) => onNode(p.node, async () => (await p.call("POST", "/api/nodes", { ...(id ? { id } : {}), title, markdown: title, space_id: p.space })) as { id: string });
const purge = (p: Peer, id: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${id}`);
  const plan = (await p.call("GET", `/api/nodes/${id}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: plan.ids });
});
const slugOf = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ slug: string }>(`SELECT slug FROM content_nodes WHERE workspace_id = $1 AND id = $2`, [p.ws, id])).rows[0]?.slug);
/** The generations of the heads `slug` of the note holds on a node (its stamp row first). */
const slugHeads = (p: Peer, id: string) => onNode(p.node, async () => [
  ...(await q<{ gen: number }>(`SELECT gen FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'slug'`, [p.ws, id])).rows,
  ...(await q<{ gen: number }>(`SELECT gen FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'slug'`, [p.ws, id])).rows].map((r) => r.gen));

describe.skipIf(!isTestDatabase())("a note's claim to its name is of the generation it is in", () => {
  it("a note made again keeps its name over a note made after it, though a rename of its first generation (a clock ahead) is kept beside it", async () => {
    const [a, b, c] = await threePeers(open);
    const x = (await make(a!, undefined, "First name")).id;
    await exchange(a!, b!); await exchange(a!, c!);
    // without exchanging: C renames X in its first generation, its clock 5 minutes ahead; A deletes X for good and makes it again as NAME (its second
    // generation: the slug follows the creation); then B makes another note of NAME
    await withClockAhead(5 * 60_000, () => onNode(c!.node, () => c!.call("PATCH", `/api/nodes/${x}`, { title: "Renamed on C" })));
    await purge(a!, x);
    await make(a!, x, NAME);
    const y = (await make(b!, undefined, NAME)).id;
    for (let round = 0; round < 2; round++) for (const [s, r] of [[c, a], [b, a], [a, b], [a, c], [b, c], [c, b]] as const) await exchange(s!, r!);
    // control: the rename of the first generation was not held by A's delete, so it is kept beside the creation of the second (its rescue): the only head of `slug`
    for (const p of [a!, b!, c!]) expect(await slugHeads(p, x), `${p.name}: the heads of X's slug`).toEqual([1]);
    for (const p of [a!, b!, c!]) {
      expect(await slugOf(p, x), `${p.name}: X, made again before Y was made, keeps the name`).toBe(SLUG);
      expect(await slugOf(p, y), `${p.name}: Y gives way`).toBe(`${SLUG}-${y.slice(0, 8)}`);
    }
    await expectSame(a!, b!, "A and B"); await expectSame(a!, c!, "A and C");
    await assertCanonicalStores([a!, b!, c!]);
  }, 600_000);
});
