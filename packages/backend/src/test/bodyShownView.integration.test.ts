// What a note shows when two devices changed it apart, on real databases (helpers/distSim/realNode.ts: PGlite, or new databases on a `_test` server): the
// heads merged as a VIEW (services/shownBody.ts, migration 255; decision docs/decisions/sync-merge-is-join.md point 4), never written back as a write.
//   1. two nodes, different paragraphs: after the exchange both show the same merged text (the editor's read, search, links), and the exchange wrote nothing:
//      the stamps, the heads and each node's sequence number are as they were before the projection was worked out;
//   2. the same paragraph on both: a conflict, the same text on both by the rule;
//   3. a person's next save of the shown text: a version whose words it holds ends, one whose words it does not stays until they choose (migration 325);
//   4. the view is pure: worked out twice it writes the same rows and no unit; dropped and worked out again for the whole workspace, the same rows byte for byte;
//   5. the sending side never reads it: a change bundle and a snapshot read the same pages whatever the projection holds; a node that joined by snapshot
//      before the heads diverged works it out the same (it keeps the text a bundle replaced); so does one that joins after: the snapshot's history part
//      carries the texts the live heads name as their base (spine/historyLayer.ts THE BASES), a merged view named by no version included;
//   6. three nodes, three heads, relayed: the same text on all three;
//   7. every reader reads the shown text: a link only the losing head has keeps its edge when its target is made afterwards (the link index and relinkTarget
//      read the shown text); a task line only the losing head has is ticked when its task is completed; a second round of writes made over the merged view
//      merges again (the shown text is kept as a blob, so it is found as their base); an AI agent's write to a merged note is refused (only a person's write
//      ends heads: migration 206), the merged view is no exception;
//   8. a save whose text is exactly the winning head's ends the heads too (the stored body does not change, so the save writes the body unit again; the
//      anchors unit likewise when the anchors moved onto that text are the ones stored, or the note is listed as two versions of one text);
//   9. the behavioural net: on a merged note, a change of its title, a move to another space, the trash and back, an undo of the title change and another
//      note renamed into its link target each leave the derived rows (its link edges, its visible paragraph rows, its link index) exactly what deriving them
//      from the shown text gives (a string guard cannot see a `RETURNING *` that hands a write path the stored body: this does).
// The base each write was made from travels on its body stamp's `meta.base`. The product's writes do not record it yet (the batch that does is not merged):
// `save` writes it on the writer's node right after the write, as that batch's trigger does.
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { migrate, q } from "../db.js";
import { abandonJoin, applyJoinPage, databaseJoinReadiness, finishJoin, startJoin } from "../services/stampedJoin.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { exchange, manyPeers, peerStateOf, resendAll, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { anchorsForSaveOver, refreshShownBodies, shownBlocksOf } from "../services/shownBody.js";
import { deleteUnreferencedBlobs } from "../services/purgedContent.js";
import { collectOrphanBlobs } from "../services/maintenance/prune.js";
import { searchNodes } from "../services/nodeSearch.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { readHave } from "../spine/stampedBundle.js";
import { receiveChangeBundle } from "../spine/stampedImport.js";
import { readStampedPages } from "../services/stampedSnapshot.js";
import { sha256Hex } from "../utils.js";
import { withTransaction } from "../db.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { stampTransaction } from "../spine/stamps.js";
import { updateTask } from "../modules/tasks/update.js";
import { unplaceTask } from "../modules/tasks/placement.js";
import { deleteTaskLine } from "../modules/tasks/deletion.js";
import { updateNode } from "../services/nodeUpdate.js";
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
  // #3072. "Done" is preceded by working out what a note with two versions shows, which stores that text in `blobs`. A blob hangs on no workspace, so removing
  // the half-filled one has to take it too, or the database is never taken for empty again (join_not_empty, rows_of_blobs).
  it.each([
    ["a restart", (node: RealNode, _ws: string) => onNode(node, () => migrate({ seedNativeActor: true }))],
    ["a cancel", (node: RealNode, ws: string) => onNode(node, () => abandonJoin(ws))],
  ])("10: a join given up by %s just before done leaves a database that can join, the stored merged text gone with it", async (_how, giveUp) => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(b, a);
    const cap = await capture(a.node, a);
    const d = await openNode("d");
    open.push(d);
    await onNode(d, () => startJoin({ workspaceId: a.ws, sourceNode: cap.summary.source, cutSeq: cap.summary.cut, personActorId: a.owner.id, former: cap.summary.former, brought: cap.summary.brought }));
    for (const page of cap.pages) await onNode(d, () => applyJoinPage(page));
    // one page more than arrived: everything before the "done" transaction has committed, "done" has not (a process that dies there leaves the same)
    await expect(onNode(d, () => finishJoin({ workspaceId: a.ws, pages: cap.pages.length + 1, digest: cap.summary.digest, localLogin: null }))).rejects.toThrow(/did not arrive/);
    const blobs = () => onNode(d, async () => (await q(`SELECT 1 FROM blobs`)).rows.length);
    expect(await blobs(), "the text the note shows was stored").toBeGreaterThan(0);
    await giveUp(d, a.ws);
    expect(await onNode(d, () => databaseJoinReadiness())).toMatchObject({ ready: true });
    expect(await blobs()).toBe(0);
    await fillFrom(d, a, cap);
    expect((await projection({ ...a, name: "D", node: d })).map((r) => r.markdown)).toEqual((await projection(a)).map((r) => r.markdown));
  }, 90_000);

  // #3506. A note deleted for good keeps what its deleter had not seen, so it can have two versions of its body and no row of its own.
  it("a device joins from one that deleted a note for good while two others had each changed it: the versions are kept, nothing is shown for them", async () => {
    const [a, b, c, e] = (await manyPeers(open, 4)) as [Peer, Peer, Peer, Peer];
    const id = String((await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id: string }).id);
    for (const p of [b, c, e]) await exchange(a, p);
    for (const [p, para] of [[b, "First"], [c, "Second"], [e, "Third"]] as const) await save(p, id, edit(para, `${para}, offline.`), BASE);
    await on(a, async () => {
      await a.call("DELETE", `/api/nodes/${id}`);
      const plan = await a.call("GET", `/api/nodes/${id}/purge-preview`) as { ids: string[] };
      await a.call("POST", `/api/nodes/${id}/purge`, { expected_ids: plan.ids });
    });
    for (const p of [b, c, e]) await exchange(p, a);
    const held = await bodyHeads(a, id);
    expect(held, "two versions of a note that is gone").toBeGreaterThan(1);

    const d = await openNode("d");
    open.push(d);
    await fillFrom(d, a, await capture(a.node, a));
    const dPeer: Peer = { ...a, name: "D", node: d };
    expect(await bodyHeads(dPeer, id), "D holds them too").toBe(held);
    expect(await projection(dPeer)).toEqual([]);
    // named by id, as a change bundle's receiver names notes: the same answer
    expect(await on(a, () => withTransaction(() => refreshShownBodies(a.ws, [id])))).toEqual(new Map());
    expect(await projection(a)).toEqual([]);
  }, 600_000);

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
    const bundle = () => on(a, async () => JSON.stringify(await readChangeBundle(a.owner, a.ws, {}, { realign: [], to: null, before: null })));
    const snapshot = () => on(a, async () => {
      const pages: unknown[] = [];
      const summary = await readStampedPages(a.owner, a.ws, { since: null, layer: "rows", before: null }, async (page) => { pages.push(page); });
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

  // A node that joins by snapshot AFTER the heads diverged never held the text they were made from: the snapshot's history part carries it (every text a live
  // body head names as its base, spine/historyLayer.ts THE BASES), and what the note shows is worked out again once it is in (services/stampedJoin.ts
  // applyJoinPage). Twice: over BASE (a version's content too), then a second round over the merged view M, which no version names (M is held as a blob only).
  it("a node that joins by snapshot after the heads diverged shows the same merged text (the snapshot carries their base)", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(b, a);
    const d = await openNode("d");
    open.push(d);
    await fillFrom(d, a, await capture(a.node, a));
    const dPeer: Peer = { ...a, name: "D", node: d };
    expect(await loaded(dPeer, id)).toBe(await loaded(a, id));
    expect((await projection(dPeer)).map((r) => [r.kind, r.markdown])).toEqual((await projection(a)).map((r) => [r.kind, r.markdown]));

    // the second round: both write over the merged view M, and a node E joins after: its base M is a text no version names
    await exchange(a, b);
    const m = await loaded(a, id);
    expect(await loaded(b, id)).toBe(m);
    await save(a, id, m.replace("Second paragraph.", "Second, by A again: [[Budget]]."), m);
    await save(b, id, m.replace("First, by A.", "First, by A, then B."), m);
    await exchange(b, a);
    const want = "# Plan\n\nFirst, by A, then B.\n\nSecond, by A again: [[Budget]].\n\nThird, by B.\n";
    expect(await loaded(a, id)).toBe(want);
    expect(await on(a, async () => (await q(`SELECT 1 FROM note_versions WHERE note_id = $1 AND content_hash = $2`, [id, sha256Hex(m)])).rows.length)).toBe(0);
    const e = await openNode("e");
    open.push(e);
    const cap = await capture(a.node, a);
    const bases = cap.history!.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "blob" && i.base ? [i.hash] : [])));
    expect(bases).toContain(sha256Hex(m));
    await fillFrom(e, a, cap);
    expect(await loaded({ ...a, name: "E", node: e }, id)).toBe(want);
    // relayed: G joins from E. E never worked M out and no version of E names it; E holds M only as a base it received for this note (the tie
    // spine/stampedImport.ts tieReceivedBases records), so E sends it on, and G shows the same merged text
    const ePeer: Peer = { ...a, name: "E", node: e };
    const g = await openNode("g");
    open.push(g);
    const fromE = await capture(e, a);
    await fillFrom(g, a, fromE);
    expect(await loaded({ ...a, name: "G", node: g }, id)).toBe(want);
    expect(fromE.history!.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "blob" && i.base ? [i.hash] : [])))).toContain(sha256Hex(m));
    expect(await on(ePeer, async () => (await q(`SELECT 1 FROM note_base_links WHERE note_id = $1 AND hash = $2`, [id, sha256Hex(m)])).rows.length)).toBe(1);
    // the digest counts the bases: the same file with M's item taken out of its page does not complete (and E's twin F shows the newer head unmerged)
    const f = await openNode("f");
    open.push(f);
    const without = { ...cap, history: { ...cap.history!, pages: cap.history!.pages.map((p) => ({ ...p, items: p.items.filter((i) => !(i.kind === "blob" && i.hash === sha256Hex(m))) })) } };
    await expect(fillFrom(f, a, without)).rejects.toMatchObject({ code: "join_history_digest_mismatch" });
    const fPeer: Peer = { ...a, name: "F", node: f };
    expect(await loaded(fPeer, id)).not.toBe(want);

    // F already holds the heads. The first full bundle supplies the missing base, so it repairs the view and its index.
    // Leave the very next full delivery to the shared ending, which compares every derived row as well.
    const index = () => on(fPeer, async () => (await q(`SELECT stale, link_lc FROM note_link_index WHERE note_id = $1`, [id])).rows);
    const hasBase = () => on(fPeer, async () => (await q(`SELECT 1 FROM blobs WHERE hash = $1`, [sha256Hex(m)])).rows.length === 1);
    expect(await hasBase()).toBe(false);
    expect(await projection(fPeer)).toMatchObject([{ node_id: id, kind: "needs-decision" }]);
    expect(await index()).toEqual([{ stale: true, link_lc: [] }]);
    const before = await units(fPeer);
    expect(await resendAll(a, fPeer)).toMatchObject({ stored: 0, events: [] });
    expect(await hasBase()).toBe(true);
    expect(await projection(fPeer)).toMatchObject([{ node_id: id, kind: "merged", markdown: want }]);
    expect(await loaded(fPeer, id)).toBe(want);
    expect(await index()).toEqual([{ stale: false, link_lc: ["budget"] }]);
    expect(await units(fPeer)).toBe(before);
  }, 600_000);

  // The same by change bundle: a node that takes the note for the first time after its heads diverged over a merged view M (a base no version names) is sent M
  // with the heads (spine/stampedBundle.ts, the bases of the body heads it sends: spine/historyLayer.ts THE BASES), before the rows are worked out.
  it.each(["in one piece", "in segments"] as const)("a node that takes the note by bundle (%s) only after its heads diverged over a merged view shows the same merged text (the bundle carries the base)", async (how) => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(a, b);
    await exchange(b, a);
    const m = await loaded(a, id);
    await save(a, id, m.replace("Second paragraph.", "Second, by A again."), m);
    await save(b, id, m.replace("First, by A.", "First, by A, then B."), m);
    await exchange(b, a);
    const want = "# Plan\n\nFirst, by A, then B.\n\nSecond, by A again.\n\nThird, by B.\n";
    expect(await loaded(a, id)).toBe(want);
    // C never held the note: it comes with its two heads, both written over M
    expect(await on(c, async () => (await q(`SELECT 1 FROM blobs WHERE hash = $1`, [sha256Hex(m)])).rows.length)).toBe(0);
    if (how === "in one piece") await exchange(a, c);
    else {
      // through the inbox (spine/stampedImport.ts receiveChangeBundle), a few rows a segment: the base is stored when the bundle is planned, before any segment
      const have = await on(c, () => readHave(c.ws));
      const pages = JSON.parse(JSON.stringify(await on(a, () => readChangeBundle(a.owner, a.ws, have, { pageBytes: 2_000, realign: [], to: null, before: null })))) as Awaited<ReturnType<typeof readChangeBundle>>;
      await on(c, () => receiveChangeBundle(c.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 } }));
    }
    expect(await loaded(c, id)).toBe(want);
    expect((await projection(c)).map((r) => [r.kind, r.markdown])).toEqual((await projection(a)).map((r) => [r.kind, r.markdown]));
  }, 600_000);

  it("a lone head keeps its merged base through cleanup and a relay, until a later save replaces it", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(b, a);
    const merged = await loaded(a, id);
    const hash = sha256Hex(merged);
    // A permanent delete of another note with identical text also tries to reclaim this blob.
    const purgeShared = () => on(a, () => withEventTransaction(a.ws, () => deleteUnreferencedBlobs([hash])));
    expect(await purgeShared()).toEqual([]);
    const patch = (p: Peer, base: string, markdown: string) => on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown, base_markdown: base }));
    const fresh = merged.replace("Second paragraph.", "Second, by A.");
    await patch(a, merged, fresh);
    expect(await bodyHeads(a, id)).toBe(0);
    expect(await on(a, async () => (await q<{ base: string }>(
      `SELECT meta->>'base' AS base FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [a.ws, id])).rows[0]?.base)).toBe(hash);
    const sweep = (p: Peer) => on(p, async () => {
      await q("UPDATE blobs SET created_at = now() - interval '1 year' WHERE hash = $1", [hash]);
      await collectOrphanBlobs();
      return (await q("SELECT 1 FROM blobs WHERE hash = $1", [hash])).rows.length;
    });
    expect(await purgeShared()).toEqual([]);
    expect(await sweep(a)).toBe(1);
    await exchange(a, c);
    expect(await sweep(c)).toBe(1);
    const cap = await capture(c.node, c);
    expect(cap.history!.pages.flatMap(page => page.items).filter(item => item.kind === "blob" && item.base && item.hash === hash)).toHaveLength(1);
    await patch(c, fresh, fresh + "Later.\n");
    expect(await sweep(c)).toBe(0);
  }, 180_000);

  // A head's `meta.base` is the word of the device that wrote it, and blobs is one table for the whole server. A device that knows the hash of a text it
  // cannot read names it as the base of its head: the hub merges over it (that shows nothing of it: shownBody.ts baseTextOf), and sends it on only when the
  // hub ties the text to the note (spine/historyLayer.ts TIED TO ITS NOTE). So neither a text only another workspace holds nor another note's text goes as this note's
  // base, in a snapshot or in a change bundle.
  it("a head whose base names an unrelated text (another workspace's, another note's) does not get that text sent, by snapshot or by bundle", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers as [Peer, Peer, Peer];
    const elsewhere = "# Salary review\n\nOnly another workspace holds this text.\n";
    await on(a, () => q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING`, [sha256Hex(elsewhere), elsewhere, Buffer.byteLength(elsewhere)]));
    const other = "# Other\n\nAnother note's own text.\n";
    const otherId = ((await on(a, () => a.call("POST", "/api/nodes", { title: "Other", markdown: other, space_id: a.space }))) as { id?: string; node?: { id: string } });
    const second = ((await on(a, () => a.call("POST", "/api/nodes", { title: "Plan 2", markdown: BASE, space_id: a.space }))) as { id?: string; node?: { id: string } });
    const id2 = second.id ?? second.node!.id;
    expect(otherId.id ?? otherId.node?.id).toBeTruthy();
    await exchange(a, b);
    // both write, then B's device names the unrelated text as the base of its head (on the stamp, as the writer records it)
    const naming = async (p: Peer, note: string, text: string, named: string) => {
      await save(p, note, text, BASE);
      await on(p, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                            WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, note, sha256Hex(named)]));
    };
    // B first, so on the hub B's are the heads that wait beside A's newer ones (sync_stamp_heads, where a snapshot finds the bases)
    await naming(b, id, edit("Third", "Third, by B."), elsewhere);
    await naming(b, id2, edit("Third", "Third, by B."), other);
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(a, id2, edit("First", "First, by A."), BASE);
    await exchange(b, a);
    // the hub took both heads and their word: a live head of each note names the unrelated text, and it holds both texts
    const named = await on(a, async () => (await q<{ base: string }>(
      `SELECT DISTINCT meta->>'base' AS base FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = 'body' AND row_key = ANY($2::text[])`,
      [a.ws, [id, id2]])).rows.map((r) => r.base));
    expect(named).toEqual(expect.arrayContaining([sha256Hex(elsewhere), sha256Hex(other)]));
    const cap = await capture(a.node, a);
    const sent = JSON.stringify(cap);
    expect(sent.includes("Only another workspace holds this text."), "the other workspace's text is in the file").toBe(false);
    const bases = cap.history!.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "blob" && i.base ? [i.hash] : [])));
    expect(bases).not.toContain(sha256Hex(elsewhere));
    expect(bases).not.toContain(sha256Hex(other));
    // and the file is whole: a node that joins from it completes, and shows what the hub shows
    const e = await openNode("e");
    open.push(e);
    await fillFrom(e, a, cap);
    expect(await loaded({ ...a, name: "E", node: e }, id)).toBe(await loaded(a, id));
    // by change bundle (spine/historyLayer.ts bodyBasesOf): C, which took both notes before, is sent the new heads, neither text as a base; and takes it
    const have = await on(c, () => readHave(c.ws));
    const pages = JSON.parse(JSON.stringify(await on(a, () => readChangeBundle(a.owner, a.ws, have, { realign: [], to: null, before: null })))) as Awaited<ReturnType<typeof readChangeBundle>>;
    expect(JSON.stringify(pages).includes("Only another workspace holds this text."), "the other workspace's text is in the bundle").toBe(false);
    const bundleBases = pages.flatMap((p) => p.history.flatMap((i) => (i.kind === "blob" && i.base ? [i.hash] : [])));
    expect(bundleBases).not.toContain(sha256Hex(elsewhere));
    expect(bundleBases).not.toContain(sha256Hex(other));
    await on(c, () => receiveChangeBundle(c.ws, pages));
    expect(await bodyHeads(c, id)).toBeGreaterThan(0);
  }, 600_000);

  it("2, 3: the same paragraph: a conflict shown by the rule on both; a person's next save keeps the version it did not hold, and their choice leaves one head, there too", async () => {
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

    // 3. the person edits the paragraph on A: the save is made from the shown text. A's own words for it were not in that text, so that version stays (325)
    const settled = onA.replace("Second, by B.", "Second, by A and B.");
    await save(a, id, settled, onA);
    expect(await loaded(a, id)).toBe(settled);
    expect(await bodyHeads(a, id)).toBe(1);
    await exchange(a, b);
    expect(await loaded(b, id)).toBe(settled);
    expect(await bodyHeads(b, id)).toBe(1);
    expect(await units(b)).toBe(await units(a));
    // their choice ends every head, here and there
    await on(a, () => a.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {}));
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

  it("a permanent delete of a note that holds two body heads erases its own saved texts: its heads and the text it showed keep none of them", async () => {
    const { peers, id } = await world();
    const [a, b] = peers as [Peer, Peer, Peer];
    await save(a, id, edit("First", "First, by A."), BASE);
    await save(b, id, edit("Third", "Third, by B."), BASE);
    await exchange(a, b);
    await exchange(b, a);
    expect(await bodyHeads(a, id)).toBeGreaterThan(0);
    expect((await projection(a)).map((r) => r.node_id)).toContain(id);
    // what the note saved on A, by hash: its own texts, and A's copy of B's head and of the shown text named as a base
    const saved = await on(a, async () => (await q<{ hash: string }>(
      `SELECT DISTINCT payload->>'body_hash' AS hash FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND payload ? 'body_hash'`, [a.ws, id])).rows.map((r) => r.hash));
    expect(saved.length).toBeGreaterThan(0);
    await on(a, () => a.call("DELETE", `/api/nodes/${id}`));
    await on(a, () => a.call("POST", `/api/nodes/${id}/purge`, { expected_ids: [id] }));
    expect(await bodyHeads(a, id)).toBe(0);
    expect((await projection(a)).map((r) => r.node_id)).not.toContain(id);
    const left = await on(a, async () => (await q<{ hash: string }>(`SELECT hash FROM blobs WHERE hash = ANY($1::text[])`, [saved])).rows.map((r) => r.hash));
    expect(left).toEqual([]);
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
const latestEvent = (p: Peer, id: string) => on(p, async () => (await q<{ id: string }>(
  `SELECT id::text FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`, [p.ws, id])).rows[0]!.id);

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

// A person who deletes, takes out or moves a task line on a merged note (issue #2370): the line leaves through takeLineOut (modules/tasks/placement.ts),
// which is ONE person's save made over the text the note shows. The link is cut and the line's anchor retired inside that save (updateNode `retireAnchors`),
// under its stamp, so the save ends the heads of the body and of the anchors unit at once. Before, the anchor was retired by a write of its own ahead of
// the save: with two heads on the anchors unit that write was refused (409 sync_unit_in_conflict). With one, the delete went through while the shown text
// kept the line when what was left was exactly the stored body (no stamp: the heads stayed); the save now ends the heads then too (endHeadsOverStoredValue).
// Negative controls: retire the anchor before the save again → the two-heads cases turn red (409); drop endHeadsOverStoredValue → the stored-body cases do.
/** The anchors unit's other heads for note `id` on `p` (0: one head). */
const anchorHeads = (p: Peer, id: string) => on(p, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_anchor_places' AND row_key = $2`, [p.ws, id])).rows[0]!.n));
const taskRow = (p: Peer, task: string) => on(p, async () => (await q<{ live: boolean; parent: string | null; space: string | null; linked: boolean }>(
  `SELECT t.deleted_at IS NULL AS live, t.parent_id::text AS parent, t.space_id::text AS space,
          EXISTS (SELECT 1 FROM block_nodes b WHERE b.task_id = t.id) AS linked
     FROM content_nodes t WHERE t.id = $1`, [task])).rows[0]!);
/** Exchanged both ways: both nodes show the same text, with one head of the body and of the anchors unit, and hold the same stamps and heads. */
async function settledOnBoth(a: Peer, b: Peer, id: string): Promise<string> {
  await exchange(a, b);
  await exchange(b, a);
  const shown = await loaded(a, id);
  expect(await loaded(b, id), "the same text on both").toBe(shown);
  for (const p of [a, b]) {
    expect(await bodyHeads(p, id), `${p.name}: one head of the body`).toBe(0);
    expect(await anchorHeads(p, id), `${p.name}: one head of the anchors`).toBe(0);
    expect(await projection(p), `${p.name}: no merged view left`).toEqual([]);
  }
  expect(await units(b)).toBe(await units(a));
  return shown;
}
/** "Groceries" with a task line both heads hold (milk), changed on two nodes: B adds a task line and a paragraph under the first paragraph (older: its head
 *  loses, so the stored body has neither), A changes the first paragraph (newer: it wins). Both shown merged, and the anchors unit holds two heads (both
 *  nodes moved the milk line's anchor onto their own text). */
async function groceriesTwoAnchorHeads(): Promise<{ a: Peer; b: Peer; id: string; shown: string; tasks: { milk: string; eggs: string } }> {
  const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: "- [ ] milk {task}\n\nfirst paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(a, b);
  const base = await loaded(a, id);
  await save(b, id, base.replace("first paragraph\n", "first paragraph\n\n- [ ] eggs {task}\n\nsecond paragraph, by B\n"), base);
  await new Promise((r) => setTimeout(r, 5));
  await save(a, id, base.replace("first paragraph", "first paragraph, edited on A"), base);
  await exchange(b, a);
  await exchange(a, b);
  const shown = await loaded(a, id);
  expect(shown).toBe("- [ ] milk {task}\n\nfirst paragraph, edited on A\n\n- [ ] eggs {task}\n\nsecond paragraph, by B\n");
  expect(await loaded(b, id)).toBe(shown);
  for (const p of [a, b]) {
    expect((await projection(p)).map((r) => r.kind), p.name).toEqual(["merged"]);
    expect(await bodyHeads(p, id), `${p.name}: the body holds two heads`).toBe(1);
    expect(await anchorHeads(p, id), `${p.name}: the anchors unit holds two heads`).toBe(1);
  }
  const taskOf = (word: string) => on(a, async () => (await q<{ t: string }>(
    `SELECT b.task_id::text AS t FROM block_nodes b JOIN content_nodes t ON t.id = b.task_id WHERE b.note_id = $1 AND t.title LIKE $2`, [id, `%${word}%`])).rows[0]!.t);
  return { a, b, id, shown, tasks: { milk: await taskOf("milk"), eggs: await taskOf("eggs") } };
}

describe.skipIf(!isTestDb)("a person's delete, take-out or move of a task line on a merged note is one save over the shown text (#2370)", () => {
  it("the anchors unit holds two heads: delete takes the line out of the shown text, the rest stays (the other head's lines too); the heads end, the same on both", async () => {
    const { a, b, id, shown, tasks } = await groceriesTwoAnchorHeads();
    await on(a, () => a.call("DELETE", `/api/nodes/${tasks.milk}`));
    const want = shown.replace("- [ ] milk {task}\n\n", "");
    expect(await loaded(a, id)).toBe(want);
    expect(await taskRow(a, tasks.milk)).toMatchObject({ live: false });
    expect(await taskRow(a, tasks.eggs), "the line only the losing head had keeps its task").toMatchObject({ live: true, linked: true });
    expect(await settledOnBoth(a, b, id)).toBe(want);
    expect(await taskRow(b, tasks.milk)).toMatchObject({ live: false });
    expect(await taskRow(b, tasks.eggs)).toMatchObject({ live: true, linked: true });
  }, 600_000);

  it("the anchors unit holds two heads: taking out the line only the losing head has leaves the task standalone; the rest stays; the same on both", async () => {
    const { a, b, id, shown, tasks } = await groceriesTwoAnchorHeads();
    await on(a, () => unplaceTask(a.owner, tasks.eggs));
    const want = shown.replace("- [ ] eggs {task}\n\n", "");
    expect(await loaded(a, id)).toBe(want);
    expect(await taskRow(a, tasks.eggs)).toMatchObject({ live: true, parent: null, linked: false });
    expect(await taskRow(a, tasks.milk)).toMatchObject({ live: true, linked: true });
    expect(await settledOnBoth(a, b, id)).toBe(want);
    expect(await taskRow(b, tasks.eggs)).toMatchObject({ live: true, parent: null, linked: false });
  }, 600_000);

  it("the anchors unit holds two heads: moving the task to another space takes its line out; the rest stays; the same on both", async () => {
    const { a, b, id, shown, tasks } = await groceriesTwoAnchorHeads();
    const other = await on(a, async () => (await q<{ id: string }>(
      `SELECT s.id::text FROM spaces s JOIN space_members m ON m.space_id = s.id WHERE s.workspace_id = $1 AND s.id <> $2 AND m.actor_id = $3 AND m.permission = 'edit' AND s.name LIKE 'World B%'`,
      [a.ws, a.space, a.owner.id])).rows[0]!.id);
    const preview = await on(a, () => a.call("GET", `/api/spaces/move-preview?node=${tasks.eggs}&to=${other}`)) as { membership_epoch: string };
    await on(a, () => a.call("POST", "/api/spaces/move", { node_id: tasks.eggs, to_space_id: other, membership_epoch: preview.membership_epoch }));
    const want = shown.replace("- [ ] eggs {task}\n\n", "");
    expect(await loaded(a, id)).toBe(want);
    expect(await taskRow(a, tasks.eggs)).toMatchObject({ live: true, space: other, linked: false });
    expect(await settledOnBoth(a, b, id)).toBe(want);
    expect(await taskRow(b, tasks.eggs)).toMatchObject({ live: true, space: other, linked: false });
  }, 600_000);

  // what is left once the line goes is exactly the stored body (A's head): a save of a value already stored writes no stamp, so the save writes the body unit
  // again by its stamp (spine/noteConflicts.ts endHeadsOverStoredValue); before, the delete went through and the merge showed the line again (red on main 9e5ea1c80)
  it("the anchors unit holds one head (only B's new line has an anchor): the delete takes the line out of the shown text too; the same on both", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: "first paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    await save(b, id, base.replace("first paragraph\n", "first paragraph\n\n- [ ] eggs {task}\n"), base);
    await new Promise((r) => setTimeout(r, 5));
    await save(a, id, base.replace("first paragraph", "first paragraph, by A"), base);
    await exchange(b, a);
    await exchange(a, b);
    const shown = await loaded(a, id);
    expect(shown).toBe("first paragraph, by A\n\n- [ ] eggs {task}\n");
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
    expect(await bodyHeads(a, id)).toBe(1);
    expect(await anchorHeads(a, id), "the anchors unit holds one head").toBe(0);
    const eggs = (await on(a, () => q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [id]))).rows[0]!.t;
    await on(a, () => a.call("DELETE", `/api/nodes/${eggs}`));
    const want = "first paragraph, by A\n";
    expect(await loaded(a, id)).toBe(want);
    expect(await taskRow(a, eggs)).toMatchObject({ live: false });
    expect(await settledOnBoth(a, b, id)).toBe(want);
    expect(await taskRow(b, eggs)).toMatchObject({ live: false });
  }, 600_000);

  it("the anchors unit holds two heads and what is left is exactly the stored body: the line goes, both units end their heads; the same on both", async () => {
    const { a, b, id, tasks } = await groceries();
    expect(await anchorHeads(a, id), "the anchors unit holds two heads").toBe(1);
    await on(a, () => a.call("DELETE", `/api/nodes/${tasks.onlyB}`));
    const want = "- [ ] milk {task}\n\nfirst paragraph, edited on A\n";
    expect(await on(a, async () => (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m), "the stored body").toBe(want);
    expect(await loaded(a, id)).toBe(want);
    expect(await taskRow(a, tasks.onlyB)).toMatchObject({ live: false });
    expect(await taskRow(a, tasks.both)).toMatchObject({ live: true, linked: true });
    expect(await settledOnBoth(a, b, id)).toBe(want);
    expect(await taskRow(b, tasks.onlyB)).toMatchObject({ live: false });
    expect(await taskRow(b, tasks.both)).toMatchObject({ live: true, linked: true });
  }, 600_000);

  // an ordinary editor save (no task line leaves, so nothing retires an anchor) whose text is exactly the stored body: the anchors moved onto that text are
  // the value already stored, so moving them writes no stamp; the save writes the anchors unit again too, or the note is listed as two versions of one text
  it("an editor save over the merged view of exactly the stored body ends the anchors unit's heads too: not listed as two versions; the same on both", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: "- [ ] milk {task}\n\nfirst paragraph\n\nsecond paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    await save(b, id, base.replace("second paragraph", "second paragraph, by B"), base);
    await new Promise((r) => setTimeout(r, 5));
    await save(a, id, base.replace("first paragraph", "first paragraph, by A"), base);
    await exchange(b, a);
    await exchange(a, b);
    const shown = await loaded(a, id);
    expect(shown).toBe("- [ ] milk {task}\n\nfirst paragraph, by A\n\nsecond paragraph, by B\n");
    for (const p of [a, b]) {
      expect((await projection(p)).map((r) => r.kind), p.name).toEqual(["merged"]);
      expect(await anchorHeads(p, id), `${p.name}: the anchors unit holds two heads`).toBe(1);
    }
    const stored = "- [ ] milk {task}\n\nfirst paragraph, by A\n\nsecond paragraph\n";
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: stored, base_markdown: shown }));
    expect(await anchorHeads(a, id), "the save ends the anchors unit's heads").toBe(0);
    const listed = (p: Peer) => on(p, () => p.call("GET", "/api/sync/conflicts")) as Promise<{ notes?: unknown[] }>;
    expect((await listed(a)).notes ?? [], "A: not two versions").toEqual([]);
    expect(await settledOnBoth(a, b, id)).toBe(stored);
    expect((await listed(b)).notes ?? [], "B: not two versions").toEqual([]);
    // nothing is left to choose between, so an AI's save goes through again (it was refused while the anchors unit kept its other head)
    await on(a, () => withTransaction(() => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { notAPerson: true, system: false });
      await updateNode(a.ws, id, { markdown: `${stored}\nAn agent's line.\n` }, { actor: a.owner, baseMarkdown: stored, source: "agent" });
    })));
    expect(await loaded(a, id)).toBe(`${stored}\nAn agent's line.\n`);
  }, 600_000);

  // the other side: the extra write is only for a save over a view. A plain save of the text the note already holds (no merged view) writes no stamp of any
  // unit, takes no sequence number and leaves updated_at alone
  it("a plain save of the same text (no merged view) writes no stamp and leaves updated_at alone", async () => {
    const [a] = (await threePeers(open)) as unknown as [Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: "- [ ] milk {task}\n\nfirst paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    const body = await loaded(a, id);
    const updatedAt = () => on(a, async () => (await q<{ t: string }>(`SELECT updated_at::text AS t FROM content_nodes WHERE id = $1`, [id])).rows[0]!.t);
    const before = { units: await units(a), seq: await nextSeq(a), updatedAt: await updatedAt() };
    await new Promise((r) => setTimeout(r, 5));
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: body, base_markdown: body }));
    expect({ units: await units(a), seq: await nextSeq(a), updatedAt: await updatedAt() }).toEqual(before);
  }, 600_000);

  // a save that does not send the body leaves the merged view standing, so it is no save over the view: it writes neither unit again. Were it to write the
  // anchors unit, an AI's change of the title alone would be refused (its stamp may not end heads) and the view's anchors would lose the other head's
  // An undo that sends no body places no anchors, so anchors that cannot be placed do not stop it: the stored and shown text, the heads and the
  // anchors stay. A rename's undo is a new version (of the stored text); a move's and a page design's is none.
  it.each([
    ["rename", { title: "Groceries, renamed" }, 1],
    ["move", "move", 0],
    ["page design", { presentation: { blocks: [], layouts: {} } }, 0],
  ] as const)("undoing a %s, which sends no body, succeeds and leaves the body, the anchors and the heads alone", async (_what, change, newVersions) => {
    const { b, id, base, tasks } = await groceries();
    const newParent = async () => ((await on(b, () => b.call("POST", "/api/nodes", { title: "Shopping", space_id: b.space }))) as { node?: { id: string }; id?: string });
    const moved = change === "move" ? await newParent() : null;
    await on(b, () => b.call("PATCH", `/api/nodes/${id}`, change === "move" ? { parent_id: moved!.id ?? moved!.node!.id } : change));
    const event = await on(b, () => latestEvent(b, id));
    await loseBase(b, base);
    const facts = () => on(b, async () => ({
      anchors: (await q(`SELECT * FROM block_anchors WHERE note_id = $1 ORDER BY 1, 2`, [id])).rows,
      versions: (await q<{ h: string }>(`SELECT content_hash AS h FROM note_versions WHERE note_id = $1 AND unit = 'body'`, [id])).rows.map((r) => r.h).sort(),
    }));
    const before = await stateOf(b, id, [tasks.both, tasks.onlyB]);
    const was = await facts();
    expect(await on(b, () => restoreEvent(event, { actor: b.owner, workspaceId: b.ws, cascade: false }))).toMatchObject({ restored: true });
    expect(await stateOf(b, id, [tasks.both, tasks.onlyB])).toBe(before);
    const now = await facts();
    expect(now.anchors).toEqual(was.anchors);
    expect(now.versions).toEqual([...was.versions, ...Array<string>(newVersions).fill(sha256Hex((JSON.parse(before) as { stored: string }).stored))].sort());
    // a second undo of it is answered as already done, not as anchors that cannot be placed
    expect(await on(b, () => restoreEvent(event, { actor: b.owner, workspaceId: b.ws, cascade: false }))).toMatchObject({ code: "already_in_state" });
  }, 600_000);

  it("undoing an edit of the body where the anchors cannot be placed is still refused, and nothing changes", async () => {
    const { b, id, base, tasks } = await groceries();
    // B's own save of the body (the first on B; a later one came from A, and is not undone here)
    const event = await on(b, async () => (await q<{ id: string }>(
      `SELECT id::text FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id LIMIT 1`, [b.ws, id])).rows[0]!.id);
    await loseBase(b, base);
    const before = await stateOf(b, id, [tasks.both, tasks.onlyB]);
    await expect(on(b, () => restoreEvent(event, { actor: b.owner, workspaceId: b.ws, force: true, cascade: false }))).rejects.toMatchObject({ code: "shown_view_unplaceable" });
    expect(await stateOf(b, id, [tasks.both, tasks.onlyB])).toBe(before);
  }, 600_000);

  it("a change of the title alone on a merged note leaves both units' heads; an AI may still change the title", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Groceries", markdown: "- [ ] milk {task}\n\nfirst paragraph\n\nsecond paragraph\n", space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    await save(b, id, base.replace("second paragraph", "second paragraph, by B"), base);
    await new Promise((r) => setTimeout(r, 5));
    await save(a, id, base.replace("first paragraph", "first paragraph, by A"), base);
    await exchange(b, a);
    const shown = await loaded(a, id);
    expect(await anchorHeads(a, id), "the anchors unit holds two heads").toBe(1);
    await on(a, () => withTransaction(() => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { notAPerson: true, system: false });
      await updateNode(a.ws, id, { title: "Groceries, renamed by an agent" }, { actor: a.owner, source: "agent" });
    })));
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { title: "Groceries, renamed" }));
    expect(await anchorHeads(a, id), "the anchors unit still holds two heads").toBe(1);
    expect(await bodyHeads(a, id)).toBe(1);
    expect(await loaded(a, id)).toBe(shown);
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
  }, 600_000);

  it("a person's delete of a task line both heads hold, the heads changing other paragraphs: the line leaves the shown text", async () => {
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
    expect(await loaded(a, id)).toBe("first paragraph, by A\n\nsecond paragraph, by B\n");
    expect(await settledOnBoth(a, b, id)).toBe("first paragraph, by A\n\nsecond paragraph, by B\n");
  }, 600_000);

  // the line's anchor is left out of the anchors placed on the shown text, as it is retired before the move on any note: kept there, it collapses onto the
  // spot the line left and claims the item nested under it, which then loses its own anchor and its task's link (the task goes to the trash)
  it("a task nested under the deleted line keeps its anchor and its task: the nested line stays in the shown text, linked", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const text = "- [ ] parent {task}\n  - [ ] child {task}\n\nfirst paragraph\n\nsecond paragraph\n";
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Nested", markdown: text, space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const base = await loaded(a, id);
    await save(b, id, base.replace("second paragraph", "second paragraph, by B"), base);
    await new Promise((r) => setTimeout(r, 5));
    await save(a, id, base.replace("first paragraph", "first paragraph, by A"), base);
    await exchange(b, a);
    expect((await projection(a)).map((r) => r.kind)).toEqual(["merged"]);
    const taskOf = (word: string) => on(a, async () => (await q<{ t: string }>(
      `SELECT b.task_id::text AS t FROM block_nodes b JOIN content_nodes t ON t.id = b.task_id WHERE b.note_id = $1 AND t.title LIKE $2`, [id, `%${word}%`])).rows[0]!.t);
    const [parent, child] = [await taskOf("parent"), await taskOf("child")];
    await on(a, () => a.call("DELETE", `/api/nodes/${parent}`));
    const want = "  - [ ] child {task}\n\nfirst paragraph, by A\n\nsecond paragraph, by B\n";
    expect(await loaded(a, id)).toBe(want);
    expect(await taskRow(a, parent)).toMatchObject({ live: false });
    expect(await taskRow(a, child), "the nested task keeps its line").toMatchObject({ live: true, linked: true });
    const childAnchor = await on(a, async () => (await q<{ status: string; quote: string }>(
      `SELECT a.status, a.quote FROM block_anchors a JOIN block_nodes b ON b.anchor_id = a.anchor_id AND b.note_id = a.note_id WHERE b.task_id = $1`, [child])).rows);
    expect(childAnchor).toEqual([expect.objectContaining({ status: "valid" })]);
    expect(await settledOnBoth(a, b, id)).toBe(want);
    expect(await taskRow(b, child)).toMatchObject({ live: true, linked: true });
  }, 600_000);

  it("an AI agent's write through the same path is still refused while the heads stand (only a person's write ends them); nothing changes", async () => {
    const { a, id, tasks } = await groceriesTwoAnchorHeads();
    const before = await stateOf(a, id, [tasks.milk, tasks.eggs]);
    const asAgent = () => on(a, () => withTransaction(() => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { notAPerson: true, system: false });
      await deleteTaskLine(a.owner, tasks.milk);
    })));
    await expect(asAgent()).rejects.toMatchObject({ status: 409, code: "sync_unit_in_conflict" });
    expect(await stateOf(a, id, [tasks.milk, tasks.eggs])).toBe(before);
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
      await stampTransaction(a.ws, a.owner.id, { notAPerson: true, system: false });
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
    expect(await on(a, async () => restoreEvent(await latestEvent(a, id), { actor: a.owner, workspaceId: a.ws, cascade: false }))).toMatchObject({ restored: true });
    expect(await on(a, async () => (await q<{ t: string }>(`SELECT title AS t FROM content_nodes WHERE id = $1`, [id])).rows[0]!.t)).toBe("Plan");
    await check("title change undone");

    // another note renamed into the link's target: the edge only the losing head has comes
    await on(a, () => a.call("PATCH", `/api/nodes/${costs}`, { title: "Budget" }));
    expect(await on(a, async () => (await q<{ t: string }>(
      `SELECT target_node_id::text AS t FROM node_edges WHERE source_node_id = $1 AND origin = 'wikilink'`, [id])).rows.map((r) => r.t))).toEqual([costs]);
    await check("a link target renamed in");
  }, 600_000);

  // A person who takes out, on the merged view, exactly what the other head added saves the winning head's own text. The stored body does not change, so the
  // UPDATE writes no stamp; the save writes the body unit again by its stamp (spine/noteConflicts.ts endHeadsOverStoredValue), so the heads end and the
  // paragraph they took out does not come back (#2370; it.fails until then).
  it("a save whose text is exactly the winning head's ends the heads", async () => {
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
    expect(await projection(a)).toEqual([]);
    await exchange(a, b);
    expect(await loaded(b, id)).toBe(winner);
    expect(await bodyHeads(b, id)).toBe(0);
  }, 600_000);
});
