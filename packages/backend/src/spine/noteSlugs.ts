// A note's slug: the one rule (D55) and how every node ends with the same slug (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.12.6; batch 4a,
// then batch 5: migration 235).
// THE WRITE PATH derives it: `slugFor` from the title, then `freeSlug` gives the first of `base`, `base-2`, `base-3`… no live note of the space holds
// (services/nodes.ts uniqueSlug). A move here (services/spaces.ts) gives way to the notes already in the target space (`settleSlugs`: the notes it writes have
// the latest claim), so a published address changes only by its own note's writes, as on main.
// THE SLUG IS A UNIT since batch 5: the slug the write chose is `written_slug` (the unit `slug`), stamped and carried; on the node that writes it is the slug
// (the BEFORE trigger content_nodes_written_slug). A node that TAKES a bundle gives the slug from replicated state only (`settleReceivedSlugs`, the SQL function
// content_nodes_settle_slugs): among the live notes of a space that want one name, the one with the earliest claim has it, every other one has
// `<name>-<first eight of its id>`. A claim is the latest stamp of the note's OWN creation, slug, deletion and written space (`SLUG_CLAIM_FIELDS`); not its
// place (the owner, 2026-11-23: a move in the tree within the space keeps a published address), nor its title (a title edit that keeps the slug is no rename).
// A move's `~<id>` is no written slug (the BEFORE trigger skips it), so a note under a moved one that keeps its slug writes nothing of it.
// A local write that changes one of those for a live note settles its old group again when a note of it gave way (content_nodes_slug_group_left: none on a
// single server), and a bundle settles the old and new groups of every note it bears on: so the slugs are a function of the writes a node holds, in any order of
// delivery, with any number of notes on one name (test/receivedDerivation.integration.test.ts).
import { slugify } from "@onden/markdown";
import { isCanvas, isTag } from "@onden/markdown/contract";
import { snapshotRows } from "./snapshotSql.js";
import { NO_SPACE, liveNodeSql } from "./nodeSql.js";
import { compareOps } from "../hlc.js";

/** What slugFor needs to know about a node: its kind and, for the kinds whose
 *  slug does not follow the title, the slug it was given. */
export type SlugNode = { id?: string; node_type: string; slug?: string; reserved_key?: string | null };

/** The slug a title gives a node, before freeSlug's -2/-3 suffix (D55: the
 *  one rule). A note's is slugify(title); a tag's is `tag-` + slugify(name).
 *  Some slugs name the row, not its title, and never change: a task's
 *  `task-<uuid>`, a canvas's `canvas-<uuid>`, a reserved tag's
 *  `tag-<key>-<id6>` and a system row's `_name` (the Site Config note). */
export function slugFor(node: SlugNode, title: string): string {
  if (node.slug && (node.reserved_key || node.slug.startsWith("_") || (node.id && node.slug === `task-${node.id}`))) return node.slug;
  if (isCanvas(node) && node.id) return `canvas-${node.id}`;
  return isTag(node) ? `tag-${slugify(title)}` : slugify(title);
}

/** The first of `base`, `base-2`, `base-3`… that no live note holds: in `spaceId` when given (null: no space, a tag), else in the workspace; `excludeId` does not count. */
export async function freeSlug(workspaceId: string, base: string, opts: { excludeId?: string; spaceId?: string | null } = {}): Promise<string> {
  let slug = base;
  let i = 2;
  for (;;) {
    // the statement services/nodes.ts uniqueSlug ran before it moved here; the space compared as the unique slug index keys it (COALESCE to NO_SPACE), which is
    // `IS NOT DISTINCT FROM` for every space id, so that index answers it: as `space_id IS NOT DISTINCT FROM $n` a real Postgres read every live note of the
    // workspace for each slug tried, three times a note made (issue #2021)
    const params: unknown[] = [workspaceId, slug];
    let where = `workspace_id = $1 AND slug = $2 AND ${liveNodeSql()}`;
    if (opts.excludeId) where += ` AND id <> $${params.push(opts.excludeId)}`;
    if (opts.spaceId !== undefined) where += ` AND COALESCE(space_id, '${NO_SPACE}'::uuid) = COALESCE($${params.push(opts.spaceId)}::uuid, '${NO_SPACE}'::uuid)`;
    if ((await snapshotRows(`SELECT id FROM content_nodes WHERE ${where}`, params)).rows.length === 0) return slug;
    slug = `${base}-${i++}`;
  }
}

/** The units of a note whose stamps are its claim to its name where a bundle is taken (content_nodes_settle_slugs, migration 235; receivedDerivation.integration "the note that holds a name gets a title that gives the same slug" compares them). Only the
 *  note's own, so a change of any passes through its row and the group is settled again wherever it changes; not its place (`parent`): a note moved under
 *  another note of its space keeps its name (the owner's decision of 2026-11-23). Not its `title`: an edit of the title that leaves the slug as it was
 *  ("Foo" to "FOO") is no rename of its address, and a rename that changes the slug writes `slug` in the same write. */
