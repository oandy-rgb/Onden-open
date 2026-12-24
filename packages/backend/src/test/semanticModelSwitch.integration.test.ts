// Changing the search model (services/embeddings.ts, modules/semantic): a workspace keeps searching with the previous
// model until every note has a vector of the current one, the two are never compared, and only the owner can start the
// download. Both models are fakes that answer in different directions; nothing is downloaded.
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";

let appWorkspace: string | null = null;
vi.mock("../db.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../db.js")>();
  return { ...actual, getWorkspaceId: async () => appWorkspace ?? actual.getWorkspaceId() };
});

import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { pool, q } from "../db.js";
import { mountModules } from "../modules/index.js";
import { semanticModule } from "../modules/semantic/index.js";
import { moduleRetrievalHits, registerRetrievalSource } from "../services/retrievalSources.js";
import { indexProgress, requestBackfill, resumeIndexing } from "../modules/semantic/indexing.js";
import { embedNode, finishModelSwitch, semanticSearchNodes, vectorModels, refreshSuggestedLinks } from "../services/embeddings.js";
import { drainOutbox, enqueueEffect } from "../services/outbox.js";
import { __setEmbedderForTest, type Embedder, type EmbedRole } from "../services/embedder.js";
import { setModuleImported } from "../services/workspaceModules.js";
import { apiOnError } from "../httpError.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { seedQ } from "./helpers/seedQ.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

type Fake = Embedder & { here: boolean; calls: Array<[string, EmbedRole | undefined]>; beforeAnswer?: (text: string, role?: EmbedRole) => Promise<void> };
/** A model whose every vector points along its own axis: two models' vectors are orthogonal (distance 1), its own are identical. */
function fake(name: string, table: Embedder["table"], axis: number, here: boolean): Fake {
  const model: Fake = {
    name, table, maxMeaningDistance: 0.5, here, calls: [],
    ready: async () => model.here,
    embed: async (text, role) => {
      model.calls.push([text, role]);
      await model.beforeAnswer?.(text, role);
      return Array.from({ length: 384 }, (_, i) => (i === axis ? 1 : 0));
    },
  };
  return model;
}

