// Owner decision 2026-11-23: removing an AI operator withdraws the tag packs it
// proposed and nobody has approved yet. They leave the approval queue and can
// no longer be approved; another AI's proposals are untouched. Real paths: the
// agent proposes through its token (POST /api/mcp/tools/proposeTagPack), the
// owner removes it (DELETE /api/actors/:id) and approves through the inbox
// (POST /api/inbox/approvals/:id/approve).
// realPostgresAlso: a second connection removes the agent while its proposal waits for the workspace event lock.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, vi } from "vitest";
import { q, pool, getWorkspaceId } from "../db.js";
import { turnModuleOn } from "./helpers/setModulesOn.js";
import { waitForEventLockWaiter } from "./helpers/eventLockWait.js";
import { eventAppendLockKey } from "../spine/eventLock.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

// One removal step after the withdrawal fails on demand, to show the withdrawal rolls back with it.
const failRemoval = { on: false };
vi.mock("../services/spaces.js", async (original) => {
  const real = await original<typeof import("../services/spaces.js")>();
  return {
    ...real,
    orphanPersonalSpace: async (...args: Parameters<typeof real.orphanPersonalSpace>) => {
      if (failRemoval.on) throw new Error("removal step failed (test)");
      return real.orphanPersonalSpace(...args);
    },
  };
});

const { app } = await import("../app.js");

const NATIVE = { origin: "http://localhost" };
function req(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
  const { json, ...rest } = init;
  const headers: Record<string, string> = { ...NATIVE, ...(rest.headers as Record<string, string> | undefined) };
  if (json !== undefined) headers["content-type"] = "application/json";
  return Promise.resolve(app.request(path, { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body }));
}

const stamp = Date.now();
let seq = 0;
const unique = (prefix: string) => `${prefix}${stamp}-${++seq}`;

/** A new AI operator with a write token. */
async function newAgent(): Promise<{ id: string; token: string }> {
  const actor = await (await req("/api/actors", { method: "POST", json: { name: unique("proposer "), type: "agent" } })).json() as { id: string };
  const tok = await (await req(`/api/actors/${actor.id}/tokens`, { method: "POST", json: { access: "write" } })).json() as { token: string };
  return { id: actor.id, token: tok.token };
}

const propose = (token: string, name: string) => req("/api/mcp/tools/proposeTagPack", {
  method: "POST",
  headers: { authorization: `Bearer ${token}` },
  json: { args: { name, fields: [{ name: "due", type: "date" }] } },
});

type Held = { id: string; effect_kind: string; payload: { pack?: { name?: string } } };
async function approvals(): Promise<Held[]> {
  return ((await (await req("/api/inbox/approvals")).json()) as { approvals: Held[] }).approvals;
}
const heldFor = async (name: string) => (await approvals()).find((a) => a.effect_kind === "tag_pack" && a.payload.pack?.name === name);
const approve = (id: string) => req(`/api/inbox/approvals/${id}/approve`, { method: "POST", json: {} });
const remove = (actorId: string) => req(`/api/actors/${actorId}`, { method: "DELETE" });

async function tagExists(name: string): Promise<boolean> {
  const r = await q(`SELECT 1 FROM content_nodes WHERE title = $1 AND node_type = 'class_tag' AND deleted_at IS NULL`, [name]);
  return (r.rowCount ?? 0) > 0;
}
async function installed(name: string): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (await tagExists(name)) return true;
    await new Promise((res) => setTimeout(res, 100));
  }
  return false;
}

