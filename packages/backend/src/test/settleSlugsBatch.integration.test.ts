// spine/noteSlugs.ts settleSlugs works the slug rule out as a set (transport proposal §4 item 21): its result must be the one-note-at-a-time version's, bit for
// bit (test/helpers/settleSlugsOneByOne.ts keeps that version). On random subtrees moved into a space whose notes want the same names (some of them renamed or
// moved under another in the same write, so their claims tie with the moved notes' and either side gives way, by a name or by the place), each seed runs both versions in a
// transaction of the same stamp, reads every row and stamp they leave, rolls back, and compares. The same for the link step of a move
// (services/wikilinkEdges.ts syncWikilinkEdges for all the notes against it one note at a time).
// SAFETY: one database made from the migrated template (PGlite, or a new database on a `_test` server); nothing shared is touched.
import { fixedCase, PROPS_SEED } from "./helpers/propsConfig.js";
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { withRequestDevice } from "../requestContext.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { settleReceivedSlugs, settleSlugs } from "../spine/noteSlugs.js";
import { stampTransaction } from "../spine/stamps.js";
import { syncWikilinkEdges } from "../services/wikilinkEdges.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { settleSlugsOneByOne } from "./helpers/settleSlugsOneByOne.js";
import { buildSourceWorld, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { makeSpace } from "./helpers/spaceFixtures.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const SEEDS = Number(process.env.SETTLE_SLUGS_SEEDS ?? 24);
/** Names that meet: a moved note and a note of the target space want one of them, and the `-2`… a note that gives way by its place takes are names too. */
const NAMES = ["plan", "plan-2", "plan-3", "notes", "notes-2", "todo", "x"];
const DEVICE = "00000000-0000-4000-8000-00000000d1ce";

/** An id the seed decides (the order of the notes, ties of claims and the `-<eight>` of a note that gives way follow it). */
const idOf = (rng: Rng): string => {
  const hex = () => Math.floor(rng.next() * 0x10000).toString(16).padStart(4, "0");
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
};

class Rollback extends Error { constructor(readonly state: string) { super("rolled back on purpose"); } }

/** The stamp's time is the transaction's own: begin again. */
class SameMoment extends Error {}

/** `fn` in one stamped write of the owner, with the stamp `stamp` when given (so two runs write the same stamps), rolled back; returns what `read` saw last.
 *  A new stamp is never of the millisecond the transaction began in: `updated_at` is the stamp's time or now(), and slugState tells the two apart. On a real
 *  Postgres they met once in a thousand writes (now() on a whole millisecond), and the second run, which has the stamp but a later now(), read as different. */
async function inRolledBackWrite(world: SourceWorld, stamp: string | null, fn: () => Promise<void>, read: () => Promise<string>): Promise<{ state: string; stamp: string }> {
  let used = "";
  for (;;) try {
    await withRequestDevice(DEVICE, () => withTransaction(() => withEventTransaction(world.ws, async () => {
      await stampTransaction(world.ws, world.owner.id, { system: false, notAPerson: false });
      if (stamp) await q(`SELECT set_config(sync_stamp_setting($1::uuid), $2, true)`, [world.ws, stamp]);
      used = (await q<{ s: string }>(`SELECT sync_stamp_current($1::uuid)::text AS s`, [world.ws])).rows[0]!.s;
      if (!stamp && (await q<{ same: boolean }>(`SELECT to_timestamp(($1::jsonb->>'wall')::bigint / 1000.0) = now() AS same`, [used])).rows[0]!.same) throw new SameMoment();
      await fn();
      throw new Rollback(await read());
    })));
  } catch (e) {
    if (e instanceof Rollback) return { state: e.state, stamp: used };
    if (!(e instanceof SameMoment)) throw e;
  }
}

/** Every note of the workspace (its slugs and what moves with them), and every stamp and head of the notes: what settleSlugs may change. */
async function slugState(ws: string): Promise<string> {
  const notes = (await q(`SELECT id::text, slug, written_slug, space_id::text, written_space_id::text, deleted_at IS NULL AS live,
                                 CASE WHEN updated_at = now() THEN 'now' ELSE updated_at::text END AS updated_at
                            FROM content_nodes WHERE workspace_id = $1 ORDER BY id`, [ws])).rows;
  const stamps = (await q(`SELECT row_key, field, origin, seq::text, hlc_wall::text, hlc_counter, author, device::text, deleted
                             FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' ORDER BY row_key, field`, [ws])).rows;
  const heads = (await q(`SELECT x.h FROM (SELECT to_jsonb(h) - 'id' AS h FROM sync_stamp_heads h WHERE workspace_id = $1 AND table_name = 'content_nodes') x ORDER BY x.h::text`, [ws])).rows;
  const log = (await q(`SELECT x.l FROM (SELECT to_jsonb(l) - 'id' - 'at' || jsonb_build_object('now', l.at = now()) AS l FROM structure_log l WHERE workspace_id = $1) x ORDER BY x.l::text`, [ws]).catch(() => ({ rows: [] }))).rows;
  return JSON.stringify({ notes, stamps, heads, log });
}

/** A seed's world: notes of space B holding names of NAMES, and a subtree in space A (some of its notes with the same names, one in the trash). */
async function seedWorld(world: SourceWorld, rng: Rng): Promise<{ subtree: string[]; inB: string[]; spaceB: string }> {
  // two new spaces a seed: what an earlier seed left holds none of its names
  const spaceA = await makeSpace(world.ws, `A ${idOf(rng)}`, [{ id: world.owner.id, permission: "edit" }]);
  const spaceB = await makeSpace(world.ws, `B ${idOf(rng)}`, [{ id: world.owner.id, permission: "edit" }]);
  const used = { A: new Set<string>(), B: new Set<string>() };
  const nameIn = (space: "A" | "B", i: number) => {
    const n = rng.pick(NAMES);
    const slug = used[space].has(n) ? `${space.toLowerCase()}${i}-${n}` : n;
    used[space].add(slug);
    return slug;
  };
  const inB: string[] = [], subtree: string[] = [];
  // in a few writes, so the claims of the notes differ
  for (let w = 0; w < 3; w++) {
    await withRequestDevice(DEVICE, () => withTransaction(() => withEventTransaction(world.ws, async () => {
      await stampTransaction(world.ws, world.owner.id, { system: false, notAPerson: false });
      for (let i = 0; i < 2 + rng.int(3); i++) {
        const id = idOf(rng), slug = nameIn("B", inB.length);
        await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, $2, 'manual', 'content', $3, $3, '', $4)`,
          [id, world.ws, slug, spaceB]);
        inB.push(id);
      }
      for (let i = 0; i < 2 + rng.int(4); i++) {
        const id = idOf(rng), slug = nameIn("A", subtree.length);
        const parent = subtree.length ? (rng.chance(0.2) ? subtree[0]! : rng.pick(subtree)) : null;
        await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id, parent_id) VALUES ($1, $2, 'manual', 'content', $3, $3, $5, $4, $6)`,
          [id, world.ws, slug, spaceA, rng.chance(0.5) ? `see [[${rng.pick(NAMES)}]] and [[${rng.pick(NAMES)}]]` : "", parent]);
        subtree.push(id);
      }
    })));
  }
  return { subtree, inB, spaceB };
}

