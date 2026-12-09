// The rows that hang on a note (a tag applied to it, a value of one of its attributes) when the note is deleted for good while another device was adding them
// (permanent-delete redesign §2.1, §2.4, §2.5 「子列的救回」; the owner's Q10: such a row's existence is a value in its note's generation). A makes note N, B gets it;
// B, offline, tags N and gives it a value; A, without seeing that, deletes N for good. Whichever order the two meet in:
//   - N, the tag row and the value row are gone on both (the product tables never hold a row of a dead generation);
//   - what A's delete had not held (B's tag and B's value) is that generation's rescue: kept on both nodes, values and all, on the stamps of the rows that are gone,
//     the same on both (spine/stampedMerge/dbRows.ts keepWhatHangsOn, before the cascade takes the rows; dbUnits.ts mayKeepValue);
//   - the node that takes the delete names them in `hanging` (the rows of N's rescue list: 「連同 1 個標籤」 reads them there);
//   - a tag A had applied and B had seen (A's delete held it) is ended: nothing of it is kept on either node (only `ended` is cleared, §2.8);
//   - a client of B that mirrors it (a phone) is told N is gone, with its value: the received purge reaches the mirror through the event log's NODES_PURGED
//     (services/receivedEvents.ts) and the database's row notifications (migration 257, the channel every write goes through), no channel of its own.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, expectSame, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { buildSyncDelta } from "../services/sync/index.js";

const isTestDb = isTestDatabase();
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type Hanging = { table: string; row: string; on: string };
/** What a node keeps of the rows that hang on `note` (tags, values): table, field, origin and the value a stamp row or head says, the rows themselves being gone. */
const keptOn = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ t: string; r: string; f: string; d: boolean; v: string | null }>(
  `SELECT table_name AS t, row_key AS r, field AS f, deleted AS d, kept_value ->> 'text' AS v FROM sync_stamps
    WHERE table_name IN ('node_tags', 'node_attributes') AND row_key LIKE $1 || '%'
   UNION ALL SELECT table_name, row_key, field, deleted, value FROM sync_stamp_heads
    WHERE table_name IN ('node_tags', 'node_attributes') AND row_key LIKE $1 || '%' ORDER BY 1, 2, 3, 4, 5`, [note])).rows);
const rowsOn = (p: Peer, note: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT ((SELECT count(*) FROM node_tags WHERE node_id = $1) + (SELECT count(*) FROM node_attributes WHERE node_id = $1) + (SELECT count(*) FROM content_nodes WHERE id = $1))::text AS n`, [note])).rows[0]!.n));

async function hangingAddedWhileDeleted(): Promise<{ a: Peer; b: Peer; note: string; seenTag: string; offlineTag: string }> {
  const [a, b] = await threePeers(open);
  const make = (p: Peer, title: string) => onNode(p.node, async () => String((await p.call("POST", "/api/nodes", { title, markdown: "", space_id: p.space })).id));
  // 1. A makes N and two tags, and applies the first to N; B gets all of it
  const note = await make(a!, "期中報告草稿");
  const tag = (name: string) => onNode(a!.node, async () => String((await a!.call("POST", "/api/tags", { name })).id));
  const seenTag = await tag("看過的標籤");
  const offlineTag = await tag("離線的標籤");
  await onNode(a!.node, () => a!.call("PUT", `/api/nodes/${note}/tags/${seenTag}`));
  await exchange(a!, b!);
  // 2. B, offline, tags N with the second tag and gives it a value; A deletes N for good without seeing either
  await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${note}/tags/${offlineTag}`));
  await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${note}/attributes/owner`, { value: "離線寫的" }));
  await onNode(a!.node, async () => {
    await a!.call("DELETE", `/api/nodes/${note}`);
    const plan = (await a!.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
    await a!.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  });
  return { a: a!, b: b!, note, seenTag, offlineTag };
}

const hangingOn = (r: unknown, note: string): string[] => ((r as { hanging?: Hanging[] }).hanging ?? []).filter((h) => h.on === note).map((h) => h.table).sort();

describe.skipIf(!isTestDb)("rows that hang on a note deleted for good while another device added them: rescued with their values, the same on both nodes", () => {
  for (const order of ["A gets B's rows first", "B gets the delete first"] as const) {
    it(order, async () => {
      const { a, b, note, seenTag, offlineTag } = await hangingAddedWhileDeleted();
      const [first, second] = order === "A gets B's rows first" ? [[b, a], [a, b]] as const : [[a, b], [b, a]] as const;
      const headOf = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT COALESCE(MAX(id), 0)::text AS n FROM domain_events WHERE workspace_id = $1`, [p.ws])).rows[0]!.n));
      const since = await headOf(b);
      const r1 = await exchange(first[0], first[1]);
      expect(hangingOn(r1, note), `${first[1].name} names B's tag and value as hanging on N`).toEqual(["node_attributes", "node_tags"]);
      await exchange(second[0], second[1]);
      await exchange(first[0], first[1]);
      expect([await rowsOn(a, note), await rowsOn(b, note)], "N and every row on it are gone on both").toEqual([0, 0]);
      const kept = await keptOn(a, note);
      expect(kept, "both nodes keep the same of the rows that hung on N").toEqual(await keptOn(b, note));
      expect(kept.filter((k) => k.r.includes(offlineTag)).length, "B's tag is kept (its creation)").toBeGreaterThan(0);
      expect(kept.filter((k) => k.r.includes(seenTag)), "the tag A's delete held is ended: nothing of it is kept").toEqual([]);
      expect(kept.filter((k) => k.t === "node_attributes" && k.f === "value").map((k) => k.v), "B's value is kept with it").toEqual(["離線寫的"]);
      await expectSame(a, b, order);
      // the phone's mirror of B: N is deleted from it once B took the purge, and its value with it
      // (a client that names no ids: told by the event B's log records of the received purge, NODES_PURGED, not by what it says it holds)
      const mirror = await onNode(b.node, () => buildSyncDelta(b.owner, b.ws, { since, known: [] }));
      expect(mirror.nodes.delete, "a mirror of B is told N is gone").toContain(note);
      expect(mirror.nodes.upsert.map((n) => n.id), "and is not sent N again").not.toContain(note);
      const again = await exchange(second[0], second[1]) as { stored?: number };
      expect(again.stored ?? 0, "a further exchange stores nothing").toBe(0);
    }, 600_000);
  }
});
