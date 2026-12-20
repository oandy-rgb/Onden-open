// The effects that leave the owner's nodes go out from the node on duty only (services/outbox.ts `onDutyOnly`, services/dutyNode.ts onDuty;
// docs/architecture/proposals/own-node-transport-2026-11-22.md §2.13). Two nodes of this process (helpers/distSim/realNode.ts): A writes, B takes A's change
// bundle. What is proved:
//   1. taking a bundle queues the push of the received text to GitHub on the node that took it (services/receivedDerivation.ts, step 5): every node queues
//      it for every save it holds, so without the duty rule every node would push
//   2. off duty the drain performs the work that stays on this node (the local git commit) and leaves the GitHub push pending as it is: no attempt used,
//      no backoff, no error written. The static host deploy is NOT held: a person queues it by pressing 「發布」 here and it deploys this node's own
//      snapshot (publish_snapshots is each node's own), so sent days later, when the duty comes here, it would put back an older site over a newer one
//   3. once the node is on duty again those rows go out at the next pass, each once; a later pass sends nothing again
//   4. the switch off: every node performs them, as before the transport
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { drainOutbox, enqueuePagesPush } from "../services/outbox.js";
import { localNodeId } from "../spine/stamps.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules(); // the website's pages_push, as the app mounts it

const open: RealNode[] = [];
let switchWas: string | undefined;
beforeEach(() => { switchWas = process.env.ONDEN_PEER_TRANSPORT; process.env.ONDEN_PEER_TRANSPORT = "1"; });
afterEach(async () => {
  if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas;
  for (const n of open.splice(0)) await n.close().catch(() => undefined);
});

/** A holds a world; B joins it by snapshot; A admits B. */
async function pair(): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  return { a, b };
}

const note = (p: Peer, title: string, markdown: string): Promise<string> => onNode(p.node, async () => {
  const r = await p.call("POST", "/api/nodes", { id: randomUUID(), title, markdown, space_id: p.space });
  await awaitAllDispatchers();
  return r.id as string;
});

/** B as a desktop that joined a server (a `hub` row), holding the duty or not. */
const joinedDesktop = (p: Peer, onDuty: boolean) => onNode(p.node, async () => {
  await q(`DELETE FROM sync_peers WHERE peer_role = 'hub'`);
  await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from, duty_taken_at)
           VALUES ($1, 'hub', $2, $3, 'server', 'server', 'http://127.0.0.1:1', 'ondp_test', 1, $2, $4)`, [p.ws, randomUUID(), await localNodeId(), onDuty ? new Date() : null]);
});

type Row = { kind: string; status: string; attempts: number; last_error: string | null };
const rowsOf = (p: Peer, ids: readonly string[]) => onNode(p.node, async () => (await q<Row>(
  `SELECT effect_kind AS kind, status, attempts, last_error FROM outbox WHERE workspace_id = $1 AND (payload->>'node_id' = ANY($2::text[]) OR effect_kind = 'pages_push')
    ORDER BY effect_kind`, [p.ws, [...ids]])).rows);

/** One drain pass on `p` with an injected performer (no git, GitHub or host I/O); the kinds it performed, in order. */
const pass = (p: Peer) => onNode(p.node, async () => {
  const performed: string[] = [];
  await drainOutbox({ workspaceId: p.ws, perform: async (kind) => { performed.push(kind); } });
  return performed.sort();
});

describe.skipIf(!isTestDatabase())("the effects that leave this node wait off duty and go out once on duty (§2.13)", () => {
  it("a received text queues its GitHub push; off duty the local commit and the deploy asked for here run, the push waits untouched; on duty it goes once", async () => {
    const { a, b } = await pair();
    const id = await note(a, "Written on the server", "words to back up");
    await onNode(b.node, () => q(`DELETE FROM outbox WHERE workspace_id = $1`, [b.ws]));
    await exchange(a, b);
    // 1. taking the bundle queued the backup on B, the push to GitHub included
    expect((await rowsOf(b, [id])).map((r) => [r.kind, r.status])).toEqual([["git_commit", "pending"], ["github_backup", "pending"]]);
    await onNode(b.node, () => enqueuePagesPush({ workspaceId: b.ws, snapshotId: "1" }));

    // 2. B is a desktop that has not taken the duty: the commit stays here and runs, the deploy the owner asked for here goes now (never later, over a
    //    newer one); the push waits, untouched
    await joinedDesktop(b, false);
    expect(await pass(b)).toEqual(["git_commit", "pages_push"]);
    expect(await pass(b)).toEqual([]);
    expect(await rowsOf(b, [id])).toEqual([
      { kind: "git_commit", status: "done", attempts: 0, last_error: null },
      { kind: "github_backup", status: "pending", attempts: 0, last_error: null },
      { kind: "pages_push", status: "done", attempts: 0, last_error: null },
    ]);

    // 3. the owner moved the duty here: the waiting rows go out at the next pass, once
    await joinedDesktop(b, true);
    expect(await pass(b)).toEqual(["github_backup"]);
    expect(await pass(b)).toEqual([]);
    expect((await rowsOf(b, [id])).map((r) => r.status)).toEqual(["done", "done", "done"]);
  }, 600_000);

  it("the duty moves away during a pass (each row may take minutes): the pushes left in that pass wait, untouched", async () => {
    const { a, b } = await pair();
    const ids = [await note(a, "第一則", "一"), await note(a, "第二則", "二"), await note(a, "第三則", "三")];
    await onNode(b.node, () => q(`DELETE FROM outbox WHERE workspace_id = $1`, [b.ws]));
    await exchange(a, b);
    await joinedDesktop(b, true);
    const pushed: string[] = [];
    await onNode(b.node, () => drainOutbox({ workspaceId: b.ws, perform: async (kind, payload) => {
      if (kind !== "github_backup") return;
      pushed.push(String(payload.node_id));
      // while the first push runs, the owner moves the duty back to the server
      if (pushed.length === 1) await q(`UPDATE sync_peers SET duty_taken_at = NULL WHERE peer_role = 'hub'`);
    } }));
    expect(pushed).toHaveLength(1);
    const left = (await rowsOf(b, ids)).filter((r) => r.kind === "github_backup" && r.status === "pending");
    expect(left).toHaveLength(2);
    expect(left.every((r) => r.attempts === 0 && r.last_error === null)).toBe(true);
  }, 600_000);

  it("a centre holds them while a device it did not remove holds the duty; with the switch off every node sends them, as before the transport", async () => {
    const { a, b } = await pair();
    const id = await note(a, "Written on the server", "words to back up");
    // A as the centre: B said 「我在跑」 at its last exchange
    await onNode(a.node, async () => {
      await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, joined_cut, joined_from, duty_taken_at)
               VALUES ($1, 'device', $2, $3, '辦公室的筆電', 'desktop', $4, 1, $3, now())`, [a.ws, randomUUID(), await localNodeId(), randomUUID()]);
    });
    expect(await pass(a)).not.toContain("github_backup");
    expect((await rowsOf(a, [id])).find((r) => r.kind === "github_backup")).toMatchObject({ status: "pending", attempts: 0 });
    process.env.ONDEN_PEER_TRANSPORT = "0"; // explicitly off: unset now means on
    expect(await pass(a)).toContain("github_backup");
    expect(await pass(a)).not.toContain("github_backup");
  }, 600_000);
});
