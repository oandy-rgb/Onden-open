// Migration 338: the copies of a creation's value that a database already holds are removed. A node is put back on the rule those copies were written under (the
// stamp function of 325 and no trigger), made to hold them, and upgraded by running the migration files. Before 338 such a node's change bundle is refused whole;
// after it the bundle is taken and the nodes settle alike. Only copies go: every other kind of stamp stays, and no row anyone reads changes.
// The random histories write a value, a card, a tag and a shortcut of one note, and delete it for good and make it again under its id. More random seeds: ONDEN_COPIES_SEEDS=<first>:<count>.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, makeRng, peerStateOf, resendAll, threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const [first, count] = (process.env.ONDEN_COPIES_SEEDS ?? "338000:20").split(":").map(Number) as [number, number];
/** Run whatever the range is, so a change of range keeps them: histories that delete for good while some nodes still hold copies. */
const FIXED_SEEDS = [2078, 910028, 910048];
const SEEDS = [...new Set([...Array.from({ length: count }, (_, i) => first + i), ...FIXED_SEEDS])];

const migration = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db/migrations", `${name}.sql`), "utf8");
const M338 = migration("338_old_creation_copies_cleared");
/** The data step of 338: everything after its functions. It answers with how many stamps and heads it removed. */
const DATA_STEP = M338.slice(M338.indexOf("\n-- every row that holds"));
/** The rule before 332: the stamp function of 325 (what a row made again had seen was everything), and nothing dropping copies. */
const M325 = migration("325_save_keeps_unshown_version");
const PUT_OVER_325 = M325.slice(M325.indexOf("CREATE OR REPLACE FUNCTION sync_stamp_put_over("));
const OLD_RULE = `DROP TRIGGER IF EXISTS sync_stamps_replaced_copies_dropped ON sync_stamps;\n${PUT_OVER_325.slice(0, PUT_OVER_325.indexOf("$$ LANGUAGE plpgsql;") + "$$ LANGUAGE plpgsql;".length)}`;

const goOld = (p: Peer) => onNode(p.node, async () => { await q(OLD_RULE); });
/** What the upgrade runs on a node that was on the old rule; returns how many copies 338 removed. */
const upgrade = (p: Peer) => onNode(p.node, async () => {
  await q(migration("332_replaced_creation_copies"));
  await q(migration("333_remade_row_has_seen_its_removal"));
  await q(migration("334_removal_keeps_what_it_replaced_had_seen"));
  await q(migration("335_stamp_row_of_an_unseen_write_is_kept"));
  await q(M338.slice(0, M338.length - DATA_STEP.length));
  return clear();
});
/** The data step alone, on the database this call runs in. */
const clear = async () => Number((await q<{ sum: string | null }>(DATA_STEP)).rows[0]?.sum ?? 0);

/** Every row a person reads that a stamp could belong to. */
const rowsOf = (p: Peer) => onNode(p.node, async () => {
  const out: unknown[] = [];
  for (const sql of [
    `SELECT id, title, markdown, parent_id, deleted_at IS NOT NULL AS trashed, updated_at::text FROM content_nodes ORDER BY id`,
    `SELECT node_id, key, value FROM node_attributes ORDER BY node_id, key`,
    `SELECT node_id, surface, x, y FROM node_positions ORDER BY node_id, surface`,
    `SELECT node_id, tag_id FROM node_tags ORDER BY node_id, tag_id`,
    `SELECT id, parent_id, target_id, display_prefix FROM note_pointers ORDER BY id`,
  ]) out.push((await q(sql)).rows);
  return JSON.stringify(out);
});
const stampsText = async (p: Peer) => { const s = await peerStateOf(p); return JSON.stringify([s.stamps, s.heads]); };
const valueOn = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ value: string }>(
  `SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'colour'`, [note])).rows[0]?.value ?? null);
