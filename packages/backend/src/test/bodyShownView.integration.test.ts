// What a note shows when two devices changed it apart, on real databases (helpers/distSim/realNode.ts: PGlite, or new databases on a `_test` server): the
// heads merged as a VIEW (services/shownBody.ts, migration 255; decision docs/decisions/sync-merge-is-join.md point 4), never written back as a write.
//   1. two nodes, different paragraphs: after the exchange both show the same merged text (the editor's read, search, links), and the exchange wrote nothing:
//      the stamps, the heads and each node's sequence number are as they were before the projection was worked out;
//   2. the same paragraph on both: a conflict, the same text on both by the rule;
//   3. a person's next save of the shown text: one head left, here and, after the exchange, there;
//   4. the view is pure: worked out twice it writes the same rows and no unit; dropped and worked out again for the whole workspace, the same rows byte for byte;
//   5. the sending side never reads it: a change bundle and a snapshot read the same pages whatever the projection holds; a node that joined by snapshot
//      before the heads diverged works it out the same (it keeps the text a bundle replaced); one that joins after does not yet (pinned, it.fails);
//   6. three nodes, three heads, relayed: the same text on all three;
//   7. every reader reads the shown text: a link only the losing head has keeps its edge when its target is made afterwards (the link index and relinkTarget
//      read the shown text); a task line only the losing head has is ticked when its task is completed; a second round of writes made over the merged view
//      merges again (the shown text is kept as a blob, so it is found as their base); an AI agent's write to a merged note is refused (only a person's write
//      ends heads: migration 206), the merged view is no exception;
//   8. pinned (it.fails): a save whose text is exactly the winning head's leaves the heads (the stored body does not change, so no stamp is written);
//   9. the behavioural net: on a merged note, a change of its title, a move to another space, the trash and back, an undo of the title change and another
//      note renamed into its link target each leave the derived rows (its link edges, its visible paragraph rows, its link index) exactly what deriving them
//      from the shown text gives (a string guard cannot see a `RETURNING *` that hands a write path the stored body: this does).
// The base each write was made from travels on its body stamp's `meta.base`. The product's writes do not record it yet (the batch that does is not merged):
// `save` writes it on the writer's node right after the write, as that batch's trigger does.
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { exchange, peerStateOf, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { anchorsForSaveOver, refreshShownBodies, shownBlocksOf } from "../services/shownBody.js";
import { searchNodes } from "../services/nodeSearch.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { readStampedPages } from "../services/stampedSnapshot.js";
import { sha256Hex } from "../utils.js";
import { withTransaction } from "../db.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { stampTransaction } from "../spine/stamps.js";
import { updateTask } from "../modules/tasks/update.js";
import { deriveFromBody } from "../services/bodyDerivation.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
const edit = (para: "First" | "Second" | "Third", to: string, from = BASE) => from.replace(`${para} paragraph.`, to);

const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
/** A person's save of `text` on `p`, made from `base` (what the editor loaded), with the base on the stamp as the writer records it (`meta.base`). */
async function save(p: Peer, id: string, text: string, base: string): Promise<void> {
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: base }));
  await on(p, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                        WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id, sha256Hex(base)]));
}
/** What the editor loads (GET /api/nodes/:id, the store-shaped row). */
const loaded = async (p: Peer, id: string): Promise<string> => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
const nextSeq = (p: Peer) => on(p, async () => (await q<{ n: string }>(`SELECT next_seq::text AS n FROM sync_clock WHERE workspace_id = $1`, [p.ws])).rows[0]!.n);
const bodyHeads = (p: Peer, id: string) => on(p, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id])).rows[0]!.n));
const projection = (p: Peer) => on(p, async () => (await q<{ node_id: string; markdown: string; kind: string; head_origin: string; head_seq: string; head_content_hash: string }>(
  `SELECT node_id::text, markdown, kind, head_origin, head_seq::text, head_content_hash FROM note_shown_bodies WHERE workspace_id = $1 ORDER BY node_id`, [p.ws])).rows);
/** The stamps and heads of the workspace, byte for byte (what a write would change). */
const units = async (p: Peer) => { const s = await peerStateOf(p); return JSON.stringify([s.stamps, s.heads]); };

/** Three nodes holding one note made on A with BASE (B and C took it by bundle). */
async function world(): Promise<{ peers: Peer[]; id: string }> {
  const peers = await threePeers(open);
  const [a, b, c] = peers as [Peer, Peer, Peer];
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(a, b);
  await exchange(a, c);
  return { peers, id };
}

