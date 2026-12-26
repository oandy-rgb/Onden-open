// The server's half of "a restored server does nothing for a device that has not kept its words yet": a request that
// expects the identity this server had before the restore (EXPECTED_SERVER_HEADER) is answered 503 `server_restored`
// in front of every handler, the idempotency replay included.
// SAFETY: a node database made from the migrated template, dropped after the file.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { log } from "../logger.js";
import { serverIdentityField } from "../spine/stamps.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { openNode } from "./helpers/stampedWorld.js";

// The request log is off under test; this file looks at it, so the app is built as it is outside one. `isTest` also
// picks the stub embedder (services/embedder.ts), so that is named outright here: no real model is ever loaded.
vi.hoisted(() => { process.env.ALLOW_NATIVE_BYPASS = "1"; process.env.EMBEDDING_MODE = "stub"; });
vi.mock("../config.js", async (original) => ({ ...await original<typeof import("../config.js")>(), isTest: () => false }));
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
const { app } = await import("../app.js");

const req = (method: string, path: string, options: { json?: unknown; expected?: string; key?: string } = {}) =>
  Promise.resolve(app.request(path, {
    method,
    headers: {
      Origin: "http://localhost", "content-type": "application/json",
      ...(options.expected ? { "X-Onden-Expected-Server": options.expected } : {}),
      ...(options.key ? { "Idempotency-Key": options.key } : {}),
    },
    ...(options.json ? { body: JSON.stringify(options.json) } : {}),
  }));
const state = async (id: string) => ({
  events: (await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events`)).rows[0]!.n,
  title: (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [id])).rows[0]!.title,
});

describe.skipIf(!isTestDatabase())("a server restored from a backup, asked by a device that still expects the old one", () => {
  let node: RealNode;
  let id = "", before = "";
  const claimed = crypto.randomUUID(); // a write the backup holds the key of: its reply was lost

  beforeAll(async () => {
    node = await openNode("restored-refuses");
    await onNode(node, async () => {
      await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO NOTHING`);
      const space = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [await getWorkspaceId()])).rows[0]!.id;
      id = ((await (await req("POST", "/api/nodes", { json: { title: "made", markdown: "x", space_id: space } })).json()) as { id: string }).id;
      before = (await serverIdentityField()).server_id!;
      expect((await req("PATCH", `/api/nodes/${id}`, { json: { title: "saved" }, key: claimed, expected: before })).status).toBe(200);
      await q(`SELECT * FROM sync_renew_node_id()`); // what restoring from a backup does
    });
  }, 120_000);
  afterAll(async () => { await node?.close(); });

  it("does nothing: the write, the single read and the replay of a claimed key are refused, and a refused key stays unspent", () => onNode(node, async () => {
    const was = await state(id);
    const fresh = crypto.randomUUID();
    const patch = { json: { title: "from the old copy" }, expected: before };
    const refused = [
      await req("PATCH", `/api/nodes/${id}`, patch),
      await req("GET", `/api/nodes/${id}`, { expected: before }),
      await req("PATCH", `/api/nodes/${id}`, { ...patch, key: claimed }), // not {deduped:true}
      await req("PATCH", `/api/nodes/${id}`, { ...patch, key: fresh }),
      await req("PATCH", `/api/nodes/${id}`, { ...patch, key: fresh }),
    ];
    for (const res of refused) {
      expect([res.status, res.headers.get("X-Onden-Server-Restored"), await res.json()]).toEqual([503, before, { error: "server_restored" }]);
    }
    expect(await state(id)).toEqual(was);

    // once the device counts in this server, the same key applies: the refusals claimed nothing
    const current = (await serverIdentityField()).server_id!;
    const applied = await req("PATCH", `/api/nodes/${id}`, { json: { title: "after keeping" }, key: fresh, expected: current });
    expect(applied.status).toBe(200);
    expect(await applied.json()).not.toHaveProperty("deduped");
    expect((await state(id)).title).toBe("after keeping");
    expect((await req("PATCH", `/api/nodes/${id}`, { json: { title: "no header" } })).status).toBe(200);
    expect((await req("GET", `/api/nodes/${id}`)).status).toBe(200);
  }));

  it("the refusal is in the request log, as every other answer is", () => onNode(node, async () => {
    const info = vi.spyOn(log, "info");
    await req("PATCH", `/api/nodes/${id}`, { json: { title: "no" }, expected: before });
    expect(info.mock.calls.filter(([tag]) => tag === "http").map(([, line]) => line)).toEqual([expect.stringMatching(new RegExp(`^PATCH /api/nodes/${id} 503 `))]);
    info.mockRestore();
  }));
});
