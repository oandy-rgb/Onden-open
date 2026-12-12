// A tag's claim of a reserved role travels, and the role a tag HAS is settled from replicated state only (migration 292; spine/stampedMerge/README.md 「保留標籤的角色」).
// On real databases that joined from one snapshot (helpers/distSim/realNode.ts: PGlite, or new databases on a `_test` server):
//   - two claims of one role for two different tags (one node claims tag X; the other renamed X, made a new root tag Y with the role's name and claimed it):
//     every arrival order, on two and on three nodes, ends with the same holder on every node, the older claim (X), and the unique index never refuses a bundle;
//     a full resend stores nothing;
//   - the holder dies (in the trash, or deleted for good, written where the claim was not known yet): the role moves to the next claim on every node; restored, it
//     comes back to the older claim (local restore and a restore taken by bundle, the trash keeps its claim);
//   - a received role no writer gives refuses the bundle whole;
//   - negative control: with the rule taken out of the database (content_nodes_settle_reserved made a no-op on every node), the same writes leave the nodes with
//     different holders, and a dead holder's role does not move.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, exchange, purgeAsOwner, writeAsOwner, expectSame, peerOf, peerStateOf, resendAll, settleOver, take, type Peer } from "./helpers/stampedBundleWorld.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { adoptReservedTag, RESERVED_TAGS } from "../services/reservedTags.js";

const ROLE = RESERVED_TAGS.page;
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/**
 * `count` nodes holding one workspace (the others joined from A's snapshot), each admitting every other. Before the snapshot, the root tag titled with the role
 * gives the role up on A (as a tag restored from a backup that predates its key): no node holds the role, and the tag is the X of the cases below.
 */
