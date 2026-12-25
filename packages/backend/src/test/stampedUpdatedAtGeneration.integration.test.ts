// A note's `updated_at` counts only the writes of the generation the note is in (migration 336 sync_updated_at_wall). A write of its earlier generation that its
// permanent delete had not seen is kept beside the note made again (its rescue) and is no edit of the note as it is. Counted, it moved the time on a node that took
// it together with a write of the note made again, and not on one that took it alone: the same stamps, two times (stampedBundleTwoProcess, PROPS_SEED=1549546375).
// Real databases: a PGlite each, or a database of the test server on a real Postgres; dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, expectSame, threePeers, withClockAhead, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const make = (p: Peer, id: string | undefined, title: string) => onNode(p.node, async () => (await p.call("POST", "/api/nodes", { ...(id ? { id } : {}), title, markdown: title, space_id: p.space })) as { id: string });
const rename = (p: Peer, id: string, title: string) => onNode(p.node, () => p.call("PATCH", `/api/nodes/${id}`, { title }));
const purge = (p: Peer, id: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${id}`);
  const plan = (await p.call("GET", `/api/nodes/${id}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: plan.ids });
});
const updatedAt = (p: Peer, id: string) => onNode(p.node, async () => Number((await q<{ t: string }>(`SELECT (extract(epoch FROM updated_at) * 1000)::bigint::text AS t FROM content_nodes WHERE workspace_id = $1 AND id = $2`, [p.ws, id])).rows[0]!.t));
/** The clock and generation of each head of the note's title a node holds. */
const titleHeads = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ gen: number; wall: string }>(
  `SELECT gen, hlc_wall::text AS wall FROM (SELECT gen, hlc_wall FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title'
     UNION ALL SELECT gen, hlc_wall FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title') x ORDER BY gen`, [p.ws, id])).rows);

describe.skipIf(!isTestDatabase())("a note's updated_at is of the generation it is in", () => {
  it("a rename of the note's first generation (a clock ahead) does not move the time of the note made again, whichever writes it arrives with", async () => {
    const [a, b, c] = await threePeers(open);
    const x = (await make(a!, undefined, "First name")).id;
    await exchange(a!, b!); await exchange(a!, c!);
    // without exchanging: C renames X in its first generation, its clock 5 minutes ahead; A deletes X for good and makes it again
    await withClockAhead(5 * 60_000, () => rename(c!, x, "Renamed on C"));
    await purge(a!, x);
    await make(a!, x, "Made again");
    await exchange(a!, b!); // B holds the note made again (a row it makes takes the sender's time: only a row that was there works its own out)
    await rename(a!, x, "Made again, renamed");
    const time = await updatedAt(a!, x);
    await exchange(c!, a!); // A takes C's rename alone
    await exchange(a!, b!); // B takes it together with A's rename of the note as it is
    for (let round = 0; round < 2; round++) for (const [s, r] of [[a, c], [c, a], [b, a], [a, b]] as const) await exchange(s!, r!);
    for (const p of [a!, b!, c!]) {
      const heads = await titleHeads(p, x);
      // control: C's rename is kept on every node, and its clock is later than every write of the note as it is
      expect(heads.map((h) => h.gen), `${p.name}: the generations of the heads of X's title`).toEqual([1, 2]);
      expect(Number(heads[0]!.wall), `${p.name}: C's clock`).toBeGreaterThan(Number(heads[1]!.wall));
      expect(await updatedAt(p, x), `${p.name}: the time of the rename on A`).toBe(time);
    }
    await expectSame(a!, b!, "A and B"); await expectSame(a!, c!, "A and C");
    await assertCanonicalStores([a!, b!, c!]);
  }, 600_000);
});