describe.skipIf(!isTestDb)("a note changed on two devices shows its heads merged, as a view", () => {
  it("1, 4, 5: different paragraphs: the same merged text on both, read by the editor, search and links; nothing written; pure; never sent", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers as [Peer, Peer, Peer];
    const target = await on(a, () => a.call("POST", "/api/nodes", { title: "Budget", markdown: "numbers", space_id: a.space })) as { id?: string; node?: { id: string } };
    const targetId = target.id ?? target.node!.id;
    await exchange(a, b);
    // D joins by snapshot now, before the two writes: it holds BASE as the note's text (no event, no stored copy) and takes both heads by bundle later
    const d = await openNode("d");
    open.push(d);
    await fillFrom(d, a, await capture(a.node, a));
    const dPeer: Peer = { ...a, name: "D", node: d };
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B: see [[Budget]] and zanzibar."), BASE);
    const want = "# Plan\n\nFirst, by A.\n\nSecond paragraph.\n\nThird, by B: see [[Budget]] and zanzibar.\n";

    const before = { a: await nextSeq(a), b: await nextSeq(b) };
    await exchange(a, b);
    await exchange(b, a);
    expect(await loaded(a, id)).toBe(want);
    expect(await loaded(b, id)).toBe(want);
    // the unit is the two heads on both (a join), the same byte for byte; taking them wrote nothing: neither node's sequence number moved
    expect(await bodyHeads(a, id)).toBe(1);
    expect(await units(a)).toBe(await units(b));
    expect({ a: await nextSeq(a), b: await nextSeq(b) }).toEqual(before);
    expect((await projection(a)).map((r) => [r.node_id, r.kind, r.markdown])).toEqual([[id, "merged", want]]);
    expect(await projection(b)).toEqual(await projection(a));
    // what reads the shown text: search finds the word only B's head has, on A; the link only B's head has is A's link too
    expect((await on(a, () => searchNodes(a.ws, "zanzibar", a.owner))).map((r) => r.id)).toContain(id);
    const linked = await on(a, async () => (await q<{ t: string }>(
      `SELECT target_node_id::text AS t FROM node_edges WHERE source_node_id = $1 AND origin = 'wikilink'`, [id])).rows.map((r) => r.t));
    expect(linked).toEqual([targetId]);

    // 4. pure: worked out again twice, the same rows and no unit written; dropped and worked out for the whole workspace, the same rows byte for byte
    const rows = await projection(a), stamps = await units(a), seq = await nextSeq(a);
    await on(a, () => refreshShownBodies(a.ws, [id]));
    await on(a, () => refreshShownBodies(a.ws, [id]));
    expect(await projection(a)).toEqual(rows);
    await on(a, () => q(`DELETE FROM note_shown_bodies WHERE workspace_id = $1`, [a.ws]));
    await on(a, () => refreshShownBodies(a.ws));
    expect(JSON.stringify(await projection(a))).toBe(JSON.stringify(rows));
    expect(await units(a)).toBe(stamps);
    expect(await nextSeq(a)).toBe(seq);

    // 5. the sending side never reads the projection: a bundle and a snapshot read the same with it changed by hand
    const bundle = () => on(a, async () => JSON.stringify(await readChangeBundle(a.owner, a.ws, {})));
    const snapshot = () => on(a, async () => {
      const pages: unknown[] = [];
      const summary = await readStampedPages(a.owner, a.ws, { since: null, layer: "rows" }, async (page) => { pages.push(page); });
      return JSON.stringify([pages, summary.digest]);
    });
    const [bundleBefore, snapshotBefore] = [await bundle(), await snapshot()];
    await on(a, () => q(`UPDATE note_shown_bodies SET markdown = 'changed by hand' WHERE node_id = $1`, [id]));
    expect(await bundle()).toBe(bundleBefore);
    expect(await snapshot()).toBe(snapshotBefore);
    await on(a, () => refreshShownBodies(a.ws, [id]));

    // D, which held BASE only as the note's text when the heads came, kept it as they replaced it: the same merged text
    await exchange(a, dPeer);
    expect(await loaded(dPeer, id)).toBe(want);
    expect(await projection(dPeer)).toEqual(await projection(a));
    void c;
  }, 600_000);

  // A known limit, pinned (it.fails turns red the day it holds): a node that joins by snapshot AFTER the heads diverged never held the text they were made from
  // (a snapshot carries the heads, not older versions; old versions travel with the history layer, not done). It shows the newer head unmerged and lists a
  // conflict, while the nodes that held the base show the merge, until a person saves the note once (one head again everywhere).
  it.fails("a node that joins by snapshot after the heads diverged shows the same merged text (it never held their base: not yet)", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(b, a);
    const d = await openNode("d");
    open.push(d);
    await fillFrom(d, a, await capture(a.node, a));
    expect(await loaded({ ...a, name: "D", node: d }, id)).toBe(await loaded(a, id));
  }, 600_000);

  it("2, 3: the same paragraph: a conflict shown by the rule on both; a person's next save of the shown text leaves one head, there too", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    await save(a, id, edit("Second", "Second, by A.", edit("First", "First, by A.")), BASE);
    await save(b, id, edit("Second", "Second, by B."), BASE);
    await exchange(a, b);
    await exchange(b, a);
    const onA = await loaded(a, id);
    expect(onA).toBe(await loaded(b, id));
    // the newer write (B's: its stamp is later) shows its text where both changed, A's other change is merged in
    expect(onA).toBe("# Plan\n\nFirst, by A.\n\nSecond, by B.\n\nThird paragraph.\n");
    expect((await projection(a)).map((r) => r.kind)).toEqual(["conflict"]);
    expect(await projection(b)).toEqual(await projection(a));

    // 3. the person settles it on A: the save is made from the text the editor loaded (the shown one) and ends every head
    const settled = onA.replace("Second, by B.", "Second, by A and B.");
    await save(a, id, settled, onA);
    expect(await loaded(a, id)).toBe(settled);
    expect(await bodyHeads(a, id)).toBe(0);
    expect(await projection(a)).toEqual([]);
    await exchange(a, b);
    expect(await loaded(b, id)).toBe(settled);
    expect(await bodyHeads(b, id)).toBe(0);
    expect(await projection(b)).toEqual([]);
    expect(await units(b)).toBe(await units(a));
  }, 600_000);

  it("6: three nodes, three heads, relayed in a chain and settled: the same text and the same heads on all three", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Second", "Second, by B."), BASE);
    await save(c, id, edit("Third", "Third, by C."), BASE);
    const seqs = await Promise.all(peers.map(nextSeq));
    // a chain first (C hears of A only through B), then every pair
    await exchange(a, b);
    await exchange(b, c);
    expect(await loaded(c, id)).toBe("# Plan\n\nFirst, by A.\n\nSecond, by B.\n\nThird, by C.\n");
    for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
    const want = "# Plan\n\nFirst, by A.\n\nSecond, by B.\n\nThird, by C.\n";
    for (const p of peers) expect(await loaded(p, id), p.name).toBe(want);
    expect(await units(b)).toBe(await units(a));
    expect(await units(c)).toBe(await units(a));
    expect(await Promise.all(peers.map(nextSeq))).toEqual(seqs);
  }, 600_000);
});

