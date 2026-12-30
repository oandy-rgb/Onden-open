import { q } from "../../db.js";

/** Test setup: how an AI's changes take effect in every space it is already in (space_members.ai_write_mode; spine/aiWrite.ts). */
export async function setAiWrite(agentId: string, mode: "suggest" | "apply"): Promise<void> {
  await q(`UPDATE space_members SET ai_write_mode = $2 WHERE actor_id = $1::uuid`, [agentId, mode]);
}
