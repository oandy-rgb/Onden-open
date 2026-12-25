// A note with two versions nobody has chosen between refuses every write that is not a person's (409 sync_unit_in_conflict), possibly for days. That is waiting,
// not failing: background work is kept until the person chooses and then done, and an AI is told to ask the person instead of retrying.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { q } from "../db.js";
import { mutate } from "../spine/mutate.js";
import { systemActorFor } from "../spine/systemJobs.js";
import { drainOutbox, enqueueEffect } from "../services/outbox.js";
import { awaitAllDispatchers, queueDispatcher, runDispatcherCatchup } from "../services/dispatcherQueue.js";
import { callTool, mcpSafeError } from "../services/agentTools/index.js";
import { claimSession, configureRunner, finish, insertReplyAsSuggestion, setRunnerEnabled, startSession } from "../services/agentSessions.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, peerOf, take, type Peer } from "./helpers/stampedBundleWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { sessionActor } from "./helpers/agentSessionFixture.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import type { ActorCtx } from "../types.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

async function settle(x: Peer, y: Peer): Promise<void> {
  for (let round = 0; round < 6; round++) {
    let stored = 0;
    for (const [from, to] of [[x, y], [y, x]] as const) stored += (await take(to, await bundleFor(from, to))).stored;
    if (stored === 0) return;
  }
  throw new Error("the exchange did not settle");
}

type World = { a: Peer; ws: string; agent: ActorCtx; handle: string; titled: string; mentioned: string; mention: string };

/** Two devices; on A (where the background work runs): `titled` has two titles and `mentioned` (an @mention in it) two bodies, nobody has chosen. */
async function inConflict(run: (world: World) => Promise<void>): Promise<void> {
  const open: RealNode[] = [await openNode("a"), await openNode("b")];
  const [na, nb] = open as [RealNode, RealNode];
  try {
    const source = await buildSourceWorld(na);
    const a = peerOf("A", na, source);
    const handle = `a${randomBytes(3).toString("hex")}`;
    const mention = `@${handle} help`;
    const made = await onNode(na, async () => {
      const agent = await persistActor(source.ws, {
        id: "", name: `Claude ${handle}`, role: "editor", type: "agent",
        tokenScope: { tokenId: "", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null },
      });
      const space = await makeSpace(source.ws, `shared ${handle}`, [{ id: source.owner.id, role: "manager" }, { id: agent.id, role: "editor" }]);
      const note = async (title: string, markdown: string) => ((await a.call("POST", "/api/nodes", { id: randomUUID(), title, markdown, space_id: space })) as { id: string }).id;
      return { agent, titled: await note("Plan", "Plan"), mentioned: await note("Ask", `${mention}\n\nshared line`) };
    });
    await fillFrom(nb, source, await capture(na, source, 12_000));
    const b = peerOf("B", nb, source);
    await admit(a, b);
    await onNode(na, () => a.call("PATCH", `/api/nodes/${made.titled}`, { title: "Plan from A" }));
    await onNode(na, () => a.call("PATCH", `/api/nodes/${made.mentioned}`, { markdown: `${mention}\n\nline from A` }));
    await new Promise((r) => setTimeout(r, 5));
    await onNode(nb, () => b.call("PATCH", `/api/nodes/${made.titled}`, { title: "Plan from B" }));
    await onNode(nb, () => b.call("PATCH", `/api/nodes/${made.mentioned}`, { markdown: `${mention}\n\nline from B` }));
    await settle(a, b);
    await onNode(na, () => run({ a, ws: source.ws, handle, mention, ...made }));
  } finally { for (const n of open) await n.close().catch(() => undefined); }
}

const jobWrites = (ws: string, note: string) => mutate({
  actor: systemActorFor("task-scheduler"), workspaceId: ws, authority: { kind: "system" },
  event: { type: "TASK_OCCURRENCE_MISSED", targetType: "node", targetId: note },
  apply: async () => { await q(`UPDATE content_nodes SET title = 'recalculated' WHERE id = $1`, [note]); },
});
const titleOf = async (id: string) => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [id])).rows[0]!.title;

