// An attachment that only a version a note does not show names (the other side of an undecided conflict) is not copied to the owner's other device (#3574).
// The smallest form of what upgradeFromReleases.property meets when both sides write the same note; no upgrade is needed. Two nodes of stampedBundleWorld
// (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterAll, describe, expect } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import { q } from "../db.js";
import { referencedMedia } from "../services/workspaceMedia.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchange, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

describe.skipIf(!isTestDatabase())("an attachment in the version a note does not show", () => {
  const open: RealNode[] = [];
  afterAll(async () => { for (const node of open) await node.close().catch(() => undefined); });

  itFailsBecause(/the device asks for the file/)("is one of the files the other device asks for (#3574)", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const on = <T>(peer: Peer, fn: () => Promise<T>) => onNode(peer.node, fn);
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: "base", space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    const file = `${"ab".repeat(16)}.webp`;
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { base_markdown: "base", markdown: `base\n\n![photo](/api/media/${file})` }));
    await on(b, () => b.call("PATCH", `/api/nodes/${id}`, { base_markdown: "base", markdown: "base\n\nwritten on b" }));
    await exchange(a, b);
    const heads = await on(b, () => q<{ value: string }>(`SELECT value FROM sync_stamp_heads WHERE row_key = $1`, [id]));
    const shown = await on(b, () => q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id]));
    // b keeps a's version as the other one, and shows its own
    expect([shown.rows[0]!.markdown.includes(file), heads.rows.some((h) => h.value?.includes(file))]).toEqual([false, true]);
    expect(await on(b, () => referencedMedia(b.ws)), "the device asks for the file").toContain(file);
  }, 600_000);
});
