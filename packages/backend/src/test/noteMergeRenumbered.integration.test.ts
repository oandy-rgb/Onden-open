// A version a save left standing is written again under a new number (migration 325), its time and text unchanged: a choice made later still finds it,
// so it is recorded as a parent.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { heldVersions } from "../services/bodyLineage.js";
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
    const held = await on(a, async () => {
      const [renumbered] = (await q<{ found: boolean }>(`SELECT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = $1 AND starts_with(v.version_key, 's:' || h.origin || ':' || h.seq || ':')) AS found
                               FROM sync_stamp_heads h WHERE h.row_key = $1::text AND h.field = 'body'`, [id])).rows;
      expect(renumbered?.found, "the head left standing is under a number no version has").toBe(false);
      return heldVersions(a.ws, id, "chosen");
    });
    expect(held, "both versions held, found").toHaveLength(2);
  }, 600_000);
});
