// The Eg-walker shadow mode on the view of two heads (services/bodyShadow, migration 323; proposal eg-walker-step2-2026-12-20 §4 batch 3):
// simulated nodes edit one note apart and exchange; every node that holds the same pair of heads computes the same 乙 hash, whatever arrived first.
// A node that lacks an edit record, or has not yet run its pass, gives a reason code or nothing, never another answer.
// Each node is a database of its own (helpers/distSim/realNode.ts); the writes go through the product's routes and the exchange through change bundles.
// realPostgresAlso: the view's statement catches its own errors in a PL/pgSQL block, and the recursive walks are run by the server's planner
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { bodyShadowReport, runBodyShadow } from "../services/bodyShadow/index.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { readHave } from "../spine/stampedBundle.js";
import { receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { fixedCase, seedFrom } from "./helpers/propsConfig.js";
import { exchange, threePeers, type Peer, settleOver, everyPair } from "./helpers/stampedBundleWorld.js";
import { sha256Hex } from "../utils.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);

type Row = { note_id: string; heads: unknown; outcome: string | null; same: boolean | null; same_block: boolean | null; jia_conflict: boolean; jia_hash: string | null; yi_hash: string | null };
const rowsOn = (p: Peer, id: string) => on(p, async () => (await q<Row>(`SELECT * FROM body_shadow_merges WHERE note_id = $1 AND heads IS NOT NULL ORDER BY id`, [id])).rows);
const shadow = (p: Peer) => on(p, () => runBodyShadow());
const loaded = async (p: Peer, id: string): Promise<string> => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
/** A person's save on `p`, made on the text `p` shows. */
async function save(p: Peer, id: string, change: (text: string) => string): Promise<void> {
  const base = await loaded(p, id);
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: change(base), base_markdown: base }));
}

async function world(text = BASE): Promise<{ a: Peer; b: Peer; c: Peer; id: string }> {
  const [a, b, c] = (await threePeers(open)) as unknown as [Peer, Peer, Peer];
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: text, space_id: a.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(a, b);
  await exchange(a, c);
  return { a, b, c, id };
}

/** Every computed row of one set of heads says the same paragraph merge, on whichever node; returns how many sets were computed on more than one node.
 *  What the note SHOWED is not compared here: a row keeps the view as it was first worked out, and since the paragraph merge is the product's (rule 6) that
 *  may be before the earlier versions arrived, which come after the rows. What is shown once they are here is compared by the caller (shownAlike). */
async function sameAnswerEverywhere(peers: Peer[], id: string): Promise<{ computed: number; shared: number; reasons: string[] }> {
  const bySet = new Map<string, Row[]>();
  const reasons: string[] = [];
  for (const p of peers) {
    for (const row of await rowsOn(p, id)) {
      if (row.outcome !== "computed" && row.outcome !== "not_merged") { reasons.push(`${p.name}:${row.outcome}`); continue; }
      const key = JSON.stringify(row.heads);
      bySet.set(key, [...(bySet.get(key) ?? []), row]);
    }
  }
  for (const [heads, rows] of bySet) {
    expect([...new Set(rows.map((r) => r.yi_hash))], `seed/heads ${heads}`).toHaveLength(1);
  }
  return { computed: bySet.size, shared: [...bySet.values()].filter((r) => r.length > 1).length, reasons };
}

const shownAlike = async (peers: Peer[], id: string, where: string) =>
  expect(new Set(await Promise.all(peers.map((p) => loaded(p, id)))).size, where).toBe(1);

