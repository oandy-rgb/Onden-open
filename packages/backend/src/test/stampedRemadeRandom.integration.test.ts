// Removing a value or a card and making it again, at random on three nodes (issue #2566; stampedMerge/README 「移除後再建立的掛著列」). One seed is one history of
// one row: created, changed, removed, set again, its removal undone, bundles sent in any order and old ones sent again. In the end the three nodes hold the same,
// and every value a person wrote is still on every node, unless somebody wrote or removed the row while it showed a row that held that value (they had it in front
// of them). More seeds: ONDEN_REMADE_SEEDS=<first>:<count>.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { bundleFor, exchange, makeRng, resendAll, take, threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const [first, count] = (process.env.ONDEN_REMADE_SEEDS ?? "4100:6").split(":").map(Number) as [number, number];
const SEEDS = Array.from({ length: count }, (_, i) => first + i);
const STEPS = 24;

type Row = { note: string; kind: "attribute" | "card" };
const table = (r: Row) => (r.kind === "attribute" ? "node_attributes" : "node_positions");
/** The unit that holds what a person wrote (a card's place is one unit of x and y: dbUnits.ts). */
const field = (r: Row) => (r.kind === "attribute" ? "value" : "position");
const rowKey = (r: Row) => (r.kind === "attribute" ? `${r.note}/colour` : `${r.note}/scale-board`);

