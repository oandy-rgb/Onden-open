// A note's slug: the one rule (D55) and how every node ends with the same slug (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.12.6; batch 4a,
// then batch 5: migration 235).
// THE WRITE PATH derives it: `slugFor` from the title, then `freeSlug` gives the first of `base`, `base-2`, `base-3`… no live note of the space holds
// (services/nodes.ts uniqueSlug). A move here (services/spaces.ts) gives way to the notes already in the target space (`settleSlugs`: the notes it writes have
// the latest claim), so a published address changes only by its own note's writes, as on main.
// THE SLUG IS A UNIT since batch 5: the slug the write chose is `written_slug` (the unit `slug`), stamped and carried; on the node that writes it is the slug
// (the BEFORE trigger content_nodes_written_slug). A node that TAKES a bundle gives the slug from replicated state only (`settleReceivedSlugs`, the SQL function
// content_nodes_settle_slugs): among the live notes of a space that want one name, the one with the earliest claim has it, every other one has
// `<name>-<first eight of its id>`. A claim is the latest stamp of the note's OWN creation, slug, deletion and written space (`SLUG_CLAIM_FIELDS`), every head of them of the
// generation the note is in (migration 314: not a write of an earlier generation kept as its rescue); not its
// place (the owner, 2026-11-23: a move in the tree within the space keeps a published address), nor its title (a title edit that keeps the slug is no rename).
// A move's `~<id>` is no written slug (the BEFORE trigger skips it), so a note under a moved one that keeps its slug writes nothing of it.
// A local write that changes one of those for a live note settles its old group again when a note of it gave way (content_nodes_slug_group_left: none on a
// single server), and a bundle settles the old and new groups of every note it bears on: so the slugs are a function of the writes a node holds, in any order of
// delivery, with any number of notes on one name (test/receivedDerivation.integration.test.ts).
import { slugify } from "@onden/markdown";
import { isCanvas, isTag } from "@onden/markdown/contract";
import { snapshotRows } from "./snapshotSql.js";
import { NO_SPACE, holdsUniqueKeysSql } from "./nodeSql.js";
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
    let where = `workspace_id = $1 AND slug = $2 AND ${holdsUniqueKeysSql()}`;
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
const laterClaim = (a: Claim, b: Claim): number => compareOps(a, b);
/** The oldest claim there is: a note whose writes this node holds no stamp of (a row older than stamps, migration 202's genesis stamps are `wall` 0 too). */
const NO_CLAIM: Claim = { hlc: { wall: 0, counter: 0 }, origin: "", seq: 0, named: true };

/**
 * Each note's claim to the name it has where it is (see the header): the latest of the stamps of its creation (`*`), title and deletion, the `parent` of it and of
 * every note above it, and the `space` of the note at the top (migration 218 content_nodes_at_top: a note under another note is in its space). Every head of
 * those units counts (sync_stamps and sync_stamp_heads), and only those of the generation each note is in (sync_note_gen): a write of an earlier generation kept
 * as its rescue, or of a later one waiting for its creation, is no claim of the note as it is (migration 314, as content_nodes_settle_slugs). One recursive
 * query for any number of notes.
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
       FROM up u JOIN (SELECT workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, gen FROM sync_stamps
                       UNION ALL SELECT workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, gen FROM sync_stamp_heads) s
         ON s.workspace_id = $1 AND s.table_name = 'content_nodes' AND s.row_key = u.id::text AND s.gen = sync_note_gen($1, u.id)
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

/** Of `a` and `b`, the one that gives way (the later claim; of two equal claims, one write, the larger id), and whether its claim is a name (see the header). */
function givesWay(claims: ReadonlyMap<string, Claim>, a: string, b: string): { id: string; named: boolean } {
  const order = laterClaim(claims.get(a)!, claims.get(b)!);
  const id = (order === 0 ? a > b : order > 0) ? a : b;
  return { id, named: claims.get(id)!.named };
}

/** A slug's place in the unique index content_nodes_space_slug_uq: its space (none: NO_SPACE) and the slug. */
const keyOf = (space: string | null, slug: string): string => `${space ?? NO_SPACE} ${slug}`;

/**
 * Who holds which slug among the live notes of the spaces `settleSlugs` looks at, as the notes it gives slugs stand after each one it has settled: what the
 * one-by-one rule read from the database before each note, read once and then kept here. A slug is known once a read covered it: `exact` (that slug in that
 * space), or `prefix` (every slug of a space that starts with `<base>-`, the only names a note that gives way may take). A slug no read covered is read
 * on its own (`readMissing`), so the answer is the database's whatever the notes are.
 */