describe.skipIf(!isTestDb)("removing an AI withdraws its unapproved tag pack proposals", () => {
  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    await turnModuleOn(await getWorkspaceId(), "ai"); // the agent tools belong to the AI module
  });

  it("the removed AI's proposal leaves the queue and cannot be approved; another AI's proposal stays and installs", async () => {
    const removed = await newAgent();
    const kept = await newAgent();
    const gone = unique("gonepack");
    const stays = unique("keptpack");
    expect((await propose(removed.token, gone)).status).toBe(200);
    expect((await propose(kept.token, stays)).status).toBe(200);
    const before = await heldFor(gone);
    expect(before, "listed before the removal").toBeTruthy();
    expect(await heldFor(stays)).toBeTruthy();

    expect((await remove(removed.id)).status).toBe(200);

    expect(await heldFor(gone), "off the queue after the removal").toBeUndefined();
    expect(await heldFor(stays), "the other AI's proposal is untouched").toBeTruthy();

    // A screen still showing it: approving is refused with the plain reason, nothing installs.
    const res = await approve(before!.id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "proposal_withdrawn" });
    // Pressed again, or rejected from the same stale screen: the same answer.
    const again = await approve(before!.id);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "proposal_withdrawn" });
    const rejected = await req(`/api/inbox/approvals/${before!.id}/reject`, { method: "POST", json: {} });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: "proposal_withdrawn" });
    // Removing again (a retried request): 200, nothing more recorded.
    const recorded = async () => (await q(
      `SELECT 1 FROM domain_events WHERE (event_type = 'ACTOR_DELETED' AND target_id = $1) OR (event_type = 'EFFECT_REJECTED' AND target_id = $2)`,
      [removed.id, before!.id])).rowCount;
    const recordedBefore = await recorded();
    expect((await remove(removed.id)).status).toBe(200);
    expect(await recorded()).toBe(recordedBefore);
    await new Promise((r) => setTimeout(r, 300));
    expect(await tagExists(gone)).toBe(false);

    // Settled as a decision, not a failed delivery: not in the owner's failure list.
    const row = await q<{ status: string; last_error: string }>(`SELECT status, last_error FROM outbox WHERE id = $1::bigint`, [before!.id]);
    expect(row.rows[0]).toMatchObject({ status: "dead", last_error: "withdrawn_requester_removed" });
    const failed = (await (await req("/api/inbox/failed-effects")).json()) as { failed: Array<{ id: string }> };
    expect(failed.failed.some((f) => f.id === before!.id)).toBe(false);

    // History: one EFFECT_REJECTED for it, saying why, caused by the removal.
    const ev = await q<{ payload: { reason?: string; effect_kind?: string }; triggered_by: string | null }>(
      `SELECT payload, triggered_by_event_id::text AS triggered_by FROM domain_events WHERE event_type = 'EFFECT_REJECTED' AND target_id = $1`, [before!.id]);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0]!.payload).toMatchObject({ reason: "requester_removed", effect_kind: "tag_pack" });
    const cause = await q<{ event_type: string; target_id: string }>(`SELECT event_type, target_id FROM domain_events WHERE id = $1::bigint`, [ev.rows[0]!.triggered_by]);
    expect(cause.rows[0]).toMatchObject({ event_type: "ACTOR_DELETED", target_id: removed.id });

    // The other AI's proposal is still approvable and installs.
    const keptHeld = (await heldFor(stays))!;
    expect((await approve(keptHeld.id)).status).toBe(200);
    expect(await installed(stays)).toBe(true);
  });

  it("an old proposal whose AI is already gone (filed before removals withdrew them) is refused at approval and withdrawn", async () => {
    const agent = await newAgent();
    const name = unique("oldpack");
    expect((await propose(agent.token, name)).status).toBe(200);
    // How a removal before this rule left it: the operator gone, the proposal still held.
    await q(`DELETE FROM actors WHERE id = $1::uuid`, [agent.id]);
    const held = await heldFor(name);
    expect(held, "still listed: nothing withdrew it").toBeTruthy();

    const res = await approve(held!.id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "proposal_withdrawn" });
    await new Promise((r) => setTimeout(r, 300));
    expect(await tagExists(name)).toBe(false);
    expect(await heldFor(name), "withdrawn by the refused approval").toBeUndefined();
    const ev = await q(`SELECT 1 FROM domain_events WHERE event_type = 'EFFECT_REJECTED' AND target_id = $1 AND payload->>'reason' = 'requester_removed'`, [held!.id]);
    expect(ev.rowCount).toBe(1);
  });

  it("a removal that fails after the withdrawal rolls it back: the proposal stays held and listed, nothing is recorded", async () => {
    const agent = await newAgent();
    const name = unique("rollbackpack");
    expect((await propose(agent.token, name)).status).toBe(200);
    const held = (await heldFor(name))!;
    failRemoval.on = true;
    try {
      expect((await remove(agent.id)).status).toBeGreaterThanOrEqual(500);
    } finally {
      failRemoval.on = false;
    }
    const row = await q<{ status: string }>(`SELECT status FROM outbox WHERE id = $1::bigint`, [held.id]);
    expect(row.rows[0]?.status).toBe("pending_approval");
    expect(await heldFor(name), "still on the queue").toBeTruthy();
    const ev = await q(`SELECT 1 FROM domain_events WHERE event_type = 'EFFECT_REJECTED' AND target_id = $1`, [held.id]);
    expect(ev.rowCount).toBe(0);
    const still = await q(`SELECT 1 FROM actors WHERE id = $1::uuid`, [agent.id]);
    expect(still.rowCount, "the AI was not removed either").toBe(1);
  });

  it("someone who may not remove operators is refused (403) and the proposal is untouched", async () => {
    const proposer = await newAgent();
    const other = await newAgent();
    const name = unique("deniedpack");
    expect((await propose(proposer.token, name)).status).toBe(200);
    const held = (await heldFor(name))!;
    const denied = await req(`/api/actors/${proposer.id}`, { method: "DELETE", headers: { authorization: `Bearer ${other.token}` } });
    expect(denied.status).toBe(403);
    expect(await heldFor(name)).toBeTruthy();
    const row = await q<{ status: string }>(`SELECT status FROM outbox WHERE id = $1::bigint`, [held.id]);
    expect(row.rows[0]?.status).toBe("pending_approval");
    const ev = await q(`SELECT 1 FROM domain_events WHERE event_type = 'EFFECT_REJECTED' AND target_id = $1`, [held.id]);
    expect(ev.rowCount).toBe(0);
  });

  if (!onPglite) {
    it("a proposal that waits behind the removal does not outlive it", async () => {
      const ws = await getWorkspaceId();
      const agent = await newAgent();
      const name = unique("racepack");
      const blocker = await pool.connect();
      let status = 0;
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT pg_advisory_xact_lock(hashtext($1))", [eventAppendLockKey(ws)]);
        const pending = propose(agent.token, name);
        await waitForEventLockWaiter(blocker, ws);
        // The removal's own step, on the connection holding the lock: the agent's row goes.
        await blocker.query(`DELETE FROM actors WHERE id = $1::uuid`, [agent.id]);
        await blocker.query("COMMIT");
        status = (await pending).status;
      } finally {
        blocker.release();
      }
      expect(status, "401 like a never-issued credential (actorGoneDuring)").toBe(401);
      const left = await q(`SELECT 1 FROM outbox WHERE status = 'pending_approval' AND payload->>'requestedByActorId' = $1`, [agent.id]);
      expect(left.rowCount, "no held proposal names the removed agent").toBe(0);
      expect(await heldFor(name)).toBeUndefined();
    });
  }
});
