// The rescue list of a note deleted for good, as the DATABASE path reads it when an exchange brings what another device wrote to it (permanent-delete redesign
// §2.5 option 1, batch 2: rules/trash.ts `recoverLateEdits` replaced by the core's `rescue`, spine/stampedMerge/dbRescue.ts). A makes note N, B gets it; B changes
// the body and A gets that; B then changes the title offline while A deletes N for good. Whatever order the two meet in, each names B's title change (its title and the slug it chose)
// as the rescue of N, and not the body change A had seen before it deleted. N stays gone on both.
//
// What is not here (the PR says it): keeping those writes' values so a person can 「存成新筆記」 or 「不要了」 on the 「最近刪除」 screen. The database refuses a value on
// the stamp of a note that is gone (migration 236 sync_stamp_may_keep_value): that needs the place §2.1 gives them first.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, nodeIdOf, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const isTestDb = isTestDatabase();
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type Rescued = { row: string; writes: { field: string; cell: { stamp: { origin: string }; value: unknown } }[] };
const named = (r: { rescued?: Rescued[] }, note: string, names: Map<string, string>) =>
  (r.rescued ?? []).filter((x) => x.row === note).flatMap((x) => x.writes.map((w) => `${w.field} by ${names.get(w.cell.stamp.origin) ?? "?"}: ${String(w.cell.value)}`)).sort();
/** B's offline rename: a title change writes the title and the slug it chose (one write, two units). */
const RENAME = ["slug by B: 離線改的標題", "title by B: 離線改的標題"];
const holds = (p: Peer, note: string) => onNode(p.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [note])).rows.length > 0);

async function lateEditOnPurged(): Promise<{ a: Peer; b: Peer; note: string; names: Map<string, string> }> {
  const [a, b] = await threePeers(open);
  const names = new Map<string, string>();
  for (const p of [a!, b!]) names.set(await nodeIdOf(p), p.name);
  // 1. A makes N; B gets it. B changes the body; A gets that too
  const note = String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title: "期中報告草稿", markdown: "第一段", space_id: a!.space }))).id);
  await exchange(a!, b!);
  await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${note}`, { markdown: "第一段\n\n筆電看過的一段" }));
  await exchange(b!, a!);
  // 2. B, offline, changes the title; A deletes N for good (trash, then purge) without seeing it
  await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${note}`, { title: "離線改的標題" }));
  await onNode(a!.node, async () => {
    await a!.call("DELETE", `/api/nodes/${note}`);
    const plan = (await a!.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
    await a!.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  });
  return { a: a!, b: b!, note, names };
}

describe.skipIf(!isTestDb)("the rescue list of a note deleted for good while another device changed it (the database path reads the core's rescue)", () => {
  it("A gets B's change first: the title B wrote offline is rescued on A, the body A had seen is not; then B gets the delete and names the same", async () => {
    const { a, b, note, names } = await lateEditOnPurged();
    expect(named(await exchange(b, a) as { rescued?: Rescued[] }, note, names), "on A").toEqual(RENAME);
    expect(named(await exchange(a, b) as { rescued?: Rescued[] }, note, names), "on B").toEqual(RENAME);
    expect([await holds(a, note), await holds(b, note)], "N is gone on both").toEqual([false, false]);
  }, 600_000);
  // The gap this batch leaves, pinned so batch 4 turns it: B names the rescue when the delete arrives, but keeps nothing of it (the database drops the field units
  // of a note that is gone), so B sends nothing of it on and A never hears of it. Batch 4 keeps the rescue's units; then A names it too.
  it("B gets the delete first: the same rescue on B; it is not kept yet, so A, getting B's state after, names nothing", async () => {
    const { a, b, note, names } = await lateEditOnPurged();
    expect(named(await exchange(a, b) as { rescued?: Rescued[] }, note, names), "on B").toEqual(RENAME);
    expect(named(await exchange(b, a) as { rescued?: Rescued[] }, note, names), "on A: not kept on B, so not sent (batch 4)").toEqual([]);
    expect([await holds(a, note), await holds(b, note)], "N is gone on both").toEqual([false, false]);
  }, 600_000);
});
