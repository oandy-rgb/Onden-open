// The readiness answer app.ts gives before it resolves the session (services/stampedSnapshotStream.ts readinessWhileJoining, mounted through
// routes/stampedSnapshot.ts readinessBeforeSession). It runs for anyone, signed in or not, on every GET /api/snapshot/readiness, so on a database where no
// join runs (every server, nearly always) it must cost one read of sync_join and work out nothing else: not the full answer (services/stampedJoin.ts
// databaseJoinReadiness, with its emptiness checks and counts), which stays behind the sign-in. While a join runs it answers `join_in_progress`, and once
// the join is given up it answers nothing again (the route answers).
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { getWorkspaceId } from "../db.js";
import { actorForSession } from "../services/actors.js";
import * as stampedJoin from "../services/stampedJoin.js";
import { readinessWhileJoining } from "../services/stampedSnapshotStream.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { openNode } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

// the full answer, watched (spine/stampedImport.ts is not mocked: the ending's wrapper stays on, stampedEndingReach.guard.test.ts)
vi.mock("../services/stampedJoin.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/stampedJoin.js")>();
  return { ...real, databaseJoinReadiness: vi.fn(real.databaseJoinReadiness) };
});

const nodes: RealNode[] = [];

describe.skipIf(!isTestDatabase())("the readiness answer given before the session is resolved", () => {
  afterAll(async () => { for (const node of nodes) await node.close(); });

  it("works out nothing where no join runs, answers join_in_progress while one runs, and nothing again once it is given up", async () => {
    const node = await openNode("readiness-early");
    nodes.push(node);
    await onNode(node, async () => {
      const person = await actorForSession({ id: "login-of-early", name: "Owner", email: "early@example.test" }, await getWorkspaceId());
      const full = vi.mocked(stampedJoin.databaseJoinReadiness);
      full.mockClear();
      expect(await readinessWhileJoining()).toBeNull();
      expect(full.mock.calls.length, "the full answer, with its emptiness checks and counts").toBe(0);

      const workspaceId = randomUUID();
      await stampedJoin.startJoin({ workspaceId, sourceNode: randomUUID(), cutSeq: 0, personActorId: randomUUID(), shellPersonId: person.id });
      full.mockClear();
      expect(await readinessWhileJoining()).toEqual({ ready: false, code: "join_in_progress" });
      expect(full.mock.calls.length).toBe(0);

      await stampedJoin.abandonJoin(workspaceId);
      expect(await readinessWhileJoining()).toBeNull();
    });
  }, 120_000);
});
