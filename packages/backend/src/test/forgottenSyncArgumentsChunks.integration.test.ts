// The check `readHistoryChunks` is handed runs before anything is read (the centre's: the asking device is still one of the owner's, services/peerExchange.ts).
import { afterEach, describe, expect, it } from "vitest";
import { readHistoryChunks } from "../services/stampedBundle.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { manyPeers } from "./helpers/stampedBundleWorld.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

describe.skipIf(!isTestDatabase())("the chunks of earlier drawings", () => {
  it("are not read when the check handed in refuses", async () => {
    const [a] = await manyPeers(open, 1);
    const refused = new Error("this device was removed");
    await expect(onNode(a!.node, () => readHistoryChunks(a!.owner, a!.ws, [], { before: async () => { throw refused; } }))).rejects.toBe(refused);
    await expect(onNode(a!.node, () => readHistoryChunks(a!.owner, a!.ws, [], { before: null }))).resolves.toEqual([]);
  }, 180_000);
});
