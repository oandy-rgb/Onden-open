// A write of a shortcut's `*` that replaces a creation head drops that creation's copies on the fields: the writer never stores a copy whose creation it has not.
// Before migration 355 the head went after the trigger that drops the copies had run, so the copies stayed, and the node's next change bundle was refused whole
// ("one write says it wrote 1 parts and the package holds 2"). Random histories; more seeds: ONDEN_HEAD_COPIES_SEEDS=<first>:<count>.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { everyPair, exchange, makeRng, manyPeers, resendAll, settleOver, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const [first, count] = (process.env.ONDEN_HEAD_COPIES_SEEDS ?? "355000:40").split(":").map(Number) as [number, number];

const migration = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db/migrations", `${name}.sql`), "utf8");
/** The stamp function as it was before 355 (335). */
const PUT_OVER_335 = (() => {
  const all = migration("335_stamp_row_of_an_unseen_write_is_kept");
  const from = all.slice(all.indexOf("CREATE OR REPLACE FUNCTION sync_stamp_put_over("));
  return from.slice(0, from.indexOf("$$ LANGUAGE plpgsql;") + "$$ LANGUAGE plpgsql;".length);
})();

/** The copies `p` stores of a creation of a shortcut that it does not have. */
const orphansOn = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*) AS n FROM (SELECT workspace_id, table_name, row_key, field, origin, seq, saw, meta FROM sync_stamps
     UNION ALL SELECT workspace_id, table_name, row_key, field, origin, seq, saw, meta FROM sync_stamp_heads) c
   WHERE c.workspace_id = $1 AND c.table_name = 'note_pointers' AND c.field <> '*' AND c.saw = '{}'::jsonb AND c.meta IS NULL AND NOT EXISTS (
     SELECT 1 FROM (SELECT workspace_id, table_name, row_key, origin, seq FROM sync_stamps WHERE field = '*'
       UNION ALL SELECT workspace_id, table_name, row_key, origin, seq FROM sync_stamp_heads WHERE field = '*') s
     WHERE s.workspace_id = c.workspace_id AND s.table_name = c.table_name AND s.row_key = c.row_key AND s.origin = c.origin AND s.seq = c.seq)`, [p.ws])).rows[0]!.n));

const world = (peers: Peer[], ids: { n: string; par: string }) => {
  const makeNote = (p: Peer, id: string, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id, title, markdown: "x", space_id: p.space }));
  const live = (p: Peer, id: string) => onNode(p.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1 AND deleted_at IS NULL`, [id])).rows.length > 0);
  const pinned = (p: Peer) => onNode(p.node, async () => (await q<{ id: string }>(`SELECT id::text FROM note_pointers WHERE target_id = $1`, [ids.n])).rows.map((r) => r.id));
  const pin = (p: Peer) => onNode(p.node, () => p.call("POST", "/api/pointers", { target_id: ids.n, parent_id: ids.par, display_prefix: p.name }));
  const unpin = async (p: Peer) => { const rows = await pinned(p); await onNode(p.node, async () => { for (const id of rows) await p.call("DELETE", `/api/pointers/${id}`); }); };
  const purge = (p: Peer, id: string) => onNode(p.node, async () => {
    await p.call("DELETE", `/api/nodes/${id}`);
    await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: [id] });
  });
  const start = async () => {
    await makeNote(peers[1]!, ids.n, "n");
    await makeNote(peers[1]!, ids.par, "par");
    for (const p of peers) if (p !== peers[1]) await exchange(peers[1]!, p);
  };
  /** Everyone takes everything, then a note each writes afterwards reaches everyone, and all show the same shortcut and hold no copy without its creation. */
  const settles = async (story: string) => {
    const later: string[] = [];
    for (const p of peers) { const id = randomUUID(); later.push(id); await makeNote(p, id, `later ${p.name}`); }
    await settleOver(everyPair(peers));
    for (const p of peers) {
      expect(await onNode(p.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = ANY($1::uuid[])`, [later])).rowCount), `what was written afterwards on ${p.name} — ${story}`).toBe(peers.length);
    }
    const shown = await Promise.all(peers.map((p) => onNode(p.node, async () => JSON.stringify((await q(`SELECT display_prefix, order_key FROM note_pointers WHERE target_id = $1 ORDER BY 1, 2`, [ids.n])).rows))));
    expect(new Set(shown).size, `the shortcut shown: ${shown.join(" / ")} — ${story}`).toBe(1);
    for (const x of peers) for (const y of peers) if (x !== y) await resendAll(x, y);
    expect(await Promise.all(peers.map(orphansOn)), `copies without their creation — ${story}`).toEqual(peers.map(() => 0));
  };
  return { makeNote, live, pinned, pin, unpin, purge, start, settles };
};

/**
 * A deletes n for good, makes it again and pins it under par; C, which has not seen that, pins it too; C takes A's. C holds its own creation as the `*` of the row and
 * A's, of the pair with n's next generation, as a head beside it. An earlier merge stored that head's creation on the fields; no merge of this version does, so the
 * test puts it there by hand. C then removes the shortcut, which ends only its own pair, and pins again: that write replaces A's head.
 */
const story = async (w: ReturnType<typeof world>, peers: Peer[], ids: { n: string }) => {
  const [a, , c] = peers as [Peer, Peer, Peer];
  await w.purge(a, ids.n);
  await w.makeNote(a, ids.n, "n again");
  await w.pin(a);
  await w.pin(c);
  await exchange(a, c);
  await onNode(c.node, async () => {
    const moved = await q(`INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, gen, gen_other, parts)
      SELECT h.workspace_id, h.table_name, h.row_key, f.field, h.origin, h.seq, h.hlc_wall, h.hlc_counter, h.author, h.device, false, '{}'::jsonb, h.gen, h.gen_other, h.parts
        FROM sync_stamp_heads h CROSS JOIN (VALUES ('prefix'), ('sort')) f(field)
       WHERE h.workspace_id = $1 AND h.table_name = 'note_pointers' AND h.field = '*' AND h.meta -> 'on' ? $2
      ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall,
        hlc_counter = EXCLUDED.hlc_counter, author = EXCLUDED.author, device = EXCLUDED.device, saw = EXCLUDED.saw, gen = EXCLUDED.gen, gen_other = EXCLUDED.gen_other, parts = EXCLUDED.parts`, [c.ws, ids.n]);
    expect(moved.rowCount, "control: C held a creation head, now with copies on the fields").toBe(2);
  });
  await w.unpin(c);
  await w.pin(c);
};

describe.skipIf(!isTestDb)("a shortcut's creation head replaced by a write takes its copies with it", () => {
  const open: RealNode[] = [];
  let peers: Peer[];
  beforeAll(async () => { peers = await manyPeers(open, 3); }, 600_000);
  afterAll(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

  const newWorld = async () => {
    const ids = { n: randomUUID(), par: randomUUID() };
    const w = world(peers, ids);
    await w.start();
    return { w, ids };
  };

  it("removed and made again over a creation head whose copies are on the fields: no copy is left and every bundle is taken", async () => {
    const [, , c] = peers as [Peer, Peer, Peer];
    const { w, ids } = await newWorld();
    await story(w, peers, ids);
    expect(await orphansOn(c)).toBe(0);
    await w.settles("removed and made again");
  }, 600_000);

  it("a node already stuck with such copies is cleared by the upgrade and its bundles are taken", async () => {
    const [, b, c] = peers as [Peer, Peer, Peer];
    const current = await onNode(c.node, async () => (await q<{ def: string }>(`SELECT pg_get_functiondef('sync_stamp_put_over'::regproc) AS def`)).rows[0]!.def);
    const { w, ids } = await newWorld();
    await onNode(c.node, () => q(PUT_OVER_335));
    try {
      await story(w, peers, ids);
      expect(await orphansOn(c), "control: the old rule left copies").toBeGreaterThan(0);
      await expect(exchange(c, b)).rejects.toThrow(/says it wrote 1 parts and the package holds/);
      await onNode(c.node, () => q(migration("355_replaced_head_copies_dropped")));
      expect(await orphansOn(c)).toBe(0);
    } finally { await onNode(c.node, () => q(current)); }
    await w.settles("upgraded");
  }, 600_000);

  const history = async (seed: number) => {
    const rng = makeRng(seed);
    const { w, ids } = await newWorld();
    const log: string[] = [];
    for (let i = 6 + rng.int(14); i > 0; i--) {
      const p = rng.pick(peers);
      if (rng.chance(0.35)) {
        const to = rng.pick(peers.filter((x) => x !== p));
        log.push(`${p.name}>${to.name}`);
        await exchange(p, to).catch((e: unknown) => { throw new Error(`${String(e)} — seed ${seed}: ${log.join(" ")}`); });
      } else if (!(await w.live(p, ids.n))) { await w.makeNote(p, ids.n, "n again"); log.push(`${p.name}NEW-n`); }
      else if (!(await w.live(p, ids.par))) { await w.makeNote(p, ids.par, "par again"); log.push(`${p.name}NEW-par`); }
      else if (rng.chance(0.15)) { const gone = rng.chance(0.3) && (await w.live(p, ids.par)) ? "par" : "n"; await w.purge(p, ids[gone]); log.push(`${p.name}PURGE-${gone}`); }
      else if ((await w.pinned(p)).length > 0) { await w.unpin(p); log.push(`${p.name}-pin`); }
      else if (await w.live(p, ids.par)) { await w.pin(p); log.push(`${p.name}+pin`); }
      expect(await orphansOn(p), `copies without their creation on ${p.name} — seed ${seed}: ${log.join(" ")}`).toBe(0);
    }
    await w.settles(`seed ${seed}: ${log.join(" ")}`);
  };
  for (let s = first; s < first + count; s++) it(`seed ${s}`, () => history(s), 600_000);
});