describe.skipIf(!isTestDb)("the anchors of a merged view go with the save that ends the heads", () => {
  // each head carries the anchors measured on its own text (B's new tagged paragraph mints an anchor on B); the save over the merged view places them all on the
  // shown text (the merge core's mergeAnchors) and moves them with the edit, here and, by the exchange, on the other node
  it("A changes one tagged paragraph, B adds another: after A's save the anchors stand on the saved text, the one B minted valid; the same on both", async () => {
    const doc = (ps: readonly string[]) => ps.join("\n\n") + "\n";
    const P = ["# Plan", "First paragraph to change {plan}", "Middle paragraph, nobody changes it.", "Last paragraph, the closing thoughts {^closing}"];
    const { peers, id: _unused } = await world();
    const [a, b] = peers as [Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Anchored", markdown: doc(P), space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    await save(a, id, base.replace("First paragraph to change", "First paragraph, changed on A,"), base);
    await save(b, id, base.replace("Middle paragraph, nobody changes it.", "Middle paragraph, nobody changes it.\n\nA new paragraph written on B {plan}"), base);
    await exchange(a, b);
    await exchange(b, a);
    const shownText = await loaded(a, id);
    expect(shownText).toContain("changed on A");
    expect(shownText).toContain("written on B");
    const settled = `${shownText}\nAfter the merge.\n`;
    await save(a, id, settled, shownText);
    await exchange(a, b);
    const anchorsOn = (p: Peer) => on(p, async () => (await q<{ anchor_id: string; status: string; from_utf16: number; to_utf16: number; quote: string; at_body_hash: string; candidate_from_utf16: number | null }>(
      `SELECT anchor_id, status, from_utf16, to_utf16, quote, at_body_hash, candidate_from_utf16 FROM block_anchors WHERE workspace_id = $1 AND note_id = $2 ORDER BY anchor_id`, [p.ws, id])).rows);
    const onA = await anchorsOn(a);
    const body = await loaded(a, id);
    expect(body).toBe(settled);
    expect(onA.length).toBeGreaterThanOrEqual(3);
    for (const r of onA) expect(r.at_body_hash, r.quote).toBe(sha256Hex(body));
    // the anchors only one side wrote or nobody touched (the closing one; the one B minted, which A held only as `lost` before the save): valid, on their words
    for (const r of onA.filter((x) => !x.quote.startsWith("First paragraph"))) {
      expect(r.status, r.quote).toBe("valid");
      expect(body.slice(r.from_utf16, r.to_utf16)).toBe(r.quote);
    }
    // the anchor of the paragraph A rewrote: A's head and B's head (which also changed the text, elsewhere) place it differently, so mergeAnchors makes it
    // `maybe` with a candidate for the person to confirm (its rule: "不一致就以「備選」表示，不靜靜選一邊"), never a silent pick
    const rewritten = onA.find((x) => x.quote.startsWith("First paragraph"))!;
    expect(["valid", "maybe"]).toContain(rewritten.status);
    if (rewritten.status === "maybe") expect(rewritten.candidate_from_utf16).not.toBeNull();
    expect(onA.some((r) => r.quote.includes("written on B"))).toBe(true);
    expect(await anchorsOn(b)).toEqual(onA);
  }, 600_000);

  // the anchors are placed on the shown text BEFORE the save ends the heads: placed after it, the unit no longer gives that text back, every anchor of the
  // note came back empty, and a paragraph nobody changed lost its row (a task line's task went to the trash). Found by blockTasksTwoNodes T1 on the merge
  // with main (#2316); red on d7d2e5336.
  it("a person's save over a merged view that leaves a task line alone keeps its anchor, its paragraph row and its task", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: "- [x] milk {task}\n\nfirst paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    const task = (await on(a, () => q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [id]))).rows[0]!.t;
    // A reopens the task (its line unticked: A's head); B, not having seen that, changes the other paragraph (B's head, later: it wins)
    await on(a, () => updateTask(a.owner, task, { status: "todo" }));
    await on(a, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                          WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [a.ws, id, sha256Hex(base)]));
    await save(b, id, base.replace("first paragraph", "first paragraph, edited on B"), base);
    await exchange(a, b);
    await exchange(b, a);
    const shownText = await loaded(b, id);
    expect(shownText).toBe("- [ ] milk {task}\n\nfirst paragraph, edited on B\n");
    expect((await projection(b)).map((r) => r.kind)).toEqual(["merged"]);
    // B's person saves the shown text with another change to the other paragraph: the heads end, the line is untouched
    await save(b, id, shownText.replace("edited on B", "edited on B again"), shownText);
    const after = await on(b, async () => ({
      anchors: (await q<{ status: string; from_utf16: number; to_utf16: number }>(`SELECT status, from_utf16, to_utf16 FROM block_anchors WHERE note_id = $1`, [id])).rows,
      rows: (await q<{ visible: boolean; linked: boolean }>(`SELECT hidden_at IS NULL AS visible, task_id IS NOT NULL AS linked FROM block_nodes WHERE note_id = $1`, [id])).rows,
      taskLive: (await q<{ live: boolean }>(`SELECT deleted_at IS NULL AS live FROM content_nodes WHERE id = $1`, [task])).rows[0]!.live,
    }));
    expect(after).toEqual({ anchors: [{ status: "valid", from_utf16: 0, to_utf16: 17 }], rows: [{ visible: true, linked: true }], taskLive: true });
  }, 600_000);
});