class SlugHolders {
  private readonly held = new Map<string, string>();
  private readonly exact = new Set<string>();
  private readonly prefix: { space: string; base: string }[] = [];
  /** where each note known here holds its slug now (a note this settle gave a slug: that one, whatever the database says) */
  private readonly at = new Map<string, string>();
  constructor(private readonly workspaceId: string) {}

  /** The live notes the database says hold the slugs `pairs` (exact) or the slugs that start with a base of `bases` and `-` (prefix), as of before this settle. */
  async load(pairs: readonly { space: string | null; slug: string }[], bases: readonly { space: string | null; base: string }[] = []): Promise<void> {
    const want = pairs.filter((p) => !this.knows(p.space, p.slug));
    const starts = bases.filter((b) => !this.prefix.some((p) => p.space === (b.space ?? NO_SPACE) && p.base === b.base));
    if (!want.length && !starts.length) return;
    // in the form of the unique index (workspace_id, COALESCE(space_id, zero uuid), slug) WHERE deleted_at IS NULL: an index look-up a slug; the prefixes
    // read the notes of their space (only where a note gives way)
    const rows = (await snapshotRows<{ id: string; space: string; slug: string }>(
      `SELECT c.id::text, k.space::text, c.slug FROM unnest($2::uuid[], $3::text[]) AS k(space, slug)
         JOIN content_nodes c ON c.workspace_id = $1 AND COALESCE(c.space_id, '${NO_SPACE}'::uuid) = k.space AND c.slug = k.slug AND ${holdsUniqueKeysSql("c")}
       UNION
       SELECT c.id::text, k.space::text, c.slug FROM unnest($4::uuid[], $5::text[]) AS k(space, base)
         JOIN content_nodes c ON c.workspace_id = $1 AND COALESCE(c.space_id, '${NO_SPACE}'::uuid) = k.space AND ${holdsUniqueKeysSql("c")}
          AND (c.slug = k.base OR starts_with(c.slug, k.base || '-'))`,
      [this.workspaceId, want.map((p) => p.space ?? NO_SPACE), want.map((p) => p.slug), starts.map((b) => b.space ?? NO_SPACE), starts.map((b) => b.base)])).rows;
    for (const p of want) this.exact.add(keyOf(p.space, p.slug));
    for (const b of starts) this.prefix.push({ space: b.space ?? NO_SPACE, base: b.base });
    // a note this settle gave another slug holds that one, whatever it held before
    for (const r of rows) if (!this.at.has(r.id)) { this.at.set(r.id, keyOf(r.space, r.slug)); this.held.set(keyOf(r.space, r.slug), r.id); }
  }

  private knows(space: string | null, slug: string): boolean {
    const s = space ?? NO_SPACE;
    return this.exact.has(keyOf(space, slug)) || this.prefix.some((p) => p.space === s && (slug === p.base || slug.startsWith(`${p.base}-`)));
  }

  /** The live note that holds `slug` in `space` now, but `except`. */
  async holder(space: string | null, slug: string, except: string): Promise<string | null> {
    if (!this.knows(space, slug)) await this.load([{ space, slug }]);
    const id = this.held.get(keyOf(space, slug));
    return id && id !== except ? id : null;
  }

  /** `id` (live, in `space`) holds `slug` now, and no longer the slug it held. */
  take(id: string, space: string | null, slug: string): void {
    const was = this.at.get(id);
    if (was !== undefined && this.held.get(was) === id) this.held.delete(was);
    this.at.set(id, keyOf(space, slug));
    this.held.set(keyOf(space, slug), id);
  }

  /** freeSlug as of now: the first of `base`, `base-2`, `base-3`… no live note of `space` but `except` holds. */
  async free(space: string | null, base: string, except: string): Promise<string> {
    await this.load([], [{ space, base }]);
    for (let slug = base, i = 2; ; slug = `${base}-${i++}`) if (!(await this.holder(space, slug, except))) return slug;
  }
}

