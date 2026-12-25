// A version a save left standing is written again under a new number (migration 325), its time and text unchanged: a write that ends it later still finds it,
// so it is recorded as a parent. And what a save over a conflict ends is recorded too, or the next versions have no common one to be merged from.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { kindOn, mergeWorld, on, savedFrom } from "./helpers/noteMergeWorld.js";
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

describe.skipIf(!isTestDatabase())("a version left standing and written again under a new number", () => {
  it("is still found, by its time and text", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening.").replace("Fourth paragraph.", "Fourth paragraph. a0x"));
    await savedFrom(b, id, (t) => t.replace("First paragraph.", "First section."));
    await exchange(a, b);
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe("conflict");
    // two saves over the conflict: the side not shown is kept, and the second writes it again under another number
    await savedFrom(a, id, (t) => t.replace("Third paragraph.", "Third paragraph. a1x"));
    await savedFrom(a, id, (t) => t.replace("a1x", "a1x a2x"));
    await on(a, async () => {
      const [renumbered] = (await q<{ found: boolean }>(`SELECT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = $1 AND starts_with(v.version_key, 's:' || h.origin || ':' || h.seq || ':')) AS found
                               FROM sync_stamp_heads h WHERE h.row_key = $1::text AND h.field = 'body'`, [id])).rows;
      expect(renumbered?.found, "the head left standing is under a number no version has").toBe(false);
    });
    // every line of the version left standing is pasted in: this save ends it, so its record names it beside the version it was made over
    await savedFrom(a, id, (t) => `${t}\nOpening.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph. a0x\n`);
    const parents = await on(a, async () => (await q<{ n: number }>(`SELECT cardinality(e.parent_keys) AS n FROM note_body_edits e
      WHERE e.note_id = $1 ORDER BY split_part(e.version_key, ':', 3)::bigint DESC LIMIT 1`, [id])).rows[0]!.n);
    expect(parents, "the version the edit is on, and both versions held").toBe(3);
  }, 600_000);

  it("a save over the conflict records what it ended, so two such saves later the note is still a shown conflict, not a decision to make", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening."));
    await savedFrom(b, id, (t) => t.replace("First paragraph.", "First section."));
    await exchange(a, b);
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe("conflict");
    await savedFrom(a, id, (t) => t.replace("Third paragraph.", "Third paragraph. a1x"));
    await savedFrom(a, id, (t) => t.replace("a1x", "a1x a2x"));
    expect(await kindOn(a, id)).toBe("conflict");
  }, 600_000);
});