/** Two nodes holding "Groceries" (a task line and a paragraph); B adds a task line under the paragraph (older: its head loses), A changes the paragraph
 *  (newer: it wins); exchanged both ways, so both show the heads merged. The base both were made from is on their stamps (`meta.base`). */
async function groceries(): Promise<{ a: Peer; b: Peer; id: string; base: string; tasks: { both: string; onlyB: string } }> {
  const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: "- [ ] milk {task}\n\nfirst paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(a, b);
  const base = await loaded(a, id);
  await save(b, id, base.replace("first paragraph\n", "first paragraph\n\n- [ ] eggs {task}\n"), base);
  await new Promise((r) => setTimeout(r, 5));
  await save(a, id, base.replace("first paragraph", "first paragraph, edited on A"), base);
  await exchange(b, a);
  await exchange(a, b);
  const taskOf = (p: Peer, word: string) => on(p, async () => (await q<{ t: string }>(
    `SELECT b.task_id::text AS t FROM block_nodes b JOIN content_nodes t ON t.id = b.task_id WHERE b.note_id = $1 AND t.title LIKE $2`, [id, `%${word}%`])).rows[0]!.t);
  return { a, b, id, base, tasks: { both: await taskOf(a, "milk"), onlyB: await taskOf(b, "eggs") } };
}
/** What a refused write must leave as it was: the text shown and stored, the body heads, and whether each task is live. */
const stateOf = (p: Peer, id: string, tasks: readonly string[]) => on(p, async () => JSON.stringify({
  stored: (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m,
  shown: (await q<{ m: string; k: string }>(`SELECT markdown AS m, kind AS k FROM note_shown_bodies WHERE node_id = $1`, [id])).rows,
  heads: (await q(`SELECT origin, seq::text FROM sync_stamp_heads WHERE workspace_id = $1 AND row_key = $2 AND field IN ('body', 'places') ORDER BY 1, 2`, [p.ws, id])).rows,
  live: (await q<{ live: boolean }>(`SELECT id::text, deleted_at IS NULL AS live FROM content_nodes WHERE id = ANY($1::uuid[]) ORDER BY id`, [[...tasks]])).rows,
}));
/** Drop the base the heads were made from from what `p` holds (blobs): the heads held no longer give back the text the projection shows, so the anchors
 *  cannot be placed on it (shownBody.ts anchorsOnShownBody → null). The projection row stays, as one made before a base was lost. */
const loseBase = (p: Peer, base: string) => on(p, () => q(`DELETE FROM blobs WHERE hash = $1`, [sha256Hex(base)]));

describe.skipIf(!isTestDb)("a save over a merged view whose anchors cannot be placed on the shown text never drops them", () => {
  it("the stored body's anchors hold every anchor (the task line both heads have): the save moves them by the line diff; the task stays", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: "- [x] milk {task}\n\nfirst paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    const task = (await on(a, () => q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [id]))).rows[0]!.t;
    await on(a, () => updateTask(a.owner, task, { status: "todo" }));
    await on(a, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                          WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [a.ws, id, sha256Hex(base)]));
    await save(b, id, base.replace("first paragraph", "first paragraph, edited on B"), base);
    await exchange(a, b);
    await exchange(b, a);
    const shownText = await loaded(b, id);
    expect((await projection(b)).map((r) => r.kind)).toEqual(["merged"]);
    await loseBase(b, base);
    expect(await on(b, async () => anchorsForSaveOver(b.ws, id, shownText)), "the heads held no longer give the shown text back: the stored body's anchors").toEqual({ fromStored: true });
    await save(b, id, shownText.replace("edited on B", "edited on B again"), shownText);
    const after = await on(b, async () => ({
      text: (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m,
      anchors: (await q<{ status: string }>(`SELECT status FROM block_anchors WHERE note_id = $1`, [id])).rows,
      rows: (await q<{ visible: boolean; linked: boolean }>(`SELECT hidden_at IS NULL AS visible, task_id IS NOT NULL AS linked FROM block_nodes WHERE note_id = $1`, [id])).rows,
      taskLive: (await q<{ live: boolean }>(`SELECT deleted_at IS NULL AS live FROM content_nodes WHERE id = $1`, [task])).rows[0]!.live,
    }));
    expect(after).toEqual({ text: "- [ ] milk {task}\n\nfirst paragraph, edited on B again\n", anchors: [{ status: "valid" }], rows: [{ visible: true, linked: true }], taskLive: true });
    expect(await bodyHeads(b, id)).toBe(0);
  }, 600_000);

  it("an anchor only the losing head holds (its task line): the save is refused, plainly, and nothing changes; the task is not sent to the trash", async () => {
    const { b, id, base, tasks } = await groceries();
    const shownText = await loaded(b, id);
    expect(shownText).toBe("- [ ] milk {task}\n\nfirst paragraph, edited on A\n\n- [ ] eggs {task}\n");
    await loseBase(b, base);
    const before = await stateOf(b, id, [tasks.both, tasks.onlyB]);
    const refused = await on(b, () => b.call("PATCH", `/api/nodes/${id}`, { markdown: shownText.replace("edited on A", "edited on A, then B"), base_markdown: shownText })
      .then(() => "saved", (e: Error) => e.message));
    expect(refused).toMatch(/→ 409: .*"error":"shown_view_unplaceable"/);
    expect(await stateOf(b, id, [tasks.both, tasks.onlyB])).toBe(before);
    expect(JSON.parse(before).live).toEqual(expect.arrayContaining([expect.objectContaining({ live: true })]));
    expect(JSON.parse(before).live.every((r: { live: boolean }) => r.live)).toBe(true);
  }, 600_000);
});

