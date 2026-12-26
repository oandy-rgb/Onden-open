// The one answer to "has a person paused this AI?". Sign-in by connection code (currentActor.ts), the sign-in
// program's collect and renew (services/aiSignIn.ts) and the consent page (services/aiSignInConsent.ts) all ask here.
import { sql } from "kysely";
import { db } from "../dbKysely.js";

/** SQL over an `actors a` row: that AI was paused and not resumed.
 *  `agent_runners.enabled` alone cannot say so: it is also false for an AI that only has its @name and was never
 *  turned on, and that one keeps its connection codes. The record of the last switch tells them apart; with no
 *  record the AI counts as not paused, so nothing is cut off on a guess. */
export const AI_PAUSED_SQL = `EXISTS (
  SELECT 1 FROM agent_runners r WHERE r.actor_id = a.id AND NOT r.enabled
    AND (SELECT e.payload->>'enabled' FROM domain_events e
          WHERE e.target_type = 'actor' AND e.target_id = r.actor_id::text AND e.workspace_id = r.workspace_id
            AND e.event_type = 'AGENT_RUNNER_TOGGLED'
          ORDER BY e.id DESC LIMIT 1) = 'false')`;

/** Example: if (await isAiPaused(agent.id)) throw new StatusError(409, "ai_paused"); */
export async function isAiPaused(actorId: string): Promise<boolean> {
  const row = await db.selectFrom("actors as a").select("a.id").where("a.id", "=", actorId)
    .where(sql<boolean>`${sql.raw(AI_PAUSED_SQL)}`).executeTakeFirst();
  return row !== undefined;
}
