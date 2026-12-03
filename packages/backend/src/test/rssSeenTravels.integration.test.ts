// A person's "seen" mark on a feed article travels by change bundle, keyed by (feed, person, guid) (migration 253; proposal rss-seen-sync-2026-12-03, way 乙).
// On two real databases that joined from one snapshot: a mark reaches the other node whether the article is there yet or comes later, and two nodes that each
// fetched the same article (two rows, two ids) show the same mark; two marks that contradict each other end as the later one on both, in either arrival order,
// with nothing kept beside it (dbUnits.ts `conflicts: "later-wins"`; negative control: without the setting the loser is kept as a head); the same mark made first
// on both nodes is one row; a received mark no honest writer makes is refused whole; a mark whose article this node never gets stays and shows nothing there.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { seenSql } from "../modules/rss/items.js";
import { markSeen } from "../modules/rss/staging.js";
import { mutatePersonal } from "../spine/mutate.js";
import type { ChangeBundle } from "../spine/snapshotSql.js";
import { sourceOf } from "../spine/stampedMerge/dbUnits.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, exchange, expectSame, peerOf, peerStateOf, resendAll, take, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Two nodes holding one workspace (B joined from A's snapshot), each taking the other's bundles, and a feed of A's space both hold. */
async function pair(): Promise<{ a: Peer; b: Peer; feed: string }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const a = peerOf("A", na, world), b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  const feed = randomUUID();
  await as(a, `INSERT INTO rss_subscriptions (id, workspace_id, space_id, title, url, created_by_actor_id) VALUES ($1, $2, $3, 'Feed', $4, $5)`,
    [feed, a.ws, a.space, `https://feed.test/${feed}.xml`, a.owner.id]);
  await exchange(a, b);
  return { a, b, feed };
}
const as = (p: Peer, sql: string, params: unknown[]) => onNode(p.node, () => writeAsOwner(p, sql, params));
const one = <T>(p: Peer, sql: string, params: unknown[]) => onNode(p.node, async () => (await q<T & object>(sql, params)).rows[0]);
/** This node fetched the article: a row of its own, under an id of its own (an article fetched before migration 201 has a random id on every node). */
const fetched = (p: Peer, feed: string, guid: string) => as(p, `INSERT INTO rss_staging (id, workspace_id, subscription_id, guid, title, body) VALUES ($1, $2, $3, $4, 'An article', 'text')`,
  [randomUUID(), p.ws, feed, guid]);
/** The person marks the article seen or unseen again on this node, as staging.ts markSeen writes it (by feed and guid; the time is now). */
const marks = (p: Peer, feed: string, guid: string, seen: boolean) => as(p,
  `INSERT INTO rss_seen (subscription_id, guid, workspace_id, actor_id, seen) VALUES ($1, $2, $3, $4, $5)
   ON CONFLICT (subscription_id, actor_id, guid) DO UPDATE SET seen = EXCLUDED.seen, seen_at = now()`, [feed, guid, p.ws, p.owner.id, seen]);
/** What the person sees of the article on this node (items.ts seenSql: the mark, else the stream's own seen_at); undefined while the node has no such article. */
const shown = async (p: Peer, feed: string, guid: string) => (await one<{ seen: boolean }>(p,
  `SELECT ${seenSql("$3")} AS seen FROM rss_staging WHERE subscription_id = $1 AND guid = $2`, [feed, guid, p.owner.id]))?.seen;
const marksOf = (p: Peer, feed: string) => onNode(p.node, async () => (await q<{ guid: string; seen: boolean }>(
  `SELECT guid, seen FROM rss_seen WHERE subscription_id = $1 ORDER BY guid`, [feed])).rows);
/** The other heads a node holds of rss_seen: none, whatever came in (later-wins). */
const headsOf = (p: Peer) => one<{ n: number }>(p, `SELECT count(*)::int AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'rss_seen'`, [p.ws]).then((r) => r!.n);
/** Each node takes the other's until nothing moves; then the two hold the same rows and stamps, and one more round and a full resend store nothing. */
async function settle(first: Peer, second: Peer, label: string): Promise<void> {
  await exchange(first, second); await exchange(second, first); await exchange(first, second);
  await expectSame(first, second, label);
  expect((await exchange(second, first)).stored, `${label}: one more round`).toBe(0);
  expect((await resendAll(first, second)).stored, `${label}: a full resend`).toBe(0);
}
type Row = Extract<ChangeBundle["items"][number], { kind: "row" }>;
const rowsOf = (bundle: ChangeBundle, table: string): Row[] => bundle.items.filter((i): i is Row => i.kind === "row" && i.table === table);

