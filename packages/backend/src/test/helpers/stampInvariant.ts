// One (origin, seq) is one write: its stamps and other heads all say the same clock reading, author and device (spine/stamps.ts STAMP_NUMBER_CLASH_SQL, the
// one definition; a node that takes the workspace refuses it otherwise: join_stamp_conflict). Tests ask it after the writes they make, on every node they end
// (helpers/stampedEnding.ts) and in the route property (properties/stampsRouteWrites.property.integration.test.ts).
import { expect } from "vitest";
import { q } from "../../db.js";
import { STAMP_NUMBER_CLASH_SQL } from "../../spine/stamps.js";

/** The writes of `workspaceId` (as `origin:seq`) whose stamps and heads disagree, at most `limit`; [] when the invariant holds. Reads with `q()` (the open transaction, if any). */
export async function stampNumberClashes(workspaceId: string, limit = 5): Promise<string[]> {
  return (await q<{ origin: string; seq: string }>(STAMP_NUMBER_CLASH_SQL, [workspaceId, limit])).rows.map((r) => `${r.origin}:${r.seq}`);
}

/** Fail with the writes named when any (origin, seq) of `workspaceId` says two things. `where`: what the test had just done. */
export async function expectOneContentPerStampNumber(workspaceId: string, where = ""): Promise<void> {
  expect(await stampNumberClashes(workspaceId), `${where ? `${where}: ` : ""}a write's stamps say two different authors, devices or times`).toEqual([]);
}