describe.skipIf(!isTestDb)("background work on a note with two versions waits for the choice", () => {
  it("the outbox keeps it (no attempt used, never dead, others go on) and does it once the person has chosen", async () => {
    await inConflict(async ({ a, ws, titled }) => {
      const id = await enqueueEffect({ workspaceId: ws, kind: "waits", dedupKey: `waits:${titled}`, payload: {} });
      await q(`UPDATE outbox SET max_attempts = 2 WHERE id = $1`, [id]);
      const other = await enqueueEffect({ workspaceId: ws, kind: "free", dedupKey: "free", payload: {} });
      const perform = async (kind: string) => { if (kind === "waits") await jobWrites(ws, titled); };
      const row = async (rowId: string) => (await q<{ status: string; attempts: number; due: boolean }>(
        `SELECT status, attempts, next_attempt_at <= now() AS due FROM outbox WHERE id = $1`, [rowId])).rows[0]!;
      for (let pass = 0; pass < 3; pass++) {
        await q(`UPDATE outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1 AND status = 'pending'`, [id]);
        await drainOutbox({ perform, workspaceId: ws });
      }
      expect(await row(id)).toEqual({ status: "pending", attempts: 0, due: false });
      expect((await row(other)).status).toBe("done");
      // the row says why it waits by the refusal's code, which the wake-up matches, not by its words
      expect((await q<{ e: string }>(`SELECT last_error AS e FROM outbox WHERE id = $1`, [id])).rows[0]!.e).toBe("sync_unit_in_conflict");

      await a.call("POST", `/api/sync/conflicts/${titled}/keep-shown`, {});
      expect((await row(id)).due, "due at once after the choice").toBe(true);
      await drainOutbox({ perform, workspaceId: ws });
      expect((await row(id)).status).toBe("done");
      expect(await titleOf(titled)).toBe("recalculated");
    });
  }, 300_000);

  it("a post-commit cascade keeps its intent, is not audited as failed, and runs after the choice", async () => {
    await inConflict(async ({ a, ws, titled }) => {
      const actor = a.owner;
      const eventId = (await q<{ id: string }>(`SELECT max(id)::text AS id FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND actor_id = $3`, [ws, titled, actor.id])).rows[0]!.id;
      await q(`INSERT INTO dispatcher_pending (event_id, workspace_id, node_id, actor_id, label) VALUES ($1::bigint, $2, $3, $4, 'test')`, [eventId, ws, titled, actor.id]);
      await queueDispatcher({ workspaceId: ws, nodeId: titled, actorId: actor.id, label: "test", triggerEventId: eventId }, () => jobWrites(ws, titled));
      const kept = async () => (await q(`SELECT 1 FROM dispatcher_pending WHERE event_id = $1::bigint`, [eventId])).rows.length;
      expect(await kept()).toBe(1);
      expect((await q(`SELECT 1 FROM domain_events WHERE workspace_id = $1 AND event_type = 'DISPATCHER_FAILED'`, [ws])).rows).toHaveLength(0);

      await a.call("POST", `/api/sync/conflicts/${titled}/keep-shown`, {});
      await runDispatcherCatchup();
      await expect.poll(kept).toBe(0);
    });
  }, 300_000);

  it("a full batch of waiting rows does not make newer work wait a pass", async () => {
    await inConflict(async ({ ws, titled }) => {
      const perform = async (kind: string) => { if (kind === "waits") await jobWrites(ws, titled); };
      for (let n = 0; n < 25; n++) await enqueueEffect({ workspaceId: ws, kind: "waits", dedupKey: `waits:${n}`, payload: {} });
      for (let pass = 0; pass < 2; pass++) await drainOutbox({ perform, workspaceId: ws });
      await q(`UPDATE outbox SET next_attempt_at = now() - interval '1 minute' WHERE workspace_id = $1 AND effect_kind = 'waits'`, [ws]);
      const fresh = await enqueueEffect({ workspaceId: ws, kind: "free", dedupKey: "fresh", payload: {} });
      await drainOutbox({ perform, workspaceId: ws });
      expect((await q<{ status: string }>(`SELECT status FROM outbox WHERE id = $1`, [fresh])).rows[0]!.status).toBe("done");
    });
  }, 300_000);

  it("thirty saves of a waiting note leave one intent per writer, and one recalculation after the choice", async () => {
    await inConflict(async ({ a, ws, titled }) => {
      const actor = a.owner;
      for (let n = 0; n < 30; n++) {
        await a.call("PATCH", `/api/nodes/${titled}`, { markdown: `save ${n}` });
        await awaitAllDispatchers();
        const eventId = (await q<{ id: string }>(`SELECT max(id)::text AS id FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND actor_id = $3`, [ws, titled, actor.id])).rows[0]!.id;
        await q(`INSERT INTO dispatcher_pending (event_id, workspace_id, node_id, actor_id, label) VALUES ($1::bigint, $2, $3, $4, 'test')`, [eventId, ws, titled, actor.id]);
        await queueDispatcher({ workspaceId: ws, nodeId: titled, actorId: actor.id, label: "test", triggerEventId: eventId }, () => jobWrites(ws, titled));
      }
      const pending = async () => (await q(`SELECT 1 FROM dispatcher_pending WHERE workspace_id = $1 AND node_id = $2`, [ws, titled])).rows.length;
      expect(await pending()).toBe(1);
      await a.call("POST", `/api/sync/conflicts/${titled}/keep-shown`, {});
      expect((await runDispatcherCatchup()).replayed).toBe(1);
      expect(await pending()).toBe(0);
    });
  }, 300_000);

  it("an AI tool's write is told to ask the person to choose and not to retry", async () => {
    await inConflict(async ({ ws, agent, titled }) => {
      const refused = await callTool("updateNode", { id: titled, title: "By AI" }, { actor: { ...agent, tokenScope: undefined }, workspaceId: ws }).catch((e: unknown) => e);
      const said = mcpSafeError(refused).message;
      expect(said).toMatch(/two versions/);
      expect(said).toMatch(/ask the user to choose/i);
      expect(said).toMatch(/do not retry/i);
    });
  }, 300_000);

  it("an AI's reply that cannot be written into such a note waits on the session for the person to insert", async () => {
    await inConflict(async ({ a, ws, agent, handle, mention, mentioned }) => {
      await configureRunner(ws, agent.id, { handle }, { actor: a.owner });
      await setRunnerEnabled(ws, agent.id, true, { actor: a.owner });
      const { session } = await startSession(ws, { actor: a.owner, nodeId: mentioned, target: { blockText: mention } });
      await claimSession(session.id, { actor: { ...agent, tokenScope: { ...agent.tokenScope!, tokenId: randomUUID() } } });
      const runner = await sessionActor(session, agent);
      const done = await finish(session.id, { actor: runner, status: "completed", markdown: "the answer" });
      expect(done.session).toMatchObject({ status: "completed", reply_markdown: "the answer" });
      // and the person can put it into the note from there
      expect((await insertReplyAsSuggestion(session.id, { actor: a.owner })).suggestionId).not.toBeNull();
    });
  }, 300_000);
});