// A known limit, pinned as it is today (issue #2370; turn this test round when that is fixed): on a merged note, a person who deletes, takes out or moves a
// task line is refused with 409 sync_unit_in_conflict before the note is saved. The task's line leaves through takeLineOut (modules/tasks/placement.ts),
// which retires the line's anchor first (retireAnchor): that writes the anchors unit, which holds two heads, and that write is not the person's save of the
// note (which would end them), so the database refuses it as a write over a conflict. Nothing changes: not the note, not its heads, not the task.
describe.skipIf(!isTestDb)("known limit (#2370): deleting a task line on a merged note", () => {
  it("is refused with 409 sync_unit_in_conflict; the note and the task stay as they were", async () => {
    const { a, id, tasks } = await groceries();
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
    const before = await stateOf(a, id, [tasks.both, tasks.onlyB]);
    for (const task of [tasks.both, tasks.onlyB]) {
      const refused = await on(a, () => a.call("DELETE", `/api/nodes/${task}`).then(() => "deleted", (e: Error) => e.message));
      expect(refused, "today: refused (when #2370 is fixed, the line goes and the task is in the trash)").toMatch(/→ 409: .*sync_unit_in_conflict/);
      expect(await stateOf(a, id, [tasks.both, tasks.onlyB])).toBe(before);
    }
  }, 600_000);

  // Turns red the day #2370 holds (measured 2026-12-04): today the delete is either refused (the anchors unit holds two heads, above) or goes through while
  // the shown text still has the line (the anchors unit holds one head). Wanted: the line leaves the text the note shows, and its task is in the trash.
  it.fails("wanted: a person's delete of a task line on a merged note takes the line out of the shown text", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const text = "- [ ] milk {task}\n\nfirst paragraph\n\nsecond paragraph\n";
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: text, space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    await save(b, id, base.replace("second paragraph", "second paragraph, by B"), base);
    await new Promise((r) => setTimeout(r, 5));
    await save(a, id, base.replace("first paragraph", "first paragraph, by A"), base);
    await exchange(b, a);
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
    const task = (await on(a, () => q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [id]))).rows[0]!.t;
    await on(a, () => a.call("DELETE", `/api/nodes/${task}`));
    expect(await loaded(a, id)).not.toContain("milk");
  }, 600_000);
});