const liveOn = (p: Peer, note: string) => onNode(p.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1 AND deleted_at IS NULL`, [note])).rows.length > 0);
const set = (p: Peer, note: string, value: string | number) => onNode(p.node, () => p.call("PUT", `/api/nodes/${note}/attributes/colour`, { value }));
const unset = (p: Peer, note: string) => onNode(p.node, () => p.call("DELETE", `/api/nodes/${note}/attributes/colour`));
const newNote = async (peers: Peer[], title: string) => {
  const note = randomUUID(), b = peers[1]!;
  await onNode(b.node, () => b.call("POST", "/api/nodes", { id: note, title, markdown: "x", space_id: b.space }));
  for (const p of peers) if (p !== b) await exchange(b, p);
  return note;
};
const settle = async (peers: Peer[], order: Peer[] = peers) => {
  for (let round = 0; round < 3; round++) for (const x of order) for (const y of order) if (x !== y) await exchange(x, y);
};
const sameAndQuiet = async (peers: Peer[], label: string) => {
  await assertCanonicalStores(peers, { label });
  const [a, b, c] = [await stampsText(peers[0]!), await stampsText(peers[1]!), await stampsText(peers[2]!)];
  expect(b, `${label}: B and A hold the same stamps`).toBe(a);
  expect(c, `${label}: C and A hold the same stamps`).toBe(a);
  for (const x of peers) for (const y of peers) if (x !== y) {
    const all = await resendAll(x, y);
    expect({ stored: all.stored, created: all.created, removed: all.removed }, `${label}: ${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
  }
};

/** Issue #2756 under the old rule: C ends up holding copies of creations it has no row of, on a row it made again. */
const oldCopies = async (peers: Peer[]) => {
  const [a, b, c] = peers as [Peer, Peer, Peer];
  for (const p of peers) await goOld(p);
  const note = await newNote(peers, "N");
  await set(b, note, "from B");
  await set(c, note, "from C");
  await exchange(c, b);
  await unset(c, note);
  await exchange(b, c);
  await exchange(c, a);
  await set(c, note, "made again");
  return note;
};