/** What `p` shows of the row (null: no row), every value it still holds of it, and its stamps as one text. */
const look = (p: Peer, r: Row) => onNode(p.node, async () => {
  const shown = (r.kind === "attribute"
    ? (await q<{ v: string }>(`SELECT value AS v FROM node_attributes WHERE node_id = $1 AND key = 'colour'`, [r.note]))
    : (await q<{ v: string }>(`SELECT x::text AS v FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [r.note]))).rows[0]?.v ?? null;
  const args = [p.ws, table(r), rowKey(r)];
  const stamps = (await q<Record<string, unknown>>(`SELECT field, origin, seq, saw, deleted, kept_value, gen, meta FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 ORDER BY 1, 2, 3`, args)).rows;
  const heads = (await q<Record<string, unknown>>(`SELECT field, origin, seq, saw, deleted, value, gen, meta FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 ORDER BY 1, 2, 3`, args)).rows;
  const kept = [...stamps.filter((s) => s.field === field(r)).map((s) => s.kept_value), ...heads.filter((h) => h.field === field(r)).map((h) => h.value)];
  // the values written are numbers of six digits or more, each written once: a unit's text holds them however it spells them (a card's as x and y)
  const values = new Set(JSON.stringify([shown, kept]).match(/\d{6,}/g) ?? []);
  return { shown, values, text: JSON.stringify([shown, stamps, heads]) };
});

describe.skipIf(!isTestDb)("a row removed and made again at random on three nodes", () => {
  const open: RealNode[] = [];
  let peers: Peer[];
  beforeAll(async () => { peers = [...await threePeers(open)] as Peer[]; }, 600_000);
  afterAll(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

  const history = async (seed: number) => {
    const rng = makeRng(seed);
    const [, b] = peers as [Peer, Peer, Peer];
    const r: Row = { note: randomUUID(), kind: rng.chance(0.25) ? "card" : "attribute" };
    await onNode(b.node, () => b.call("POST", "/api/nodes", { id: r.note, title: `seed ${seed}`, markdown: "x", space_id: b.space }));
    for (const p of peers) if (p !== b) await exchange(b, p);

    let next = seed * 100;
    const written = new Set<string>(), seen = new Set<string>(), log: string[] = [];
    const removals = new Map<Peer, string>(); // a node's own latest removal, to undo
    const sent: { to: Peer; bundle: Awaited<ReturnType<typeof bundleFor>> }[] = [];
    const set = async (p: Peer) => {
      const v = String(++next);
      await onNode(p.node, async () => {
        if (r.kind === "attribute") await p.call("PUT", `/api/nodes/${r.note}/attributes/colour`, { value: v });
        else await writeAsOwner(p, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1,'scale-board',$2,1,$3) ON CONFLICT (node_id, surface) DO UPDATE SET x = EXCLUDED.x`, [r.note, Number(v), p.ws]);
      });
      written.add(v);
      log.push(`${p.name}+${v}`);
    };
    const remove = (p: Peer) => onNode(p.node, async () => {
      log.push(`${p.name}-`);
      if (r.kind === "card") { await writeAsOwner(p, `DELETE FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [r.note]); return; }
      await p.call("DELETE", `/api/nodes/${r.note}/attributes/colour`);
      removals.set(p, (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1 AND event_type = 'ATTRIBUTE_DELETED' ORDER BY domain_events.id DESC LIMIT 1`, [p.ws])).rows[0]!.id);
    });
    const undo = async (p: Peer) => {
      const event = removals.get(p)!;
      removals.delete(p);
      try {
        await onNode(p.node, () => restoreEvent(event, { actor: p.owner, workspaceId: p.ws, cascade: false }));
      } catch { log.push(`${p.name}~refused`); return; } // a later change stands in the way: the undo says so and changes nothing
      const back = (await look(p, r)).shown;
      if (back !== null) seen.delete(back); // the value is a person's again
      log.push(`${p.name}~${back}`);
    };

    const send = async (from: Peer, to: Peer) => {
      const bundle = await bundleFor(from, to);
      sent.push({ to, bundle: structuredClone(bundle) });
      await take(to, bundle);
      log.push(`${from.name}>${to.name}`);
    };
    const sees = async (p: Peer) => { const l = await look(p, r); if (l.shown !== null) for (const v of l.values) seen.add(v); return l; };
    // At the end of every history, what chance alone almost never makes (and later writes would cover): one node sets a value, sends it to a second and removes it,
    // while a third, which has not heard of it, sets another. The second held the value before the removal reached it, and must drop it like the node that removed it.
    const sentThenRemoved = async () => {
      const [p, to, apart] = [...peers].map((x) => ({ x, k: rng.next() })).sort((m, n) => m.k - n.k).map((m) => m.x) as [Peer, Peer, Peer];
      if ((await sees(p)).shown !== null) await remove(p);
      await set(p);
      await send(p, to);
      await sees(p);
      await remove(p);
      if ((await sees(apart)).shown !== null) await remove(apart);
      await set(apart);
    };

    for (let i = 0; i < STEPS; i++) {
      const p = rng.pick(peers), d = rng.next();
      if (d < 0.25) {
        await send(p, rng.pick(peers.filter((x) => x !== p)));
        continue;
      }
      if (d < 0.3 && sent.length) { const old = rng.pick(sent); await take(old.to, structuredClone(old.bundle)); log.push(`old>${old.to.name}`); continue; }
      const now = await look(p, r);
      if (now.shown !== null) for (const v of now.values) seen.add(v); // the person at this node has the row in front of them
      if (now.shown !== null && rng.chance(0.5)) await remove(p);
      else if (now.shown === null && removals.has(p) && rng.chance(0.5)) await undo(p);
      else await set(p);
    }

    await sentThenRemoved();

    const order = rng.chance(0.5) ? peers : [...peers].reverse();
    for (let round = 0; round < 3; round++) for (const x of order) for (const y of order) if (x !== y) await exchange(x, y);
    const end = await Promise.all(peers.map((p) => look(p, r)));
    const story = `seed ${seed} (${r.kind}): ${log.join(" ")}`;
    expect(new Set(end.map((e) => e.text)).size, `the three nodes hold the same — ${story}`).toBe(1);
    const lost = [...written].filter((v) => !seen.has(v) && !end.every((e) => e.values.has(v)));
    expect(lost, `values gone that nobody had seen — ${story}`).toEqual([]);
  };

  for (const seed of SEEDS) it(`seed ${seed}`, () => history(seed), 600_000);

  it("then everything sent again stores nothing, and every node stores its rows the same way", async () => {
    // the tests run in any order: when this one runs first, the three have not exchanged the note each history starts with
    for (let round = 0; round < 3; round++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
    await assertCanonicalStores(peers, { label: "remade at random" });
    for (const x of peers) for (const y of peers) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  }, 600_000);
});