describe.skipIf(!isTestDb)("changing the search model (DB)", () => {
  let WS = "";
  let owner: ActorCtx = { id: "", name: "Owner", role: "admin", type: "human" };
  let other: ActorCtx = { id: "", name: "Other", role: "editor", type: "human" };
  let old: Fake;
  let next: Fake;
  const workspaces: string[] = [];

  const note = async (title: string) => (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, node_type, source_type, title, slug, markdown)
     VALUES ($1, 'content', 'manual', $2, $3, $4) RETURNING id::text`,
    [WS, title, randomUUID(), `${title} body`],
  )).rows[0]!.id;
  const rows = async (table: Embedder["table"]) => (await q<{ model: string }>(`SELECT model FROM ${table} WHERE workspace_id = $1`, [WS])).rows.map((r) => r.model);
  const found50 = async () => (await semanticSearchNodes(WS, "anything", { actor: owner, limit: 50 })).map((h) => h.id);
  const resumeIndexingOf = (workspaceId: string) => requestBackfill(workspaceId);
  const found = async () => (await semanticSearchNodes(WS, "anything", { actor: owner, nearOnly: true })).map((h) => h.id).sort();
  async function drainAll(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      const left = await q<{ n: number }>(`SELECT count(*)::int AS n FROM outbox WHERE workspace_id = $1 AND status = 'pending'`, [WS]);
      if (left.rows[0]!.n === 0) return;
      await drainOutbox({ workspaceId: WS });
    }
    throw new Error("the outbox never settled");
  }
  /** A workspace that has been searching with the previous model, on a server that now knows the current one. */
  async function upgraded(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) ids.push(await note(`Note ${i}`));
    __setEmbedderForTest(old);
    await setModuleImported({ actor: owner, workspaceId: WS, module: "semantic", imported: true });
    await drainAll();
    __setEmbedderForTest(next, old);
    return ids.sort();
  }
  function app(who: () => ActorCtx | null) {
    const hono = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    hono.use("*", async (c, run) => { c.set("actor", who()); await run(); });
    hono.onError(apiOnError);
    mountModules(hono, [semanticModule]);
    appWorkspace = WS;
    return hono;
  }

  beforeEach(async () => {
    registerShippedModules();
    registerRetrievalSource(semanticModule.retrievalSource!); // what the AI reads by
    const stamp = randomUUID().slice(0, 8);
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Model', $1) RETURNING id`, [`model-${stamp}`])).rows[0]!.id;
    workspaces.push(WS);
    owner = await persistActor(WS, { id: `o-${stamp}`, name: "Owner", role: "admin", type: "human" });
    other = await persistActor(WS, { id: `x-${stamp}`, name: "Other", role: "editor", type: "human" });
    await setWorkspaceOwner(WS, owner.id);
    await setModulesOn(WS, []);
    old = fake("old-model", "node_embeddings", 0, true);
    next = fake("new-model", "node_embeddings_bekko", 1, false);
  });
  // The switch looks at every workspace that still has the previous model's vectors: none may be left over.
  afterEach(async () => {
    appWorkspace = null;
    __setEmbedderForTest(null);
    for (const table of ["node_embeddings", "node_embeddings_bekko", "outbox"]) await q(`DELETE FROM ${table} WHERE workspace_id = ANY($1::uuid[])`, [workspaces]);
  });
  afterAll(async () => {
    await seedQ(`DELETE FROM node_edges WHERE workspace_id = ANY($1::uuid[])`, [workspaces]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = ANY($1::uuid[])`, [workspaces]);
    await pool.end();
  });

  it("before the download the previous model keeps finding notes", async () => {
    const ids = await upgraded(3);
    await resumeIndexing(); // a server start
    await drainAll();
    expect(await found()).toEqual(ids);
    expect(await rows("node_embeddings_bekko")).toEqual([]);
    expect(next.calls).toEqual([]);
  });

  it("while the current model is catching up, search stays on the previous one; then it switches, all at once", async () => {
    const ids = await upgraded(25); // more than one batch
    next.here = true;
    await resumeIndexing();
    await drainOutbox({ workspaceId: WS, limit: 1 }); // one batch of 25
    expect((await rows("node_embeddings_bekko")).length).toBe(20);
    expect((await vectorModels(WS)).search).toBe(old);
    expect((await semanticSearchNodes(WS, "anything", { actor: owner, limit: 50, nearOnly: true })).length).toBe(25);
    expect(next.calls.filter(([, role]) => role === "query")).toEqual([]);
    expect(await indexProgress(WS, owner)).toMatchObject({ ready: 20, total: 25, working: true, searching: true });

    await drainAll();
    expect(await rows("node_embeddings")).toEqual([]);
    expect((await rows("node_embeddings_bekko")).length).toBe(25);
    expect((await vectorModels(WS)).search).toBe(next);
    // Each model's query met only its own vectors (orthogonal ones would be filtered out by the distance).
    expect((await semanticSearchNodes(WS, "anything", { actor: owner, limit: 50, nearOnly: true })).map((h) => h.id).sort()).toEqual(ids);
    expect(next.calls.filter(([, role]) => role === "query")).toHaveLength(1);
  });

  /** The embed intent a body write files (modules/semantic). */
  const written = (id: string, text: string) => enqueueEffect({ workspaceId: WS, kind: "embed", dedupKey: `embed:${id}`, payload: { workspaceId: WS, nodeId: id, text } });

  it("no note drops out of search at any moment: download mid-batch, then edits, additions, deletions and a restart", async () => {
    const kept = await upgraded(3);
    for (let i = 0; i < 10; i++) await note(`Pending ${i}`); // the previous model still has these to do: the last (short) batch
    const findable = new Set(kept); // whatever was once found must stay found, unless deleted
    let checks = 0;
    let step = 0;
    const lost: string[] = []; // gathered, not thrown: a throw inside an effect would only be retried
    const check = async () => {
      const now = await found50();
      lost.push(...[...findable].filter((id) => !now.includes(id)));
      now.forEach((id) => findable.add(id));
      checks++;
    };
    const during = async (_text: string, role?: EmbedRole) => {
      if (role === "query") return; // the check itself
      await check();
      step++;
      if (step === 3) { next.here = true; await resumeIndexing(); } // the download finished
      if (step === 6) { await seedQ(`UPDATE content_nodes SET markdown = 'edited' WHERE id = $1`, [kept[0]]); await written(kept[0]!, "Note 0\n\nedited"); }
      if (step === 9) { const id = await note("Added"); await written(id, "Added\n\nbody"); }
      if (step === 12) { await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [kept[1]]); findable.delete(kept[1]!); }
      if (step === 15) await resumeIndexing(); // a server restart
    };
    old.beforeAnswer = during;
    next.beforeAnswer = during;
    await requestBackfill(WS);
    for (let i = 0; i < 200; i++) {
      if ((await q(`SELECT 1 FROM outbox WHERE workspace_id = $1 AND status = 'pending'`, [WS])).rowCount === 0) break;
      await drainOutbox({ workspaceId: WS, limit: 1 });
      await check();
    }
    expect([...new Set(lost)]).toEqual([]);
    expect(checks).toBeGreaterThan(20);
    expect(await rows("node_embeddings")).toEqual([]); // it did switch
    expect((await vectorModels(WS)).search).toBe(next);
    expect((await found50()).length).toBe(13); // 3 + 10 + 1 added - 1 deleted
  });

  it("switches only when every workspace that still searches with the previous model has caught up", async () => {
    await upgraded(1);
    const first = WS;
    const stamp = randomUUID().slice(0, 8);
    const second = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Model 2', $1) RETURNING id`, [`model2-${stamp}`])).rows[0]!.id;
    workspaces.push(second);
    const secondOwner = await persistActor(second, { id: `o2-${stamp}`, name: "Owner 2", role: "admin", type: "human" });
    await setWorkspaceOwner(second, secondOwner.id);
    await setModulesOn(second, []);
    WS = second;
    owner = secondOwner;
    await upgraded(1);
    next.here = true;
    WS = first;
    await resumeIndexingOf(first);
    await drainAll();
    expect((await rows("node_embeddings")).length).toBe(1); // the second has not caught up
    expect((await vectorModels(first)).search).toBe(old);
    WS = second;
    await resumeIndexing();
    await drainAll();
    expect(await rows("node_embeddings")).toEqual([]);
    expect((await vectorModels(first)).search).toBe(next);
  });

  it("a search that straddles the switch still finds the notes", async () => {
    const ids = await upgraded(2);
    next.here = true;
    for (const [i, id] of ids.entries()) await embedNode(WS, id, `Note ${i}\n\nbody`);
    old.beforeAnswer = async () => { await finishModelSwitch(WS, owner, async () => false); };
    expect(await found()).toEqual(ids);
  });

  it("lets go of the previous model once switched", async () => {
    await upgraded(1);
    let unloaded = 0;
    old.unload = async () => { unloaded++; };
    next.here = true;
    await resumeIndexing();
    await drainAll();
    expect(unloaded).toBe(1);
  });

  it("a note written while catching up gets both vectors, so it is found before and after the switch", async () => {
    await upgraded(1);
    next.here = true;
    const added = await note("Later");
    await embedNode(WS, added, "Later\n\nbody");
    expect((await rows("node_embeddings")).length).toBe(2);
    expect(await found()).toContain(added);
    await finishModelSwitch(WS, owner, async () => false);
    expect(await found()).toEqual([added]); // the other note's turn is the backfill's
  });

  it("a previous-model vector computed across the switch is not written back", async () => {
    const [first] = await upgraded(1);
    next.here = true;
    await embedNode(WS, first!, "Note 0\n\nbody");
    old.beforeAnswer = async () => { await finishModelSwitch(WS, owner, async () => false); };
    await embedNode(WS, first!, "Note 0\n\nedited");
    expect(await rows("node_embeddings")).toEqual([]);
    expect((await vectorModels(WS)).search).toBe(next);
  });

  it("with no model here, meaning search offers nothing, fails nothing and keeps the suggestions there are", async () => {
    old.here = false;
    const a = await note("Alpha");
    const b = await note("Beta");
    await seedQ(`INSERT INTO node_edges (workspace_id, source_node_id, target_node_id, edge_type, status, origin) VALUES ($1, $2, $3, 'suggested_link', 'suggested', 'semantic')`, [WS, a, b]);
    __setEmbedderForTest(next, old);
    await setModuleImported({ actor: owner, workspaceId: WS, module: "semantic", imported: true });
    await drainAll();
    const res = await app(() => owner).request("/api/semantic/search?q=anything");
    expect([res.status, await res.json()]).toEqual([200, []]); // the client then shows its text matches alone
    await refreshSuggestedLinks(WS, a, { actor: owner });
    expect(await q(`SELECT 1 FROM node_edges WHERE workspace_id = $1 AND edge_type = 'suggested_link'`, [WS])).toMatchObject({ rowCount: 1 });
    expect(await q(`SELECT 1 FROM outbox WHERE workspace_id = $1 AND status <> 'done'`, [WS])).toMatchObject({ rowCount: 0 });
    expect(await indexProgress(WS, owner)).toMatchObject({ ready: 0, total: 2, working: false, searching: false });
  });

  it("a model that cannot run stops nothing: the previous one goes on, and afterwards text search is what is left", async () => {
    const ids = await upgraded(2);
    next.here = true;
    next.beforeAnswer = async () => { throw new Error("Protobuf parsing failed"); };
    await resumeIndexing();
    await drainOutbox({ workspaceId: WS });
    expect(await found()).toEqual(ids);
    __setEmbedderForTest(next); // switched, and now it will not load
    expect(await moduleRetrievalHits(WS, "anything", { actor: owner, limit: 5 })).toEqual([]);
  });

  it("only the owner starts the download; when it finishes the notes are prepared", async () => {
    await note("Alpha");
    let starts = 0;
    const download = {
      status: async () => ({ state: next.here ? "ready" : "absent", received: 0, total: 10 }),
      start: async (onInstalled: () => Promise<void>) => { starts++; next.here = true; return { done: onInstalled() }; },
    } as unknown as NonNullable<Embedder["download"]>;
    next = Object.assign(next, { download });
    old.here = false;
    __setEmbedderForTest(next, old);
    await setModuleImported({ actor: owner, workspaceId: WS, module: "semantic", imported: true });
    await drainAll();

    const post = (who: ActorCtx | null, workspace = WS) => app(() => who).request("/api/semantic/model", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace_id: workspace }),
    });
    expect((await post(null)).status).toBe(401);
    expect((await post(other)).status).toBe(403);
    expect((await post({ ...owner, tokenScope: { tags: [] } as unknown as ActorCtx["tokenScope"] })).status).toBe(403);
    expect((await post(owner, randomUUID())).status).toBe(404); // another workspace's button
    expect(starts).toBe(0);

    const res = await post(owner);
    expect(res.status).toBe(202);
    expect(starts).toBe(1);
    await expect.poll(async () => (await q(`SELECT 1 FROM outbox WHERE workspace_id = $1 AND status = 'pending'`, [WS])).rowCount).toBeGreaterThan(0);
    await drainAll();
    expect(await rows("node_embeddings_bekko")).toEqual(["new-model"]);
  });
});
