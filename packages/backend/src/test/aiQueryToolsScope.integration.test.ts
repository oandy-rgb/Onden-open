// The AI's listing tool (searchNodes) answers only what the caller's scope and permission allow, for an AI token and
// for a temporary session opened on one space.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each run makes its own workspace.
import { letAiIn } from "./helpers/spaceFixtures.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { pool, q } from "../db.js";
import { searchNodes } from "../services/agentTools/searchNodes.js";
import { createTagView, viewCreateSchema } from "../services/tagViews.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { resolveTemporarySessionActor } from "../services/participantSessions.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newNote, openAs, standardWorld } from "./helpers/sessionWorld.js";
import { seedClassTag } from "./helpers/seedClassTag.js";
import { seedQ } from "./helpers/seedQ.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDatabase())("the AI's listing tool keeps to the caller's scope", () => {
  let w: Awaited<ReturnType<typeof standardWorld>>;
  let viewId = "";
  const word = `scopeword${randomUUID().slice(0, 6)}`;
  const inA: string[] = [], inB: string[] = [];
  let readers: Array<{ name: string; actor: ActorCtx; sees: () => string[] }> = [];

  beforeAll(async () => {
    w = await standardWorld("ai-query-scope");
    ownWorkspace = w.ws;
    const tagId = (await seedClassTag(w.ws, { name: `t-${randomUUID().slice(0, 6)}` })).tagId;
    for (const [list, space] of [[inA, w.spaceA], [inA, w.spaceA], [inB, w.spaceB]] as const) {
      const id = await newNote(w.ws, `${word} ${list.length} ${space.slice(0, 4)}`, space);
      await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)`, [id, tagId]);
      list.push(id);
    }
    viewId = (await createTagView(w.owner.ctx, w.ws, tagId, viewCreateSchema.parse({ name: "all" })))!.id;
    // An AI is in space A, none in B.
    await letAiIn(w.ws, w.spaceA);
    const ai = (await resolveBearerActor((await createToken(w.owner.id, { access: "read", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext, w.ws))!;
    const opened = await openAs(w.owner, w.ws, { spaces: [{ spaceId: w.spaceA, permission: "view" }] });
    const session = (await resolveTemporarySessionActor(opened.credential, w.ws))!;
    readers = [
      { name: "owner", actor: w.owner.ctx, sees: () => [...inA, ...inB] },
      { name: "AI token of the owner", actor: ai, sees: () => inA },
      { name: "temporary session on space A", actor: session, sees: () => inA },
    ];
  });

  afterAll(async () => {
    if (w?.ws) await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [w.ws]);
  });

  it("searchNodes: finds only what the caller may read", async () => {
    for (const { name, actor, sees } of readers) {
      const found = await searchNodes.handler({ query: word, limit: 50 }, { actor, workspaceId: w.ws });
      expect(found.map((r) => r.id).sort(), name).toEqual([...sees()].sort());
    }
  });
});
