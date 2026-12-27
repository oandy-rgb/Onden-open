// Redo of an undone AI run on a note two devices both changed: the note shows their writes joined (services/shownBody.ts), which is no save's body. What
// the redo puts back is measured against what the undo really replaced, rebuilt from the undo's own inverse patch, so neither device's words go.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { redoAgentRun, undoAgentRun } from "../services/history/agentRunUndo.js";
import { updateNode } from "../services/nodeUpdate.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { exchangeAll, loaded, mergeWorld, on, savedFrom } from "./helpers/noteMergeWorld.js";
import { persistActor } from "./helpers/persistActor.js";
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

const AI = "AI 加的一段", MINE = "甲台打的字", THEIRS = "乙台打的字";

describe.skipIf(!isTestDatabase())("redo of an AI run on a note both devices changed", () => {
  for (const last of ["a", "b"] as const) {
    it(`keeps both devices' words (${last === "a" ? "甲" : "乙"} saved last)`, async () => {
      const { peers, id } = await mergeWorld(open, 2);
      const [a, b] = peers as [Peer, Peer];
      // The AI adds a paragraph on 甲, and both devices have it.
      const run = await on(a, async () => {
        const agent = await persistActor(a.ws, { id: "", name: "Claude", role: "editor", type: "agent", tokenScope: { tokenId: "", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } });
        await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit') ON CONFLICT (space_id, actor_id) DO NOTHING`, [a.space, agent.id]);
        const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
        const saved = await updateNode(a.ws, id, { markdown: `${body}\n${AI}\n` }, { actor: agent });
        return `legacy:${agent.id}:${saved.eventId}`;
      });
      await exchangeAll([a, b]);
      // Before they hear of each other, 甲 writes after the first paragraph and 乙 after the third; the later save is the head the note stores.
      const writes = [
        () => savedFrom(a, id, (t) => t.replace("First paragraph.", `First paragraph. ${MINE}`)),
        () => savedFrom(b, id, (t) => t.replace("Third paragraph.", `Third paragraph. ${THEIRS}`)),
      ];
      for (const write of last === "a" ? writes.reverse() : writes) await write();
      await exchange(a, b);
      await exchange(b, a);
      for (const p of [a, b]) expect(await loaded(p, id), `${p.name} shows both`).toMatch(new RegExp(`${MINE}[\\s\\S]*${THEIRS}[\\s\\S]*${AI}`));

      const undone = await on(a, () => undoAgentRun(a.ws, run, [id], { actor: a.owner }));
      expect(undone).toMatchObject({ undone: [id], conflicts: [], mixed: [] });
      const afterUndo = await loaded(a, id);
      expect(afterUndo).toContain(MINE);
      expect(afterUndo).toContain(THEIRS);
      expect(afterUndo).not.toContain(AI);

      const redone = await on(a, () => redoAgentRun(a.ws, run, [id], { actor: a.owner }));
      expect(redone).toMatchObject({ undone: [id], conflicts: [], mixed: [] });
      await exchangeAll([a, b]);
      for (const p of [a, b]) {
        const text = await loaded(p, id);
        expect(text, `${p.name} after the redo`).toContain(MINE);
        expect(text, `${p.name} after the redo`).toContain(THEIRS);
        expect(text.split(AI).length - 1, `${p.name}: the AI's paragraph is back, once`).toBe(1);
      }
    }, 600_000);
  }
});