describe.skipIf(!isTestDb)("338 removes the copies an older rule left", () => {
  const open: RealNode[] = [];
  let peers: Peer[];
  beforeAll(async () => { peers = [...await threePeers(open)] as Peer[]; }, 600_000);
  afterAll(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

  it("a bundle refused whole before the upgrade is taken after it, the three settle alike, no row changes, and a second run removes nothing", async () => {
    const [a, , c] = peers as [Peer, Peer, Peer];
    const note = await oldCopies(peers);
    await expect(exchange(c, a)).rejects.toThrow(/says it wrote 1 parts and the package holds/);
    const removed: number[] = [];
    for (const p of peers) {
      const before = await rowsOf(p);
      removed.push(await upgrade(p));
      expect(await rowsOf(p), `${p.name}: the rows`).toBe(before);
    }
    expect(removed[2], "copies removed on C").toBeGreaterThan(0);
    for (const p of peers) expect(await onNode(p.node, clear), `${p.name}: run again`).toBe(0);
    await settle(peers);
    for (const p of peers) expect(await valueOn(p, note), p.name).toBe("made again");
    await sameAndQuiet(peers, "cleared");
  }, 600_000);

  it("one node cleared and another not: the cleared one sends and takes; the other's bundle is taken once it is cleared too", async () => {
    const [a, b, c] = peers as [Peer, Peer, Peer];
    for (const cleared of [[c], [a, b]]) {
      const note = await oldCopies(peers);
      for (const p of cleared) await upgrade(p);
      if (cleared.includes(c)) {
        // the node that held the copies is cleared: it exchanges both ways with nodes that are not
        await exchange(c, a); await exchange(c, b); await exchange(a, c); await exchange(b, c);
      } else {
        // the others are cleared, C is not: they send to C, C's own bundle is refused as it was before
        await exchange(a, c); await exchange(b, c);
        await expect(exchange(c, a)).rejects.toThrow(/says it wrote 1 parts and the package holds/);
      }
      for (const p of peers) if (!cleared.includes(p)) await upgrade(p);
      await settle(peers);
      for (const p of peers) expect(await valueOn(p, note), p.name).toBe("made again");
      await sameAndQuiet(peers, `first cleared: ${cleared.map((p) => p.name).join("")}`);
    }
  }, 900_000);

  // the values' types differ: a copy left without its creation then travels beside a write of another type, and the whole bundle is refused
  it("a value removed after the upgrade: the sender's next bundles are taken, and the three end with the same stamps", async () => {
    const [a, b, c] = peers as [Peer, Peer, Peer];
    for (const p of peers) await goOld(p);
    const note = await newNote(peers, "removed after the upgrade");
    await set(b, note, 123);
    await set(c, note, "from C");
    await exchange(c, b);
    await unset(c, note);
    await exchange(b, c);
    await set(c, note, "made again");
    for (const p of peers) await upgrade(p);
    await unset(c, note);
    await exchange(c, b); // and C goes offline
    const later = await newNote([a, b], "unrelated");
    for (let i = 0; i < 4; i++) { await exchange(b, a); await exchange(a, b); }
    expect(await onNode(a.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [later])).rows.length), "A has B's new note").toBe(1);
    await settle(peers);
    await sameAndQuiet(peers, "removed after the upgrade");
  }, 600_000);

  // the same steps on a card (a row that hangs on a note, its values all numbers): nothing is refused, but the others kept stamps the remover did not have
  it("a card taken off after the upgrade: the three end with the same stamps", async () => {
    const [a, b, c] = peers as [Peer, Peer, Peer];
    for (const p of peers) await goOld(p);
    const note = await newNote(peers, "card");
    const place = (p: Peer, x: number) => onNode(p.node, () => writeAsOwner(p, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', $2, 0, $3)
      ON CONFLICT (node_id, surface) DO UPDATE SET x = EXCLUDED.x, y = EXCLUDED.y`, [note, x, p.ws]));
    const takeOff = (p: Peer) => onNode(p.node, () => writeAsOwner(p, `DELETE FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [note]));
    await place(b, 1);
    await place(c, 2);
    await exchange(c, b);
    await takeOff(c);
    await exchange(b, c);
    await place(c, 3);
    for (const p of peers) await upgrade(p);
    await takeOff(c);
    await exchange(c, b);
    for (let i = 0; i < 4; i++) { await exchange(b, a); await exchange(a, b); }
    await settle(peers);
    await sameAndQuiet(peers, "card");
  }, 600_000);

  // a delete for good records what it saw of each field from the stamps it holds; after the copies are cleared it names only the creation. A copy that arrives later
  // ends with its creation (stampedMerge/rows.ts `copyEnded`), else it stands with nothing of its own and the bundle beside it is refused, or the nodes differ.
  const trashForGood = (p: Peer, note: string) => onNode(p.node, async () => {
    await p.call("DELETE", `/api/nodes/${note}`);
    const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
    await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  });
  const makeAgain = (p: Peer, note: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: note, title: "again", markdown: "x", space_id: p.space }));

  it("deleted for good after the upgrade and made again: the deleter's next bundles are taken", async () => {
    const [a, b, c] = peers as [Peer, Peer, Peer];
    for (const p of peers) await goOld(p);
    const note = await newNote(peers, "deleted for good");
    await set(a, note, "from A");
    await set(c, note, 123);
    await exchange(c, a);
    await unset(c, note);
    await exchange(a, c);
    await exchange(c, b);
    await set(c, note, 456);
    for (const p of [b, c, a]) await upgrade(p);
    await trashForGood(c, note);
    await set(b, note, "B again");
    await makeAgain(c, note);
    await exchange(b, c); // and B goes offline
    const later = randomUUID();
    await onNode(c.node, () => c.call("POST", "/api/nodes", { id: later, title: "unrelated", markdown: "x", space_id: c.space }));
    for (let i = 0; i < 3; i++) { await exchange(c, a); await exchange(a, c); }
    expect(await onNode(a.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [later])).rows.length), "A has C's new note").toBe(1);
    await settle(peers);
    await sameAndQuiet(peers, "deleted for good, B offline");
  }, 600_000);

  it("deleted for good after the upgrade and made again elsewhere: the three end with the same stamps", async () => {
    const [a, b, c] = peers as [Peer, Peer, Peer];
    for (const p of peers) await goOld(p);
    const note = await newNote(peers, "made again elsewhere");
    await set(b, note, "from B");
    await set(c, note, 123);
    await exchange(c, b);
    await unset(c, note);
    await exchange(b, c);
    await exchange(c, a);
    await set(c, note, 456);
    await exchange(b, a);
    for (const p of [b, c, a]) await upgrade(p);
    await trashForGood(c, note);
    await exchange(c, b);
    await makeAgain(b, note);
    await set(a, note, "A again");
    await exchange(c, a);
    await settle(peers);
    await sameAndQuiet(peers, "made again elsewhere");
  }, 600_000);

  it("only a replaced copy goes: every other kind of stamp stays as it was", async () => {
    const a = peers[0]!;
    await upgrade(a);
    await onNode(a.node, async () => {
      type Stamp = { field: string; origin?: string; seq?: number; saw?: object; meta?: object; deleted?: boolean; gen?: number; genOther?: number; table?: string };
      const note = randomUUID();
      const key = (kind: string) => `${note}/${kind}`;
      const stamp = (kind: string, s: Stamp) => q(
        `INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, deleted, saw, meta, gen, gen_other, parts)
         VALUES ($1,$2,$3,$4,$5,$6,1,0,$7,$8::jsonb,$9::jsonb,$10,$11,1)`,
        [a.ws, s.table ?? "node_attributes", key(kind), s.field, s.origin ?? "C", s.seq ?? 5, s.deleted ?? false, JSON.stringify(s.saw ?? {}), s.meta ? JSON.stringify(s.meta) : null, s.gen ?? 1, s.genOther ?? null]);
      const head = (kind: string, s: Stamp) => q(
        `INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, deleted, saw, meta, value, gen, gen_other, parts)
         VALUES ($1,$2,$3,$4,$5,$6,1,0,$7,$8::jsonb,$9::jsonb,'v',$10,$11,1)`,
        [a.ws, s.table ?? "node_attributes", key(kind), s.field, s.origin ?? "C", s.seq ?? 5, s.deleted ?? false, JSON.stringify(s.saw ?? {}), s.meta ? JSON.stringify(s.meta) : null, s.gen ?? 1, s.genOther ?? null]);
      // the row's `*`: it has seen C up to 10
      const star = (kind: string, table?: string) => stamp(kind, { field: "*", origin: "N", seq: 20, saw: { C: 10 }, table });
      const kinds: Record<string, Stamp> = {
        genesis: { field: "value", origin: "genesis", seq: 0 },
        removal: { field: "value", deleted: true },
        meta: { field: "value", meta: { quiet: true } },
        saw: { field: "value", saw: { X: 1 } },
        "not covered": { field: "value", seq: 11 },
        "another origin": { field: "value", origin: "D" },
        "another generation": { field: "value", gen: 2 },
        "another generation of the second note": { field: "value", genOther: 2 },
        "json key": { field: "settings:colour" },
        dismissed: { field: "*dismissed" },
        "note body": { field: "body", table: "content_nodes" },
      };
      for (const [kind, s] of Object.entries(kinds)) { await star(kind, s.table); await stamp(kind, s); await head(kind, { ...s, seq: s.seq === 0 ? 0 : (s.seq ?? 5) + 1 }); }
      // a creation that is still a live `*` of the row keeps its copies
      await star("creation still there");
      await head("creation still there", { field: "*" });
      await stamp("creation still there", { field: "value" });
      // a stamp row with a head beside it that stays is kept (the head is a real write)
      await star("beside a real write");
      await stamp("beside a real write", { field: "value" });
      await head("beside a real write", { field: "value", origin: "X", seq: 1, saw: { X: 0 } });
      // the two that go: a copy on a stamp row, a copy as a head
      await star("replaced");
      await stamp("replaced", { field: "value" });
      await head("replaced", { field: "value", seq: 6 });

      const held = async () => (await q<{ s: string }>(
        `SELECT 'stamp ' || row_key || ' ' || field || ' ' || origin || ':' || seq AS s FROM sync_stamps WHERE workspace_id = $1 AND row_key LIKE $2
         UNION ALL SELECT 'head ' || row_key || ' ' || field || ' ' || origin || ':' || seq FROM sync_stamp_heads WHERE workspace_id = $1 AND row_key LIKE $2 ORDER BY 1`,
        [a.ws, `${note}/%`])).rows.map((r) => r.s);
      const before = await held();
      expect(await clear()).toBe(2);
      expect(await held()).toEqual(before.filter((s) => !s.includes("/replaced value ")));
      expect(await clear(), "run again").toBe(0);
      await q(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND row_key LIKE $2`, [a.ws, `${note}/%`]);
      await q(`DELETE FROM sync_stamp_heads WHERE workspace_id = $1 AND row_key LIKE $2`, [a.ws, `${note}/%`]);
    });
  }, 600_000);

  const history = async (seed: number) => {
    const rng = makeRng(seed);
    for (const p of peers) await goOld(p);
    const note = await newNote(peers, `seed ${seed}`);
    const b = peers[1]!;
    await onNode(b.node, () => b.call("POST", "/api/tags", { name: `tag of seed ${seed}` }));
    const tag = await onNode(b.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE title = $1`, [`tag of seed ${seed}`])).rows[0]!.id);
    for (const p of peers) if (p !== b) await exchange(b, p);
    // the rows that hang on the note beside its value: each step on one puts it where it is missing and takes it off where it is
    const hanging = {
      card: {
        sql: `SELECT 1 FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, args: [note],
        put: (p: Peer, x: number) => writeAsOwner(p, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', $2, 0, $3)`, [note, x, p.ws]),
        off: (p: Peer) => writeAsOwner(p, `DELETE FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [note]),
      },
      tag: {
        sql: `SELECT 1 FROM node_tags WHERE node_id = $1 AND tag_id = $2`, args: [note, tag],
        put: (p: Peer) => p.call("PUT", `/api/nodes/${note}/tags/${tag}`),
        off: (p: Peer) => p.call("DELETE", `/api/nodes/${note}/tags/${tag}`),
      },
      shortcut: {
        sql: `SELECT id::text FROM note_pointers WHERE target_id = $1 ORDER BY id`, args: [note],
        put: (p: Peer) => p.call("POST", "/api/pointers", { target_id: note, parent_id: null, display_prefix: "s" }),
        off: async (p: Peer) => { for (const r of (await q<{ id: string }>(`SELECT id::text FROM note_pointers WHERE target_id = $1`, [note])).rows) await p.call("DELETE", `/api/pointers/${r.id}`); },
      },
    };
    const toggle = (p: Peer, kind: keyof typeof hanging, x: number) => onNode(p.node, async () => {
      const h = hanging[kind], there = (await q(h.sql, h.args)).rows.length > 0;
      await (there ? h.off(p) : h.put(p, x));
      return `${p.name}${there ? "-" : "+"}${kind}`;
    });
    const log: string[] = [];
    const upgraded = new Set<Peer>();
    let n = 0;
    const step = async () => {
      const p = rng.pick(peers);
      if (rng.chance(0.4)) {
        const to = rng.pick(peers.filter((x) => x !== p));
        try { await exchange(p, to); log.push(`${p.name}>${to.name}`); } catch (e) {
          // only a sender that still holds its copies may be refused
          if (upgraded.has(p) || !/says it wrote \d+ parts/.test(String(e))) throw new Error(`${String(e)} — ${p.name}>${to.name}, seed ${seed}: ${log.join(" ")}`);
          log.push(`${p.name}>${to.name} refused`);
        }
      } else if (!(await liveOn(p, note))) { await makeAgain(p, note); log.push(`${p.name}NEW`); }
      // deleted for good and made again under the same id: a delete names what it saw from the stamps it holds, which the copies no longer are
      else if (rng.chance(0.08)) { await trashForGood(p, note); log.push(`${p.name}PURGE`); }
      else if (rng.chance(0.4)) log.push(await toggle(p, rng.pick(["card", "tag", "shortcut"] as const), ++n));
      else if ((await valueOn(p, note)) !== null && rng.chance(0.5)) { await unset(p, note); log.push(`${p.name}-`); }
      // numbers and text: writes of different types are what a stray copy is refused beside
      else { ++n; await set(p, note, rng.chance(0.5) ? seed * 100 + n : `${seed}-${n}`); log.push(`${p.name}+${n}`); }
    };
    // the old rule; then the nodes upgrade in a random order, while people go on writing and exchanging before, between and after the upgrades
    for (let i = 4 + rng.int(10); i > 0; i--) await step();
    for (const p of [...peers].sort(() => rng.next() - 0.5)) {
      const before = await rowsOf(p);
      await upgrade(p);
      upgraded.add(p);
      log.push(`${p.name}^`);
      expect(await rowsOf(p), `${p.name}: the rows — seed ${seed}: ${log.join(" ")}`).toBe(before);
      expect(await onNode(p.node, clear), `${p.name}: run again — seed ${seed}`).toBe(0);
      for (let i = rng.int(4); i > 0; i--) await step();
    }
    for (let i = rng.int(8); i > 0; i--) await step();
    const story = `seed ${seed}: ${log.join(" ")}`;
    await settle(peers, [...peers].sort(() => rng.next() - 0.5));
    expect(new Set(await Promise.all(peers.map((p) => valueOn(p, note)))).size, `the value shown — ${story}`).toBe(1);
    for (const [kind, h] of Object.entries(hanging)) {
      const there = await Promise.all(peers.map((p) => onNode(p.node, async () => (await q(h.sql, h.args)).rows.length)));
      expect(new Set(there).size, `the ${kind} shown — ${story}`).toBe(1);
    }
    await sameAndQuiet(peers, story);
  };
  for (const seed of SEEDS) it(`seed ${seed}`, () => history(seed), 600_000);
});
