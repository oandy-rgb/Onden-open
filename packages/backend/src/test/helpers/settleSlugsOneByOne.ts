// The one-note-at-a-time settleSlugs as it was before transport item 21 (spine/noteSlugs.ts settleSlugs now works the same rule out as a set): kept only as
// the reference test/settleSlugsBatch.integration.test.ts compares the set version with, on random subtrees. Three statements a note, more where two meet.
import { snapshotRows } from "../../spine/snapshotSql.js";
import { NO_SPACE, holdsUniqueKeysSql } from "../../spine/nodeSql.js";
import { freeSlug } from "../../spine/noteSlugs.js";
import { compareOps } from "../../hlc.js";

// the claim as it was read then (a copy: the module keeps its own private, so the reference does not lean on the code it checks)
type Claim = { hlc: { wall: number; counter: number }; origin: string; seq: number; named: boolean };
const laterClaim = (a: Claim, b: Claim): number => compareOps(a, b);
const NO_CLAIM: Claim = { hlc: { wall: 0, counter: 0 }, origin: "", seq: 0, named: true };
async function claimOf(workspaceId: string, ids: readonly string[]): Promise<Map<string, Claim>> {
  const rows = (await snapshotRows<{ id: string; origin: string; seq: string; wall: string; counter: number; named: boolean }>(
    `WITH RECURSIVE up(start, id, parent, depth) AS (
       SELECT c.id, c.id, c.parent_id, 0 FROM content_nodes c WHERE c.workspace_id = $1 AND c.id = ANY($2::uuid[])
       UNION ALL
       SELECT u.start, p.id, p.parent_id, u.depth + 1 FROM up u JOIN content_nodes p ON p.id = u.parent
        WHERE NOT content_nodes_at_top(u.parent) AND u.depth < 10000
     )
     SELECT u.start::text AS id, s.origin, s.seq::text AS seq, s.hlc_wall::text AS wall, s.hlc_counter AS counter, (u.depth = 0 AND s.field IN ('*', 'title')) AS named
       FROM up u JOIN sync_stamps s ON s.workspace_id = $1 AND s.table_name = 'content_nodes' AND s.row_key = u.id::text
      WHERE s.field = 'parent' OR (s.field = 'space' AND content_nodes_at_top(u.parent)) OR (u.depth = 0 AND s.field IN ('*', 'title', 'deleted'))`,
    [workspaceId, ids])).rows;
  const out = new Map<string, Claim>(ids.map((id) => [id, NO_CLAIM]));
  for (const r of rows) {
    const c: Claim = { hlc: { wall: Number(r.wall), counter: r.counter }, origin: r.origin, seq: Number(r.seq), named: r.named };
    const order = laterClaim(c, out.get(r.id)!);
    // one write that set the title and the place (a note made under a parent) is a place: its slug is not the title's alone
    if (order > 0 || (order === 0 && !c.named)) out.set(r.id, c);
  }
  return out;
}


async function givesWay(workspaceId: string, a: string, b: string): Promise<{ id: string; named: boolean }> {
  const claims = await claimOf(workspaceId, [a, b]);
  const order = laterClaim(claims.get(a)!, claims.get(b)!);
  const id = (order === 0 ? a > b : order > 0) ? a : b;
  return { id, named: claims.get(id)!.named };
}

const setSlug = (workspaceId: string, id: string, slug: string) =>
  snapshotRows(`UPDATE content_nodes SET slug = $3 WHERE workspace_id = $1 AND id = $2::uuid`, [workspaceId, id, slug]);

export async function settleSlugsOneByOne(workspaceId: string, wanted: readonly { id: string; slug: string }[]): Promise<void> {
  for (const { id, slug } of [...wanted].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const row = (await snapshotRows<{ live: boolean; space: string | null }>(`SELECT (${holdsUniqueKeysSql()}) AS live, space_id::text AS space FROM content_nodes WHERE workspace_id = $1 AND id = $2::uuid`, [workspaceId, id])).rows[0];
    if (!row) continue;
    if (!row.live) { await setSlug(workspaceId, id, slug); continue; }
    const other = (await snapshotRows<{ id: string }>(
      `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND COALESCE(space_id, '${NO_SPACE}'::uuid) = $4::uuid AND slug = $2 AND ${holdsUniqueKeysSql()} AND id <> $3::uuid`,
      [workspaceId, slug, id, row.space ?? NO_SPACE])).rows[0];
    if (!other) { await setSlug(workspaceId, id, slug); continue; }
    const loser = await givesWay(workspaceId, id, other.id);
    const renamed = (by: string) => (loser.named ? Promise.resolve(`${slug}-${by.split("-")[0]}`) : freeSlug(workspaceId, slug, { excludeId: by, spaceId: row.space }));
    if (loser.id === id) { await setSlug(workspaceId, id, await renamed(id)); continue; }
    await setSlug(workspaceId, other.id, `~${other.id}`);
    await setSlug(workspaceId, id, slug);
    await setSlug(workspaceId, other.id, await renamed(other.id));
  }
}
