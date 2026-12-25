// Keeping the shown version on a device that joined by snapshot: it has no earlier event of the note's text, so the merge base the choice's event records
// (db.ts insertEvent) must be the text the choice replaced, or the other devices that receive the choice hold two versions again (needs-decision).
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { keepShownVersion } from "../services/noteConflicts.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { kindOn, loaded, on, savedFrom, mergeWorld } from "./helpers/noteMergeWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { admit, exchange, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { capture, fillFrom, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

describe.skipIf(!isTestDatabase())("keeping the shown version on a device that joined by snapshot", () => {
  it("the choice ends the conflict on the devices that receive it, and their later edits merge with it", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening paragraph.").replace("Fourth paragraph.", "Fourth paragraph. a0x"));
    await new Promise((r) => setTimeout(r, 10));
    await savedFrom(b, id, (t) => t.replace("First paragraph.", "First section."));
    await exchange(b, c); // C holds the newer head only
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe("conflict");

    const node = await openNode("d");
    open.push(node);
    const world = { ws: a.ws, owner: a.owner, spaceA: a.space } as Pick<SourceWorld, "ws" | "owner"> & { spaceA: string };
    await fillFrom(node, world, await capture(a.node, world));
    const d = peerOf("D", node, world);
    for (const p of [a, b, c]) { await admit(p, d); await admit(d, p); }
    expect(await kindOn(d, id)).toBe("conflict");

    await on(d, () => keepShownVersion(d.owner, d.ws, id));
    await savedFrom(c, id, (t) => t.replace("Second paragraph.", "Second paragraph. c1x"));
    await exchange(c, d);
    await exchange(d, c);
    for (const p of [c, d]) {
      expect(await kindOn(p, id), p.name).toBe("merged");
      const text = await loaded(p, id);
      expect(text, p.name).toContain("a0x");
      expect(text, p.name).toContain("c1x");
    }
  }, 300_000);
});