async function peers(count: 2 | 3): Promise<Peer[]> {
  const names = count === 3 ? ["A", "B", "C"] : ["A", "B"];
  const nodes: RealNode[] = [];
  for (const n of names) nodes.push(await openNode(n.toLowerCase()));
  open.push(...nodes);
  const world = await buildSourceWorld(nodes[0]!);
  await onNode(nodes[0]!, () => seedQ(`UPDATE content_nodes SET reserved_key = NULL WHERE workspace_id = $1 AND reserved_key = $2`, [world.ws, ROLE]));
  const cap = await capture(nodes[0]!, world, 1_000_000);
  for (const n of nodes.slice(1)) await fillFrom(n, world, cap);
  const ps = nodes.map((n, k) => peerOf(names[k]!, n, world));
  for (const p of ps) for (const o of ps) if (p !== o) await admit(p, o);
  return ps;
}
const twoPeers = () => peers(2);
const threePeers = () => peers(3);
/** The root tag titled with the role on `p` (live), made when there is none. */
const roleTitledTag = (p: Peer) => onNode(p.node, async () =>
  (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND parent_id IS NULL AND title = $2 AND deleted_at IS NULL`,
    [p.ws, ROLE])).rows[0]?.id ?? (await p.call("POST", "/api/tags", { name: ROLE })).id as string);

/**
 * The rule made a no-op on each peer's database (the negative control): what nodes that do not settle the roles would hold. Their own worlds, nobody else's.
 * Returns how to put it back: the rule as migration left it, then run once on each node, so the state the test leaves is the rule's again (the ending every bundle
 * test has, helpers/stampedEnding.ts, resends everything and checks that nothing changes).
 */
async function withoutTheRule(ps: readonly Peer[]): Promise<() => Promise<void>> {
  const rule = `'content_nodes_settle_reserved(uuid)'::regprocedure`;
  const defs: string[] = [];
  for (const p of ps) defs.push(await onNode(p.node, async () => (await q<{ d: string }>(`SELECT pg_get_functiondef(${rule}) AS d`)).rows[0]!.d));
  for (const p of ps) await onNode(p.node, () => q(`CREATE OR REPLACE FUNCTION content_nodes_settle_reserved(p_ws uuid) RETURNS void AS $$ BEGIN RETURN; END; $$ LANGUAGE plpgsql`));
  return async () => {
    for (const [k, p] of ps.entries()) await onNode(p.node, async () => { await seedQ(defs[k]!); await writeAsOwner(p, `SELECT content_nodes_settle_reserved($1::uuid)`, [p.ws]); });
  };
}

/** The live tag that holds the role on `p` (null: none), and whether the unique index's rule holds there (at most one live holder). */
async function holderOn(p: Peer): Promise<string | null> {
  const rows = await onNode(p.node, async () => (await q<{ id: string }>(
    `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND reserved_key = $2 AND deleted_at IS NULL`, [p.ws, ROLE])).rows);
  expect(rows.length, `${p.name}: one live holder at most`).toBeLessThanOrEqual(1);
  return rows[0]?.id ?? null;
}
/** The role each of `ids` shows on `p`, and the role it claims. */
const rolesOn = (p: Peer, ids: readonly string[]) => onNode(p.node, async () => Object.fromEntries((await q<{ id: string; shown: string | null; written: string | null; trashed: boolean }>(
  `SELECT id::text, reserved_key AS shown, written_reserved_key AS written, deleted_at IS NOT NULL AS trashed FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[]) ORDER BY 1`,
  [p.ws, ids])).rows.map((r) => [r.id, { shown: r.shown, written: r.written, trashed: r.trashed }])));

/**
 * The two claims (the case of the review: a claim and a rename-and-claim, unaware of each other). Every peer holds the root tag titled with the role, without it
 * (X); A claims it, and B — not knowing — renames it, makes a new root tag with the role's name (Y) and claims that. A claims first, so X's claim is the older
 * (the clocks of this process only move forward). The rename reaches every peer before Y is made: a rename and a new tag of the old name in ONE bundle clash on
 * the tag-name index, which has no owner yet (bundleUniqueKeysOwned.integration.test.ts), and is not what this file is about. `afterB` runs on B right after its
 * claim, before it sends anything more.
 */
async function twoClaims(peers: Peer[], afterB?: (b: Peer, x: string) => Promise<unknown>): Promise<{ x: string; y: string }> {
  const [a, b] = peers as [Peer, Peer];
  const x = await roleTitledTag(a);
  for (const p of peers.slice(1)) await exchange(a, p);
  for (const p of peers) expect(await holderOn(p), `${p.name} before any claim`).toBeNull();
  expect(await onNode(a.node, () => adoptReservedTag(a.ws, ROLE))).toBe(x);
  await new Promise((r) => setTimeout(r, 5));
  await onNode(b.node, () => b.call("PATCH", `/api/tags/${x}`, { name: `${ROLE} old` }));
  for (const p of peers) if (p !== b) await exchange(b, p);
  const y = await onNode(b.node, async () => {
    const id = (await b.call("POST", "/api/tags", { name: ROLE })).id as string;
    expect(await adoptReservedTag(b.ws, ROLE)).toBe(id);
    return id;
  });
  if (afterB) await onNode(b.node, () => afterB(b, x));
  expect(await holderOn(a)).toBe(x);
  expect(await holderOn(b)).toBe(y);
  return { x, y };
}

/** Every pair exchanges until quiet; every two peers hold the same; one more round and a full resend each way store nothing. */
async function settledAlike(peers: Peer[], label: string): Promise<void> {
  const pairs = peers.flatMap((p) => peers.filter((o) => o !== p).map((o) => [p, o] as const));
  await settleOver(peers, pairs, { judgeRounds: false });
  for (const p of peers.slice(1)) await expectSame(peers[0]!, p, label);
  for (const [p, o] of pairs) expect((await resendAll(p, o)).stored, `${label}: a full resend ${p.name} → ${o.name}`).toBe(0);
}

describe.skipIf(!isTestDatabase())("a reserved role: the claim travels, the role is settled from the claims (migration 292)", () => {
  it("two nodes, both orders: the older claim holds the role on both, the other claimant shows none, and a full resend stores nothing", async () => {
    for (const order of ["A first", "B first"] as const) {
      const [a, b] = await twoPeers();
      const { x, y } = await twoClaims([a, b]);
      const [first, second] = order === "A first" ? [a, b] : [b, a];
      await exchange(first, second);
      // whichever came first, the node that holds both claims gives the role to the older one
      expect(await holderOn(second), `${order}: ${second.name} after the first bundle`).toBe(x);
      await exchange(second, first);
      for (const p of [a, b]) {
        expect(await holderOn(p), `${order}: ${p.name}`).toBe(x);
        expect(await rolesOn(p, [x, y]), `${order}: ${p.name}`).toEqual({ [x]: { shown: ROLE, written: ROLE, trashed: false }, [y]: { shown: null, written: ROLE, trashed: false } });
      }
      await settledAlike([a, b], order);
      for (const n of open.splice(0)) await n.close();
    }
  }, 600_000);

  it("three nodes, every order the claims reach the third: the same holder on each, after each bundle and at the end", async () => {
    // what C holds after each delivery: X once it holds X's claim (the older), Y while it holds only Y's
    const orders: { name: string; steps: (peers: Peer[]) => [Peer, Peer][]; holderOnC: ("x" | "y")[] }[] = [
      { name: "A's, then B's", steps: ([a, b, c]) => [[a!, c!], [b!, c!]], holderOnC: ["x", "x"] },
      { name: "B's, then A's", steps: ([a, b, c]) => [[b!, c!], [a!, c!]], holderOnC: ["y", "x"] },
      { name: "both through B", steps: ([a, b, c]) => [[a!, b!], [b!, c!], [a!, c!]], holderOnC: ["x", "x", "x"] },
    ];
    for (const order of orders) {
      const peers = await threePeers();
      const { x, y } = await twoClaims(peers);
      const c = peers[2]!;
      const steps = order.steps(peers);
      for (let k = 0; k < steps.length; k++) {
        const [from, to] = steps[k]!;
        await exchange(from, to);
        const want = to === c ? order.holderOnC[k]! : "x";
        expect(await holderOn(to), `${order.name}, step ${k + 1}: ${to.name}`).toBe(want === "x" ? x : y);
      }
      await settledAlike(peers, order.name);
      for (const p of peers) expect(await holderOn(p), `${order.name}: ${p.name}`).toBe(x);
      for (const n of open.splice(0)) await n.close();
    }
  }, 900_000);

  for (const death of ["trash", "purge"] as const) {
    it(`the holder dies (${death}, written where the claim was not known): the role moves to the next claim on every node${death === "trash" ? "; restored, it comes back to the older claim" : ""}`, async () => {
      const peers = await threePeers();
      const [a, b, c] = peers as [Peer, Peer, Peer];
      // B, not knowing X holds the role, ends X after making and claiming Y
      const { x, y } = await twoClaims(peers, async (b, x) => {
        await b.call("DELETE", `/api/nodes/${x}`);
        // (a tag is not deleted for good from History, notes only: the permanent delete as this node's own purge writes it)
        if (death === "purge") await purgeAsOwner(b, [x]);
      });
      // C holds X's claim first: X has the role there, as on A
      await exchange(a, c);
      expect(await holderOn(c)).toBe(x);
      // the end of X arrives: on C and on A the role moves to Y, the next claim
      await exchange(b, c);
      expect(await holderOn(c), "C, after X ended").toBe(y);
      await exchange(b, a);
      expect(await holderOn(a), "A, after X ended").toBe(y);
      await settledAlike(peers, `${death}: X ended`);
      for (const p of peers) expect(await holderOn(p), `${death}: ${p.name}`).toBe(y);
      if (death === "purge") {
        for (const p of peers) expect(await rolesOn(p, [x]), `${p.name}: X is gone`).toEqual({});
        return;
      }
      // in the trash X keeps its claim (a guard still knows a trashed system tag)
      for (const p of peers) expect((await rolesOn(p, [x]))[x], p.name).toEqual({ shown: ROLE, written: ROLE, trashed: true });
      // restored on A (a local restore while Y holds the role): taken, and the older claim has the role again
      await onNode(a.node, () => a.call("POST", `/api/nodes/${x}/undelete`));
      expect(await holderOn(a), "A, X restored").toBe(x);
      // ... and on B and C when the restore arrives by bundle (a note brought back from the trash while another holds its role)
      await exchange(a, c);
      expect(await holderOn(c), "C, X's restore taken").toBe(x);
      await settledAlike(peers, "X restored");
      for (const p of peers) {
        expect(await holderOn(p), `restored: ${p.name}`).toBe(x);
        expect((await rolesOn(p, [y]))[y], p.name).toEqual({ shown: null, written: ROLE, trashed: false });
      }
    }, 900_000);
  }

  it("a tag made with its role and deleted for good: the delete says it held the claim (the unit `reserved`, following the creation), and nobody holds the role after", async () => {
    const [a] = await twoPeers();
    const id = randomUUID();
    // made with the role in its creation (as the site settings make their tag): the claim has no stamp of its own, it follows `*`
    await onNode(a.node, () => writeAsOwner(a, `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, reserved_key)
      VALUES ($2, $1, 'manual', 'class_tag', 'made with its role', $3, '', $4)`, [a.ws, id, `tag-made-${id.slice(0, 8)}`, ROLE]));
    expect(await holderOn(a)).toBe(id);
    const creation = await onNode(a.node, async () => (await q<{ origin: string; seq: string; own: boolean }>(
      `SELECT origin, seq::text, EXISTS (SELECT 1 FROM sync_stamps r WHERE r.workspace_id = s.workspace_id AND r.table_name = 'content_nodes' AND r.row_key = s.row_key AND r.field = 'reserved') AS own
         FROM sync_stamps s WHERE s.workspace_id = $1 AND s.table_name = 'content_nodes' AND s.row_key = $2 AND s.field = '*'`, [a.ws, id])).rows[0]!);
    expect(creation.own, "the claim follows the creation").toBe(false);
    await onNode(a.node, () => purgeAsOwner(a, [id]));
    const seen = await onNode(a.node, async () => (await q<{ seen: Record<string, Record<string, number>> | null }>(
      `SELECT meta -> 'seen' AS seen FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*' AND deleted`, [a.ws, id])).rows[0]?.seen);
    expect(seen?.reserved?.[creation.origin], `the delete held the claim through the creation: ${JSON.stringify(seen)}`).toBe(Number(creation.seq));
    expect(await holderOn(a), "the holder went with its row").toBeNull();
  }, 600_000);

  it("received: a reserved role no writer gives is refused whole (bundle_malformed), and nothing is written", async () => {
    const [a, b] = await twoPeers();
    const x = await roleTitledTag(a);
    expect(await onNode(a.node, () => adoptReservedTag(a.ws, ROLE))).toBe(x);
    const bundle = await bundleFor(a, b);
    const row = bundle.items.find((i) => i.kind === "row" && i.table === "content_nodes" && i.stamps.some((st) => st.rowKey === x && st.field === "reserved"));
    expect(row, "the claim travels in the bundle").toBeDefined();
    (row as { texts: Record<string, string | null> }).texts.reserved = "not-a-role";
    const before = await peerStateOf(b);
    const refused = await take(b, bundle).then(() => null, (e: { code?: string; message?: string }) => e);
    expect(refused?.code).toBe("bundle_malformed");
    expect(JSON.stringify(await peerStateOf(b))).toBe(JSON.stringify(before));
  }, 600_000);

  it("negative control: with the rule taken out of the database, the same writes leave two holders on two nodes, and a dead holder's role does not move", async () => {
    const [a, b] = await twoPeers();
    const putBack = await withoutTheRule([a, b]);
    try {
      const { x, y } = await twoClaims([a, b]);
      await exchange(a, b); await exchange(b, a);
      // each node keeps the role where its own claim put it: the claims travelled, the role did not follow them
      expect(await holderOn(a)).toBe(x);
      expect(await holderOn(b)).toBe(y);
      await expect(expectSame(a, b, "without the rule")).rejects.toThrow(/differ/);
    } finally { await putBack(); }
    for (const n of open.splice(0)) await n.close();

    const [a2, b2] = await twoPeers();
    const putBack2 = await withoutTheRule([a2, b2]);
    try {
      const claims = await twoClaims([a2, b2], (b, x2) => b.call("DELETE", `/api/nodes/${x2}`));
      expect(await holderOn(a2)).toBe(claims.x);
      await exchange(b2, a2);
      // X ended on A, and nobody holds the role there: it did not move to Y
      expect(await holderOn(a2)).toBeNull();
      expect((await rolesOn(a2, [claims.y]))[claims.y]!.shown).toBeNull();
    } finally { await putBack2(); }
  }, 900_000);
});