describe.skipIf(!isTestDatabase())("the view of two heads is set beside what the paragraph merge would give", () => {
  it("edits of different paragraphs: both nodes get the same text as the view, in either order", async () => {
    const { a, b, id } = await world();
    await save(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    await exchange(b, a);
    await exchange(a, b);
    for (const p of [a, b]) {
      expect(await rowsOn(p, id), "waiting until the background pass").toMatchObject([{ outcome: null }]);
      await shadow(p);
      expect(await rowsOn(p, id)).toMatchObject([{ outcome: "computed", same: true, same_block: false, jia_conflict: false }]);
    }
    expect(await sameAnswerEverywhere([a, b], id)).toEqual({ computed: 1, shared: 1, reasons: [] });
    expect(await on(a, () => bodyShadowReport())).toContain("兩個頭的檢視 1 次");
    expect(await on(a, () => bodyShadowReport())).toContain("存檔合併 0 次");
  }, 600_000);

  it("several saves on each side: the view does not merge them, the paragraph merge does, the same on both, counted apart", async () => {
    const { a, b, id } = await world();
    await save(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await save(a, id, (t) => t.replace("First, by A.", "First, by A, twice."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    await save(b, id, (t) => t.replace("Third, by B.", "Third, by B, twice."));
    await exchange(b, a);
    await exchange(a, b);
    for (const p of [a, b]) {
      await shadow(p);
      expect(await rowsOn(p, id)).toMatchObject([{ outcome: "not_merged", same: null, jia_hash: null, same_block: false }]);
    }
    expect(await sameAnswerEverywhere([a, b], id)).toEqual({ computed: 1, shared: 1, reasons: [] });
    expect((await rowsOn(a, id))[0]!.yi_hash).toBe(sha256Hex(BASE.replace("First paragraph.", "First, by A, twice.").replace("Third paragraph.", "Third, by B, twice.")));
    expect(await on(a, () => bodyShadowReport())).toContain("not_merged：1 次");
  }, 600_000);

  it("one paragraph on both: a conflict for the view, one 乙 on both; the view stays what it was; the same heads again add no row", async () => {
    const { a, b, id } = await world();
    await save(a, id, (t) => t.replace("First paragraph.", "Opening paragraph."));
    await save(b, id, (t) => t.replace("First paragraph.", "First section."));
    await exchange(a, b);
    await exchange(b, a);
    const view = await loaded(a, id);
    for (const p of [a, b]) await shadow(p);
    expect(await rowsOn(a, id)).toMatchObject([{ outcome: "computed", same: true, same_block: true, jia_conflict: true }]);
    expect(await sameAnswerEverywhere([a, b], id)).toEqual({ computed: 1, shared: 1, reasons: [] });
    expect(await loaded(a, id)).toBe(view);
    await on(a, async () => (await import("../services/shownBody.js")).refreshShownBodies(a.ws, [id]));
    expect(await rowsOn(a, id)).toHaveLength(1);
  }, 600_000);

  it("a missing edit record is a reason code; a node that runs its pass late gets the same answer as one that ran it at once", async () => {
    const { a, b, c, id } = await world();
    // two saves on each side: the heads name different bases, so the edit log is what traces them back
    await save(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await save(a, id, (t) => t.replace("First, by A.", "First, by A, twice."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    await save(b, id, (t) => t.replace("Third, by B.", "Third, by B, twice."));
    await exchange(a, b);
    await exchange(b, a);
    await exchange(b, c);
    await shadow(a);
    // C loses one side's edit before its pass, B runs only after both sides have saved again (the heads it recorded are ended by then)
    const lost = await on(c, async () => (await q<{ row: unknown }>(
      `DELETE FROM note_body_edits e WHERE note_id = $1 AND version_key = (SELECT max(version_key) FROM note_body_edits WHERE note_id = $1) RETURNING to_jsonb(e) AS row`, [id])).rows[0]!.row);
    await shadow(c);
    await save(b, id, (t) => t.replace("Second paragraph.", "Second, later."));
    await shadow(b);
    expect((await rowsOn(c, id))[0]).toMatchObject({ outcome: "chain_broken", yi_hash: null });
    // put back for the ending every bundle test has (a full resend must change nothing)
    await on(c, () => q(`INSERT INTO note_body_edits SELECT * FROM jsonb_populate_record(NULL::note_body_edits, $1::jsonb)`, [JSON.stringify(lost)]));
    expect((await rowsOn(b, id))[0]).toMatchObject({ outcome: "not_merged", yi_hash: (await rowsOn(a, id))[0]!.yi_hash });
  }, 600_000);

  it("a bundle cut in the middle: nothing is computed while it is coming in, and the same answer once it is in", async () => {
    const { a, b, id } = await world();
    for (let i = 0; i < 6; i++) await on(a, () => a.call("POST", "/api/nodes", { title: `Other ${i}`, markdown: "x", space_id: a.space }));
    await save(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    await exchange(b, a);
    const have = await on(b, () => readHave(b.ws));
    const pages = JSON.parse(JSON.stringify(await on(a, () => readChangeBundle(a.owner, a.ws, have, { realign: [], to: null, before: null })))) as Awaited<ReturnType<typeof readChangeBundle>>;
    class Killed extends Error {}
    let cut = false;
    await on(b, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, afterSegment: async () => {
      if ((await q(`SELECT 1 FROM body_shadow_merges WHERE note_id = $1`, [id])).rows.length) { cut = true; throw new Killed("cut"); }
    } })).catch((e) => { if (!(e instanceof Killed)) throw e; });
    expect(cut, "stopped after the note's rows and before the end").toBe(true);
    await shadow(b);
    expect(await rowsOn(b, id), "waits for the rest").toMatchObject([{ outcome: null }]);
    await on(b, () => resumeChangeBundles({ startup: true }));
    await shadow(a);
    await shadow(b);
    expect((await rowsOn(b, id))[0]).toMatchObject({ outcome: "computed" });
    expect(await sameAnswerEverywhere([a, b], id)).toEqual({ computed: 1, shared: 1, reasons: [] });
  }, 600_000);

  async function oneAnswerPerSetOfHeads(seed: number): Promise<void> {
    let computed = 0, shared = 0;
    for (let round = 0; round < 3; round++) {
      for (const n of open.splice(0)) await n.close();
      const rng = makeRng(seed + round);
      const text = Array.from({ length: 4 }, (_, i) => `Paragraph ${i} stays.`).join("\n\n");
      const w = await world(text);
      const peers = round === 0 ? [w.a, w.b] : [w.a, w.b, w.c];
      const paragraphs = [0, 1, 2, 3];
      // once in every run: two nodes write apart and hear each other, so there is a set of heads that two nodes work out. The draw alone may give none.
      if (round === 0) {
        await save(w.a, w.id, (t) => t.replace("Paragraph 0 stays.", "First0 Paragraph 0 stays."));
        await save(w.b, w.id, (t) => t.replace("Paragraph 1 stays.", "First1 Paragraph 1 stays."));
        await exchange(w.a, w.b);
        await exchange(w.b, w.a);
        await shadow(w.a);
        await shadow(w.b);
      }
      for (let step = 0; step < 14; step++) {
        const p = rng.pick(peers);
        if (rng.chance(0.55)) {
          const at = rng.pick(paragraphs);
          await save(p, w.id, (t) => {
            const lines = t.split("\n\n");
            const i = at % lines.length;
            lines[i] = rng.chance(0.5) ? `${p.name}${step} ${lines[i]}` : `${lines[i]} ${p.name}${step}`;
            return lines.join("\n\n");
          });
        } else {
          await exchange(p, rng.pick(peers.filter((x) => x !== p)));
          if (rng.chance(0.5)) await shadow(rng.pick(peers));
        }
      }
      await settleOver(everyPair(peers));
      await shownAlike(peers, w.id, `SHADOW_HEADS_SEED=${seed}`);
      for (const p of peers) await shadow(p);
      const found = await sameAnswerEverywhere(peers, w.id);
      computed += found.computed;
      shared += found.shared;
    }
    expect(computed, `SHADOW_HEADS_SEED=${seed}`).toBeGreaterThan(0);
    expect(shared, `SHADOW_HEADS_SEED=${seed}`).toBeGreaterThan(0);
  }

  it("random histories on two and three nodes, exchanged in random order: one set of heads, one answer",
    () => oneAnswerPerSetOfHeads(seedFrom("SHADOW_HEADS_SEED")), 900_000);

  it("the history of seed 1306292044 again, which drew no two writers apart",
    () => oneAnswerPerSetOfHeads(fixedCase(1306292044, "a history whose draw alone made no set of heads")), 900_000);

  it("a record that cannot be written leaves the receive as it is", async () => {
    const { a, b, id } = await world();
    await save(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    await on(a, () => q(`ALTER TABLE body_shadow_merges ADD CONSTRAINT nothing_fits CHECK (heads IS NULL)`));
    await exchange(b, a);
    expect(await loaded(a, id)).toBe(BASE.replace("First paragraph.", "First, by A.").replace("Third paragraph.", "Third, by B."));
    expect(await rowsOn(a, id)).toEqual([]);
    await on(a, () => q(`ALTER TABLE body_shadow_merges DROP CONSTRAINT nothing_fits`));
  }, 600_000);
});