describe.skipIf(!isTestDb)("rss_seen travels by bundle, keyed by (feed, person, guid) (migration 253)", () => {
  for (const order of ["the mark first, then the article", "the article first, then the mark"] as const) {
    it(`a mark reaches the other node and shows on the article it fetched under another id: ${order}`, async () => {
      const { a, b, feed } = await pair();
      const guid = `g-${randomUUID()}`;
      await fetched(a, feed, guid);
      await marks(a, feed, guid, true);
      if (order === "the article first, then the mark") await fetched(b, feed, guid);
      await exchange(a, b);
      // the mark is made on B whether or not B holds the article: no foreign key to it
      expect(await marksOf(b, feed)).toEqual([{ guid, seen: true }]);
      if (order === "the mark first, then the article") {
        expect(await shown(b, feed, guid)).toBeUndefined();
        await fetched(b, feed, guid); // B's poll brings the article later: nothing is made again, the mark is simply there
      }
      expect(await shown(b, feed, guid)).toBe(true);
      expect(await shown(a, feed, guid)).toBe(true);
      // the two article rows have different ids; the mark names neither
      const ids = [await one<{ id: string }>(a, `SELECT id::text FROM rss_staging WHERE subscription_id = $1 AND guid = $2`, [feed, guid]),
        await one<{ id: string }>(b, `SELECT id::text FROM rss_staging WHERE subscription_id = $1 AND guid = $2`, [feed, guid])];
      expect(ids[0]).not.toEqual(ids[1]);
    }, 600_000);
  }

  for (const first of ["A", "B"] as const) {
    it(`both nodes fetched the same article and marked it the opposite ways: the later mark on both, nothing kept beside it (${first} sends first)`, async () => {
      const { a, b, feed } = await pair();
      const guid = `g-${randomUUID()}`;
      await fetched(a, feed, guid); await fetched(b, feed, guid);
      await marks(a, feed, guid, true);   // the phone: seen
      await marks(b, feed, guid, false);  // the desktop, not knowing, later: unseen again
      const [x, y] = first === "A" ? [a, b] : [b, a];
      await settle(x, y, `${first} first`);
      expect(await shown(a, feed, guid)).toBe(false);
      expect(await shown(b, feed, guid)).toBe(false);
      expect(await headsOf(a)).toBe(0);
      expect(await headsOf(b)).toBe(0);
      // a system write to the mark is not held back (no conflict): the orphan sweep could delete it
      const conflicts = (await peerStateOf(a)).conflicts.filter((c) => c.includes(guid));
      expect(conflicts).toEqual([]);
    }, 600_000);
  }

  it("negative control: without the setting (conflicts unset) the same marks keep the loser as a head on both nodes", async () => {
    const src = sourceOf("rss_seen") as { conflicts?: "later-wins" };
    const was = src.conflicts;
    try {
      src.conflicts = undefined;
      const { a, b, feed } = await pair();
      const guid = `g-${randomUUID()}`;
      await fetched(a, feed, guid); await fetched(b, feed, guid);
      await marks(a, feed, guid, true);
      await marks(b, feed, guid, false);
      await exchange(a, b); await exchange(b, a);
      expect(await headsOf(a)).toBeGreaterThan(0);
      expect(await headsOf(b)).toBeGreaterThan(0);
      expect(await shown(a, feed, guid)).toBe(await shown(b, feed, guid));
      // the ending of the test (helpers/stampedEnding.ts) runs when the nodes close: close them under the same setting they exchanged under
      for (const n of open.splice(0)) await n.close();
    } finally {
      src.conflicts = was;
    }
    expect(sourceOf("rss_seen").conflicts).toBe("later-wins");
  }, 600_000);

  it("the same mark made first on both nodes (one natural key: feed, person, guid) is one row with one creation on both, in either order", async () => {
    const { a, b, feed } = await pair();
    const guid = `g-${randomUUID()}`;
    await marks(a, feed, guid, true);
    await marks(b, feed, guid, true);
    await settle(b, a, "two first marks");
    expect(await marksOf(a, feed)).toEqual([{ guid, seen: true }]);
    expect(await marksOf(b, feed)).toEqual([{ guid, seen: true }]);
    expect(await headsOf(a)).toBe(0);
    const creations = await one<{ n: number }>(a, `SELECT count(*)::int AS n FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'rss_seen' AND field = '*' AND row_key LIKE $2`, [a.ws, `${feed}/%`]);
    expect(creations).toEqual({ n: 1 });
  }, 600_000);

  it("received: a mark that is neither seen nor unseen is refused whole (bundle_malformed) and nothing is written", async () => {
    const { a, b, feed } = await pair();
    const guid = `g-${randomUUID()}`;
    await marks(a, feed, guid, true);
    const bundle = await bundleFor(a, b);
    const row = rowsOf(bundle, "rss_seen")[0]!;
    expect(row).toBeDefined();
    // a new row carries its columns; the unit's text is made from them (a JSON object of the two)
    const before = await peerStateOf(b);
    expect(row.values).toBeDefined();
    row.values!.seen = "maybe";
    const refused = await take(b, bundle).then(() => null, (e: { code?: string }) => e.code);
    expect(refused).toBe("bundle_malformed");
    expect(JSON.stringify(await peerStateOf(b))).toBe(JSON.stringify(before));
    expect(await marksOf(b, feed)).toEqual([]);
  }, 600_000);

  // The owner's decision of 2026-12-03 (PR #2343): a mark whose article this node never gets is NOT cleared here; nothing deletes it and no delete travels.
  // Taking such marks back is the permanent-delete redesign's local cleanup (its §2.8 / §2.12, PR #2314).
  it("a mark whose article this node never gets stays, shows nothing there, and no delete of it is made or sent, however old it is", async () => {
    const { a, b, feed } = await pair();
    const [lost, held] = [`lost-${randomUUID()}`, `held-${randomUUID()}`];
    for (const g of [lost, held]) { await fetched(a, feed, g); await marks(a, feed, g, true); }
    await fetched(b, feed, held);
    // made long ago (the time travels with the mark)
    await as(a, `UPDATE rss_seen SET seen_at = now() - interval '400 days' WHERE subscription_id = $1 AND guid = $2`, [feed, lost]);
    await exchange(a, b);
    expect((await marksOf(b, feed)).map((m) => m.guid).sort()).toEqual([held, lost].sort());
    expect(await shown(b, feed, lost)).toBeUndefined(); // B holds no such article: nothing to show it on
    // the person marks an article on B (as routes.ts does: inside mutatePersonal): the old mark is left as it is
    const article = (await one<{ id: string }>(b, `SELECT id::text FROM rss_staging WHERE subscription_id = $1 AND guid = $2`, [feed, held]))!.id;
    await onNode(b.node, () => mutatePersonal({ actor: b.owner, workspaceId: b.ws, apply: ({ actor }) => markSeen([article], actor.id, true) }));
    expect((await marksOf(b, feed)).map((m) => m.guid).sort()).toEqual([held, lost].sort());
    const tombs = await one<{ n: number }>(b, `SELECT count(*)::int AS n FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'rss_seen' AND deleted`, [b.ws]);
    expect(tombs).toEqual({ n: 0 });
    await settle(b, a, "an old mark B cannot show");
    expect(await shown(a, feed, lost)).toBe(true);
  }, 600_000);

  it("A holds the article and marks it unseen again; B never fetched it: after the exchange A still shows it unseen", async () => {
    const { a, b, feed } = await pair();
    const guid = `g-${randomUUID()}`;
    await fetched(a, feed, guid);
    await marks(a, feed, guid, true);
    await exchange(a, b);
    await marks(a, feed, guid, false);
    await settle(a, b, "unseen again on A");
    expect(await shown(a, feed, guid)).toBe(false);
    expect(await shown(b, feed, guid)).toBeUndefined();
    expect(await marksOf(b, feed)).toEqual([{ guid, seen: false }]);
    expect(await headsOf(a)).toBe(0);
  }, 600_000);

  it("A marks it unseen, the exchange is under way, and A marks it again: the later mark on both, whichever node sends first", async () => {
    for (const first of ["A", "B"] as const) {
      const { a, b, feed } = await pair();
      const guid = `g-${randomUUID()}`;
      await fetched(a, feed, guid);
      await marks(a, feed, guid, false);
      const inFlight = await bundleFor(a, b);   // the unseen mark on its way to B
      await marks(a, feed, guid, true);         // A marks it again meanwhile
      await take(b, inFlight);
      const [x, y] = first === "A" ? [a, b] : [b, a];
      await settle(x, y, `A again, ${first} first`);
      expect(await shown(a, feed, guid)).toBe(true);
      expect(await marksOf(b, feed)).toEqual([{ guid, seen: true }]);
      expect(await headsOf(a)).toBe(0);
      expect(await headsOf(b)).toBe(0);
      for (const n of open.splice(0)) await n.close();
    }
  }, 900_000);
});
