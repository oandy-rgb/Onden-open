// A damaged change record in which versions name each other as parents, in a ring: there is no newest common version to name, so the merge by history
// answers that it cannot (services/bodyLineage.ts), and does not pick one of the versions the ring leaves over.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { mergeByHistory } from "../services/bodyLineage.js";
import { composeParagraphs } from "../services/noteMerge/compose.js";
import { readUnit, shownHeadsOf } from "../spine/stampedMerge/index.js";
import { sha256Hex } from "../utils.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { mergeWorld, on, savedFrom } from "./helpers/noteMergeWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchange, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), CURRENT_BODY_MERGE_RULE: 5,
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));
registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** The note's heads on this node, as the writes that made them. */
const headsOf = async (ws: string, id: string) => shownHeadsOf((await readUnit(ws, { table: "content_nodes", row: id, field: "body" }))!).map((head) => {
  const { origin: o, seq: s, wall, counter } = head.stamp;
  return { o, s, h: sha256Hex(head.value as string), wall, counter };
});

describe.skipIf(!isTestDatabase())("parents that form a ring in the change record", () => {
  it("name no common version, although one version outside the ring is left over", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    const add = (p: Peer, word: string, paragraph: string) => savedFrom(p, id, (t) => t.replace(paragraph, `${paragraph} ${word}`));
    await add(a, "one", "First paragraph.");
    await add(a, "two", "one");
    await add(a, "three", "two");
    await exchange(a, b);
    await add(a, "a1x", "Second paragraph.");
    await add(b, "b1x", "Third paragraph.");
    await exchange(a, b);
    await exchange(b, a);
    await on(a, async () => {
      const heads = await headsOf(a.ws, id);
      expect(heads).toHaveLength(2);
      expect(await mergeByHistory(id, heads, composeParagraphs), "the history is whole before the damage").toHaveProperty("merge");

      // both sides fork from "three", which stays whole; two versions under it, "one" and "two", now name each other: a ring below the common version
      const keyOf = async (text: string) => (await q<{ key: string }>(
        `SELECT v.version_key AS key FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
          WHERE v.note_id = $1 AND v.unit = 'body' AND v.kind <> 'set_aside' AND b.content LIKE '%' || $2 AND b.content NOT LIKE '%x%'`, [id, text])).rows[0]!.key;
      const one = await keyOf("First paragraph. one\n\n%");
      const two = await keyOf("First paragraph. one two\n\n%");
      const changed = await q(
        `UPDATE note_body_edits SET parent_keys = ARRAY[parent_keys[1], parent_keys[1], $3] WHERE note_id = $1 AND version_key = $2 AND cardinality(parent_keys) = 1`,
        [id, one, two]);
      expect(changed.rowCount).toBe(1);

      expect(await mergeByHistory(id, heads, composeParagraphs)).toEqual({ reason: "chain_broken" });
    });
  }, 600_000);

  it("name no common version when the ring is among the common versions and only an older one is left over", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    const add = (p: Peer, word: string, paragraph: string) => savedFrom(p, id, (t) => t.replace(paragraph, `${paragraph} ${word}`));
    await add(a, "one", "First paragraph.");
    await add(a, "two", "one");
    await add(a, "three", "two");
    await exchange(a, b);
    await add(a, "a1x", "Second paragraph.");
    await add(b, "b1x", "Third paragraph.");
    await exchange(a, b);
    await exchange(b, a);
    await on(a, async () => {
      const heads = await headsOf(a.ws, id);
      const keyOf = async (like: string) => (await q<{ key: string }>(
        `SELECT v.version_key AS key FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
          WHERE v.note_id = $1 AND v.unit = 'body' AND v.kind <> 'set_aside' AND b.content LIKE $2 ORDER BY v.clock_wall, v.clock_counter LIMIT 1`, [id, like])).rows[0]!.key;
      const first = await keyOf("First paragraph.\n%");
      const one = await keyOf("First paragraph. one\n%");
      const three = await keyOf("First paragraph. one two three\n\nSecond paragraph.\n%");
      // put back after: the test world's ending exchanges the two nodes, which refuses a record that differs from the other's
      const whole = (await q<{ key: string; parents: string[] }>(`SELECT version_key AS key, parent_keys AS parents FROM note_body_edits WHERE note_id = $1`, [id])).rows;
      // "one" now comes from "three" (a ring through every version above the first text), and both sides also name the first text
      expect((await q(`UPDATE note_body_edits SET parent_keys = ARRAY[$3] WHERE note_id = $1 AND version_key = $2`, [id, one, three])).rowCount).toBe(1);
      expect((await q(
        `UPDATE note_body_edits SET parent_keys = ARRAY[parent_keys[1], parent_keys[1], $2] WHERE note_id = $1 AND parent_keys = ARRAY[$3]::text[] AND version_key <> $4`,
        [id, first, three, one])).rowCount).toBe(2);

      const answer = await mergeByHistory(id, heads, composeParagraphs);
      for (const row of whole) await q(`UPDATE note_body_edits SET parent_keys = $3 WHERE note_id = $1 AND version_key = $2`, [id, row.key, row.parents]);
      expect(answer).toEqual({ reason: "chain_broken" });
    });
  }, 600_000);
});
