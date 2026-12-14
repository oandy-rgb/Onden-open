// Issue #2549 (stampedDbVsModel seed 105052, step 53; saw seed 731099, step 60), written out with no randomness: a node deletes a note for good ITSELF, and the
// rows on two notes it held hanging on that note (a tag it applied, `node_tags`: the note and the tag; a pointer another node made and it took, `note_pointers`:
// its parent and its target) must be ended by that delete (permanent-delete redesign §2.11 `purge`: a hanging row is a set of units of its note, and a delete
// ends what its node held). They are on no rescue list, on the deleting node or on the one that takes its delete. The issue was found on a merge without the
// per-unit `seen` of #2534 (migration 275: the purge hands the rows that hang on the note to the delete, dbRows.ts holdWhatHangsOnOwnPurge); with it switched
// off these tests are red as the seed was (the PR says how that was run).
import type { RescueRow } from "@onden/contract";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** What `p` keeps of a row of `label` (its stamps and heads, by field). */
const stampsOf = (p: Peer, label: string, key: string) => onNode(p.node, async () => (await q<{ u: string }>(
  `SELECT field AS u FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3
   UNION ALL SELECT field FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 ORDER BY 1`, [p.ws, label, key])).rows.map((r) => r.u));
/** The rescue list `p` shows (「最近刪除」's 「刪除之後才到的修改」). */
const rescues = (p: Peer) => onNode(p.node, async () => ((await p.call("GET", "/api/history/rescues")) as { rows: RescueRow[] }).rows);

const purge = (p: Peer, note: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});
const made = async (p: Peer, title: string) => String((await onNode(p.node, () => p.call("POST", "/api/nodes", { title, markdown: "a note", space_id: p.space }))).id);

describe.skipIf(!isTestDb)("a node's own permanent delete ends the rows on two notes that it held hanging on the note (issue #2549)", () => {
  it("a tag the node applied itself: gone with the note, on no rescue list, here or on the node that takes the delete", async () => {
    const [a, c] = await threePeers(open);
    const note = await made(a!, "Soon gone");
    await exchange(a!, c!);
    // C makes a tag and applies it to the note; A gets both
    const tag = String((await onNode(c!.node, () => c!.call("POST", "/api/tags", { name: "C-tag" }))).id);
    await onNode(c!.node, () => c!.call("PUT", `/api/nodes/${note}/tags/${tag}`));
    await exchange(c!, a!);
    // C deletes the note for good: its delete held its own tag
    await purge(c!, note);
    expect(await stampsOf(c!, "node_tags", `${note}/${tag}`), "C: the tag on the note ended with it").toEqual([]);
    expect(await rescues(c!), "C: nothing it had not seen").toEqual([]);
    await exchange(c!, a!);
    expect(await stampsOf(a!, "node_tags", `${note}/${tag}`), "A: C's delete held the tag").toEqual([]);
    expect(await rescues(a!), "A: the same").toEqual([]);
  }, 600_000);

  it("a pointer another node made, taken through a third: gone with its target on the node that deletes it, on no rescue list", async () => {
    const [a, b, c] = await threePeers(open);
    const target = await made(a!, "Soon gone"), under = await made(a!, "M");
    await exchange(a!, c!);
    await exchange(a!, b!);
    // A points at the target from under M; the pointer reaches B through C
    const pointer = String((await onNode(a!.node, () => a!.call("POST", "/api/pointers", { target_id: target, parent_id: under }))).id);
    await exchange(a!, c!);
    await exchange(c!, b!);
    // B deletes the target for good: its delete held the pointer
    await purge(b!, target);
    expect(await stampsOf(b!, "note_pointers", pointer), "B: the pointer ended with its target").toEqual([]);
    expect(await rescues(b!), "B: nothing it had not seen").toEqual([]);
    for (const p of [a!, c!]) await exchange(b!, p);
    for (const p of [a!, c!]) {
      expect(await stampsOf(p, "note_pointers", pointer), `${p.name}: B's delete held the pointer`).toEqual([]);
      expect(await rescues(p), `${p.name}: the same`).toEqual([]);
    }
  }, 600_000);
});
