// An AI removed on the main server, a device that holds a proposal of its own from that AI (its token there, its proposeTagPack there, the device's own approval
// queue): taking the removal by change bundle withdraws the proposal, as the removal itself does on the main server.
// Two nodes of this process (helpers/distSim/realNode.ts). SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { removeActor } from "../services/actors.js";
import { listDeadEffects, listHeldEffects } from "../services/outbox.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf, resendAll, type Peer } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import "../services/receivedDerivation.js";

vi.mock("../auth.js", () => ({
  auth: { handler: vi.fn(async () => new Response("noop", { status: 200 })), api: { getSession: vi.fn(async () => null) }, $context: Promise.resolve({ runMigrations: async () => {} }) },
  configuredSocialProviders: [],
}));
const { app } = await import("../app.js");
const { createActor, mintToken } = await import("../services/actors.js");

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** The main server, a device that joined it, and two AIs made on the main server that the device has. */
async function world() {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const made = await buildSourceWorld(na);
  const a = peerOf("A", na, made);
  await fillFrom(nb, made, await capture(na, made));
  const b = peerOf("B", nb, made);
  await admit(a, b);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  const agent = (name: string) => onNode(a.node, async () => (await createActor(a.owner, async () => ({ name, type: "agent" }))).id);
  const [gone, kept] = [await agent("goes"), await agent("stays")];
  await exchange(a, b);
  return { a, b, gone, kept };
}

/** `actorId` proposes a tag pack on `p` the way an AI does: its token of that node, the tool route. */
const propose = (p: Peer, actorId: string, name: string) => onNode(p.node, async () => {
  const { token } = await mintToken(p.owner, actorId, { access: "write" });
  const res = await app.request("/api/mcp/tools/proposeTagPack", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ args: { name, fields: [] } }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
});
const queued = (p: Peer) => onNode(p.node, async () => (await listHeldEffects(p.ws)).map((h) => (h.payload as { pack: { name: string } }).pack.name).sort());
const withdrawals = (p: Peer) => onNode(p.node, async () => (await q<{ actor_id: string; payload: { reason?: string } }>(
  `SELECT actor_id::text, payload FROM domain_events WHERE workspace_id = $1 AND event_type = 'EFFECT_REJECTED'`, [p.ws])).rows);

describe.skipIf(!isTestDb)("an AI removed on the main server, on a device that holds its proposal", () => {
  it("the proposal leaves the device's queue when the removal arrives, recorded once; another AI's stays", async () => {
    const { a, b, gone, kept } = await world();
    await propose(b, gone, "gonepack");
    await propose(b, kept, "keptpack");
    expect(await queued(b)).toEqual(["gonepack", "keptpack"]);

    await onNode(a.node, () => removeActor(a.owner, gone));
    await exchange(a, b);

    expect(await onNode(b.node, async () => (await q(`SELECT 1 FROM actors WHERE id = $1`, [gone])).rows)).toEqual([]);
    expect(await queued(b)).toEqual(["keptpack"]);
    expect(await withdrawals(b)).toEqual([{ actor_id: b.owner.id, payload: expect.objectContaining({ reason: "requester_removed" }) }]);
    expect(await onNode(b.node, () => listDeadEffects(b.ws)), "a decision, not a failed delivery").toEqual([]);

    // the same removal sent again records nothing more
    await resendAll(a, b);
    expect(await withdrawals(b)).toHaveLength(1);
    // and the main server still takes what the device has to send
    await exchange(b, a);
  }, 180_000);
});
