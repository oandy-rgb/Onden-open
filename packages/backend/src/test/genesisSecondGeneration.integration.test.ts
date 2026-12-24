// Migration 324: a genesis pass run after migration 262 (the browser version's packaged database, browser/nodeIdentity.ts) says both
// generations of a row on two notes. Without the second one every file made to take the notes to another device was refused whole.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { readStampsOf } from "../spine/snapshotSql.js";
import { genProblem } from "../spine/stampParts.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { makeCaller, openNode } from "./helpers/stampedWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

describe.skipIf(!isTestDatabase())("genesis stamps of a note's tag", () => {
  it("say the generation of the note and of the tag, so a snapshot's reader takes them", async () => {
    const node = await openNode("genesis-second-gen");
    open.push(node);
    await onNode(node, async () => {
      const ws = await getWorkspaceId();
      const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
      const call = makeCaller(owner);
      const tag = (await call("POST", "/api/tags", { name: `genesis-${randomUUID().slice(0, 6)}` })).id as string;
      const note = (await call("POST", "/api/nodes", { title: "Tagged", markdown: "x", tag_ids: [tag] })).id as string;
      const rowKey = `${note}/${tag}`;
      await seedQ(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_tags' AND row_key = $2`, [ws, rowKey]);
      await q(`SELECT * FROM sync_genesis_pass()`);
      const stamps = await readStampsOf(ws, [{ label: "node_tags", rowKey }]);
      expect(stamps.map((s) => [s.origin, s.gen, s.gen_other])).toEqual([["genesis", 1, 1]]);
      expect(genProblem(stamps)).toBeNull();
    });
  }, 300_000);
});