/**
 * Give each note of `wanted` (which holds a name no note has, `~` and its id, or its slug already) the slug it wants, in id order. Where another live note of its
 * space holds it, the one that claimed it later takes the first free one from it (the notes a move here writes, whose claim is this node's latest write, and
 * under them). In the caller's transaction. Where a note is moved here (services/spaces.ts); a bundle's notes take theirs by `settleReceivedSlugs`.
 *
 * As a set (transport proposal §4 item 21): the rule is the one-note-at-a-time rule it was (each note in id order sees the slugs the notes before it took), worked
 * out in memory from one read of the notes, one of the slugs they want (and, where one gives way, of the names it may take), and the claims of the notes that
 * meet (claimOf: one recursive query); then written in two statements: the notes that give a slug up let go of it first, then every note takes its slug. The rows
 * and stamps it leaves are the one-at-a-time version's (test/settleSlugsBatch.integration.test.ts runs both on random subtrees). 1,000 notes: about 6 statements.
 * EXCEPT where a note that gave way to a received name (slug ≠ written_slug, content_nodes_settle_slugs) is in a group these writes touch: each write of the
 * one-at-a-time rule fires content_nodes_slug_group_left, which settles that group in the middle of the loop, and the later notes read what it settled (only a workspace
 * that took bundles has such a note). That interleaving is not worked out in memory: such a call runs the one-at-a-time rule (`settleOneByOne`).
 * A single server has no such note (the index content_nodes_slug_losers is empty), so it always takes the set.
 */