export const SLUG_CLAIM_FIELDS: readonly string[] = ["*", "slug", "deleted", "space"];

/**
 * After a bundle is written: give each note of `ids` (which may hold `~` and its id meanwhile) and every live note that wants a name of `names` or of those notes the
 * slug replicated state gives it (the header). In the caller's transaction; writes `slug` only, no stamp (it is no unit).
 */
export async function settleReceivedSlugs(workspaceId: string, ids: readonly string[], names: readonly string[]): Promise<void> {
  if (!ids.length && !names.length) return;
  await snapshotRows(`SELECT content_nodes_settle_slugs($1::uuid, $2::uuid[], $3::text[])`, [workspaceId, [...ids].sort(), [...new Set(names)].sort()]);
}

/** A claim: the stamp in the order every node agrees on (hlc.ts compareOps, which stampedMerge/unit.ts compareStamps is), and whether it is a name. */
type Claim = { hlc: { wall: number; counter: number }; origin: string; seq: number; named: boolean };
const later = (a: Claim, b: Claim): number => compareOps(a, b);
/** The oldest claim there is: a note whose writes this node holds no stamp of (a row older than stamps, migration 202's genesis stamps are `wall` 0 too). */
const NO_CLAIM: Claim = { hlc: { wall: 0, counter: 0 }, origin: "", seq: 0, named: true };

/**
 * Each note's claim to the name it has where it is (see the header): the latest of the stamps of its creation (`*`), title and deletion, the `parent` of it and of
 * every note above it, and the `space` of the note at the top (migration 218 content_nodes_at_top: a note under another note is in its space).
 */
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
    const order = later(c, out.get(r.id)!);
    // one write that set the title and the place (a note made under a parent) is a place: its slug is not the title's alone
    if (order > 0 || (order === 0 && !c.named)) out.set(r.id, c);
  }
  return out;
}

/** Of `a` and `b`, the one that gives way (the later claim; of two equal claims, one write, the larger id), and whether its claim is a name (see the header). */
async function givesWay(workspaceId: string, a: string, b: string): Promise<{ id: string; named: boolean }> {
  const claims = await claimOf(workspaceId, [a, b]);
  const order = later(claims.get(a)!, claims.get(b)!);
  const id = (order === 0 ? a > b : order > 0) ? a : b;
  return { id, named: claims.get(id)!.named };
}

const setSlug = (workspaceId: string, id: string, slug: string) =>
  snapshotRows(`UPDATE content_nodes SET slug = $3 WHERE workspace_id = $1 AND id = $2::uuid`, [workspaceId, id, slug]);

/**
 * Give each note of `wanted` (which holds a name no note has, `~` and its id, or its slug already) the slug it wants, in id order. Where another live note of its
 * space holds it, the one that claimed it later takes the first free one from it (the notes a move here writes, whose claim is this node's latest write, and
 * under them). In the caller's transaction. Where a note is moved here (services/spaces.ts); a bundle's notes take theirs by `settleReceivedSlugs`.
 */
export async function settleSlugs(workspaceId: string, wanted: readonly { id: string; slug: string }[]): Promise<void> {
  for (const { id, slug } of [...wanted].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const row = (await snapshotRows<{ live: boolean; space: string | null }>(`SELECT (${liveNodeSql()}) AS live, space_id::text AS space FROM content_nodes WHERE workspace_id = $1 AND id = $2::uuid`, [workspaceId, id])).rows[0];
    if (!row) continue;
    if (!row.live) { await setSlug(workspaceId, id, slug); continue; }
    // in the exact form of the unique index content_nodes_space_slug_uq (workspace_id, COALESCE(space_id, zero uuid), slug) WHERE deleted_at IS NULL, so it is one index lookup.
    // Without the space term only the workspace prefix of the index applies: on a real Postgres with current statistics every lookup read the workspace's notes (one scan per note)
    const other = (await snapshotRows<{ id: string }>(
      `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND COALESCE(space_id, '${NO_SPACE}'::uuid) = $4::uuid AND slug = $2 AND ${liveNodeSql()} AND id <> $3::uuid`,
      [workspaceId, slug, id, row.space ?? NO_SPACE])).rows[0];
    if (!other) { await setSlug(workspaceId, id, slug); continue; }
    const loser = await givesWay(workspaceId, id, other.id);
    const renamed = (by: string) => (loser.named ? Promise.resolve(`${slug}-${by.split("-")[0]}`) : freeSlug(workspaceId, slug, { excludeId: by, spaceId: row.space }));
    if (loser.id === id) { await setSlug(workspaceId, id, await renamed(id)); continue; }
    // the note that held it gives way: it lets go of the name first, so the first free one from it is not the name itself
    await setSlug(workspaceId, other.id, `~${other.id}`);
    await setSlug(workspaceId, id, slug);
    await setSlug(workspaceId, other.id, await renamed(other.id));
  }
}