describe.skipIf(!isTestDb)("every reader of a merged note reads the text it shows", () => {
  const made = async (p: Peer, title: string, markdown: string): Promise<string> => {
    const r = await on(p, () => p.call("POST", "/api/nodes", { title, markdown, space_id: p.space })) as { id?: string; node?: { id: string } };
    return r.id ?? r.node!.id;
  };
  const edgesOut = (p: Peer, id: string) => on(p, async () => (await q<{ t: string }>(
    `SELECT target_node_id::text AS t FROM node_edges WHERE source_node_id = $1 AND origin = 'wikilink' ORDER BY 1`, [id])).rows.map((r) => r.t));

  it("a link only the losing head has: the target made afterwards gets its backlink (the link index and relinkTarget read the shown text)", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    // A's write first (older), B's later: B's head wins, so content_nodes.markdown is B's text and the link is only in A's head
    await save(a, id, edit("First", "First, see [[Budget]]."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(a, b);
    await exchange(b, a);
    const want = "# Plan\n\nFirst, see [[Budget]].\n\nSecond paragraph.\n\nThird, by B.\n";
    expect(await loaded(a, id)).toBe(want);
    expect(await on(a, async () => (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m)).not.toContain("[[Budget]]");
    // the target is made after the merge: its backlinks are found through the link index (relinkTarget), which holds the shown text's links
    const budget = await made(a, "Budget", "numbers");
    expect(await edgesOut(a, id)).toEqual([budget]);
    // and renamed away and back: the edge follows the name, from the same text
    await on(a, () => a.call("PATCH", `/api/nodes/${budget}`, { title: "Costs" }));
    expect(await edgesOut(a, id)).toEqual([]);
    await on(a, () => a.call("PATCH", `/api/nodes/${budget}`, { title: "Budget" }));
    expect(await edgesOut(a, id)).toEqual([budget]);
  }, 600_000);

  it("a second round of writes made over the merged view merges again, the same on both (the shown text is held as their base)", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(a, b);
    await exchange(b, a);
    const m = await loaded(a, id);
    expect(await loaded(b, id)).toBe(m);
    // both people keep writing in the note they have open: each save is made over M and ends the heads on its own node
    await save(a, id, m.replace("Second paragraph.", "Second, by A again."), m);
    await save(b, id, m.replace("First, by A.", "First, by A, then B."), m);
    await exchange(a, b);
    await exchange(b, a);
    const want = "# Plan\n\nFirst, by A, then B.\n\nSecond, by A again.\n\nThird, by B.\n";
    expect(await loaded(a, id)).toBe(want);
    expect(await loaded(b, id)).toBe(want);
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
    expect(await projection(b)).toEqual(await projection(a));
  }, 600_000);

  it("a task line only the losing head has: completing the task ticks it in the shown text, and that save ends the heads", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    // B's write first (older: it loses), A's later (wins): the task line is only in B's head
    await save(b, id, edit("Second", "Second paragraph.\n\n- [ ] buy milk {task}"), BASE);
    await save(a, id, edit("First", "First, by A."), BASE);
    await exchange(b, a);
    await exchange(a, b);
    const shownText = await loaded(a, id);
    expect(shownText).toContain("- [ ] buy milk");
    expect(shownText).toContain("First, by A.");
    const task = await on(a, async () => (await q<{ t: string }>(
      `SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL AND hidden_at IS NULL`, [id])).rows.map((r) => r.t));
    expect(task).toHaveLength(1);
    await on(a, () => updateTask(a.owner, task[0]!, { status: "done" }));
    const after = await loaded(a, id);
    expect(after).toBe(shownText.replace("- [ ] buy milk", "- [x] buy milk"));
    expect(await bodyHeads(a, id)).toBe(0);
    expect(await projection(a)).toEqual([]);
  }, 600_000);

  it("an AI agent's write to a merged note is refused, as for any note whose body holds two heads: only a person's write ends them", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(b, a);
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
    const stored = await on(a, async () => (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m);
    const asAgent = () => on(a, () => withTransaction(() => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { notAPerson: true });
      await q(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, `${stored}\nAn agent's line.\n`]);
    })));
    await expect(asAgent()).rejects.toMatchObject({ status: 409, code: "sync_unit_in_conflict" });
    expect(await bodyHeads(a, id)).toBe(1);
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
  }, 600_000);

  /** The rows derived from a note's text that a reader sees: its link edges out, its visible paragraph rows, its link index. */
  const derivedRows = (p: Peer, id: string) => on(p, async () => JSON.stringify({
    edges: (await q<{ t: string }>(`SELECT target_node_id::text AS t FROM node_edges WHERE source_node_id = $1 AND origin = 'wikilink' ORDER BY 1`, [id])).rows,
    blocks: (await q(`SELECT id::text, block_ref, kind, label, text_cache, parent_block_id::text AS parent, task_id::text AS task FROM block_nodes
                       WHERE note_id = $1 AND hidden_at IS NULL ORDER BY id`, [id])).rows,
    index: (await q(`SELECT link_lc, link_slug FROM note_link_index WHERE note_id = $1`, [id])).rows,
  }));
  /** The same rows worked out again, whole, from the text the note shows (shownBlocksOf: as if that text were its only head), in a transaction rolled back. */
  const rederived = async (p: Peer, id: string): Promise<string> => {
    let out = "";
    await on(p, () => withTransaction(async () => {
      const view = (await shownBlocksOf(p.ws, id))!;
      await deriveFromBody(p.ws, id, view.markdown, undefined, view.anchors);
      out = await derivedRows(p, id);
      throw new Error("roll back");
    })).catch((e: unknown) => { if (!(e instanceof Error) || e.message !== "roll back") throw e; });
    return out;
  };
  const latestEvent = (p: Peer, id: string) => on(p, async () => (await q<{ id: string }>(
    `SELECT id::text FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`, [p.ws, id])).rows[0]!.id);

  it("9: every write that leaves the body alone keeps the derived rows what the shown text gives (title, space, trash, undo, a link target renamed)", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    const costs = await made(a, "Costs", "numbers");
    await exchange(a, b);
    // A's write first (older, it loses): the links and the task line are only in A's head; B's head wins, so the stored body has none of them.
    // [[Costs]] has its target from the start, so every step below has an edge to lose (a step that read the stored body would leave none);
    // [[Budget]] has none until the last step renames Costs into it.
    await save(a, id, edit("First", "First, see [[Budget]] and [[Costs]].\n\n- [ ] buy milk {task}"), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(a, b);
    await exchange(b, a);
    const shown = await loaded(a, id);
    expect(shown).toContain("[[Budget]]");
    expect(shown).toContain("- [ ] buy milk");
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
    expect(await edgesOut(a, id)).toEqual([costs]);
    const visibleTasks = () => on(a, async () => (await q(`SELECT 1 FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL AND hidden_at IS NULL`, [id])).rows.length);
    const check = async (step: string) => {
      expect(await derivedRows(a, id), step).toBe(await rederived(a, id));
      expect(await loaded(a, id), step).toBe(shown);
      expect(await bodyHeads(a, id), step).toBe(1);
      expect(await visibleTasks(), step).toBe(1);
      expect(await edgesOut(a, id), step).toEqual([costs]);
    };
    await check("merged");

    // its own title, alone: the body unit is not written, so its rows stay those of the shown text (and the save answers with the shown text)
    const renamed = await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { title: "Plan, renamed" })) as { markdown?: string; node?: { markdown: string } };
    expect((renamed.node ?? renamed).markdown).toBe(shown);
    await check("title changed");

    // moved to another space and back
    const spaceB = await on(a, async () => (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND name LIKE 'World B%'`, [a.ws])).rows[0]!.id);
    const epoch = () => on(a, async () => (await q<{ e: string }>(`SELECT membership_epoch::text AS e FROM workspaces WHERE id = $1`, [a.ws])).rows[0]!.e);
    await on(a, async () => a.call("POST", "/api/spaces/move", { node_id: id, to_space_id: spaceB, membership_epoch: await epoch() }));
    await on(a, async () => a.call("POST", "/api/spaces/move", { node_id: id, to_space_id: a.space, membership_epoch: await epoch() }));
    await check("moved and back");

    // the trash and back
    await on(a, () => a.call("DELETE", `/api/nodes/${id}`));
    await on(a, () => a.call("POST", `/api/nodes/${id}/undelete`));
    await check("trashed and restored");

    // the title change undone
    expect(await on(a, async () => restoreEvent(await latestEvent(a, id), { actor: a.owner, workspaceId: a.ws }))).toMatchObject({ restored: true });
    expect(await on(a, async () => (await q<{ t: string }>(`SELECT title AS t FROM content_nodes WHERE id = $1`, [id])).rows[0]!.t)).toBe("Plan");
    await check("title change undone");

    // another note renamed into the link's target: the edge only the losing head has comes
    await on(a, () => a.call("PATCH", `/api/nodes/${costs}`, { title: "Budget" }));
    expect(await on(a, async () => (await q<{ t: string }>(
      `SELECT target_node_id::text AS t FROM node_edges WHERE source_node_id = $1 AND origin = 'wikilink'`, [id])).rows.map((r) => r.t))).toEqual([costs]);
    await check("a link target renamed in");
  }, 600_000);

  // A known limit, pinned (it.fails turns red the day it holds): a person who takes out, on the merged view, exactly what the other head added saves the winning
  // head's own text. The stored body does not change, so no body stamp is written and the heads stay: the note shows the merge again, the paragraph they took
  // out comes back. Fixing it needs the save to end the heads when it writes the value already stored (spine/stamps.ts), not done here.
  it.fails("a save whose text is exactly the winning head's ends the heads (it does not yet)", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(a, b);
    await exchange(b, a);
    const m = await loaded(a, id);
    const winner = edit("Third", "Third, by B.");
    await save(a, id, winner, m);
    expect(await loaded(a, id)).toBe(winner);
    expect(await bodyHeads(a, id)).toBe(0);
  }, 600_000);
});