export async function settleSlugs(workspaceId: string, wanted: readonly { id: string; slug: string }[]): Promise<void> {
  if (!wanted.length) return;
  const order = [...wanted].sort((a, b) => (a.id < b.id ? -1 : 1));
  // one key look-up an id (an id list next to workspace_id is planned as a read of the workspace when the table looks small: issue #2021)
  const rows = new Map((await snapshotRows<{ id: string; live: boolean; space: string | null; slug: string; written: string | null }>(
    `SELECT c.id::text, (${holdsUniqueKeysSql("c")}) AS live, c.space_id::text AS space, c.slug, c.written_slug AS written
       FROM (SELECT DISTINCT unnest($2::uuid[]) AS id) k CROSS JOIN LATERAL (SELECT id, space_id, slug, written_slug, deleted_at FROM content_nodes WHERE id = k.id AND workspace_id = $1 OFFSET 0) c`,
    [workspaceId, order.map((w) => w.id)])).rows.map((r) => [r.id, r] as const));
  // the groups a write here may leave (content_nodes_slug_group_left: the OLD written_slug of each note written): the names the notes have written and want, the
  // names a holder that gives way has (its slug is a wanted one), and every name a note that gives way may take (`<wanted>-…`). A note of one of them that gave way
  // to a received name: the one-at-a-time rule (the header). One probe of the index of such notes
  const wantedNames = [...new Set(order.map((w) => w.slug))];
  const names = [...new Set([...wantedNames, ...[...rows.values()].map((r) => r.written).filter((n): n is string => n !== null)])];
  const gaveWay = (await snapshotRows<{ any: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM content_nodes c WHERE c.workspace_id = $1 AND c.slug IS DISTINCT FROM c.written_slug AND left(c.slug, 1) <> '~'
        AND (c.written_slug = ANY($2::text[]) OR c.slug = ANY($3::text[]) OR EXISTS (SELECT 1 FROM unnest($3::text[]) w WHERE starts_with(c.written_slug, w || '-')))) AS any`,
    [workspaceId, names, wantedNames])).rows[0]!.any;
  if (gaveWay) return settleOneByOne(workspaceId, order);
  const live = order.filter((w) => rows.get(w.id)?.live);
  const holders = new SlugHolders(workspaceId);
  await holders.load(live.map((w) => ({ space: rows.get(w.id)!.space, slug: w.slug })));

  // the notes that may meet another on a name: a slug two of them want, or one a note holds already. Their names, and the claims of them and of the holders,
  // are read now in one statement each; a meeting no one foresaw (a slug a note that gave way took, wanted by a later one) reads its own
  const wantedBy = new Map<string, string[]>();
  for (const w of live) { const k = keyOf(rows.get(w.id)!.space, w.slug); wantedBy.set(k, [...(wantedBy.get(k) ?? []), w.id]); }
  const meeting: string[] = [], bases: { space: string | null; base: string }[] = [];
  for (const w of live) {
    const space = rows.get(w.id)!.space;
    const other = await holders.holder(space, w.slug, w.id);
    if (!other && wantedBy.get(keyOf(space, w.slug))!.length < 2) continue;
    meeting.push(w.id, ...(other ? [other] : []));
    bases.push({ space, base: w.slug });
  }
  const claims = meeting.length ? await claimOf(workspaceId, [...new Set(meeting)]) : new Map<string, Claim>();
  if (bases.length) await holders.load([], bases);
  const claimsOf = async (...ids: string[]): Promise<ReadonlyMap<string, Claim>> => {
    const missing = ids.filter((id) => !claims.has(id));
    if (missing.length) for (const [id, c] of await claimOf(workspaceId, missing)) claims.set(id, c);
    return claims;
  };

  const final = new Map<string, string>();
  for (const { id, slug } of order) {
    const row = rows.get(id);
    if (!row) continue;
    if (!row.live) { final.set(id, slug); continue; }
    const other = await holders.holder(row.space, slug, id);
    if (!other) { holders.take(id, row.space, slug); final.set(id, slug); continue; }
    const loser = givesWay(await claimsOf(id, other), id, other);
    const renamed = (by: string) => (loser.named ? Promise.resolve(`${slug}-${by.split("-")[0]}`) : holders.free(row.space, slug, by));
    if (loser.id === id) { const s = await renamed(id); holders.take(id, row.space, s); final.set(id, s); continue; }
    // the note that held it gives way: it lets go of the name first, so the first free one from it is not the name itself
    holders.take(other, row.space, `~${other}`);
    holders.take(id, row.space, slug); final.set(id, slug);
    const s = await renamed(other); holders.take(other, row.space, s); final.set(other, s);
  }
  const ids = [...final.keys()], slugs = [...final.values()];
  // a note that held a slug and ends with another lets go of it first (the one-at-a-time version wrote `~<id>` on the note that gave way before it took
  // another), so no note takes a slug another still holds within the one statement after it; a `~<id>` is no written slug (content_nodes_written_slug)
  if ([...final].some(([id, slug]) => { const r = rows.get(id); return !r || (r.live && r.slug !== slug && !r.slug.startsWith("~")); })) {
    await snapshotRows(
      `UPDATE content_nodes c SET slug = '~' || c.id::text FROM unnest($2::uuid[], $3::text[]) AS v(id, slug)
        WHERE c.workspace_id = $1 AND c.id = v.id AND ${holdsUniqueKeysSql("c")} AND c.slug <> v.slug AND left(c.slug, 1) <> '~'`, [workspaceId, ids, slugs]);
  }
  await snapshotRows(
    `UPDATE content_nodes c SET slug = v.slug FROM unnest($2::uuid[], $3::text[]) AS v(id, slug) WHERE c.workspace_id = $1 AND c.id = v.id`,
    [workspaceId, ids, slugs]);
}

const setSlug = (workspaceId: string, id: string, slug: string) =>
  snapshotRows(`UPDATE content_nodes SET slug = $3 WHERE workspace_id = $1 AND id = $2::uuid`, [workspaceId, id, slug]);

/** settleSlugs one note at a time, each reading the database as the notes before it left it (and as content_nodes_slug_group_left settled it meanwhile):
 *  where a note that gave way to a received name is in play (settleSlugs says why). `order`: by id. Three statements a note, more where two meet. */
async function settleOneByOne(workspaceId: string, order: readonly { id: string; slug: string }[]): Promise<void> {
  for (const { id, slug } of order) {
    const row = (await snapshotRows<{ live: boolean; space: string | null }>(`SELECT (${holdsUniqueKeysSql()}) AS live, space_id::text AS space FROM content_nodes WHERE workspace_id = $1 AND id = $2::uuid`, [workspaceId, id])).rows[0];
    if (!row) continue;
    if (!row.live) { await setSlug(workspaceId, id, slug); continue; }
    // in the exact form of the unique index content_nodes_space_slug_uq, so it is one index lookup (issue #2021)
    const other = (await snapshotRows<{ id: string }>(
      `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND COALESCE(space_id, '${NO_SPACE}'::uuid) = $4::uuid AND slug = $2 AND ${holdsUniqueKeysSql()} AND id <> $3::uuid`,
      [workspaceId, slug, id, row.space ?? NO_SPACE])).rows[0];
    if (!other) { await setSlug(workspaceId, id, slug); continue; }
    const loser = givesWay(await claimOf(workspaceId, [id, other.id]), id, other.id);
    const renamed = (by: string) => (loser.named ? Promise.resolve(`${slug}-${by.split("-")[0]}`) : freeSlug(workspaceId, slug, { excludeId: by, spaceId: row.space }));
    if (loser.id === id) { await setSlug(workspaceId, id, await renamed(id)); continue; }
    // the note that held it gives way: it lets go of the name first, so the first free one from it is not the name itself
    await setSlug(workspaceId, other.id, `~${other.id}`);
    await setSlug(workspaceId, id, slug);
    await setSlug(workspaceId, other.id, await renamed(other.id));
  }
}