describe.runIf(isTestDb)("settleSlugs as a set gives every note the slug the one-at-a-time rule gives it", () => {
  it(`${SEEDS} random subtrees moved into a space whose notes want the same names: the same rows, slugs and stamps`, async () => {
    const node = await openNode("settle-slugs-batch"); open.push(node);
    const world = await buildSourceWorld(node);
    await onNode(node, async () => {
      let met = 0, gaveWay = 0, heldByPlace = 0, byName = 0, byPlace = 0, refused = 0, received = 0;
      for (let seed = PROPS_SEED; seed < PROPS_SEED + SEEDS; seed++) {
        const rng = makeRng(seed);
        const { subtree, inB, spaceB } = await seedWorld(world, rng);
        const trashed = rng.chance(0.3) ? rng.pick(subtree.slice(1)) : null;
        const renames = inB.filter(() => rng.chance(0.4)).map((id) => ({ id, slug: rng.pick(NAMES) }));
        const extra = inB.filter(() => rng.chance(0.2));
        // half the seeds: the workspace took bundles, and notes gave way to received names (slug `<name>-<eight>`, written_slug `<name>`: what
        // content_nodes_settle_slugs leaves), in B and in the subtree; there each write of the one-at-a-time rule settles such a group again in the middle of
        // the loop (content_nodes_slug_group_left), which the set version does not work out: settleSlugs then runs the one-at-a-time rule
        const tookBundles = seed % 2 === 0;
        const receivedInB = tookBundles ? Array.from({ length: 1 + rng.int(3) }, () => ({ id: idOf(rng), name: rng.pick(NAMES) })) : [];
        const receivedUnder = tookBundles ? subtree.filter(() => rng.chance(0.3)).map((id) => ({ id, name: rng.pick(NAMES) })) : [];
        if (tookBundles) received++;
        // notes of B moved under another of B in the same write (drawn last, so the draws above stay the seed's): their claim is the place and ties with the
        // moved notes', so a note that holds a name gives way by its place and takes the first free one from it
        const reparented = inB.slice(1).filter(() => rng.chance(0.4));
        const trial = (impl: typeof settleSlugs) => async () => {
          if (receivedInB.length || receivedUnder.length) {
            for (const r of receivedInB) {
              await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, $2, 'manual', 'content', $3, $4, '', $5)`,
                [r.id, world.ws, r.name, `${r.name}-${r.id.split("-")[0]}`, spaceB]);
            }
            await q(`SELECT set_config('onden.slug_settle', 'on', true)`);
            for (const r of [...receivedInB, ...receivedUnder]) {
              await q(`UPDATE content_nodes SET slug = $2 || '-' || split_part(id::text, '-', 1), written_slug = $2 WHERE id = $1`, [r.id, r.name]);
            }
            await q(`SELECT set_config('onden.slug_settle', '', true)`);
            await settleReceivedSlugs(world.ws, [...receivedInB, ...receivedUnder].map((r) => r.id), NAMES);
          }
          if (trashed) await q(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [trashed]);
          // notes of B renamed in the same write: their claim ties with the moved notes' (the larger id gives way), named
          for (const r of renames) await q(`UPDATE content_nodes c SET title = $2, slug = $2 WHERE c.id = $1 AND NOT EXISTS (SELECT 1 FROM content_nodes o WHERE o.space_id = c.space_id AND o.slug = $2 AND o.deleted_at IS NULL)`, [r.id, r.slug]);
          if (reparented.length) await q(`UPDATE content_nodes SET parent_id = $2 WHERE id = ANY($1::uuid[])`, [reparented, inB[0]]);
          // as spaces.ts placeInSpace: every live moved note holds `~<id>` while the space changes, then they take their slugs; a few of B's want their own
          const moved = (await q<{ id: string; slug: string }>(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [subtree])).rows;
          await q(`UPDATE content_nodes SET space_id = $2, slug = CASE WHEN deleted_at IS NULL THEN '~' || id::text ELSE slug END WHERE id = ANY($1::uuid[])`, [subtree, spaceB]);
          const own = (await q<{ id: string; slug: string }>(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [extra])).rows;
          const wanted = [...moved, ...own, ...(trashed ? [{ id: trashed, slug: "plan" }] : [])];
          const before = new Map((await q<{ id: string; slug: string }>(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[])`, [inB])).rows.map((r) => [r.id, r.slug]));
          const held = new Set(before.values());
          if (impl === settleSlugs) met += wanted.filter((w) => held.has(w.slug)).length;
          await impl(world.ws, wanted);
          if (impl === settleSlugs) {
            const ends = new Map((await q<{ id: string; slug: string }>(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[])`, [[...wanted.map((w) => w.id), ...inB]])).rows.map((r) => [r.id, r.slug]));
            byName += [...ends.values()].filter((x) => /-[0-9a-f]{8}$/.test(x)).length;
            // a moved note that took the first free name from the one it wanted
            byPlace += wanted.filter((w) => ends.get(w.id) !== w.slug && ends.get(w.id)!.startsWith(`${w.slug}-`) && !/-[0-9a-f]{8}$/.test(ends.get(w.id)!)).length;
            // a note of B that held the name and gave way by its place (the first free one from it)
            heldByPlace += inB.filter((id) => before.get(id) !== ends.get(id) && ends.get(id)!.startsWith(`${before.get(id)}-`) && !/-[0-9a-f]{8}$/.test(ends.get(id)!)).length;
          }
          if (impl === settleSlugs) gaveWay += (await q<{ id: string; slug: string }>(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[])`, [inB])).rows.filter((r) => before.get(r.id) !== r.slug).length;
        };
        let failed: unknown = null;
        const one = await inRolledBackWrite(world, null, trial(settleSlugsOneByOne), () => slugState(world.ws)).catch((e) => { failed = e; return null; });
        if (!one) {
          // the one-at-a-time version refuses (a name a note that gives way takes is held): the set version refuses too
          await expect(inRolledBackWrite(world, null, trial(settleSlugs), () => slugState(world.ws)), `seed ${seed}: ${String(failed)}`).rejects.toThrow();
          refused++;
          continue;
        }
        const set = await inRolledBackWrite(world, one.stamp, trial(settleSlugs), () => slugState(world.ws));
        if (process.env.SETTLE_SLUGS_DUMP && set.state !== one.state) { const fs = await import("node:fs"); fs.writeFileSync(`${process.env.SETTLE_SLUGS_DUMP}/one-${seed}.json`, JSON.stringify(JSON.parse(one.state), null, 1)); fs.writeFileSync(`${process.env.SETTLE_SLUGS_DUMP}/set-${seed}.json`, JSON.stringify(JSON.parse(set.state), null, 1)); }
        expect(JSON.parse(set.state), `seed ${seed} (SETTLE_SLUGS_SEEDS=${seed} replays up to it)`).toEqual(JSON.parse(one.state));
      }
      // the seeds reach the rule's branches: notes that want a name a note of the space holds (the moved one gives way by its place), and ones that hold it give way
      console.log(`[settle slugs] ${SEEDS} seeds: ${met} wanted names held, ${gaveWay} held notes gave way (${heldByPlace} by the place), ${byName} by a name (-<eight>), ${byPlace} by the place (-2…), ${refused} refused by both; ${received} seeds took bundles (notes that gave way to received names)`);
      expect(met).toBeGreaterThan(SEEDS / 2);
      expect(gaveWay).toBeGreaterThan(0);
      expect(heldByPlace).toBeGreaterThan(0);
      expect(byName).toBeGreaterThan(0);
      expect(byPlace).toBeGreaterThan(0);
      expect(received).toBeGreaterThan(0);
    });
  }, 300_000);

  it("a text with a lone surrogate: its links and index row as a text parameter wrote them (U+FFFD), not a refused statement", async () => {
    const node = await openNode("relink-surrogate"); open.push(node);
    const world = await buildSourceWorld(node);
    await onNode(node, async () => {
      const { subtree } = await seedWorld(world, makeRng(fixedCase(3, "the same subtree for the batch comparison")));
      const linked = await inRolledBackWrite(world, null, async () => {
        await syncWikilinkEdges(world.ws, subtree[0]!, `see [[${NAMES[0]}]] \ud800 x`);
      }, async () => JSON.stringify((await q(`SELECT link_lc FROM note_link_index WHERE note_id = $1`, [subtree[0]])).rows));
      expect(JSON.parse(linked.state)).toHaveLength(1);
    });
  }, 120_000);

  it("the links of moved notes, as a set: the edges and link index rows the one-note-at-a-time step leaves", async () => {
    const node = await openNode("relink-batch"); open.push(node);
    const world = await buildSourceWorld(node);
    await onNode(node, async () => {
      const rng = makeRng(fixedCase(7, "fixed world for the slug example"));
      const { subtree, spaceB } = await seedWorld(world, rng);
      const linkState = async () => JSON.stringify({
        edges: (await q(`SELECT source_node_id::text, target_node_id::text, edge_type, status, origin FROM node_edges WHERE workspace_id = $1 ORDER BY 1, 2, 3, 5`, [world.ws])).rows,
        index: (await q(`SELECT note_id::text, link_lc, link_slug, stale FROM note_link_index WHERE workspace_id = $1 ORDER BY 1`, [world.ws])).rows,
      });
      const step = (many: boolean) => async () => {
        await q(`UPDATE content_nodes SET space_id = $2, slug = '~' || id::text WHERE id = ANY($1::uuid[])`, [subtree, spaceB]);
        const notes = (await q<{ id: string; markdown: string }>(`SELECT id::text, markdown FROM content_nodes WHERE id = ANY($1::uuid[]) ORDER BY id`, [subtree])).rows;
        if (many) await syncWikilinkEdges(world.ws, notes);
        else for (const n of notes) await syncWikilinkEdges(world.ws, n.id, n.markdown);
      };
      const one = await inRolledBackWrite(world, null, step(false), linkState);
      const set = await inRolledBackWrite(world, one.stamp, step(true), linkState);
      expect(JSON.parse(one.state).edges.length, "the subtree links to notes of B").toBeGreaterThan(0);
      expect(JSON.parse(set.state)).toEqual(JSON.parse(one.state));
    });
  }, 120_000);

  // content_nodes_settle_slugs in the database (a bundle's last step): the two cases the random runs only meet by chance
  it("the database rule: two notes that hold each other's name swap back, and a short name already taken by another note gives the whole id", async () => {
    const node = await openNode("settle-slugs-db"); open.push(node);
    const world = await buildSourceWorld(node);
    await onNode(node, async () => {
      const rng = makeRng(fixedCase(340, "fixed ids for the slug example"));
      const space = await makeSpace(world.ws, `C ${idOf(rng)}`, [{ id: world.owner.id, permission: "edit" }]);
      const [a, b, x, y, outside] = Array.from({ length: 5 }, () => idOf(rng)) as [string, string, string, string, string];
      // two notes of one write ask for `same`: their claims tie, so the lower id keeps it
      const [keeps, gives] = [x, y].sort() as [string, string];
      const short = `same-${gives.split("-")[0]}`;
      const wanted: Array<[string, string]> = [[a, "left"], [b, "right"], [keeps, "same"], [gives, "same-later"], [outside, short]];
      const settled = await inRolledBackWrite(world, null, async () => {
        for (const [id, slug] of wanted) {
          await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, $2, 'manual', 'content', $3, $3, '', $4)`,
            [id, world.ws, slug, space]);
        }
        // as a bundle leaves them: the written names are what each asked for, the slugs held are not yet the rule's
        await q(`SELECT set_config('onden.slug_settle', 'on', true)`);
        await q(`UPDATE content_nodes SET slug = '~' || id::text WHERE id = ANY($1::uuid[])`, [[a, b, gives]]);
        await q(`UPDATE content_nodes SET written_slug = 'same' WHERE id = $1`, [gives]);
        await q(`UPDATE content_nodes SET slug = 'right' WHERE id = $1`, [a]);
        await q(`UPDATE content_nodes SET slug = 'left' WHERE id = $1`, [b]);
        await q(`SELECT content_nodes_settle_slugs($1::uuid, $2::uuid[], '{}')`, [world.ws, [a, b, keeps, gives]]);
      }, async () => JSON.stringify((await q<{ id: string; slug: string }>(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[])`, [[a, b, keeps, gives, outside]])).rows));
      expect(Object.fromEntries((JSON.parse(settled.state) as { id: string; slug: string }[]).map((r) => [r.id, r.slug])))
        .toEqual({ [a]: "left", [b]: "right", [keeps]: "same", [gives]: `same-${gives}`, [outside]: short });
    });
  }, 120_000);
});
